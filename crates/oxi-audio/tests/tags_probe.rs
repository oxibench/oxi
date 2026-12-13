//! Tag tools on encoded files, and the prober.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{FLAC, FormatId, MP3, OGG, OPUS, PNG, WAV};
use oxi_core::ir::Data;
use oxi_core::probe::Detection;
use oxi_core::{Blob, ProbeReport, Value};
use serde_json::json;

fn tags_of(ctx: &oxi_core::Ctx, blob: &Blob) -> Vec<(String, Data)> {
    match run(ctx, "audio.tags", vec![blob.clone().into()], json!({}))
        .unwrap()
        .remove(0)
        .into_data()
        .unwrap()
    {
        Data::Object(o) => o,
        other => panic!("{other:?}"),
    }
}

fn get<'a>(tags: &'a [(String, Data)], key: &str) -> Option<&'a Data> {
    tags.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn s(v: &str) -> Data {
    Data::String(v.into())
}

fn set_tags(
    ctx: &oxi_core::Ctx,
    blob: Blob,
    o: serde_json::Value,
) -> Result<Blob, oxi_core::OxiError> {
    run(ctx, "audio.set-tags", vec![blob.into()], o)?
        .remove(0)
        .into_blob()
}

fn strip(ctx: &oxi_core::Ctx, blob: Blob) -> Blob {
    run(ctx, "audio.strip", vec![blob.into()], json!({}))
        .unwrap()
        .remove(0)
        .into_blob()
        .unwrap()
}

/// Encoded test files of every writable format, plus the MP3 fixture.
fn files(ctx: &oxi_core::Ctx) -> Vec<Blob> {
    let mut out: Vec<Blob> = [
        ("wav", 44_100),
        ("flac", 44_100),
        ("ogg", 44_100),
        ("opus", 48_000),
    ]
    .into_iter()
    .map(|(f, rate)| {
        encode(ctx, &sine(440.0, rate, 0.2, 0.4, 2), f, json!({}))
            .unwrap()
            .named(format!("t.{f}"))
    })
    .collect();
    out.push(Blob::new(fixture("sine.mp3"), MP3).named("t.mp3"));
    out.push(Blob::new(fixture("sine.m4a"), oxi_core::format::M4A).named("t.m4a"));
    out
}

/// Add a front cover to the file's primary tag with lofty.
fn with_cover(data: &[u8]) -> Vec<u8> {
    use lofty::config::WriteOptions;
    use lofty::file::TaggedFileExt;
    use lofty::picture::{MimeType, Picture, PictureType};
    use lofty::tag::{Tag, TagExt};
    let mut cur = std::io::Cursor::new(data.to_vec());
    let file = lofty::probe::Probe::new(&mut cur)
        .guess_file_type()
        .unwrap()
        .read()
        .unwrap();
    let tt = file.primary_tag_type();
    let mut tag = file.tag(tt).cloned().unwrap_or_else(|| Tag::new(tt));
    tag.push_picture(
        Picture::unchecked(b"\x89PNG\r\n\x1a\n fake cover".to_vec())
            .pic_type(PictureType::CoverFront)
            .mime_type(MimeType::Png)
            .build(),
    );
    cur.set_position(0);
    tag.save_to(&mut cur, WriteOptions::default()).unwrap();
    cur.into_inner()
}

#[test]
fn set_tags_then_read_in_every_format() {
    let ctx = ctx();
    for blob in files(&ctx) {
        let name = blob.name.clone().unwrap();
        let fmt = blob.format.unwrap();
        let out = set_tags(&ctx, blob, json!({"title": "New Title", "artist": "Someone", "album": "Album", "track": "5", "year": "1999-03-01", "genre": "Jazz"})).unwrap();
        assert_eq!(out.format, Some(fmt));
        assert_eq!(out.name.as_deref(), Some(name.as_str()));
        let t = tags_of(&ctx, &out);
        assert_eq!(get(&t, "title"), Some(&s("New Title")), "{name}");
        assert_eq!(get(&t, "artist"), Some(&s("Someone")), "{name}");
        assert_eq!(get(&t, "album"), Some(&s("Album")), "{name}");
        assert_eq!(get(&t, "track"), Some(&s("5")), "{name}");
        assert_eq!(get(&t, "year"), Some(&s("1999")), "{name}");
        assert_eq!(get(&t, "genre"), Some(&s("Jazz")), "{name}");
        assert_eq!(get(&t, "cover_art"), Some(&Data::Bool(false)), "{name}");
    }
}

#[test]
fn set_tags_does_not_touch_the_audio() {
    let ctx = ctx();
    for blob in files(&ctx) {
        let fmt = blob.format.unwrap();
        let before = decode_bytes(&ctx, blob.data.to_vec(), fmt.as_str()).unwrap();
        let out = set_tags(&ctx, blob, json!({"title": "x", "comment": "hello"})).unwrap();
        let after = decode_bytes(&ctx, out.data.to_vec(), fmt.as_str()).unwrap();
        assert_eq!(before.samples, after.samples, "{fmt}");
        let stripped = strip(&ctx, out);
        let again = decode_bytes(&ctx, stripped.data.to_vec(), fmt.as_str()).unwrap();
        assert_eq!(before.samples, again.samples, "{fmt}");
    }
}

