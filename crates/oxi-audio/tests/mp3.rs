//! `audio.encode.mp3`: stream validity, quality, options, tags and routes.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{FLAC, MP3, OGG, OPUS, WAV};
use oxi_core::ir::Audio;
use oxi_core::{Blob, IrKind, Kind, Value};
use serde_json::json;

// ---------------------------------------------------------------- helpers

/// One parsed Layer III frame header.
#[derive(Debug, Clone, Copy)]
struct Frame {
    mpeg1: bool,
    kbps: u32,
    rate: u32,
    mono: bool,
}

const KBPS_V1: [u32; 15] = [
    0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const KBPS_V2: [u32; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

/// Bytes after a leading ID3v2 tag.
fn skip_id3(data: &[u8]) -> &[u8] {
    if data.len() >= 10 && &data[..3] == b"ID3" {
        let size = data[6..10]
            .iter()
            .fold(0usize, |acc, &b| (acc << 7) | usize::from(b & 0x7F));
        let footer = if data[5] & 0x10 != 0 { 10 } else { 0 };
        &data[10 + size + footer..]
    } else {
        data
    }
}

/// Walk every frame of an MP3 stream; panics on anything that is not a
/// back-to-back sequence of valid Layer III headers.
fn frames(data: &[u8]) -> Vec<Frame> {
    let mut d = skip_id3(data);
    let mut out = Vec::new();
    while d.len() >= 4 {
        if &d[..3] == b"TAG" && d.len() == 128 {
            break; // ID3v1
        }
        let h = u32::from_be_bytes([d[0], d[1], d[2], d[3]]);
        assert_eq!(h >> 21, 0x7FF, "lost sync at frame {}", out.len());
        let version = (h >> 19) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
        assert_ne!(version, 1, "reserved version");
        assert_eq!((h >> 17) & 3, 1, "not Layer III");
        let br = ((h >> 12) & 15) as usize;
        let sr = ((h >> 10) & 3) as usize;
        assert!(br != 0 && br != 15 && sr != 3, "bad header {h:08x}");
        let pad = ((h >> 9) & 1) as usize;
        let mpeg1 = version == 3;
        let base = [44_100, 48_000, 32_000][sr];
        let rate = match version {
            3 => base,
            2 => base / 2,
            _ => base / 4,
        };
        let kbps = if mpeg1 { KBPS_V1[br] } else { KBPS_V2[br] };
        let coef = if mpeg1 { 144 } else { 72 };
        let len = (coef * kbps as usize * 1000) / rate as usize + pad;
        out.push(Frame {
            mpeg1,
            kbps,
            rate,
            mono: (h >> 6) & 3 == 3,
        });
        assert!(len <= d.len(), "truncated frame {}", out.len());
        d = &d[len..];
    }
    assert!(d.is_empty() || d.len() == 128, "{} trailing bytes", d.len());
    out
}

fn mp3(ctx: &oxi_core::Ctx, a: &Audio, raw: serde_json::Value) -> Vec<u8> {
    let blob = encode(ctx, a, "mp3", raw).unwrap();
    assert_eq!(blob.format, Some(MP3));
    blob.data.to_vec()
}

/// Mean of the channels, as f64.
fn mono(a: &Audio) -> Vec<f64> {
    let ch = usize::from(a.channels);
    a.samples
        .chunks_exact(ch)
        .map(|f| f.iter().map(|&s| f64::from(s)).sum::<f64>() / ch as f64)
        .collect()
}

/// SNR in dB of `test` against `reference` at the best lag in `0..=max_lag`
/// (either direction) with a least-squares gain, over the middle of the signal.
fn aligned_snr(reference: &[f64], test: &[f64], max_lag: usize) -> f64 {
    let n = reference.len().min(test.len());
    let (lo, hi) = (n / 10 + max_lag, n - n / 10 - max_lag);
    assert!(hi > lo + 1000, "signal too short");
    let mut best = f64::MIN;
    for lag in -(max_lag as isize)..=max_lag as isize {
        let pair = |i: usize| (reference[i], test[(i as isize + lag) as usize]);
        let (mut rr, mut rt, mut tt) = (0.0, 0.0, 0.0);
        for i in lo..hi {
            let (r, t) = pair(i);
            rr += r * r;
            rt += r * t;
            tt += t * t;
        }
        let g = if tt > 0.0 { rt / tt } else { 0.0 };
        let noise = rr - 2.0 * g * rt + g * g * tt;
        let snr = 10.0 * (rr / noise.max(1e-30)).log10();
        best = best.max(snr);
    }
    best
}

/// A deterministic pseudo-random generator for test noise.
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 11) as f64 / (1u64 << 53) as f64) * 2.0 - 1.0
    }
}

