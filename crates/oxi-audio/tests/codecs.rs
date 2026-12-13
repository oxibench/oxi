//! Encoders and decoders: round trips, exactness, tags, planner routes.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{FLAC, MP3, OGG, OPUS, WAV};
use oxi_core::{Blob, IrKind, Kind, Value};
use serde_json::json;

fn tagged(mut audio: oxi_core::ir::Audio) -> oxi_core::ir::Audio {
    audio.tags = vec![
        ("title".into(), "Sine Song".into()),
        ("artist".into(), "Oxi Band".into()),
        ("album".into(), "Tones".into()),
        ("track".into(), "7".into()),
        ("year".into(), "2021".into()),
        ("genre".into(), "Test".into()),
    ];
    audio
}

fn tag<'a>(audio: &'a oxi_core::ir::Audio, key: &str) -> Option<&'a str> {
    audio
        .tags
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

// ---------------------------------------------------------------- WAV

#[test]
fn wav_16_bit_round_trip_is_exact() {
    let ctx = ctx();
    let a = sine(1000.0, 44_100, 0.3, 0.8, 2);
    let blob = encode(&ctx, &a, "wav", json!({"bits": "16"})).unwrap();
    assert_eq!(blob.format, Some(WAV));
    let back = decode_bytes(&ctx, blob.data.to_vec(), "wav").unwrap();
    assert_eq!(
        (back.sample_rate, back.channels, back.source_bits),
        (44_100, 2, Some(16))
    );
    assert_eq!(back.samples, on_grid(&a, 16));
    // Encoding the decoded audio again gives the same bytes.
    let again = encode(&ctx, &back, "wav", json!({})).unwrap();
    assert_eq!(again.data, blob.data);
}

#[test]
fn wav_24_bit_round_trip_is_exact() {
    let ctx = ctx();
    let mut a = sine(440.0, 48_000, 0.25, 0.9, 1);
    a.source_bits = Some(24);
    let blob = encode(&ctx, &a, "wav", json!({})).unwrap();
    let back = decode_bytes(&ctx, blob.data.to_vec(), "wav").unwrap();
    assert_eq!(back.source_bits, Some(24));
    assert_eq!(back.samples, on_grid(&a, 24));
}

#[test]
fn wav_float_and_32_bit_round_trip() {
    let ctx = ctx();
    let a = sine(300.0, 22_050, 0.2, 0.7, 2);
    let blob = encode(&ctx, &a, "wav", json!({"bits": "float"})).unwrap();
    let back = decode_bytes(&ctx, blob.data.to_vec(), "wav").unwrap();
    assert_eq!(back.samples, a.samples, "float WAV keeps the IR exactly");
    // 32-bit sources default to float.
    let again = encode(&ctx, &back, "wav", json!({})).unwrap();
    assert_eq!(again.data, blob.data);

    let int32 = encode(&ctx, &a, "wav", json!({"bits": "32"})).unwrap();
    let back = decode_bytes(&ctx, int32.data.to_vec(), "wav").unwrap();
    assert_eq!(back.samples.len(), a.samples.len());
    for (x, y) in back.samples.iter().zip(&a.samples) {
        assert!((x - y).abs() < 1e-6);
    }
}

#[test]
fn wav_multichannel_uses_extensible_header() {
    let ctx = ctx();
    let mut a = sine(500.0, 48_000, 0.1, 0.5, 6);
    for (i, s) in a.samples.iter_mut().enumerate() {
        *s *= (i % 6) as f32 / 6.0;
    }
    let blob = encode(&ctx, &a, "wav", json!({"bits": "24"})).unwrap();
    assert_eq!(u16::from_le_bytes([blob.data[20], blob.data[21]]), 0xFFFE);
    let back = decode_bytes(&ctx, blob.data.to_vec(), "wav").unwrap();
    assert_eq!(back.channels, 6);
    assert_eq!(back.samples, on_grid(&a, 24));
}

#[test]
fn wav_rejects_bad_bits_option() {
    let ctx = ctx();
    let a = sine(500.0, 8_000, 0.1, 0.5, 1);
    let err = encode(&ctx, &a, "wav", json!({"bits": "12"})).unwrap_err();
    assert_eq!(err.code, "E-OPT-CHOICE");
}

// ---------------------------------------------------------------- FLAC

#[test]
fn flac_16_and_24_bit_round_trips_are_exact() {
    let ctx = ctx();
    for bits in [16u32, 24] {
        let mut a = sine(1000.0, 44_100, 0.4, 0.8, 2);
        a.source_bits = Some(bits as u16);
        let blob = encode(&ctx, &a, "flac", json!({})).unwrap();
        assert_eq!(blob.format, Some(FLAC));
        assert!(blob.data.starts_with(b"fLaC"));
        let back = decode_bytes(&ctx, blob.data.to_vec(), "flac").unwrap();
        assert_eq!(back.source_bits, Some(bits as u16));
        assert_eq!(back.samples, on_grid(&a, bits), "{bits}-bit FLAC");
        // FLAC is smaller than the same audio as WAV.
        let wav = encode(&ctx, &a, "wav", json!({})).unwrap();
        assert!(blob.data.len() < wav.data.len());
    }
}

