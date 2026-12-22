//! Raster helpers: validation, conversion to and from `image::DynamicImage`,
//! orientation and pixel-format changes.

use image::{DynamicImage, ImageBuffer};
use oxi_core::ir::{ColorSpace, Frame, PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};

/// Fail with `E-IMAGE-RASTER-INVALID` if frame buffers do not match the declared size.
pub(crate) fn validate(r: &Raster) -> Result<()> {
    if r.width == 0 || r.height == 0 || r.frames.is_empty() {
        return Err(OxiError::internal(format!(
            "raster is empty ({}x{}, {} frames)",
            r.width,
            r.height,
            r.frames.len()
        )));
    }
    let len = frame_len(r.width, r.height, r.format)?;
    if r.frames.iter().any(|f| f.data.len() != len) {
        return Err(OxiError::new(
            oxi_core::ErrorKind::Internal,
            "E-IMAGE-RASTER-INVALID",
            "a raster frame does not match its declared size and pixel format",
        ));
    }
    Ok(())
}

/// Bytes in one frame, with overflow checks.
pub(crate) fn frame_len(w: u32, h: u32, f: PixelFormat) -> Result<usize> {
    (w as usize)
        .checked_mul(h as usize)
        .and_then(|n| n.checked_mul(f.bytes_per_pixel()))
        .ok_or_else(|| OxiError::limit("pixels", "image dimensions overflow"))
}

/// Allocate a zeroed frame after checking the pixel limit.
pub(crate) fn alloc(ctx: &Ctx, w: u32, h: u32, frames: u32, f: PixelFormat) -> Result<Vec<u8>> {
    ctx.limits.check_pixels(w, h, frames)?;
    Ok(vec![0u8; frame_len(w, h, f)?])
}

/// A raster that keeps `src`'s metadata with new pixels.
pub(crate) fn with_frames(
    src: &Raster,
    width: u32,
    height: u32,
    format: PixelFormat,
    frames: Vec<Frame>,
) -> Raster {
    Raster {
        width,
        height,
        format,
        color: src.color,
        icc: src.icc.clone(),
        exif: src.exif.clone(),
        xmp: src.xmp.clone(),
        dpi: src.dpi,
        frames,
        loop_count: src.loop_count,
    }
}

fn u16s(data: &[u8]) -> Vec<u16> {
    data.as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_ne_bytes([c[0], c[1]]))
        .collect()
}

fn f32s(data: &[u8]) -> Vec<f32> {
    data.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_ne_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

/// One frame as a `DynamicImage`.
pub(crate) fn to_dynamic(w: u32, h: u32, f: PixelFormat, data: &[u8]) -> Result<DynamicImage> {
    let bad = || OxiError::internal("raster buffer does not match its dimensions");
    let d = || data.to_vec();
    Ok(match f {
        PixelFormat::L8 => {
            DynamicImage::ImageLuma8(ImageBuffer::from_raw(w, h, d()).ok_or_else(bad)?)
        }
        PixelFormat::La8 => {
            DynamicImage::ImageLumaA8(ImageBuffer::from_raw(w, h, d()).ok_or_else(bad)?)
        }
        PixelFormat::Rgb8 => {
            DynamicImage::ImageRgb8(ImageBuffer::from_raw(w, h, d()).ok_or_else(bad)?)
        }
        PixelFormat::Rgba8 => {
            DynamicImage::ImageRgba8(ImageBuffer::from_raw(w, h, d()).ok_or_else(bad)?)
        }
        PixelFormat::L16 => {
            DynamicImage::ImageLuma16(ImageBuffer::from_raw(w, h, u16s(data)).ok_or_else(bad)?)
        }
        PixelFormat::La16 => {
            DynamicImage::ImageLumaA16(ImageBuffer::from_raw(w, h, u16s(data)).ok_or_else(bad)?)
        }
        PixelFormat::Rgb16 => {
            DynamicImage::ImageRgb16(ImageBuffer::from_raw(w, h, u16s(data)).ok_or_else(bad)?)
        }
        PixelFormat::Rgba16 => {
            DynamicImage::ImageRgba16(ImageBuffer::from_raw(w, h, u16s(data)).ok_or_else(bad)?)
        }
        PixelFormat::RgbF32 => {
            DynamicImage::ImageRgb32F(ImageBuffer::from_raw(w, h, f32s(data)).ok_or_else(bad)?)
        }
        PixelFormat::RgbaF32 => {
            DynamicImage::ImageRgba32F(ImageBuffer::from_raw(w, h, f32s(data)).ok_or_else(bad)?)
        }
    })
}

fn bytes16(v: &[u16]) -> Vec<u8> {
    v.iter().flat_map(|s| s.to_ne_bytes()).collect()
}

fn bytes32(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|s| s.to_ne_bytes()).collect()
}

