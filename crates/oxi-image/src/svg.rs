//! SVG to raster with `resvg`. Every external-resource path is closed: no
//! file or network access, no system fonts, and embedded raster images are
//! checked against the pixel limit before resvg may decode them.

use crate::header::HeaderInfo;
use oxi_core::format::SVG;
use oxi_core::ir::{ColorSpace, Frame, PixelFormat, Raster};
use oxi_core::{Ctx, Limits, OxiError, Result, ToolOptions};
use resvg::{tiny_skia, usvg};
use std::sync::Arc;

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

/// Parse an SVG with every external path disabled.
fn parse(ctx: &Ctx, data: &[u8], dpi: f32) -> Result<usvg::Tree> {
    reject_compressed(data)?;
    let opt = usvg::Options {
        resources_dir: None,
        dpi,
        max_depth: ctx.limits.max_depth,
        ..usvg::Options::default()
    };
    let limits: Limits = ctx.limits.clone();
    let resolvers = usvg::Resolvers {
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
    if has_text(data) {
        ctx.warn(
            "W-IMAGE-SVG-TEXT",
            "SVG text is not rendered: this build loads no fonts for SVG",
        );
    }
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

fn has_text(data: &[u8]) -> bool {
    std::str::from_utf8(data)
        .map(|s| s.contains("<text") || s.contains(":text"))
        .unwrap_or(false)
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
}
