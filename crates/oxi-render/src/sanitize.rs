//! Validation of `Vector` input before any backend touches it.
//!
//! Every renderer (raster, PDF, SVG) runs this first, so backends can assume
//! finite coordinates, sane sizes, bounded nesting and well-formed images.

use oxi_core::ir::{Color, Paint, PathSeg, Raster, Stroke, Transform, VecItem, Vector};
use oxi_core::{Ctx, OxiError, Result};

/// Largest coordinate magnitude accepted, in points (about 3.5 km).
pub const MAX_COORD: f32 = 1.0e7;
/// Largest page or drawing side, in points (about 5 m, the PDF 2.0 limit).
pub const MAX_PAGE_SIDE: f32 = 14_400.0;

fn ok(v: f32) -> bool {
    v.is_finite() && v.abs() <= MAX_COORD
}

fn ok_transform(t: &Transform) -> bool {
    t.0.iter().all(|v| ok(*v))
}

fn clean_color(c: &Color) -> Option<Color> {
    let ch = |v: f32| v.is_finite().then(|| v.clamp(0.0, 1.0));
    Some(Color {
        r: ch(c.r)?,
        g: ch(c.g)?,
        b: ch(c.b)?,
        a: ch(c.a)?,
    })
}

fn clean_paint(p: &Paint) -> Option<Paint> {
    match p {
        Paint::Solid(c) => clean_color(c).map(Paint::Solid),
        Paint::Linear { from, to, stops } => {
            if !(ok(from.0) && ok(from.1) && ok(to.0) && ok(to.1)) {
                return None;
            }
            let mut clean: Vec<(f32, Color)> = stops
                .iter()
                .filter(|(o, _)| o.is_finite())
                .filter_map(|(o, c)| Some((o.clamp(0.0, 1.0), clean_color(c)?)))
                .collect();
            if clean.is_empty() {
                return None;
            }
            clean.sort_by(|a, b| a.0.total_cmp(&b.0));
            if clean.len() == 1 || from == to {
                let last = clean.last().map(|(_, c)| *c)?;
                return Some(Paint::Solid(last));
            }
            Some(Paint::Linear {
                from: *from,
                to: *to,
                stops: clean,
            })
        }
    }
}

fn clean_stroke(s: &Stroke) -> Option<Stroke> {
    if !(s.width.is_finite() && s.width > 0.0 && s.width <= MAX_COORD) {
        return None;
    }
    let paint = clean_paint(&s.paint)?;
    let mut dash: Vec<f32> = s.dash.clone();
    if dash.iter().any(|d| !d.is_finite() || *d < 0.0) || dash.iter().sum::<f32>() <= 0.0 {
        dash.clear();
    }
    if dash.len() % 2 == 1 {
        // SVG and PDF semantics: an odd list repeats to make it even.
        dash.extend_from_within(..);
    }
    Some(Stroke {
        paint,
        width: s.width,
        dash,
    })
}

fn ok_seg(s: &PathSeg) -> bool {
    match *s {
        PathSeg::MoveTo(x, y) | PathSeg::LineTo(x, y) => ok(x) && ok(y),
        PathSeg::QuadTo(a, b, c, d) => [a, b, c, d].iter().all(|v| ok(*v)),
        PathSeg::CubicTo(a, b, c, d, e, f) => [a, b, c, d, e, f].iter().all(|v| ok(*v)),
        PathSeg::Close => true,
    }
}

/// Whether a raster's first frame has the expected length.
pub fn raster_ok(r: &Raster) -> bool {
    r.width > 0
        && r.height > 0
        && r.frames
            .first()
            .is_some_and(|f| f.data.len() == r.frame_len())
}

struct Cleaner<'a> {
    ctx: &'a Ctx,
    dropped: u64,
}