#[test]
fn set_tags_updates_and_replaces() {
    let ctx = ctx();
    let blob = Blob::new(fixture("sine.mp3"), MP3);
    let t = tags_of(&ctx, &blob);
    assert_eq!(get(&t, "artist"), Some(&s("Oxibench")));
    let updated = set_tags(&ctx, blob.clone(), json!({"title": "Only Title"})).unwrap();
    let t = tags_of(&ctx, &updated);
    assert_eq!(get(&t, "title"), Some(&s("Only Title")));
    assert_eq!(
        get(&t, "artist"),
        Some(&s("Oxibench")),
        "other fields are kept"
    );
    let cleared = set_tags(&ctx, blob.clone(), json!({"artist": ""})).unwrap();
    assert_eq!(
        get(&tags_of(&ctx, &cleared), "artist"),
        None,
        "an empty value removes a field"
    );
    let replaced = set_tags(&ctx, blob, json!({"title": "T", "replace": true})).unwrap();
    let t = tags_of(&ctx, &replaced);
    assert_eq!(get(&t, "title"), Some(&s("T")));
    assert_eq!(get(&t, "album"), None);
}

#[test]
fn strip_removes_tags_and_cover_art() {
    let ctx = ctx();
    for blob in files(&ctx) {
        let fmt = blob.format.unwrap();
        let tagged = set_tags(&ctx, blob, json!({"title": "Gone", "artist": "Soon"})).unwrap();
        let covered = Blob::new(with_cover(&tagged.data), fmt);
        let t = tags_of(&ctx, &covered);
        assert_eq!(get(&t, "cover_art"), Some(&Data::Bool(true)), "{fmt}");
        let stripped = strip(&ctx, covered);
        let t = tags_of(&ctx, &stripped);
        assert_eq!(
            t,
            vec![("cover_art".to_string(), Data::Bool(false))],
            "{fmt}"
        );
    }
}

#[test]
fn decode_reports_cover_art_presence() {
    let ctx = ctx();
    let blob = encode(&ctx, &sine(440.0, 44_100, 0.1, 0.4, 1), "flac", json!({})).unwrap();
    let covered = with_cover(&blob.data);
    let a = decode_bytes(&ctx, covered, "flac").unwrap();
    assert!(
        a.tags
            .contains(&("cover_art".to_string(), "true".to_string()))
    );
}

#[test]
fn tag_tools_reject_bad_input() {
    let ctx = ctx();
    let png = Blob::new(&b"\x89PNG\r\n\x1a\n...."[..], PNG);
    let err = run(&ctx, "audio.tags", vec![png.clone().into()], json!({})).unwrap_err();
    assert_eq!(err.code, "E-AUDIO-NOT-AUDIO");
    assert_eq!(
        run(&ctx, "audio.strip", vec![png.into()], json!({}))
            .unwrap_err()
            .code,
        "E-AUDIO-NOT-AUDIO"
    );
    let wav = encode(&ctx, &sine(440.0, 8000, 0.1, 0.4, 1), "wav", json!({})).unwrap();
    assert_eq!(
        set_tags(&ctx, wav.clone(), json!({})).unwrap_err().code,
        "E-AUDIO-TAGS-NONE"
    );
    assert_eq!(
        set_tags(&ctx, wav.clone(), json!({"year": "soon"}))
            .unwrap_err()
            .code,
        "E-AUDIO-TAG-VALUE"
    );
    assert_eq!(
        set_tags(&ctx, wav, json!({"track": "x"})).unwrap_err().code,
        "E-AUDIO-TAG-VALUE"
    );
    let garbage = Blob::new(vec![0x55u8; 300], FLAC);
    assert!(run(&ctx, "audio.tags", vec![garbage.clone().into()], json!({})).is_err());
    assert!(run(&ctx, "audio.strip", vec![garbage.clone().into()], json!({})).is_err());
    assert!(set_tags(&ctx, garbage, json!({"title": "x"})).is_err());
    // A decoded value is not a file.
    let audio: Value = sine(440.0, 8000, 0.1, 0.4, 1).into();
    assert!(run(&ctx, "audio.tags", vec![audio], json!({})).is_err());
}

// ---------------------------------------------------------------- probe

