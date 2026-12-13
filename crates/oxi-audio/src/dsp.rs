//! Signal processing on interleaved `f32` samples: time parsing, mixing,
//! resampling and loudness measurement.

use crate::{CHUNK_FRAMES, tick};
use oxi_core::ir::Audio;
use oxi_core::{Ctx, OxiError, Result};

// ---------------------------------------------------------------- time

/// Parse `90`, `90.5`, `1:30`, `01:30.250` or `1:02:03.5` into seconds.
pub(crate) fn parse_time(text: &str) -> Result<f64> {
    let bad = || {
        OxiError::usage("E-AUDIO-TIME", format!("`{text}` is not a time"))
            .with_hint("write seconds (`90.5`) or `mm:ss.mmm` (`01:30.500`)")
    };
    let parts: Vec<&str> = text.trim().split(':').collect();
    if parts.is_empty() || parts.len() > 3 {
        return Err(bad());
    }
    let mut secs = 0.0f64;
    let last = parts.len() - 1;
    for (i, part) in parts.iter().enumerate() {
        let part = part.trim();
        if part.is_empty() || part.starts_with('-') || part.starts_with('+') {
            return Err(bad());
        }
        let value: f64 = if i == last {
            part.parse().map_err(|_| bad())?
        } else {
            f64::from(part.parse::<u32>().map_err(|_| bad())?)
        };
        if i > 0 && value >= 60.0 {
            return Err(bad());
        }
        secs = secs * 60.0 + value;
    }
    if !secs.is_finite() || secs < 0.0 {
        return Err(bad());
    }
    Ok(secs)
}

/// The frame index closest to `secs` at `rate`, saturating.
pub(crate) fn frames_at(secs: f64, rate: u32) -> usize {
    let f = (secs * f64::from(rate)).round();
    if f <= 0.0 {
        0
    } else if f >= usize::MAX as f64 {
        usize::MAX
    } else {
        f as usize
    }
}

// ---------------------------------------------------------------- level

/// Linear gain for a level in decibels.
pub(crate) fn db_to_gain(db: f64) -> f64 {
    10f64.powf(db / 20.0)
}

/// Decibels for a linear gain, `-inf` for silence.
pub(crate) fn gain_to_db(gain: f64) -> f64 {
    if gain <= 0.0 {
        f64::NEG_INFINITY
    } else {
        20.0 * gain.log10()
    }
}

/// Multiply every sample by `gain`, clamping to -1..=1. Returns how many samples clipped.
pub(crate) fn apply_gain(ctx: &Ctx, audio: &mut Audio, gain: f32) -> Result<usize> {
    let ch = usize::from(audio.channels.max(1));
    let total = audio.frames();
    let mut clipped = 0usize;
    for (i, chunk) in audio.samples.chunks_mut(CHUNK_FRAMES * ch).enumerate() {
        tick(ctx, i * CHUNK_FRAMES, total)?;
        for s in chunk {
            let v = *s * gain;
            if v.abs() > 1.0 {
                clipped += 1;
            }
            *s = v.clamp(-1.0, 1.0);
        }
    }
    Ok(clipped)
}

// ---------------------------------------------------------------- channels

/// Remix interleaved samples from `from` to `to` channels.
///
/// - To mono: the average of all channels.
/// - From mono: the one channel copied to every output.
/// - Several to stereo: channel 1 to the left, 2 to the right, 3 (centre) to both
///   at -3 dB, a 4th channel of six or more (LFE) dropped, and any others to
///   alternate sides at -3 dB; each side is then scaled so it cannot clip.
/// - Otherwise: the first `to` channels, silent channels added when `to > from`.
pub(crate) fn remix(samples: &[f32], from: u16, to: u16) -> Vec<f32> {
    let (from, to) = (usize::from(from), usize::from(to));
    if from == to || from == 0 || to == 0 {
        return samples.to_vec();
    }
    let frames = samples.len() / from;
    // matrix[out][in]
    let mut matrix = vec![vec![0.0f32; from]; to];
    if to == 1 {
        for w in &mut matrix[0] {
            *w = 1.0 / from as f32;
        }
    } else if from == 1 {
        for row in &mut matrix {
            row[0] = 1.0;
        }
    } else if to == 2 {
        const MINUS_3DB: f32 = std::f32::consts::FRAC_1_SQRT_2;
        matrix[0][0] = 1.0;
        matrix[1][1] = 1.0;
        let mut side = 0;
        for i in 2..from {
            let (left, right) = if i == 2 {
                (MINUS_3DB, MINUS_3DB)
            } else if i == 3 && from >= 6 {
                // LFE: dropped.
                (0.0, 0.0)
            } else {
                side = 1 - side;
                if side == 1 {
                    (MINUS_3DB, 0.0)
                } else {
                    (0.0, MINUS_3DB)
                }
            };
            for (row, w) in matrix.iter_mut().zip([left, right]) {
                if let Some(cell) = row.get_mut(i) {
                    *cell = w;
                }
            }
        }
        for row in &mut matrix {
            let sum: f32 = row.iter().sum();
            if sum > 1.0 {
                for w in row.iter_mut() {
                    *w /= sum;
                }
            }
        }
    } else {
        for (o, row) in matrix.iter_mut().enumerate() {
            if let Some(w) = row.get_mut(o) {
                *w = 1.0;
            }
        }
    }
    let mut out = Vec::with_capacity(frames * to);
    for frame in samples.chunks_exact(from) {
        for row in &matrix {
            let v: f32 = row.iter().zip(frame).map(|(w, s)| w * s).sum();
            out.push(v.clamp(-1.0, 1.0));
        }
    }
    out
}

