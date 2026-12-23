//! Oxibench: Shared rasterizer, text shaping, bundled fonts and font substitution.
//!
//! - [`fonts`]: bundled metric-compatible fonts, the font database and substitution.
//! - [`text`]: shaping, measurement, line breaking and glyph outlines.
//! - [`raster`]: `Vector` to `Raster` with tiny-skia.
//! - [`pdf`]: `Pages` to PDF with krilla.
//! - [`svg`]: `Vector` to SVG.

pub mod fonts;
mod handout;
pub mod pdf;
mod pixels;
pub mod raster;
pub mod sanitize;
pub mod svg;
pub mod text;
mod tools;

use oxi_core::Registry;

pub use raster::{RasterOptions, rasterize};

const fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
}

static CRC_TABLE: [u32; 256] = crc_table();

/// CRC-32 (ISO 3309) of the parts in order, as used by PNG chunks and ZIP.
pub fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for part in parts {
        for &b in *part {
            c = CRC_TABLE[((c ^ u32::from(b)) & 0xFF) as usize] ^ (c >> 8);
        }
    }
    c ^ 0xFFFF_FFFF
}

/// Register this crate's tools, probers and detectors.
pub fn register(reg: &mut Registry) {
    reg.add(tools::VectorToRaster);
    reg.add(tools::Rasterize);
    reg.add(tools::ToSvg);
    reg.add(tools::EncodePdf);
    reg.add(tools::EncodeSvg);
    reg.add(tools::PagesToVector);
    reg.add(tools::VectorToPages);
}

#[cfg(test)]
mod tests {
    #[test]
    fn crc_matches_known_values() {
        assert_eq!(crate::crc32(&[b"IEND"]), 0xAE42_6082);
        assert_eq!(crate::crc32(&[b"12345", b"6789"]), 0xCBF4_3926);
    }
}