/// A `DynamicImage` back to a pixel format and buffer.
pub(crate) fn from_dynamic(img: DynamicImage) -> (PixelFormat, Vec<u8>) {
    match img {
        DynamicImage::ImageLuma8(b) => (PixelFormat::L8, b.into_raw()),
        DynamicImage::ImageLumaA8(b) => (PixelFormat::La8, b.into_raw()),
        DynamicImage::ImageRgb8(b) => (PixelFormat::Rgb8, b.into_raw()),
        DynamicImage::ImageRgba8(b) => (PixelFormat::Rgba8, b.into_raw()),
        DynamicImage::ImageLuma16(b) => (PixelFormat::L16, bytes16(b.as_raw())),
        DynamicImage::ImageLumaA16(b) => (PixelFormat::La16, bytes16(b.as_raw())),
        DynamicImage::ImageRgb16(b) => (PixelFormat::Rgb16, bytes16(b.as_raw())),
        DynamicImage::ImageRgba16(b) => (PixelFormat::Rgba16, bytes16(b.as_raw())),
        DynamicImage::ImageRgb32F(b) => (PixelFormat::RgbF32, bytes32(b.as_raw())),
        DynamicImage::ImageRgba32F(b) => (PixelFormat::RgbaF32, bytes32(b.as_raw())),
        other => (PixelFormat::Rgba8, other.to_rgba8().into_raw()),
    }
}

/// Convert a `DynamicImage` to a target pixel format.
pub(crate) fn convert_dynamic(img: &DynamicImage, to: PixelFormat) -> DynamicImage {
    match to {
        PixelFormat::L8 => DynamicImage::ImageLuma8(img.to_luma8()),
        PixelFormat::La8 => DynamicImage::ImageLumaA8(img.to_luma_alpha8()),
        PixelFormat::Rgb8 => DynamicImage::ImageRgb8(img.to_rgb8()),
        PixelFormat::Rgba8 => DynamicImage::ImageRgba8(img.to_rgba8()),
        PixelFormat::L16 => DynamicImage::ImageLuma16(img.to_luma16()),
        PixelFormat::La16 => DynamicImage::ImageLumaA16(img.to_luma_alpha16()),
        PixelFormat::Rgb16 => DynamicImage::ImageRgb16(img.to_rgb16()),
        PixelFormat::Rgba16 => DynamicImage::ImageRgba16(img.to_rgba16()),
        PixelFormat::RgbF32 => DynamicImage::ImageRgb32F(img.to_rgb32f()),
        PixelFormat::RgbaF32 => DynamicImage::ImageRgba32F(img.to_rgba32f()),
    }
}

/// Convert every frame of a raster to another pixel format.
pub(crate) fn convert_format(ctx: &Ctx, r: &Raster, to: PixelFormat) -> Result<Raster> {
    if r.format == to {
        return Ok(r.clone());
    }
    ctx.limits.check_pixels(r.width, r.height, frame_count(r))?;
    let mut frames = Vec::with_capacity(r.frames.len());
    for f in &r.frames {
        let img = to_dynamic(r.width, r.height, r.format, &f.data)?;
        let (_, data) = from_dynamic(convert_dynamic(&img, to));
        frames.push(Frame {
            data,
            delay_ms: f.delay_ms,
        });
    }
    let mut out = with_frames(r, r.width, r.height, to, frames);
    if is_gray(to) && !is_gray(r.format) {
        out.color = ColorSpace::Gray;
    } else if !is_gray(to) && is_gray(r.format) && out.color == ColorSpace::Gray {
        out.color = ColorSpace::Srgb;
    }
    Ok(out)
}

/// Number of frames as `u32`, saturating.
pub(crate) fn frame_count(r: &Raster) -> u32 {
    u32::try_from(r.frames.len()).unwrap_or(u32::MAX)
}

/// Whether a format is grayscale.
pub(crate) fn is_gray(f: PixelFormat) -> bool {
    matches!(
        f,
        PixelFormat::L8 | PixelFormat::La8 | PixelFormat::L16 | PixelFormat::La16
    )
}

/// Whether a format has more than 8 bits per sample.
pub(crate) fn is_deep(f: PixelFormat) -> bool {
    f.bytes_per_sample() > 1
}