// ---------------------------------------------------------------- resampling

/// Resampler quality.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Quality {
    Fast,
    Medium,
    High,
}

impl Quality {
    pub(crate) fn parse(s: &str) -> Self {
        match s {
            "fast" => Self::Fast,
            "medium" => Self::Medium,
            _ => Self::High,
        }
    }
    /// (zero crossings per side, passband as a fraction of Nyquist, Kaiser beta)
    fn params(self) -> (f64, f64, f64) {
        match self {
            Self::Fast => (8.0, 0.85, 6.0),
            Self::Medium => (16.0, 0.91, 8.0),
            Self::High => (32.0, 0.945, 10.0),
        }
    }
}

/// Modified Bessel function of the first kind, order 0.
fn bessel_i0(x: f64) -> f64 {
    let mut sum = 1.0;
    let mut term = 1.0;
    let q = x * x / 4.0;
    for k in 1..64 {
        term *= q / (f64::from(k) * f64::from(k));
        sum += term;
        if term < sum * 1e-17 {
            break;
        }
    }
    sum
}

/// A Kaiser-windowed sinc low-pass, tabulated at `PHASES` points per input sample.
struct Kernel {
    /// Half-width in input samples.
    half: f64,
    table: Vec<f64>,
}

const PHASES: f64 = 256.0;

impl Kernel {
    fn new(from: u32, to: u32, quality: Quality) -> Self {
        let (zeros, pass, beta) = quality.params();
        let ratio = (f64::from(to) / f64::from(from)).min(1.0);
        // Cutoff in cycles per input sample.
        let fc = 0.5 * pass * ratio;
        let half = zeros / (2.0 * fc);
        let len = (half * PHASES).ceil() as usize + 2;
        let i0_beta = bessel_i0(beta);
        let table = (0..len)
            .map(|i| {
                let d = i as f64 / PHASES;
                if d > half {
                    return 0.0;
                }
                let x = 2.0 * fc * d;
                let sinc = if x == 0.0 {
                    1.0
                } else {
                    (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x)
                };
                let r = d / half;
                let window = bessel_i0(beta * (1.0 - r * r).max(0.0).sqrt()) / i0_beta;
                2.0 * fc * sinc * window
            })
            .collect();
        Self { half, table }
    }

    fn at(&self, d: f64) -> f64 {
        let pos = d.abs() * PHASES;
        let i = pos.floor() as usize;
        let frac = pos - pos.floor();
        match (self.table.get(i), self.table.get(i + 1)) {
            (Some(a), Some(b)) => a + (b - a) * frac,
            _ => 0.0,
        }
    }
}

