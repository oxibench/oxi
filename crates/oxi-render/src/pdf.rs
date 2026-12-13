//! `Pages` to PDF with krilla: real, selectable text in subset embedded fonts,
//! vector paths, images and document metadata.

use crate::fonts::{Face, Fallback, FontBytes, FontDb, SubstitutionLog};
use crate::pixels;
use crate::sanitize;
use crate::text;
use krilla::color::rgb;
use krilla::geom::{PathBuilder, Point, Rect, Size, Transform as KTransform};
use krilla::num::NormalizedF32;
use krilla::page::PageSettings;
use krilla::paint::{
    Fill, FillRule, LinearGradient, Paint as KPaint, SpreadMethod, Stop, Stroke as KStroke,
    StrokeDash,
};
use krilla::surface::Surface;
use krilla::text::{Font, GlyphId, KrillaGlyph};
use krilla::{Data, Document, SerializeSettings};
use oxi_core::ir::{Color, Meta, Pages, Paint, PathSeg, Stroke, Transform, VecItem};
use oxi_core::{Ctx, OxiError, Result};
use std::sync::Arc;

/// Encode pages as PDF bytes.
pub fn encode(ctx: &Ctx, pages: &Pages) -> Result<Vec<u8>> {
    if pages.pages.is_empty() {
        return Err(OxiError::corrupt(
            "E-RENDER-EMPTY",
            "the document has no pages to write",
        ));
    }
    ctx.limits.check_pages(pages.pages.len() as u64)?;
    let settings = SerializeSettings {
        // XMP carries the same metadata as the info dictionary; drop it when stripping.
        xmp_metadata: !ctx.strip_metadata,
        ..SerializeSettings::default()
    };
    let mut doc = Document::new_with(settings);
    let db = FontDb::for_ctx(ctx);
    let mut w = Writer {
        ctx,
        fb: Fallback::new(db.clone()),
        db,
        log: SubstitutionLog::new(),
        fonts: Vec::new(),
    };
    let total = pages.pages.len() as u64;
    for (i, page) in pages.pages.iter().enumerate() {
        ctx.check_cancelled()?;
        let n = i as u64 + 1;
        let content = sanitize::vector(ctx, &page.content).map_err(|e| e.at_page(n))?;
        let settings = PageSettings::from_wh(content.width, content.height).ok_or_else(|| {
            OxiError::corrupt("E-RENDER-SIZE", "page size is not valid").at_page(n)
        })?;
        let mut p = doc.start_page_with(settings);
        let mut surface = p.surface();
        w.items(&mut surface, &content.items);
        surface.finish();
        p.finish();
        ctx.progress(n, total, "page");
    }
    doc.set_metadata(metadata(ctx, &pages.meta));
    doc.finish().map_err(|e| {
        OxiError::internal(format!("the PDF writer failed: {e:?}"))
            .with_hint("report this together with the input")
    })
}

fn metadata(ctx: &Ctx, meta: &Meta) -> krilla::metadata::Metadata {
    let mut m = krilla::metadata::Metadata::new();
    if ctx.strip_metadata {
        return m;
    }
    if let Some(t) = &meta.title {
        m = m.title(t.clone());
    }
    if let Some(a) = &meta.author {
        m = m.authors(vec![a.clone()]);
    }
    if let Some(s) = &meta.subject {
        m = m.description(s.clone());
    }
    if !meta.keywords.is_empty() {
        m = m.keywords(meta.keywords.clone());
    }
    if let Some(l) = &meta.language {
        m = m.language(l.clone());
    }
    // Dates come only from the input, never the clock, so output stays deterministic.
    if let Some(d) = meta.created.as_deref().and_then(parse_date) {
        m = m.creation_date(d);
    }
    m
}

