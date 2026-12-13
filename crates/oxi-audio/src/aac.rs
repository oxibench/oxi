//! AAC profiles: which one a stream uses, and the decoder registry that reads them.
//!
//! symphonia's own AAC decoder reads only AAC-LC and silently drops the SBR and
//! PS layers of HE-AAC (half the sample rate, and mono for HE-AAC v2). The
//! codec registry here puts `aac-decoder-symphonia` (LC, SBR and PS) in its
//! place. Profiles neither decoder reads (Main, SSR, LTP, 960-sample frames,
//! the ER and USAC object types) are named exactly in the error.

use oxi_core::OxiError;
use std::sync::LazyLock;
use symphonia::core::codecs::registry::CodecRegistry;

/// Every symphonia decoder this crate enables, with AAC replaced.
static CODECS: LazyLock<CodecRegistry> = LazyLock::new(|| {
    let mut reg = CodecRegistry::new();
    symphonia::default::register_enabled_codecs(&mut reg);
    // Same tier: replaces symphonia's AAC-LC-only decoder.
    reg.register_audio_decoder::<aac_decoder_symphonia::AacDecoder>();
    reg
});

pub(crate) fn codecs() -> &'static CodecRegistry {
    &CODECS
}

/// What an `AudioSpecificConfig` or an ADTS header says about a stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AacConfig {
    /// The core audio object type (2 is AAC-LC).
    pub object_type: u32,
    /// The core sampling frequency, in Hz.
    pub core_rate: u32,
    /// The channel configuration (0: given by a program config element).
    pub channel_config: u32,
    /// Spectral band replication (HE-AAC).
    pub sbr: bool,
    /// Parametric stereo (HE-AAC v2).
    pub ps: bool,
    /// The output sampling frequency where SBR is signalled.
    pub ext_rate: Option<u32>,
    /// Frames of 960 samples instead of 1024.
    pub frame_960: bool,
}

const RATES: [u32; 13] = [
    96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000,
    7_350,
];

struct Bits<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Bits<'_> {
    fn read(&mut self, n: u32) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n {
            let byte = *self.data.get(self.pos / 8)?;
            let bit = (byte >> (7 - (self.pos % 8))) & 1;
            v = (v << 1) | u32::from(bit);
            self.pos = self.pos.checked_add(1)?;
        }
        Some(v)
    }
    fn left(&self) -> usize {
        (self.data.len() * 8).saturating_sub(self.pos)
    }
    fn object_type(&mut self) -> Option<u32> {
        let t = self.read(5)?;
        if t == 31 {
            Some(32 + self.read(6)?)
        } else {
            Some(t)
        }
    }
    fn rate(&mut self) -> Option<u32> {
        let idx = self.read(4)?;
        if idx == 15 {
            self.read(24)
        } else {
            RATES.get(usize::try_from(idx).ok()?).copied()
        }
    }
}

impl AacConfig {
    /// Parse an `AudioSpecificConfig` (ISO/IEC 14496-3 1.6.2.1), including
    /// explicit hierarchical (object type 5 or 29) and backward-compatible
    /// (sync extension 0x2B7) SBR and PS signalling.
    pub(crate) fn parse(asc: &[u8]) -> Option<Self> {
        let mut b = Bits { data: asc, pos: 0 };
        let mut object_type = b.object_type()?;
        let core_rate = b.rate()?;
        let channel_config = b.read(4)?;
        let (mut sbr, mut ps, mut ext_rate) = (false, false, None);
        if object_type == 5 || object_type == 29 {
            sbr = true;
            ps = object_type == 29;
            ext_rate = Some(b.rate()?);
            object_type = b.object_type()?;
        }
        let mut frame_960 = false;
        if matches!(object_type, 1..=4 | 6 | 7 | 17 | 19..=23) {
            frame_960 = b.read(1)? == 1;
            if b.read(1)? == 1 {
                b.read(14)?; // coreCoderDelay
            }
            let extension = b.read(1)?;
            if channel_config == 0 {
                // A program config element follows; its length varies and
                // the explicit signalling after it is rare. Stop here.
                return Some(Self {
                    object_type,
                    core_rate,
                    channel_config,
                    sbr,
                    ps,
                    ext_rate,
                    frame_960,
                });
            }
            if matches!(object_type, 6 | 20) {
                b.read(3)?; // layerNr
            }
            if extension == 1 {
                if object_type == 22 {
                    b.read(16)?;
                }
                if matches!(object_type, 17 | 19 | 20 | 23) {
                    b.read(3)?;
                }
                b.read(1)?; // extensionFlag3
            }
        }
        // Backward-compatible explicit signalling.
        if !sbr
            && b.left() >= 16
            && b.read(11) == Some(0x2B7)
            && b.object_type() == Some(5)
            && b.read(1) == Some(1)
        {
            sbr = true;
            ext_rate = b.rate();
            if b.left() >= 12 && b.read(11) == Some(0x548) {
                ps = b.read(1) == Some(1);
            }
        }
        Some(Self {
            object_type,
            core_rate,
            channel_config,
            sbr,
            ps,
            ext_rate,
            frame_960,
        })
    }

