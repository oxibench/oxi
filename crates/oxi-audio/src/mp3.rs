//! `audio.encode.mp3`: MPEG-1/2/2.5 Layer III through `rusty_mp3`.
//!
//! `rusty_mp3` (Apache-2.0, pure Rust, no dependencies) is an encoder written
//! from the ISO specification: polyphase filterbank, MDCT with block switching,
//! a psychoacoustic model, the two-loop quantiser, Huffman coding and the bit
//! reservoir. This module maps the IR onto what it accepts (rate, channels),
//! feeds it in chunks so the job can be cancelled, and writes the ID3v2 tag.

use crate::encode::{out, with_tags};
use crate::{audio_input, dsp, tick};
use oxi_core::format::MP3;
use oxi_core::{
    Cost, Ctx, IrKind, OptionSchema, Options, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};
use rusty_mp3::{Error as Mp3Error, Mp3Encoder, Mp3EncoderConfig, StereoMode};

#[derive(ToolOptions)]
struct Mp3Opts {
    /// Constant bitrate in kbit/s: 32 to 320 at 32, 44.1 and 48 kHz, 8 to 160 below
    #[opt(default = 192, range = 8..=320)]
    bitrate: u32,
    /// Variable bitrate quality from 0 (best) to 9 (smallest), as in LAME's -V; overrides bitrate
    #[opt(range = 0.0..=9.0)]
    quality: Option<f64>,
    /// Channel coding: joint (mid/side when it helps), stereo (left and right apart) or mono (downmix)
    #[opt(default = "joint", choices = ["joint", "stereo", "mono"])]
    mode: String,
}

/// The sample rates Layer III codes: MPEG-1, MPEG-2 (LSF) and MPEG-2.5.
const RATES: [u32; 9] = [
    8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000,
];

/// Bitrates of MPEG-1 Layer III, and of MPEG-2 and 2.5 Layer III.
const BITRATES_V1: [u32; 14] = [
    32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const BITRATES_V2: [u32; 14] = [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

/// The rate to encode at: the source rate when Layer III has it, else the
/// family member of 44.1 or 48 kHz for high rates, else the next rate up.
fn target_rate(rate: u32) -> u32 {
    if RATES.contains(&rate) {
        return rate;
    }
    if rate > 48_000 {
        return if rate.is_multiple_of(44_100) {
            44_100
        } else {
            48_000
        };
    }
    RATES.iter().copied().find(|&r| r >= rate).unwrap_or(48_000)
}

/// The nearest valid bitrate for the MPEG version that codes `rate`.
fn snap_bitrate(rate: u32, kbps: u32) -> u32 {
    let table: &[u32] = if rate >= 32_000 {
        &BITRATES_V1
    } else {
        &BITRATES_V2
    };
    table
        .iter()
        .copied()
        .min_by_key(|b| b.abs_diff(kbps))
        .unwrap_or(128)
}

/// Environment variables `rusty_mp3` reads to retune its encoder. It has no
/// API to pin them, and they are cached once per process, so we cannot clear
/// them either; instead we refuse to promise byte-identical output while any is
/// set. In the browser (`wasm32-unknown-unknown`) the environment is always empty.
const TUNING_ENV: [&str; 11] = [
    "MP3_RESERVOIR",
    "MP3_RESV_GAIN",
    "MP3_RESV_LOOKAHEAD",
    "MP3_STEREO",
    "MP3_SHAPE",
    "MP3_PICK",
    "MP3_THR_CAP",
    "MP3_SMR_DB",
    "MP3_SHORT_SHAPE",
    "MP3_PSY_DOMAIN",
    "RFF_MP3_XRPOW",
];

/// Fail under `ctx.deterministic`, else warn, when an encoder tuning variable is set.
fn check_tuning_env(ctx: &Ctx) -> Result<()> {
    let set: Vec<&str> = TUNING_ENV
        .iter()
        .copied()
        .filter(|k| std::env::var_os(k).is_some())
        .collect();
    if set.is_empty() {
        return Ok(());
    }
    let list = set.join(", ");
    if ctx.deterministic {
        return Err(OxiError::usage(
            "E-AUDIO-MP3-ENV",
            format!("the MP3 encoder's tuning variables {list} are set, so its output is not reproducible"),
        )
        .with_hint("unset them from the environment, or run without --deterministic"));
    }
    ctx.warn(
        "W-AUDIO-MP3-ENV",
        format!("the MP3 encoder's tuning variables {list} are set and change its output"),
    );
    Ok(())
}

fn mp3_err(e: Mp3Error) -> OxiError {
    match e {
        Mp3Error::Unsupported(msg) => OxiError::unsupported("E-AUDIO-MP3-UNSUPPORTED", msg),
        other => OxiError::internal(format!("MP3 encoding failed: {other}")),
    }
}

/// `audio.encode.mp3`.
pub(crate) struct EncodeMp3;

impl Tool for EncodeMp3 {
    fn id(&self) -> &'static str {
        "audio.encode.mp3"
    }
    fn summary(&self) -> &'static str {
        "Encode PCM samples as an MP3 file"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Audio, MP3)
    }
    fn options(&self) -> &'static OptionSchema {
        Mp3Opts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = Mp3Opts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        check_tuning_env(ctx)?;
        if let Some(q) = o.quality
            && !q.is_finite()
        {
            return Err(OxiError::usage(
                "E-AUDIO-MP3-QUALITY",
                "the VBR quality must be a number from 0 to 9",
            ));
        }

        // Channels: Layer III codes one or two.
        let out_ch: u16 = match (o.mode.as_str(), audio.channels) {
            ("mono", _) | (_, 1) => 1,
            _ => 2,
        };
        if audio.channels > 2 && o.mode != "mono" {
            ctx.warn(
                "W-AUDIO-DOWNMIX",
                format!(
                    "MP3 holds at most two channels; {} channels are mixed down to stereo",
                    audio.channels
                ),
            );
        }
        let samples = if out_ch == audio.channels {
            std::borrow::Cow::Borrowed(&audio.samples)
        } else {
            std::borrow::Cow::Owned(dsp::remix(&audio.samples, audio.channels, out_ch))
        };

        // Sample rate: one of the nine Layer III rates.
        let rate = target_rate(audio.sample_rate);
        let samples = if rate == audio.sample_rate {
            samples
        } else {
            ctx.warn(
                "W-AUDIO-RESAMPLED",
                format!(
                    "MP3 cannot code {} Hz; the audio is resampled to {rate} Hz",
                    audio.sample_rate
                ),
            );
            std::borrow::Cow::Owned(dsp::resample(
                ctx,
                &samples,
                out_ch,
                audio.sample_rate,
                rate,
                dsp::Quality::High,
            )?)
        };

        let kbps = snap_bitrate(rate, o.bitrate);
        if o.quality.is_none() && kbps != o.bitrate {
            ctx.warn(
                "W-AUDIO-BITRATE",
                format!(
                    "MP3 at {rate} Hz has no {} kbit/s; {kbps} kbit/s is used",
                    o.bitrate
                ),
            );
        }
        let config = Mp3EncoderConfig {
            bitrate_kbps: kbps,
            vbr_quality: o
                .quality
                .map(|q| rusty_mp3::vbr_quality_index(q as f32).min(max_kbps(rate) as f32)),
        };
        let stereo = if o.mode == "stereo" {
            StereoMode::Stereo
        } else {
            StereoMode::Joint
        };
        let mut enc = Mp3Encoder::new(config).with_stereo_mode(stereo);

        let ch = usize::from(out_ch);
        let frames = samples.len() / ch;
        let mut data = Vec::with_capacity(estimate_size(frames, rate, kbps));
        // The encoder fixes its header on the first push, so an empty input
        // still pushes (nothing) once to produce a valid, silent stream.
        let mut chunks = samples.chunks(crate::CHUNK_FRAMES * ch).peekable();
        if chunks.peek().is_none() {
            enc.push_pcm_f32(&[], out_ch, rate).map_err(mp3_err)?;
        }
        for (i, chunk) in chunks.enumerate() {
            tick(ctx, i * crate::CHUNK_FRAMES, frames)?;
            enc.push_pcm_f32(chunk, out_ch, rate).map_err(mp3_err)?;
            drain(&mut enc, &mut data)?;
        }
        ctx.check_cancelled()?;
        enc.finish();
        drain(&mut enc, &mut data)?;
        // Packets drained before `finish` began with a placeholder Info tag of
        // the same length; put the finished one in its place.
        if let Some(tag) = enc.lame_tag_frame()
            && let Some(head) = data.get_mut(..tag.len())
        {
            head.copy_from_slice(tag);
        }
        if data.is_empty() {
            return Err(OxiError::internal("the MP3 encoder produced no frames"));
        }
        ctx.progress(frames as u64, frames as u64, "frame");
        Ok(out(with_tags(ctx, &audio, data)?, MP3))
    }
}

