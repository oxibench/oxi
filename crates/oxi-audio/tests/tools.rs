//! User tools on `Audio`, checked on sample values.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::{Audio, Data, PixelFormat};
use oxi_core::{Limits, Value};
use serde_json::json;

/// `secs` of a constant value on every channel.
fn dc(value: f32, rate: u32, secs: f64, channels: u16) -> Audio {
    let frames = (secs * f64::from(rate)).round() as usize;
    Audio {
        sample_rate: rate,
        channels,
        samples: vec![value; frames * usize::from(channels)],
        tags: Vec::new(),
        source_bits: Some(16),
    }
}

/// Mono audio whose sample `i` is `i / frames`.
fn ramp(rate: u32, frames: usize) -> Audio {
    Audio {
        sample_rate: rate,
        channels: 1,
        samples: (0..frames).map(|i| i as f32 / frames as f32).collect(),
        tags: Vec::new(),
        source_bits: None,
    }
}

fn invalid() -> Audio {
    Audio {
        sample_rate: 44_100,
        channels: 0,
        samples: vec![0.0; 10],
        tags: Vec::new(),
        source_bits: None,
    }
}

fn data_field<'a>(d: &'a Data, key: &str) -> &'a Data {
    match d {
        Data::Object(fields) => &fields.iter().find(|(k, _)| k == key).unwrap().1,
        other => panic!("not an object: {other:?}"),
    }
}

fn float(d: &Data) -> f64 {
    match d {
        Data::Float(f) => *f,
        other => panic!("not a float: {other:?}"),
    }
}

fn loudness_of(ctx: &oxi_core::Ctx, a: &Audio) -> Data {
    run(ctx, "audio.loudness", vec![a.clone().into()], json!({}))
        .unwrap()
        .remove(0)
        .into_data()
        .unwrap()
}

// ---------------------------------------------------------------- trim

#[test]
fn trim_keeps_the_requested_span() {
    let ctx = ctx();
    let a = ramp(1000, 1000);
    let t = run_audio(
        &ctx,
        "audio.trim",
        a.clone(),
        json!({"start": "0.25", "end": "0.5"}),
    )
    .unwrap();
    assert_eq!(t.samples, a.samples[250..500].to_vec());
    let t = run_audio(
        &ctx,
        "audio.trim",
        a.clone(),
        json!({"start": "00:00.100", "duration": "0.2"}),
    )
    .unwrap();
    assert_eq!(t.samples, a.samples[100..300].to_vec());
    let t = run_audio(&ctx, "audio.trim", a.clone(), json!({"start": "0:00.9"})).unwrap();
    assert_eq!(t.samples, a.samples[900..].to_vec());
}

#[test]
fn trim_past_the_end_warns_and_clamps() {
    let (ctx, events) = ctx_collect();
    let t = run_audio(
        &ctx,
        "audio.trim",
        ramp(1000, 1000),
        json!({"start": "0.5", "end": "9"}),
    )
    .unwrap();
    assert_eq!(t.frames(), 500);
    assert!(warnings(&events.take()).contains(&"W-AUDIO-TRIM-END".to_string()));
}

#[test]
fn trim_rejects_bad_ranges_and_times() {
    let ctx = ctx();
    let code = |o| {
        run_audio(&ctx, "audio.trim", ramp(1000, 1000), o)
            .unwrap_err()
            .code
            .clone()
    };
    assert_eq!(code(json!({"start": "2"})), "E-AUDIO-TRIM-RANGE");
    assert_eq!(
        code(json!({"start": "0.5", "end": "0.4"})),
        "E-AUDIO-TRIM-RANGE"
    );
    assert_eq!(
        code(json!({"end": "0.5", "duration": "1"})),
        "E-AUDIO-TRIM-BOTH"
    );
    assert_eq!(code(json!({})), "E-AUDIO-TRIM-NONE");
    assert_eq!(code(json!({"start": "1:99"})), "E-AUDIO-TIME");
    assert_eq!(code(json!({"start": "-3"})), "E-AUDIO-TIME");
    assert_eq!(
        run_audio(&ctx, "audio.trim", invalid(), json!({"start": "0"}))
            .unwrap_err()
            .code,
        "E-AUDIO-INVALID"
    );
}