    /// The header of the first ADTS frame in `data`, if it starts with one.
    pub(crate) fn from_adts(data: &[u8]) -> Option<Self> {
        let h = data.get(..7)?;
        if h[0] != 0xFF || h[1] & 0xF6 != 0xF0 {
            return None;
        }
        let profile = u32::from(h[2] >> 6);
        let rate = RATES.get(usize::from((h[2] >> 2) & 0x0F)).copied()?;
        let channel_config = (u32::from(h[2] & 1) << 2) | u32::from(h[3] >> 6);
        Some(Self {
            object_type: profile + 1,
            core_rate: rate,
            channel_config,
            sbr: false,
            ps: false,
            ext_rate: None,
            frame_960: false,
        })
    }

    /// The profile's common name, such as `HE-AAC v2 (parametric stereo)`.
    pub(crate) fn profile(&self) -> String {
        let core = match self.object_type {
            1 => "AAC Main",
            2 => "AAC-LC",
            3 => "AAC SSR",
            4 => "AAC LTP",
            6 => "AAC Scalable",
            17 => "ER AAC-LC",
            19 => "ER AAC LTP",
            20 => "ER AAC Scalable",
            23 => "AAC-LD",
            39 => "AAC-ELD",
            42 => "xHE-AAC (USAC)",
            _ => "",
        };
        let mut name = match (self.object_type, self.sbr, self.ps) {
            (2, true, true) => "HE-AAC v2 (parametric stereo)".to_string(),
            (2, true, false) => "HE-AAC (SBR)".to_string(),
            (_, _, _) if core.is_empty() => format!("AAC object type {}", self.object_type),
            (_, true, _) => format!("{core} with SBR"),
            _ => core.to_string(),
        };
        if self.frame_960 {
            name.push_str(" with 960-sample frames");
        }
        name
    }

    /// Whether the decoder reads this profile.
    pub(crate) fn supported(&self) -> bool {
        self.object_type == 2 && !self.frame_960 && self.channel_config <= 7
    }

    /// The sample rate of the decoded audio.
    pub(crate) fn output_rate(&self) -> u32 {
        match (self.sbr, self.ext_rate) {
            (true, Some(r)) if r > 0 => r,
            (true, _) => self.core_rate.saturating_mul(2),
            _ => self.core_rate,
        }
    }

    /// The channel count of the decoded audio, where the configuration gives it.
    pub(crate) fn output_channels(&self) -> Option<u32> {
        let ch = match self.channel_config {
            1..=6 => self.channel_config,
            7 => 8,
            _ => return None,
        };
        Some(if self.ps && ch == 1 { 2 } else { ch })
    }

    /// The error for a profile the decoder does not read.
    pub(crate) fn unsupported(&self) -> OxiError {
        let name = self.profile();
        let why = if self.frame_960 {
            "the decoder reads 1024-sample frames only"
        } else {
            "only AAC-LC, HE-AAC (SBR) and HE-AAC v2 (parametric stereo) are decoded"
        };
        OxiError::unsupported(
            "E-AUDIO-AAC-PROFILE",
            format!("{name} audio is not supported; {why}"),
        )
        .with_hint(format!(
            "convert the file to WAV or FLAC with a decoder that reads {name} (such as FFmpeg), \
             or re-encode it as AAC-LC"
        ))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn parses_lc_he_and_he_v2() {
        // AAC-LC 44.1 kHz stereo.
        let lc = AacConfig::parse(&[0x12, 0x10]).unwrap();
        assert_eq!(lc.profile(), "AAC-LC");
        assert!(lc.supported());
        // Backward-compatible HE-AAC v2, as afconvert writes it.
        let v2 = AacConfig::parse(&[0x13, 0x88, 0x56, 0xE5, 0xA5, 0x48, 0x80]).unwrap();
        assert_eq!(v2.profile(), "HE-AAC v2 (parametric stereo)");
        assert_eq!((v2.output_rate(), v2.output_channels()), (44_100, Some(2)));
        // Hierarchical HE-AAC: object type 5, 24 kHz core, 48 kHz output, stereo, LC core.
        let he = AacConfig::parse(&[0x2B, 0x11, 0x88, 0x00]).unwrap();
        assert_eq!(he.profile(), "HE-AAC (SBR)");
        assert_eq!(he.output_rate(), 48_000);
    }

    #[test]
    fn names_unsupported_profiles() {
        let main = AacConfig::parse(&[0x0A, 0x10]).unwrap();
        assert_eq!(main.profile(), "AAC Main");
        assert!(!main.supported());
        let ltp = AacConfig::parse(&[0x22, 0x10]).unwrap();
        assert_eq!(ltp.profile(), "AAC LTP");
        let f960 = AacConfig::parse(&[0x12, 0x14]).unwrap();
        assert_eq!(f960.profile(), "AAC-LC with 960-sample frames");
        assert!(!f960.supported());
    }

    #[test]
    fn hostile_configs_do_not_panic() {
        assert!(AacConfig::parse(&[]).is_none());
        assert!(AacConfig::parse(&[0xFF]).is_none());
        let _ = AacConfig::parse(&[0xFF; 9]);
        let _ = AacConfig::parse(&[0xF8, 0x7F, 0xFF, 0xFF, 0xFF]);
        assert!(AacConfig::from_adts(&[0xFF, 0xF1]).is_none());
    }
}
