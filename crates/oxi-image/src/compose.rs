//! Tools that combine or split images: icon-set, contact-sheet, montage,
//! frames-join and frames-split.

use crate::encode::{self, Params};
use crate::geometry::{self, Filter, blit, canvas, thumb};
use crate::raster::{self, convert_format};
use crate::util::parse_color;
use oxi_core::format::{ICO, PNG};
use oxi_core::ir::{ColorSpace, Frame, PixelFormat, Raster};
use oxi_core::{
    Blob, Cost, Ctx, FormatId, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport, Result,
    Signature, Tool, ToolOptions, Value,
};

fn rasters(inputs: Vec<Value>) -> Result<Vec<Raster>> {
    if inputs.is_empty() {
        return Err(OxiError::usage(
            "E-IMAGE-NO-INPUT",
            "this tool needs at least one image",
        ));
    }
    inputs
        .into_iter()
        .map(|v| {
            let r = v.into_raster()?;
            raster::validate(&r)?;
            Ok(r)
        })
        .collect()
}

/// A still RGBA8 (or RGB8 when opaque) raster from a canvas.
fn sheet(w: u32, h: u32, data: Vec<u8>, opaque: bool) -> Raster {
    if opaque {
        let rgb: Vec<u8> = data
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect();
        Raster::still(w, h, PixelFormat::Rgb8, rgb)
    } else {
        Raster::still(w, h, PixelFormat::Rgba8, data)
    }
}

fn u32_sum(parts: impl IntoIterator<Item = u64>) -> Result<u32> {
    let total: u64 = parts.into_iter().sum();
    u32::try_from(total).map_err(|_| OxiError::limit("pixels", "the combined image is too large"))
}

// ---------------------------------------------------------------- icon-set

#[derive(ToolOptions)]
struct IconSetOpts {
    /// Icon sizes inside favicon.ico
    #[opt(default = "16;32;48", range = 1..=256)]
    ico_sizes: Vec<u32>,
    /// Background for apple-touch-icon.png, which iOS shows without transparency
    #[opt(default = "white")]
    background: String,
}

/// `image.icon-set`.
pub(crate) struct IconSet;

impl Tool for IconSet {
    fn id(&self) -> &'static str {
        "image.icon-set"
    }
    fn summary(&self) -> &'static str {
        "Make favicon.ico plus favicon, apple-touch and Android PNG icons from one image"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Raster),
            Kind::Any,
            oxi_core::Role::Transform,
        )
        .many_out()
    }
    fn options(&self) -> &'static OptionSchema {
        IconSetOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = IconSetOpts::from_options(opts)?;
        let src = crate::single(inputs)?.into_raster()?;
        raster::validate(&src)?;
        let bg = parse_color(&o.background)?;
        // Square, transparent-padded master at the largest needed size.
        let master = |size: u32| -> Result<Raster> {
            let (w, h, data) = thumb(ctx, &src, size, size, true)?;
            let mut c = canvas(ctx, size, size, [0, 0, 0, 0])?;
            blit(
                &mut c,
                size,
                size,
                &data,
                w,
                h,
                (size - w) / 2,
                (size - h) / 2,
            );
            Ok(Raster::still(size, size, PixelFormat::Rgba8, c))
        };
        let mut sizes = o.ico_sizes.clone();
        if sizes.is_empty() {
            sizes = vec![16, 32, 48];
        }
        sizes.sort_unstable();
        sizes.dedup();
        let pngs: [(&str, u32); 5] = [
            ("favicon-16x16.png", 16),
            ("favicon-32x32.png", 32),
            ("apple-touch-icon.png", 180),
            ("android-chrome-192x192.png", 192),
            ("android-chrome-512x512.png", 512),
        ];
        let total = (pngs.len() + 1) as u64;
        let mut out = Vec::with_capacity(pngs.len() + 1);
        let icons = sizes
            .iter()
            .map(|s| master(*s))
            .collect::<Result<Vec<_>>>()?;
        out.push(Value::from(
            Blob::new(encode::encode_ico(ctx, &icons)?, ICO).named("favicon.ico"),
        ));
        ctx.progress(1, total, "file");
        for (i, (name, size)) in pngs.iter().enumerate() {
            ctx.check_cancelled()?;
            let mut icon = master(*size)?;
            if name.starts_with("apple") {
                icon = raster::flatten(ctx, &icon, bg)?;
            }
            let bytes = encode::encode(ctx, &icon, PNG, &Params::default())?;
            out.push(Blob::new(bytes, PNG).named(*name).into());
            ctx.progress(i as u64 + 2, total, "file");
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- contact-sheet

#[derive(ToolOptions)]
struct ContactSheetOpts {
    /// Images per row
    #[opt(default = 4, range = 1..=100)]
    columns: u32,
    /// Thumbnail cell size in pixels
    #[opt(default = 256, range = 8..=4096)]
    cell: u32,
    /// Gap between cells and around the edge, in pixels
    #[opt(default = 8, range = 0..=1000)]
    spacing: u32,
    /// Background colour
    #[opt(default = "white")]
    background: String,
}

/// `image.contact-sheet`.
pub(crate) struct ContactSheet;

impl Tool for ContactSheet {
    fn id(&self) -> &'static str {
        "image.contact-sheet"
    }
    fn summary(&self) -> &'static str {
        "Lay out thumbnails of many images in a uniform grid"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Raster)).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        ContactSheetOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ContactSheetOpts::from_options(opts)?;
        let images = rasters(inputs)?;
        let bg = parse_color(&o.background)?;
        let n = images.len() as u64;
        let cols = u64::from(o.columns).min(n).max(1);
        let rows = n.div_ceil(cols);
        let pitch = u64::from(o.cell) + u64::from(o.spacing);
        let w = u32_sum([cols * pitch, u64::from(o.spacing)])?;
        let h = u32_sum([rows * pitch, u64::from(o.spacing)])?;
        let mut c = canvas(ctx, w, h, bg)?;
        for (i, img) in images.iter().enumerate() {
            ctx.check_cancelled()?;
            let (tw, th, data) = thumb(ctx, img, o.cell, o.cell, false)?;
            let (col, row) = (i as u64 % cols, i as u64 / cols);
            let x = u64::from(o.spacing) + col * pitch + u64::from((o.cell - tw) / 2);
            let y = u64::from(o.spacing) + row * pitch + u64::from((o.cell - th) / 2);
            blit(&mut c, w, h, &data, tw, th, x as u32, y as u32);
            ctx.progress(i as u64 + 1, n, "file");
        }
        Ok(vec![sheet(w, h, c, bg[3] == 255).into()])
    }
}