fn audio(rate: u32, channels: u16, frames: usize, mut f: impl FnMut(usize, usize) -> f64) -> Audio {
    let mut samples = Vec::with_capacity(frames * usize::from(channels));
    for i in 0..frames {
        for c in 0..usize::from(channels) {
            samples.push(f(i, c) as f32);
        }
    }
    Audio {
        sample_rate: rate,
        channels,
        samples,
        tags: Vec::new(),
        source_bits: Some(16),
    }
}

/// A logarithmic sine sweep from 50 Hz to 15 kHz.
fn sweep(rate: u32, secs: f64) -> Audio {
    let n = (secs * f64::from(rate)) as usize;
    let (f0, f1) = (50.0f64, 15_000.0f64);
    let k = (f1 / f0).ln() / secs;
    audio(rate, 2, n, |i, _| {
        let t = i as f64 / f64::from(rate);
        0.5 * (2.0 * std::f64::consts::PI * f0 * ((k * t).exp() - 1.0) / k).sin()
    })
}

/// Tones, an envelope and a little noise: a crude stand-in for music.
fn music(rate: u32, secs: f64) -> Audio {
    let n = (secs * f64::from(rate)) as usize;
    let mut rng = Lcg(7);
    let noise: Vec<f64> = (0..n * 2).map(|_| rng.next()).collect();
    audio(rate, 2, n, |i, c| {
        let t = i as f64 / f64::from(rate);
        let tau = 2.0 * std::f64::consts::PI;
        let env = 0.6 + 0.4 * (tau * 2.0 * t).sin();
        let tones = [
            (110.0, 0.25),
            (220.0, 0.15),
            (440.0, 0.1),
            (1320.0, 0.06),
            (3520.0, 0.03),
        ];
        let s: f64 = tones
            .iter()
            .map(|&(f, a)| a * (tau * f * t + c as f64).sin())
            .sum();
        env * s + 0.02 * noise[i * 2 + c]
    })
}

/// Energy of `x` in a frequency band, by a direct DFT over a few bins.
fn band_energy(x: &[f64], rate: u32, lo: f64, hi: f64) -> f64 {
    let n = 4096.min(x.len());
    let start = (x.len() - n) / 2;
    let seg = &x[start..start + n];
    let bin_hz = f64::from(rate) / n as f64;
    let mut e = 0.0;
    let mut k = (lo / bin_hz).ceil() as usize;
    while (k as f64) * bin_hz < hi && k < n / 2 {
        let (mut re, mut im) = (0.0, 0.0);
        for (i, &v) in seg.iter().enumerate() {
            // Hann window.
            let w = 0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / n as f64).cos();
            let ph = 2.0 * std::f64::consts::PI * (k * i) as f64 / n as f64;
            re += w * v * ph.cos();
            im -= w * v * ph.sin();
        }
        e += re * re + im * im;
        k += 4;
    }
    e
}

// ---------------------------------------------------------------- quality

