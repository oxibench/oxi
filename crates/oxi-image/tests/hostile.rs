//! Hostile input: truncated files, random bytes and headers claiming
//! enormous dimensions must give an `OxiError`, never a panic or a huge
//! allocation.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::Blob;
use oxi_core::ir::PixelFormat;
use serde_json::json;

const DECODABLE: &[&str] = &[
    "png",
    "jpeg",
    "webp",
    "gif",
    "tiff",
    "bmp",
    "ico",
    "qoi",
    "avif",
    #[cfg(feature = "heic")]
    "heic",
    "svg",
];

fn valid(ctx: &oxi_core::Ctx, format: &str) -> Vec<u8> {
    match format {
        "heic" => {
            let img = heifer::Image::new(16, 16, 8, false, vec![128u16; 16 * 16 * 4]);
            heifer::encode(&img, &heifer::EncodeOptions::default()).unwrap()
        }
        "svg" => br##"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#f00"/></svg>"##.to_vec(),
        f => {
            let r = pattern(16, 16, PixelFormat::Rgba8);
            encode(ctx, &r, f, json!({"speed": 10})).data.to_vec()
        }
    }
}

fn decode_bytes(ctx: &oxi_core::Ctx, format: &str, data: Vec<u8>) -> oxi_core::Result<()> {
    decode(ctx, &Blob::new(data, fmt(format)), format).map(|_| ())
}

#[test]
fn valid_inputs_decode() {
    let ctx = ctx();
    for &f in DECODABLE {
        decode_bytes(&ctx, f, valid(&ctx, f)).unwrap_or_else(|e| panic!("{f}: {e}"));
    }
}

#[test]
fn truncated_inputs_error() {
    let ctx = ctx();
    for &f in DECODABLE {
        let full = valid(&ctx, f);
        for keep in [0, 1, 7, 16, full.len() / 3, full.len() / 2, full.len() - 3] {
            let cut = full[..keep.min(full.len())].to_vec();
            let err = decode_bytes(&ctx, f, cut);
            assert!(
                err.is_err(),
                "{f} truncated to {keep} of {} bytes decoded",
                full.len()
            );
        }
    }
}

#[test]
fn random_bytes_error() {
    let ctx = ctx();
    let magics: &[(&str, &[u8])] = &[
        ("png", b"\x89PNG\r\n\x1a\n"),
        ("jpeg", b"\xff\xd8\xff\xe0"),
        ("webp", b"RIFF\x00\x10\x00\x00WEBPVP8L"),
        ("gif", b"GIF89a"),
        ("tiff", b"II*\0\x08\0\0\0"),
        ("bmp", b"BM"),
        ("ico", b"\0\0\x01\0\x01\0"),
        ("qoi", b"qoif"),
        ("avif", b"\0\0\0\x1cftypavif"),
        #[cfg(feature = "heic")]
        ("heic", b"\0\0\0\x1cftypheic"),
        ("svg", b"<svg"),
    ];
    for &(f, magic) in magics {
        for seed in 0..12u64 {
            let mut data = noise(64 + seed as usize * 97, seed);
            assert!(
                decode_bytes(&ctx, f, data.clone()).is_err(),
                "{f} accepted noise"
            );
            data.splice(0..0, magic.iter().copied());
            assert!(
                decode_bytes(&ctx, f, data).is_err(),
                "{f} accepted noise with magic"
            );
        }
    }
}

fn png_with_size(w: u32, h: u32) -> Vec<u8> {
    let ctx = ctx();
    let mut d = encode(&ctx, &pattern(1, 1, PixelFormat::Rgb8), "png", json!({}))
        .data
        .to_vec();
    d[16..20].copy_from_slice(&w.to_be_bytes());
    d[20..24].copy_from_slice(&h.to_be_bytes());
    let crc = crc32(&d[12..29]);
    d[29..33].copy_from_slice(&crc.to_be_bytes());
    d
}

