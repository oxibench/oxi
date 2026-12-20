//! Oxibench: Image family.
//!
//! Codecs for PNG/APNG, JPEG, WebP, GIF, TIFF, BMP, ICO, QOI and AVIF (read
//! and write), HEIC (read), SVG (read, rendered with resvg; write by tracing with vtracer), user tools for
//! geometry, colour, metadata and composition, and one prober for every
//! image format. Everything is pure Rust.
//!
//! Cargo features (all on by default) leave out the heaviest codecs for
//! builds that need to stay small, such as the WebAssembly modules: `avif`
//! (AVIF read and write, rav1e and the AV1 decoder), `svg` (SVG rendering
//! with resvg) and `trace` (raster to SVG with vtracer). [`register`] adds
//! whatever was compiled in; probing and detection cover every format either way.

mod color;
mod compose;
mod container;
mod decode;
mod encode;
mod exifutil;
mod fileops;
mod geometry;
mod gifenc;
mod header;
mod legacy;
mod probe;
mod raster;
mod still;
mod svg;
#[cfg(feature = "svg")]
mod svgrender;
#[cfg(feature = "trace")]
mod trace;
mod transform;
mod util;

use oxi_core::{OxiError, Registry, Result, Value};

/// Register this crate's tools, probers and detectors: [`register_codecs`]
/// plus [`register_tools`].
///
/// The smaller `register_*` functions exist for builds that must stay small
/// (the WebAssembly modules): each registers tools that hold their own codec
/// function, so a build that calls only some of them links only those codecs.
pub fn register(reg: &mut Registry) {
    register_codecs(reg);
    register_tools(reg);
}

/// Every decoder and encoder compiled in (`image.decode.*`, `image.encode.*`,
/// the GIF-to-still edges `image.convert.gif-*`, the SVG vector decoder and the
/// tracing encoder when their features are on) and the image prober. Enough for any format conversion.
pub fn register_codecs(reg: &mut Registry) {
    register_decoders(reg);
    register_encoders(reg);
    for t in still::GIF_TO_STILL {
        reg.add(*t);
    }
    #[cfg(feature = "svg")]
    reg.add(svg::DecodeSvgVector);
    #[cfg(feature = "trace")]
    reg.add(trace::EncodeSvg);
    register_prober(reg);
}

/// The raster decoders compiled in (`image.decode.*`), without encoders,
/// tools or the prober: for a build whose own codec only writes, such as
/// [`register_trace`], or that turns any image into something else (PDF).
pub fn register_decoders(reg: &mut Registry) {
    for d in decode::DECODERS {
        reg.add(*d);
    }
}

/// The raster encoders compiled in (`image.encode.*`), without decoders,
/// tools or the prober.
pub fn register_encoders(reg: &mut Registry) {
    for e in encode::ENCODERS {
        reg.add(*e);
    }
}

/// PNG, JPEG and WebP decoders and encoders, and the image prober: the
/// common web formats, as the base of a build that adds one heavy codec
/// ([`register_avif`]).
pub fn register_web_codecs(reg: &mut Registry) {
    register_web_decoders(reg);
    register_web_encoders(reg);
    register_prober(reg);
}

/// The PNG, JPEG and WebP decoders (for a build whose other codec only
/// writes, such as [`register_trace`]).
pub fn register_web_decoders(reg: &mut Registry) {
    reg.add(decode::PNG_DECODER);
    reg.add(decode::JPEG_DECODER);
    reg.add(decode::WEBP_DECODER);
}

/// The PNG, JPEG and WebP encoders (for a build whose other codec only
/// reads, such as [`register_svg`]).
pub fn register_web_encoders(reg: &mut Registry) {
    reg.add(encode::PNG_ENCODER);
    reg.add(encode::JPEG_ENCODER);
    reg.add(encode::WEBP_ENCODER);
}

/// The image prober alone: header facts for every image format.
pub fn register_prober(reg: &mut Registry) {
    reg.add_prober(probe::ImageProber);
}

/// Only the PNG and JPEG encoders: the smallest way to write images rendered
/// by another family, such as PDF pages.
pub fn register_png_jpeg_encoders(reg: &mut Registry) {
    reg.add(encode::PNG_ENCODER);
    reg.add(encode::JPEG_ENCODER);
}

/// The AVIF decoder and encoder (the `avif` feature).
#[cfg(feature = "avif")]
pub fn register_avif(reg: &mut Registry) {
    reg.add(decode::AVIF_DECODER);
    reg.add(encode::AVIF_ENCODER);
}

/// SVG to raster (the `svg` feature). The SVG-to-vector decoder is left out:
/// it only matters where a vector encoder (PDF) is registered too; add it
/// with [`register_svg_vector`].
#[cfg(feature = "svg")]
pub fn register_svg(reg: &mut Registry) {
    reg.add(decode::SVG_DECODER);
}

/// SVG to vector IR (the `svg` feature), for SVG to PDF.
#[cfg(feature = "svg")]
pub fn register_svg_vector(reg: &mut Registry) {
    reg.add(svg::DecodeSvgVector);
}

/// Raster to SVG by tracing (the `trace` feature): `image.trace` and its
/// planner edge `image.encode.svg`.
#[cfg(feature = "trace")]
pub fn register_trace(reg: &mut Registry) {
    reg.add(trace::Trace);
    reg.add(trace::EncodeSvg);
}

/// Register only `image.resize`: for builds that convert to ICO (fitted in
/// 256 px first) without the other image tools.
pub fn register_resize(reg: &mut Registry) {
    reg.add(transform::Resize);
}

/// The user tools: resize, crop, rotate, flip, colour, compress, strip,
/// EXIF editing, icon sets, contact sheets, montage, frames, and
/// `image.trace` when tracing is compiled in.
pub fn register_tools(reg: &mut Registry) {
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
    #[cfg(feature = "trace")]
    reg.add(trace::Trace);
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