// ---------------------------------------------------------------- montage

#[derive(ToolOptions)]
struct MontageOpts {
    /// Images per row; default puts all in one row
    #[opt(range = 1..=1000)]
    columns: Option<u32>,
    /// Gap between images in pixels
    #[opt(default = 0, range = 0..=1000)]
    spacing: u32,
    /// Background colour
    #[opt(default = "transparent")]
    background: String,
}

/// `image.montage`.
pub(crate) struct Montage;

impl Tool for Montage {
    fn id(&self) -> &'static str {
        "image.montage"
    }
    fn summary(&self) -> &'static str {
        "Tile many images at their own size into a grid, row or column"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Raster)).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        MontageOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = MontageOpts::from_options(opts)?;
        let images = rasters(inputs)?;
        let bg = parse_color(&o.background)?;
        let n = images.len();
        let cols = (o.columns.map_or(n, |c| c as usize)).clamp(1, n);
        let rows = n.div_ceil(cols);
        let mut col_w = vec![0u64; cols];
        let mut row_h = vec![0u64; rows];
        let mut tiles = Vec::with_capacity(n);
        for (i, img) in images.iter().enumerate() {
            ctx.check_cancelled()?;
            let (w, h, data) = thumb(
                ctx,
                img,
                img.width.max(img.height),
                img.width.max(img.height),
                false,
            )?;
            let (c, r) = (i % cols, i / cols);
            col_w[c] = col_w[c].max(u64::from(w));
            row_h[r] = row_h[r].max(u64::from(h));
            tiles.push((w, h, data));
        }
        let sp = u64::from(o.spacing);
        let w = u32_sum(col_w.iter().copied().chain([sp * (cols as u64 - 1)]))?;
        let h = u32_sum(row_h.iter().copied().chain([sp * (rows as u64 - 1)]))?;
        let mut c = canvas(ctx, w, h, bg)?;
        for (i, (tw, th, data)) in tiles.iter().enumerate() {
            let (col, row) = (i % cols, i / cols);
            let x0: u64 = col_w[..col].iter().sum::<u64>() + sp * col as u64;
            let y0: u64 = row_h[..row].iter().sum::<u64>() + sp * row as u64;
            let x = x0 + (col_w[col] - u64::from(*tw)) / 2;
            let y = y0 + (row_h[row] - u64::from(*th)) / 2;
            blit(&mut c, w, h, data, *tw, *th, x as u32, y as u32);
            ctx.progress(i as u64 + 1, n as u64, "file");
        }
        Ok(vec![sheet(w, h, c, bg[3] == 255).into()])
    }
}