fn probe(
    ctx: &oxi_core::Ctx,
    data: Vec<u8>,
    format: FormatId,
) -> Result<serde_json::Value, oxi_core::OxiError> {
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

#[test]
fn probe_reports_stream_properties_and_tags() {
    let ctx = ctx();
    let mut a = sine(440.0, 44_100, 2.0, 0.4, 2);
    a.tags = vec![
        ("title".into(), "Probe Me".into()),
        ("year".into(), "2020".into()),
    ];
    let mut a24 = a.clone();
    a24.source_bits = Some(24);
    let cases = [
        (
            encode(&ctx, &a, "wav", json!({})).unwrap(),
            "pcm_s16le",
            Some(16),
        ),
        (
            encode(&ctx, &a, "wav", json!({"bits": "float"})).unwrap(),
            "pcm_f32le",
            Some(32),
        ),
        (
            encode(&ctx, &a24, "flac", json!({})).unwrap(),
            "flac",
            Some(24),
        ),
        (encode(&ctx, &a, "ogg", json!({})).unwrap(), "vorbis", None),
    ];
    for (blob, codec, bits) in cases {
        let d = probe(&ctx, blob.data.to_vec(), blob.format.unwrap()).unwrap();
        assert_eq!(d["codec"], codec);
        assert_eq!(d["sample_rate"], 44_100);
        assert_eq!(d["channels"], 2);
        assert!((d["duration"].as_f64().unwrap() - 2.0).abs() < 0.05, "{d}");
        assert_eq!(
            d["bits_per_sample"].as_u64(),
            bits.map(|b: u64| b),
            "{codec}"
        );
        assert_eq!(d["tags"]["title"], "Probe Me", "{codec}");
        assert_eq!(d["tags"]["year"], "2020", "{codec}");
        assert_eq!(d["cover_art"], false);
        assert!(d["bitrate"].as_u64().unwrap() > 0, "{codec}");
    }
    let opus = encode(&ctx, &sine(440.0, 48_000, 1.0, 0.4, 1), "opus", json!({})).unwrap();
    let d = probe(&ctx, opus.data.to_vec(), OPUS).unwrap();
    assert_eq!(
        (d["codec"].as_str(), d["channels"].as_u64()),
        (Some("opus"), Some(1))
    );
    let d = probe(&ctx, fixture("sine.mp3"), MP3).unwrap();
    assert_eq!(d["codec"], "mp3");
    assert_eq!(d["tags"]["artist"], "Oxibench");
    let d = probe(&ctx, fixture("sine.m4a"), oxi_core::format::M4A).unwrap();
    assert_eq!(d["codec"], "aac");
    let d = probe(&ctx, fixture("sine.aac"), oxi_core::format::AAC).unwrap();
    assert_eq!(d["codec"], "aac");
}

#[test]
fn probe_reads_headers_only() {
    // A WAV header that claims an hour of audio is probed without reading (or having) it.
    let ctx = ctx();
    let mut wav = encode(&ctx, &sine(440.0, 8000, 0.01, 0.4, 1), "wav", json!({}))
        .unwrap()
        .data
        .to_vec();
    let claimed: u32 = 8000 * 2 * 3600;
    wav[40..44].copy_from_slice(&claimed.to_le_bytes());
    wav[4..8].copy_from_slice(&(claimed + 36).to_le_bytes());
    if let Ok(d) = probe(&ctx, wav, WAV) {
        assert_eq!(d["sample_rate"], 8000);
    }
}

#[test]
fn probe_rejects_garbage() {
    let ctx = ctx();
    for format in [WAV, FLAC, OGG, OPUS, MP3] {
        assert!(
            probe(
                &ctx,
                b"definitely not audio at all, just text".to_vec(),
                format
            )
            .is_err(),
            "{format}"
        );
    }
}

#[test]
fn probe_reads_12_and_20_bit_pcm_wav() {
    fn wav(tag: u16, align: u16, bits: u16, data: &[u8]) -> Vec<u8> {
        let mut f = Vec::new();
        for v in [tag, 1] {
            f.extend_from_slice(&v.to_le_bytes());
        }
        f.extend_from_slice(&8000u32.to_le_bytes());
        f.extend_from_slice(&(8000 * u32::from(align)).to_le_bytes());
        f.extend_from_slice(&align.to_le_bytes());
        f.extend_from_slice(&bits.to_le_bytes());
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(
            &u32::try_from(28 + f.len() + data.len())
                .unwrap()
                .to_le_bytes(),
        );
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&f);
        out.extend_from_slice(b"data");
        out.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
        out.extend_from_slice(data);
        out
    }
    let ctx = ctx();
    let d = probe(&ctx, wav(1, 2, 12, &[0; 16_000]), WAV).unwrap();
    assert_eq!(d["codec"], "pcm_s12le");
    assert_eq!(d["sample_rate"], 8000);
    assert!((d["duration"].as_f64().unwrap() - 1.0).abs() < 0.01, "{d}");
    // 20 bits in 24-bit containers, the other width seen in the wild.
    let d = probe(&ctx, wav(1, 3, 20, &[0; 24_000]), WAV).unwrap();
    assert_eq!(d["codec"], "pcm_s20le");
    // Garbage after the RIFF tag is still an error, not a panic.
    assert!(probe(&ctx, b"RIFF\x04\x00\x00\x00WAVEfmt \xff\xff".to_vec(), WAV).is_err());
}
