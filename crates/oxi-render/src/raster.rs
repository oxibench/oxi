//! `Vector` to `Raster` with tiny-skia.

use crate::fonts::{Fallback, FontDb, SubstitutionLog};
use crate::pixels;
use crate::sanitize;
use crate::text;
use oxi_core::ir::{
    Color, Paint, PathSeg, PixelFormat, Raster, Stroke, Transform, VecItem, Vector,
};
use oxi_core::{Ctx, OxiError, Result};
use std::sync::Arc;
use tiny_skia as sk;

/// How to rasterize.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RasterOptions {
    /// Dots per inch; one point is 1/72 inch.
    pub dpi: f32,
    /// Background painted before the drawing; `None` leaves it transparent.
    pub background: Option<Color>,
}

impl Default for RasterOptions {
    fn default() -> Self {
        Self {
            dpi: 96.0,
            background: Some(Color::WHITE),
        }
    }
}

/// Most dash segments drawn for one path before falling back to a solid stroke.
const MAX_DASHES: f32 = 1.0e6;

/// Pixel size of a drawing at `dpi`. Fails on invalid sizes or DPI.
pub fn pixel_size(width: f32, height: f32, dpi: f32) -> Result<(u32, u32)> {
    sanitize::check_size(width, height)?;
    if !(dpi.is_finite() && dpi > 0.0) {
        return Err(OxiError::usage(
            "E-RENDER-DPI",
            format!("dpi must be a positive number, got {dpi}"),
        ));
    }
    let scale = dpi / 72.0;
    let px = |v: f32| -> Result<u32> {
        let p = (v * scale).ceil();
        if !(p.is_finite() && p >= 1.0 && p <= u32::MAX as f32) {
            return Err(OxiError::limit(
                "pixels",
                format!("{v} points at {dpi} dpi does not fit in an image"),
            ));
        }
        Ok(p as u32)
    };
    Ok((px(width)?, px(height)?))
}

/// Rasterize a drawing into straight-alpha RGBA8. Enforces `ctx.limits` before
/// allocating and reports font substitutions as `W-FONT-SUBSTITUTED`.
pub fn rasterize(ctx: &Ctx, v: &Vector, opts: &RasterOptions) -> Result<Raster> {
    let (w, h) = pixel_size(v.width, v.height, opts.dpi)?;
    ctx.limits.check_pixels(w, h, 1)?;
    let v = sanitize::vector(ctx, v)?;
    let mut pixmap = new_pixmap(w, h)?;
    if let Some(bg) = opts.background.as_ref().and_then(sk_color) {
        pixmap.fill(bg);
    }
    let scale = opts.dpi / 72.0;
    let db = FontDb::for_ctx(ctx);
    let mut r = Renderer {
        ctx,
        fb: Fallback::new(db.clone()),
        db,
        log: SubstitutionLog::new(),
        layers: 1,
        width: w,
        height: h,
    };
    r.items(
        &mut pixmap,
        &v.items,
        sk::Transform::from_scale(scale, scale),
        None,
    )?;
    let mut raster = Raster::still(w, h, PixelFormat::Rgba8, pixmap.take_demultiplied());
    raster.dpi = Some((opts.dpi, opts.dpi));
    Ok(raster)
}

fn new_pixmap(w: u32, h: u32) -> Result<sk::Pixmap> {
    sk::Pixmap::new(w, h).ok_or_else(|| {
        OxiError::limit(
            "pixels",
            format!("a {w} x {h} canvas is too large to allocate"),
        )
    })
}

fn sk_color(c: &Color) -> Option<sk::Color> {
    sk::Color::from_rgba(
        c.r.clamp(0.0, 1.0),
        c.g.clamp(0.0, 1.0),
        c.b.clamp(0.0, 1.0),
        c.a.clamp(0.0, 1.0),
    )
}

fn sk_transform(t: &Transform) -> sk::Transform {
    let [a, b, c, d, e, f] = t.0;
    sk::Transform::from_row(a, b, c, d, e, f)
}

