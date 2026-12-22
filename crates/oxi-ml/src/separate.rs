//! Music source separation with Open-Unmix (UMX-HQ) through `rten`.
//!
//! Each model estimates the magnitude of one part (`[1, 2, 2049, frames]` in,
//! the same shape out) of a 44.1 kHz stereo STFT: 4096-point periodic Hann,
//! hop 1024, centred with reflect padding, as `torch.stft` does. The estimates
//! become power-ratio masks that add up to 1 in every bin, so the parts add up
//! to the mix; the mix phase is kept. The model sees the song in overlapping
//! chunks whose masks are cross-faded, so memory does not grow with length
//! except for the parts themselves.

use crate::infer::{guarded, infer_err};
use oxi_core::{Ctx, OxiError, Result};
use rten::{Model, ValueOrView};
use rten_tensor::prelude::*;
use rten_tensor::{NdTensor, Tensor};

/// Rate the models were trained at.
pub(crate) const SAMPLE_RATE: u32 = 44_100;
const N_FFT: usize = 4_096;
const HOP: usize = 1_024;
const BINS: usize = N_FFT / 2 + 1;
/// STFT frames per model run (about 12 s).
const CHUNK: usize = 512;
/// Frames neighbouring chunks share (about 1.5 s).
const OVERLAP: usize = 64;

/// In-place radix-2 FFT of [`N_FFT`] complex points.
struct Fft {
    cos: Vec<f32>,
    sin: Vec<f32>,
}

impl Fft {
    fn new() -> Self {
        let step = -2.0 * std::f64::consts::PI / N_FFT as f64;
        let (mut cos, mut sin) = (Vec::new(), Vec::new());
        for k in 0..N_FFT / 2 {
            cos.push((step * k as f64).cos() as f32);
            sin.push((step * k as f64).sin() as f32);
        }
        Self { cos, sin }
    }