// ---------------------------------------------------------------- frames-join

#[derive(ToolOptions)]
struct JoinOpts {
    /// Delay per frame in milliseconds; default keeps each input's delay (100 for stills)
    #[opt(range = 0..=65535)]
    delay: Option<u32>,
    /// Loop count; 0 loops forever
    #[opt(default = 0, range = 0..=65535)]
    loop_count: u32,
}

/// `image.frames-join`.
pub(crate) struct FramesJoin;

impl Tool for FramesJoin {
    fn id(&self) -> &'static str {
        "image.frames-join"
    }
    fn summary(&self) -> &'static str {
        "Assemble images into one animation (write it as GIF, WebP or APNG)"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Raster)).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        JoinOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = JoinOpts::from_options(opts)?;
        let images = rasters(inputs)?;
        let first = raster::auto_orient(ctx, &images[0])?;
        let (w, h) = (first.width, first.height);
        let total_frames: usize = images.iter().map(|r| r.frames.len()).sum();
        ctx.limits
            .check_pixels(w, h, u32::try_from(total_frames).unwrap_or(u32::MAX))?;
        let mut frames = Vec::with_capacity(total_frames);
        for (i, img) in images.iter().enumerate() {
            ctx.check_cancelled()?;
            let oriented = raster::auto_orient(ctx, img)?;
            let rgba = convert_format(ctx, &oriented, PixelFormat::Rgba8)?;
            let fitted = if (rgba.width, rgba.height) == (w, h) {
                rgba
            } else {
                let (fw, fh) = geometry::fit_within(rgba.width, rgba.height, w, h);
                geometry::resize(ctx, &rgba, fw, fh, Filter::Lanczos3)?
            };
            for f in &fitted.frames {
                let data = if (fitted.width, fitted.height) == (w, h) {
                    f.data.clone()
                } else {
                    let mut c = canvas(ctx, w, h, [0, 0, 0, 0])?;
                    blit(
                        &mut c,
                        w,
                        h,
                        &f.data,
                        fitted.width,
                        fitted.height,
                        (w - fitted.width) / 2,
                        (h - fitted.height) / 2,
                    );
                    c
                };
                let delay = o
                    .delay
                    .unwrap_or(if f.delay_ms == 0 { 100 } else { f.delay_ms });
                frames.push(Frame {
                    data,
                    delay_ms: delay,
                });
            }
            ctx.progress(i as u64 + 1, images.len() as u64, "file");
        }
        let mut out = raster::with_frames(&first, w, h, PixelFormat::Rgba8, frames);
        out.loop_count = o.loop_count;
        out.color = ColorSpace::Srgb;
        Ok(vec![out.into()])
    }
}

// ---------------------------------------------------------------- frames-split

#[derive(ToolOptions)]
struct SplitOpts {
    /// Format of each frame file
    #[opt(default = "png", choices = ["png", "webp", "gif", "tiff", "bmp", "qoi", "jpeg", "avif"])]
    format: String,
}

/// `image.frames-split`.
pub(crate) struct FramesSplit;

impl Tool for FramesSplit {
    fn id(&self) -> &'static str {
        "image.frames-split"
    }
    fn summary(&self) -> &'static str {
        "Split an animation into one file per frame (frame-001.png, ...)"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Raster),
            Kind::Any,
            oxi_core::Role::Transform,
        )
        .many_out()
    }
    fn options(&self) -> &'static OptionSchema {
        SplitOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = SplitOpts::from_options(opts)?;
        let format = FormatId::from_id(&o.format)
            .ok_or_else(|| OxiError::usage("E-IMAGE-FORMAT", "unknown format"))?;
        let r = crate::single(inputs)?.into_raster()?;
        raster::validate(&r)?;
        let total = r.frames.len();
        let digits = total.to_string().len().max(3);
        let mut out = Vec::with_capacity(total);
        for (i, f) in r.frames.iter().enumerate() {
            ctx.check_cancelled()?;
            let mut still = raster::with_frames(
                &r,
                r.width,
                r.height,
                r.format,
                vec![Frame {
                    data: f.data.clone(),
                    delay_ms: 0,
                }],
            );
            still.loop_count = 0;
            let bytes = encode::encode(ctx, &still, format, &Params::default())?;
            let name = format!("frame-{:0digits$}.{}", i + 1, format.extension());
            out.push(Blob::new(bytes, format).named(name).into());
            ctx.progress(i as u64 + 1, total as u64, "frame");
        }
        Ok(out)
    }
}
