//! Whisper's audio front end: band-limited resampling to 16 kHz mono and the
//! 80-band log-mel spectrogram of one 30-second window.
//!
//! The spectrogram follows `WhisperFeatureExtractor` and OpenAI's
//! `log_mel_spectrogram`: a 400-point periodic Hann window, hop 160, reflect
//! padding of 200 samples on each side (`torch.stft(center=True)`), the power
//! spectrum, Slaney mel filters from 0 to 8 kHz, the last frame dropped,
//! `log10(max(x, 1e-10))`, a floor of `max - 8`, then `(x + 4) / 4`.

use crate::preprocess::slaney_weight;
use oxi_core::{Ctx, OxiError, Result};

/// Sample rate the models take.
pub(crate) const SAMPLE_RATE: u32 = 16_000;
/// FFT length.
pub(crate) const N_FFT: usize = 400;
/// Hop between frames.
pub(crate) const HOP: usize = 160;
/// Samples in one 30-second window.
pub(crate) const N_SAMPLES: usize = 480_000;
/// Mel frames in one window.
pub(crate) const N_FRAMES: usize = N_SAMPLES / HOP;

const N_FREQ: usize = N_FFT / 2 + 1;

/// Precomputed tables for one band count.
pub(crate) struct MelFrontEnd {
    n_mels: usize,
    /// `[N_FREQ][N_FFT]` cosines and sines of the DFT, row per bin.
    cos: Vec<f32>,
    sin: Vec<f32>,
    /// Periodic Hann window.
    window: Vec<f32>,
    /// `[n_mels][N_FREQ]` Slaney filters.
    bank: Vec<f32>,
}

impl MelFrontEnd {
    pub(crate) fn new(n_mels: usize) -> Result<Self> {
        if !(1..=256).contains(&n_mels) {
            return Err(OxiError::corrupt(
                "E-ML-PREPROCESS",
                format!("{n_mels} mel bands is outside 1 to 256"),
            ));
        }
        let mut cos = Vec::with_capacity(N_FREQ * N_FFT);
        let mut sin = Vec::with_capacity(N_FREQ * N_FFT);
        for k in 0..N_FREQ {
            for t in 0..N_FFT {
                // Reduce k*t mod N first so the angle stays small and exact.
                let phase = (k * t) % N_FFT;
                let ang = 2.0 * std::f64::consts::PI * phase as f64 / N_FFT as f64;
                cos.push(ang.cos() as f32);
                sin.push(ang.sin() as f32);
            }
        }
        let window = (0..N_FFT)
            .map(|k| {
                (0.5 - 0.5 * (2.0 * std::f64::consts::PI * k as f64 / N_FFT as f64).cos()) as f32
            })
            .collect();
        let mut bank = Vec::with_capacity(n_mels * N_FREQ);
        for mel in 0..n_mels {
            for bin in 0..N_FREQ {
                bank.push(slaney_weight(SAMPLE_RATE, N_FFT, n_mels, mel, bin)? as f32);
            }
        }
        Ok(Self {
            n_mels,
            cos,
            sin,
            window,
            bank,
        })
    }

    pub(crate) fn n_mels(&self) -> usize {
        self.n_mels
    }

    /// Log-mel of `samples` (16 kHz mono, at most one window; shorter input is
    /// zero-padded to 30 s). Returns `[n_mels][N_FRAMES]`, row-major, the
    /// layout of the encoder's `[1, n_mels, 3000]` input.
    pub(crate) fn window_features(&self, ctx: &Ctx, samples: &[f32]) -> Result<Vec<f32>> {
        if samples.len() > N_SAMPLES {
            return Err(OxiError::internal("a mel window is longer than 30 s"));
        }
        let mut padded = vec![0.0f32; N_SAMPLES];
        if let Some(dst) = padded.get_mut(..samples.len()) {
            dst.copy_from_slice(samples);
        }
        let frames = self.power_frames(ctx, &padded, true)?;
        self.log_mel(ctx, &frames, N_FRAMES)
    }

