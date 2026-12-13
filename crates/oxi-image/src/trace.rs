//! Raster-to-vector tracing with `vtracer`: the `image.trace` user tool and
//! the `image.encode.svg` planner edge, so `oxi logo.png logo.svg` works.
//!
//! Only the first frame is traced, after applying the EXIF orientation and
//! converting to sRGB. vtracer's own cancel token is tripped from its progress
//! callback whenever `ctx` is cancelled or past its deadline.

use crate::raster::{self, convert_format};
use oxi_core::format::SVG;
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport, Result, Role,
    Signature, Tool, ToolOptions, Value,
};
use vtracer::{CancelToken, Clustering, ColorImage, Config, FitMode, Hierarchical, Phase, Preset};

/// Tracing options, shared by `image.trace` and `image.encode.svg`.
#[derive(ToolOptions, Debug)]
pub(crate) struct TraceOpts {
    /// Starting point: poster (flat colour), bw (black-and-white line art) or photo
    #[opt(default = "poster", choices = ["poster", "bw", "photo"])]
    preset: String,
    /// Region clustering, overriding the preset: color, binary or watershed
    #[opt(choices = ["color", "binary", "watershed"])]
    mode: Option<String>,
    /// Layering, overriding the preset: stacked layers or a gapless cutout mosaic
    #[opt(choices = ["stacked", "cutout"])]
    hierarchical: Option<String>,
    /// Curve fitting, overriding the preset: spline, polygon or pixel
    #[opt(choices = ["spline", "polygon", "pixel"])]
    curve: Option<String>,
    /// Discard patches smaller than this side length in pixels
    #[opt(range = 0..=128)]
    filter_speckle: Option<u32>,
    /// Significant bits per colour channel
    #[opt(range = 1..=8)]
    color_precision: Option<u32>,
    /// Minimum angle in degrees that counts as a corner
    #[opt(range = 0..=180)]
    corner_threshold: Option<u32>,
    /// Decimal places in path coordinates
    #[opt(range = 0..=8)]
    path_precision: Option<u32>,
    /// Quantize to at most this many colours
    #[opt(range = 2..=256)]
    max_colors: Option<u32>,
    /// Curve simplification tolerance in pixels (0 = off)
    #[opt(range = 0.0..=20.0)]
    simplify: Option<f64>,
}

fn to_i32(v: u32) -> i32 {
    i32::try_from(v).unwrap_or(i32::MAX)
}

fn to_usize(v: u32) -> usize {
    usize::try_from(v).unwrap_or(usize::MAX)
}

/// The vtracer configuration for the given options.
fn config(o: &TraceOpts) -> Result<Config> {
    let preset = match o.preset.as_str() {
        "bw" => Preset::Bw,
        "photo" => Preset::Photo,
        _ => Preset::Poster,
    };
    let mut cfg = Config::from_preset(preset);
    if let Some(mode) = o.mode.as_deref() {
        cfg.clustering = match mode {
            "color" => Clustering::ColorCluster,
            "binary" => Clustering::Binary,
            "watershed" => Clustering::Watershed,
            other => return Err(bad_option("mode", other)),
        };
    }
    if let Some(h) = o.hierarchical.as_deref() {
        cfg.hierarchical = match h {
            "stacked" => Hierarchical::Stacked,
            "cutout" => Hierarchical::Cutout,
            other => return Err(bad_option("hierarchical", other)),
        };
    }
    if let Some(c) = o.curve.as_deref() {
        cfg.mode = match c {
            "spline" => FitMode::Spline,
            "polygon" => FitMode::Polygon,
            "pixel" => FitMode::Pixel,
            other => return Err(bad_option("curve", other)),
        };
    }
    if let Some(v) = o.filter_speckle {
        cfg.filter_speckle = to_usize(v.min(128));
    }
    if let Some(v) = o.color_precision {
        cfg.color_precision = to_i32(v.clamp(1, 8));
    }
    if let Some(v) = o.corner_threshold {
        cfg.corner_threshold = to_i32(v.min(180));
    }
    if let Some(v) = o.path_precision {
        cfg.path_precision = Some(v.min(8));
    }
    if let Some(v) = o.max_colors {
        cfg.max_colors = Some(to_usize(v.clamp(2, 256)));
    }
    if let Some(v) = o.simplify
        && v.is_finite()
        && v > 0.0
    {
        cfg.simplify = Some(v.min(20.0));
    }
    Ok(cfg)
}

