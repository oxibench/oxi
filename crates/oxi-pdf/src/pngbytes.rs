//! Tiny PNG writer for images pulled out of a PDF.
//!
//! Stored (uncompressed) deflate blocks only: no extra crate, and the bytes
//! are deterministic.

use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{OxiError, Result};

/// Encode one still frame as an 8-bit PNG.
pub(crate) fn encode(raster: &Raster) -> Result<Vec<u8>> {
    let data = raster
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .unwrap_or(&[]);
    let (bpp, color_type) = match raster.format {
        PixelFormat::L8 => (1usize, 0u8),
        PixelFormat::La8 => (2, 4),
        PixelFormat::Rgb8 => (3, 2),
        PixelFormat::Rgba8 => (4, 6),
        _ => {
            return Err(OxiError::unsupported(
                "E-PDF-IMAGE-UNSUPPORTED",
                "this image's pixel format cannot be stored in the document",
            ));
        }
    };
    encode_rows(raster.width, raster.height, bpp, color_type, data)
}

/// Encode straight RGBA8 pixels.
#[cfg_attr(not(feature = "render"), allow(dead_code))]
pub(crate) fn encode_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>> {
    encode_rows(width, height, 4, 6, rgba)
}

fn encode_rows(
    width: u32,
    height: u32,
    bpp: usize,
    color_type: u8,
    data: &[u8],
) -> Result<Vec<u8>> {
    if width == 0 || height == 0 {
        return Err(OxiError::corrupt("E-PDF-IMAGE", "image has no area"));
    }
    let row = usize::try_from(width)
        .ok()
        .and_then(|w| w.checked_mul(bpp))
        .ok_or_else(|| OxiError::corrupt("E-PDF-IMAGE", "image is too large"))?;
    let rows = usize::try_from(height).unwrap_or(usize::MAX);
    let need = row
        .checked_mul(rows)
        .ok_or_else(|| OxiError::corrupt("E-PDF-IMAGE", "image is too large"))?;
    if data.len() < need {
        return Err(OxiError::corrupt(
            "E-PDF-IMAGE",
            "image data is shorter than its size says",
        ));
    }
    let mut raw = Vec::with_capacity(need + rows);
    for y in 0..rows {
        raw.push(0);
        let start = y * row;
        let end = start + row;
        if let Some(slice) = data.get(start..end) {
            raw.extend_from_slice(slice);
        }
    }
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, color_type, 0, 0, 0]);
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &zlib_store(&raw));
    chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

fn chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    let len = u32::try_from(data.len()).unwrap_or(u32::MAX);
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let mut crc_data = Vec::with_capacity(4 + data.len());
    crc_data.extend_from_slice(tag);
    crc_data.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_data).to_be_bytes());
}

fn zlib_store(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let mut i = 0;
    loop {
        let n = (data.len() - i).min(65535);
        let last = i + n >= data.len();
        out.push(if last { 1 } else { 0 });
        let n16 = u16::try_from(n).unwrap_or(u16::MAX);
        out.extend_from_slice(&n16.to_le_bytes());
        out.extend_from_slice(&(!n16).to_le_bytes());
        if let Some(slice) = data.get(i..i + n) {
            out.extend_from_slice(slice);
        }
        i += n;
        if last {
            break;
        }
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
    out
}

fn adler32(data: &[u8]) -> u32 {
    let mut a = 1u32;
    let mut b = 0u32;
    for &byte in data {
        a = (a + u32::from(byte)) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}
