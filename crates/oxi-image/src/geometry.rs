//! Pixel geometry: resampling with `fast_image_resize`, cropping, rotation,
//! flips and compositing onto a canvas.

use crate::raster::{self, frame_len, validate, with_frames};
use fast_image_resize as fr;
use oxi_core::ir::{Frame, PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};

/// Resampling filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Filter {
    Nearest,
    Bilinear,
    Bicubic,
    Mitchell,
    Lanczos3,
}

impl Filter {
    pub fn parse(s: &str) -> Filter {
        match s {
            "nearest" => Filter::Nearest,
            "bilinear" => Filter::Bilinear,
            "bicubic" => Filter::Bicubic,
            "mitchell" => Filter::Mitchell,
            _ => Filter::Lanczos3,
        }
    }

    fn alg(self) -> fr::ResizeAlg {
        use fr::{FilterType as F, ResizeAlg as A};
        match self {
            Filter::Nearest => A::Nearest,
            Filter::Bilinear => A::Convolution(F::Bilinear),
            Filter::Bicubic => A::Convolution(F::CatmullRom),
            Filter::Mitchell => A::Convolution(F::Mitchell),
            Filter::Lanczos3 => A::Convolution(F::Lanczos3),
        }
    }
}

fn pixel_type(f: PixelFormat) -> fr::PixelType {
    use fr::PixelType as P;
    match f {
        PixelFormat::L8 => P::U8,
        PixelFormat::La8 => P::U8x2,
        PixelFormat::Rgb8 => P::U8x3,
        PixelFormat::Rgba8 => P::U8x4,
        PixelFormat::L16 => P::U16,
        PixelFormat::La16 => P::U16x2,
        PixelFormat::Rgb16 => P::U16x3,
        PixelFormat::Rgba16 => P::U16x4,
        PixelFormat::RgbF32 => P::F32x3,
        PixelFormat::RgbaF32 => P::F32x4,
    }
}

fn resize_err(e: impl std::fmt::Display) -> OxiError {
    OxiError::internal(format!("resampling failed: {e}"))
}

/// Resample every frame to exactly `w` x `h`.
pub(crate) fn resize(ctx: &Ctx, r: &Raster, w: u32, h: u32, filter: Filter) -> Result<Raster> {
    validate(r)?;
    if w == 0 || h == 0 {
        return Err(OxiError::usage(
            "E-IMAGE-SIZE",
            "the target size must be at least 1x1",
        ));
    }
    ctx.limits.check_pixels(w, h, raster::frame_count(r))?;
    if (w, h) == (r.width, r.height) {
        return Ok(r.clone());
    }
    let pt = pixel_type(r.format);
    let mut resizer = fr::Resizer::new();
    let options = fr::ResizeOptions::new()
        .resize_alg(filter.alg())
        .use_alpha(true);
    let total = r.frames.len() as u64;
    let mut frames = Vec::with_capacity(r.frames.len());
    for (i, f) in r.frames.iter().enumerate() {
        ctx.check_cancelled()?;
        // Work on 8-bit-aligned copies: fast_image_resize needs aligned u16/f32 data.
        let src = fr::images::Image::from_vec_u8(r.width, r.height, f.data.clone(), pt)
            .map_err(resize_err)?;
        let mut dst = fr::images::Image::new(w, h, pt);
        resizer
            .resize(&src, &mut dst, &options)
            .map_err(resize_err)?;
        frames.push(Frame {
            data: dst.into_vec(),
            delay_ms: f.delay_ms,
        });
        ctx.progress(i as u64 + 1, total, "frame");
    }
    let mut out = with_frames(r, w, h, r.format, frames);
    // Keep the physical size: scale the DPI with the pixels.
    out.dpi = r.dpi.map(|(x, y)| {
        (
            x * w as f32 / r.width as f32,
            y * h as f32 / r.height as f32,
        )
    });
    Ok(out)
}

/// The largest size with `r`'s aspect ratio that fits in `max_w` x `max_h`.
pub(crate) fn fit_within(w: u32, h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
    let s = (f64::from(max_w) / f64::from(w)).min(f64::from(max_h) / f64::from(h));
    let nw = (f64::from(w) * s).round().clamp(1.0, f64::from(max_w));
    let nh = (f64::from(h) * s).round().clamp(1.0, f64::from(max_h));
    (nw as u32, nh as u32)
}