#[test]
fn sine_at_128k_round_trips_above_30_db() {
    let ctx = ctx();
    let a = sine(1000.0, 44_100, 1.0, 0.5, 2);
    let data = mp3(&ctx, &a, json!({"bitrate": 128}));
    let back = decode_bytes(&ctx, data, "mp3").unwrap();
    assert_eq!((back.sample_rate, back.channels), (44_100, 2));
    assert!(
        back.frames().abs_diff(a.frames()) <= 1152,
        "{} vs {}",
        back.frames(),
        a.frames()
    );
    let snr = aligned_snr(&mono(&a), &mono(&back), 2400);
    assert!(snr > 30.0, "SNR {snr:.1} dB");
    assert!((frequency(&back, 0) - 1000.0).abs() < 1.0);
}

#[test]
fn sweep_and_music_keep_their_shape_at_128_and_320() {
    let ctx = ctx();
    for (name, a, min_snr) in [
        ("sweep", sweep(44_100, 2.0), [60.0, 60.0]),
        ("music", music(44_100, 2.0), [22.0, 33.0]),
    ] {
        for (kbps, min) in [128, 320].into_iter().zip(min_snr) {
            let data = mp3(&ctx, &a, json!({ "bitrate": kbps }));
            let back = decode_bytes(&ctx, data, "mp3").unwrap();
            assert!(back.frames().abs_diff(a.frames()) <= 1152);
            let snr = aligned_snr(&mono(&a), &mono(&back), 2400);
            eprintln!("{name} @ {kbps}k: SNR {snr:.1} dB");
            assert!(snr > min, "{name} @ {kbps}k: SNR {snr:.1} dB");
        }
    }
}

#[test]
fn music_at_128k_adds_no_energy_above_16_khz() {
    let ctx = ctx();
    let a = music(44_100, 2.0);
    let back = decode_bytes(&ctx, mp3(&ctx, &a, json!({"bitrate": 128})), "mp3").unwrap();
    let (x, y) = (mono(&a), mono(&back));
    let total_in = band_energy(&x, 44_100, 50.0, 16_000.0);
    let high_in = band_energy(&x, 44_100, 16_000.0, 22_000.0);
    let high_out = band_energy(&y, 44_100, 16_000.0, 22_000.0);
    // The input's own noise floor up there is ~-40 dB; the coded one must not exceed it.
    assert!(
        high_out <= high_in * 2.0 + total_in * 1e-6,
        "{high_out} vs {high_in}"
    );
    // The tonal band keeps its energy to within 1 dB.
    let low_out = band_energy(&y, 44_100, 50.0, 16_000.0);
    let ratio = 10.0 * (low_out / total_in).log10();
    assert!(ratio.abs() < 1.0, "{ratio:.2} dB");
}

#[test]
fn noise_keeps_its_spectrum() {
    let ctx = ctx();
    let mut rng = Lcg(42);
    let a = audio(44_100, 2, 44_100, |_, _| 0.3 * rng_value(&mut rng));
    let back = decode_bytes(&ctx, mp3(&ctx, &a, json!({"bitrate": 320})), "mp3").unwrap();
    let (x, y) = (mono(&a), mono(&back));
    for (lo, hi) in [(100.0, 1000.0), (1000.0, 5000.0), (5000.0, 12_000.0)] {
        let r = 10.0 * (band_energy(&y, 44_100, lo, hi) / band_energy(&x, 44_100, lo, hi)).log10();
        assert!(r.abs() < 1.5, "{lo}-{hi} Hz: {r:.2} dB");
    }
}

fn rng_value(rng: &mut Lcg) -> f64 {
    rng.next()
}

// ---------------------------------------------------------------- stream validity

