//! SVG to raster and to vector with `resvg` (the `svg` feature).

use crate::svg::{SvgOpts, reject_compressed, svg_err};
use oxi_core::format::SVG;
use oxi_core::format::{GIF, JPEG, PNG, WEBP};
use oxi_core::ir::{
    Color, ColorSpace, Frame, Paint, PathSeg, PixelFormat, Raster, Stroke, Transform, VecItem,
    Vector,
};
use oxi_core::{
    Cost, Ctx, IrKind, Limits, OptionSchema, Options, OxiError, ProbeReport, Result, Signature,
    Tool, Value,
};
use resvg::{tiny_skia, usvg};
use std::sync::{Arc, OnceLock};

fn bundled_fonts() -> Arc<usvg::fontdb::Database> {
    static DB: OnceLock<Arc<usvg::fontdb::Database>> = OnceLock::new();
    DB.get_or_init(|| {
        let mut db = usvg::fontdb::Database::new();
        for face in oxi_render::fonts::bundled() {
            db.load_font_data(face.data.to_vec());
        }
        db.set_sans_serif_family("Liberation Sans");
        db.set_serif_family("Liberation Serif");
        db.set_monospace_family("Liberation Mono");
        db.set_cursive_family("Carlito");
        db.set_fantasy_family("Carlito");
        Arc::new(db)
    })
    .clone()
}

/// Parse an SVG with every external path disabled.
fn parse(ctx: &Ctx, data: &[u8], dpi: f32) -> Result<usvg::Tree> {
    reject_compressed(data)?;
    let opt = usvg::Options {
        resources_dir: None,
        dpi,
        font_family: "Liberation Sans".to_owned(),
        max_depth: ctx.limits.max_depth,
        ..usvg::Options::default()
    };
    let fonts = usvg::FontdbResolver::new(bundled_fonts);
    let limits: Limits = ctx.limits.clone();
    let resolvers = usvg::Resolvers {
        font: &fonts,
        image_href: usvg::ImageHrefResolver {
            // Embedded `data:` images only, and only within the pixel limit.
            resolve_data: Box::new(move |mime, bytes, opts, resolvers| {
                embedded_image(&limits, mime, &bytes, opts, resolvers)
            }),
            // Never resolve file paths or URLs.
            resolve_string: Box::new(|_, _, _| None),
        },
    };
    usvg::Tree::from_data(data, &opt, &resolvers).map_err(svg_err)
}

fn embedded_image(
    limits: &Limits,
    mime: &str,
    data: &Arc<Vec<u8>>,
    opts: &usvg::Options,
    resolvers: &usvg::Resolvers,
) -> Option<usvg::ImageKind> {
    use oxi_core::format::{GIF, JPEG, PNG, WEBP};
    let format = match mime {
        "image/png" => PNG,
        "image/jpeg" | "image/jpg" => JPEG,
        "image/gif" => GIF,
        "image/webp" => WEBP,
        "image/svg+xml" => {
            let tree = usvg::Tree::from_data_nested(data, opts, resolvers).ok()?;
            return Some(usvg::ImageKind::SVG(tree));
        }
        _ => {
            // Sniff by content like resvg does.
            if data.starts_with(b"\x89PNG") {
                PNG
            } else if data.starts_with(&[0xFF, 0xD8]) {
                JPEG
            } else if data.starts_with(b"GIF8") {
                GIF
            } else if data.starts_with(b"RIFF") {
                WEBP
            } else {
                return None;
            }
        }
    };
    let info = crate::header::scan(format, data).ok()?;
    limits
        .check_pixels(info.width, info.height, info.frames)
        .ok()?;
    let data = data.clone();
    Some(if format == PNG {
        usvg::ImageKind::PNG(data)
    } else if format == JPEG {
        usvg::ImageKind::JPEG(data)
    } else if format == GIF {
        usvg::ImageKind::GIF(data)
    } else {
        usvg::ImageKind::WEBP(data)
    })
}

/// Output size for the given options.
fn target_size(tree_w: f32, tree_h: f32, o: &SvgOpts) -> Result<(u32, u32)> {
    let scale = o.dpi.unwrap_or(96.0) / 96.0;
    let (w, h) = match (o.width, o.height) {
        (Some(w), Some(h)) => (f64::from(w), f64::from(h)),
        (Some(w), None) => (f64::from(w), f64::from(w) * f64::from(tree_h / tree_w)),
        (None, Some(h)) => (f64::from(h) * f64::from(tree_w / tree_h), f64::from(h)),
        (None, None) => (f64::from(tree_w * scale), f64::from(tree_h * scale)),
    };
    let w = w.round();
    let h = h.round();
    if !(1.0..=f64::from(u32::MAX)).contains(&w) || !(1.0..=f64::from(u32::MAX)).contains(&h) {
        return Err(OxiError::limit(
            "pixels",
            format!("the SVG would render at {w}x{h} pixels"),
        ));
    }
    Ok((w as u32, h as u32))
}

