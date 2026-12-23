//! Tool, mux and hostile-input tests. Fixtures are encoded in process.

use super::register;
use crate::encode::{Av1Job, encode_av1};
use crate::model::{Codec, Container, Load, Movie, Sample, Track, TrackKind};
use crate::movie::{self, facts};
use crate::{ebml, isobmff};
use oxi_core::format::{GIF, M4A, MOV, MP4, OPUS};
use oxi_core::ir::{ColorSpace, Data, Frame, PixelFormat, Raster};
use oxi_core::{Blob, Ctx, IrKind, OxiError, Registry, Result, Signature, Tool, Value};
use serde_json::json;
use std::sync::{Arc, OnceLock};

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    register(&mut reg);
    reg.add(GifDec);
    reg.add(GifEnc);
    let mut ctx = Ctx::new(Arc::new(reg));
    ctx.deterministic = true;
    ctx.now_epoch = 0;
    ctx
}

fn run(id: &str, inputs: Vec<Value>, raw: serde_json::Value) -> Result<Vec<Value>> {
    let c = ctx();
    let tool = c.registry.get(id).unwrap();
    let map = raw.as_object().cloned().unwrap_or_default();
    let opts = tool.options().resolve(&map)?;
    tool.run(&c, inputs, &opts)
}

fn solid(w: u32, h: u32, rgb: [u8; 3], delay: u32) -> Frame {
    let mut data = Vec::new();
    for _ in 0..w * h {
        data.extend_from_slice(&rgb);
    }
    Frame {
        data,
        delay_ms: delay,
    }
}

fn encode_clip(frames: usize, key: u32, container: Container) -> Vec<u8> {
    let c = ctx();
    let pics: Vec<Frame> = (0..frames)
        .map(|i| {
            let v = 40 + (i as u8) * 10;
            solid(16, 16, [v, 20, 220 - v], 100)
        })
        .collect();
    let durations = vec![100u32; frames];
    let encoded = encode_av1(
        &c,
        Av1Job {
            frames: &pics,
            width: 16,
            height: 16,
            format: PixelFormat::Rgb8,
            timescale: 1000,
            durations: &durations,
            key_interval: key,
        },
    )
    .unwrap();
    let movie = Movie {
        container,
        timescale: 1000,
        duration: (frames as u64) * 100,
        tracks: vec![encoded.track],
        tags: vec![("title".into(), "clip".into())],
        gps: false,
        chapters: Vec::new(),
        cover: None,
    };
    movie::mux(&c, &movie).unwrap()
}

fn mp4_clip() -> &'static [u8] {
    static CLIP: OnceLock<Vec<u8>> = OnceLock::new();
    CLIP.get_or_init(|| encode_clip(12, 4, Container::Mp4))
}

fn webm_clip() -> &'static [u8] {
    static CLIP: OnceLock<Vec<u8>> = OnceLock::new();
    CLIP.get_or_init(|| encode_clip(8, 4, Container::Webm))
}

fn blob(data: impl AsRef<[u8]>, format: oxi_core::FormatId) -> Value {
    Value::Bytes(Blob::new(data.as_ref().to_vec(), format).named("clip.mp4"))
}

fn code(err: &OxiError) -> &str {
    &err.code
}

fn probe_movie(data: &[u8], format: oxi_core::FormatId) -> Movie {
    movie::open(&ctx(), data, Some(format), Load::Header).unwrap()
}

#[test]
fn trim_snaps_to_keyframes_and_reports_duration() {
    let input = blob(mp4_clip(), MP4);
    let out = run(
        "video.trim",
        vec![input],
        json!({"start": "0.45", "end": "0.75"}),
    )
    .unwrap();
    let movie = probe_movie(&out[0].as_blob().unwrap().data, MP4);
    let video = movie.video().unwrap();
    assert_eq!(video.sample_count, 4, "keyframes at 0.4s and 0.8s");
    assert!(
        (movie.duration_secs() - 0.4).abs() < 0.05,
        "{}",
        movie.duration_secs()
    );
    assert!(video.codec == Codec::Av1);
    assert_eq!((video.width, video.height), (16, 16));
}

#[test]
fn trim_duration_option_and_missing_option() {
    let input = blob(mp4_clip(), MP4);
    let out = run(
        "video.trim",
        vec![input.clone()],
        json!({"start": 0.4, "duration": 0.4}),
    )
    .unwrap();
    let movie = probe_movie(&out[0].as_blob().unwrap().data, MP4);
    assert_eq!(movie.video().unwrap().sample_count, 4);
    let err = run("video.trim", vec![input], json!({})).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-TRIM-NONE");
}

#[test]
fn trim_rejects_garbage() {
    let err = run("video.trim", vec![blob(b"nope", MP4)], json!({"start": 0})).unwrap_err();
    assert!(err.kind == oxi_core::ErrorKind::Corrupt || err.kind == oxi_core::ErrorKind::Usage);
}