    /// Power spectra `[frames][N_FREQ]` after dropping the last frame.
    /// `center` reflect-pads `N_FFT / 2` samples on each side.
    pub(crate) fn power_frames(
        &self,
        ctx: &Ctx,
        samples: &[f32],
        center: bool,
    ) -> Result<Vec<f32>> {
        let pad = if center { N_FFT / 2 } else { 0 };
        if center && samples.len() <= pad {
            return Err(OxiError::corrupt(
                "E-ML-PREPROCESS",
                "too few samples to reflect-pad the spectrogram",
            ));
        }
        let total = samples.len().saturating_add(2 * pad);
        if total < N_FFT {
            return Ok(Vec::new());
        }
        let n_frames = (total - N_FFT) / HOP + 1;
        // Drop the last frame, as `stft[..., :-1]` does.
        let keep = n_frames.saturating_sub(1);
        let at = |i: usize| -> f32 {
            // Index into the virtually padded signal.
            let len = samples.len();
            let j = if i < pad {
                pad - i
            } else if i - pad < len {
                i - pad
            } else {
                // Reflect off the last sample.
                let over = i - pad - len;
                len.saturating_sub(2).saturating_sub(over)
            };
            samples.get(j).copied().unwrap_or(0.0)
        };
        let mut out = vec![0.0f32; keep * N_FREQ];
        let mut frame = [0.0f32; N_FFT];
        for f in 0..keep {
            if f % 256 == 0 {
                ctx.check_cancelled()?;
            }
            let start = f * HOP;
            for (t, slot) in frame.iter_mut().enumerate() {
                let w = self.window.get(t).copied().unwrap_or(0.0);
                *slot = at(start + t) * w;
            }
            let row = out
                .get_mut(f * N_FREQ..(f + 1) * N_FREQ)
                .ok_or_else(|| OxiError::internal("mel frame out of range"))?;
            for (k, power) in row.iter_mut().enumerate() {
                let (Some(c), Some(s)) = (
                    self.cos.get(k * N_FFT..(k + 1) * N_FFT),
                    self.sin.get(k * N_FFT..(k + 1) * N_FFT),
                ) else {
                    return Err(OxiError::internal("DFT table out of range"));
                };
                let mut re = 0.0f32;
                let mut im = 0.0f32;
                for ((x, cv), sv) in frame.iter().zip(c).zip(s) {
                    re += x * cv;
                    im += x * sv;
                }
                *power = re * re + im * im;
            }
        }
        Ok(out)
    }

    /// Mel filter, log10, clamp and scale. `frames` is `[n][N_FREQ]`; the
    /// result is `[n_mels][width]` with frames past `n` filled as silence
    /// would be after scaling.
    pub(crate) fn log_mel(&self, ctx: &Ctx, frames: &[f32], width: usize) -> Result<Vec<f32>> {
        let n = frames.len() / N_FREQ;
        if n > width {
            return Err(OxiError::internal("more mel frames than the output width"));
        }
        let mut out = vec![0.0f32; self.n_mels * width];
        let mut peak = f32::NEG_INFINITY;
        for f in 0..n {
            if f % 256 == 0 {
                ctx.check_cancelled()?;
            }
            let power = frames
                .get(f * N_FREQ..(f + 1) * N_FREQ)
                .ok_or_else(|| OxiError::internal("mel frame out of range"))?;
            for m in 0..self.n_mels {
                let filt = self
                    .bank
                    .get(m * N_FREQ..(m + 1) * N_FREQ)
                    .ok_or_else(|| OxiError::internal("mel bank out of range"))?;
                let acc: f32 = filt.iter().zip(power).map(|(w, p)| w * p).sum();
                let v = acc.max(1e-10).log10();
                if !v.is_finite() {
                    return Err(OxiError::corrupt(
                        "E-ML-AUDIO-SAMPLE",
                        "the spectrogram is not finite",
                    ));
                }
                peak = peak.max(v);
                if let Some(slot) = out.get_mut(m * width + f) {
                    *slot = v;
                }
            }
        }
        if n == 0 {
            peak = -10.0;
        }
        let floor = peak - 8.0;
        for m in 0..self.n_mels {
            for f in 0..width {
                if let Some(slot) = out.get_mut(m * width + f) {
                    let v = if f < n { *slot } else { -10.0 };
                    *slot = (v.max(floor) + 4.0) / 4.0;
                }
            }
        }
        Ok(out)
    }
}

/// Mono, 16 kHz view of interleaved audio (or one channel at another rate). Each window is resampled on
/// demand with a windowed-sinc low-pass, so memory stays at one window.
pub(crate) struct Resampler<'a> {
    samples: &'a [f32],
    channels: usize,
    frames: usize,
    from: u32,
    to: u32,
    /// Only this channel, instead of the mean of all of them.
    channel: Option<usize>,
    /// Output samples at the target rate.
    pub(crate) len: usize,
}

/// Zero crossings of the sinc on each side.
const SINC_ZEROS: f64 = 16.0;