/// Resample interleaved samples from `from` Hz to `to` Hz with a windowed-sinc filter.
pub(crate) fn resample(
    ctx: &Ctx,
    samples: &[f32],
    channels: u16,
    from: u32,
    to: u32,
    quality: Quality,
) -> Result<Vec<f32>> {
    let ch = usize::from(channels);
    if from == to || ch == 0 {
        return Ok(samples.to_vec());
    }
    if from == 0 || to == 0 {
        return Err(OxiError::usage(
            "E-AUDIO-RATE",
            "sample rates must be above zero",
        ));
    }
    let in_frames = samples.len() / ch;
    let out_frames_u = (in_frames as u128 * u128::from(to)).div_ceil(u128::from(from));
    let out_frames = usize::try_from(out_frames_u)
        .map_err(|_| OxiError::limit("decompressed", "the resampled audio is too large"))?;
    crate::check_pcm(ctx, out_frames.saturating_mul(ch))?;
    let kernel = Kernel::new(from, to, quality);
    let mut out = Vec::with_capacity(out_frames * ch);
    let mut weights: Vec<f64> = Vec::new();
    let mut acc = vec![0.0f64; ch];
    for n in 0..out_frames {
        if n % CHUNK_FRAMES == 0 {
            tick(ctx, n, out_frames)?;
        }
        let num = n as u128 * u128::from(from);
        let whole = (num / u128::from(to)) as f64;
        let frac = (num % u128::from(to)) as f64 / f64::from(to);
        let center = whole + frac;
        let first = (center - kernel.half).ceil().max(0.0) as usize;
        let last =
            ((center + kernel.half).floor().max(0.0) as usize).min(in_frames.saturating_sub(1));
        weights.clear();
        if in_frames > 0 && first <= last {
            for k in first..=last {
                weights.push(kernel.at(center - k as f64));
            }
        }
        acc.iter_mut().for_each(|a| *a = 0.0);
        for (j, w) in weights.iter().enumerate() {
            let base = (first + j) * ch;
            if let Some(frame) = samples.get(base..base + ch) {
                for (a, s) in acc.iter_mut().zip(frame) {
                    *a += w * f64::from(*s);
                }
            }
        }
        out.extend(acc.iter().map(|a| (*a as f32).clamp(-1.0, 1.0)));
    }
    Ok(out)
}

// ---------------------------------------------------------------- loudness

/// EBU R128 measurements.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Loudness {
    /// Integrated loudness in LUFS; `-inf` when everything is gated out.
    pub integrated: f64,
    /// Loudness range in LU.
    pub range: f64,
    /// Highest true peak over all channels, dBTP.
    pub true_peak_db: f64,
    /// Highest sample peak over all channels, dBFS.
    pub sample_peak_db: f64,
}

fn r128_err(e: ebur128::Error) -> OxiError {
    OxiError::unsupported(
        "E-AUDIO-LOUDNESS",
        format!("loudness cannot be measured for this audio: {e:?}"),
    )
}

/// Measure integrated loudness, loudness range, and true and sample peaks.
pub(crate) fn measure(ctx: &Ctx, audio: &Audio) -> Result<Loudness> {
    use ebur128::{EbuR128, Mode};
    let ch = usize::from(audio.channels);
    let mut meter = EbuR128::new(
        u32::from(audio.channels),
        audio.sample_rate,
        Mode::I | Mode::LRA | Mode::TRUE_PEAK | Mode::SAMPLE_PEAK,
    )
    .map_err(r128_err)?;
    let total = audio.frames();
    for (i, chunk) in audio.samples.chunks(CHUNK_FRAMES * ch).enumerate() {
        tick(ctx, i * CHUNK_FRAMES, total)?;
        meter.add_frames_f32(chunk).map_err(r128_err)?;
    }
    let mut tp = 0.0f64;
    let mut sp = 0.0f64;
    for c in 0..u32::from(audio.channels) {
        tp = tp.max(meter.true_peak(c).map_err(r128_err)?);
        sp = sp.max(meter.sample_peak(c).map_err(r128_err)?);
    }
    Ok(Loudness {
        integrated: meter.loudness_global().map_err(r128_err)?,
        range: meter.loudness_range().map_err(r128_err)?,
        true_peak_db: gain_to_db(tp),
        sample_peak_db: gain_to_db(sp),
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn times_parse() {
        assert_eq!(parse_time("90").unwrap(), 90.0);
        assert_eq!(parse_time("1.5").unwrap(), 1.5);
        assert!((parse_time("01:30.250").unwrap() - 90.25).abs() < 1e-9);
        assert!((parse_time("1:02:03.5").unwrap() - 3723.5).abs() < 1e-9);
        for bad in ["", "abc", "1:2:3:4", "-1", "1:75", "1::2", "nan", "inf"] {
            assert!(parse_time(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn remix_rules() {
        assert_eq!(remix(&[0.2, 0.4], 2, 1), vec![0.3f32]);
        assert_eq!(remix(&[0.5], 1, 2), vec![0.5f32, 0.5]);
        let five_one = [0.1, 0.2, 0.0, 1.0, 0.0, 0.0];
        let st = remix(&five_one, 6, 2);
        assert_eq!(st.len(), 2);
        assert!(st[0] > 0.0 && st[1] > 0.0);
    }
}