/// Crop every frame to the rectangle `(x, y, w, h)`.
pub(crate) fn crop(ctx: &Ctx, r: &Raster, x: u32, y: u32, w: u32, h: u32) -> Result<Raster> {
    validate(r)?;
    let fits = w > 0
        && h > 0
        && x.checked_add(w).is_some_and(|e| e <= r.width)
        && y.checked_add(h).is_some_and(|e| e <= r.height);
    if !fits {
        return Err(OxiError::usage(
            "E-IMAGE-CROP-BOUNDS",
            format!(
                "crop {w}x{h}+{x}+{y} does not fit inside the {}x{} image",
                r.width, r.height
            ),
        )
        .with_hint("coordinates are in displayed (EXIF-oriented) pixels"));
    }
    let bpp = r.format.bytes_per_pixel();
    let src_stride = r.width as usize * bpp;
    let row = w as usize * bpp;
    let total = r.frames.len() as u64;
    let mut frames = Vec::with_capacity(r.frames.len());
    for (i, f) in r.frames.iter().enumerate() {
        ctx.check_cancelled()?;
        let mut out = Vec::with_capacity(frame_len(w, h, r.format)?);
        for yy in y as usize..(y + h) as usize {
            let start = yy * src_stride + x as usize * bpp;
            let src = f
                .data
                .get(start..start + row)
                .ok_or_else(|| OxiError::internal("crop out of range"))?;
            out.extend_from_slice(src);
        }
        frames.push(Frame {
            data: out,
            delay_ms: f.delay_ms,
        });
        ctx.progress(i as u64 + 1, total, "frame");
    }
    Ok(with_frames(r, w, h, r.format, frames))
}

/// Rotate by a multiple of 90 degrees clockwise (exact, lossless).
pub(crate) fn rotate_quarter(ctx: &Ctx, r: &Raster, quarters: u32) -> Result<Raster> {
    let q = quarters % 4;
    if q == 0 {
        return Ok(r.clone());
    }
    let mut out = raster::map_frames(ctx, r, |img| {
        Ok(match q {
            1 => img.rotate90(),
            2 => img.rotate180(),
            _ => img.rotate270(),
        })
    })?;
    out.format = r.format;
    if q % 2 == 1 {
        out.dpi = r.dpi.map(|(x, y)| (y, x));
    }
    Ok(out)
}

/// Mirror horizontally and/or vertically.
pub(crate) fn flip(ctx: &Ctx, r: &Raster, horizontal: bool, vertical: bool) -> Result<Raster> {
    let mut out = raster::map_frames(ctx, r, |img| {
        let img = if horizontal { img.fliph() } else { img };
        Ok(if vertical { img.flipv() } else { img })
    })?;
    out.format = r.format;
    Ok(out)
}