impl<'a> Resampler<'a> {
    pub(crate) fn new(samples: &'a [f32], channels: usize, from: u32) -> Result<Self> {
        if channels == 0 || from == 0 {
            return Err(OxiError::corrupt(
                "E-ML-AUDIO-EMPTY",
                "audio has no channels or a sample rate of 0",
            ));
        }
        if !samples.len().is_multiple_of(channels) {
            return Err(OxiError::corrupt(
                "E-ML-AUDIO-SHAPE",
                "the sample count is not a multiple of the channel count",
            ));
        }
        let frames = samples.len() / channels;
        let len_u = (frames as u64)
            .checked_mul(u64::from(SAMPLE_RATE))
            .ok_or_else(|| OxiError::limit("input", "resampled audio is too long"))?
            / u64::from(from);
        let len = usize::try_from(len_u)
            .map_err(|_| OxiError::limit("input", "resampled audio is too long"))?;
        Ok(Self {
            samples,
            channels,
            frames,
            from,
            to: SAMPLE_RATE,
            channel: None,
            len,
        })
    }

    /// Channel `ch` at `to` Hz instead of the 16 kHz mono mix.
    pub(crate) fn channel_at(mut self, ch: usize, to: u32) -> Result<Self> {
        let len = (self.frames as u64)
            .checked_mul(u64::from(to))
            .ok_or_else(|| OxiError::limit("input", "resampled audio is too long"))?
            / u64::from(self.from);
        self.len = usize::try_from(len)
            .map_err(|_| OxiError::limit("input", "resampled audio is too long"))?;
        self.to = to;
        self.channel = Some(ch.min(self.channels - 1));
        Ok(self)
    }

    fn mono(&self, frame: usize) -> f32 {
        let base = frame * self.channels;
        if let Some(ch) = self.channel {
            return self.samples.get(base + ch).copied().unwrap_or(0.0);
        }
        let Some(chunk) = self.samples.get(base..base + self.channels) else {
            return 0.0;
        };
        chunk.iter().sum::<f32>() / self.channels as f32
    }

