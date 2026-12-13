//! SVG to raster with `resvg`. Every external-resource path is closed: no
//! file or network access, no system fonts, and embedded raster images are
//! checked against the pixel limit before resvg may decode them.

use crate::header::HeaderInfo;
use oxi_core::format::{GIF, JPEG, PNG, SVG, WEBP};
use oxi_core::ir::{
    Color, ColorSpace, Frame, Paint, PathSeg, PixelFormat, Raster, Stroke, Transform, VecItem,
    Vector,
};
use oxi_core::{
    Cost, Ctx, IrKind, Limits, OptionSchema, Options, OxiError, ProbeReport, Result, Signature,
    Tool, ToolOptions, Value,
};
use resvg::{tiny_skia, usvg};
use std::sync::{Arc, OnceLock};

/// SVG rendering options.
#[derive(ToolOptions, Debug, Default)]
pub(crate) struct SvgOpts {
    /// Output width in pixels; height follows the aspect ratio unless also given
    #[opt(range = 1..=65535)]
    pub width: Option<u32>,
    /// Output height in pixels; width follows the aspect ratio unless also given
    #[opt(range = 1..=65535)]
    pub height: Option<u32>,
    /// Resolution used for the intrinsic size and physical units (default 96)
    #[opt(range = 1.0..=9600.0)]
    pub dpi: Option<f32>,
}

fn svg_err(e: impl std::fmt::Display) -> OxiError {
    crate::util::corrupt(SVG, e)
}

fn reject_compressed(data: &[u8]) -> Result<()> {
    if data.starts_with(&[0x1F, 0x8B]) {
        return Err(OxiError::unsupported(
            "E-IMAGE-SVGZ",
            "compressed SVG (svgz) is not decoded, to avoid decompression bombs",
        )
        .with_hint("decompress it first, for example with `archive.extract`"));
    }
    Ok(())
}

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

/// What a probe learns from an SVG without rendering it.
pub(crate) struct SvgFacts {
    pub external_refs: bool,
    pub scripts: bool,
}

/// Header facts: intrinsic size from `width`/`height`/`viewBox`.
pub(crate) fn scan(data: &[u8]) -> Result<HeaderInfo> {
    let (info, _) = scan_facts(data)?;
    Ok(info)
}

fn length(v: Option<&str>) -> Option<f32> {
    let v = v?.trim();
    let num: String = v
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-' || *c == '+' || *c == 'e')
        .collect();
    let n: f32 = num.parse().ok()?;
    let unit = v.get(num.len()..).unwrap_or("").trim();
    let px = match unit {
        "" | "px" => n,
        "pt" => n * 4.0 / 3.0,
        "pc" => n * 16.0,
        "mm" => n * 96.0 / 25.4,
        "cm" => n * 96.0 / 2.54,
        "in" => n * 96.0,
        _ => return None,
    };
    (px.is_finite() && px > 0.0).then_some(px)
}

