//! Live-recorded WebM: unknown-size Segment and Clusters, no Cues, no Duration.
//!
//! `mediarecorder_vp8_opus.webm` is a one-second canvas + oscillator clip from
//! headless Chrome's `MediaRecorder`. The VP9 + Opus file is built here in the
//! same shape from the VP9 fixture's frames.

use super::register;
use crate::model::{Codec, Container, Load, Movie, TrackKind};
use crate::{ebml, movie};
use oxi_core::format::{MKV, MP4, WEBM};
use oxi_core::{Blob, Ctx, Registry, Result, Value};
use serde_json::json;
use std::sync::Arc;

const RECORDED: &[u8] = include_bytes!("../tests/fixtures/mediarecorder_vp8_opus.webm");
const VP9: &[u8] = include_bytes!("../tests/fixtures/vp9_chroma.webm");
const UNKNOWN: [u8; 8] = [0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF];

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    register(&mut reg);
    let mut ctx = Ctx::new(Arc::new(reg));
    ctx.deterministic = true;
    ctx
}

fn run(id: &str, input: &[u8], raw: serde_json::Value) -> Result<Vec<Value>> {
    let c = ctx();
    let tool = c.registry.get(id).unwrap();
    let map = raw.as_object().cloned().unwrap_or_default();
    let opts = tool.options().resolve(&map)?;
    let blob = Blob::new(input.to_vec(), WEBM).named("clip.webm");
    tool.run(&c, vec![Value::Bytes(blob)], &opts)
}

fn open(data: &[u8], format: oxi_core::FormatId, load: Load) -> Movie {
    movie::open(&ctx(), data, Some(format), load).unwrap()
}

fn id_bytes(id: u64) -> Vec<u8> {
    let bytes = id.to_be_bytes();
    let skip = bytes.iter().take_while(|b| **b == 0).count();
    bytes[skip..].to_vec()
}

fn el(id: u64, payload: &[u8]) -> Vec<u8> {
    let mut out = id_bytes(id);
    let len = payload.len() as u64;
    // Eight-byte size: 0x01 marker then seven bytes of length.
    out.push(0x01);
    out.extend_from_slice(&len.to_be_bytes()[1..]);
    out.extend_from_slice(payload);
    out
}

fn unknown(id: u64) -> Vec<u8> {
    let mut out = id_bytes(id);
    out.extend_from_slice(&UNKNOWN);
    out
}

fn uint(id: u64, v: u64) -> Vec<u8> {
    el(id, &v.to_be_bytes())
}

fn block(track: u8, rel: i16, key: bool, data: &[u8]) -> Vec<u8> {
    let mut p = vec![0x80 | track];
    p.extend_from_slice(&rel.to_be_bytes());
    p.push(if key { 0x80 } else { 0 });
    p.extend_from_slice(data);
    el(0xA3, &p)
}

fn opus_head() -> Vec<u8> {
    let mut head = b"OpusHead".to_vec();
    head.extend_from_slice(&[1, 2]);
    head.extend_from_slice(&312u16.to_le_bytes());
    head.extend_from_slice(&48000u32.to_le_bytes());
    head.extend_from_slice(&[0, 0, 0]);
    head
}