    /// Output samples `start..start + count` (clipped at the end).
    pub(crate) fn window(&self, ctx: &Ctx, start: usize, count: usize) -> Result<Vec<f32>> {
        let end = start.saturating_add(count).min(self.len);
        let start = start.min(end);
        let mut out = Vec::with_capacity(end - start);
        if self.from == self.to {
            for i in start..end {
                out.push(self.mono(i));
            }
            return Ok(out);
        }
        let ratio = f64::from(self.to) / f64::from(self.from);
        // Low-pass at the lower Nyquist frequency.
        let cutoff = ratio.min(1.0);
        let half = (SINC_ZEROS / cutoff).ceil() as i64;
        let frames = self.frames as i64;
        for (n, i) in (start..end).enumerate() {
            if n % 16_384 == 0 {
                ctx.check_cancelled()?;
            }
            let pos = i as f64 / ratio;
            let centre = pos.floor() as i64;
            let mut acc = 0.0f64;
            let mut norm = 0.0f64;
            for j in (centre - half + 1)..=(centre + half) {
                let x = (pos - j as f64) * cutoff;
                if x.abs() >= SINC_ZEROS {
                    continue;
                }
                let sinc = if x.abs() < 1e-9 {
                    1.0
                } else {
                    let px = std::f64::consts::PI * x;
                    px.sin() / px
                };
                // Hann taper over +-SINC_ZEROS.
                let taper = 0.5 + 0.5 * (std::f64::consts::PI * x / SINC_ZEROS).cos();
                let w = sinc * taper;
                norm += w;
                if (0..frames).contains(&j) {
                    acc += w * f64::from(self.mono(j as usize));
                }
            }
            let v = if norm.abs() > 1e-12 { acc / norm } else { 0.0 };
            out.push(v as f32);
        }
        Ok(out)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use crate::preprocess::{MelSpec, log_mel_spectrogram};
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    fn sine(hz: f32, n: usize, rate: f32) -> Vec<f32> {
        (0..n)
            .map(|i| 0.5 * (2.0 * std::f32::consts::PI * hz * i as f32 / rate).sin())
            .collect()
    }

    /// Without centre padding the table DFT gives the same log-mel as the
    /// f64 reference DFT in `preprocess`, value for value.
    #[test]
    fn table_dft_matches_the_reference_log_mel() {
        let c = ctx();
        let fe = MelFrontEnd::new(80).unwrap();
        let mut sig = sine(440.0, 8_000, 16_000.0);
        for (i, s) in sig.iter_mut().enumerate() {
            *s += 0.2 * (2.0 * std::f32::consts::PI * 3_100.0 * i as f32 / 16_000.0).cos();
        }
        let reference = log_mel_spectrogram(&c, &sig, MelSpec::WHISPER).unwrap();
        let frames = fe.power_frames(&c, &sig, false).unwrap();
        let n = frames.len() / N_FREQ;
        assert_eq!(n, (8_000 - N_FFT) / HOP); // one frame dropped
        let ours = fe.log_mel(&c, &frames, n).unwrap();
        assert_eq!(reference.len(), ours.len());
        // reference is [frame][mel]; ours is [mel][frame].
        let mut worst = 0.0f32;
        for f in 0..n {
            for m in 0..80 {
                let a = reference[f * 80 + m];
                let b = ours[m * n + f];
                worst = worst.max((a - b).abs());
            }
        }
        assert!(worst < 2e-3, "max difference {worst}");
    }

    #[test]
    fn a_full_window_has_3000_frames_and_peaks_in_the_right_band() {
        let c = ctx();
        let fe = MelFrontEnd::new(80).unwrap();
        let sig = sine(1_000.0, N_SAMPLES, 16_000.0);
        let mel = fe.window_features(&c, &sig).unwrap();
        assert_eq!(mel.len(), 80 * N_FRAMES);
        // Highest value of frame 1500: the band whose centre is nearest 1 kHz.
        let col: Vec<f32> = (0..80).map(|m| mel[m * N_FRAMES + 1_500]).collect();
        let best = col
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .unwrap()
            .0;
        // Centre of each band: its heaviest FFT bin (40 Hz per bin).
        let centres: Vec<f64> = (0..80)
            .map(|m| {
                let row = &fe.bank[m * N_FREQ..(m + 1) * N_FREQ];
                (0..N_FREQ)
                    .max_by(|&a, &b| row[a].total_cmp(&row[b]))
                    .unwrap() as f64
                    * 40.0
            })
            .collect();
        assert!(
            (centres[best] - 1_000.0).abs() <= 80.0,
            "band {best} centred at {}",
            centres[best]
        );
        // Every value respects the max-8 floor and the scaling.
        let peak = mel.iter().copied().fold(f32::MIN, f32::max);
        assert!(mel.iter().all(|v| *v >= peak - 2.0 - 1e-5));
    }

    #[test]
    fn silence_is_flat_at_minus_one_and_a_half() {
        let c = ctx();
        let fe = MelFrontEnd::new(80).unwrap();
        let mel = fe.window_features(&c, &[0.0; 1_000]).unwrap();
        assert!(mel.iter().all(|v| (*v - (-1.5)).abs() < 1e-6));
        // Short audio is zero-padded: the tail columns equal the floor.
        let mel = fe
            .window_features(&c, &sine(500.0, 16_000, 16_000.0))
            .unwrap();
        let peak = mel.iter().copied().fold(f32::MIN, f32::max);
        assert!((mel[N_FRAMES - 1] - (peak - 2.0)).abs() < 1e-5);
    }

    #[test]
    fn resampling_keeps_a_tone_and_removes_an_alias() {
        let c = ctx();
        // 1 kHz at 44.1 kHz stereo -> 16 kHz: still 1 kHz, same amplitude.
        let mono = sine(1_000.0, 44_100, 44_100.0);
        let stereo: Vec<f32> = mono.iter().flat_map(|s| [*s, *s]).collect();
        let r = Resampler::new(&stereo, 2, 44_100).unwrap();
        assert_eq!(r.len, 16_000);
        let out = r.window(&c, 0, 16_000).unwrap();
        let expect = sine(1_000.0, 16_000, 16_000.0);
        let err = out[200..15_800]
            .iter()
            .zip(&expect[200..15_800])
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(err < 0.01, "tone error {err}");
        // 12 kHz cannot exist at 16 kHz; it must be filtered, not folded to 4 kHz.
        let high = sine(12_000.0, 44_100, 44_100.0);
        let r = Resampler::new(&high, 1, 44_100).unwrap();
        let out = r.window(&c, 0, 16_000).unwrap();
        let rms = (out[200..15_800].iter().map(|v| v * v).sum::<f32>() / 15_600.0).sqrt();
        assert!(rms < 0.01, "alias rms {rms}");
        // A window past the end is empty; one across the end is clipped.
        assert!(r.window(&c, 20_000, 10).unwrap().is_empty());
        assert_eq!(r.window(&c, 15_990, 100).unwrap().len(), 10);
    }

    #[test]
    fn bad_shapes_are_errors() {
        assert!(Resampler::new(&[0.0; 3], 2, 16_000).is_err());
        assert!(Resampler::new(&[0.0; 4], 0, 16_000).is_err());
        assert!(Resampler::new(&[0.0; 4], 1, 0).is_err());
        assert!(MelFrontEnd::new(0).is_err());
        let fe = MelFrontEnd::new(80).unwrap();
        assert!(
            fe.window_features(&ctx(), &vec![0.0; N_SAMPLES + 1])
                .is_err()
        );
    }
}