#[test]
fn every_rate_and_bitrate_makes_a_valid_stream() {
    let ctx = ctx();
    let v1 = [
        32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
    ];
    let v2 = [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    for rate in [
        8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000,
    ] {
        let a = sine(440.0, rate, 0.25, 0.5, 2);
        let mpeg1 = rate >= 32_000;
        let spf = if mpeg1 { 1152 } else { 576 };
        for &kbps in if mpeg1 { &v1 } else { &v2 } {
            let data = mp3(&ctx, &a, json!({ "bitrate": kbps }));
            let fs = frames(&data);
            for f in &fs {
                assert_eq!(
                    (f.mpeg1, f.rate, f.mono),
                    (mpeg1, rate, false),
                    "{rate}/{kbps}"
                );
            }
            // Every audio frame is CBR at the requested rate (the leading Info
            // frame may use another bitrate to fit its payload).
            for f in &fs[1..] {
                assert_eq!(f.kbps, kbps, "{rate}/{kbps}");
            }
            let min = a.frames().div_ceil(spf);
            let audio_frames = fs.len() - 1;
            assert!(
                (min..=min + 3).contains(&audio_frames),
                "{rate}/{kbps}: {audio_frames} frames for {} samples",
                a.frames()
            );
            let back = decode_bytes(&ctx, data, "mp3").unwrap();
            assert_eq!(back.sample_rate, rate);
            assert!(
                back.frames().abs_diff(a.frames()) <= spf,
                "{rate}/{kbps}: {}",
                back.frames()
            );
        }
    }
}

#[test]
fn mono_input_and_mono_mode_make_mono_streams() {
    let ctx = ctx();
    let m = sine(440.0, 44_100, 0.3, 0.5, 1);
    let data = mp3(&ctx, &m, json!({}));
    assert!(frames(&data).iter().all(|f| f.mono));
    assert_eq!(decode_bytes(&ctx, data, "mp3").unwrap().channels, 1);

    let s = sine(440.0, 44_100, 0.3, 0.5, 2);
    let data = mp3(&ctx, &s, json!({"mode": "mono"}));
    assert!(frames(&data).iter().all(|f| f.mono));
    let back = decode_bytes(&ctx, data, "mp3").unwrap();
    assert_eq!(back.channels, 1);
    assert!((frequency(&back, 0) - 440.0).abs() < 1.0);
}

#[test]
fn stereo_modes_keep_channels_apart() {
    let ctx = ctx();
    // Left 440 Hz, right 1000 Hz.
    let a = audio(44_100, 2, 44_100 / 2, |i, c| {
        let f = if c == 0 { 440.0 } else { 1000.0 };
        0.4 * (2.0 * std::f64::consts::PI * f * i as f64 / 44_100.0).sin()
    });
    for mode in ["joint", "stereo"] {
        let data = mp3(&ctx, &a, json!({ "mode": mode, "bitrate": 192 }));
        assert!(frames(&data).iter().all(|f| !f.mono));
        let back = decode_bytes(&ctx, data, "mp3").unwrap();
        assert_eq!(back.channels, 2);
        assert!((frequency(&back, 0) - 440.0).abs() < 1.0, "{mode}");
        assert!((frequency(&back, 1) - 1000.0).abs() < 1.0, "{mode}");
    }
}

#[test]
fn silence_stays_silent() {
    let ctx = ctx();
    let a = sine(440.0, 48_000, 0.5, 0.0, 2);
    let back = decode_bytes(&ctx, mp3(&ctx, &a, json!({})), "mp3").unwrap();
    assert!(back.samples.iter().all(|s| s.abs() < 1e-4));
}

#[test]
fn tiny_and_empty_inputs_make_valid_streams() {
    let ctx = ctx();
    for n in [0usize, 1, 2, 575, 1152, 1153] {
        let a = audio(44_100, 2, n, |_, _| 0.25);
        let data = mp3(&ctx, &a, json!({}));
        let fs = frames(&data);
        assert!(fs.len() >= 2, "{n}: {} frames", fs.len());
        let back = decode_bytes(&ctx, data, "mp3").unwrap();
        assert!(back.frames() <= n + 1152, "{n}: {}", back.frames());
    }
    let a = audio(16_000, 1, 1, |_, _| 0.1);
    assert!(frames(&mp3(&ctx, &a, json!({}))).len() >= 2);
}

#[test]
fn output_is_deterministic() {
    let ctx = ctx();
    let a = music(44_100, 0.5);
    assert_eq!(mp3(&ctx, &a, json!({})), mp3(&ctx, &a, json!({})));
}

#[test]
fn deterministic_output_does_not_depend_on_the_environment() {
    // Re-run this test binary with a tuning variable set; the child half below
    // checks what the encoder does then.
    let exe = std::env::current_exe().unwrap();
    let status = std::process::Command::new(exe)
        .args(["--exact", "env_knob_child", "--test-threads=1"])
        .env("OXI_MP3_ENV_CHILD", "1")
        .env("MP3_RESERVOIR", "0")
        .env("MP3_RESV_GAIN", "0.9")
        .status()
        .unwrap();
    assert!(status.success());
    // And without the variables, two deterministic encodes are byte-identical.
    let mut ctx = ctx();
    ctx.deterministic = true;
    let a = music(44_100, 1.0);
    for raw in [json!({}), json!({"bitrate": 320}), json!({"quality": 3})] {
        assert_eq!(mp3(&ctx, &a, raw.clone()), mp3(&ctx, &a, raw));
    }
}

#[test]
fn env_knob_child() {
    if std::env::var_os("OXI_MP3_ENV_CHILD").is_none() {
        return;
    }
    let a = sine(440.0, 44_100, 0.2, 0.5, 2);
    let (mut ctx, rep) = ctx_collect();
    ctx.deterministic = true;
    let err = encode(&ctx, &a, "mp3", json!({})).unwrap_err();
    assert_eq!(err.code, "E-AUDIO-MP3-ENV");
    assert!(err.message.contains("MP3_RESERVOIR"), "{}", err.message);
    ctx.deterministic = false;
    frames(&mp3(&ctx, &a, json!({})));
    assert!(warnings(&rep.take()).contains(&"W-AUDIO-MP3-ENV".to_string()));
}

// ---------------------------------------------------------------- VBR, rates, channels

#[test]
fn vbr_quality_trades_size_for_quality() {
    let ctx = ctx();
    let a = music(44_100, 2.0);
    let best = mp3(&ctx, &a, json!({"quality": 0}));
    let small = mp3(&ctx, &a, json!({"quality": 9}));
    assert!(
        small.len() < best.len(),
        "{} vs {}",
        small.len(),
        best.len()
    );
    for data in [best, small] {
        frames(&data);
        let back = decode_bytes(&ctx, data, "mp3").unwrap();
        assert!(back.frames().abs_diff(a.frames()) <= 1152);
    }
    // Frames are sized to their content: a half-silent signal mixes rates.
    let mut half = music(44_100, 2.0);
    let n = half.samples.len() / 2;
    half.samples[n..].fill(0.0);
    let rates: std::collections::BTreeSet<u32> = frames(&mp3(&ctx, &half, json!({"quality": 2})))
        [1..]
        .iter()
        .map(|f| f.kbps)
        .collect();
    assert!(rates.len() > 1, "{rates:?}");
    // LSF rates cap VBR at their highest bitrate.
    let lsf = mp3(
        &ctx,
        &sine(440.0, 22_050, 0.5, 0.5, 2),
        json!({"quality": 0}),
    );
    assert!(frames(&lsf).iter().all(|f| f.kbps <= 160));
}

#[test]
fn unsupported_rates_and_surround_are_converted_with_warnings() {
    let (ctx, rep) = ctx_collect();
    let a = sine(1000.0, 96_000, 0.3, 0.5, 6);
    let data = mp3(&ctx, &a, json!({}));
    let w = warnings(&rep.take());
    assert!(w.contains(&"W-AUDIO-RESAMPLED".to_string()), "{w:?}");
    assert!(w.contains(&"W-AUDIO-DOWNMIX".to_string()), "{w:?}");
    let back = decode_bytes(&ctx, data, "mp3").unwrap();
    assert_eq!((back.sample_rate, back.channels), (48_000, 2));
    assert!((frequency(&back, 0) - 1000.0).abs() < 1.0);
}

#[test]
fn a_bitrate_the_version_lacks_is_snapped_with_a_warning() {
    let (ctx, rep) = ctx_collect();
    let data = mp3(
        &ctx,
        &sine(440.0, 22_050, 0.3, 0.5, 1),
        json!({"bitrate": 320}),
    );
    assert!(warnings(&rep.take()).contains(&"W-AUDIO-BITRATE".to_string()));
    assert!(frames(&data)[1..].iter().all(|f| f.kbps == 160));
}

// ---------------------------------------------------------------- hostile options

#[test]
fn hostile_options_are_errors() {
    let ctx = ctx();
    let a = sine(440.0, 44_100, 0.1, 0.5, 2);
    for raw in [
        json!({"bitrate": 0}),
        json!({"bitrate": 7}),
        json!({"bitrate": 321}),
        json!({"bitrate": -128}),
        json!({"bitrate": 4_294_967_296u64}),
        json!({"bitrate": "loud"}),
        json!({"quality": 10}),
        json!({"quality": -0.5}),
        json!({"quality": "best"}),
        json!({"mode": "quad"}),
        json!({"mode": 2}),
    ] {
        let err = encode(&ctx, &a, "mp3", raw.clone()).unwrap_err();
        assert!(!err.code.is_empty(), "{raw}");
    }
}

#[test]
fn inconsistent_audio_is_an_error() {
    let ctx = ctx();
    let mut a = sine(440.0, 44_100, 0.1, 0.5, 2);
    a.samples.pop();
    assert_eq!(
        encode(&ctx, &a, "mp3", json!({})).unwrap_err().code,
        "E-AUDIO-INVALID"
    );
    let mut a = sine(440.0, 44_100, 0.1, 0.5, 2);
    a.sample_rate = 0;
    assert_eq!(
        encode(&ctx, &a, "mp3", json!({})).unwrap_err().code,
        "E-AUDIO-INVALID"
    );
}

#[test]
fn non_finite_and_clipping_samples_do_not_break_the_stream() {
    let ctx = ctx();
    let mut a = sine(440.0, 44_100, 0.3, 0.5, 2);
    for (i, s) in a.samples.iter_mut().enumerate() {
        *s = match i % 7 {
            0 => f32::NAN,
            1 => f32::INFINITY,
            2 => -1e30,
            3 => 8.0,
            _ => *s,
        };
    }
    let data = mp3(&ctx, &a, json!({}));
    frames(&data);
    let back = decode_bytes(&ctx, data, "mp3").unwrap();
    assert!(back.samples.iter().all(|s| s.is_finite()));
}

#[test]
fn cancellation_stops_the_encoder() {
    let ctx = ctx();
    ctx.cancel.cancel();
    let err = encode(&ctx, &sine(440.0, 44_100, 0.5, 0.5, 2), "mp3", json!({})).unwrap_err();
    assert_eq!(err.kind, oxi_core::ErrorKind::Cancelled);
}

// ---------------------------------------------------------------- tags

fn tagged(mut a: Audio) -> Audio {
    a.tags = vec![
        ("title".into(), "Sine Song".into()),
        ("artist".into(), "Oxi Band".into()),
        ("album".into(), "Tones".into()),
    ];
    a
}

fn tag<'a>(a: &'a Audio, key: &str) -> Option<&'a str> {
    a.tags
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

