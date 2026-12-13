//! Mono mix, linear resample, and a Slaney log-mel.
//!
//! The spectrum is a direct DFT, so [`log_mel_spectrogram`] accepts at most
//! 32_000 samples. It does not reflect-pad the way `torch.stft(..., center=True)`
//! does. With [`MelSpec::drop_last_frame`] it does drop the last frame, which
//! is the `stft[..., :-1]` step in OpenAI Whisper.

use oxi_core::{Ctx, OxiError, Result};

/// Log-mel settings. [`MelSpec::WHISPER`] is the unpadded Whisper front end.
#[derive(Debug, Clone, Copy)]
pub struct MelSpec {
    /// Samples per second.
    pub sample_rate: u32,
    /// DFT length.
    pub n_fft: usize,
    /// Hop between frames.
    pub hop: usize,
    /// Mel bands.
    pub n_mels: usize,
    /// Drop the last frame after the DFT.
    pub drop_last_frame: bool,
}

impl MelSpec {
    /// Whisper's 16 kHz, 400-point, hop-160, 80-band front end, without center padding.
    pub const WHISPER: Self = Self {
        sample_rate: 16_000,
        n_fft: 400,
        hop: 160,
        n_mels: 80,
        drop_last_frame: true,
    };
}

/// One Slaney mel weight. `bin` is an FFT bin `0..=n_fft/2`.
pub fn slaney_weight(
    sample_rate: u32,
    n_fft: usize,
    n_mels: usize,
    mel_i: usize,
    bin: usize,
) -> Result<f64> {
    if sample_rate == 0 || n_fft < 2 || n_mels == 0 || mel_i >= n_mels {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            "mel filter settings are empty",
        ));
    }
    let n_freq = n_fft / 2 + 1;
    if bin >= n_freq {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            "mel bin is past the Nyquist bin",
        ));
    }
    let hz = mel_hz(sample_rate, n_mels)?;
    let left = *hz.get(mel_i).ok_or_else(bad_mel)?;
    let mid = *hz.get(mel_i + 1).ok_or_else(bad_mel)?;
    let right = *hz.get(mel_i + 2).ok_or_else(bad_mel)?;
    let freq = bin as f64 * f64::from(sample_rate) / n_fft as f64;
    let lower = if mid > left {
        (freq - left) / (mid - left)
    } else {
        0.0
    };
    let upper = if right > mid {
        (right - freq) / (right - mid)
    } else {
        0.0
    };
    let mut weight = lower.min(upper);
    if weight < 0.0 {
        weight = 0.0;
    }
    let span = right - left;
    if span != 0.0 {
        weight *= 2.0 / span;
    }
    Ok(weight)
}

fn bad_mel() -> OxiError {
    OxiError::corrupt("E-ML-PREPROCESS", "mel filter edges are missing")
}

fn mel_hz(sample_rate: u32, n_mels: usize) -> Result<Vec<f64>> {
    let fmax = f64::from(sample_rate) / 2.0;
    let hi = hz_to_mel(fmax);
    let lo = hz_to_mel(0.0);
    let steps = n_mels + 2;
    let mut hz = Vec::with_capacity(steps);
    for i in 0..steps {
        let mel = lo + (hi - lo) * (i as f64) / (n_mels as f64 + 1.0);
        hz.push(mel_to_hz(mel));
    }
    Ok(hz)
}

fn hz_to_mel(hz: f64) -> f64 {
    let f_sp = 200.0 / 3.0;
    let min_log_hz = 1000.0;
    let min_log_mel = min_log_hz / f_sp;
    let logstep = 6.4_f64.ln() / 27.0;
    if hz < min_log_hz {
        hz / f_sp
    } else {
        min_log_mel + (hz / min_log_hz).ln() / logstep
    }
}

fn mel_to_hz(mel: f64) -> f64 {
    let f_sp = 200.0 / 3.0;
    let min_log_hz = 1000.0;
    let min_log_mel = min_log_hz / f_sp;
    let logstep = 6.4_f64.ln() / 27.0;
    if mel < min_log_mel {
        mel * f_sp
    } else {
        min_log_hz * (logstep * (mel - min_log_mel)).exp()
    }
}