impl Cleaner<'_> {
    fn items(&mut self, items: &[VecItem], depth: u32) -> Result<Vec<VecItem>> {
        self.ctx.limits.check_depth(depth)?;
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            match self.item(item, depth)? {
                Some(i) => out.push(i),
                None => self.dropped += 1,
            }
        }
        Ok(out)
    }

    fn item(&mut self, item: &VecItem, depth: u32) -> Result<Option<VecItem>> {
        Ok(match item {
            VecItem::Path {
                segs,
                fill,
                stroke,
                transform,
            } => {
                if !ok_transform(transform) || !segs.iter().all(ok_seg) {
                    return Ok(None);
                }
                let fill = match fill {
                    Some(p) => clean_paint(p),
                    None => None,
                };
                let stroke = stroke.as_ref().and_then(clean_stroke);
                if fill.is_none() && stroke.is_none() {
                    return Ok(None);
                }
                Some(VecItem::Path {
                    segs: segs.clone(),
                    fill,
                    stroke,
                    transform: *transform,
                })
            }
            VecItem::Text {
                text,
                x,
                y,
                font,
                fill,
                transform,
            } => {
                if !(ok(*x) && ok(*y) && ok_transform(transform))
                    || !(font.size.is_finite() && font.size > 0.0 && font.size <= 10_000.0)
                {
                    return Ok(None);
                }
                let Some(fill) = clean_paint(fill) else {
                    return Ok(None);
                };
                Some(VecItem::Text {
                    text: text.clone(),
                    x: *x,
                    y: *y,
                    font: font.clone(),
                    fill,
                    transform: *transform,
                })
            }
            VecItem::Image {
                raster,
                x,
                y,
                w,
                h,
                transform,
            } => {
                if !([*x, *y, *w, *h].iter().all(|v| ok(*v)) && ok_transform(transform))
                    || *w <= 0.0
                    || *h <= 0.0
                    || !raster_ok(raster)
                {
                    return Ok(None);
                }
                Some(item.clone())
            }
            VecItem::Group {
                items,
                transform,
                opacity,
                clip,
            } => {
                if !ok_transform(transform) || !opacity.is_finite() {
                    return Ok(None);
                }
                if let Some((cx, cy, cw, ch)) = clip
                    && !([*cx, *cy, *cw, *ch].iter().all(|v| ok(*v)))
                {
                    return Ok(None);
                }
                let opacity = opacity.clamp(0.0, 1.0);
                let items = self.items(items, depth + 1)?;
                if items.is_empty() || opacity <= 0.0 {
                    return Ok(Some(VecItem::Group {
                        items: Vec::new(),
                        transform: *transform,
                        opacity,
                        clip: *clip,
                    }));
                }
                Some(VecItem::Group {
                    items,
                    transform: *transform,
                    opacity,
                    clip: clip.map(|(x, y, w, h)| (x, y, w.max(0.0), h.max(0.0))),
                })
            }
        })
    }
}

/// Check the drawing size: finite, positive and at most [`MAX_PAGE_SIDE`].
pub fn check_size(width: f32, height: f32) -> Result<()> {
    if !(width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0) {
        return Err(OxiError::corrupt(
            "E-RENDER-SIZE",
            format!("drawing size {width} x {height} points is empty or not a number"),
        )
        .with_hint("width and height must be positive"));
    }
    if width > MAX_PAGE_SIDE || height > MAX_PAGE_SIDE {
        return Err(OxiError::corrupt(
            "E-RENDER-SIZE",
            format!(
                "drawing size {width} x {height} points exceeds the {MAX_PAGE_SIDE}-point limit"
            ),
        ));
    }
    Ok(())
}

/// Validate a drawing: check its size, drop items with non-finite or absurd
/// values (warning `W-RENDER-INVALID-ITEM`) and enforce the depth limit.
pub fn vector(ctx: &Ctx, v: &Vector) -> Result<Vector> {
    check_size(v.width, v.height)?;
    let mut c = Cleaner { ctx, dropped: 0 };
    let items = c.items(&v.items, 0)?;
    if c.dropped > 0 {
        ctx.warn(
            "W-RENDER-INVALID-ITEM",
            format!(
                "skipped {} drawing item(s) with invalid coordinates, sizes, paints or images",
                c.dropped
            ),
        );
    }
    Ok(Vector {
        width: v.width,
        height: v.height,
        items,
    })
}
