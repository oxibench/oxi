//! Byte helpers and stable video errors.

use oxi_core::{OxiError, Result};

pub fn corrupt(reason: &str, message: impl Into<String>) -> OxiError {
    OxiError::corrupt(format!("E-VIDEO-{reason}"), message)
}

pub fn unsupported(reason: &str, message: impl Into<String>) -> OxiError {
    OxiError::unsupported(format!("E-VIDEO-{reason}"), message)
}

pub fn usage(reason: &str, message: impl Into<String>) -> OxiError {
    OxiError::usage(format!("E-VIDEO-{reason}"), message)
}

pub fn truncated(at: usize) -> OxiError {
    corrupt("TRUNCATED", format!("truncated container at offset {at}")).at_offset(at as u64)
}

pub fn codec_unsupported(codec: &str) -> OxiError {
    unsupported("CODEC-UNSUPPORTED", format!("cannot decode {codec}"))
        .with_hint("the platform-codec plugin build is needed")
}

pub fn be_u16(data: &[u8], at: usize) -> Result<u16> {
    let s = data.get(at..at + 2).ok_or_else(|| truncated(at))?;
    Ok(u16::from_be_bytes([s[0], s[1]]))
}

pub fn be_u32(data: &[u8], at: usize) -> Result<u32> {
    let s = data.get(at..at + 4).ok_or_else(|| truncated(at))?;
    Ok(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

pub fn be_u64(data: &[u8], at: usize) -> Result<u64> {
    let s = data.get(at..at + 8).ok_or_else(|| truncated(at))?;
    Ok(u64::from_be_bytes([
        s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
    ]))
}

pub fn fourcc_at(data: &[u8], at: usize) -> Result<[u8; 4]> {
    let s = data.get(at..at + 4).ok_or_else(|| truncated(at))?;
    Ok([s[0], s[1], s[2], s[3]])
}

pub fn fcc(typ: &[u8]) -> String {
    typ.iter()
        .map(|b| {
            if b.is_ascii_graphic() {
                *b as char
            } else {
                '.'
            }
        })
        .collect()
}

/// A growable big-endian buffer used by the muxers.
pub struct W {
    pub data: Vec<u8>,
}

impl W {
    pub fn new() -> Self {
        Self { data: Vec::new() }
    }

    pub fn u8(&mut self, v: u8) {
        self.data.push(v);
    }

    pub fn u16(&mut self, v: u16) {
        self.data.extend_from_slice(&v.to_be_bytes());
    }

    pub fn u32(&mut self, v: u32) {
        self.data.extend_from_slice(&v.to_be_bytes());
    }

    pub fn bytes(&mut self, b: &[u8]) {
        self.data.extend_from_slice(b);
    }

    pub fn fourcc(&mut self, c: &[u8; 4]) {
        self.bytes(c);
    }

    pub fn zeros(&mut self, n: usize) {
        self.data.resize(self.data.len().saturating_add(n), 0);
    }

    pub fn with_box(
        &mut self,
        typ: &[u8; 4],
        body: impl FnOnce(&mut W) -> Result<()>,
    ) -> Result<()> {
        let start = self.data.len();
        self.u32(0);
        self.fourcc(typ);
        body(self)?;
        let size = u32::try_from(self.data.len() - start)
            .map_err(|_| corrupt("BOX-SIZE", "an output box would exceed 4 GiB"))?;
        let dest = self
            .data
            .get_mut(start..start + 4)
            .ok_or_else(|| OxiError::internal("box size slot missing"))?;
        dest.copy_from_slice(&size.to_be_bytes());
        Ok(())
    }
}

impl Default for W {
    fn default() -> Self {
        Self::new()
    }
}

/// Seconds from `1.5`, `mm:ss` or `hh:mm:ss`.
pub fn parse_time(text: &str) -> Result<f64> {
    let text = text.trim();
    if let Ok(v) = text.parse::<f64>()
        && v.is_finite()
        && v >= 0.0
    {
        return Ok(v);
    }
    let parts: Vec<&str> = text.split(':').collect();
    if parts.len() == 2 || parts.len() == 3 {
        let mut secs = 0.0;
        for (i, part) in parts.iter().rev().enumerate() {
            let v: f64 = part.parse().map_err(|_| {
                usage("TIME", format!("could not read a time from `{text}`"))
                    .with_hint("use seconds, mm:ss or hh:mm:ss")
            })?;
            if !v.is_finite() || v < 0.0 {
                return Err(usage("TIME", format!("`{text}` is not a positive time")));
            }
            let scale = 60f64.powi(i32::try_from(i).unwrap_or(3));
            secs += v * scale;
        }
        if secs.is_finite() {
            return Ok(secs);
        }
    }
    Err(
        usage("TIME", format!("could not read a time from `{text}`"))
            .with_hint("use seconds, mm:ss or hh:mm:ss"),
    )
}

pub fn ticks_to_ms(ticks: u64, timescale: u32) -> u64 {
    if timescale == 0 {
        0
    } else {
        ticks.saturating_mul(1000) / u64::from(timescale)
    }
}

pub fn scale_ticks(ticks: u64, from: u32, to: u32) -> u64 {
    if from == 0 {
        0
    } else {
        ticks.saturating_mul(u64::from(to)) / u64::from(from)
    }
}