/// Channels averaged into one. `samples` is interleaved.
pub fn mix_mono(samples: &[f32], channels: usize) -> Result<Vec<f32>> {
    if channels == 0 {
        return Err(OxiError::corrupt(
            "E-ML-AUDIO-EMPTY",
            "audio has no channels",
        ));
    }
    if !samples.len().is_multiple_of(channels) {
        return Err(OxiError::corrupt(
            "E-ML-AUDIO-SHAPE",
            "the sample count is not a multiple of the channel count",
        ));
    }
    if channels == 1 {
        return Ok(samples.to_vec());
    }
    let frames = samples.len() / channels;
    let mut out = Vec::with_capacity(frames);
    for frame in 0..frames {
        let mut acc = 0.0f32;
        for ch in 0..channels {
            let sample = samples.get(frame * channels + ch).copied().ok_or_else(|| {
                OxiError::corrupt("E-ML-AUDIO-SHAPE", "mix read past the sample buffer")
            })?;
            if !sample.is_finite() {
                return Err(OxiError::corrupt(
                    "E-ML-AUDIO-SAMPLE",
                    "a sample is not finite",
                ));
            }
            acc += sample;
        }
        out.push(acc / channels as f32);
    }
    Ok(out)
}

/// Linear resample. An equal rate returns a copy.
pub fn resample_linear(
    ctx: &Ctx,
    samples: &[f32],
    from_rate: u32,
    to_rate: u32,
) -> Result<Vec<f32>> {
    if from_rate == 0 || to_rate == 0 {
        return Err(OxiError::corrupt("E-ML-AUDIO-EMPTY", "sample rate is 0"));
    }
    if samples.is_empty() || from_rate == to_rate {
        return Ok(samples.to_vec());
    }
    let out_len_u = (samples.len() as u64)
        .checked_mul(u64::from(to_rate))
        .ok_or_else(|| OxiError::limit("input", "resampled audio does not fit in memory"))?
        / u64::from(from_rate);
    let out_len = usize::try_from(out_len_u)
        .map_err(|_| OxiError::limit("input", "resampled audio does not fit in memory"))?;
    let mut out = Vec::new();
    out.try_reserve(out_len).map_err(|_| {
        OxiError::limit("input", "resampled audio does not fit in memory")
            .with_hint("raise --limit-input")
    })?;
    let last = samples.len().saturating_sub(1);
    let from = f64::from(from_rate);
    let to = f64::from(to_rate);
    for i in 0..out_len {
        if i.is_multiple_of(4_096) {
            ctx.check_cancelled()?;
            ctx.progress(i as u64, out_len as u64, "frame");
        }
        let pos = i as f64 * from / to;
        let i0 = (pos.floor().max(0.0) as usize).min(last);
        let i1 = i0.saturating_add(1).min(last);
        let frac = (pos - i0 as f64).clamp(0.0, 1.0) as f32;
        let a = *samples.get(i0).ok_or_else(|| {
            OxiError::corrupt("E-ML-AUDIO-SHAPE", "resample read past the buffer")
        })?;
        let b = *samples.get(i1).ok_or_else(|| {
            OxiError::corrupt("E-ML-AUDIO-SHAPE", "resample read past the buffer")
        })?;
        out.push(a + (b - a) * frac);
    }
    if out_len > 0 {
        ctx.progress(out_len as u64, out_len as u64, "frame");
    }
    Ok(out)
}

