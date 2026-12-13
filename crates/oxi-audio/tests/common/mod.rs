//! Shared helpers: a registry with the audio family, signal generators and tool runners.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::event::{CollectReporter, Event};
use oxi_core::format::FormatId;
use oxi_core::ir::Audio;
use oxi_core::{Blob, Ctx, OxiError, Registry, Value};
use std::sync::Arc;

pub fn registry() -> Arc<Registry> {
    let mut reg = Registry::new();
    oxi_audio::register(&mut reg);
    Arc::new(reg)
}

pub fn ctx() -> Ctx {
    Ctx::new(registry())
}

/// A context that records events, for checking warnings.
pub fn ctx_collect() -> (Ctx, Arc<CollectReporter>) {
    let reporter = Arc::new(CollectReporter::default());
    let mut ctx = ctx();
    ctx.reporter = reporter.clone();
    (ctx, reporter)
}

pub fn warnings(events: &[Event]) -> Vec<String> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::Warning { code, .. } => Some(code.clone()),
            _ => None,
        })
        .collect()
}

/// A sine at `amp` peak on every channel.
pub fn sine(freq: f64, rate: u32, secs: f64, amp: f64, channels: u16) -> Audio {
    let frames = (secs * f64::from(rate)).round() as usize;
    let mut samples = Vec::with_capacity(frames * usize::from(channels));
    for i in 0..frames {
        let s =
            (amp * (2.0 * std::f64::consts::PI * freq * i as f64 / f64::from(rate)).sin()) as f32;
        for _ in 0..channels {
            samples.push(s);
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

/// The value every sample takes after quantising to `bits` and back.
pub fn on_grid(audio: &Audio, bits: u32) -> Vec<f32> {
    let scale = f64::from(1u32 << (bits - 1));
    audio
        .samples
        .iter()
        .map(|&s| {
            let q = (f64::from(s) * scale).round().clamp(-scale, scale - 1.0);
            (q / scale) as f32
        })
        .collect()
}

pub fn opts(v: serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    v.as_object().cloned().unwrap_or_default()
}

/// Run a tool by id on `inputs` with raw options.
pub fn run(
    ctx: &Ctx,
    id: &str,
    inputs: Vec<Value>,
    raw: serde_json::Value,
) -> Result<Vec<Value>, OxiError> {
    let tool = ctx
        .registry
        .get(id)
        .unwrap_or_else(|| panic!("tool {id} is not registered"));
    let o = tool.options().resolve(&opts(raw))?;
    tool.run(ctx, inputs, &o)
}

pub fn run_audio(
    ctx: &Ctx,
    id: &str,
    audio: Audio,
    raw: serde_json::Value,
) -> Result<Audio, OxiError> {
    let mut out = run(ctx, id, vec![audio.into()], raw)?;
    assert_eq!(out.len(), 1);
    out.remove(0).into_audio()
}

pub fn encode(
    ctx: &Ctx,
    audio: &Audio,
    format: &str,
    raw: serde_json::Value,
) -> Result<Blob, OxiError> {
    let mut out = run(
        ctx,
        &format!("audio.encode.{format}"),
        vec![audio.clone().into()],
        raw,
    )?;
    out.remove(0).into_blob()
}

pub fn decode_bytes(ctx: &Ctx, data: Vec<u8>, format: &str) -> Result<Audio, OxiError> {
    let fmt = FormatId::from_id(format).unwrap();
    let mut out = run(
        ctx,
        &format!("audio.decode.{format}"),
        vec![Blob::new(data, fmt).into()],
        serde_json::json!({}),
    )?;
    out.remove(0).into_audio()
}

pub fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/tests/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

/// Frequency of a channel by counting rising zero crossings with linear interpolation.
pub fn frequency(audio: &Audio, channel: usize) -> f64 {
    let ch = usize::from(audio.channels);
    let s: Vec<f64> = audio
        .samples
        .iter()
        .skip(channel)
        .step_by(ch)
        .map(|&v| f64::from(v))
        .collect();
    // Skip the edges, where filters ring.
    let lo = s.len() / 10;
    let hi = s.len() - s.len() / 10;
    let mut crossings = Vec::new();
    for i in lo..hi - 1 {
        if s[i] <= 0.0 && s[i + 1] > 0.0 {
            crossings.push(i as f64 + s[i] / (s[i] - s[i + 1]));
        }
    }
    let n = crossings.len() - 1;
    let span = crossings[n] - crossings[0];
    n as f64 * f64::from(audio.sample_rate) / span
}

pub fn rms(samples: &[f32]) -> f64 {
    (samples
        .iter()
        .map(|&s| f64::from(s) * f64::from(s))
        .sum::<f64>()
        / samples.len().max(1) as f64)
        .sqrt()
}

/// Run the audio prober on `data` and return its `audio` details.
pub fn probe(ctx: &Ctx, data: Vec<u8>, format: &str) -> Result<serde_json::Value, OxiError> {
    use oxi_core::ProbeReport;
    use oxi_core::probe::Detection;
    let format = FormatId::from_id(format).unwrap();
    let prober = ctx.registry.prober_for(format).unwrap();
    let blob = Blob::new(data, format);
    let mut report = ProbeReport::new(
        Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        blob.data.len() as u64,
    );
    prober.probe(ctx, &blob, &mut report)?;
    Ok(report.details["audio"].clone())
}