/// Parse an RFC 3339 timestamp such as `2024-05-01T10:20:30Z` or `2024-05-01`.
fn parse_date(s: &str) -> Option<krilla::metadata::DateTime> {
    let s = s.trim();
    let num = |a: usize, b: usize| s.get(a..b).and_then(|v| v.parse::<u16>().ok());
    let year = num(0, 4)?;
    let mut d = krilla::metadata::DateTime::new(year);
    if s.get(4..5) != Some("-") {
        return Some(d);
    }
    let month = num(5, 7).filter(|m| (1..=12).contains(m))?;
    d = d.month(month as u8);
    let Some(day) = num(8, 10).filter(|v| (1..=31).contains(v)) else {
        return Some(d);
    };
    d = d.day(day as u8);
    if !matches!(s.get(10..11), Some("T" | "t" | " ")) {
        return Some(d);
    }
    let (Some(h), Some(mi)) = (num(11, 13), num(14, 16)) else {
        return Some(d);
    };
    if h > 23 || mi > 59 {
        return Some(d);
    }
    d = d.hour(h as u8).minute(mi as u8);
    if let Some(sec) = num(17, 19).filter(|v| *v <= 59) {
        d = d.second(sec as u8);
    }
    // Offset: Z, or ±hh:mm after optional fractional seconds.
    let rest = s.get(19..).unwrap_or("");
    let rest = rest.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    if rest.eq_ignore_ascii_case("z") {
        d = d.utc_offset_hour(0).utc_offset_minute(0);
    } else if let (Some(sign), Some(oh), Some(om)) = (
        rest.get(0..1),
        rest.get(1..3).and_then(|v| v.parse::<i8>().ok()),
        rest.get(4..6).and_then(|v| v.parse::<u8>().ok()),
    ) && (sign == "+" || sign == "-")
        && oh <= 23
        && om <= 59
    {
        d = d
            .utc_offset_hour(if sign == "-" { -oh } else { oh })
            .utc_offset_minute(om);
    }
    Some(d)
}

fn k_transform(t: &Transform) -> KTransform {
    let [a, b, c, d, e, f] = t.0;
    KTransform::from_row(a, b, c, d, e, f)
}

fn norm(v: f32) -> NormalizedF32 {
    NormalizedF32::new(v.clamp(0.0, 1.0)).unwrap_or(NormalizedF32::ONE)
}

fn u8c(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn k_rgb(c: &Color) -> rgb::Color {
    rgb::Color::new(u8c(c.r), u8c(c.g), u8c(c.b))
}

/// A krilla paint and its opacity.
fn k_paint(p: &Paint) -> Option<(KPaint, f32)> {
    match p {
        Paint::Solid(c) => Some((k_rgb(c).into(), c.a)),
        Paint::Linear { from, to, stops } => {
            let stops: Vec<Stop> = stops
                .iter()
                .map(|(o, c)| Stop {
                    offset: norm(*o),
                    color: k_rgb(c).into(),
                    opacity: norm(c.a),
                })
                .collect();
            if stops.is_empty() {
                return None;
            }
            let g = LinearGradient {
                x1: from.0,
                y1: from.1,
                x2: to.0,
                y2: to.1,
                transform: KTransform::identity(),
                spread_method: SpreadMethod::Pad,
                stops,
                anti_alias: false,
            };
            Some((g.into(), 1.0))
        }
    }
}

fn k_fill(p: &Paint) -> Option<Fill> {
    let (paint, opacity) = k_paint(p)?;
    Some(Fill {
        paint,
        opacity: norm(opacity),
        rule: FillRule::NonZero,
    })
}

fn k_stroke(s: &Stroke) -> Option<KStroke> {
    let (paint, opacity) = k_paint(&s.paint)?;
    Some(KStroke {
        paint,
        width: s.width,
        opacity: norm(opacity),
        dash: (!s.dash.is_empty()).then(|| StrokeDash {
            array: s.dash.clone(),
            offset: 0.0,
        }),
        ..KStroke::default()
    })
}

fn k_path(segs: &[PathSeg]) -> Option<krilla::geom::Path> {
    let mut b = PathBuilder::new();
    let mut open = false;
    for seg in segs {
        match *seg {
            PathSeg::MoveTo(x, y) => {
                b.move_to(x, y);
                open = true;
            }
            PathSeg::LineTo(x, y) => {
                if open {
                    b.line_to(x, y);
                } else {
                    b.move_to(x, y);
                    open = true;
                }
            }
            PathSeg::QuadTo(x1, y1, x, y) => {
                if !open {
                    b.move_to(x1, y1);
                    open = true;
                }
                b.quad_to(x1, y1, x, y);
            }
            PathSeg::CubicTo(x1, y1, x2, y2, x, y) => {
                if !open {
                    b.move_to(x1, y1);
                    open = true;
                }
                b.cubic_to(x1, y1, x2, y2, x, y);
            }
            PathSeg::Close => b.close(),
        }
    }
    b.finish()
}

/// Draw one shaped run with its baseline starting at `(x, y)`.
fn draw_run(s: &mut Surface<'_>, run: &text::ShapedRun, font: Font, t: &str, x: f32, y: f32) {
    let glyphs: Vec<KrillaGlyph> = run
        .glyphs
        .iter()
        .map(|g| {
            KrillaGlyph::new(
                GlyphId::new(u32::from(g.id)),
                g.x_advance / run.size,
                g.x_offset / run.size,
                g.y_offset / run.size,
                0.0,
                g.text_range.clone(),
                None,
            )
        })
        .collect();
    s.draw_glyphs(Point::from_xy(x, y), &glyphs, font, t, run.size, false);
}

struct Writer<'a> {
    ctx: &'a Ctx,
    db: Arc<FontDb>,
    fb: Fallback,
    log: SubstitutionLog,
    /// One krilla font per face, so each face is embedded once.
    fonts: Vec<(Arc<Face>, Option<Font>)>,
}

