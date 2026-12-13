//! Oxibench: Image family.
//!
//! Codecs for PNG/APNG, JPEG, WebP, GIF, TIFF, BMP, ICO, QOI and AVIF (read
//! and write), HEIC (read), SVG (read, rendered with resvg; write by tracing with vtracer), user tools for
//! geometry, colour, metadata and composition, and one prober for every
//! image format. Everything is pure Rust.

mod color;
mod compose;
mod container;
mod decode;
mod encode;
mod exifutil;
mod fileops;
mod geometry;
mod header;
mod probe;
mod raster;
mod svg;
mod trace;
mod transform;
mod util;

use oxi_core::{OxiError, Registry, Result, Value};

/// Register this crate's tools, probers and detectors.
pub fn register(reg: &mut Registry) {
    for d in decode::DECODERS {
        reg.add(decode::DecodeTool {
            id: d.id,
            format: d.format,
            summary: d.summary,
        });
    }
    for e in encode::ENCODERS {
        reg.add(encode::EncodeTool {
            id: e.id,
            format: e.format,
            summary: e.summary,
        });
    }
    reg.add(transform::Resize);
    reg.add(transform::Crop);
    reg.add(transform::Rotate);
    reg.add(transform::Flip);
    reg.add(transform::AutoOrient);
    reg.add(transform::ColorConvert);
    reg.add(fileops::Compress);
    reg.add(fileops::Strip);
    reg.add(fileops::EditExif);
    reg.add(compose::IconSet);
    reg.add(compose::ContactSheet);
    reg.add(compose::Montage);
    reg.add(compose::FramesJoin);
    reg.add(compose::FramesSplit);
    reg.add(svg::DecodeSvgVector);
    reg.add(trace::Trace);
    reg.add(trace::EncodeSvg);
    reg.add_prober(probe::ImageProber);
}

/// The one input of an `Arity::One` tool.
pub(crate) fn single(mut inputs: Vec<Value>) -> Result<Value> {
    if inputs.len() != 1 {
        return Err(OxiError::internal(format!(
            "expected exactly one input, got {}",
            inputs.len()
        )));
    }
    inputs
        .pop()
        .ok_or_else(|| OxiError::internal("missing input"))
}