/// Render an SVG to an RGBA raster.
pub(crate) fn render(ctx: &Ctx, data: &[u8], o: &SvgOpts) -> Result<Raster> {
    let dpi = o.dpi.unwrap_or(96.0);
    let tree = parse(ctx, data, dpi)?;
    let size = tree.size();
    let (w, h) = target_size(size.width(), size.height(), o)?;
    ctx.limits.check_pixels(w, h, 1)?;
    ctx.check_cancelled()?;
    let mut pixmap = tiny_skia::Pixmap::new(w, h)
        .ok_or_else(|| OxiError::limit("pixels", format!("cannot allocate a {w}x{h} canvas")))?;
    let transform =
        tiny_skia::Transform::from_scale(w as f32 / size.width(), h as f32 / size.height());
    resvg::render(&tree, transform, &mut pixmap.as_mut());
    let mut out = Vec::with_capacity(pixmap.pixels().len() * 4);
    for p in pixmap.pixels() {
        let c = p.demultiply();
        out.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
    }
    let effective_dpi = if o.width.is_some() || o.height.is_some() {
        dpi * w as f32 / size.width().max(f32::MIN_POSITIVE)
    } else {
        dpi
    };
    Ok(Raster {
        width: w,
        height: h,
        format: PixelFormat::Rgba8,
        color: ColorSpace::Srgb,
        icc: None,
        exif: None,
        xmp: None,
        dpi: Some((effective_dpi, effective_dpi)),
        frames: vec![Frame {
            data: out,
            delay_ms: 0,
        }],
        loop_count: 0,
    })
}

/// Decode an SVG into a [`Vector`]. Text is outlined with the bundled fonts.
pub(crate) fn to_vector(ctx: &Ctx, data: &[u8]) -> Result<Vector> {
    let tree = parse(ctx, data, 96.0)?;
    let mut items = Vec::new();
    let mut lossy =
        !tree.filters().is_empty() || !tree.masks().is_empty() || !tree.clip_paths().is_empty();
    walk(ctx, tree.root(), &mut items, 1.0, 0, &mut lossy)?;
    if lossy {
        ctx.warn(
            "W-IMAGE-SVG-VECTOR-LOSSY",
            "a clip, mask, filter, pattern or radial gradient was approximated",
        );
    }
    let size = tree.size();
    Ok(Vector {
        width: size.width(),
        height: size.height(),
        items,
    })
}

fn walk(
    ctx: &Ctx,
    group: &usvg::Group,
    items: &mut Vec<VecItem>,
    opacity: f32,
    depth: u32,
    lossy: &mut bool,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    ctx.check_cancelled()?;
    let op = (opacity * group.opacity().get()).clamp(0.0, 1.0);
    if group.clip_path().is_some() || group.mask().is_some() {
        *lossy = true;
    }
    for child in group.children() {
        ctx.limits.check_entries(items.len() as u64 + 1)?;
        match child {
            usvg::Node::Group(g) => walk(ctx, g, items, op, depth + 1, lossy)?,
            usvg::Node::Path(p) => push_path(p, items, op, lossy),
            usvg::Node::Text(t) => walk(ctx, t.flattened(), items, op, depth + 1, lossy)?,
            usvg::Node::Image(img) => push_image(ctx, img, items, lossy)?,
        }
    }
    Ok(())
}

fn segs_of(path: &usvg::tiny_skia_path::Path) -> Vec<PathSeg> {
    use usvg::tiny_skia_path::PathSegment;
    path.segments()
        .map(|seg| match seg {
            PathSegment::MoveTo(p) => PathSeg::MoveTo(p.x, p.y),
            PathSegment::LineTo(p) => PathSeg::LineTo(p.x, p.y),
            PathSegment::QuadTo(a, b) => PathSeg::QuadTo(a.x, a.y, b.x, b.y),
            PathSegment::CubicTo(a, b, c) => PathSeg::CubicTo(a.x, a.y, b.x, b.y, c.x, c.y),
            PathSegment::Close => PathSeg::Close,
        })
        .collect()
}

fn color_of(c: usvg::Color, alpha: f32) -> Color {
    Color {
        r: f32::from(c.red) / 255.0,
        g: f32::from(c.green) / 255.0,
        b: f32::from(c.blue) / 255.0,
        a: alpha.clamp(0.0, 1.0),
    }
}