/// The 8-bit format with the same channels (floats become RGB(A)8).
pub(crate) fn to_8bit(f: PixelFormat) -> PixelFormat {
    match f {
        PixelFormat::L16 => PixelFormat::L8,
        PixelFormat::La16 => PixelFormat::La8,
        PixelFormat::Rgb16 | PixelFormat::RgbF32 => PixelFormat::Rgb8,
        PixelFormat::Rgba16 | PixelFormat::RgbaF32 => PixelFormat::Rgba8,
        other => other,
    }
}

/// The 16-bit format with the same channels.
pub(crate) fn to_16bit(f: PixelFormat) -> PixelFormat {
    match f {
        PixelFormat::L8 => PixelFormat::L16,
        PixelFormat::La8 => PixelFormat::La16,
        PixelFormat::Rgb8 | PixelFormat::RgbF32 => PixelFormat::Rgb16,
        PixelFormat::Rgba8 | PixelFormat::RgbaF32 => PixelFormat::Rgba16,
        other => other,
    }
}

/// The same depth with an alpha channel added.
pub(crate) fn with_alpha(f: PixelFormat) -> PixelFormat {
    match f {
        PixelFormat::L8 => PixelFormat::La8,
        PixelFormat::L16 => PixelFormat::La16,
        PixelFormat::Rgb8 => PixelFormat::Rgba8,
        PixelFormat::Rgb16 => PixelFormat::Rgba16,
        PixelFormat::RgbF32 => PixelFormat::RgbaF32,
        other => other,
    }
}

/// The same depth without alpha.
pub(crate) fn without_alpha(f: PixelFormat) -> PixelFormat {
    match f {
        PixelFormat::La8 => PixelFormat::L8,
        PixelFormat::La16 => PixelFormat::L16,
        PixelFormat::Rgba8 => PixelFormat::Rgb8,
        PixelFormat::Rgba16 => PixelFormat::Rgb16,
        PixelFormat::RgbaF32 => PixelFormat::RgbF32,
        other => other,
    }
}

/// The RGB equivalent (gray becomes RGB, same depth and alpha).
pub(crate) fn to_rgb_family(f: PixelFormat) -> PixelFormat {
    match f {
        PixelFormat::L8 => PixelFormat::Rgb8,
        PixelFormat::La8 => PixelFormat::Rgba8,
        PixelFormat::L16 => PixelFormat::Rgb16,
        PixelFormat::La16 => PixelFormat::Rgba16,
        other => other,
    }
}

/// The grayscale equivalent (same depth and alpha; floats become 16-bit).
pub(crate) fn to_gray_family(f: PixelFormat) -> PixelFormat {
    match f {
        PixelFormat::Rgb8 => PixelFormat::L8,
        PixelFormat::Rgba8 => PixelFormat::La8,
        PixelFormat::Rgb16 | PixelFormat::RgbF32 => PixelFormat::L16,
        PixelFormat::Rgba16 | PixelFormat::RgbaF32 => PixelFormat::La16,
        other => other,
    }
}

/// Composite every frame over an opaque background, removing alpha.
pub(crate) fn flatten(ctx: &Ctx, r: &Raster, bg: [u8; 4]) -> Result<Raster> {
    if !r.format.has_alpha() {
        return Ok(r.clone());
    }
    let deep = is_deep(r.format);
    let work = if deep {
        convert_format(
            ctx,
            r,
            if is_gray(r.format) {
                PixelFormat::La16
            } else {
                PixelFormat::Rgba16
            },
        )?
    } else {
        convert_format(
            ctx,
            r,
            if is_gray(r.format) {
                PixelFormat::La8
            } else {
                PixelFormat::Rgba8
            },
        )?
    };
    let target = without_alpha(work.format);
    let ch = work.format.channels();
    let gray_bg = (u32::from(bg[0]) * 299 + u32::from(bg[1]) * 587 + u32::from(bg[2]) * 114) / 1000;
    let mut frames = Vec::with_capacity(work.frames.len());
    for f in &work.frames {
        let mut out = Vec::with_capacity(f.data.len() / ch * (ch - 1));
        if deep {
            let px: Vec<u16> = u16s(&f.data);
            for p in px.chunks_exact(ch) {
                let a = u32::from(p[ch - 1]);
                for (i, &c) in p[..ch - 1].iter().enumerate() {
                    let b = if ch == 2 { gray_bg } else { u32::from(bg[i]) } * 257;
                    let v = (u32::from(c) * a + b * (65535 - a) + 32767) / 65535;
                    out.extend_from_slice(&(v.min(65535) as u16).to_ne_bytes());
                }
            }
        } else {
            for p in f.data.chunks_exact(ch) {
                let a = u32::from(p[ch - 1]);
                for (i, &c) in p[..ch - 1].iter().enumerate() {
                    let b = if ch == 2 { gray_bg } else { u32::from(bg[i]) };
                    out.push(((u32::from(c) * a + b * (255 - a) + 127) / 255).min(255) as u8);
                }
            }
        }
        frames.push(Frame {
            data: out,
            delay_ms: f.delay_ms,
        });
    }
    Ok(with_frames(r, r.width, r.height, target, frames))
}