fn huge(ctx: &oxi_core::Ctx, format: &str) -> Vec<u8> {
    match format {
        "png" => png_with_size(100_000, 100_000),
        "jpeg" => {
            let mut d = valid(ctx, "jpeg");
            let sof = d.windows(2).position(|w| w == [0xFF, 0xC0]).unwrap();
            d[sof + 5..sof + 7].copy_from_slice(&65_535u16.to_be_bytes());
            d[sof + 7..sof + 9].copy_from_slice(&65_535u16.to_be_bytes());
            d
        }
        "gif" => {
            let mut d = valid(ctx, "gif");
            d[6..10].copy_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
            d
        }
        "webp" => {
            let mut d = valid(ctx, "webp");
            let at = d.windows(4).position(|w| w == b"VP8L").unwrap() + 9;
            let mut bits = u32::from_le_bytes(d[at..at + 4].try_into().unwrap());
            bits = (bits & !0x0FFF_FFFF) | 16_383 | (16_383 << 14);
            d[at..at + 4].copy_from_slice(&bits.to_le_bytes());
            d
        }
        "tiff" => {
            // Minimal little-endian TIFF: one IFD claiming 100000x100000 RGB.
            let mut d = b"II*\0\x08\0\0\0".to_vec();
            let entries: [(u16, u16, u32, u32); 6] = [
                (256, 4, 1, 100_000),
                (257, 4, 1, 100_000),
                (258, 3, 1, 8),
                (262, 3, 1, 2),
                (273, 4, 1, 200),
                (277, 3, 1, 3),
            ];
            d.extend_from_slice(&(entries.len() as u16).to_le_bytes());
            for (tag, typ, count, value) in entries {
                d.extend_from_slice(&tag.to_le_bytes());
                d.extend_from_slice(&typ.to_le_bytes());
                d.extend_from_slice(&count.to_le_bytes());
                d.extend_from_slice(&value.to_le_bytes());
            }
            d.extend_from_slice(&[0; 4]);
            d.resize(256, 0);
            d
        }
        "bmp" => {
            let mut d = valid(ctx, "bmp");
            d[18..22].copy_from_slice(&100_000i32.to_le_bytes());
            d[22..26].copy_from_slice(&100_000i32.to_le_bytes());
            d
        }
        "ico" => {
            let png = png_with_size(100_000, 100_000);
            let mut d = vec![0, 0, 1, 0, 1, 0];
            d.extend_from_slice(&[0, 0, 0, 0, 1, 0, 32, 0]);
            d.extend_from_slice(&(png.len() as u32).to_le_bytes());
            d.extend_from_slice(&22u32.to_le_bytes());
            d.extend_from_slice(&png);
            d
        }
        "qoi" => {
            let mut d = valid(ctx, "qoi");
            d[4..8].copy_from_slice(&100_000u32.to_be_bytes());
            d[8..12].copy_from_slice(&100_000u32.to_be_bytes());
            d
        }
        "avif" | "heic" => {
            let mut d = valid(ctx, format);
            // Patch every `ispe` box: HEIC files may carry one per tile.
            let spots: Vec<usize> = d
                .windows(4)
                .enumerate()
                .filter(|(_, w)| *w == b"ispe")
                .map(|(i, _)| i + 8)
                .collect();
            assert!(!spots.is_empty(), "{format} has no ispe box");
            for at in spots {
                d[at..at + 4].copy_from_slice(&100_000u32.to_be_bytes());
                d[at + 4..at + 8].copy_from_slice(&100_000u32.to_be_bytes());
            }
            d
        }
        "svg" => {
            br#"<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"/>"#.to_vec()
        }
        other => panic!("{other}"),
    }
}

#[test]
fn enormous_dimensions_hit_the_pixel_limit() {
    let ctx = ctx();
    for &f in DECODABLE {
        let data = huge(&ctx, f);
        let err = decode_bytes(&ctx, f, data).expect_err(f);
        assert_eq!(err.code, "E-LIMIT-PIXELS", "{f}: {err}");
    }
}

#[test]
fn lowered_pixel_limit_applies_to_valid_files_and_animations() {
    let mut ctx = ctx();
    ctx.limits.max_pixels = 100;
    for f in ["png", "jpeg", "webp", "gif", "tiff", "bmp", "qoi"] {
        let data = valid(&common::ctx(), f);
        let err = decode_bytes(&ctx, f, data).expect_err(f);
        assert_eq!(err.code, "E-LIMIT-PIXELS", "{f}");
    }
    // 6x4 frames: one fits, three do not.
    ctx.limits.max_pixels = 30;
    let anim = {
        let c = common::ctx();
        let mut r = pattern(6, 4, PixelFormat::Rgba8);
        r.frames = vec![r.frames[0].clone(); 3];
        encode(&c, &r, "gif", json!({}))
    };
    assert_eq!(
        decode(&ctx, &anim, "gif").unwrap_err().code,
        "E-LIMIT-PIXELS"
    );
}

#[test]
fn input_size_limit_applies() {
    let mut ctx = ctx();
    ctx.limits.max_input_bytes = 10;
    let err = decode_bytes(&ctx, "png", valid(&common::ctx(), "png")).unwrap_err();
    assert_eq!(err.code, "E-LIMIT-INPUT");
}

#[test]
fn cancelled_decode_stops() {
    let ctx = ctx();
    let blob = encode(&ctx, &pattern(4, 4, PixelFormat::Rgb8), "png", json!({}));
    ctx.cancel.cancel();
    assert_eq!(decode(&ctx, &blob, "png").unwrap_err().code, "E-CANCELLED");
}
