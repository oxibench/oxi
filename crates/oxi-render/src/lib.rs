//! Oxibench: Shared rasterizer, text shaping, bundled fonts and font substitution.
//!
//! - [`fonts`]: bundled metric-compatible fonts, the font database and substitution.
//! - [`text`]: shaping, measurement, line breaking and glyph outlines.
//! - [`raster`]: `Vector` to `Raster` with tiny-skia.
//! - [`pdf`]: `Pages` to PDF with krilla.
//! - [`svg`]: `Vector` to SVG.

pub mod fonts;
pub mod pdf;
mod pixels;
pub mod raster;
pub mod sanitize;
pub mod svg;
pub mod text;
mod tools;

use oxi_core::Registry;

pub use raster::{RasterOptions, rasterize};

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