/// Rotate by an arbitrary angle (degrees, clockwise) with bilinear sampling.
/// Uncovered areas take `bg`. With `expand`, the canvas grows to hold the
/// whole rotated image.
pub(crate) fn rotate_any(
    ctx: &Ctx,
    r: &Raster,
    degrees: f64,
    bg: [u8; 4],
    expand: bool,
) -> Result<Raster> {
    validate(r)?;
    let rad = degrees.to_radians();
    let (sin, cos) = rad.sin_cos();
    let (w, h) = (f64::from(r.width), f64::from(r.height));
    let (nw, nh) = if expand {
        let nw = (w * cos.abs() + h * sin.abs() - 1e-6).ceil().max(1.0);
        let nh = (w * sin.abs() + h * cos.abs() - 1e-6).ceil().max(1.0);
        (nw, nh)
    } else {
        (w, h)
    };
    if nw > f64::from(u32::MAX) || nh > f64::from(u32::MAX) {
        return Err(OxiError::limit("pixels", "rotated image is too large"));
    }
    let (ow, oh) = (nw as u32, nh as u32);
    ctx.limits.check_pixels(ow, oh, raster::frame_count(r))?;

    // Work in premultiplied linear-free RGBA f32 (straight sRGB values).
    let deep = raster::is_deep(r.format);
    let keep_alpha = r.format.has_alpha() || bg[3] < 255;
    let out_format = {
        let base = if deep {
            raster::to_16bit(r.format)
        } else {
            raster::to_8bit(r.format)
        };
        if keep_alpha {
            raster::with_alpha(base)
        } else {
            base
        }
    };
    let bgf = [
        f32::from(bg[0]) / 255.0 * f32::from(bg[3]) / 255.0,
        f32::from(bg[1]) / 255.0 * f32::from(bg[3]) / 255.0,
        f32::from(bg[2]) / 255.0 * f32::from(bg[3]) / 255.0,
        f32::from(bg[3]) / 255.0,
    ];
    let (cx, cy) = (w / 2.0, h / 2.0);
    let (ncx, ncy) = (nw / 2.0, nh / 2.0);
    let total = r.frames.len() as u64;
    let mut frames = Vec::with_capacity(r.frames.len());
    for (i, f) in r.frames.iter().enumerate() {
        ctx.check_cancelled()?;
        let src = raster::to_dynamic(r.width, r.height, r.format, &f.data)?.to_rgba32f();
        let sw = r.width as usize;
        let sh = r.height as usize;
        let px = src.as_raw();
        let fetch = |x: i64, y: i64| -> [f32; 4] {
            if x < 0 || y < 0 || x as usize >= sw || y as usize >= sh {
                return bgf;
            }
            let at = (y as usize * sw + x as usize) * 4;
            match px.get(at..at + 4) {
                Some(p) => [p[0] * p[3], p[1] * p[3], p[2] * p[3], p[3]],
                None => bgf,
            }
        };
        let mut out = image::Rgba32FImage::new(ow, oh);
        for (dx, dy, pixel) in out.enumerate_pixels_mut() {
            let px_ = f64::from(dx) + 0.5 - ncx;
            let py_ = f64::from(dy) + 0.5 - ncy;
            // Inverse rotation (clockwise positive in image coordinates).
            let sx = px_ * cos + py_ * sin + cx - 0.5;
            let sy = -px_ * sin + py_ * cos + cy - 0.5;
            let x0 = sx.floor();
            let y0 = sy.floor();
            let fx = (sx - x0) as f32;
            let fy = (sy - y0) as f32;
            let (x0, y0) = (x0 as i64, y0 as i64);
            let a = fetch(x0, y0);
            let b = fetch(x0 + 1, y0);
            let c = fetch(x0, y0 + 1);
            let d = fetch(x0 + 1, y0 + 1);
            let mut v = [0f32; 4];
            for k in 0..4 {
                let top = a[k] + (b[k] - a[k]) * fx;
                let bot = c[k] + (d[k] - c[k]) * fx;
                v[k] = top + (bot - top) * fy;
            }
            let alpha = v[3];
            *pixel = if alpha > 1e-6 {
                image::Rgba([v[0] / alpha, v[1] / alpha, v[2] / alpha, alpha])
            } else {
                image::Rgba([0.0, 0.0, 0.0, 0.0])
            };
        }
        let img = raster::convert_dynamic(&image::DynamicImage::ImageRgba32F(out), out_format);
        let (_, data) = raster::from_dynamic(img);
        frames.push(Frame {
            data,
            delay_ms: f.delay_ms,
        });
        ctx.progress(i as u64 + 1, total, "frame");
    }
    Ok(with_frames(r, ow, oh, out_format, frames))
}

/// An RGBA8 canvas filled with `bg`.
pub(crate) fn canvas(ctx: &Ctx, w: u32, h: u32, bg: [u8; 4]) -> Result<Vec<u8>> {
    let mut v = raster::alloc(ctx, w, h, 1, PixelFormat::Rgba8)?;
    for p in v.as_chunks_mut::<4>().0 {
        p.copy_from_slice(&bg);
    }
    Ok(v)
}