// ---------------------------------------------------------------- concat

#[test]
fn concat_joins_matching_inputs_exactly() {
    let ctx = ctx();
    let a = dc(0.25, 8000, 0.5, 2);
    let b = dc(-0.5, 8000, 0.25, 2);
    let out = run(
        &ctx,
        "audio.concat",
        vec![a.clone().into(), b.clone().into()],
        json!({}),
    )
    .unwrap();
    let out = out.into_iter().next().unwrap().into_audio().unwrap();
    assert_eq!(out.frames(), 6000);
    assert_eq!(&out.samples[..8000], &a.samples[..]);
    assert_eq!(&out.samples[8000..], &b.samples[..]);
}

#[test]
fn concat_resamples_and_remixes_to_the_first_input() {
    let (ctx, events) = ctx_collect();
    let first = dc(0.1, 22_050, 0.5, 1);
    let second = sine(1000.0, 44_100, 1.0, 0.5, 2);
    let out = run(
        &ctx,
        "audio.concat",
        vec![first.into(), second.into()],
        json!({}),
    )
    .unwrap()
    .remove(0)
    .into_audio()
    .unwrap();
    assert_eq!((out.sample_rate, out.channels), (22_050, 1));
    assert_eq!(out.frames(), 11_025 + 22_050);
    let w = warnings(&events.take());
    assert!(
        w.contains(&"W-AUDIO-REMIXED".to_string()) && w.contains(&"W-AUDIO-RESAMPLED".to_string()),
        "{w:?}"
    );
    let tail = Audio {
        samples: out.samples[11_025..].to_vec(),
        ..out.clone()
    };
    assert!((frequency(&tail, 0) - 1000.0).abs() < 0.5);
}

