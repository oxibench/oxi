//! `Vector` to SVG. Text is written as glyph outlines (so it looks the same
//! everywhere) with the original string in `aria-label`; images are embedded
//! as PNG data URIs. Ids are sequential, so output is deterministic.

use crate::fonts::{Fallback, FontDb, SubstitutionLog};
use crate::pixels;
use crate::sanitize;
use crate::text;
use base64::Engine as _;
use oxi_core::ir::{Color, Paint, PathSeg, Raster, Stroke, Transform, VecItem, Vector};
use oxi_core::{Ctx, OxiError, Result};
use std::fmt::Write as _;
use std::sync::Arc;

/// Encode a drawing as an SVG document.
pub fn encode(ctx: &Ctx, v: &Vector) -> Result<String> {
    let v = sanitize::vector(ctx, v)?;
    let db = FontDb::for_ctx(ctx);
    let mut w = SvgWriter {
        ctx,
        fb: Fallback::new(db.clone()),
        db,
        log: SubstitutionLog::new(),
        defs: String::new(),
        body: String::new(),
        next_id: 0,
    };
    w.items(&v.items, 1)?;
    let mut out = String::with_capacity(w.body.len() + w.defs.len() + 256);
    let _ = write!(
        out,
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" version=\"1.1\" width=\"{}pt\" height=\"{}pt\" viewBox=\"0 0 {} {}\">\n",
        num(v.width),
        num(v.height),
        num(v.width),
        num(v.height)
    );
    if !w.defs.is_empty() {
        out.push_str("<defs>\n");
        out.push_str(&w.defs);
        out.push_str("</defs>\n");
    }
    out.push_str(&w.body);
    out.push_str("</svg>\n");
    Ok(out)
}

/// A number with at most four decimals and no trailing zeros.
fn num(v: f32) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    let mut s = format!("{:.4}", v);
    if s.contains('.') {
        while s.ends_with('0') {
            s.pop();
        }
        if s.ends_with('.') {
            s.pop();
        }
    }
    if s == "-0" { "0".into() } else { s }
}

fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Characters XML 1.0 forbids.
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            '\u{FFFE}' | '\u{FFFF}' => {}
            c => out.push(c),
        }
    }
    out
}

fn rgb(c: &Color) -> String {
    let u = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}", u(c.r), u(c.g), u(c.b))
}

fn path_data(segs: &[PathSeg]) -> String {
    let mut d = String::new();
    for seg in segs {
        if !d.is_empty() {
            d.push(' ');
        }
        let _ = match *seg {
            PathSeg::MoveTo(x, y) => write!(d, "M{} {}", num(x), num(y)),
            PathSeg::LineTo(x, y) => write!(d, "L{} {}", num(x), num(y)),
            PathSeg::QuadTo(a, b, x, y) => {
                write!(d, "Q{} {} {} {}", num(a), num(b), num(x), num(y))
            }
            PathSeg::CubicTo(a, b, c, e, x, y) => write!(
                d,
                "C{} {} {} {} {} {}",
                num(a),
                num(b),
                num(c),
                num(e),
                num(x),
                num(y)
            ),
            PathSeg::Close => write!(d, "Z"),
        };
    }
    d
}

fn transform_attr(t: &Transform) -> String {
    if *t == Transform::IDENTITY {
        return String::new();
    }
    let [a, b, c, d, e, f] = t.0;
    format!(
        " transform=\"matrix({} {} {} {} {} {})\"",
        num(a),
        num(b),
        num(c),
        num(d),
        num(e),
        num(f)
    )
}

fn png_data_uri(r: &Raster) -> Option<String> {
    let rgba = pixels::to_rgba8(r)?;
    let mut buf = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut buf, r.width, r.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().ok()?;
        writer.write_image_data(&rgba).ok()?;
        writer.finish().ok()?;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(buf)
    ))
}

struct SvgWriter<'a> {
    ctx: &'a Ctx,
    db: Arc<FontDb>,
    fb: Fallback,
    log: SubstitutionLog,
    defs: String,
    body: String,
    next_id: u64,
}