/// Alpha-composite an RGBA8 image onto an RGBA8 canvas at `(x, y)`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn blit(
    dst: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    src: &[u8],
    src_w: u32,
    src_h: u32,
    x: u32,
    y: u32,
) {
    for sy in 0..src_h {
        let dy = y.saturating_add(sy);
        if dy >= dst_h {
            break;
        }
        for sx in 0..src_w {
            let dx = x.saturating_add(sx);
            if dx >= dst_w {
                break;
            }
            let si = (sy as usize * src_w as usize + sx as usize) * 4;
            let di = (dy as usize * dst_w as usize + dx as usize) * 4;
            let (Some(s), Some(d)) = (src.get(si..si + 4), dst.get_mut(di..di + 4)) else {
                continue;
            };
            let sa = u32::from(s[3]);
            if sa == 255 {
                d.copy_from_slice(s);
                continue;
            }
            let da = u32::from(d[3]);
            let out_a = sa * 255 + da * (255 - sa);
            if out_a == 0 {
                d.copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            for k in 0..3 {
                let c = (u32::from(s[k]) * sa * 255 + u32::from(d[k]) * da * (255 - sa)) / out_a;
                d[k] = c.min(255) as u8;
            }
            d[3] = (out_a / 255).min(255) as u8;
        }
    }
}

/// First frame of an (oriented) raster as RGBA8, fitted inside `max_w` x `max_h`.
pub(crate) fn thumb(
    ctx: &Ctx,
    r: &Raster,
    max_w: u32,
    max_h: u32,
    upscale: bool,
) -> Result<(u32, u32, Vec<u8>)> {
    let oriented = raster::auto_orient(ctx, r)?;
    let mut first = oriented.clone();
    first.frames.truncate(1);
    let rgba = raster::convert_format(ctx, &first, PixelFormat::Rgba8)?;
    let (w, h) = if !upscale && rgba.width <= max_w && rgba.height <= max_h {
        (rgba.width, rgba.height)
    } else {
        fit_within(rgba.width, rgba.height, max_w, max_h)
    };
    let sized = resize(ctx, &rgba, w, h, Filter::Lanczos3)?;
    let data = sized
        .frames
        .into_iter()
        .next()
        .map(|f| f.data)
        .ok_or_else(|| OxiError::internal("raster without frames"))?;
    Ok((w, h, data))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    #[test]
    fn quarter_turns_compose_to_identity() {
        let r = Raster::still(3, 2, PixelFormat::Rgb8, (0..18).collect());
        let once = rotate_quarter(&ctx(), &r, 1).unwrap();
        assert_eq!((once.width, once.height), (2, 3));
        let back = rotate_quarter(&ctx(), &once, 3).unwrap();
        assert_eq!(back.frames[0].data, r.frames[0].data);
    }

    #[test]
    fn arbitrary_rotation_expands_canvas() {
        let r = Raster::still(10, 10, PixelFormat::Rgb8, vec![200; 300]);
        let out = rotate_any(&ctx(), &r, 45.0, [0, 0, 0, 0], true).unwrap();
        assert_eq!((out.width, out.height), (15, 15));
        assert_eq!(out.format, PixelFormat::Rgba8);
        // Corners are background, centre is the image.
        assert_eq!(out.frames[0].data[3], 0);
        let c = ((7 * 15 + 7) * 4) as usize;
        assert_eq!(&out.frames[0].data[c..c + 4], &[200, 200, 200, 255]);
    }

    #[test]
    fn crop_out_of_bounds_errors() {
        let r = Raster::still(4, 4, PixelFormat::L8, (0..16).collect());
        let c = crop(&ctx(), &r, 1, 1, 2, 2).unwrap();
        assert_eq!(c.frames[0].data, vec![5, 6, 9, 10]);
        assert_eq!(
            crop(&ctx(), &r, 3, 3, 2, 2).unwrap_err().code,
            "E-IMAGE-CROP-BOUNDS"
        );
        assert!(crop(&ctx(), &r, u32::MAX, 0, 2, 2).is_err());
    }

    #[test]
    fn resize_respects_limits_and_keeps_16_bit() {
        let r = Raster::still(4, 4, PixelFormat::Rgba16, vec![0x80; 4 * 4 * 8]);
        let out = resize(&ctx(), &r, 2, 2, Filter::Lanczos3).unwrap();
        assert_eq!(out.format, PixelFormat::Rgba16);
        assert_eq!(out.frames[0].data.len(), 2 * 2 * 8);
        let mut small = ctx();
        small.limits.max_pixels = 10;
        assert_eq!(
            resize(&small, &r, 100, 100, Filter::Nearest)
                .unwrap_err()
                .code,
            "E-LIMIT-PIXELS"
        );
    }
}