#[test]
fn flac_and_wav_agree_sample_for_sample() {
    let ctx = ctx();
    let a = sine(123.0, 32_000, 0.3, 0.6, 1);
    let w = decode_bytes(
        &ctx,
        encode(&ctx, &a, "wav", json!({})).unwrap().data.to_vec(),
        "wav",
    )
    .unwrap();
    let f = decode_bytes(
        &ctx,
        encode(&ctx, &a, "flac", json!({})).unwrap().data.to_vec(),
        "flac",
    )
    .unwrap();
    assert_eq!(w.samples, f.samples);
}

#[test]
fn flac_rejects_too_many_channels() {
    let ctx = ctx();
    let a = sine(100.0, 8_000, 0.05, 0.5, 9);
    let err = encode(&ctx, &a, "flac", json!({})).unwrap_err();
    assert_eq!(err.code, "E-AUDIO-FLAC-CHANNELS");
}

// ---------------------------------------------------------------- Vorbis

#[test]
fn vorbis_round_trip_keeps_rate_length_and_pitch() {
    let ctx = ctx();
    let a = sine(1000.0, 44_100, 1.0, 0.5, 2);
    let blob = encode(&ctx, &a, "ogg", json!({"quality": 4})).unwrap();
    assert_eq!(blob.format, Some(OGG));
    assert!(blob.data.starts_with(b"OggS"));
    assert!(blob.data.len() < 44_100 * 4 / 4, "Vorbis compresses");
    let back = decode_bytes(&ctx, blob.data.to_vec(), "ogg").unwrap();
    assert_eq!(
        (back.sample_rate, back.channels, back.source_bits),
        (44_100, 2, None)
    );
    let diff = back.frames().abs_diff(a.frames());
    assert!(diff < 2048, "length differs by {diff} frames");
    assert!((frequency(&back, 0) - 1000.0).abs() < 1.0);
    assert!((rms(&back.samples) - rms(&a.samples)).abs() < 0.05);
}

#[test]
fn vorbis_output_is_deterministic() {
    let ctx = ctx();
    let a = sine(700.0, 48_000, 0.3, 0.5, 1);
    let x = encode(&ctx, &a, "ogg", json!({})).unwrap();
    let y = encode(&ctx, &a, "ogg", json!({})).unwrap();
    assert_eq!(x.data, y.data);
}