impl Writer<'_> {
    fn font(&mut self, face: &Arc<Face>) -> Option<Font> {
        if let Some((_, f)) = self.fonts.iter().find(|(k, _)| Arc::ptr_eq(k, face)) {
            return f.clone();
        }
        let data: Data = match &face.data {
            FontBytes::Static(s) => Data::from(*s),
            FontBytes::Shared(v) => Data::from(v.clone()),
        };
        let font = Font::new(data, face.index);
        if font.is_none() {
            self.ctx.warn(
                "W-RENDER-FONT",
                format!(
                    "font `{}` could not be embedded; its text is skipped",
                    face.family
                ),
            );
        }
        self.fonts.push((face.clone(), font.clone()));
        font
    }

    fn items(&mut self, s: &mut Surface<'_>, items: &[VecItem]) {
        for item in items {
            self.item(s, item);
        }
    }

    fn item(&mut self, s: &mut Surface<'_>, item: &VecItem) {
        match item {
            VecItem::Path {
                segs,
                fill,
                stroke,
                transform,
            } => {
                let Some(path) = k_path(segs) else {
                    return;
                };
                let fill = fill.as_ref().and_then(k_fill);
                let stroke = stroke.as_ref().and_then(k_stroke);
                if fill.is_none() && stroke.is_none() {
                    return;
                }
                s.push_transform(&k_transform(transform));
                s.set_fill(fill);
                s.set_stroke(stroke);
                s.draw_path(&path);
                s.pop();
            }
            VecItem::Text {
                text: t,
                x,
                y,
                font,
                fill,
                transform,
            } => {
                if t.is_empty() {
                    return;
                }
                let Some(resolved) = self.db.resolve(font) else {
                    return;
                };
                self.log.report(self.ctx, resolved.substitution.as_ref());
                let segments =
                    self.fb
                        .segments(self.ctx, &resolved.face, t, font.weight, font.italic);
                let Some(segments) = segments else {
                    // Every glyph is in the resolved face: one run.
                    let Some(kfont) = self.font(&resolved.face) else {
                        return;
                    };
                    let run = text::shape_with(&resolved.face, t, font.size);
                    if run.size <= 0.0 || run.glyphs.is_empty() {
                        return;
                    }
                    s.push_transform(&k_transform(transform));
                    s.set_fill(k_fill(fill));
                    s.set_stroke(None);
                    draw_run(s, &run, kfont, t, *x, *y);
                    s.pop();
                    return;
                };
                let pieces = text::shape_pieces(t, &segments, font.size);
                s.push_transform(&k_transform(transform));
                s.set_fill(k_fill(fill));
                s.set_stroke(None);
                for p in pieces {
                    let Some(kfont) = self.font(&p.face) else {
                        continue;
                    };
                    let Some(pt) = t.get(p.range.clone()) else {
                        continue;
                    };
                    if p.run.size <= 0.0 || p.run.glyphs.is_empty() {
                        continue;
                    }
                    draw_run(s, &p.run, kfont, pt, *x + p.x, *y);
                }
                s.pop();
            }
            VecItem::Image {
                raster,
                x,
                y,
                w,
                h,
                transform,
            } => {
                let (Some(data), Some(size)) = (pixels::to_rgba8(raster), Size::from_wh(*w, *h))
                else {
                    return;
                };
                let image = krilla::image::Image::from_rgba8(data, raster.width, raster.height);
                let ts = transform.then(Transform::translate(*x, *y));
                s.push_transform(&k_transform(&ts));
                s.draw_image(image, size);
                s.pop();
            }
            VecItem::Group {
                items,
                transform,
                opacity,
                clip,
            } => {
                if items.is_empty() || *opacity <= 0.0 {
                    return;
                }
                let mut pushes = 1;
                s.push_transform(&k_transform(transform));
                if let Some((cx, cy, cw, ch)) = clip {
                    let Some(rect) = Rect::from_xywh(*cx, *cy, *cw, *ch) else {
                        s.pop();
                        return;
                    };
                    let mut b = PathBuilder::new();
                    b.push_rect(rect);
                    if let Some(p) = b.finish() {
                        s.push_clip_path(&p, &FillRule::NonZero);
                        pushes += 1;
                    }
                }
                if *opacity < 1.0 {
                    s.push_opacity(norm(*opacity));
                    pushes += 1;
                }
                self.items(s, items);
                for _ in 0..pushes {
                    s.pop();
                }
            }
        }
    }
}
