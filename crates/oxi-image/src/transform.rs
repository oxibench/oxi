//! Raster-to-raster user tools: resize, crop, rotate, flip, auto-orient and
//! color-convert. Geometry tools apply the EXIF orientation first, so their
//! coordinates and sizes refer to the image as it is displayed.

use crate::geometry::{self, Filter};
use crate::raster::{self, convert_format};
use crate::util::parse_color;
use oxi_core::ir::{ColorSpace, Raster};
use oxi_core::{
    Cost, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};

fn raster_sig() -> Signature {
    Signature::transform(Kind::Ir(IrKind::Raster))
}

fn input(inputs: Vec<Value>) -> Result<Raster> {
    let r = crate::single(inputs)?.into_raster()?;
    raster::validate(&r)?;
    Ok(r)
}

/// Orient first unless the caller opted out.
fn oriented(ctx: &Ctx, r: Raster, respect: bool) -> Result<Raster> {
    if respect {
        raster::auto_orient(ctx, &r)
    } else {
        Ok(r)
    }
}

// ---------------------------------------------------------------- resize

#[derive(ToolOptions)]
struct ResizeOpts {
    /// Target width in pixels
    #[opt(positional, range = 1..=65535)]
    width: Option<u32>,
    /// Target height in pixels
    #[opt(range = 1..=65535)]
    height: Option<u32>,
    /// Scale factor instead of a size, such as 0.5
    #[opt(range = 0.001..=100.0)]
    scale: Option<f64>,
    /// contain: fit inside the box; cover: fill the box and crop; stretch: exact size
    #[opt(default = "contain", choices = ["contain", "cover", "stretch"])]
    fit: String,
    /// Resampling filter
    #[opt(default = "lanczos3", choices = ["nearest", "bilinear", "bicubic", "mitchell", "lanczos3"])]
    filter: String,
    /// Never enlarge the image
    no_upscale: bool,
    /// Apply the EXIF orientation before resizing
    #[opt(default = true)]
    orient: bool,
}

/// `image.resize`.
pub(crate) struct Resize;

impl Tool for Resize {
    fn id(&self) -> &'static str {
        "image.resize"
    }
    fn summary(&self) -> &'static str {
        "Resize to a width, height or scale (contain, cover or stretch), every frame, orientation-aware"
    }
    fn signature(&self) -> Signature {
        raster_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        ResizeOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ResizeOpts::from_options(opts)?;
        let r = oriented(ctx, input(inputs)?, o.orient)?;
        let filter = Filter::parse(&o.filter);
        let (w0, h0) = (f64::from(r.width), f64::from(r.height));
        let to_px = |v: f64| -> Result<u32> {
            let v = v.round();
            if v < 1.0 || v > 1_000_000.0 {
                return Err(OxiError::usage(
                    "E-IMAGE-SIZE",
                    format!("the resulting size {v} is out of range"),
                ));
            }
            Ok(v as u32)
        };
        let (mut w, mut h, crop_to) = match (o.width, o.height, o.scale) {
            (None, None, None) => {
                return Err(OxiError::usage(
                    "E-IMAGE-RESIZE-ARGS",
                    "give a width, a height or a scale",
                )
                .with_hint("for example `resize:800` or `resize:height=600`"));
            }
            (None, None, Some(s)) => (to_px(w0 * s)?, to_px(h0 * s)?, None),
            (Some(w), None, _) => match o.fit.as_str() {
                "stretch" => (w, r.height, None),
                _ => (w, to_px(h0 * f64::from(w) / w0)?, None),
            },
            (None, Some(h), _) => match o.fit.as_str() {
                "stretch" => (r.width, h, None),
                _ => (to_px(w0 * f64::from(h) / h0)?, h, None),
            },
            (Some(bw), Some(bh), _) => match o.fit.as_str() {
                "stretch" => (bw, bh, None),
                "cover" => {
                    let s = (f64::from(bw) / w0).max(f64::from(bh) / h0);
                    (
                        to_px(w0 * s)?.max(bw),
                        to_px(h0 * s)?.max(bh),
                        Some((bw, bh)),
                    )
                }
                _ => {
                    let (w, h) = geometry::fit_within(r.width, r.height, bw, bh);
                    (w, h, None)
                }
            },
        };
        if o.no_upscale && (w > r.width || h > r.height) {
            (w, h) = (r.width, r.height);
        }
        let mut out = geometry::resize(ctx, &r, w, h, filter)?;
        if let Some((cw, ch)) = crop_to
            && !o.no_upscale
        {
            let (cw, ch) = (cw.min(out.width), ch.min(out.height));
            let x = (out.width - cw) / 2;
            let y = (out.height - ch) / 2;
            out = geometry::crop(ctx, &out, x, y, cw, ch)?;
        }
        Ok(vec![out.into()])
    }
}