#[test]
fn id3_tags_are_written_and_stripped() {
    let mut ctx = ctx();
    let a = tagged(sine(500.0, 44_100, 0.3, 0.5, 2));
    let data = mp3(&ctx, &a, json!({}));
    assert_eq!(&data[..3], b"ID3");
    frames(&data);
    let back = decode_bytes(&ctx, data, "mp3").unwrap();
    for (k, v) in &a.tags {
        assert_eq!(tag(&back, k), Some(v.as_str()), "{k}");
    }
    ctx.strip_metadata = true;
    let data = mp3(&ctx, &a, json!({}));
    assert_ne!(&data[..3], b"ID3");
    ctx.strip_metadata = false;
    assert!(decode_bytes(&ctx, data, "mp3").unwrap().tags.is_empty());
}

// ---------------------------------------------------------------- routes

#[test]
fn the_planner_routes_audio_formats_to_mp3() {
    let reg = registry();
    let route = oxi_core::planner::plan(&reg, Kind::Ir(IrKind::Audio), Kind::Format(MP3)).unwrap();
    assert_eq!(route.steps, vec!["audio.encode.mp3"]);
    for from in [
        WAV,
        FLAC,
        OGG,
        OPUS,
        oxi_core::format::AAC,
        oxi_core::format::M4A,
    ] {
        let route = oxi_core::planner::plan(&reg, Kind::Format(from), Kind::Format(MP3)).unwrap();
        assert!(route.lossy);
        assert_eq!(
            route.steps.last().copied(),
            Some("audio.encode.mp3"),
            "{from:?}"
        );
    }
}