/// Log-mel in row-major `frame * n_mels + band` order, after Whisper's
/// `log10` clamp, the `max - 8` floor, and `(x + 4) / 4`.
pub fn log_mel_spectrogram(ctx: &Ctx, samples: &[f32], spec: MelSpec) -> Result<Vec<f32>> {
    if spec.sample_rate == 0 || spec.n_fft < 2 || spec.hop == 0 || spec.n_mels == 0 {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            "mel settings need a sample rate, an FFT length, a hop and bands",
        ));
    }
    if samples.len() > 32_000 {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            "the reference mel DFT accepts at most 32000 samples",
        )
        .with_hint("this is a direct DFT used to lock the arithmetic, not a fast FFT"));
    }
    for (i, sample) in samples.iter().enumerate() {
        if i.is_multiple_of(4_096) {
            ctx.check_cancelled()?;
        }
        if !sample.is_finite() {
            return Err(OxiError::corrupt(
                "E-ML-AUDIO-SAMPLE",
                "a sample is not finite",
            ));
        }
    }
    let n_freq = spec.n_fft / 2 + 1;
    let mut bank = vec![0.0f64; spec.n_mels * n_freq];
    for mel_i in 0..spec.n_mels {
        for bin in 0..n_freq {
            let w = slaney_weight(spec.sample_rate, spec.n_fft, spec.n_mels, mel_i, bin)?;
            if let Some(slot) = bank.get_mut(mel_i * n_freq + bin) {
                *slot = w;
            }
        }
    }
    let window: Vec<f64> = (0..spec.n_fft)
        .map(|k| 0.5 - 0.5 * (2.0 * std::f64::consts::PI * k as f64 / spec.n_fft as f64).cos())
        .collect();
    let mut powers: Vec<Vec<f64>> = Vec::new();
    let mut start = 0usize;
    while start + spec.n_fft <= samples.len() {
        ctx.check_cancelled()?;
        let mut frame = Vec::with_capacity(spec.n_fft);
        for i in 0..spec.n_fft {
            let sample = samples
                .get(start + i)
                .copied()
                .ok_or_else(|| OxiError::corrupt("E-ML-AUDIO-SHAPE", "mel read past the buffer"))?;
            let w = window.get(i).copied().unwrap_or(0.0);
            frame.push(f64::from(sample) * w);
        }
        powers.push(rfft_power(&frame));
        start = start.saturating_add(spec.hop);
        ctx.progress(start as u64, samples.len() as u64, "frame");
    }
    if spec.drop_last_frame && !powers.is_empty() {
        powers.pop();
    }
    let mut linear = Vec::with_capacity(powers.len().saturating_mul(spec.n_mels));
    for power in &powers {
        for mel_i in 0..spec.n_mels {
            let mut acc = 0.0f64;
            for bin in 0..n_freq {
                let w = bank.get(mel_i * n_freq + bin).copied().unwrap_or(0.0);
                let p = power.get(bin).copied().unwrap_or(0.0);
                acc += w * p;
            }
            linear.push(acc);
        }
    }
    if linear.is_empty() {
        return Ok(Vec::new());
    }
    let mut logs: Vec<f64> = linear.iter().map(|v| v.max(1e-10).log10()).collect();
    let peak = logs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    for value in &mut logs {
        *value = value.max(peak - 8.0);
        *value = (*value + 4.0) / 4.0;
    }
    Ok(logs.iter().map(|v| *v as f32).collect())
}