fn paint_of(p: &usvg::Paint, opacity: f32, lossy: &mut bool) -> Option<Paint> {
    match p {
        usvg::Paint::Color(c) => Some(Paint::Solid(color_of(*c, opacity))),
        usvg::Paint::LinearGradient(g) => {
            let stops = g
                .stops()
                .iter()
                .map(|s| {
                    (
                        s.offset().get(),
                        color_of(s.color(), opacity * s.opacity().get()),
                    )
                })
                .collect::<Vec<_>>();
            if stops.is_empty() {
                None
            } else {
                Some(Paint::Linear {
                    from: (g.x1(), g.y1()),
                    to: (g.x2(), g.y2()),
                    stops,
                })
            }
        }
        usvg::Paint::RadialGradient(g) => {
            *lossy = true;
            g.stops()
                .first()
                .map(|s| Paint::Solid(color_of(s.color(), opacity * s.opacity().get())))
        }
        usvg::Paint::Pattern(_) => {
            *lossy = true;
            None
        }
    }
}

fn push_path(path: &usvg::Path, items: &mut Vec<VecItem>, opacity: f32, lossy: &mut bool) {
    if !path.is_visible() {
        return;
    }
    let Some(abs) = path.data().clone().transform(path.abs_transform()) else {
        *lossy = true;
        return;
    };
    let segs = segs_of(&abs);
    if segs.is_empty() {
        return;
    }
    if path
        .fill()
        .is_some_and(|f| f.rule() == usvg::FillRule::EvenOdd)
    {
        *lossy = true;
    }
    let fill = path
        .fill()
        .and_then(|f| paint_of(f.paint(), opacity * f.opacity().get(), lossy));
    let stroke = path.stroke().and_then(|s| {
        Some(Stroke {
            paint: paint_of(s.paint(), opacity * s.opacity().get(), lossy)?,
            width: s.width().get(),
            dash: s.dasharray().unwrap_or(&[]).to_vec(),
        })
    });
    if fill.is_none() && stroke.is_none() {
        return;
    }
    items.push(VecItem::Path {
        segs,
        fill,
        stroke,
        transform: Transform::IDENTITY,
    });
}

fn push_image(
    ctx: &Ctx,
    img: &usvg::Image,
    items: &mut Vec<VecItem>,
    lossy: &mut bool,
) -> Result<()> {
    if !img.is_visible() {
        return Ok(());
    }
    let decoded = match img.kind() {
        usvg::ImageKind::PNG(d) => Some((PNG, d.as_slice())),
        usvg::ImageKind::JPEG(d) => Some((JPEG, d.as_slice())),
        usvg::ImageKind::GIF(d) => Some((GIF, d.as_slice())),
        usvg::ImageKind::WEBP(d) => Some((WEBP, d.as_slice())),
        usvg::ImageKind::SVG(_) => {
            *lossy = true;
            None
        }
    };
    let Some((format, bytes)) = decoded else {
        return Ok(());
    };
    let raster = crate::decode::decode(ctx, format, bytes)?;
    let (w, h) = (img.size().width(), img.size().height());
    if !(w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0) {
        return Ok(());
    }
    let t = img.abs_transform();
    items.push(VecItem::Image {
        raster: Arc::new(raster),
        x: 0.0,
        y: 0.0,
        w,
        h,
        transform: Transform([t.sx, t.ky, t.kx, t.sy, t.tx, t.ty]),
    });
    Ok(())
}

/// `image.decode.svg-vector`: SVG to [`Vector`], so a later PDF encode can stay vector.
pub(crate) struct DecodeSvgVector;

impl Tool for DecodeSvgVector {
    fn id(&self) -> &'static str {
        "image.decode.svg-vector"
    }
    fn summary(&self) -> &'static str {
        "Decode SVG to a vector drawing; text is outlined with the bundled fonts"
    }
    fn signature(&self) -> Signature {
        Signature::decode(SVG, IrKind::Vector)
    }
    fn options(&self) -> &'static OptionSchema {
        &oxi_core::options::NO_OPTIONS
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Keeps SVG vector (paths, fills, strokes, glyph outlines), so vector
        // targets such as PDF win over rasterizing to a fixed DPI bitmap.
        Cost {
            lossy: false,
            time: 6,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = crate::single(inputs)?.into_blob()?;
        ctx.limits.check_input(blob.data.len() as u64)?;
        Ok(vec![Value::Vector(Arc::new(to_vector(ctx, &blob.data)?))])
    }
}