/// VP9 frames from the fixture plus 20 ms Opus packets, written the way a
/// browser does: unknown sizes, no Duration, no DefaultDuration, no Cues.
fn live_vp9_opus() -> Vec<u8> {
    let source = open(VP9, WEBM, Load::Samples);
    let video = source.video().unwrap();
    let frames: Vec<(u64, bool, Vec<u8>)> = video
        .samples
        .iter()
        .map(|s| {
            (
                s.pts * 1000 / u64::from(video.timescale),
                s.keyframe,
                s.data.clone(),
            )
        })
        .collect();
    let mut file = Vec::new();
    file.extend(el(0x1A45DFA3, &el(0x4282, b"webm")));
    file.extend(unknown(0x18538067));
    let mut info = uint(0x2AD7B1, 1_000_000);
    info.extend(el(0x4D80, b"test"));
    file.extend(el(0x1549A966, &info));
    let mut v = uint(0xB0, u64::from(video.width));
    v.extend(uint(0xBA, u64::from(video.height)));
    let mut t1 = uint(0xD7, 1);
    t1.extend(uint(0x83, 1));
    t1.extend(el(0x86, b"V_VP9"));
    t1.extend(el(0xE0, &v));
    let mut a = el(0xB5, &48000f64.to_be_bytes());
    a.extend(uint(0x9F, 2));
    let mut t2 = uint(0xD7, 2);
    t2.extend(uint(0x83, 2));
    t2.extend(el(0x86, b"A_OPUS"));
    t2.extend(el(0x63A2, &opus_head()));
    t2.extend(el(0xE1, &a));
    let mut tracks = el(0xAE, &t1);
    tracks.extend(el(0xAE, &t2));
    file.extend(el(0x1654AE6B, &tracks));
    let end = frames.last().unwrap().0 + 100;
    // One cluster per 200 ms, video and audio interleaved by time.
    let mut cluster_start = 0u64;
    while cluster_start < end {
        file.extend(unknown(0x1F43B675));
        file.extend(uint(0xE7, cluster_start));
        let next = cluster_start + 200;
        let mut ms = cluster_start;
        while ms < next.min(end) {
            for (pts, key, data) in &frames {
                if *pts == ms {
                    file.extend(block(1, (ms - cluster_start) as i16, *key, data));
                }
            }
            file.extend(block(
                2,
                (ms - cluster_start) as i16,
                true,
                &[0xFC, 0xFF, 0xFE],
            ));
            ms += 20;
        }
        cluster_start = next;
    }
    file
}

mod live {
    use super::*;

    #[test]
    fn recorded_clip_probes_with_duration_from_last_block() {
        let m = open(RECORDED, WEBM, Load::Header);
        let secs = m.duration_secs();
        assert!((0.8..1.4).contains(&secs), "duration {secs}");
        let video = m.video().unwrap();
        assert_eq!(video.codec, Codec::Vp8);
        assert_eq!((video.width, video.height), (64, 48));
        assert!(video.sample_count > 10, "{}", video.sample_count);
        let audio = m
            .tracks
            .iter()
            .find(|t| t.kind == TrackKind::Audio)
            .unwrap();
        assert_eq!(audio.codec, Codec::Opus);
        assert!(audio.sample_count > 10, "{}", audio.sample_count);
        // Header and sample loads agree.
        let full = open(RECORDED, WEBM, Load::Samples);
        assert_eq!(full.duration, m.duration);
        let v = full.video().unwrap();
        assert_eq!(v.samples.len() as u32, video.sample_count);
        assert!(v.samples.iter().all(|s| s.duration >= 1));
        let span = v.duration_ticks as f64 / f64::from(v.timescale);
        assert!((span - secs).abs() < 0.2, "{span} vs {secs}");
    }

    #[test]
    fn recorded_clip_trims_remuxes_and_decodes() {
        let out = run("video.trim", RECORDED, json!({"start": 0.3})).unwrap();
        let data = &out[0].as_blob().unwrap().data;
        let trimmed = open(data, WEBM, Load::Header);
        let total = open(RECORDED, WEBM, Load::Header).duration_secs();
        assert!(trimmed.duration_secs() > 0.2, "{}", trimmed.duration_secs());
        assert!(
            trimmed.duration_secs() <= total,
            "{}",
            trimmed.duration_secs()
        );

        let mkv = run("video.remux", RECORDED, json!({"format": "mkv"})).unwrap();
        let mkv = mkv[0].as_blob().unwrap();
        assert_eq!(mkv.format, Some(MKV));
        let back = open(&mkv.data, MKV, Load::Samples);
        let orig = open(RECORDED, WEBM, Load::Samples);
        assert_eq!(
            back.video().unwrap().samples.len(),
            orig.video().unwrap().samples.len()
        );
        assert_eq!(back.duration, orig.duration);

        // VP8 has no MP4 binding: refused with a code, not a parse error.
        let err = run("video.remux", RECORDED, json!({"format": "mp4"})).unwrap_err();
        assert_eq!(err.code, "E-VIDEO-REMUX-CODEC");

        let frames = run("video.extract-frames", RECORDED, json!({"step": 10})).unwrap();
        assert!(frames.len() >= 2, "{}", frames.len());

        let audio = run("video.extract-audio", RECORDED, json!({})).unwrap();
        assert!(audio[0].as_blob().unwrap().data.starts_with(b"OggS"));
    }