// ---------------------------------------------------------------- crop

#[derive(ToolOptions)]
struct CropOpts {
    /// Left edge in pixels
    #[opt(default = 0)]
    x: u32,
    /// Top edge in pixels
    #[opt(default = 0)]
    y: u32,
    /// Width in pixels
    #[opt(required, range = 1..=1000000)]
    width: u32,
    /// Height in pixels
    #[opt(required, range = 1..=1000000)]
    height: u32,
    /// Apply the EXIF orientation first, so coordinates match the displayed image
    #[opt(default = true)]
    orient: bool,
}

/// `image.crop`.
pub(crate) struct Crop;

impl Tool for Crop {
    fn id(&self) -> &'static str {
        "image.crop"
    }
    fn summary(&self) -> &'static str {
        "Crop to a rectangle in displayed (EXIF-oriented) coordinates, every frame"
    }
    fn signature(&self) -> Signature {
        raster_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        CropOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = CropOpts::from_options(opts)?;
        let r = oriented(ctx, input(inputs)?, o.orient)?;
        Ok(vec![
            geometry::crop(ctx, &r, o.x, o.y, o.width, o.height)?.into(),
        ])
    }
}

// ---------------------------------------------------------------- rotate

#[derive(ToolOptions)]
struct RotateOpts {
    /// Angle in degrees, clockwise; multiples of 90 are exact
    #[opt(positional, required, range = -360.0..=360.0)]
    angle: f64,
    /// Fill for uncovered corners: a name or #rrggbb[aa]
    #[opt(default = "transparent")]
    background: String,
    /// Grow the canvas to fit the rotated image (otherwise keep the size)
    #[opt(default = true)]
    expand: bool,
    /// Apply the EXIF orientation first
    #[opt(default = true)]
    orient: bool,
}

/// `image.rotate`.
pub(crate) struct Rotate;

impl Tool for Rotate {
    fn id(&self) -> &'static str {
        "image.rotate"
    }
    fn summary(&self) -> &'static str {
        "Rotate clockwise by 90, 180, 270 (exact) or any angle (bilinear), every frame"
    }
    fn signature(&self) -> Signature {
        raster_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        RotateOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = RotateOpts::from_options(opts)?;
        let r = oriented(ctx, input(inputs)?, o.orient)?;
        let a = o.angle.rem_euclid(360.0);
        let quarter = (a / 90.0).round();
        let out = if (a - quarter * 90.0).abs() < 1e-9 {
            geometry::rotate_quarter(ctx, &r, quarter as u32)?
        } else {
            geometry::rotate_any(ctx, &r, a, parse_color(&o.background)?, o.expand)?
        };
        Ok(vec![out.into()])
    }
}

// ---------------------------------------------------------------- flip

#[derive(ToolOptions)]
struct FlipOpts {
    /// Mirror direction
    #[opt(positional, default = "horizontal", choices = ["horizontal", "vertical", "both"])]
    direction: String,
    /// Apply the EXIF orientation first
    #[opt(default = true)]
    orient: bool,
}

