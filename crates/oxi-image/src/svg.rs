//! SVG: header and security scanning (always built), and rendering with
//! `resvg` behind the `svg` feature (`svgrender.rs`). Every external-resource
//! path is closed: no file or network access, no system fonts, and embedded
//! raster images are checked against the pixel limit before resvg may decode them.

use crate::header::HeaderInfo;
use oxi_core::format::SVG;
use oxi_core::{OxiError, Result, ToolOptions};

#[cfg(all(feature = "svg", test))]
use crate::svgrender::to_vector;
#[cfg(feature = "svg")]
pub(crate) use crate::svgrender::{DecodeSvgVector, render};
#[cfg(all(feature = "svg", test))]
use oxi_core::Ctx;
#[cfg(all(feature = "svg", test))]
use oxi_core::ir::Raster;
#[cfg(all(feature = "svg", test))]
use std::sync::Arc;

/// SVG rendering options.
#[derive(ToolOptions, Debug, Default)]
#[cfg_attr(not(feature = "svg"), allow(dead_code))]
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

pub(crate) fn svg_err(e: impl std::fmt::Display) -> OxiError {
    crate::util::corrupt(SVG, e)
}

pub(crate) fn reject_compressed(data: &[u8]) -> Result<()> {
    if data.starts_with(&[0x1F, 0x8B]) {
        return Err(OxiError::unsupported(
            "E-IMAGE-SVGZ",
            "compressed SVG (svgz) is not decoded, to avoid decompression bombs",
        )
        .with_hint("decompress it first, for example with `archive.extract`"));
    }
    Ok(())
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

#[cfg(all(test, feature = "svg"))]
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