/// The highest bitrate of the MPEG version that codes `rate`.
fn max_kbps(rate: u32) -> u32 {
    if rate >= 32_000 { 320 } else { 160 }
}

/// Bytes of a `kbps` stream of `frames` samples per channel, for preallocation.
fn estimate_size(frames: usize, rate: u32, kbps: u32) -> usize {
    let secs = frames as u64 / u64::from(rate.max(1)) + 1;
    usize::try_from(secs.saturating_mul(u64::from(kbps)) * 125).unwrap_or(0)
}

/// Move every packet the encoder has ready into `data`.
fn drain(enc: &mut Mp3Encoder, data: &mut Vec<u8>) -> Result<()> {
    loop {
        match enc.next_packet() {
            Ok(packet) => data.extend_from_slice(&packet),
            Err(Mp3Error::Again | Mp3Error::Eof) => return Ok(()),
            Err(e) => return Err(mp3_err(e)),
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn rates_map_to_layer_iii_rates() {
        assert_eq!(target_rate(44_100), 44_100);
        assert_eq!(target_rate(96_000), 48_000);
        assert_eq!(target_rate(88_200), 44_100);
        assert_eq!(target_rate(176_400), 44_100);
        assert_eq!(target_rate(37_800), 44_100);
        assert_eq!(target_rate(7_000), 8_000);
        assert_eq!(target_rate(1), 8_000);
        assert_eq!(target_rate(u32::MAX), 48_000);
    }

    #[test]
    fn bitrates_snap_per_version() {
        assert_eq!(snap_bitrate(44_100, 128), 128);
        assert_eq!(snap_bitrate(44_100, 8), 32);
        assert_eq!(snap_bitrate(22_050, 320), 160);
        assert_eq!(snap_bitrate(48_000, 300), 320);
        assert_eq!(snap_bitrate(16_000, 150), 144);
    }
}