/// `image.flip`.
pub(crate) struct Flip;

impl Tool for Flip {
    fn id(&self) -> &'static str {
        "image.flip"
    }
    fn summary(&self) -> &'static str {
        "Mirror horizontally, vertically or both, every frame"
    }
    fn signature(&self) -> Signature {
        raster_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        FlipOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = FlipOpts::from_options(opts)?;
        let r = oriented(ctx, input(inputs)?, o.orient)?;
        let (h, v) = match o.direction.as_str() {
            "vertical" => (false, true),
            "both" => (true, true),
            _ => (true, false),
        };
        Ok(vec![geometry::flip(ctx, &r, h, v)?.into()])
    }
}

// ---------------------------------------------------------------- auto-orient

/// `image.auto-orient`.
pub(crate) struct AutoOrient;

impl Tool for AutoOrient {
    fn id(&self) -> &'static str {
        "image.auto-orient"
    }
    fn summary(&self) -> &'static str {
        "Apply the EXIF orientation to the pixels and reset the tag to top-left"
    }
    fn signature(&self) -> Signature {
        raster_sig()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        Ok(vec![raster::auto_orient(ctx, &input(inputs)?)?.into()])
    }
}

// ---------------------------------------------------------------- color-convert

#[derive(ToolOptions)]
struct ColorOpts {
    /// Colour model: srgb converts from the ICC profile to sRGB; gray and rgb change channels
    #[opt(positional, default = "keep", choices = ["keep", "srgb", "gray", "rgb"])]
    space: String,
    /// Bits per sample
    #[opt(default = "keep", choices = ["keep", "8", "16"])]
    depth: String,
    /// Alpha channel: add an opaque one, or remove it by flattening onto `background`
    #[opt(default = "keep", choices = ["keep", "add", "remove"])]
    alpha: String,
    /// Background for alpha removal
    #[opt(default = "white")]
    background: String,
}

/// `image.color-convert`.
pub(crate) struct ColorConvert;

impl Tool for ColorConvert {
    fn id(&self) -> &'static str {
        "image.color-convert"
    }
    fn summary(&self) -> &'static str {
        "Convert to sRGB (using the ICC profile), grayscale or RGB, change bit depth or alpha"
    }
    fn signature(&self) -> Signature {
        raster_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        ColorOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ColorOpts::from_options(opts)?;
        let mut r = input(inputs)?;
        match o.space.as_str() {
            "srgb" => r = crate::color::to_srgb(ctx, &r)?,
            "gray" => {
                if !crate::color::is_srgb(&r) {
                    r = crate::color::to_srgb(ctx, &r)?;
                }
                let target = raster::to_gray_family(r.format);
                r = convert_format(ctx, &r, target)?;
                r.color = ColorSpace::Gray;
            }
            "rgb" => {
                let target = raster::to_rgb_family(r.format);
                r = convert_format(ctx, &r, target)?;
                if r.color == ColorSpace::Gray {
                    r.color = ColorSpace::Srgb;
                }
                if r.icc
                    .as_deref()
                    .and_then(|i| moxcms::ColorProfile::new_from_slice(i).ok())
                    .is_some_and(|p| p.color_space == moxcms::DataColorSpace::Gray)
                {
                    // A gray profile no longer describes RGB pixels.
                    r.icc = None;
                }
            }
            _ => {}
        }
        match o.depth.as_str() {
            "8" => r = convert_format(ctx, &r, raster::to_8bit(r.format))?,
            "16" => r = convert_format(ctx, &r, raster::to_16bit(r.format))?,
            _ => {}
        }
        match o.alpha.as_str() {
            "add" => r = convert_format(ctx, &r, raster::with_alpha(r.format))?,
            "remove" => r = raster::flatten(ctx, &r, parse_color(&o.background)?)?,
            _ => {}
        }
        Ok(vec![r.into()])
    }
}