#[test]
fn concat_rejects_invalid_audio() {
    let ctx = ctx();
    let err = run(
        &ctx,
        "audio.concat",
        vec![dc(0.1, 8000, 0.1, 1).into(), invalid().into()],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-AUDIO-INVALID");
    let err = run(&ctx, "audio.concat", vec![], json!({})).unwrap_err();
    assert_eq!(err.code, "E-AUDIO-CONCAT-EMPTY");
}

// ---------------------------------------------------------------- loudness and normalize

/// EBU Tech 3341 case 1: a stereo 1 kHz sine at -23 dBFS reads -23.0 LUFS.
#[test]
fn loudness_matches_the_r128_reference() {
    let ctx = ctx();
    let amp = 10f64.powf(-23.0 / 20.0);
    let d = loudness_of(&ctx, &sine(1000.0, 48_000, 5.0, amp, 2));
    let lufs = float(data_field(&d, "integrated_lufs"));
    assert!((lufs + 23.0).abs() <= 0.1, "{lufs}");
    let tp = float(data_field(&d, "true_peak_dbtp"));
    assert!((tp + 23.0).abs() <= 0.2, "{tp}");
    assert!(float(data_field(&d, "loudness_range_lu")) < 0.5);
    assert_eq!(data_field(&d, "channels"), &Data::Int(2));
}

#[test]
fn loudness_of_silence_is_null_with_a_warning() {
    let (ctx, events) = ctx_collect();
    let d = loudness_of(&ctx, &dc(0.0, 48_000, 1.0, 2));
    assert_eq!(data_field(&d, "integrated_lufs"), &Data::Null);
    assert!(warnings(&events.take()).contains(&"W-AUDIO-SILENT".to_string()));
}

#[test]
fn loudness_rejects_invalid_audio() {
    let ctx = ctx();
    let err = run(&ctx, "audio.loudness", vec![invalid().into()], json!({})).unwrap_err();
    assert_eq!(err.code, "E-AUDIO-INVALID");
    // ebur128 refuses absurd rates.
    let mut a = dc(0.1, 1, 1.0, 1);
    a.sample_rate = 5_000_000;
    assert!(run(&ctx, "audio.loudness", vec![a.into()], json!({})).is_err());
}

#[test]
fn normalize_hits_its_target() {
    let ctx = ctx();
    let quiet = sine(1000.0, 48_000, 4.0, 0.02, 2);
    for target in [-16.0, -23.0] {
        let out = run_audio(
            &ctx,
            "audio.normalize",
            quiet.clone(),
            json!({"target": target}),
        )
        .unwrap();
        let lufs = float(data_field(&loudness_of(&ctx, &out), "integrated_lufs"));
        assert!((lufs - target).abs() <= 0.1, "{target}: {lufs}");
    }
}

#[test]
fn normalize_respects_the_true_peak_ceiling() {
    let (ctx, events) = ctx_collect();
    let a = sine(1000.0, 48_000, 2.0, 0.1, 1);
    let out = run_audio(
        &ctx,
        "audio.normalize",
        a,
        json!({"target": -3.0, "true_peak": -2.0}),
    )
    .unwrap();
    assert!(warnings(&events.take()).contains(&"W-AUDIO-PEAK-LIMITED".to_string()));
    let tp = float(data_field(&loudness_of(&ctx, &out), "true_peak_dbtp"));
    assert!(tp <= -1.95, "{tp}");
}

#[test]
fn normalize_rejects_bad_options_and_leaves_silence_alone() {
    let ctx = ctx();
    let a = sine(1000.0, 48_000, 1.0, 0.1, 1);
    assert_eq!(
        run_audio(&ctx, "audio.normalize", a.clone(), json!({"target": 5}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
    assert_eq!(
        run_audio(&ctx, "audio.normalize", a, json!({"target": "loud"}))
            .unwrap_err()
            .code,
        "E-OPT-TYPE"
    );
    let silent = dc(0.0, 48_000, 1.0, 1);
    assert_eq!(
        run_audio(&ctx, "audio.normalize", silent.clone(), json!({}))
            .unwrap()
            .samples,
        silent.samples
    );
}

// ---------------------------------------------------------------- resample

#[test]
fn resample_preserves_frequency_and_level() {
    let ctx = ctx();
    let a = sine(1000.0, 44_100, 1.0, 0.5, 2);
    for quality in ["fast", "medium", "high"] {
        let out = run_audio(
            &ctx,
            "audio.resample",
            a.clone(),
            json!({"rate": 48_000, "quality": quality}),
        )
        .unwrap();
        assert_eq!(out.sample_rate, 48_000);
        assert_eq!(out.frames(), 48_000);
        let f = frequency(&out, 0);
        assert!((f - 1000.0).abs() < 0.5, "{quality}: {f} Hz");
        let mid = &out.samples[9600..86_400];
        assert!(
            (rms(mid) - 0.5 / 2f64.sqrt()).abs() < 0.01,
            "{quality}: rms {}",
            rms(mid)
        );
    }
    let down = run_audio(
        &ctx,
        "audio.resample",
        sine(440.0, 96_000, 0.5, 0.5, 1),
        json!({"rate": 16_000}),
    )
    .unwrap();
    assert!((frequency(&down, 0) - 440.0).abs() < 0.5);
}

#[test]
fn resample_removes_content_above_the_new_nyquist() {
    let ctx = ctx();
    let a = sine(6000.0, 48_000, 0.5, 0.5, 1);
    let out = run_audio(&ctx, "audio.resample", a, json!({"rate": 8000})).unwrap();
    let mid = &out.samples[400..3600];
    assert!(rms(mid) < 0.005, "alias at rms {}", rms(mid));
}

#[test]
fn resample_rejects_bad_rates_and_limits_output() {
    let mut ctx = ctx();
    let a = sine(1000.0, 8000, 0.5, 0.5, 1);
    assert_eq!(
        run_audio(&ctx, "audio.resample", a.clone(), json!({"rate": 0}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
    assert_eq!(
        run_audio(&ctx, "audio.resample", a.clone(), json!({}))
            .unwrap_err()
            .code,
        "E-OPT-REQUIRED"
    );
    ctx.limits = Limits {
        max_decompressed_bytes: 1000,
        ..Limits::default()
    };
    assert_eq!(
        run_audio(&ctx, "audio.resample", a, json!({"rate": 96_000}))
            .unwrap_err()
            .code,
        "E-LIMIT-DECOMPRESSED"
    );
}

// ---------------------------------------------------------------- channels

fn lr(l: f32, r: f32, frames: usize) -> Audio {
    Audio {
        sample_rate: 8000,
        channels: 2,
        samples: [l, r].repeat(frames),
        tags: Vec::new(),
        source_bits: None,
    }
}

#[test]
fn channels_mono_stereo_swap_and_select() {
    let ctx = ctx();
    let a = lr(0.2, 0.6, 4);
    let mono = run_audio(&ctx, "audio.channels", a.clone(), json!({"mode": "mono"})).unwrap();
    assert_eq!(mono.channels, 1);
    assert!(mono.samples.iter().all(|&s| (s - 0.4).abs() < 1e-6));
    let swapped = run_audio(&ctx, "audio.channels", a.clone(), json!({"mode": "swap"})).unwrap();
    assert_eq!(swapped.samples, [0.6f32, 0.2].repeat(4));
    let picked = run_audio(
        &ctx,
        "audio.channels",
        a.clone(),
        json!({"mode": "select", "pick": "2"}),
    )
    .unwrap();
    assert_eq!(
        (picked.channels, picked.samples.clone()),
        (1, vec![0.6f32; 4])
    );
    let reordered = run_audio(
        &ctx,
        "audio.channels",
        a,
        json!({"mode": "select", "pick": "2;1;1"}),
    )
    .unwrap();
    assert_eq!(reordered.channels, 3);
    assert_eq!(&reordered.samples[..3], &[0.6, 0.2, 0.2]);
    let up = run_audio(
        &ctx,
        "audio.channels",
        dc(0.3, 8000, 0.001, 1),
        json!({"mode": "stereo"}),
    )
    .unwrap();
    assert_eq!(up.channels, 2);
    assert!(up.samples.iter().all(|&s| s == 0.3));
}

#[test]
fn channels_downmixes_surround_to_stereo_without_clipping() {
    let ctx = ctx();
    let a = dc(1.0, 8000, 0.01, 6);
    let st = run_audio(&ctx, "audio.channels", a, json!({"mode": "stereo"})).unwrap();
    assert_eq!(st.channels, 2);
    assert!(st.samples.iter().all(|&s| s <= 1.0 && s > 0.9));
}

#[test]
fn channels_rejects_impossible_requests() {
    let ctx = ctx();
    let code = |a: Audio, o| {
        run_audio(&ctx, "audio.channels", a, o)
            .unwrap_err()
            .code
            .clone()
    };
    assert_eq!(
        code(dc(0.1, 8000, 0.01, 1), json!({"mode": "swap"})),
        "E-AUDIO-CHANNELS"
    );
    assert_eq!(
        code(lr(0.1, 0.2, 2), json!({"mode": "select", "pick": "3"})),
        "E-AUDIO-CHANNELS"
    );
    assert_eq!(
        code(lr(0.1, 0.2, 2), json!({"mode": "select", "pick": "0"})),
        "E-AUDIO-CHANNELS"
    );
    assert_eq!(
        code(lr(0.1, 0.2, 2), json!({"mode": "select"})),
        "E-AUDIO-CHANNELS"
    );
    assert_eq!(
        code(lr(0.1, 0.2, 2), json!({"mode": "quad"})),
        "E-OPT-CHOICE"
    );
}

// ---------------------------------------------------------------- fade

#[test]
fn fade_linear_in_and_out() {
    let ctx = ctx();
    let a = dc(0.5, 1000, 1.0, 2);
    let f = run_audio(&ctx, "audio.fade", a, json!({"in": "0.1", "out": "0.2"})).unwrap();
    let left = |i: usize| f.samples[i * 2];
    assert_eq!(left(0), 0.0);
    assert!((left(50) - 0.25).abs() < 1e-6);
    assert_eq!(left(100), 0.5);
    assert_eq!(left(500), 0.5);
    assert!((left(899) - 0.5 * 100.0 / 200.0).abs() < 1e-6);
    assert_eq!(left(999), 0.0);
    assert_eq!(f.samples[1], f.samples[0], "both channels fade together");
}

#[test]
fn fade_equal_power_curve() {
    let ctx = ctx();
    let f = run_audio(
        &ctx,
        "audio.fade",
        dc(1.0, 1000, 1.0, 1),
        json!({"fade_in": "0.2", "curve": "equal-power"}),
    )
    .unwrap();
    let expected = (std::f64::consts::FRAC_PI_4).sin() as f32;
    assert!((f.samples[100] - expected).abs() < 1e-6);
    assert_eq!(f.samples[999], 1.0);
}

#[test]
fn fade_rejects_missing_or_bad_input_and_warns_when_too_long() {
    let (ctx, events) = ctx_collect();
    let code = |o| {
        run_audio(&ctx, "audio.fade", dc(1.0, 1000, 1.0, 1), o)
            .unwrap_err()
            .code
            .clone()
    };
    assert_eq!(code(json!({})), "E-AUDIO-FADE-NONE");
    assert_eq!(code(json!({"in": "x"})), "E-AUDIO-TIME");
    assert_eq!(code(json!({"in": "1", "curve": "log"})), "E-OPT-CHOICE");
    let f = run_audio(
        &ctx,
        "audio.fade",
        dc(1.0, 1000, 0.1, 1),
        json!({"out": "5"}),
    )
    .unwrap();
    assert_eq!(f.samples[99], 0.0);
    assert!(warnings(&events.take()).contains(&"W-AUDIO-FADE-LONG".to_string()));
}

// ---------------------------------------------------------------- gain

#[test]
fn gain_scales_samples() {
    let ctx = ctx();
    let a = dc(0.25, 8000, 0.01, 2);
    let up = run_audio(
        &ctx,
        "audio.gain",
        a.clone(),
        json!({"db": 20.0 * 2f64.log10()}),
    )
    .unwrap();
    assert!(up.samples.iter().all(|&s| (s - 0.5).abs() < 1e-6));
    let down = run_audio(&ctx, "audio.gain", a, json!({"db": -20.0 * 2f64.log10()})).unwrap();
    assert!(down.samples.iter().all(|&s| (s - 0.125).abs() < 1e-6));
}

#[test]
fn gain_clips_with_a_warning() {
    let (ctx, events) = ctx_collect();
    let out = run_audio(
        &ctx,
        "audio.gain",
        dc(0.5, 8000, 0.01, 1),
        json!({"db": 12}),
    )
    .unwrap();
    assert!(out.samples.iter().all(|&s| s == 1.0));
    assert!(warnings(&events.take()).contains(&"W-AUDIO-CLIPPED".to_string()));
}

#[test]
fn gain_rejects_bad_options() {
    let ctx = ctx();
    let a = dc(0.5, 8000, 0.01, 1);
    assert_eq!(
        run_audio(&ctx, "audio.gain", a.clone(), json!({}))
            .unwrap_err()
            .code,
        "E-OPT-REQUIRED"
    );
    assert_eq!(
        run_audio(&ctx, "audio.gain", a.clone(), json!({"db": 1000}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
    assert_eq!(
        run_audio(&ctx, "audio.gain", invalid(), json!({"db": 1}))
            .unwrap_err()
            .code,
        "E-AUDIO-INVALID"
    );
}

// ---------------------------------------------------------------- silence-trim

#[test]
fn silence_trim_removes_leading_and_trailing_silence() {
    let ctx = ctx();
    let mut samples = vec![0.0f32; 500];
    samples.extend(std::iter::repeat_n(0.3f32, 300));
    samples.extend(vec![0.001f32; 200]); // -60 dBFS: below the default -50
    let a = Audio {
        sample_rate: 1000,
        channels: 1,
        samples,
        tags: Vec::new(),
        source_bits: None,
    };
    let out = run_audio(&ctx, "audio.silence-trim", a.clone(), json!({})).unwrap();
    assert_eq!(out.samples, vec![0.3f32; 300]);
    let out = run_audio(&ctx, "audio.silence-trim", a, json!({"threshold": -70})).unwrap();
    assert_eq!(out.frames(), 500);
}

#[test]
fn silence_trim_of_pure_silence_is_empty_with_a_warning() {
    let (ctx, events) = ctx_collect();
    let out = run_audio(&ctx, "audio.silence-trim", dc(0.0, 8000, 0.1, 2), json!({})).unwrap();
    assert_eq!(out.frames(), 0);
    assert!(warnings(&events.take()).contains(&"W-AUDIO-ALL-SILENT".to_string()));
}

#[test]
fn silence_trim_rejects_bad_threshold() {
    let ctx = ctx();
    assert_eq!(
        run_audio(
            &ctx,
            "audio.silence-trim",
            dc(0.1, 8000, 0.1, 1),
            json!({"threshold": 3})
        )
        .unwrap_err()
        .code,
        "E-OPT-RANGE"
    );
    assert_eq!(
        run_audio(&ctx, "audio.silence-trim", invalid(), json!({}))
            .unwrap_err()
            .code,
        "E-AUDIO-INVALID"
    );
}

// ---------------------------------------------------------------- waveform

fn waveform(
    ctx: &oxi_core::Ctx,
    a: Audio,
    o: serde_json::Value,
) -> Result<oxi_core::ir::Raster, oxi_core::OxiError> {
    run(ctx, "audio.waveform", vec![a.into()], o)?
        .remove(0)
        .into_raster()
}

#[test]
fn waveform_draws_the_envelope() {
    let ctx = ctx();
    let r = waveform(
        &ctx,
        sine(200.0, 8000, 1.0, 1.0, 1),
        json!({"width": 64, "height": 33, "color": "#ff0000", "background": "#00000000"}),
    )
    .unwrap();
    assert_eq!((r.width, r.height, r.format), (64, 33, PixelFormat::Rgba8));
    let px = &r.frames[0].data;
    assert_eq!(px.len(), 64 * 33 * 4);
    let at = |x: usize, y: usize| &px[(y * 64 + x) * 4..(y * 64 + x) * 4 + 4];
    // Each column spans more than a full cycle, so it is filled top to bottom.
    assert_eq!(at(10, 0), &[255, 0, 0, 255]);
    assert_eq!(at(10, 16), &[255, 0, 0, 255]);
    assert_eq!(at(10, 32), &[255, 0, 0, 255]);
}

#[test]
fn waveform_of_silence_is_a_centre_line() {
    let ctx = ctx();
    let r = waveform(
        &ctx,
        dc(0.0, 8000, 0.5, 2),
        json!({"width": 20, "height": 11}),
    )
    .unwrap();
    let px = &r.frames[0].data;
    for y in 0..11 {
        let p = &px[(y * 20 + 5) * 4..(y * 20 + 5) * 4 + 4];
        if y == 5 {
            assert_eq!(p, &[0x25, 0x63, 0xeb, 255]);
        } else {
            assert_eq!(p, &[255, 255, 255, 255]);
        }
    }
}

#[test]
fn waveform_rejects_bad_colors_and_huge_images() {
    let mut ctx = ctx();
    let a = dc(0.1, 8000, 0.1, 1);
    assert_eq!(
        waveform(&ctx, a.clone(), json!({"color": "red"}))
            .unwrap_err()
            .code,
        "E-AUDIO-COLOR"
    );
    assert_eq!(
        waveform(&ctx, a.clone(), json!({"background": "#12345"}))
            .unwrap_err()
            .code,
        "E-AUDIO-COLOR"
    );
    assert_eq!(
        waveform(&ctx, a.clone(), json!({"width": 0}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
    ctx.limits = Limits {
        max_pixels: 100,
        ..Limits::default()
    };
    assert_eq!(
        waveform(&ctx, a, json!({})).unwrap_err().code,
        "E-LIMIT-PIXELS"
    );
}

// ---------------------------------------------------------------- cancellation and progress

#[test]
fn long_tools_stop_when_cancelled() {
    let ctx = ctx();
    ctx.cancel.cancel();
    let a = sine(1000.0, 44_100, 0.5, 0.5, 1);
    for (id, o) in [
        ("audio.resample", json!({"rate": 48_000})),
        ("audio.gain", json!({"db": 1})),
        ("audio.loudness", json!({})),
        ("audio.fade", json!({"in": "0.1"})),
        ("audio.waveform", json!({})),
    ] {
        let err = run(&ctx, id, vec![Value::from(a.clone())], o).unwrap_err();
        assert_eq!(err.code, "E-CANCELLED", "{id}");
    }
}