fn sk_paint(p: &Paint) -> Option<sk::Paint<'static>> {
    let shader = match p {
        Paint::Solid(c) => sk::Shader::SolidColor(sk_color(c)?),
        Paint::Linear { from, to, stops } => {
            let stops: Vec<sk::GradientStop> = stops
                .iter()
                .filter_map(|(o, c)| Some(sk::GradientStop::new(*o, sk_color(c)?)))
                .collect();
            sk::LinearGradient::new(
                sk::Point::from_xy(from.0, from.1),
                sk::Point::from_xy(to.0, to.1),
                stops,
                sk::SpreadMode::Pad,
                sk::Transform::identity(),
            )?
        }
    };
    Some(sk::Paint {
        shader,
        anti_alias: true,
        ..sk::Paint::default()
    })
}

/// Build a tiny-skia path. `None` for empty or degenerate paths.
pub(crate) fn sk_path(segs: &[PathSeg]) -> Option<sk::Path> {
    let mut b = sk::PathBuilder::new();
    let mut open = false;
    for seg in segs {
        match *seg {
            PathSeg::MoveTo(x, y) => {
                b.move_to(x, y);
                open = true;
            }
            PathSeg::LineTo(x, y) => {
                if !open {
                    b.move_to(x, y);
                    open = true;
                } else {
                    b.line_to(x, y);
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

/// Rough length of a path in device pixels, used to bound dashing work.
fn device_length(path: &sk::Path, ts: sk::Transform) -> f32 {
    let mut len = 0.0f32;
    let mut last: Option<sk::Point> = None;
    for p in path.points() {
        let mut q = *p;
        ts.map_point(&mut q);
        if let Some(l) = last {
            len += l.distance(q);
        }
        last = Some(q);
    }
    len
}

fn sk_stroke(s: &Stroke, path: &sk::Path, ts: sk::Transform) -> sk::Stroke {
    let mut stroke = sk::Stroke {
        width: s.width,
        ..sk::Stroke::default()
    };
    if !s.dash.is_empty() {
        let (sx, sy) = ts.get_scale();
        let scale = sx.max(sy).max(f32::MIN_POSITIVE);
        let period = s.dash.iter().sum::<f32>() * scale;
        let count = device_length(path, ts) / period.max(f32::MIN_POSITIVE);
        // Sub-pixel or absurdly many dashes look solid anyway and cost a lot.
        if period >= 1.0 && count <= MAX_DASHES {
            stroke.dash = sk::StrokeDash::new(s.dash.clone(), 0.0);
        }
    }
    stroke
}

struct Renderer<'a> {
    ctx: &'a Ctx,
    db: Arc<FontDb>,
    fb: Fallback,
    log: SubstitutionLog,
    /// Canvases alive at once, for the pixel limit.
    layers: u32,
    width: u32,
    height: u32,
}

impl Renderer<'_> {
    fn items(
        &mut self,
        pm: &mut sk::Pixmap,
        items: &[VecItem],
        ts: sk::Transform,
        mask: Option<&sk::Mask>,
    ) -> Result<()> {
        for item in items {
            self.item(pm, item, ts, mask)?;
        }
        Ok(())
    }

    fn item(
        &mut self,
        pm: &mut sk::Pixmap,
        item: &VecItem,
        ts: sk::Transform,
        mask: Option<&sk::Mask>,
    ) -> Result<()> {
        match item {
            VecItem::Path {
                segs,
                fill,
                stroke,
                transform,
            } => {
                let Some(path) = sk_path(segs) else {
                    return Ok(());
                };
                let ts = ts.pre_concat(sk_transform(transform));
                if let Some(paint) = fill.as_ref().and_then(sk_paint) {
                    pm.fill_path(&path, &paint, sk::FillRule::Winding, ts, mask);
                }
                if let Some(s) = stroke
                    && let Some(paint) = sk_paint(&s.paint)
                {
                    let stroke = sk_stroke(s, &path, ts);
                    pm.stroke_path(&path, &paint, &stroke, ts, mask);
                }
            }
            VecItem::Text {
                text: s,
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
                        .segments(self.ctx, &resolved.face, s, font.weight, font.italic)
                    {
                        None => {
                            let run = text::shape_with(&resolved.face, s, font.size);
                            text::run_outline(&resolved.face, &run, *x, *y)
                        }
                        Some(segments) => text::shape_pieces(s, &segments, font.size)
                            .iter()
                            .flat_map(|p| text::run_outline(&p.face, &p.run, *x + p.x, *y))
                            .collect(),
                    };
                if let (Some(path), Some(paint)) = (sk_path(&segs), sk_paint(fill)) {
                    let ts = ts.pre_concat(sk_transform(transform));
                    pm.fill_path(&path, &paint, sk::FillRule::Winding, ts, mask);
                }
            }
            VecItem::Image {
                raster,
                x,
                y,
                w,
                h,
                transform,
            } => {
                let Some(mut data) = pixels::to_rgba8(raster) else {
                    return Ok(());
                };
                pixels::premultiply(&mut data);
                let Some(size) = sk::IntSize::from_wh(raster.width, raster.height) else {
                    return Ok(());
                };
                let Some(img) = sk::Pixmap::from_vec(data, size) else {
                    return Ok(());
                };
                let ts = ts
                    .pre_concat(sk_transform(transform))
                    .pre_translate(*x, *y)
                    .pre_scale(*w / raster.width as f32, *h / raster.height as f32);
                let paint = sk::PixmapPaint {
                    quality: sk::FilterQuality::Bilinear,
                    ..sk::PixmapPaint::default()
                };
                pm.draw_pixmap(0, 0, img.as_ref(), &paint, ts, mask);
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
                let ts = ts.pre_concat(sk_transform(transform));
                let clipped;
                let mask = match clip {
                    Some((cx, cy, cw, ch)) => {
                        let Some(rect) = sk::Rect::from_xywh(*cx, *cy, *cw, *ch) else {
                            // Empty clip: nothing inside is visible.
                            return Ok(());
                        };
                        let rect_path = sk::PathBuilder::from_rect(rect);
                        let m = match mask {
                            Some(parent) => {
                                let mut m = parent.clone();
                                m.intersect_path(&rect_path, sk::FillRule::Winding, true, ts);
                                m
                            }
                            None => {
                                let mut m =
                                    sk::Mask::new(self.width, self.height).ok_or_else(|| {
                                        OxiError::internal("could not allocate a clip mask")
                                    })?;
                                m.fill_path(&rect_path, sk::FillRule::Winding, true, ts);
                                m
                            }
                        };
                        clipped = m;
                        Some(&clipped)
                    }
                    None => mask,
                };
                if *opacity >= 1.0 {
                    self.items(pm, items, ts, mask)?;
                } else {
                    // Opacity applies to the group as a whole: draw it on its own layer.
                    self.layers += 1;
                    self.ctx
                        .limits
                        .check_pixels(self.width, self.height, self.layers)?;
                    let mut layer = new_pixmap(self.width, self.height)?;
                    self.items(&mut layer, items, ts, mask)?;
                    self.layers -= 1;
                    let paint = sk::PixmapPaint {
                        opacity: *opacity,
                        ..sk::PixmapPaint::default()
                    };
                    pm.draw_pixmap(
                        0,
                        0,
                        layer.as_ref(),
                        &paint,
                        sk::Transform::identity(),
                        None,
                    );
                }
            }
        }
        Ok(())
    }
}

/// Crop a raster and cut it to a shape, for pictures drawn inside a non-rectangular
/// outline (a picture-filled ellipse, a rounded picture frame).
///
/// `crop` is the `(left, top, right, bottom)` fraction of the image to cut off
/// (negative values are treated as zero). The remaining image is stretched over
/// a `w` x `h` box (points); `segs` is the outline in that box. Pixels outside
/// the outline become transparent, with anti-aliased edges. The result is
/// straight-alpha RGBA8 at the cropped image's resolution, raised to at least
/// three pixels per point so the edge stays smooth, and within `ctx.limits`.
/// `None` when the raster or the outline is unusable.
pub fn clip_raster(
    ctx: &Ctx,
    r: &Raster,
    crop: [f32; 4],
    segs: &[PathSeg],
    w: f32,
    h: f32,
) -> Option<Raster> {
    if !(w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0) {
        return None;
    }
    let rgba = pixels::to_rgba8(r)?;
    let frac = |v: f32| {
        if v.is_finite() {
            v.clamp(0.0, 1.0)
        } else {
            0.0
        }
    };
    let [l, t, rr, b] = crop.map(frac);
    let (iw, ih) = (r.width as f32, r.height as f32);
    let x0 = (l * iw).floor() as u32;
    let y0 = (t * ih).floor() as u32;
    let x1 = ((1.0 - rr) * iw).ceil().min(iw) as u32;
    let y1 = ((1.0 - b) * ih).ceil().min(ih) as u32;
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let (cw, ch) = (x1 - x0, y1 - y0);
    let mut src = Vec::with_capacity((cw as usize).checked_mul(ch as usize)?.checked_mul(4)?);
    for y in y0..y1 {
        let start = (y as usize * r.width as usize + x0 as usize) * 4;
        src.extend_from_slice(rgba.get(start..start + cw as usize * 4)?);
    }
    pixels::premultiply(&mut src);
    let src = sk::Pixmap::from_vec(src, sk::IntSize::from_wh(cw, ch)?)?;
    // Output size: the image's own pixels, at least 3 per point (so the edge stays
    // smooth when drawn smaller), at most 4096 a side.
    const MAX_SIDE: f32 = 4096.0;
    let tw = (cw as f32).max((w * 3.0).ceil()).clamp(1.0, MAX_SIDE) as u32;
    let th = (ch as f32).max((h * 3.0).ceil()).clamp(1.0, MAX_SIDE) as u32;
    ctx.limits.check_pixels(tw, th, 1).ok()?;
    let (sx, sy) = (tw as f32 / w, th as f32 / h);
    let scaled: Vec<PathSeg> = segs
        .iter()
        .map(|s| match *s {
            PathSeg::MoveTo(x, y) => PathSeg::MoveTo(x * sx, y * sy),
            PathSeg::LineTo(x, y) => PathSeg::LineTo(x * sx, y * sy),
            PathSeg::QuadTo(a, b, x, y) => PathSeg::QuadTo(a * sx, b * sy, x * sx, y * sy),
            PathSeg::CubicTo(a, b, c, d, x, y) => {
                PathSeg::CubicTo(a * sx, b * sy, c * sx, d * sy, x * sx, y * sy)
            }
            PathSeg::Close => PathSeg::Close,
        })
        .collect();
    let path = sk_path(&scaled)?;
    let mut pm = sk::Pixmap::new(tw, th)?;
    let paint = sk::Paint {
        shader: sk::Pattern::new(
            src.as_ref(),
            sk::SpreadMode::Pad,
            sk::FilterQuality::Bilinear,
            1.0,
            sk::Transform::from_scale(tw as f32 / cw as f32, th as f32 / ch as f32),
        ),
        anti_alias: true,
        ..sk::Paint::default()
    };
    pm.fill_path(
        &path,
        &paint,
        sk::FillRule::Winding,
        sk::Transform::identity(),
        None,
    );
    let mut out = pm.take();
    // Back to straight alpha.
    for px in out.as_chunks_mut::<4>().0 {
        let a = px[3];
        if a > 0 && a < 255 {
            for c in px.iter_mut().take(3) {
                *c = ((u16::from(*c) * 255 + u16::from(a) / 2) / u16::from(a)).min(255) as u8;
            }
        }
    }
    Some(Raster::still(tw, th, PixelFormat::Rgba8, out))
}
