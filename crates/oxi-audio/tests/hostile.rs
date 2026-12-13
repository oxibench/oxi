//! Malformed and hostile inputs: every decoder must return an `OxiError`, never
//! panic, and never allocate what a header merely claims.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::FormatId;
use oxi_core::probe::Detection;
use oxi_core::{Blob, ErrorKind, Limits, ProbeReport};
use proptest::prelude::*;
use serde_json::json;
use std::sync::OnceLock;

const FORMATS: [&str; 7] = ["wav", "flac", "ogg", "opus", "mp3", "aac", "m4a"];

/// One valid file per decoder.
fn valid_files() -> &'static Vec<(&'static str, Vec<u8>)> {
    static FILES: OnceLock<Vec<(&'static str, Vec<u8>)>> = OnceLock::new();
    FILES.get_or_init(|| {
        let ctx = ctx();
        let mut a = sine(440.0, 48_000, 0.5, 0.5, 2);
        a.tags = vec![("title".into(), "x".into())];
        let mut out: Vec<(&'static str, Vec<u8>)> = ["wav", "flac", "ogg", "opus"]
            .into_iter()
            .map(|f| (f, encode(&ctx, &a, f, json!({})).unwrap().data.to_vec()))
            .collect();
        out.push(("mp3", fixture("sine.mp3")));
        out.push(("aac", fixture("sine.aac")));
        out.push(("m4a", fixture("sine.m4a")));
        out
    })
}

fn decode(data: Vec<u8>, format: &str) -> Result<oxi_core::ir::Audio, oxi_core::OxiError> {
    decode_bytes(&ctx(), data, format)
}

#[test]
fn valid_files_decode() {
    for (f, data) in valid_files() {
        assert!(decode(data.clone(), f).is_ok(), "{f}");
    }
}

#[test]
fn truncated_headers_fail_in_every_decoder() {
    for (f, data) in valid_files() {
        for cut in [0usize, 1, 4, 11, 12, 20, 40] {
            let err = decode(data[..cut.min(data.len())].to_vec(), f).unwrap_err();
            assert!(
                matches!(err.kind, ErrorKind::Corrupt | ErrorKind::Unsupported),
                "{f} cut at {cut}: {err}"
            );
        }
    }
}

#[test]
fn truncated_audio_fails_where_the_length_is_declared() {
    for (f, data) in valid_files() {
        // The WAV ends with its tag chunk, so cutting its last bytes leaves the audio whole.
        let near_end = if *f == "wav" {
            data.len() * 9 / 10
        } else {
            data.len() - 3
        };
        for cut in [data.len() / 3, data.len() / 2, near_end] {
            let r = decode(data[..cut].to_vec(), f);
            match *f {
                // WAV and FLAC declare their length; Opus pages carry granule
                // positions and a CRC, so a cut page is detected.
                "wav" | "flac" | "opus" => {
                    let err = r
                        .map(|a| a.frames())
                        .expect_err(&format!("{f} cut at {cut} of {}", data.len()));
                    assert_eq!(err.kind, ErrorKind::Corrupt, "{f} cut at {cut}: {err}");
                }
                // Frame-based streams (MP3, ADTS, Vorbis pages, MP4 samples) may
                // end cleanly at a frame boundary: either outcome is fine, a
                // panic is not, and a partial decode is never longer than the file.
                _ => {
                    if let Ok(a) = r {
                        assert!(a.duration_secs() <= 0.55, "{f}");
                    }
                }
            }
        }
    }
}

#[test]
fn wav_claiming_four_gigabytes_fails_without_allocating_it() {
    let ctx = ctx();
    let mut wav = encode(&ctx, &sine(440.0, 8000, 0.01, 0.5, 1), "wav", json!({}))
        .unwrap()
        .data
        .to_vec();
    let claimed: u32 = 0xFFFF_FF00;
    wav[40..44].copy_from_slice(&claimed.to_le_bytes());
    wav[4..8].copy_from_slice(&(claimed + 36).to_le_bytes());
    let err = decode(wav.clone(), "wav").unwrap_err();
    assert_eq!(err.code, "E-AUDIO-TRUNCATED", "{err}");
    // And with a limit below the claim, the limit is never the problem: only real data counts.
    let mut small = ctx;
    small.limits = Limits {
        max_decompressed_bytes: 1 << 20,
        ..Limits::default()
    };
    let err = decode_bytes(&small, wav, "wav").unwrap_err();
    assert_eq!(err.code, "E-AUDIO-TRUNCATED", "{err}");
    // A data chunk larger than its RIFF parent is refused as corrupt.
    let mut inconsistent = wav_bytes_claiming(claimed);
    inconsistent[4..8].copy_from_slice(&100u32.to_le_bytes());
    assert_eq!(
        decode(inconsistent, "wav").unwrap_err().kind,
        ErrorKind::Corrupt
    );
}

fn wav_bytes_claiming(claimed: u32) -> Vec<u8> {
    let mut wav = encode(&ctx(), &sine(440.0, 8000, 0.01, 0.5, 1), "wav", json!({}))
        .unwrap()
        .data
        .to_vec();
    wav[40..44].copy_from_slice(&claimed.to_le_bytes());
    wav
}

#[test]
fn decoded_size_is_capped_by_the_limit() {
    let mut ctx = ctx();
    for (f, data) in valid_files() {
        ctx.limits = Limits {
            max_decompressed_bytes: 10_000,
            ..Limits::default()
        };
        let err = decode_bytes(&ctx, data.clone(), f).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-DECOMPRESSED", "{f}: {err}");
        assert_eq!(err.exit_code(), 5);
    }
}

#[test]
fn oversized_input_is_refused() {
    let mut ctx = ctx();
    ctx.limits = Limits {
        max_input_bytes: 100,
        ..Limits::default()
    };
    let (_, wav) = &valid_files()[0];
    assert_eq!(
        decode_bytes(&ctx, wav.clone(), "wav").unwrap_err().code,
        "E-LIMIT-INPUT"
    );
}

#[test]
fn flac_with_a_corrupt_frame_fails() {
    let (_, flac) = valid_files().iter().find(|(f, _)| *f == "flac").unwrap();
    // Find the first frame after the metadata blocks and damage its middle.
    let mut pos = 4usize;
    loop {
        let last = flac[pos] & 0x80 != 0;
        let len = u32::from_be_bytes([0, flac[pos + 1], flac[pos + 2], flac[pos + 3]]) as usize;
        pos += 4 + len;
        if last {
            break;
        }
    }
    assert_eq!(flac[pos], 0xFF, "frame sync");
    for offset in [20usize, 200, 600] {
        let mut bad = flac.clone();
        for b in &mut bad[pos + offset..pos + offset + 4] {
            *b ^= 0x5A;
        }
        let err = decode(bad, "flac").unwrap_err();
        assert_eq!(err.kind, ErrorKind::Corrupt, "offset {offset}: {err}");
    }
}

#[test]
fn opus_with_a_bad_page_crc_fails() {
    let (_, opus) = valid_files().iter().find(|(f, _)| *f == "opus").unwrap();
    let mut bad = opus.clone();
    let n = bad.len();
    bad[n / 2] ^= 0xFF;
    assert_eq!(decode(bad, "opus").unwrap_err().kind, ErrorKind::Corrupt);
}

#[test]
fn opus_decoder_refuses_non_opus_bytes() {
    let (_, flac) = valid_files().iter().find(|(f, _)| *f == "flac").unwrap();
    assert_eq!(
        decode(flac.clone(), "opus").unwrap_err().code,
        "E-AUDIO-CORRUPT"
    );
}

#[test]
fn decoding_stops_when_cancelled() {
    let ctx = ctx();
    ctx.cancel.cancel();
    for (f, data) in valid_files() {
        assert_eq!(
            decode_bytes(&ctx, data.clone(), f).unwrap_err().code,
            "E-CANCELLED",
            "{f}"
        );
    }
}

fn probe(data: &[u8], format: FormatId) -> Result<(), oxi_core::OxiError> {
    let ctx = ctx();
    let blob = Blob::new(data.to_vec(), format);
    let mut report = ProbeReport::new(
        Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        data.len() as u64,
    );
    ctx.registry
        .prober_for(format)
        .unwrap()
        .probe(&ctx, &blob, &mut report)
}

fn magic() -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        Just(Vec::new()),
        Just(b"RIFF\xff\xff\xff\x7fWAVEfmt ".to_vec()),
        Just(b"fLaC\x00\x00\x00\x22".to_vec()),
        Just(b"OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00".to_vec()),
        Just(b"ID3\x04\x00\x00\x00\x00\x00\x10".to_vec()),
        Just(b"\xff\xfb\x90\x64".to_vec()),
        Just(b"\xff\xf1\x50\x80".to_vec()),
        Just(b"\x00\x00\x00\x20ftypM4A \x00\x00\x02\x00".to_vec()),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 256, ..ProptestConfig::default() })]

    /// Random bytes, optionally behind a real magic number, never panic any decoder,
    /// the prober or the tag reader.
    #[test]
    fn random_bytes_never_panic(prefix in magic(), body in proptest::collection::vec(any::<u8>(), 0..1500)) {
        let mut data = prefix;
        data.extend(body);
        for f in FORMATS {
            let _ = decode(data.clone(), f);
            let _ = probe(&data, FormatId::from_id(f).unwrap());
        }
        let ctx = ctx();
        let blob = Blob::new(data, oxi_core::format::WAV);
        let _ = run(&ctx, "audio.tags", vec![blob.clone().into()], json!({}));
        let _ = run(&ctx, "audio.strip", vec![blob.into()], json!({}));
    }

    /// Valid files with a few random bytes changed never panic.
    #[test]
    fn mutated_files_never_panic(which in 0usize..7, edits in proptest::collection::vec((any::<prop::sample::Index>(), any::<u8>()), 1..6)) {
        let (f, data) = &valid_files()[which];
        let mut data = data.clone();
        for (i, b) in edits {
            let i = i.index(data.len());
            data[i] = b;
        }
        let _ = decode(data.clone(), f);
        let _ = probe(&data, FormatId::from_id(f).unwrap());
    }

    /// Truncation at any point never panics.
    #[test]
    fn truncation_never_panics(which in 0usize..7, cut in any::<prop::sample::Index>()) {
        let (f, data) = &valid_files()[which];
        let data = data[..cut.index(data.len())].to_vec();
        let _ = decode(data.clone(), f);
        let _ = probe(&data, FormatId::from_id(f).unwrap());
    }
}
