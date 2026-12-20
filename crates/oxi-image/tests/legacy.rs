//! Inputs outside the core format table: Photoshop (flattened image), TGA
//! and Netpbm, decoded through the registered tools.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::PixelFormat;
use oxi_core::{Blob, ErrorKind, FormatId, Value};
use serde_json::json;

fn decode_as(id: &'static str, data: Vec<u8>) -> oxi_core::Result<oxi_core::ir::Raster> {
    let ctx = ctx();
    let blob = Blob::new(data, FormatId(id));
    run1(
        &ctx,
        &format!("image.decode.{id}"),
        Value::from(blob),
        json!({}),
    )?
    .into_raster()
}

/// A TGA: uncompressed true colour (type 2), BGR(A), rows top-down.
fn tga(w: u16, h: u16, bgr: &[u8], bpp: u8) -> Vec<u8> {
    let mut v = vec![0u8; 18];
    v[2] = 2;
    v[12..14].copy_from_slice(&w.to_le_bytes());
    v[14..16].copy_from_slice(&h.to_le_bytes());
    v[16] = bpp;
    v[17] = 0x20 | if bpp == 32 { 8 } else { 0 };
    v.extend_from_slice(bgr);
    v
}

/// A minimal raw RGB PSD (one layer, 8-bit).
fn psd(w: u32, h: u32, planes: &[&[u8]]) -> Vec<u8> {
    let mut v = b"8BPS\x00\x01\0\0\0\0\0\0".to_vec();
    v.extend_from_slice(&(planes.len() as u16).to_be_bytes());
    v.extend_from_slice(&h.to_be_bytes());
    v.extend_from_slice(&w.to_be_bytes());
    v.extend_from_slice(&8u16.to_be_bytes());
    v.extend_from_slice(&3u16.to_be_bytes());
    v.extend_from_slice(&[0; 4]); // colour mode data
    v.extend_from_slice(&[0; 4]); // image resources
    v.extend_from_slice(&[0; 4]); // layer and mask information
    v.extend_from_slice(&0u16.to_be_bytes()); // raw
    for p in planes {
        v.extend_from_slice(p);
    }
    v
}

#[test]
fn tga_true_colour_and_alpha_decode_to_rgb() {
    let r = decode_as("tga", tga(2, 1, &[0, 0, 255, 255, 0, 0], 24)).unwrap();
    assert_eq!((r.width, r.height, r.format), (2, 1, PixelFormat::Rgb8));
    assert_eq!(r.frames[0].data, vec![255, 0, 0, 0, 0, 255]);
    let r = decode_as("tga", tga(1, 1, &[10, 20, 30, 40], 32)).unwrap();
    assert_eq!(r.format, PixelFormat::Rgba8);
    assert_eq!(r.frames[0].data, vec![30, 20, 10, 40]);
}

#[test]
fn netpbm_binary_and_text_forms_decode() {
    let mut ppm = b"P6\n# made in a test\n2 1\n255\n".to_vec();
    ppm.extend_from_slice(&[1, 2, 3, 4, 5, 6]);
    let r = decode_as("pnm", ppm).unwrap();
    assert_eq!((r.width, r.height, r.format), (2, 1, PixelFormat::Rgb8));
    assert_eq!(r.frames[0].data, vec![1, 2, 3, 4, 5, 6]);
    let r = decode_as("pnm", b"P2\n2 2\n255\n0 64\n128 255\n".to_vec()).unwrap();
    assert_eq!(r.format, PixelFormat::L8);
    assert_eq!(r.frames[0].data, vec![0, 64, 128, 255]);
    let r = decode_as("pnm", b"P1\n3 1\n1 0 1\n".to_vec()).unwrap();
    assert_eq!((r.width, r.height), (3, 1));
}

#[test]
fn photoshop_flattened_image_decodes_through_the_tool() {
    let r = decode_as("psd", psd(2, 1, &[&[255, 0], &[0, 255], &[0, 0]])).unwrap();
    assert_eq!((r.width, r.height, r.format), (2, 1, PixelFormat::Rgb8));
    assert_eq!(r.frames[0].data, vec![255, 0, 0, 0, 255, 0]);
}

#[test]
fn hostile_legacy_inputs_are_errors_not_panics() {
    // Truncated pixel data.
    assert!(decode_as("tga", tga(4, 4, &[0; 5], 24)).is_err());
    assert!(decode_as("psd", psd(4, 4, &[&[0; 3]])).is_err());
    assert!(decode_as("pnm", b"P6\n4 4\n255\n\x01\x02".to_vec()).is_err());
    // Headers that are not the format.
    assert!(decode_as("tga", vec![0; 10]).is_err());
    assert!(decode_as("psd", b"8BPS\x00\x02".to_vec()).is_err());
    assert!(decode_as("pnm", b"P9 1 1".to_vec()).is_err());
    // Dimensions far over the pixel limit are refused before allocating.
    let e = decode_as("pnm", b"P6\n200000 200000\n255\n".to_vec()).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Limit, "{e}");
    let e = decode_as("psd", psd(300_000, 300_000, &[&[0u8; 4][..]; 3])).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Limit, "{e}");
    // A zero dimension is corrupt.
    assert!(decode_as("tga", tga(0, 4, &[], 24)).is_err());
}