#[test]
fn vorbis_rejects_out_of_range_quality() {
    let ctx = ctx();
    let a = sine(700.0, 48_000, 0.1, 0.5, 1);
    assert_eq!(
        encode(&ctx, &a, "ogg", json!({"quality": 11}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
}

// ---------------------------------------------------------------- Opus

#[test]
fn opus_round_trip_is_gapless_at_48k() {
    let ctx = ctx();
    let a = sine(1000.0, 48_000, 0.5, 0.5, 2);
    let blob = encode(&ctx, &a, "opus", json!({"bitrate": 128})).unwrap();
    assert_eq!(blob.format, Some(OPUS));
    let back = decode_bytes(&ctx, blob.data.to_vec(), "opus").unwrap();
    assert_eq!((back.sample_rate, back.channels), (48_000, 2));
    assert_eq!(
        back.frames(),
        a.frames(),
        "pre-skip and end-trim are honoured"
    );
    assert!((frequency(&back, 1) - 1000.0).abs() < 1.0);
    assert!((rms(&back.samples) - rms(&a.samples)).abs() < 0.05);
}

#[test]
fn opus_resamples_unsupported_rates_with_a_warning() {
    let (ctx, events) = ctx_collect();
    let a = sine(440.0, 44_100, 0.3, 0.5, 1);
    let blob = encode(&ctx, &a, "opus", json!({})).unwrap();
    assert!(warnings(&events.take()).contains(&"W-AUDIO-RESAMPLED".to_string()));
    let back = decode_bytes(&ctx, blob.data.to_vec(), "opus").unwrap();
    assert_eq!(back.sample_rate, 48_000);
    assert!(back.frames().abs_diff(14_400) <= 2);
    assert!((frequency(&back, 0) - 440.0).abs() < 1.0);
}

#[test]
fn opus_rejects_surround() {
    let ctx = ctx();
    let a = sine(440.0, 48_000, 0.05, 0.5, 6);
    assert_eq!(
        encode(&ctx, &a, "opus", json!({})).unwrap_err().code,
        "E-AUDIO-OPUS-CHANNELS"
    );
}

#[test]
fn opus_inside_an_ogg_file_decodes_through_the_ogg_decoder() {
    let ctx = ctx();
    let a = sine(1000.0, 48_000, 0.2, 0.5, 1);
    let blob = encode(&ctx, &a, "opus", json!({})).unwrap();
    let back = decode_bytes(&ctx, blob.data.to_vec(), "ogg").unwrap();
    assert_eq!(back.frames(), a.frames());
}

// ---------------------------------------------------------------- MP3, AAC, M4A (decode only)

#[test]
fn mp3_fixture_decodes_with_tags() {
    let ctx = ctx();
    let a = decode_bytes(&ctx, fixture("sine.mp3"), "mp3").unwrap();
    assert_eq!((a.sample_rate, a.channels), (44_100, 2));
    assert!(a.frames().abs_diff(22_050) < 1200, "{} frames", a.frames());
    assert!((frequency(&a, 0) - 1000.0).abs() < 2.0);
    assert!(rms(&a.samples) > 0.2);
    assert_eq!(tag(&a, "title"), Some("Fixture Tone"));
    assert_eq!(tag(&a, "artist"), Some("Oxibench"));
    assert_eq!(tag(&a, "album"), Some("Fixtures"));
    assert_eq!(tag(&a, "track"), Some("3"));
    assert_eq!(tag(&a, "year"), Some("2024"));
    assert_eq!(tag(&a, "genre"), Some("Test"));
}

#[test]
fn m4a_fixture_decodes_with_tags() {
    let ctx = ctx();
    let a = decode_bytes(&ctx, fixture("sine.m4a"), "m4a").unwrap();
    assert_eq!((a.sample_rate, a.channels), (44_100, 2));
    assert!(a.frames().abs_diff(22_050) < 3000, "{} frames", a.frames());
    assert!((frequency(&a, 0) - 1000.0).abs() < 2.0);
    assert_eq!(tag(&a, "title"), Some("Fixture Tone"));
    assert_eq!(tag(&a, "year"), Some("2024"));
}

#[test]
fn adts_aac_fixture_decodes() {
    let ctx = ctx();
    let a = decode_bytes(&ctx, fixture("sine.aac"), "aac").unwrap();
    assert_eq!((a.sample_rate, a.channels), (44_100, 2));
    assert!((frequency(&a, 0) - 1000.0).abs() < 2.0);
}

#[test]
fn mp3_and_aac_encoding_has_no_route() {
    let ctx = ctx();
    for target in [MP3, oxi_core::format::AAC, oxi_core::format::M4A] {
        let err =
            oxi_core::planner::plan(&ctx.registry, Kind::Ir(IrKind::Audio), Kind::Format(target))
                .unwrap_err();
        assert_eq!(err.code, "E-NO-ROUTE");
        let hint = err.hint.clone().unwrap();
        assert!(hint.contains("wav") && hint.contains("flac"), "{hint}");
    }
    let wav = encode(&ctx, &sine(1.0, 8000, 0.1, 0.1, 1), "wav", json!({})).unwrap();
    let err = ctx.to_format(wav.into(), MP3).unwrap_err();
    assert_eq!(err.code, "E-NO-ROUTE");
}

#[test]
fn planner_prefers_lossless_routes() {
    let reg = registry();
    let route = oxi_core::planner::plan(&reg, Kind::Format(WAV), Kind::Format(FLAC)).unwrap();
    assert_eq!(route.steps, vec!["audio.decode.wav", "audio.encode.flac"]);
    assert!(!route.lossy);
    let route = oxi_core::planner::plan(&reg, Kind::Format(FLAC), Kind::Format(OPUS)).unwrap();
    assert!(route.lossy);
}

#[test]
fn convert_wav_to_flac_through_the_context() {
    let ctx = ctx();
    let a = sine(1000.0, 44_100, 0.2, 0.5, 2);
    let wav = encode(&ctx, &a, "wav", json!({})).unwrap();
    let flac = ctx
        .to_format(Value::Bytes(Blob::unknown(wav.data).named("x.wav")), FLAC)
        .unwrap();
    let back = decode_bytes(&ctx, flac.data.to_vec(), "flac").unwrap();
    assert_eq!(back.samples, on_grid(&a, 16));
}

// ---------------------------------------------------------------- tags through encode and decode

#[test]
fn tags_survive_encode_and_decode_in_every_writable_format() {
    let ctx = ctx();
    for (format, rate) in [
        ("wav", 44_100),
        ("flac", 44_100),
        ("ogg", 44_100),
        ("opus", 48_000),
    ] {
        let a = tagged(sine(500.0, rate, 0.2, 0.5, 2));
        let blob = encode(&ctx, &a, format, json!({})).unwrap();
        let back = decode_bytes(&ctx, blob.data.to_vec(), format).unwrap();
        for (k, v) in &a.tags {
            assert_eq!(tag(&back, k), Some(v.as_str()), "{format}: {k}");
        }
    }
}

#[test]
fn strip_metadata_drops_tags_on_encode_and_decode() {
    let mut ctx = ctx();
    let a = tagged(sine(500.0, 44_100, 0.2, 0.5, 1));
    let with = encode(&ctx, &a, "flac", json!({})).unwrap();
    ctx.strip_metadata = true;
    let back = decode_bytes(&ctx, with.data.to_vec(), "flac").unwrap();
    assert!(back.tags.is_empty());
    for format in ["wav", "flac", "ogg"] {
        let blob = encode(&ctx, &a, format, json!({})).unwrap();
        ctx.strip_metadata = false;
        let back = decode_bytes(&ctx, blob.data.to_vec(), format).unwrap();
        ctx.strip_metadata = true;
        assert!(back.tags.is_empty(), "{format}: {:?}", back.tags);
    }
}