#[test]
fn concat_adds_durations_and_rejects_mismatch() {
    let a = blob(mp4_clip(), MP4);
    let b = blob(mp4_clip(), MP4);
    let out = run("video.concat", vec![a, b], json!({})).unwrap();
    let movie = probe_movie(&out[0].as_blob().unwrap().data, MP4);
    assert_eq!(movie.video().unwrap().sample_count, 24);
    assert!((movie.duration_secs() - 2.4).abs() < 0.05);
    let mut other = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    other.tracks[0].width = 32;
    let bad = movie::mux(&ctx(), &other).unwrap();
    let err = run(
        "video.concat",
        vec![blob(mp4_clip(), MP4), blob(bad, MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-CONCAT-PARAMS");
}

#[test]
fn concat_rejects_garbage() {
    let err = run(
        "video.concat",
        vec![blob(mp4_clip(), MP4), blob(b"nope", MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn remux_mp4_mov_round_trip_keeps_samples() {
    let original = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let mov = run(
        "video.remux",
        vec![blob(mp4_clip(), MP4)],
        json!({"format": "mov"}),
    )
    .unwrap();
    assert_eq!(
        mov[0].as_blob().unwrap().format,
        Some(oxi_core::format::MOV)
    );
    let back = run(
        "video.remux",
        vec![Value::Bytes(mov[0].as_blob().unwrap().clone())],
        json!({"format": "mp4"}),
    )
    .unwrap();
    let again = movie::open(
        &ctx(),
        &back[0].as_blob().unwrap().data,
        Some(MP4),
        Load::Samples,
    )
    .unwrap();
    assert_eq!(
        original
            .video()
            .unwrap()
            .samples
            .iter()
            .map(|s| s.data.clone())
            .collect::<Vec<_>>(),
        again
            .video()
            .unwrap()
            .samples
            .iter()
            .map(|s| s.data.clone())
            .collect::<Vec<_>>()
    );
}

#[test]
fn remux_webm_mkv_round_trip_and_illegal_pair() {
    let original = movie::open(
        &ctx(),
        webm_clip(),
        Some(oxi_core::format::WEBM),
        Load::Samples,
    )
    .unwrap();
    let mkv = run(
        "video.remux",
        vec![blob(webm_clip(), oxi_core::format::WEBM)],
        json!({"format": "mkv"}),
    )
    .unwrap();
    assert_eq!(
        mkv[0].as_blob().unwrap().format,
        Some(oxi_core::format::MKV)
    );
    let back = run(
        "video.remux",
        vec![Value::Bytes(mkv[0].as_blob().unwrap().clone())],
        json!({"format": "webm"}),
    )
    .unwrap();
    let again = movie::open(
        &ctx(),
        &back[0].as_blob().unwrap().data,
        Some(oxi_core::format::WEBM),
        Load::Samples,
    )
    .unwrap();
    assert_eq!(
        original.video().unwrap().samples.len(),
        again.video().unwrap().samples.len()
    );
    assert_eq!(
        original.video().unwrap().samples[0].data,
        again.video().unwrap().samples[0].data
    );
    // H.264 has no place in WebM: refused, pointing at MKV.
    let err = run(
        "video.remux",
        vec![blob(H264_BFRAMES, MP4)],
        json!({"format": "webm"}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-REMUX-CODEC");
    assert!(err.to_string().contains("H.264"), "{err}");
    assert!(format!("{err:?}").contains("MKV"), "{err:?}");
}

#[test]
fn remux_mute_leaves_the_sound_out() {
    let with_sound = clip_with(audio_track(Codec::Aac, 44100, 1024, 40), Container::Mp4);
    let tracks = |v: &Value| {
        let b = v.as_blob().unwrap();
        let m = movie::open(&ctx(), &b.data, b.format, Load::Samples).unwrap();
        let audio = m.tracks.iter().filter(|t| t.kind == TrackKind::Audio);
        (m.video().unwrap().samples.len(), audio.count())
    };
    let mut frames = Vec::new();
    for (mute, sound) in [(false, 1), (true, 0)] {
        let out = run(
            "video.remux",
            vec![blob(&with_sound, MP4)],
            json!({"format": "mov", "mute": mute}),
        )
        .unwrap();
        let (n, audio) = tracks(&out[0]);
        assert_eq!(audio, sound);
        frames.push(n);
    }
    assert_eq!(frames[0], frames[1]);
    // A damaged file is an error, not a panic.
    assert!(
        run(
            "video.remux",
            vec![blob(b"\x00\x00\x00\x18ftypisom", MP4)],
            json!({"format": "mov", "mute": true}),
        )
        .is_err()
    );
}

#[test]
fn remux_rejects_h264_in_webm() {
    let mut movie = movie::open(
        &ctx(),
        webm_clip(),
        Some(oxi_core::format::WEBM),
        Load::Samples,
    )
    .unwrap();
    movie.container = Container::Mkv;
    movie.tracks[0].codec = Codec::H264;
    let mkv = movie::mux(&ctx(), &movie).unwrap();
    let err = run(
        "video.remux",
        vec![blob(mkv, oxi_core::format::MKV)],
        json!({"format": "webm"}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-REMUX-CODEC");
}

#[test]
fn strip_removes_gps_tags_chapters_and_cover() {
    let mut movie = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    movie.gps = true;
    movie
        .tags
        .push(("location".into(), "+12.0000-034.0000/".into()));
    movie.chapters.push("intro".into());
    movie.cover = Some(b"COVERART!!".to_vec());
    let bytes = movie::mux(&ctx(), &movie).unwrap();
    let probed = probe_movie(&bytes, MP4);
    assert!(probed.gps);
    assert!(
        probed
            .tags
            .iter()
            .any(|(k, _)| k == "location" || k == "title")
    );
    let stripped = run("video.strip", vec![blob(bytes, MP4)], json!({})).unwrap();
    let body = &stripped[0].as_blob().unwrap().data;
    assert!(!body.windows(10).any(|w| w == b"COVERART!!"));
    let again = probe_movie(body, MP4);
    assert!(!again.gps);
    assert!(again.tags.is_empty());
    assert!(again.chapters.is_empty());
    assert!(again.cover.is_none());
}

#[test]
fn strip_rejects_garbage() {
    let err = run("video.strip", vec![blob(b"nope", MP4)], json!({})).unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn metadata_matches_probe_fields() {
    let input = blob(mp4_clip(), MP4);
    let out = run("video.metadata", vec![input], json!({})).unwrap();
    let data = out[0].as_data().unwrap();
    let Data::Object(fields) = data else {
        panic!("metadata was not an object");
    };
    let get = |name: &str| fields.iter().find(|(k, _)| k == name).map(|(_, v)| v);
    assert_eq!(get("video_codec"), Some(&Data::String("av1".into())));
    assert_eq!(get("width"), Some(&oxi_core::ir::Data::Int(16)));
    assert_eq!(get("height"), Some(&oxi_core::ir::Data::Int(16)));
    assert_eq!(get("frame_count"), Some(&oxi_core::ir::Data::Int(12)));
    let movie = probe_movie(mp4_clip(), MP4);
    let report_facts = facts(&movie);
    assert_eq!(report_facts, data.clone());
}

#[test]
fn metadata_rejects_garbage() {
    let err = run("video.metadata", vec![blob(b"xxxx", MP4)], json!({})).unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn extract_frames_and_thumbnail_round_trip_av1() {
    let input = blob(mp4_clip(), MP4);
    let frames = run(
        "video.extract-frames",
        vec![input.clone()],
        json!({"step": 4}),
    )
    .unwrap();
    assert_eq!(frames.len(), 3);
    let raster = frames[0].as_raster().unwrap();
    assert_eq!((raster.width, raster.height), (16, 16));
    assert_eq!(raster.format, PixelFormat::Rgb8);
    assert_eq!(raster.frames[0].data.len(), 16 * 16 * 3);
    assert!(raster.frames[0].data.iter().any(|b| *b != 0));
    let thumb = run("video.thumbnail", vec![input], json!({"time": 0.5})).unwrap();
    assert_eq!(thumb.len(), 1);
    assert_eq!(thumb[0].as_raster().unwrap().width, 16);
}

#[test]
fn extract_frames_by_timestamp_and_unsupported_codec() {
    let frames = run(
        "video.extract-frames",
        vec![blob(mp4_clip(), MP4)],
        json!({"timestamps": [0.0, 0.5]}),
    )
    .unwrap();
    assert_eq!(frames.len(), 2);
    let mut movie = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    movie.tracks[0].codec = Codec::Hevc;
    let bytes = movie::mux(&ctx(), &movie).unwrap();
    let err = run(
        "video.extract-frames",
        vec![blob(bytes, MP4)],
        json!({"step": 1}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-CODEC-UNSUPPORTED");
    assert!(err.message.contains("hevc"));
    assert!(err.hint.as_ref().unwrap().contains("platform-codec"));
}

#[test]
fn thumbnail_rejects_garbage() {
    let err = run(
        "video.thumbnail",
        vec![blob(b"nope", MP4)],
        json!({"time": 0}),
    )
    .unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn extract_audio_aac_m4a_and_opus_ogg() {
    let mut movie = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    movie.tracks.push(Track {
        id: 2,
        kind: TrackKind::Audio,
        codec: Codec::Aac,
        fourcc: *b"mp4a",
        config: vec![0, 0, 0, 0, 0x03, 0x80],
        width: 0,
        height: 0,
        sample_rate: 44100,
        channels: 2,
        timescale: 44100,
        samples: vec![Sample {
            data: b"aac-frame".to_vec(),
            duration: 1024,
            pts: 0,
            cto: 0,
            keyframe: true,
        }],
        sample_count: 1,
        default_duration: 1024,
        duration_ticks: 1024,
        delay: 0,
        codec_delay_ns: 0,
        rotation: 0,
        language: *b"und",
    });
    let bytes = movie::mux(&ctx(), &movie).unwrap();
    let out = run("video.extract-audio", vec![blob(bytes, MP4)], json!({})).unwrap();
    let audio = out[0].as_blob().unwrap();
    assert_eq!(audio.format, Some(M4A));
    assert!(audio.data.windows(4).any(|w| w == b"M4A " || w == b"ftyp"));
    assert!(audio.data.windows(9).any(|w| w == b"aac-frame"));

    movie.tracks.pop();
    movie.container = Container::Webm;
    movie.tracks.push(Track {
        id: 2,
        kind: TrackKind::Audio,
        codec: Codec::Opus,
        fourcc: *b"Opus",
        config: opus_head(),
        width: 0,
        height: 0,
        sample_rate: 48000,
        channels: 1,
        timescale: 48000,
        samples: vec![Sample {
            data: vec![0x00],
            duration: 960,
            pts: 0,
            cto: 0,
            keyframe: true,
        }],
        sample_count: 1,
        default_duration: 960,
        duration_ticks: 960,
        delay: 0,
        codec_delay_ns: 0,
        rotation: 0,
        language: *b"und",
    });
    let webm = movie::mux(&ctx(), &movie).unwrap();
    let out = run(
        "video.extract-audio",
        vec![blob(webm, oxi_core::format::WEBM)],
        json!({}),
    )
    .unwrap();
    let opus = out[0].as_blob().unwrap();
    assert_eq!(opus.format, Some(OPUS));
    assert!(opus.data.starts_with(b"OggS"));
    assert!(opus.data.windows(8).any(|w| w == b"OpusHead"));
}

fn opus_head() -> Vec<u8> {
    let mut head = b"OpusHead".to_vec();
    head.push(1);
    head.push(1);
    head.extend_from_slice(&0u16.to_le_bytes());
    head.extend_from_slice(&48000u32.to_le_bytes());
    head.extend_from_slice(&0i16.to_le_bytes());
    head.push(0);
    head
}

#[test]
fn extract_audio_errors() {
    let err = run(
        "video.extract-audio",
        vec![blob(mp4_clip(), MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-NO-AUDIO");
    let err = run("video.extract-audio", vec![blob(b"nope", MP4)], json!({})).unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn from_frames_and_gif_conversion() {
    let frame = Raster {
        width: 16,
        height: 16,
        format: PixelFormat::Rgb8,
        color: ColorSpace::Srgb,
        icc: None,
        exif: None,
        xmp: None,
        dpi: None,
        frames: vec![
            solid(16, 16, [10, 20, 30], 0),
            solid(16, 16, [200, 10, 10], 0),
        ],
        loop_count: 0,
    };
    let out = run(
        "video.from-frames",
        vec![Value::from(frame)],
        json!({"fps": 10, "format": "webm"}),
    )
    .unwrap();
    assert_eq!(
        out[0].as_blob().unwrap().format,
        Some(oxi_core::format::WEBM)
    );
    let movie = probe_movie(&out[0].as_blob().unwrap().data, oxi_core::format::WEBM);
    assert_eq!(movie.video().unwrap().sample_count, 2);
    assert_eq!(movie.video().unwrap().codec, Codec::Av1);

    let gif = test_gif(16, 16, 2);
    let mp4 = run(
        "video.from-gif",
        vec![blob(gif.clone(), GIF)],
        json!({"format": "mp4"}),
    )
    .unwrap();
    assert_eq!(mp4[0].as_blob().unwrap().format, Some(MP4));
    let webm = run("video.convert.gif-webm", vec![blob(gif, GIF)], json!({})).unwrap();
    assert_eq!(
        webm[0].as_blob().unwrap().format,
        Some(oxi_core::format::WEBM)
    );
    let err = run("video.from-gif", vec![blob(b"notgif", GIF)], json!({})).unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn to_gif_uses_the_image_encoder() {
    let out = run("video.to-gif", vec![blob(mp4_clip(), MP4)], json!({})).unwrap();
    let blob = out[0].as_blob().unwrap();
    assert_eq!(blob.format, Some(GIF));
    assert!(blob.data.starts_with(b"OXIGIF"));
    assert_eq!(u16::from_be_bytes([blob.data[10], blob.data[11]]), 12);
}

fn run_with(c: &Ctx, id: &str, inputs: Vec<Value>, raw: serde_json::Value) -> Result<Vec<Value>> {
    let tool = c.registry.get(id).unwrap();
    let map = raw.as_object().cloned().unwrap_or_default();
    let opts = tool.options().resolve(&map)?;
    tool.run(c, inputs, &opts)
}

fn gif_header(out: &[Value]) -> (u16, u16, u16, Vec<u16>) {
    let d = &out[0].as_blob().unwrap().data;
    let w = u16::from_be_bytes([d[6], d[7]]);
    let h = u16::from_be_bytes([d[8], d[9]]);
    let n = u16::from_be_bytes([d[10], d[11]]);
    let mut delays = Vec::new();
    let mut at = 12usize;
    for _ in 0..n {
        delays.push(u16::from_be_bytes([d[at], d[at + 1]]));
        at += 2 + usize::from(w) * usize::from(h) * 3;
    }
    (w, h, n, delays)
}

#[test]
fn to_gif_drops_frames_to_the_requested_rate() {
    // The clip is 12 frames at 10 fps; at 5 fps every other frame stays, shown twice as long.
    let out = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"fps": 5}),
    )
    .unwrap();
    let (_, _, n, delays) = gif_header(&out);
    assert_eq!(n, 6);
    assert!(delays.iter().all(|&d| d == 200), "{delays:?}");
    // A rate above the source keeps every frame and never duplicates one.
    let out = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"fps": 50}),
    )
    .unwrap();
    assert_eq!(gif_header(&out).2, 12);
}

#[test]
fn to_gif_cuts_exactly_at_the_asked_times() {
    // 0.35 s to 0.85 s of a 10 fps clip: half of frame 3, frames 4 to 7, half of frame 8.
    let out = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"start": "0.35", "duration": "0.5"}),
    )
    .unwrap();
    let (_, _, n, delays) = gif_header(&out);
    assert_eq!(n, 6);
    assert_eq!(
        delays.iter().map(|&d| u32::from(d)).sum::<u32>(),
        500,
        "{delays:?}"
    );
    let err = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"start": "9"}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-TIME");
    let err = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"duration": "0"}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-TIME");
}

#[test]
fn to_gif_frame_picking_survives_hours_long_frames() {
    // A hostile clip whose frames each last ~136 years at 1 tick a second, sampled at 50 fps:
    // picking frames must not walk the GIF clock tick by tick.
    let mut movie = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let track = &mut movie.tracks[0];
    track.timescale = 1;
    let mut pts = 0u64;
    for s in &mut track.samples {
        s.duration = u32::MAX;
        s.cto = 0;
        s.pts = pts;
        pts += u64::from(u32::MAX);
    }
    let picked = crate::tools::gif_frames(track, 50, 0.0, None);
    assert_eq!(picked.len(), 12);
}

#[test]
fn to_gif_delays_add_up_to_the_clip_length() {
    // 12 frames at 30 fps (0.4 s) sampled at 15 fps: 66.7 ms a frame cannot be one GIF delay, so
    // they alternate 70 and 60 ms and still total 400 ms.
    let mut movie = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let track = &mut movie.tracks[0];
    track.timescale = 3000;
    let picked = crate::tools::gif_frames(track, 15, 0.0, None);
    assert_eq!(picked.len(), 6);
    assert!(
        picked.iter().all(|&(_, d)| d == 60 || d == 70),
        "{picked:?}"
    );
    assert_eq!(picked.iter().map(|&(_, d)| d).sum::<u32>(), 400);
}

#[test]
fn extract_frames_decodes_a_long_clip_one_keyframe_group_at_a_time() {
    // 6 frames of 16x16 to keep, but the whole 12-frame clip is over the limit at once.
    let mut c = ctx();
    c.limits.max_pixels = 16 * 16 * 6;
    let out = run_with(
        &c,
        "video.extract-frames",
        vec![blob(mp4_clip(), MP4)],
        json!({"step": 2}),
    )
    .unwrap();
    assert_eq!(out.len(), 6);
    // Asked out of order across groups: the frames come back in the order asked for.
    let out = run_with(
        &c,
        "video.extract-frames",
        vec![blob(mp4_clip(), MP4)],
        json!({"timestamps": [1.0, 0.0, 0.5]}),
    )
    .unwrap();
    let red: Vec<u8> = out
        .iter()
        .map(|v| v.as_raster().unwrap().frames[0].data[0])
        .collect();
    assert!(red[1] < red[2] && red[2] < red[0], "{red:?}");
}

#[test]
fn a_still_late_in_a_long_keyframe_group_counts_one_frame() {
    // Frame 3 decodes from keyframe 0 (4 frames), but only one is kept: a screen recording with a
    // keyframe every 10 s must not need 10 s of full-size frames for one thumbnail.
    let mut c = ctx();
    c.limits.max_pixels = 16 * 16 * 2;
    let out = run_with(
        &c,
        "video.thumbnail",
        vec![blob(mp4_clip(), MP4)],
        json!({"time": 0.3}),
    )
    .unwrap();
    let still = out[0].as_raster().unwrap();
    assert_eq!((still.width, still.height, still.frames.len()), (16, 16, 1));
    let direct = run(
        "video.thumbnail",
        vec![blob(mp4_clip(), MP4)],
        json!({"time": 0.3}),
    )
    .unwrap();
    assert_eq!(
        still.frames[0].data,
        direct[0].as_raster().unwrap().frames[0].data
    );
}

#[test]
fn extract_frames_too_many_says_how_to_fix_it() {
    let mut c = ctx();
    c.limits.max_pixels = 16 * 16 * 5;
    let err = run_with(
        &c,
        "video.extract-frames",
        vec![blob(mp4_clip(), MP4)],
        json!({"step": 1}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-FRAMES-TOO-MANY");
    assert!(err.hint.as_deref().unwrap_or("").contains("larger step"));
    let err = run(
        "video.extract-frames",
        vec![blob(b"\0\0\0\x08ftypjunk", MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn to_gif_scales_down_but_never_up() {
    let out = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"width": 8}),
    )
    .unwrap();
    let (w, h, n, _) = gif_header(&out);
    assert_eq!((w, h, n), (8, 8, 12));
    let out = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"width": 64}),
    )
    .unwrap();
    assert_eq!(gif_header(&out).0, 16);
    let out = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"width": 0}),
    )
    .unwrap();
    assert_eq!(gif_header(&out).0, 16);
}

#[test]
fn to_gif_decodes_a_long_clip_one_keyframe_group_at_a_time() {
    // The whole clip (12 frames) is over the limit at full size; each 4-frame group is not,
    // and the 8x8 GIF fits. Decoding everything at once used to fail here.
    let mut c = ctx();
    c.limits.max_pixels = 16 * 16 * 5;
    let out = run_with(
        &c,
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"width": 8}),
    )
    .unwrap();
    assert_eq!(gif_header(&out).2, 12);
}

#[test]
fn to_gif_too_big_for_the_limit_says_how_to_fix_it() {
    let mut c = ctx();
    c.limits.max_pixels = 16 * 16 * 5;
    let err = run_with(&c, "video.to-gif", vec![blob(mp4_clip(), MP4)], json!({})).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-GIF-TOO-BIG");
    assert!(err.hint.as_deref().unwrap_or("").contains("shorter"));
    let err = run(
        "video.to-gif",
        vec![blob(b"not a video at all", MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_ne!(code(&err), "");
    let err = run(
        "video.to-gif",
        vec![blob(mp4_clip(), MP4)],
        json!({"fps": 0}),
    )
    .unwrap_err();
    assert_ne!(code(&err), "");
}

#[test]
fn muxer_is_deterministic() {
    let c = ctx();
    let movie = movie::open(&c, mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let a = movie::mux(&c, &movie).unwrap();
    let b = movie::mux(&c, &movie).unwrap();
    assert_eq!(a, b);
    let webm = movie::open(&c, webm_clip(), Some(oxi_core::format::WEBM), Load::Samples).unwrap();
    assert_eq!(
        movie::mux(&c, &webm).unwrap(),
        movie::mux(&c, &webm).unwrap()
    );
}

#[test]
fn trim_summary_mentions_keyframes() {
    let c = ctx();
    let tool = c.registry.get("video.trim").unwrap();
    assert!(tool.summary().contains("keyframe"));
}

#[test]
fn hostile_mp4_inputs_are_errors() {
    let c = ctx();
    let truncated = b"\x00\x00\x00\x20ftyp";
    assert!(isobmff::parse(&c, truncated, Container::Mp4, Load::Samples).is_err());
    let mut huge = vec![0x00, 0x00, 0x10, 0x00];
    huge.extend_from_slice(b"ftyp");
    huge.extend_from_slice(&[0; 4]);
    let err = isobmff::parse(&c, &huge, Container::Mp4, Load::Samples).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-BOX-SIZE");
    let nested = nest_boxes(10_000);
    let err = isobmff::parse(&c, &nested, Container::Mp4, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-LIMIT-DEPTH");
    let mut outside = mp4_clip().to_vec();
    patch_stco(&mut outside);
    let err = isobmff::parse(&c, &outside, Container::Mp4, Load::Samples).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-SAMPLE-RANGE");
    let mut zero = mp4_clip().to_vec();
    patch_dim(&mut zero, 0, 0);
    let err = isobmff::parse(&c, &zero, Container::Mp4, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-DIMENSIONS");
    let mut big = mp4_clip().to_vec();
    patch_dim(&mut big, u16::MAX, u16::MAX);
    let err = isobmff::parse(&c, &big, Container::Mp4, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-LIMIT-PIXELS");
}

#[test]
fn hostile_ebml_inputs_are_errors() {
    let c = ctx();
    assert!(ebml::parse(&c, &[0x1A, 0x45], Container::Webm, Load::Samples).is_err());
    let huge = [0x1A, 0x45, 0xDF, 0xA3, 0x7F, 0xFE];
    let err = ebml::parse(&c, &huge, Container::Webm, Load::Samples).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-ELEMENT-SIZE");
    let nested = nest_segments(10_000);
    let err = ebml::parse(&c, &nested, Container::Mkv, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-LIMIT-DEPTH");
    let cue = cue_outside();
    let err = ebml::parse(&c, &cue, Container::Mkv, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-SAMPLE-RANGE");
    let zero = dim_webm(0, 0);
    let err = ebml::parse(&c, &zero, Container::Webm, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-DIMENSIONS");
    let big = dim_webm(65535, 65535);
    let err = ebml::parse(&c, &big, Container::Webm, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-LIMIT-PIXELS");
}

fn nest_boxes(depth: usize) -> Vec<u8> {
    let mut body = bbox(b"moov", &[]);
    for _ in 1..depth {
        body = bbox(b"moov", &body);
    }
    body
}

fn bbox(typ: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    v.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
    v.extend_from_slice(typ);
    v.extend_from_slice(payload);
    v
}

fn patch_stco(data: &mut [u8]) {
    let pos = find(data, b"stco").unwrap();
    let at = pos + 12;
    data[at..at + 4].copy_from_slice(&0x0FFF_FFF0u32.to_be_bytes());
}

fn patch_dim(data: &mut [u8], w: u16, h: u16) {
    let av01 = data
        .windows(4)
        .rposition(|window| window == b"av01")
        .unwrap();
    data[av01 + 28..av01 + 30].copy_from_slice(&w.to_be_bytes());
    data[av01 + 30..av01 + 32].copy_from_slice(&h.to_be_bytes());
    let tkhd = find(data, b"tkhd").unwrap();
    let at = tkhd + 80;
    data[at..at + 4].copy_from_slice(&(u32::from(w) << 16).to_be_bytes());
    data[at + 4..at + 8].copy_from_slice(&(u32::from(h) << 16).to_be_bytes());
}

fn find(data: &[u8], needle: &[u8]) -> Option<usize> {
    data.windows(needle.len()).position(|w| w == needle)
}

fn nest_segments(depth: usize) -> Vec<u8> {
    let mut body = vec![0x18, 0x53, 0x80, 0x67, 0x80];
    for _ in 1..depth {
        body = wrap_id(0x18538067, &body);
    }
    body
}

fn wrap_id(id: u64, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut tmp = id;
    let mut raw = [0u8; 8];
    let mut n = 0usize;
    while tmp > 0 {
        raw[n] = (tmp & 0xFF) as u8;
        tmp >>= 8;
        n += 1;
    }
    for i in (0..n).rev() {
        out.push(raw[i]);
    }
    write_vint(&mut out, payload.len() as u64);
    out.extend_from_slice(payload);
    out
}

fn write_vint(out: &mut Vec<u8>, value: u64) {
    let width = if value < 0x7F {
        1
    } else if value < 0x3FFF {
        2
    } else {
        3
    };
    let marker = 1u64 << (width * 7);
    let raw = value | marker;
    for i in (0..width).rev() {
        out.push((raw >> (i * 8)) as u8);
    }
}

fn cue_outside() -> Vec<u8> {
    // Segment containing a cue cluster position of 0x00FFFFFF.
    let cue_pos = {
        let mut body = Vec::new();
        body.extend_from_slice(&0x00FF_FFFFu32.to_be_bytes());
        wrap_id(0xF1, &body)
    };
    let cue_track = wrap_id(0xB7, &cue_pos);
    let point = wrap_id(0xBB, &cue_track);
    let cues = wrap_id(0x1C53BB6B, &point);
    // A minimal video track so the file is otherwise a segment. The cue is checked
    // before we require a successful decode, but a track is required to pass NO-TRACK.
    let track = minimal_track(16, 16);
    let tracks = wrap_id(0x1654AE6B, &track);
    let info = {
        let scale = wrap_id(0x2AD7B1, &[0x0F, 0x42, 0x40]);
        wrap_id(0x1549A966, &scale)
    };
    let mut segment = Vec::new();
    segment.extend(info);
    segment.extend(tracks);
    segment.extend(cues);
    let mut file = Vec::new();
    file.extend(ebml_header());
    file.extend(wrap_id(0x18538067, &segment));
    file
}

fn dim_webm(w: u32, h: u32) -> Vec<u8> {
    let track = minimal_track(w, h);
    let tracks = wrap_id(0x1654AE6B, &track);
    let info = wrap_id(0x1549A966, &wrap_id(0x2AD7B1, &[0x0F, 0x42, 0x40]));
    let mut segment = Vec::new();
    segment.extend(info);
    segment.extend(tracks);
    let mut file = Vec::new();
    file.extend(ebml_header());
    file.extend(wrap_id(0x18538067, &segment));
    file
}

fn minimal_track(w: u32, h: u32) -> Vec<u8> {
    let mut entry = Vec::new();
    entry.extend(wrap_id(0xD7, &[1]));
    entry.extend(wrap_id(0x83, &[1]));
    entry.extend(wrap_id(0x86, b"V_VP8"));
    let mut video = Vec::new();
    video.extend(wrap_id(0xB0, &w.to_be_bytes()));
    video.extend(wrap_id(0xBA, &h.to_be_bytes()));
    entry.extend(wrap_id(0xE0, &video));
    wrap_id(0xAE, &entry)
}

fn ebml_header() -> Vec<u8> {
    let mut body = Vec::new();
    body.extend(wrap_id(0x4282, b"webm"));
    wrap_id(0x1A45DFA3, &body)
}

fn test_gif(w: u16, h: u16, n: u16) -> Vec<u8> {
    let mut v = b"OXIGIF".to_vec();
    v.extend_from_slice(&w.to_be_bytes());
    v.extend_from_slice(&h.to_be_bytes());
    v.extend_from_slice(&n.to_be_bytes());
    for i in 0..n {
        v.extend_from_slice(&100u16.to_be_bytes());
        let px = [i as u8, 30, 200];
        for _ in 0..usize::from(w) * usize::from(h) {
            v.extend_from_slice(&px);
        }
    }
    v
}

struct GifDec;
impl Tool for GifDec {
    fn id(&self) -> &'static str {
        "image.decode.gif"
    }
    fn summary(&self) -> &'static str {
        "test gif decoder"
    }
    fn signature(&self) -> Signature {
        Signature::decode(GIF, IrKind::Raster)
    }
    fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let data = inputs.into_iter().next().unwrap().into_blob()?.data;
        if !data.starts_with(b"OXIGIF") || data.len() < 12 {
            return Err(OxiError::corrupt("E-VIDEO-GIF", "not a test gif"));
        }
        let w = u16::from_be_bytes([data[6], data[7]]) as u32;
        let h = u16::from_be_bytes([data[8], data[9]]) as u32;
        let n = u16::from_be_bytes([data[10], data[11]]) as usize;
        let mut at = 12usize;
        let mut frames = Vec::new();
        for _ in 0..n {
            let delay = u16::from_be_bytes([data[at], data[at + 1]]);
            at += 2;
            let len = (w * h * 3) as usize;
            let pixels = data
                .get(at..at + len)
                .ok_or_else(|| OxiError::corrupt("E-VIDEO-GIF", "truncated test gif"))?;
            frames.push(Frame {
                data: pixels.to_vec(),
                delay_ms: u32::from(delay),
            });
            at += len;
        }
        Ok(vec![
            Raster {
                width: w,
                height: h,
                format: PixelFormat::Rgb8,
                color: ColorSpace::Srgb,
                icc: None,
                exif: None,
                xmp: None,
                dpi: None,
                frames,
                loop_count: 0,
            }
            .into(),
        ])
    }
}

struct GifEnc;
impl Tool for GifEnc {
    fn id(&self) -> &'static str {
        "image.encode.gif"
    }
    fn summary(&self) -> &'static str {
        "test gif encoder"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Raster, GIF)
    }
    fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let raster = inputs.into_iter().next().unwrap().into_raster()?;
        let mut v = b"OXIGIF".to_vec();
        v.extend_from_slice(&(raster.width as u16).to_be_bytes());
        v.extend_from_slice(&(raster.height as u16).to_be_bytes());
        v.extend_from_slice(&(raster.frames.len() as u16).to_be_bytes());
        for frame in &raster.frames {
            v.extend_from_slice(&(frame.delay_ms as u16).to_be_bytes());
            v.extend_from_slice(&frame.data);
        }
        Ok(vec![Blob::new(v, GIF).into()])
    }
}

proptest::proptest! {
    #![proptest_config(proptest::test_runner::Config::with_cases(32))]

    #[test]
    fn random_bytes_do_not_panic_mp4(bytes in proptest::collection::vec(proptest::prelude::any::<u8>(), 0..128)) {
        let c = ctx();
        assert!(isobmff::parse(&c, &bytes, Container::Mp4, Load::Samples).is_err());
    }

    #[test]
    fn random_bytes_do_not_panic_ebml(bytes in proptest::collection::vec(proptest::prelude::any::<u8>(), 0..128)) {
        let c = ctx();
        assert!(ebml::parse(&c, &bytes, Container::Webm, Load::Samples).is_err());
    }
}

fn qt_box(typ: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut out = u32::try_from(body.len() + 8)
        .unwrap()
        .to_be_bytes()
        .to_vec();
    out.extend_from_slice(typ);
    out.extend_from_slice(body);
    out
}

/// A QuickTime file with one LPCM audio track whose sample description is
/// version 2, as iPhones and Macs write it.
fn mov_lpcm_v2() -> Vec<u8> {
    let mut ftyp = b"qt  ".to_vec();
    ftyp.extend_from_slice(&[0; 4]);
    ftyp.extend_from_slice(b"qt  ");
    let ftyp = qt_box(b"ftyp", &ftyp);
    let mdat = qt_box(b"mdat", &[1, 2, 3, 4]);
    let data_at = u32::try_from(ftyp.len() + 8).unwrap();

    let mut entry = vec![0u8; 6];
    entry.extend_from_slice(&1u16.to_be_bytes()); // data reference index
    entry.extend_from_slice(&2u16.to_be_bytes()); // version 2
    entry.extend_from_slice(&[0; 6]); // revision, vendor
    for v in [3u16, 16, 0xFFFE, 0] {
        entry.extend_from_slice(&v.to_be_bytes());
    }
    entry.extend_from_slice(&65_536u32.to_be_bytes());
    entry.extend_from_slice(&72u32.to_be_bytes());
    entry.extend_from_slice(&48_000f64.to_bits().to_be_bytes());
    for v in [2u32, 0x7F00_0000, 16, 12, 4, 1] {
        entry.extend_from_slice(&v.to_be_bytes());
    }
    let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
    stsd.extend_from_slice(&qt_box(b"lpcm", &entry));
    let words = |w: &[u32]| w.iter().flat_map(|v| v.to_be_bytes()).collect::<Vec<u8>>();
    let stbl = [
        qt_box(b"stsd", &stsd),
        qt_box(b"stts", &words(&[0, 1, 1, 1])),
        qt_box(b"stsc", &words(&[0, 1, 1, 1, 1])),
        qt_box(b"stsz", &words(&[0, 4, 1])),
        qt_box(b"stco", &words(&[0, 1, data_at])),
    ]
    .concat();
    let minf = qt_box(b"minf", &qt_box(b"stbl", &stbl));
    let mut hdlr = vec![0u8; 8];
    hdlr.extend_from_slice(b"soun");
    hdlr.extend_from_slice(&[0; 13]);
    let mdia = [
        qt_box(b"mdhd", &words(&[0, 0, 0, 48_000, 1, 0])),
        qt_box(b"hdlr", &hdlr),
        minf,
    ]
    .concat();
    let mut tkhd = vec![0u8; 84];
    tkhd[15] = 1;
    let trak = [qt_box(b"tkhd", &tkhd), qt_box(b"mdia", &mdia)].concat();
    let mvhd = words(&[0, 0, 0, 1000, 1]);
    let mut mvhd = mvhd;
    mvhd.resize(100, 0);
    let moov = qt_box(
        b"moov",
        &[qt_box(b"mvhd", &mvhd), qt_box(b"trak", &trak)].concat(),
    );
    [ftyp, mdat, moov].concat()
}

#[test]
fn quicktime_v2_sound_description_is_read() {
    let c = ctx();
    let movie = isobmff::parse(&c, &mov_lpcm_v2(), Container::Mov, Load::Header).unwrap();
    let track = &movie.tracks[0];
    assert_eq!(track.kind, TrackKind::Audio);
    assert_eq!(track.sample_rate, 48_000);
    assert_eq!(track.channels, 2);
}

#[test]
fn quicktime_v2_sound_description_with_bad_rate_is_an_error() {
    let c = ctx();
    let mut file = mov_lpcm_v2();
    let at = file
        .windows(8)
        .position(|w| w == 48_000f64.to_bits().to_be_bytes())
        .unwrap();
    file[at..at + 8].copy_from_slice(&f64::NAN.to_bits().to_be_bytes());
    let err = isobmff::parse(&c, &file, Container::Mov, Load::Header).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-AUDIO");
}

#[test]
fn long_video_probes_under_the_pixel_limit() {
    // The limit bounds decoded buffers; demuxing a long clip allocates none.
    let mut c = ctx();
    c.limits.max_pixels = 16 * 16 * 4; // the clip has 12 frames of 16x16
    let movie = isobmff::parse(&c, mp4_clip(), Container::Mp4, Load::Header).unwrap();
    assert_eq!(movie.tracks[0].sample_count, 12);
    let movie = ebml::parse(&c, webm_clip(), Container::Webm, Load::Header).unwrap();
    assert_eq!(movie.tracks[0].sample_count, 8);
}

/// A `trak` with one sample, handler `handler` and a single sample entry
/// `fourcc` whose body is `entry`. The sample points at `data_at`.
fn side_trak(id: u32, handler: &[u8; 4], fourcc: &[u8; 4], entry: &[u8], data_at: u32) -> Vec<u8> {
    let words = |w: &[u32]| w.iter().flat_map(|v| v.to_be_bytes()).collect::<Vec<u8>>();
    let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
    stsd.extend_from_slice(&qt_box(fourcc, entry));
    let stbl = [
        qt_box(b"stsd", &stsd),
        qt_box(b"stts", &words(&[0, 1, 1, 1])),
        qt_box(b"stsc", &words(&[0, 1, 1, 1, 1])),
        qt_box(b"stsz", &words(&[0, 4, 1])),
        qt_box(b"stco", &words(&[0, 1, data_at])),
    ]
    .concat();
    let minf = qt_box(b"minf", &qt_box(b"stbl", &stbl));
    let mut hdlr = vec![0u8; 8];
    hdlr.extend_from_slice(handler);
    hdlr.extend_from_slice(&[0; 13]);
    let mdia = [
        qt_box(b"mdhd", &words(&[0, 0, 0, 1000, 1, 0])),
        qt_box(b"hdlr", &hdlr),
        minf,
    ]
    .concat();
    let mut tkhd = vec![0u8; 84];
    tkhd[12..16].copy_from_slice(&id.to_be_bytes());
    qt_box(
        b"trak",
        &[qt_box(b"tkhd", &tkhd), qt_box(b"mdia", &mdia)].concat(),
    )
}

/// A v0 sound description with 2 channels at 48 kHz and no children.
fn sound_entry() -> Vec<u8> {
    let mut e = vec![0u8; 6];
    e.extend_from_slice(&1u16.to_be_bytes());
    e.extend_from_slice(&[0; 8]); // version 0, revision, vendor
    e.extend_from_slice(&2u16.to_be_bytes());
    e.extend_from_slice(&16u16.to_be_bytes());
    e.extend_from_slice(&[0; 4]);
    e.extend_from_slice(&(48_000u32 << 16).to_be_bytes());
    e
}

/// The AV1 test clip as a QuickTime file with extra tracks appended to `moov`.
fn mov_with(extra: impl Fn(u32) -> Vec<Vec<u8>>) -> Vec<u8> {
    let mut file = mp4_clip().to_vec();
    file[8..12].copy_from_slice(b"qt  ");
    let data_at = u32::try_from(find(&file, b"mdat").unwrap() + 4).unwrap();
    let moov_at = find(&file, b"moov").unwrap() - 4;
    let size = u32::from_be_bytes(file[moov_at..moov_at + 4].try_into().unwrap()) as usize;
    assert_eq!(moov_at + size, file.len(), "moov is the last box");
    let mut body = file[moov_at + 8..].to_vec();
    for trak in extra(data_at) {
        body.extend_from_slice(&trak);
    }
    file.truncate(moov_at);
    file.extend_from_slice(&qt_box(b"moov", &body));
    file
}

fn iphone_like_mov() -> Vec<u8> {
    mov_with(|at| {
        let keys = qt_box(b"keys", &[0; 8]);
        let mut mebx = vec![0u8; 6];
        mebx.extend_from_slice(&1u16.to_be_bytes());
        mebx.extend_from_slice(&keys);
        let mut tmcd = vec![0u8; 6];
        tmcd.extend_from_slice(&1u16.to_be_bytes());
        tmcd.extend_from_slice(&[0; 18]);
        vec![
            side_trak(2, b"soun", b"apac", &sound_entry(), at),
            side_trak(3, b"meta", b"mebx", &mebx, at),
            side_trak(4, b"meta", b"mebx", &mebx, at),
            side_trak(5, b"tmcd", b"tmcd", &tmcd, at),
        ]
    })
}

type Warnings = Arc<std::sync::Mutex<Vec<(String, String)>>>;

fn collecting_ctx() -> (Ctx, Warnings) {
    let mut c = ctx();
    let seen: Warnings = Arc::default();
    let sink = seen.clone();
    c.reporter = Arc::new(move |event: oxi_core::Event| {
        if let oxi_core::Event::Warning { code, message, .. } = event {
            sink.lock().unwrap().push((code, message));
        }
    });
    (c, seen)
}

#[test]
fn remux_mov_drops_tracks_mp4_cannot_carry() {
    let input = iphone_like_mov();
    let parsed = isobmff::parse(&ctx(), &input, Container::Mov, Load::Header).unwrap();
    assert_eq!(parsed.tracks.len(), 5);
    assert_eq!(parsed.tracks[1].codec_label(), "apac");

    let (c, seen) = collecting_ctx();
    let tool = c.registry.get("video.remux").unwrap();
    let opts = tool
        .options()
        .resolve(json!({"format": "mp4"}).as_object().unwrap())
        .unwrap();
    let out = tool.run(&c, vec![blob(&input, MOV)], &opts).unwrap();
    let bytes = out[0].as_blob().unwrap().data.to_vec();
    let movie = probe_movie(&bytes, MP4);
    assert_eq!(movie.container, Container::Mp4);
    assert_eq!(movie.tracks.len(), 1);
    assert_eq!(movie.tracks[0].codec, Codec::Av1);
    assert_eq!(movie.tracks[0].sample_count, 12);

    let seen = seen.lock().unwrap();
    assert!(seen.iter().all(|(code, _)| code == "W-VIDEO-TRACK-DROPPED"));
    let messages: Vec<&str> = seen.iter().map(|(_, m)| m.as_str()).collect();
    assert_eq!(messages.len(), 3, "{messages:?}");
    assert!(messages[0].contains("1 apac track:"), "{messages:?}");
    assert!(messages[1].contains("2 mebx tracks"), "{messages:?}");
    assert!(messages[2].contains("1 tmcd track:"), "{messages:?}");
}

#[test]
fn remux_to_mov_also_drops_unknown_audio() {
    // mov -> mov keeps AV1; the unknown audio codec is still dropped since the
    // muxer has no sample entry for it.
    let input = mov_with(|at| vec![side_trak(2, b"soun", b"apac", &sound_entry(), at)]);
    let (c, seen) = collecting_ctx();
    let movie = movie::open(&c, &input, Some(MOV), Load::Samples).unwrap();
    let out = movie::remux(&c, &movie, Container::Mov).unwrap();
    assert_eq!(out.tracks.len(), 1);
    assert_eq!(seen.lock().unwrap().len(), 1);
    let bytes = movie::mux(&c, &out).unwrap();
    assert_eq!(probe_movie(&bytes, MOV).tracks.len(), 1);
}

#[test]
fn remux_with_only_illegal_tracks_is_an_error() {
    let mut file = mov_lpcm_v2();
    let at = find(&file, b"lpcm").unwrap();
    file[at..at + 4].copy_from_slice(b"apac");
    let err = run(
        "video.remux",
        vec![blob(&file, MOV)],
        json!({"format": "mp4"}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-CODEC-ILLEGAL");
    assert!(err.to_string().contains("apac"), "{err}");
}

#[test]
fn malformed_side_track_sample_entries_are_errors() {
    // An entry whose size runs past its stsd.
    let overlong = mov_with(|at| {
        let mut trak = side_trak(2, b"meta", b"mebx", &[0; 8], at);
        let pos = find(&trak, b"mebx").unwrap() - 4;
        trak[pos..pos + 4].copy_from_slice(&0xFFFFu32.to_be_bytes());
        vec![trak]
    });
    // A sound entry too short to hold a sound description.
    let short = mov_with(|at| vec![side_trak(2, b"soun", b"apac", &[0; 4], at)]);
    for file in [overlong, short] {
        assert!(isobmff::parse(&ctx(), &file, Container::Mov, Load::Samples).is_err());
        assert!(
            run(
                "video.remux",
                vec![blob(&file, MOV)],
                json!({"format": "mp4"})
            )
            .is_err()
        );
    }
}

// ---------------------------------------------------------------- H.264

/// 96x64, 16 frames at 10 fps, x264 High profile with B-frames (pyramid),
/// keyframe every 8: samples are stored in decode order with `ctts` offsets,
/// and many NAL units are 256 to 511 bytes long (`00 00 01 xx` length prefix).
const H264_BFRAMES: &[u8] = include_bytes!("../tests/fixtures/h264_bframes.mp4");

/// Mean R, G, B of each frame in presentation order, from
/// `ffmpeg -i h264_bframes.mp4 -f rawvideo -pix_fmt rgb24`.
const H264_MEANS: [[i32; 3]; 16] = [
    [47, 0, 78],
    [84, 122, 87],
    [121, 137, 96],
    [158, 111, 104],
    [195, 125, 112],
    [165, 144, 120],
    [104, 114, 127],
    [51, 133, 132],
    [87, 124, 138],
    [125, 122, 143],
    [161, 137, 146],
    [198, 123, 150],
    [160, 125, 151],
    [99, 132, 151],
    [55, 118, 150],
    [90, 133, 147],
];

fn mean_rgb(value: &Value) -> [i32; 3] {
    let Value::Raster(r) = value else {
        panic!("not a raster")
    };
    let px = &r.frames[0].data;
    let n = (px.len() / 3) as f64;
    let mut sum = [0f64; 3];
    for c in px.as_chunks::<3>().0 {
        for k in 0..3 {
            sum[k] += f64::from(c[k]);
        }
    }
    [0, 1, 2].map(|k| (sum[k] / n).round() as i32)
}

fn assert_frame(value: &Value, index: usize) {
    let got = mean_rgb(value);
    let want = H264_MEANS[index];
    for k in 0..3 {
        assert!(
            (got[k] - want[k]).abs() <= 3,
            "frame {index}: mean {got:?}, ffmpeg {want:?}"
        );
    }
}

/// 64x36 SMPTE HD bars, x264, tagged BT.709 limited range in the SPS.
const H264_BT709: &[u8] = include_bytes!("../tests/fixtures/h264_bt709.mp4");

#[test]
fn h264_tagged_bt709_decodes_with_its_matrix() {
    let frames = run(
        "video.extract-frames",
        vec![blob(H264_BT709, MP4)],
        json!({}),
    )
    .unwrap();
    let Value::Raster(r) = &frames[0] else {
        panic!("not a raster")
    };
    let bpp = r.format.bytes_per_pixel();
    // ffmpeg's RGB for row 8 (it reads the tag); BT.601 would give cyan
    // (40, 235, 192), green (32, 255, 15) and magenta (163, 0, 176).
    for (x, want) in [
        (20usize, [23, 214, 193]),
        (28, [15, 224, 8]),
        (36, [178, 0, 182]),
        (44, [2, 0, 184]),
    ] {
        let at = (8 * r.width as usize + x) * bpp;
        let got = &r.frames[0].data[at..at + 3];
        for (g, w) in got.iter().zip(want) {
            assert!(g.abs_diff(w) <= 4, "x {x}: {got:?}, ffmpeg {want:?}");
        }
    }
}

#[test]
fn h264_bframes_decode_every_frame_in_presentation_order() {
    let movie = movie::open(&ctx(), H264_BFRAMES, Some(MP4), Load::Samples).unwrap();
    let video = movie.video().unwrap();
    assert!(video.samples.iter().any(|s| s.cto != 0), "fixture has ctts");
    assert!(
        video.samples.iter().any(|s| s.data[..3] == [0, 0, 1]),
        "fixture has a NAL whose length prefix looks like a start code"
    );
    let frames = run(
        "video.extract-frames",
        vec![blob(H264_BFRAMES, MP4)],
        json!({}),
    )
    .unwrap();
    assert_eq!(frames.len(), 16);
    for (i, frame) in frames.iter().enumerate() {
        assert_frame(frame, i);
    }
    let stepped = run(
        "video.extract-frames",
        vec![blob(H264_BFRAMES, MP4)],
        json!({"step": 5}),
    )
    .unwrap();
    assert_eq!(stepped.len(), 4);
    for (frame, index) in stepped.iter().zip([0, 5, 10, 15]) {
        assert_frame(frame, index);
    }
}

#[test]
fn h264_bframes_frames_by_time_and_gif() {
    let frames = run(
        "video.extract-frames",
        vec![blob(H264_BFRAMES, MP4)],
        json!({"timestamps": [0.0, 0.9, 1.3]}),
    )
    .unwrap();
    for (frame, index) in frames.iter().zip([0, 9, 13]) {
        assert_frame(frame, index);
    }
    // Frame 14 is a B-frame stored after frame 15.
    let thumb = run(
        "video.thumbnail",
        vec![blob(H264_BFRAMES, MP4)],
        json!({"time": 1.4}),
    )
    .unwrap();
    assert_frame(&thumb[0], 14);
    let gif = run("video.to-gif", vec![blob(H264_BFRAMES, MP4)], json!({})).unwrap();
    let data = &gif[0].as_blob().unwrap().data;
    assert_eq!(u16::from_be_bytes([data[10], data[11]]), 16);
    assert_eq!(u16::from_be_bytes([data[12], data[13]]), 100);
}

#[test]
fn h264_remux_keeps_composition_offsets() {
    let mov = run(
        "video.remux",
        vec![blob(H264_BFRAMES, MP4)],
        json!({"format": "mov"}),
    )
    .unwrap();
    let mov = mov[0].as_blob().unwrap().clone();
    let before = movie::open(&ctx(), H264_BFRAMES, Some(MP4), Load::Samples).unwrap();
    let after = movie::open(&ctx(), &mov.data, Some(MOV), Load::Samples).unwrap();
    let offsets = |m: &Movie| {
        m.video()
            .unwrap()
            .samples
            .iter()
            .map(|s| s.present())
            .collect::<Vec<_>>()
    };
    assert_eq!(offsets(&before).len(), 16);
    assert_eq!(offsets(&before), offsets(&after));
    let frames = run("video.extract-frames", vec![Value::Bytes(mov)], json!({})).unwrap();
    assert_eq!(frames.len(), 16);
    for (i, frame) in frames.iter().enumerate() {
        assert_frame(frame, i);
    }
}

#[test]
fn h264_damaged_samples_are_errors_not_panics() {
    let c = ctx();
    let movie = movie::open(&c, H264_BFRAMES, Some(MP4), Load::Samples).unwrap();
    let base = movie.video().unwrap().clone();
    // Garbage in every sample, a bad length prefix, and an empty sample.
    let mut seed = 0x2545_f491_u32;
    for variant in 0..4 {
        let mut track = base.clone();
        for sample in &mut track.samples {
            match variant {
                0 => {
                    for b in sample.data.iter_mut().skip(5) {
                        seed ^= seed << 13;
                        seed ^= seed >> 17;
                        seed ^= seed << 5;
                        *b = seed as u8;
                    }
                }
                1 => sample.data[0] = 0x7f,
                2 => sample.data.clear(),
                _ => sample.data.truncate(sample.data.len() / 2),
            }
        }
        let indices: Vec<usize> = (0..track.samples.len()).collect();
        // Truncated or garbage slices may still decode to something; what
        // matters is no panic, and an empty sample is an error.
        let result = crate::decode::decode_indices(&c, &track, &indices);
        if variant == 2 {
            assert_eq!(code(&result.unwrap_err()), "E-VIDEO-DECODE");
        }
    }
    let mut track = base.clone();
    track.config.truncate(3);
    assert!(crate::decode::decode_indices(&c, &track, &[0]).is_err());
}

/// 64x48, 4 frames, libvpx VP9 4:2:0: chroma planes are half size.
const VP9_CHROMA: &[u8] = include_bytes!("../tests/fixtures/vp9_chroma.webm");

#[test]
fn vp9_chroma_is_subsampled() {
    let want = [[31, 23, 63], [68, 114, 76], [105, 205, 88], [142, 40, 102]];
    let frames = run(
        "video.extract-frames",
        vec![blob(VP9_CHROMA, oxi_core::format::WEBM)],
        json!({}),
    )
    .unwrap();
    assert_eq!(frames.len(), 4);
    for (frame, want) in frames.iter().zip(want) {
        let got = mean_rgb(frame);
        for k in 0..3 {
            assert!(
                (got[k] - want[k]).abs() <= 3,
                "mean {got:?}, ffmpeg {want:?}"
            );
        }
    }
}

/// Real-clip check, run by hand: `OXI_VIDEO_CLIPS=<dir> cargo test -p oxi-video
/// real_clips -- --ignored --nocapture`. Writes `<clip>.rgb` (every frame as
/// packed RGB, presentation order) next to each clip, to compare against
/// `ffmpeg -f rawvideo -pix_fmt rgb24`.
#[test]
#[ignore]
fn real_clips() {
    let Ok(dir) = std::env::var("OXI_VIDEO_CLIPS") else {
        return;
    };
    let mut paths: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| {
            p.extension()
                .is_some_and(|e| ["mp4", "mov", "webm", "mkv"].iter().any(|x| e == *x))
        })
        .collect();
    paths.sort();
    for path in paths {
        let data = std::fs::read(&path).unwrap();
        let format = match path.extension().and_then(|e| e.to_str()) {
            Some("mov") => MOV,
            Some("webm") => oxi_core::format::WEBM,
            Some("mkv") => oxi_core::format::MKV,
            _ => MP4,
        };
        match run("video.extract-frames", vec![blob(&data, format)], json!({})) {
            Ok(frames) => {
                let mut rgb = Vec::new();
                for f in &frames {
                    let Value::Raster(r) = f else { panic!() };
                    rgb.extend_from_slice(&r.frames[0].data);
                }
                std::fs::write(path.with_extension("rgb"), rgb).unwrap();
                println!("{}: {} frames", path.display(), frames.len());
            }
            Err(err) => println!("{}: ERROR {err}", path.display()),
        }
    }
}

// ---------------------------------------------------------------- cross-family remux

/// Every frame as packed RGB, in presentation order.
fn decoded(bytes: &[u8], format: oxi_core::FormatId) -> Vec<Vec<u8>> {
    run("video.extract-frames", vec![blob(bytes, format)], json!({}))
        .unwrap()
        .iter()
        .map(|v| {
            let Value::Raster(r) = v else {
                panic!("not a raster")
            };
            r.frames[0].data.clone()
        })
        .collect()
}

fn remux_to(bytes: &[u8], from: oxi_core::FormatId, to: &str) -> Vec<u8> {
    let out = run(
        "video.remux",
        vec![blob(bytes, from)],
        json!({ "format": to }),
    )
    .unwrap();
    out[0].as_blob().unwrap().data.to_vec()
}

#[test]
fn h264_bframes_mp4_to_mkv_and_back_decodes_identically() {
    use oxi_core::format::MKV;
    let original = decoded(H264_BFRAMES, MP4);
    assert_eq!(original.len(), 16);

    let mkv = remux_to(H264_BFRAMES, MP4, "mkv");
    let parsed = movie::open(&ctx(), &mkv, Some(MKV), Load::Samples).unwrap();
    assert_eq!(parsed.container, Container::Mkv);
    let video = parsed.video().unwrap();
    assert_eq!(video.codec, Codec::H264);
    // Blocks stay in decode order with presentation times: the first frame
    // shows at 0 and the times are a permutation of 0, 100, ..., 1500 ms.
    let src = movie::open(&ctx(), H264_BFRAMES, Some(MP4), Load::Samples).unwrap();
    let src_video = src.video().unwrap();
    assert_eq!(src_video.delay, 2048, "fixture edit list");
    for (a, b) in video.samples.iter().zip(&src_video.samples) {
        assert_eq!(a.data, b.data, "decode order is kept");
    }
    let mut times: Vec<u64> = video.samples.iter().map(|s| s.pts).collect();
    assert_ne!(times, {
        let mut t = times.clone();
        t.sort_unstable();
        t
    });
    times.sort_unstable();
    assert_eq!(times, (0..16).map(|i| i * 100).collect::<Vec<_>>());
    assert_eq!(decoded(&mkv, MKV), original);

    let back = remux_to(&mkv, MKV, "mp4");
    let again = movie::open(&ctx(), &back, Some(MP4), Load::Samples).unwrap();
    let v = again.video().unwrap();
    assert!(v.samples.iter().any(|s| s.cto != 0), "ctts rebuilt");
    assert!(v.delay > 0, "edit list rebuilt");
    let shown: Vec<i64> = v
        .samples
        .iter()
        .map(|s| s.present() - i64::try_from(v.delay).unwrap())
        .collect();
    let mut sorted = shown.clone();
    sorted.sort_unstable();
    assert_eq!(sorted, (0..16).map(|i| i * 100).collect::<Vec<_>>());
    assert_eq!(decoded(&back, MP4), original);
    // And MOV, the other ISO target.
    let mov = remux_to(&mkv, MKV, "mov");
    assert_eq!(decoded(&mov, MOV), original);
}

#[test]
fn vp9_webm_to_mp4_and_back_decodes_identically() {
    use oxi_core::format::WEBM;
    let original = decoded(VP9_CHROMA, WEBM);
    assert_eq!(original.len(), 4);
    let mp4 = remux_to(VP9_CHROMA, WEBM, "mp4");
    let parsed = isobmff::parse(&ctx(), &mp4, Container::Mp4, Load::Samples).unwrap();
    let video = parsed.video().unwrap();
    assert_eq!(video.codec, Codec::Vp9);
    // vpcC version 1: profile 0, 8-bit 4:2:0.
    assert_eq!(video.config.len(), 12);
    assert_eq!(video.config[0], 1);
    assert_eq!(video.config[4], 0);
    assert_eq!(video.config[6] >> 4, 8);
    assert_eq!(decoded(&mp4, MP4), original);
    let back = remux_to(&mp4, MP4, "webm");
    let webm = movie::open(&ctx(), &back, Some(WEBM), Load::Samples).unwrap();
    assert_eq!(webm.container, Container::Webm);
    assert!(webm.video().unwrap().config.is_empty(), "no vpcC in WebM");
    assert_eq!(decoded(&back, WEBM), original);
}

#[test]
fn av1_mp4_to_webm_keeps_samples() {
    use oxi_core::format::WEBM;
    let webm = remux_to(mp4_clip(), MP4, "webm");
    let a = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let b = movie::open(&ctx(), &webm, Some(WEBM), Load::Samples).unwrap();
    let (va, vb) = (a.video().unwrap(), b.video().unwrap());
    assert_eq!(vb.codec, Codec::Av1);
    assert_eq!(va.config, vb.config, "av1C is the Matroska CodecPrivate");
    assert_eq!(va.samples.len(), vb.samples.len());
    for (x, y) in va.samples.iter().zip(&vb.samples) {
        assert_eq!(x.data, y.data);
        assert_eq!(x.keyframe, y.keyframe);
    }
    assert_eq!(decoded(&webm, WEBM), decoded(mp4_clip(), MP4));
}

#[test]
fn rotation_and_language_cross_families() {
    use oxi_core::format::MKV;
    let mut movie = movie::open(&ctx(), H264_BFRAMES, Some(MP4), Load::Samples).unwrap();
    movie.tracks[0].rotation = 270;
    movie.tracks[0].language = *b"fra";
    let mp4 = movie::mux(&ctx(), &movie).unwrap();
    let mkv = remux_to(&mp4, MP4, "mkv");
    let m = movie::open(&ctx(), &mkv, Some(MKV), Load::Header).unwrap();
    assert_eq!(m.tracks[0].rotation, 270);
    assert_eq!(&m.tracks[0].language, b"fra");
    let back = remux_to(&mkv, MKV, "mov");
    let m = movie::open(&ctx(), &back, Some(MOV), Load::Header).unwrap();
    assert_eq!(m.tracks[0].rotation, 270);
    assert_eq!(&m.tracks[0].language, b"fra");
}

#[test]
fn aac_and_opus_configs_map_both_ways() {
    // esds as most muxers write it, with one-byte descriptor lengths.
    let esds = [
        0, 0, 0, 0, 0x03, 0x19, 0, 1, 0, 0x04, 0x11, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0x05, 0x02, 0x12, 0x10, 0x06, 0x01, 0x02,
    ];
    assert_eq!(crate::crossmux::esds_to_asc(&esds).unwrap(), [0x12, 0x10]);
    let built = crate::crossmux::asc_to_esds(&[0x11, 0x90]).unwrap();
    assert_eq!(crate::crossmux::esds_to_asc(&built).unwrap(), [0x11, 0x90]);
    // Opus TOC: 20 ms CELT frame, two 10 ms frames, code 3 with 3 frames.
    assert_eq!(crate::crossmux::opus_samples(&[0xF8]), Some(960));
    assert_eq!(crate::crossmux::opus_samples(&[0xF1]), Some(960));
    assert_eq!(crate::crossmux::opus_samples(&[0xFB, 0x03]), Some(2880));
    assert_eq!(crate::crossmux::opus_samples(&[0xFB, 0x3F]), None);
    assert_eq!(crate::crossmux::opus_samples(&[]), None);
}

#[test]
fn aac_track_crosses_families() {
    use oxi_core::format::MKV;
    // A synthetic AAC track: the payloads are opaque to the muxers.
    let mut movie = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let samples: Vec<Sample> = (0..10u32)
        .map(|i| Sample {
            data: vec![0x21, i as u8, 0x40],
            duration: 1024,
            pts: u64::from(i) * 1024,
            cto: 0,
            keyframe: true,
        })
        .collect();
    let mut audio = movie.tracks[0].clone();
    audio.id = 2;
    audio.kind = TrackKind::Audio;
    audio.codec = Codec::Aac;
    audio.config = crate::crossmux::asc_to_esds(&[0x12, 0x10]).unwrap();
    audio.width = 0;
    audio.height = 0;
    audio.sample_rate = 44_100;
    audio.channels = 2;
    audio.timescale = 44_100;
    audio.default_duration = 1024;
    audio.duration_ticks = 10 * 1024;
    audio.sample_count = 10;
    audio.delay = 1024; // AAC priming, as an edit list
    audio.samples = samples;
    movie.tracks.push(audio);
    let mp4 = movie::mux(&ctx(), &movie).unwrap();

    let mkv = remux_to(&mp4, MP4, "mkv");
    let m = movie::open(&ctx(), &mkv, Some(MKV), Load::Samples).unwrap();
    let a = m.audio().unwrap();
    assert_eq!(a.config, [0x12, 0x10], "CodecPrivate is the bare ASC");
    assert_eq!(a.codec_delay_ns, 23_219_955, "priming becomes CodecDelay");
    assert_eq!(a.samples.len(), 10);

    let back = remux_to(&mkv, MKV, "mp4");
    let m = movie::open(&ctx(), &back, Some(MP4), Load::Samples).unwrap();
    let a = m.audio().unwrap();
    assert_eq!(a.timescale, 44_100);
    assert!(a.samples.iter().all(|s| s.duration == 1024));
    assert_eq!(a.delay, 1024, "CodecDelay becomes an edit list again");
    assert_eq!(
        crate::crossmux::esds_to_asc(&a.config).unwrap(),
        [0x12, 0x10]
    );
    assert_eq!(a.samples[3].data, [0x21, 3, 0x40]);

    // AAC has no place in WebM: dropped with a warning, the video stays.
    let (c, seen) = collecting_ctx();
    let parsed = movie::open(&c, &back, Some(MP4), Load::Samples).unwrap();
    let webm = movie::remux(&c, &parsed, Container::Webm).unwrap();
    assert_eq!(webm.tracks.len(), 1);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].0, "W-VIDEO-TRACK-DROPPED");
    // The MKV -> M4A audio extraction writes a real esds too.
    let m4a = run("video.extract-audio", vec![blob(&mkv, MKV)], json!({})).unwrap();
    let m = movie::open(
        &ctx(),
        &m4a[0].as_blob().unwrap().data,
        Some(M4A),
        Load::Header,
    )
    .unwrap();
    assert_eq!(
        crate::crossmux::esds_to_asc(&m.tracks[0].config).unwrap(),
        [0x12, 0x10]
    );
}

#[test]
fn cross_remux_refuses_codecs_the_target_cannot_hold() {
    use oxi_core::format::{MKV, WEBM};
    // VP8 video has no MP4 mapping we write.
    let mut movie = movie::open(&ctx(), VP9_CHROMA, Some(WEBM), Load::Samples).unwrap();
    movie.tracks[0].codec = Codec::Vp8;
    movie.container = Container::Mkv;
    let mkv = movie::mux(&ctx(), &movie).unwrap();
    let err = run(
        "video.remux",
        vec![blob(&mkv, MKV)],
        json!({"format": "mp4"}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-REMUX-CODEC");
    assert!(err.to_string().contains("VP8"), "{err}");
    // VP9 is fine in MP4 but not in MOV.
    let err = run(
        "video.remux",
        vec![blob(VP9_CHROMA, WEBM)],
        json!({"format": "mov"}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-REMUX-CODEC");
}

#[test]
fn cross_remux_of_hostile_input_errors_without_panic() {
    use oxi_core::format::MKV;
    let mkv = remux_to(H264_BFRAMES, MP4, "mkv");
    // Every truncation and a sweep of byte flips: errors are fine, panics not.
    let mut seed = 0x9E37_79B9_u32;
    for cut in (8..mkv.len()).step_by(97) {
        let _ = run(
            "video.remux",
            vec![blob(&mkv[..cut], MKV)],
            json!({"format": "mp4"}),
        );
    }
    for _ in 0..200 {
        let mut bad = mkv.clone();
        for _ in 0..4 {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let at = (seed as usize) % bad.len();
            bad[at] = (seed >> 8) as u8;
        }
        let _ = run(
            "video.remux",
            vec![blob(&bad, MKV)],
            json!({"format": "mov"}),
        );
    }
    // A broken esds is an error, not a silent empty config.
    let mut movie = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let mut audio = movie.tracks[0].clone();
    audio.kind = TrackKind::Audio;
    audio.codec = Codec::Aac;
    audio.config = vec![0, 0, 0, 0, 0x03, 0xFF, 0xFF];
    audio.sample_rate = 48_000;
    audio.channels = 1;
    movie.tracks.push(audio);
    let err = movie::remux(&ctx(), &movie, Container::Mkv).unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-AAC-CONFIG");
    // Garbage descriptors and VP9 headers never panic.
    for n in 0..64u8 {
        let junk: Vec<u8> = (0..n).map(|i| i.wrapping_mul(37) ^ n).collect();
        let _ = crate::crossmux::esds_to_asc(&junk);
        let _ = crate::crossmux::opus_samples(&junk);
    }
}

/// Real-clip cross-remux check, run by hand with a local FFmpeg:
/// `OXI_VIDEO_CLIPS=<empty dir> cargo test -p oxi-video cross_remux_real_clips
/// -- --ignored --nocapture`. Encodes clips into the directory, remuxes them
/// and compares codec, frame count, duration and timestamp order with ffprobe.
#[test]
#[ignore]
fn cross_remux_real_clips() {
    use std::process::Command;
    let Ok(dir) = std::env::var("OXI_VIDEO_CLIPS") else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    let ff = |args: &[&str]| {
        let ok = Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y"])
            .args(args)
            .current_dir(&dir)
            .status()
            .unwrap()
            .success();
        assert!(ok, "ffmpeg {args:?}");
    };
    let probe = |name: &str, entries: &str| -> String {
        let out = Command::new("ffprobe")
            .args(["-v", "error", "-count_frames", "-select_streams", "v:0"])
            .args(["-show_entries", entries])
            .args(["-of", "default=nw=1:nk=1"])
            .arg(dir.join(name))
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    let src = |d: &str| {
        vec![
            "-f".to_string(),
            "lavfi".into(),
            "-i".into(),
            format!("testsrc2=size=320x240:rate=30000/1001:duration={d}"),
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            format!("sine=frequency=440:duration={d}"),
        ]
    };
    let enc = |d: &str, rest: &[&str]| {
        let mut args = src(d);
        args.extend(rest.iter().map(|s| s.to_string()));
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        ff(&refs);
    };
    enc(
        "3",
        &[
            "-c:v",
            "libx264",
            "-bf",
            "3",
            "-g",
            "30",
            "-c:a",
            "aac",
            "-shortest",
            "h264.mp4",
        ],
    );
    enc(
        "3",
        &[
            "-c:v",
            "libx265",
            "-tag:v",
            "hvc1",
            "-x265-params",
            "log-level=error",
            "-c:a",
            "aac",
            "-shortest",
            "hevc.mov",
        ],
    );
    enc(
        "3",
        &[
            "-c:v",
            "libvpx-vp9",
            "-deadline",
            "realtime",
            "-c:a",
            "libopus",
            "-shortest",
            "vp9.webm",
        ],
    );
    enc("2", &["-c:v", "libsvtav1", "-an", "av1.mp4"]);
    let cases = [
        ("h264.mp4", "mkv", "h264"),
        ("h264.mp4.mkv", "mp4", "h264"),
        ("hevc.mov", "mkv", "hevc"),
        ("vp9.webm", "mp4", "vp9"),
        ("av1.mp4", "webm", "av1"),
    ];
    let format_of = |name: &str| match name.rsplit('.').next() {
        Some("mov") => MOV,
        Some("webm") => oxi_core::format::WEBM,
        Some("mkv") => oxi_core::format::MKV,
        _ => MP4,
    };
    for (input, to, codec) in cases {
        let data = std::fs::read(dir.join(input)).unwrap();
        let out = remux_to(&data, format_of(input), to);
        let name = format!("{input}.{to}");
        std::fs::write(dir.join(&name), out).unwrap();
        let frames = |n: &str| probe(n, "stream=nb_read_frames");
        let duration = |n: &str| -> f64 { probe(n, "format=duration").parse().unwrap_or(0.0) };
        let pts = |n: &str| -> Vec<f64> {
            let out = Command::new("ffprobe")
                .args(["-v", "error", "-select_streams", "v:0", "-show_entries"])
                .args(["frame=pts_time", "-of", "csv=p=0"])
                .arg(dir.join(n))
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter_map(|l| l.trim().trim_end_matches(',').parse().ok())
                .collect()
        };
        let got_codec = probe(&name, "stream=codec_name");
        let (fa, fb) = (frames(input), frames(&name));
        let (da, db) = (duration(input), duration(&name));
        let p = pts(&name);
        let ordered = p.windows(2).all(|w| w[0] < w[1]);
        let audio = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type,codec_name",
                "-of",
                "csv=p=0",
            ])
            .arg(dir.join(&name))
            .output()
            .unwrap();
        println!(
            "{input} -> {to}: codec {got_codec}, frames {fa} -> {fb}, duration {da:.3} -> {db:.3}, first pts {:?}, pts increasing {ordered}, streams {:?}",
            p.first(),
            String::from_utf8_lossy(&audio.stdout)
                .trim()
                .replace('\n', " ")
        );
        assert_eq!(got_codec, codec);
        assert_eq!(fa, fb);
        assert!((da - db).abs() <= 1.0 / 29.97 + 0.03, "{da} vs {db}");
        assert!(ordered, "decoded frames come out in increasing pts");
    }
    // HEVC MOV into WebM is refused in plain words.
    let data = std::fs::read(dir.join("hevc.mov")).unwrap();
    let err = run(
        "video.remux",
        vec![blob(&data, MOV)],
        json!({"format": "webm"}),
    )
    .unwrap_err();
    println!("hevc.mov -> webm: {err}");
    assert_eq!(code(&err), "E-VIDEO-REMUX-CODEC");
}

fn audio_track(codec: Codec, rate: u32, frame: u32, frames: usize) -> Track {
    let (fourcc, config, channels) = match codec {
        Codec::Opus => (*b"Opus", opus_head(), 1),
        Codec::Vorbis => (*b"vorb", vec![2, 1, 1, 0, 0, 0], 1),
        _ => (*b"mp4a", vec![0, 0, 0, 0, 0x03, 0x80], 2),
    };
    let samples: Vec<Sample> = (0..frames)
        .map(|i| Sample {
            data: format!("snd{i:04}").into_bytes(),
            duration: frame,
            pts: (i as u64) * u64::from(frame),
            cto: 0,
            keyframe: true,
        })
        .collect();
    Track {
        id: 2,
        kind: TrackKind::Audio,
        codec,
        fourcc,
        config,
        width: 0,
        height: 0,
        sample_rate: rate,
        channels,
        timescale: rate,
        sample_count: frames as u32,
        default_duration: frame,
        duration_ticks: (frames as u64) * u64::from(frame),
        samples,
        delay: 0,
        codec_delay_ns: 0,
        rotation: 0,
        language: *b"und",
    }
}

/// The 1.2 s AV1 clip with `track` added, muxed as `container`.
fn clip_with(track: Track, container: Container) -> Vec<u8> {
    let source = if container.is_iso() {
        mp4_clip()
    } else {
        webm_clip()
    };
    let format = if container.is_iso() {
        MP4
    } else {
        oxi_core::format::WEBM
    };
    let mut movie = movie::open(&ctx(), source, Some(format), Load::Samples).unwrap();
    movie.container = container;
    movie.tracks.push(track);
    movie::mux(&ctx(), &movie).unwrap()
}

#[test]
fn replace_audio_copies_the_sound_and_cuts_it_at_the_picture_end() {
    // 3 s of AAC under a 1.2 s picture: frames shown from 1.2 s on are dropped.
    let sound = clip_with(audio_track(Codec::Aac, 44100, 1024, 130), Container::Mp4);
    let out = run(
        "video.replace-audio",
        vec![blob(mp4_clip(), MP4), blob(&sound, MP4)],
        json!({}),
    )
    .unwrap();
    let made = out[0].as_blob().unwrap();
    assert_eq!(made.format, Some(MP4));
    let movie = movie::open(&ctx(), &made.data, Some(MP4), Load::Samples).unwrap();
    let picture = movie::open(&ctx(), mp4_clip(), Some(MP4), Load::Samples).unwrap();
    let video = movie.video().unwrap();
    assert_eq!(video.samples.len(), picture.video().unwrap().samples.len());
    assert_eq!(
        video.samples[3].data,
        picture.video().unwrap().samples[3].data
    );
    let audio = movie.audio().unwrap();
    // ceil(1.2 * 44100 / 1024) = 52 frames start before 1.2 s.
    assert_eq!(audio.samples.len(), 52);
    assert_eq!(audio.samples[51].data, b"snd0051");
    assert_eq!(movie.tracks.len(), 2);
}

#[test]
fn replace_audio_replaces_the_pictures_own_sound() {
    let picture = clip_with(audio_track(Codec::Aac, 44100, 1024, 10), Container::Mp4);
    let mut other = audio_track(Codec::Aac, 48000, 1024, 20);
    for s in &mut other.samples {
        s.data = b"new-sound".to_vec();
    }
    let sound = clip_with(other, Container::Mov);
    let out = run(
        "video.replace-audio",
        vec![blob(&picture, MP4), blob(&sound, oxi_core::format::MOV)],
        json!({}),
    )
    .unwrap();
    let movie = movie::open(
        &ctx(),
        &out[0].as_blob().unwrap().data,
        Some(MP4),
        Load::Samples,
    )
    .unwrap();
    let audios: Vec<_> = movie
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Audio)
        .collect();
    assert_eq!(audios.len(), 1);
    assert_eq!(audios[0].sample_rate, 48000);
    assert!(audios[0].samples.iter().all(|s| s.data == b"new-sound"));
}

#[test]
fn replace_audio_moves_opus_from_webm_into_mp4_and_refuses_vorbis() {
    let sound = clip_with(audio_track(Codec::Opus, 48000, 960, 30), Container::Webm);
    let out = run(
        "video.replace-audio",
        vec![blob(mp4_clip(), MP4), blob(&sound, oxi_core::format::WEBM)],
        json!({}),
    )
    .unwrap();
    let movie = movie::open(
        &ctx(),
        &out[0].as_blob().unwrap().data,
        Some(MP4),
        Load::Samples,
    )
    .unwrap();
    let audio = movie.audio().unwrap();
    assert_eq!(audio.codec, Codec::Opus);
    assert!(!audio.samples.is_empty());

    let vorbis = clip_with(audio_track(Codec::Vorbis, 48000, 960, 30), Container::Webm);
    let err = run(
        "video.replace-audio",
        vec![blob(mp4_clip(), MP4), blob(&vorbis, oxi_core::format::WEBM)],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(code(&err), "E-VIDEO-REMUX-CODEC");
}

#[test]
fn replace_audio_rejects_bad_inputs() {
    let one = run(
        "video.replace-audio",
        vec![blob(mp4_clip(), MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(code(&one), "E-VIDEO-REPLACE-AUDIO-INPUTS");
    let silent = run(
        "video.replace-audio",
        vec![blob(mp4_clip(), MP4), blob(mp4_clip(), MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(code(&silent), "E-VIDEO-NO-AUDIO");
    let garbage = run(
        "video.replace-audio",
        vec![
            blob(mp4_clip(), MP4),
            blob(b"\x00\x00\x00\x08ftypjunk", MP4),
        ],
        json!({}),
    );
    assert!(garbage.is_err());
    let no_picture = run(
        "video.replace-audio",
        vec![blob(b"nope", MP4), blob(mp4_clip(), MP4)],
        json!({}),
    )
    .unwrap_err();
    assert_ne!(code(&no_picture), "");
}

fn atom(typ: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut b = ((body.len() + 8) as u32).to_be_bytes().to_vec();
    b.extend_from_slice(typ);
    b.extend_from_slice(body);
    b
}

#[test]
fn quicktime_wave_atom_yields_the_aac_config() {
    // What ffmpeg and iPhones write in a MOV sound description: frma, a stub mp4a,
    // esds and an 8-byte terminator, all inside `wave`.
    let esds_body = [0u8, 0, 0, 0, 0x03, 0x19, 0x00, 0x01, 0x00, 0x04, 0x11, 0x40];
    let mut inner = atom(b"frma", b"mp4a");
    inner.extend(atom(b"mp4a", &[0, 0, 0, 0]));
    inner.extend(atom(b"esds", &esds_body));
    inner.extend([0, 0, 0, 8, 0, 0, 0, 0]);
    let file = atom(b"wave", &inner);
    let mut track = audio_track(Codec::Aac, 44100, 1024, 1);
    track.config.clear();
    isobmff::parse_codec_boxes(&ctx(), &file, 0, file.len(), 0, &mut track).unwrap();
    assert_eq!(track.config, esds_body);

    // A wave atom that lies about its size is an error, not a panic.
    let mut bad = file.clone();
    bad[3] = 0xFF;
    let mut t2 = audio_track(Codec::Aac, 44100, 1024, 1);
    assert!(isobmff::parse_codec_boxes(&ctx(), &bad, 0, bad.len(), 0, &mut t2).is_err());
}