fn bad_option(name: &str, value: &str) -> OxiError {
    OxiError::usage("E-IMAGE-TRACE-OPTION", format!("unknown {name} `{value}`"))
}

/// The first frame, displayed orientation, sRGB, as RGBA8.
fn rgba_first_frame(ctx: &Ctx, r: &Raster) -> Result<Raster> {
    raster::validate(r)?;
    ctx.limits.check_pixels(r.width, r.height, 1)?;
    let first = r
        .frames
        .first()
        .ok_or_else(|| OxiError::internal("raster has no frames"))?;
    if r.frames.len() > 1 {
        ctx.warn(
            "W-IMAGE-FRAMES-DROPPED",
            format!(
                "only the first frame was traced; {} later frames were dropped",
                r.frames.len() - 1
            ),
        );
    }
    let still = raster::with_frames(r, r.width, r.height, r.format, vec![first.clone()]);
    let mut still = raster::auto_orient(ctx, &still)?;
    if !crate::color::is_srgb(&still) {
        match crate::color::to_srgb(ctx, &still) {
            Ok(converted) => still = converted,
            Err(e) => ctx.warn(
                "W-IMAGE-ICC-DROPPED",
                format!(
                    "the ICC profile was ignored without conversion: {}",
                    e.message
                ),
            ),
        }
    }
    convert_format(ctx, &still, PixelFormat::Rgba8)
}

/// Overall progress in percent for a vtracer phase and its fraction.
fn percent(phase: Phase, fraction: f32) -> u64 {
    let (start, span) = match phase {
        Phase::Segment => (0.0, 80.0),
        Phase::Compose => (80.0, 15.0),
        Phase::Optimize => (95.0, 5.0),
    };
    let f = if fraction.is_finite() {
        fraction.clamp(0.0, 1.0)
    } else {
        0.0
    };
    // Bounded to 0..=100 by construction.
    (start + span * f).round().clamp(0.0, 100.0) as u64
}

/// Longest side vtracer handles: its path simplifier squares coordinates in
/// `i32`, which overflows past 46,340 (silently dropping every path in
/// release builds).
pub(crate) const MAX_TRACE_SIDE: u32 = 46_340;

/// Most pixels traced at once. vtracer peaks at roughly 250 bytes per pixel,
/// so the general pixel limit (hundreds of megapixels) would allow tens of
/// gigabytes; 16.7 MP (4096 x 4096) keeps the peak near 4 GB.
pub(crate) const MAX_TRACE_PIXELS: u64 = 4096 * 4096;

/// Refuse images vtracer cannot trace correctly or within bounded memory.
fn check_trace_size(width: u32, height: u32) -> Result<()> {
    let pixels = u64::from(width).saturating_mul(u64::from(height));
    if width.max(height) > MAX_TRACE_SIDE || pixels > MAX_TRACE_PIXELS {
        return Err(OxiError::limit(
            "trace",
            format!(
                "the image is {width}x{height}; tracing supports up to {MAX_TRACE_PIXELS} pixels \
                 and {MAX_TRACE_SIDE} pixels per side"
            ),
        )
        .with_hint("downscale first, e.g. `oxi in.png -f \"resize:width=2048 | trace\" out.svg`"));
    }
    Ok(())
}

