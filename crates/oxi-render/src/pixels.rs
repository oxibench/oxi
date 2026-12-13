//! Pixel conversions between `Raster` layouts and 8-bit RGBA.

use oxi_core::ir::{ColorSpace, PixelFormat, Raster};

/// The first frame of `r` as straight-alpha RGBA, 8 bits per sample.
/// `None` when the frame length does not match the declared size.
pub fn to_rgba8(r: &Raster) -> Option<Vec<u8>> {
    let frame = r.frames.first()?;
    if frame.data.len() != r.frame_len() || r.width == 0 || r.height == 0 {
        return None;
    }
    let channels = r.format.channels();
    let bps = r.format.bytes_per_sample();
    let pixels = (r.width as usize).checked_mul(r.height as usize)?;
    let mut out = Vec::with_capacity(pixels.checked_mul(4)?);
    let sample = |px: &[u8], i: usize| -> u8 {
        let Some(bytes) = px.get(i * bps..(i + 1) * bps) else {
            return 0;
        };
        match r.format {
            PixelFormat::L8 | PixelFormat::La8 | PixelFormat::Rgb8 | PixelFormat::Rgba8 => {
                bytes.first().copied().unwrap_or(0)
            }
            PixelFormat::L16 | PixelFormat::La16 | PixelFormat::Rgb16 | PixelFormat::Rgba16 => {
                let v = u16::from_ne_bytes([
                    bytes.first().copied().unwrap_or(0),
                    bytes.get(1).copied().unwrap_or(0),
                ]);
                (v >> 8) as u8
            }
            PixelFormat::RgbF32 | PixelFormat::RgbaF32 => {
                let mut b = [0u8; 4];
                b.copy_from_slice(bytes.get(..4).unwrap_or(&[0; 4]));
                let v = f32::from_ne_bytes(b);
                if v.is_finite() {
                    (v.clamp(0.0, 1.0) * 255.0).round() as u8
                } else {
                    0
                }
            }
        }
    };
    let cmyk = r.color == ColorSpace::Cmyk && channels == 4;
    for px in frame.data.chunks_exact(r.format.bytes_per_pixel()) {
        let s = |i| sample(px, i);
        let rgba = if cmyk {
            // Naive CMYK without a profile; better than showing raw channels.
            let k = 255 - u16::from(s(3));
            let ch = |c: u8| ((255 - u16::from(c)) * k / 255) as u8;
            [ch(s(0)), ch(s(1)), ch(s(2)), 255]
        } else {
            match channels {
                1 => [s(0), s(0), s(0), 255],
                2 => [s(0), s(0), s(0), s(1)],
                3 => [s(0), s(1), s(2), 255],
                _ => [s(0), s(1), s(2), s(3)],
            }
        };
        out.extend_from_slice(&rgba);
    }
    Some(out)
}

/// Premultiply straight RGBA in place.
pub fn premultiply(data: &mut [u8]) {
    for [r, g, b, a] in data.as_chunks_mut::<4>().0 {
        let alpha = u16::from(*a);
        if alpha < 255 {
            for c in [r, g, b] {
                *c = ((u16::from(*c) * alpha + 127) / 255) as u8;
            }
        }
    }
}