impl SvgWriter<'_> {
    fn id(&mut self, prefix: &str) -> String {
        self.next_id += 1;
        format!("{prefix}{}", self.next_id)
    }

    /// `fill="..."`-style attributes for a paint.
    fn paint_attrs(&mut self, attr: &str, p: &Paint) -> String {
        match p {
            Paint::Solid(c) => {
                let mut s = format!(" {attr}=\"{}\"", rgb(c));
                if c.a < 1.0 {
                    let _ = write!(s, " {attr}-opacity=\"{}\"", num(c.a));
                }
                s
            }
            Paint::Linear { from, to, stops } => {
                let id = self.id("g");
                let _ = writeln!(
                    self.defs,
                    "<linearGradient id=\"{id}\" gradientUnits=\"userSpaceOnUse\" x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\">",
                    num(from.0),
                    num(from.1),
                    num(to.0),
                    num(to.1)
                );
                for (o, c) in stops {
                    let _ = writeln!(
                        self.defs,
                        "<stop offset=\"{}\" stop-color=\"{}\" stop-opacity=\"{}\"/>",
                        num(*o),
                        rgb(c),
                        num(c.a)
                    );
                }
                self.defs.push_str("</linearGradient>\n");
                format!(" {attr}=\"url(#{id})\"")
            }
        }
    }

    fn stroke_attrs(&mut self, s: &Stroke) -> String {
        let mut a = self.paint_attrs("stroke", &s.paint);
        let _ = write!(a, " stroke-width=\"{}\"", num(s.width));
        if !s.dash.is_empty() {
            let dash: Vec<String> = s.dash.iter().map(|d| num(*d)).collect();
            let _ = write!(a, " stroke-dasharray=\"{}\"", dash.join(" "));
        }
        a
    }

    fn items(&mut self, items: &[VecItem], indent: usize) -> Result<()> {
        for item in items {
            self.item(item, indent)?;
        }
        Ok(())
    }

    fn item(&mut self, item: &VecItem, indent: usize) -> Result<()> {
        let pad = " ".repeat(indent.min(64));
        match item {
            VecItem::Path {
                segs,
                fill,
                stroke,
                transform,
            } => {
                if segs.is_empty() {
                    return Ok(());
                }
                let fill = match fill {
                    Some(p) => self.paint_attrs("fill", p),
                    None => " fill=\"none\"".into(),
                };
                let stroke = stroke
                    .as_ref()
                    .map(|s| self.stroke_attrs(s))
                    .unwrap_or_default();
                let _ = writeln!(
                    self.body,
                    "{pad}<path d=\"{}\"{fill}{stroke}{}/>",
                    path_data(segs),
                    transform_attr(transform)
                );
            }
            VecItem::Text {
                text: t,
                x,
                y,
                font,
                fill,
                transform,
            } => {
                let Some(resolved) = self.db.resolve(font) else {
                    return Ok(());
                };
                self.log.report(self.ctx, resolved.substitution.as_ref());
                let segs =
                    match self
                        .fb
                        .segments(self.ctx, &resolved.face, t, font.weight, font.italic)
                    {
                        None => {
                            let run = text::shape_with(&resolved.face, t, font.size);
                            text::run_outline(&resolved.face, &run, *x, *y)
                        }
                        Some(segments) => text::shape_pieces(t, &segments, font.size)
                            .iter()
                            .flat_map(|p| text::run_outline(&p.face, &p.run, *x + p.x, *y))
                            .collect(),
                    };
                let fill = self.paint_attrs("fill", fill);
                let _ = writeln!(
                    self.body,
                    "{pad}<path role=\"img\" aria-label=\"{}\" data-font=\"{}\" d=\"{}\"{fill}{}/>",
                    escape(t),
                    escape(&resolved.face.family),
                    path_data(&segs),
                    transform_attr(transform)
                );
            }
            VecItem::Image {
                raster,
                x,
                y,
                w,
                h,
                transform,
            } => {
                let Some(uri) = png_data_uri(raster) else {
                    self.ctx.warn(
                        "W-RENDER-IMAGE",
                        "an image could not be encoded and was skipped",
                    );
                    return Ok(());
                };
                let _ = writeln!(
                    self.body,
                    "{pad}<image x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\" href=\"{uri}\"{}/>",
                    num(*x),
                    num(*y),
                    num(*w),
                    num(*h),
                    transform_attr(transform)
                );
            }
            VecItem::Group {
                items,
                transform,
                opacity,
                clip,
            } => {
                self.ctx.check_cancelled()?;
                if items.is_empty() || *opacity <= 0.0 {
                    return Ok(());
                }
                let mut attrs = transform_attr(transform);
                if *opacity < 1.0 {
                    let _ = write!(attrs, " opacity=\"{}\"", num(*opacity));
                }
                if let Some((cx, cy, cw, ch)) = clip {
                    let id = self.id("c");
                    let _ = writeln!(
                        self.defs,
                        "<clipPath id=\"{id}\"><rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\"/></clipPath>",
                        num(*cx),
                        num(*cy),
                        num(*cw),
                        num(*ch)
                    );
                    // The clip must not move with the group's own transform twice:
                    // put it on an inner group that shares the transformed space.
                    let _ = writeln!(self.body, "{pad}<g{attrs}>");
                    let _ = writeln!(self.body, "{pad} <g clip-path=\"url(#{id})\">");
                    self.items(items, indent + 2)?;
                    let _ = writeln!(self.body, "{pad} </g>");
                    let _ = writeln!(self.body, "{pad}</g>");
                } else {
                    let _ = writeln!(self.body, "{pad}<g{attrs}>");
                    self.items(items, indent + 1)?;
                    let _ = writeln!(self.body, "{pad}</g>");
                }
            }
        }
        if self.body.len() > (1 << 30) {
            return Err(OxiError::limit(
                "output",
                "the SVG would be larger than 1 GiB",
            ));
        }
        Ok(())
    }
}