/// Trace a raster into SVG bytes.
pub(crate) fn trace(ctx: &Ctx, r: &Raster, o: &TraceOpts) -> Result<Vec<u8>> {
    ctx.check_cancelled()?;
    check_trace_size(r.width, r.height)?;
    let cfg = config(o)?;
    let rgba = rgba_first_frame(ctx, r)?;
    ctx.check_cancelled()?;
    let width = usize::try_from(rgba.width)
        .map_err(|_| OxiError::limit("pixels", "image width does not fit in memory"))?;
    let height = usize::try_from(rgba.height)
        .map_err(|_| OxiError::limit("pixels", "image height does not fit in memory"))?;
    let pixels = rgba
        .frames
        .into_iter()
        .next()
        .map(|f| f.data)
        .ok_or_else(|| OxiError::internal("raster has no frames"))?;
    // A fully transparent image has nothing to trace, and vtracer's colour
    // clustering divides by its (zero) cluster count on one.
    if pixels.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
        ctx.progress(100, 100, "step");
        return Ok(empty_svg(width, height).into_bytes());
    }
    let img = ColorImage {
        pixels,
        width,
        height,
    };

    let pipeline = cfg
        .build()
        .map_err(|e| OxiError::internal(format!("vtracer configuration failed: {e}")))?;
    let cancel = CancelToken::new();
    let mut last = None;
    let mut on_progress = |p: vtracer::Progress| {
        if ctx.check_cancelled().is_err() {
            cancel.cancel();
            return;
        }
        let done = percent(p.phase, p.fraction);
        if last != Some(done) {
            last = Some(done);
            ctx.progress(done, 100, "step");
        }
    };
    let doc = match pipeline.run_with_progress(&img, &cancel, &mut on_progress) {
        Ok(doc) => doc,
        Err(vtracer::Error::Cancelled) => {
            // Report the real reason: cancellation or the time limit.
            ctx.check_cancelled()?;
            return Err(OxiError::cancelled());
        }
        Err(vtracer::Error::EmptyImage) => {
            return Err(OxiError::corrupt(
                "E-IMAGE-TRACE-EMPTY",
                "the image is empty and cannot be traced",
            ));
        }
        Err(vtracer::Error::Unsupported(what)) => {
            return Err(OxiError::unsupported(
                "E-IMAGE-TRACE-UNSUPPORTED",
                format!("tracing failed: {what}"),
            ));
        }
        Err(e) => {
            return Err(OxiError::corrupt(
                "E-IMAGE-TRACE-FAILED",
                format!("tracing failed: {e}"),
            ));
        }
    };
    ctx.check_cancelled()?;
    let svg = pipeline.writer.write(&doc);
    let len = u64::try_from(svg.len()).unwrap_or(u64::MAX);
    if len > ctx.limits.max_decompressed_bytes {
        return Err(OxiError::limit(
            "output",
            format!(
                "the traced SVG is {len} bytes; the limit is {}",
                ctx.limits.max_decompressed_bytes
            ),
        )
        .with_hint("raise filter_speckle, lower color_precision or set max_colors"));
    }
    ctx.progress(100, 100, "step");
    Ok(svg.into_bytes())
}

/// An SVG canvas with no shapes, in vtracer's own document layout.
fn empty_svg(width: usize, height: usize) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg version=\"1.1\" \
         xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\">\n</svg>\n"
    )
}

fn run_trace(ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
    let o = TraceOpts::from_options(opts)?;
    let r = crate::single(inputs)?.into_raster()?;
    let svg = trace(ctx, &r, &o)?;
    Ok(vec![Blob::new(svg, SVG).into()])
}

/// `image.trace`: user-facing vectorization with every knob.
pub(crate) struct Trace;

impl Tool for Trace {
    fn id(&self) -> &'static str {
        "image.trace"
    }
    fn summary(&self) -> &'static str {
        "Trace a raster image into SVG vector paths (poster, bw or photo; spline, polygon or pixel curves)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Raster), Kind::Format(SVG), Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        TraceOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 60,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        run_trace(ctx, inputs, opts)
    }
}

/// `image.encode.svg`: the planner edge from a raster to SVG (traced, lossy).
pub(crate) struct EncodeSvg;

impl Tool for EncodeSvg {
    fn id(&self) -> &'static str {
        "image.encode.svg"
    }
    fn summary(&self) -> &'static str {
        "Encode a raster as SVG by tracing it into vector paths (lossy)"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Raster, SVG)
    }
    fn options(&self) -> &'static OptionSchema {
        TraceOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 60,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        run_trace(ctx, inputs, opts)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn percent_is_monotonic_and_bounded() {
        assert_eq!(percent(Phase::Segment, 0.0), 0);
        assert_eq!(percent(Phase::Segment, 1.0), 80);
        assert_eq!(percent(Phase::Compose, 1.0), 95);
        assert_eq!(percent(Phase::Optimize, 1.0), 100);
        assert_eq!(percent(Phase::Optimize, f32::NAN), 95);
        assert_eq!(percent(Phase::Optimize, 7.0), 100);
    }
}