    /// `re` and `im` hold [`N_FFT`] values each. `inverse` conjugates the
    /// twiddles and does not divide by the length.
    fn run(&self, re: &mut [f32], im: &mut [f32], inverse: bool) {
        debug_assert!(re.len() == N_FFT && im.len() == N_FFT);
        let shift = usize::BITS - N_FFT.trailing_zeros();
        for i in 0..N_FFT {
            let j = i.reverse_bits() >> shift;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut len = 2;
        while len <= N_FFT {
            let half = len / 2;
            let stride = N_FFT / len;
            for start in (0..N_FFT).step_by(len) {
                for k in 0..half {
                    let wr = self.cos[k * stride];
                    let wi = if inverse {
                        -self.sin[k * stride]
                    } else {
                        self.sin[k * stride]
                    };
                    let (a, b) = (start + k, start + k + half);
                    let tr = re[b] * wr - im[b] * wi;
                    let ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
            }
            len *= 2;
        }
    }
}

/// STFT and inverse STFT of a stereo signal, both channels in one FFT.
struct Stft {
    fft: Fft,
    window: Vec<f32>,
}

/// One frame of a stereo spectrum: `[left re, left im, right re, right im]`,
/// each [`BINS`] long.
type Spectrum = [Vec<f32>; 4];

/// Index into a signal of `len` samples mirrored at both ends.
fn reflect(i: i64, len: usize) -> usize {
    if len < 2 {
        return 0;
    }
    let period = 2 * (len as i64 - 1);
    let m = i.rem_euclid(period);
    let m = if m >= len as i64 { period - m } else { m };
    m as usize
}

impl Stft {
    fn new() -> Self {
        let window = (0..N_FFT)
            .map(|i| {
                let a = 2.0 * std::f64::consts::PI * i as f64 / N_FFT as f64;
                (0.5 - 0.5 * a.cos()) as f32
            })
            .collect();
        Self {
            fft: Fft::new(),
            window,
        }
    }

    /// Frame `t`, centred on sample `t * HOP`.
    fn forward(&self, mix: &[Vec<f32>; 2], t: usize) -> Spectrum {
        let len = mix[0].len();
        let start = (t * HOP) as i64 - (N_FFT / 2) as i64;
        let (mut re, mut im) = (vec![0.0f32; N_FFT], vec![0.0f32; N_FFT]);
        for j in 0..N_FFT {
            let at = reflect(start + j as i64, len);
            re[j] = mix[0].get(at).copied().unwrap_or(0.0) * self.window[j];
            im[j] = mix[1].get(at).copied().unwrap_or(0.0) * self.window[j];
        }
        self.fft.run(&mut re, &mut im, false);
        let mut out: Spectrum = std::array::from_fn(|_| vec![0.0; BINS]);
        for k in 0..BINS {
            let n = (N_FFT - k) % N_FFT;
            out[0][k] = 0.5 * (re[k] + re[n]);
            out[1][k] = 0.5 * (im[k] - im[n]);
            out[2][k] = 0.5 * (im[k] + im[n]);
            out[3][k] = 0.5 * (re[n] - re[k]);
        }
        out
    }

    /// Add the windowed inverse of frame `t`, scaled per bin by `mask`
    /// (`[left, right]`, each [`BINS`] long), into interleaved `out`.
    fn add_inverse(&self, spec: &Spectrum, mask: &[f32], t: usize, out: &mut [f32]) {
        let (ml, mr) = mask.split_at(BINS);
        let (mut re, mut im) = (vec![0.0f32; N_FFT], vec![0.0f32; N_FFT]);
        for k in 0..BINS {
            let (lr, li) = (spec[0][k] * ml[k], spec[1][k] * ml[k]);
            let (rr, ri) = (spec[2][k] * mr[k], spec[3][k] * mr[k]);
            re[k] = lr - ri;
            im[k] = li + rr;
            if k > 0 && k < N_FFT / 2 {
                re[N_FFT - k] = lr + ri;
                im[N_FFT - k] = rr - li;
            }
        }
        self.fft.run(&mut re, &mut im, true);
        let start = (t * HOP) as i64 - (N_FFT / 2) as i64;
        let scale = 1.0 / N_FFT as f32;
        for j in 0..N_FFT {
            let Ok(at) = usize::try_from(start + j as i64) else {
                continue;
            };
            let w = self.window[j] * scale;
            if let Some([l, r]) = out.get_mut(at * 2..at * 2 + 2) {
                *l += re[j] * w;
                *r += im[j] * w;
            }
        }
    }

    /// Divide `out` by the summed squared windows of the frames over each sample.
    fn normalise(&self, out: &mut [f32], frames: usize) {
        for (s, pair) in out.as_chunks_mut::<2>().0.iter_mut().enumerate() {
            let at = s + N_FFT / 2;
            let first = if at >= N_FFT {
                (at - N_FFT) / HOP + 1
            } else {
                0
            };
            let last = (at / HOP).min(frames - 1);
            let mut sum = 0.0f32;
            for t in first..=last {
                let w = self.window[at - t * HOP];
                sum += w * w;
            }
            if sum > 1e-8 {
                for v in pair {
                    *v /= sum;
                }
            }
        }
    }
}

/// The magnitude one model estimates for `mags` (`[1, 2, BINS, frames]`).
fn estimate(model: &Model, mags: &Tensor<f32>, shape: [usize; 4]) -> Result<NdTensor<f32, 4>> {
    let out = guarded("separating the audio", || {
        model.run_one(ValueOrView::from(mags.view()), None)
    })?
    .map_err(|err| infer_err(format!("the separation model failed: {err}")))?;
    let out: NdTensor<f32, 4> = out
        .try_into()
        .map_err(|_| infer_err("the separation model did not return a 4-D float tensor"))?;
    if out.shape() != shape {
        return Err(infer_err(format!(
            "the separation model returned {:?}; expected {shape:?}",
            out.shape()
        ))
        .with_hint("use the Open-Unmix models listed in MODELS.md"));
    }
    if out.iter().any(|v| !v.is_finite()) {
        return Err(infer_err(
            "the separation model returned a value that is not finite",
        ));
    }
    Ok(out)
}

/// Split stereo 44.1 kHz audio. With one model the result is
/// `[its part, everything else]`; with several it is one part per model. Each
/// part is interleaved stereo of the mix's length, and they add up to the mix.
pub(crate) fn separate(ctx: &Ctx, models: &[Model], mix: &[Vec<f32>; 2]) -> Result<Vec<Vec<f32>>> {
    let len = mix[0].len();
    let parts = models.len().max(2);
    let frames = 1 + len / HOP;
    let stft = Stft::new();
    let samples = len
        .checked_mul(2)
        .ok_or_else(|| OxiError::limit("input", "the audio is too long"))?;
    let mut out = Vec::new();
    for _ in 0..parts {
        let mut part: Vec<f32> = Vec::new();
        part.try_reserve_exact(samples).map_err(|_| {
            OxiError::limit("input", "the separated parts do not fit in memory")
                .with_hint("use a shorter clip")
        })?;
        part.resize(samples, 0.0);
        out.push(part);
    }

    // Masks of one frame: parts x channels x bins.
    let row = parts * 2 * BINS;
    let step = CHUNK - OVERLAP;
    let total = 1 + frames.saturating_sub(CHUNK).div_ceil(step);
    let synth = |from: usize, masks: &[f32], out: &mut [Vec<f32>]| {
        for (i, masks) in masks.chunks_exact(row).enumerate() {
            let t = from + i;
            let spec = stft.forward(mix, t);
            for (mask, out) in masks
                .as_chunks::<{ 2 * BINS }>()
                .0
                .iter()
                .zip(out.iter_mut())
            {
                stft.add_inverse(&spec, mask, t, out);
            }
        }
    };
    // Masks of frames `held_from..` that a later chunk may still change.
    let mut held: Vec<f32> = Vec::new();
    let mut held_from = 0usize;
    for chunk in 0..total {
        ctx.check_cancelled()?;
        ctx.progress(chunk as u64, total as u64, "chunk");
        // The last chunk ends at the last frame, so that it has full context.
        let a = (chunk * step).min(frames.saturating_sub(CHUNK));
        let n = CHUNK.min(frames - a);
        let shape = [1, 2, BINS, n];
        let mut mags = vec![0.0f32; 2 * BINS * n];
        for t in 0..n {
            let spec = stft.forward(mix, a + t);
            for c in 0..2 {
                for k in 0..BINS {
                    mags[(c * BINS + k) * n + t] = spec[2 * c][k].hypot(spec[2 * c + 1][k]);
                }
            }
        }
        let mags = Tensor::from_data(&shape, mags);
        let mut masks = vec![0.0f32; n * row];
        let mut power = Vec::with_capacity(models.len());
        for model in models {
            ctx.check_cancelled()?;
            power.push(estimate(model, &mags, shape)?);
        }
        for t in 0..n {
            for c in 0..2 {
                for k in 0..BINS {
                    let at = |p: usize| t * row + p * 2 * BINS + c * BINS + k;
                    let squared = |p: &NdTensor<f32, 4>| {
                        let v = p[[0, c, k, t]].max(0.0);
                        v * v
                    };
                    if let [only] = power.as_slice() {
                        // One model: its part against what is left of the mix.
                        let x = mags[[0, c, k, t]];
                        let v = only[[0, c, k, t]].clamp(0.0, x);
                        let rest = x - v;
                        let sum = v * v + rest * rest;
                        let m = if sum > 0.0 { v * v / sum } else { 0.5 };
                        masks[at(0)] = m;
                        masks[at(1)] = 1.0 - m;
                    } else {
                        let sum: f32 = power.iter().map(squared).sum();
                        let share = 1.0 / parts as f32;
                        for (p, est) in power.iter().enumerate() {
                            masks[at(p)] = if sum > 1e-20 {
                                squared(est) / sum
                            } else {
                                share
                            };
                        }
                    }
                }
            }
        }
        // Frames before this chunk are final.
        let done = (a - held_from).min(held.len() / row);
        synth(held_from, &held[..done * row], &mut out);
        // Cross-fade the frames both chunks saw.
        let shared = held.len() / row - done;
        for (t, (new, old)) in masks
            .chunks_exact_mut(row)
            .zip(held[done * row..].chunks_exact(row))
            .enumerate()
        {
            let w = (t + 1) as f32 / (shared + 1) as f32;
            for (n, o) in new.iter_mut().zip(old) {
                *n = *n * w + *o * (1.0 - w);
            }
        }
        held = masks;
        held_from = a;
    }
    ctx.check_cancelled()?;
    synth(held_from, &held, &mut out);
    for part in &mut out {
        stft.normalise(part, frames);
    }
    ctx.progress(total as u64, total as u64, "chunk");
    Ok(out)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use crate::infer::load_model;
    use crate::onnx_fixture::scaled_magnitude;
    use crate::tools::write_stems;
    use oxi_core::format::WAV;
    use oxi_core::ir::Audio;
    use oxi_core::{
        Blob, IrKind, Kind, OptionSchema, Options, Registry, Role, Signature, Tool, Value,
    };
    use serde_json::{Value as Json, json};
    use std::sync::Arc;

    /// 16-bit WAV writer standing in for the audio family's `audio.encode.wav`.
    struct WavEncoder;

    impl Tool for WavEncoder {
        fn id(&self) -> &'static str {
            "audio.encode.wav"
        }
        fn summary(&self) -> &'static str {
            "test WAV encoder"
        }
        fn signature(&self) -> Signature {
            Signature::new(Kind::Ir(IrKind::Audio), Kind::Format(WAV), Role::Encode)
        }
        fn options(&self) -> &'static OptionSchema {
            &oxi_core::options::NO_OPTIONS
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let Some(Value::Audio(a)) = inputs.into_iter().next() else {
                return Err(OxiError::internal("no audio"));
            };
            let data = (a.samples.len() * 2) as u32;
            let mut b = b"RIFF".to_vec();
            b.extend((36 + data).to_le_bytes());
            b.extend(b"WAVEfmt ");
            b.extend(16u32.to_le_bytes());
            b.extend(1u16.to_le_bytes());
            b.extend(a.channels.to_le_bytes());
            b.extend(a.sample_rate.to_le_bytes());
            b.extend((a.sample_rate * u32::from(a.channels) * 2).to_le_bytes());
            b.extend((a.channels * 2).to_le_bytes());
            b.extend(16u16.to_le_bytes());
            b.extend(b"data");
            b.extend(data.to_le_bytes());
            for s in &a.samples {
                b.extend(((s * 32_768.0).round().clamp(-32_768.0, 32_767.0) as i16).to_le_bytes());
            }
            Ok(vec![Value::Bytes(Blob::new(b, WAV))])
        }
    }

    fn ctx() -> Ctx {
        let mut reg = Registry::new();
        crate::register(&mut reg);
        reg.add(WavEncoder);
        Ctx::new(Arc::new(reg))
    }

    fn models(gains: &[f32]) -> Vec<Model> {
        gains
            .iter()
            .map(|g| load_model("test", scaled_magnitude(*g, 2049)).unwrap())
            .collect()
    }

    /// Reproducible noise in -0.5..0.5.
    fn noise(n: usize, mut seed: u32) -> Vec<f32> {
        (0..n)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                (seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5
            })
            .collect()
    }

    fn worst(a: impl Iterator<Item = f32>) -> f32 {
        a.map(f32::abs).fold(0.0, f32::max)
    }

    #[test]
    fn parts_add_up_to_the_mix_across_chunks() {
        // Longer than two chunks, so both cross-fades and the last short step run.
        let len = 2 * CHUNK * HOP + 12_345;
        let mix = [noise(len, 1), noise(len, 2)];
        let gains = [1.0f32, 2.0, 0.5, 0.25];
        let parts = separate(&ctx(), &models(&gains), &mix).unwrap();
        assert_eq!(parts.len(), 4);
        let total: f32 = gains.iter().map(|g| g * g).sum();
        for (p, g) in parts.iter().zip(gains) {
            assert_eq!(p.len(), 2 * len);
            // The same mask in every bin scales the mix exactly.
            let share = g * g / total;
            let err = worst((0..2 * len).map(|i| p[i] - share * mix[i % 2][i / 2]));
            assert!(err < 2e-5, "gain {g}: {err}");
        }
        let err = worst(
            (0..2 * len).map(|i| parts.iter().map(|p| p[i]).sum::<f32>() - mix[i % 2][i / 2]),
        );
        assert!(err < 2e-5, "sum: {err}");
    }

    #[test]
    fn one_model_gives_its_part_and_the_rest() {
        let len = 30_000;
        let mix = [noise(len, 3), noise(len, 4)];
        // An estimate of 3/4 of the mix against the remaining 1/4: 9:1.
        let parts = separate(&ctx(), &models(&[0.75]), &mix).unwrap();
        assert_eq!(parts.len(), 2);
        let err = worst((0..2 * len).map(|i| parts[0][i] - 0.9 * mix[i % 2][i / 2]));
        assert!(err < 2e-5, "{err}");
        let err = worst((0..2 * len).map(|i| parts[0][i] + parts[1][i] - mix[i % 2][i / 2]));
        assert!(err < 2e-5, "{err}");
    }

    #[test]
    fn silence_and_very_short_input_stay_finite() {
        let c = ctx();
        for len in [1, 2, 100, 1_023, 1_024, 3_000, 5_000] {
            let mix = [noise(len, 5), noise(len, 6)];
            let parts = separate(&c, &models(&[1.0, 1.0, 1.0, 1.0]), &mix).unwrap();
            let err = worst(
                (0..2 * len).map(|i| parts.iter().map(|p| p[i]).sum::<f32>() - mix[i % 2][i / 2]),
            );
            assert!(err < 2e-5, "len {len}: {err}");
        }
        let quiet = [vec![0.0; 9_000], vec![0.0; 9_000]];
        for n in [1, 4] {
            let parts = separate(&c, &models(&vec![1.0; n]), &quiet).unwrap();
            assert!(parts.iter().flatten().all(|v| *v == 0.0));
        }
    }

    #[test]
    fn a_wrong_shaped_model_and_cancellation_are_errors() {
        let c = ctx();
        let mix = [noise(5_000, 1), noise(5_000, 2)];
        let wrong = [load_model("test", scaled_magnitude(1.0, 513)).unwrap()];
        assert_eq!(separate(&c, &wrong, &mix).unwrap_err().code, "E-ML-INFER");
        c.cancel.cancel();
        assert_eq!(
            separate(&c, &models(&[1.0]), &mix).unwrap_err().code,
            "E-CANCELLED"
        );
    }

    fn audio(rate: u32, channels: u16, samples: Vec<f32>) -> Audio {
        Audio {
            sample_rate: rate,
            channels,
            samples,
            tags: Vec::new(),
            source_bits: Some(16),
        }
    }

    fn run(input: Audio, opts: Json) -> Result<Vec<Value>> {
        let c = ctx();
        let tool = c.registry.get("ml.separate").unwrap();
        let opts = tool.options().resolve(opts.as_object().unwrap())?;
        tool.run(&c, vec![Value::from(input)], &opts)
    }

    fn wavs(out: Vec<Value>) -> Vec<(String, Audio)> {
        out.into_iter()
            .map(|v| {
                let blob = v.into_blob().unwrap();
                let audio = crate::whisper::tests::read_wav(&blob.data);
                (blob.name.unwrap(), audio)
            })
            .collect()
    }

    #[test]
    fn stems_are_named_wav_files_at_44k_and_deterministic() {
        let c = ctx();
        let names = ["vocals", "drums", "bass", "other"];
        let make = || {
            let input = audio(22_050, 1, noise(22_050, 7));
            wavs(write_stems(&c, &models(&[1.0, 1.0, 1.0, 1.0]), &input, &names).unwrap())
        };
        let out = make();
        assert_eq!(out.len(), 4);
        for ((name, a), want) in out.iter().zip(names) {
            assert_eq!(name, &format!("{want}.wav"));
            assert_eq!(
                (a.sample_rate, a.channels, a.samples.len()),
                (44_100, 1, 44_100)
            );
        }
        let again = make();
        assert!(
            out.iter()
                .zip(&again)
                .all(|(a, b)| a.1.samples == b.1.samples)
        );
        // Stereo stays stereo, and 16-bit parts add up to the mix within rounding.
        let mix = noise(2 * 20_000, 8);
        let out = wavs(
            write_stems(
                &c,
                &models(&[1.0, 2.0, 3.0, 4.0]),
                &audio(44_100, 2, mix.clone()),
                &names,
            )
            .unwrap(),
        );
        let err = worst(
            (0..mix.len()).map(|i| out.iter().map(|(_, a)| a.samples[i]).sum::<f32>() - mix[i]),
        );
        assert!(err < 4.0 / 32_768.0, "{err}");
    }

    #[test]
    fn hostile_audio_options_and_models_are_errors() {
        let ok = || audio(44_100, 2, vec![0.1; 2_000]);
        let code = |a: Audio, o: Json| run(a, o).unwrap_err().code.clone();
        assert_eq!(code(ok(), json!({})), "E-ML-MODEL-MISSING");
        assert_eq!(
            code(audio(44_100, 2, vec![]), json!({})),
            "E-ML-AUDIO-EMPTY"
        );
        assert_eq!(
            code(audio(0, 2, vec![0.0; 4]), json!({})),
            "E-ML-AUDIO-EMPTY"
        );
        assert_eq!(
            code(audio(44_100, 2, vec![0.0; 3]), json!({})),
            "E-ML-AUDIO-SHAPE"
        );
        assert_eq!(
            code(audio(44_100, 2, vec![0.0, f32::NAN]), json!({})),
            "E-ML-AUDIO-SAMPLE"
        );
        assert_eq!(
            code(audio(44_100, 6, vec![0.0; 60]), json!({})),
            "E-ML-CHANNELS"
        );
        assert_eq!(
            code(
                audio(8_000, 1, vec![0.0; 16_001]),
                json!({"max_seconds": 1})
            ),
            "E-LIMIT-DURATION"
        );
        assert!(run(ok(), json!({"stems": "piano"})).is_err());
        // A file of the right name but not the right bytes is refused.
        let dir = std::env::temp_dir().join(format!("oxi-ml-separate-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("separate")).unwrap();
        std::fs::write(dir.join("separate/umxhq-vocals.onnx"), b"not a model").unwrap();
        let got = run(ok(), json!({"model_dir": dir, "stems": "vocals"}));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(got.unwrap_err().code, "E-ML-MODEL-SIZE");
    }

    #[test]
    fn real_umxhq_weights_split_a_mix_that_adds_up() {
        let Some(dir) = std::env::var_os("OXI_MODEL_DIR")
            .map(std::path::PathBuf::from)
            .filter(|d| d.join("separate/umxhq-vocals.onnx").is_file())
        else {
            return;
        };
        // Two seconds of a low tone, clicks and noise.
        let n = 88_200;
        let hiss = noise(2 * n, 9);
        let mix: Vec<f32> = (0..2 * n)
            .map(|i| {
                let t = (i / 2) as f32 / 44_100.0;
                let tone = 0.2 * (std::f32::consts::TAU * 55.0 * t).sin();
                let click = if (i / 2) % 11_025 < 200 { 0.3 } else { 0.0 };
                tone + click * hiss[i] + 0.02 * hiss[i]
            })
            .collect();
        for stems in ["all", "vocals"] {
            let out = wavs(
                run(
                    audio(44_100, 2, mix.clone()),
                    json!({"model_dir": dir, "stems": stems}),
                )
                .unwrap(),
            );
            assert_eq!(out.len(), if stems == "all" { 4 } else { 2 });
            let err = worst(
                (0..mix.len()).map(|i| out.iter().map(|(_, a)| a.samples[i]).sum::<f32>() - mix[i]),
            );
            assert!(err < 4.0 / 32_768.0, "{stems}: {err}");
        }
    }
}