/// Header facts plus security facts.
pub(crate) fn scan_facts(data: &[u8]) -> Result<(HeaderInfo, SvgFacts)> {
    reject_compressed(data)?;
    let text = std::str::from_utf8(data).map_err(|_| svg_err("not UTF-8 text"))?;
    let doc = roxmltree::Document::parse_with_options(
        text,
        roxmltree::ParsingOptions {
            allow_dtd: false,
            ..roxmltree::ParsingOptions::default()
        },
    )
    .map_err(svg_err)?;
    let root = doc.root_element();
    if root.tag_name().name() != "svg" {
        return Err(svg_err("the root element is not <svg>"));
    }
    let vb: Vec<f32> = root
        .attribute("viewBox")
        .map(|v| {
            v.split(|c: char| c == ',' || c.is_whitespace())
                .filter(|s| !s.is_empty())
                .filter_map(|s| s.parse().ok())
                .collect()
        })
        .unwrap_or_default();
    let (vw, vh) = match vb.as_slice() {
        [_, _, w, h] if *w > 0.0 && *h > 0.0 => (Some(*w), Some(*h)),
        _ => (None, None),
    };
    let w = length(root.attribute("width")).or(vw).unwrap_or(100.0);
    let h = length(root.attribute("height")).or(vh).unwrap_or(100.0);
    let mut facts = SvgFacts {
        external_refs: false,
        scripts: false,
    };
    for node in root.descendants().filter(|n| n.is_element()) {
        if node.tag_name().name() == "script" {
            facts.scripts = true;
        }
        for a in node.attributes() {
            let name = a.name();
            if name.starts_with("on") {
                facts.scripts = true;
            }
            if name == "href" {
                let v = a.value().trim();
                if v.starts_with("javascript:") {
                    facts.scripts = true;
                } else if !v.starts_with('#') && !v.starts_with("data:") && !v.is_empty() {
                    facts.external_refs = true;
                }
            }
            if name == "style" && a.value().contains("url(") && !a.value().contains("url(#") {
                facts.external_refs = true;
            }
        }
    }
    let info = HeaderInfo {
        width: w.ceil().min(u32::MAX as f32) as u32,
        height: h.ceil().min(u32::MAX as f32) as u32,
        frames: 1,
        bit_depth: 8,
        color: "rgb",
        has_alpha: true,
        ..HeaderInfo::default()
    };
    Ok((info, facts))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    const SQUARE: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="20"><rect width="10" height="20" fill="#ff0000"/></svg>"##;

    #[test]
    fn renders_at_intrinsic_and_requested_size() {
        let r = render(&ctx(), SQUARE, &SvgOpts::default()).unwrap();
        assert_eq!((r.width, r.height), (10, 20));
        assert_eq!(&r.frames[0].data[..4], &[255, 0, 0, 255]);
        let o = SvgOpts {
            width: Some(40),
            ..SvgOpts::default()
        };
        let r = render(&ctx(), SQUARE, &o).unwrap();
        assert_eq!((r.width, r.height), (40, 80));
        let o = SvgOpts {
            dpi: Some(192.0),
            ..SvgOpts::default()
        };
        assert_eq!(render(&ctx(), SQUARE, &o).unwrap().width, 20);
    }

    #[test]
    fn external_images_are_never_loaded() {
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="4" height="4"><image width="4" height="4" xlink:href="/etc/passwd"/><image width="4" height="4" href="https://example.com/a.png"/></svg>"#;
        let r = render(&ctx(), svg, &SvgOpts::default()).unwrap();
        assert!(r.frames[0].data.iter().all(|b| *b == 0));
        let (_, facts) = scan_facts(svg).unwrap();
        assert!(facts.external_refs);
    }

    #[test]
    fn hostile_svgs_error() {
        assert!(render(&ctx(), b"<svg", &SvgOpts::default()).is_err());
        assert!(render(&ctx(), b"\x1f\x8b\x08\0", &SvgOpts::default()).is_err());
        let huge = br#"<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"/>"#;
        assert_eq!(
            render(&ctx(), huge, &SvgOpts::default()).unwrap_err().code,
            "E-LIMIT-PIXELS"
        );
        let entity = br#"<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>"#;
        assert!(scan(entity).is_err());
    }

    #[test]
    fn text_pixels_differ_from_a_blank_svg() {
        let blank = br#"<svg xmlns="http://www.w3.org/2000/svg" width="220" height="48"/>"#;
        let text = br##"<svg xmlns="http://www.w3.org/2000/svg" width="220" height="48"><text x="4" y="32" font-family="Liberation Sans" font-size="28" fill="#111">Hello Oxibench</text></svg>"##;
        let with = render(&ctx(), text, &SvgOpts::default()).unwrap();
        let without = render(&ctx(), blank, &SvgOpts::default()).unwrap();
        let ink = |r: &Raster| {
            r.frames[0]
                .data
                .chunks(4)
                .filter(|p| p.get(3).copied().unwrap_or(0) > 16)
                .count()
        };
        assert!(ink(&with) > ink(&without));
        assert!(ink(&with) > 20, "text drew {} ink pixels", ink(&with));
    }

    #[test]
    fn vector_keeps_shapes_and_text_outlines() {
        let v = to_vector(&ctx(), SQUARE).unwrap();
        assert!(v.width >= 10.0 && v.height >= 20.0);
        assert!(
            v.items
                .iter()
                .any(|i| matches!(i, oxi_core::ir::VecItem::Path { fill: Some(_), .. }))
        );
        let text = br#"<svg xmlns="http://www.w3.org/2000/svg" width="160" height="32"><text x="2" y="24" font-size="20" font-family="Liberation Sans">Hello Oxibench</text></svg>"#;
        let outlined = to_vector(&ctx(), text).unwrap();
        assert!(
            outlined
                .items
                .iter()
                .any(|i| matches!(i, oxi_core::ir::VecItem::Path { .. })),
            "text should become vector outlines"
        );
        assert!(to_vector(&ctx(), b"<svg").is_err());
    }
}