/// The EXIF orientation of a raster, 1 if absent.
pub(crate) fn orientation_of(r: &Raster) -> u16 {
    r.exif
        .as_deref()
        .and_then(crate::exifutil::orientation)
        .unwrap_or(1)
}

/// Rotate and mirror pixels so the EXIF orientation becomes 1 (top-left), and
/// rewrite the tag. A raster with no orientation is returned unchanged.
pub(crate) fn auto_orient(ctx: &Ctx, r: &Raster) -> Result<Raster> {
    let o = orientation_of(r);
    if o == 1 {
        return Ok(r.clone());
    }
    let orientation = image::metadata::Orientation::from_exif(u8::try_from(o).unwrap_or(1))
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut frames = Vec::with_capacity(r.frames.len());
    let (mut w, mut h) = (r.width, r.height);
    for (i, f) in r.frames.iter().enumerate() {
        ctx.check_cancelled()?;
        let mut img = to_dynamic(r.width, r.height, r.format, &f.data)?;
        img.apply_orientation(orientation);
        (w, h) = (img.width(), img.height());
        let (_, data) = from_dynamic(img);
        frames.push(Frame {
            data,
            delay_ms: f.delay_ms,
        });
        ctx.progress(i as u64 + 1, r.frames.len() as u64, "frame");
    }
    let mut out = with_frames(r, w, h, r.format, frames);
    if matches!(o, 5..=8) {
        out.dpi = r.dpi.map(|(x, y)| (y, x));
    }
    if let Some(exif) = &r.exif {
        let mut bytes = exif.to_vec();
        crate::exifutil::set_orientation_in_place(&mut bytes, 1);
        out.exif = Some(bytes.into());
    }
    Ok(out)
}

/// Apply a per-frame `DynamicImage` operation to every frame.
pub(crate) fn map_frames(
    ctx: &Ctx,
    r: &Raster,
    mut op: impl FnMut(DynamicImage) -> Result<DynamicImage>,
) -> Result<Raster> {
    validate(r)?;
    let mut frames = Vec::with_capacity(r.frames.len());
    let (mut w, mut h, mut fmt) = (r.width, r.height, r.format);
    let total = r.frames.len() as u64;
    for (i, f) in r.frames.iter().enumerate() {
        ctx.check_cancelled()?;
        let img = op(to_dynamic(r.width, r.height, r.format, &f.data)?)?;
        (w, h) = (img.width(), img.height());
        let (pf, data) = from_dynamic(img);
        fmt = pf;
        frames.push(Frame {
            data,
            delay_ms: f.delay_ms,
        });
        ctx.progress(i as u64 + 1, total, "frame");
    }
    Ok(with_frames(r, w, h, fmt, frames))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    #[test]
    fn dynamic_round_trip_keeps_16_bit() {
        let data: Vec<u8> = (0..2 * 2 * 4 * 2).map(|i| i as u8).collect();
        let img = to_dynamic(2, 2, PixelFormat::Rgba16, &data).unwrap();
        let (f, back) = from_dynamic(img);
        assert_eq!(f, PixelFormat::Rgba16);
        assert_eq!(back, data);
    }

    #[test]
    fn flatten_composites_over_background() {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let r = Raster::still(1, 1, PixelFormat::La8, vec![0, 0]);
        let out = flatten(&ctx, &r, [255, 255, 255, 255]).unwrap();
        assert_eq!(out.format, PixelFormat::L8);
        assert_eq!(out.frames[0].data, vec![255]);
    }

    #[test]
    fn invalid_raster_is_rejected() {
        let r = Raster::still(4, 4, PixelFormat::Rgb8, vec![0; 3]);
        assert!(validate(&r).is_err());
    }
}