#[test]
fn convert_wav_to_mp3_through_the_context() {
    let ctx = ctx();
    let a = sine(1000.0, 44_100, 0.5, 0.5, 2);
    let wav = encode(&ctx, &a, "wav", json!({})).unwrap();
    let out = ctx
        .to_format(Value::Bytes(Blob::unknown(wav.data).named("x.wav")), MP3)
        .unwrap();
    assert_eq!(out.format, Some(MP3));
    frames(&out.data);
    let back = decode_bytes(&ctx, out.data.to_vec(), "mp3").unwrap();
    assert!((frequency(&back, 0) - 1000.0).abs() < 1.0);
}

// ---------------------------------------------------------------- external checks

/// Writes sample streams for checking with ffmpeg; run with
/// `OXI_MP3_OUT=<dir> cargo test -p oxi-audio --release --test mp3 -- --ignored`.
#[test]
#[ignore = "writes files for an external decoder check"]
fn write_streams_for_external_check() {
    let Ok(dir) = std::env::var("OXI_MP3_OUT") else {
        return;
    };
    let ctx = ctx();
    let cases: Vec<(&str, Audio, serde_json::Value)> = vec![
        (
            "sine1k-128",
            sine(1000.0, 44_100, 5.0, 0.5, 2),
            json!({"bitrate": 128}),
        ),
        ("music-128", music(44_100, 10.0), json!({"bitrate": 128})),
        ("music-192", music(44_100, 10.0), json!({"bitrate": 192})),
        ("music-320", music(44_100, 10.0), json!({"bitrate": 320})),
        ("music-v2", music(44_100, 10.0), json!({"quality": 2})),
        ("sweep-128", sweep(44_100, 10.0), json!({"bitrate": 128})),
        (
            "mono-22k-64",
            sine(440.0, 22_050, 3.0, 0.5, 1),
            json!({"bitrate": 64}),
        ),
        (
            "stereo-48k-256",
            music(48_000, 5.0),
            json!({"bitrate": 256, "mode": "stereo"}),
        ),
        ("lsf-16k-32", music(16_000, 5.0), json!({"bitrate": 32})),
        (
            "tagged-160",
            tagged(music(44_100, 3.0)),
            json!({"bitrate": 160}),
        ),
    ];
    for (name, a, raw) in cases {
        let wav = encode(&ctx, &a, "wav", json!({})).unwrap();
        std::fs::write(format!("{dir}/{name}.wav"), &wav.data).unwrap();
        std::fs::write(format!("{dir}/{name}.mp3"), mp3(&ctx, &a, raw)).unwrap();
    }
}

/// 60 s of stereo 44.1 kHz must encode in under 3 s in a release build; run
/// with `cargo test -p oxi-audio --release --test mp3 -- --ignored`.
#[test]
#[ignore = "timing; meaningful only in a release build"]
fn sixty_seconds_encode_quickly() {
    let ctx = ctx();
    let a = music(44_100, 60.0);
    for raw in [
        json!({"bitrate": 128}),
        json!({"bitrate": 320}),
        json!({"quality": 2}),
    ] {
        let t = std::time::Instant::now();
        let data = mp3(&ctx, &a, raw.clone());
        let secs = t.elapsed().as_secs_f64();
        eprintln!("{raw}: {} bytes in {secs:.2} s", data.len());
        assert!(secs < 3.0, "{raw}: {secs:.2} s");
    }
}