    #[test]
    fn generated_vp9_opus_probes_trims_and_converts_to_mp4() {
        let file = live_vp9_opus();
        let m = open(&file, WEBM, Load::Header);
        assert!(
            (m.duration_secs() - 0.4).abs() < 0.05,
            "{}",
            m.duration_secs()
        );
        assert_eq!(m.video().unwrap().sample_count, 4);

        let out = run("video.trim", &file, json!({"start": 0, "end": 0.2})).unwrap();
        let trimmed = open(&out[0].as_blob().unwrap().data, WEBM, Load::Samples);
        assert!(trimmed.video().unwrap().samples.len() <= 4);

        let mkv = run("video.remux", &file, json!({"format": "mkv"})).unwrap();
        let mkv = open(&mkv[0].as_blob().unwrap().data, MKV, Load::Samples);
        assert_eq!(mkv.video().unwrap().samples.len(), 4);

        let mp4 = run("video.remux", &file, json!({"format": "mp4"})).unwrap();
        let mp4 = mp4[0].as_blob().unwrap();
        assert_eq!(mp4.format, Some(MP4));
        let back = open(&mp4.data, MP4, Load::Samples);
        assert_eq!(back.video().unwrap().codec, Codec::Vp9);
        assert_eq!(back.video().unwrap().samples.len(), 4);
        assert!(
            (back.duration_secs() - 0.4).abs() < 0.05,
            "{}",
            back.duration_secs()
        );
        let audio = back
            .tracks
            .iter()
            .find(|t| t.kind == TrackKind::Audio)
            .unwrap();
        assert_eq!(audio.codec, Codec::Opus);

        let frames = run("video.extract-frames", &file, json!({})).unwrap();
        assert_eq!(frames.len(), 4);
    }

    #[test]
    fn truncated_recording_is_an_error() {
        let c = ctx();
        for cut in [RECORDED.len() - 5, RECORDED.len() / 2 + 3] {
            let err = ebml::parse(&c, &RECORDED[..cut], Container::Webm, Load::Samples);
            assert!(err.is_err(), "cut at {cut} parsed");
        }
        assert!(
            run(
                "video.trim",
                &RECORDED[..RECORDED.len() - 5],
                json!({"start": 0.1})
            )
            .is_err()
        );
    }

    #[test]
    fn hostile_unknown_sizes_are_errors_and_terminate() {
        let c = ctx();
        let head = {
            let mut f = el(0x1A45DFA3, &el(0x4282, b"webm"));
            f.extend(unknown(0x18538067));
            f
        };
        // An unknown-size block inside an unknown-size cluster.
        let mut f = head.clone();
        f.extend(unknown(0x1F43B675));
        f.extend(unknown(0xA3));
        let err = ebml::parse(&c, &f, Container::Webm, Load::Samples).unwrap_err();
        assert_eq!(err.code, "E-VIDEO-EBML");
        // 100 000 empty unknown-size clusters: linear, then no tracks.
        let mut f = head.clone();
        for _ in 0..100_000 {
            f.extend(unknown(0x1F43B675));
        }
        let err = ebml::parse(&c, &f, Container::Webm, Load::Header).unwrap_err();
        assert_eq!(err.code, "E-VIDEO-NO-TRACK");
        // A cluster block claims more bytes than remain.
        let mut f = live_vp9_opus();
        let len = f.len();
        f.truncate(len - 2);
        assert!(ebml::parse(&c, &f, Container::Webm, Load::Samples).is_err());
        // Nested unknown segments still hit the depth limit.
        let mut f = el(0x1A45DFA3, &el(0x4282, b"webm"));
        for _ in 0..10_000 {
            f.extend(unknown(0x18538067));
        }
        let err = ebml::parse(&c, &f, Container::Webm, Load::Header).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-DEPTH");
    }
}