fn rfft_power(frame: &[f64]) -> Vec<f64> {
    let n = frame.len();
    let mut out = vec![0.0; n / 2 + 1];
    for (k, bin) in out.iter_mut().enumerate() {
        let mut re = 0.0;
        let mut im = 0.0;
        for (t, x) in frame.iter().enumerate() {
            let ang = -2.0 * std::f64::consts::PI * k as f64 * t as f64 / n as f64;
            re += x * ang.cos();
            im += x * ang.sin();
        }
        *bin = re * re + im * im;
    }
    out
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    fn near(got: f64, expect: f64) {
        assert!((got - expect).abs() < 1e-6, "{got} != {expect}");
    }

    #[test]
    fn slaney_weights_match_an_independent_filterbank() {
        near(slaney_weight(8, 4, 2, 0, 1).unwrap(), 0.375);
        near(slaney_weight(8, 4, 2, 1, 1).unwrap(), 0.375);
        near(slaney_weight(16_000, 400, 80, 0, 1).unwrap(), 0.024_862_59);
        near(
            slaney_weight(16_000, 400, 80, 10, 10).unwrap(),
            0.019_908_22,
        );
        near(
            slaney_weight(16_000, 400, 80, 40, 42).unwrap(),
            0.005_411_11,
        );
        near(
            slaney_weight(16_000, 400, 80, 40, 43).unwrap(),
            0.014_735_57,
        );
        near(
            slaney_weight(16_000, 400, 80, 79, 191).unwrap(),
            0.002_698_38,
        );
        near(
            slaney_weight(16_000, 400, 80, 79, 192).unwrap(),
            0.003_164_71,
        );
    }

    #[test]
    fn tiny_log_mel_matches_the_reference_values() {
        let samples: Vec<f32> = (0..8)
            .map(|n| (2.0 * std::f32::consts::PI * n as f32 / 8.0).sin())
            .collect();
        let spec = MelSpec {
            sample_rate: 8,
            n_fft: 4,
            hop: 2,
            n_mels: 2,
            drop_last_frame: true,
        };
        let mel = log_mel_spectrogram(&ctx(), &samples, spec).unwrap();
        let expect = [0.893_507_8_f32, 0.893_507_8, 0.818_250_3, 0.818_250_3];
        assert_eq!(mel.len(), expect.len());
        for (got, exp) in mel.iter().zip(expect.iter()) {
            assert!((got - exp).abs() < 1e-4, "{got} != {exp}");
        }
    }

    #[test]
    fn whisper_shaped_sine_matches_the_reference_bins() {
        let samples: Vec<f32> = (0..1600)
            .map(|n| (2.0 * std::f32::consts::PI * 440.0 * n as f32 / 16_000.0).sin())
            .collect();
        let mel = log_mel_spectrogram(&ctx(), &samples, MelSpec::WHISPER).unwrap();
        assert_eq!(mel.len(), 7 * 80);
        let at = |frame: usize, band: usize| mel[frame * 80 + band];
        let check = |got: f32, exp: f32| assert!((got - exp).abs() < 2e-3, "{got} != {exp}");
        check(at(0, 0), -0.411_281_23);
        check(at(3, 10), 1.499_252_9);
        check(at(3, 20), -0.411_281_23);
        check(at(3, 40), -0.411_281_23);
    }

    #[test]
    fn a_non_finite_sample_and_a_zero_hop_are_errors() {
        let err =
            log_mel_spectrogram(&ctx(), &[0.0, f32::NAN, 0.0, 0.0], MelSpec::WHISPER).unwrap_err();
        assert_eq!(err.code, "E-ML-AUDIO-SAMPLE");
        let spec = MelSpec {
            hop: 0,
            ..MelSpec::WHISPER
        };
        assert_eq!(
            log_mel_spectrogram(&ctx(), &[0.0; 8], spec)
                .unwrap_err()
                .code,
            "E-ML-PREPROCESS"
        );
    }

    #[test]
    fn stereo_averages_and_eight_khz_doubles() {
        let mono = mix_mono(&[1.0, 3.0, 5.0, 7.0], 2).unwrap();
        assert_eq!(mono, vec![2.0, 6.0]);
        let up = resample_linear(&ctx(), &[0.0, 1.0], 8_000, 16_000).unwrap();
        assert_eq!(up.len(), 4);
        assert!((up[0] - 0.0).abs() < 1e-6);
        assert!((up[1] - 0.5).abs() < 1e-6);
        assert!((up[2] - 1.0).abs() < 1e-6);
        assert!((up[3] - 1.0).abs() < 1e-6);
        assert_eq!(
            resample_linear(&ctx(), &[0.25], 16_000, 16_000).unwrap(),
            vec![0.25]
        );
    }

    #[test]
    fn a_ragged_channel_buffer_is_an_error() {
        assert_eq!(
            mix_mono(&[1.0, 2.0, 3.0], 2).unwrap_err().code,
            "E-ML-AUDIO-SHAPE"
        );
    }
}
