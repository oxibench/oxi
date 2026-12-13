//! RGB ↔ planar YUV. Studio-swing BT.601, enough for AV1 and the decoders.

use crate::util::corrupt;
use oxi_core::Result;
use oxi_core::ir::PixelFormat;

pub fn bytes_per_pixel(format: PixelFormat) -> Result<usize> {
    let bpp = format.bytes_per_pixel();
    if format.bytes_per_sample() != 1 {
        return Err(corrupt("PIXEL", "only 8-bit raster frames can be encoded"));
    }
    if bpp == 0 {
        return Err(corrupt("PIXEL", "the raster has no channels"));
    }
    Ok(bpp)
}

fn clip_u8(v: i32) -> u8 {
    v.clamp(0, 255) as u8
}

/// Tightly packed I420 planes from interleaved 8-bit pixels.
pub fn rgb_to_i420(rgb: &[u8], w: u32, h: u32, bpp: usize) -> Result<(Vec<u8>, Vec<u8>, Vec<u8>)> {
    let width = w as usize;
    let height = h as usize;
    let need = width
        .checked_mul(height)
        .and_then(|n| n.checked_mul(bpp))
        .ok_or_else(|| corrupt("PIXEL", "frame dimensions overflow"))?;
    if rgb.len() < need {
        return Err(corrupt(
            "PIXEL",
            format!("frame has {} bytes; {w}x{h} needs {need}", rgb.len()),
        ));
    }
    let mut y = vec![0u8; width.saturating_mul(height)];
    let cw = width.div_ceil(2);
    let ch = height.div_ceil(2);
    let mut u_acc = vec![0i32; cw.saturating_mul(ch)];
    let mut v_acc = vec![0i32; cw.saturating_mul(ch)];
    let mut n_acc = vec![0i32; cw.saturating_mul(ch)];
    for row in 0..height {
        for col in 0..width {
            let i = (row * width + col) * bpp;
            let (r, g, b) = match bpp {
                1 => (rgb[i], rgb[i], rgb[i]),
                _ => (
                    rgb[i],
                    *rgb.get(i + 1).unwrap_or(&0),
                    *rgb.get(i + 2).unwrap_or(&0),
                ),
            };
            let yv = ((66 * r as i32 + 129 * g as i32 + 25 * b as i32 + 128) >> 8) + 16;
            if let Some(slot) = y.get_mut(row * width + col) {
                *slot = clip_u8(yv);
            }
            let ci = (row / 2) * cw + (col / 2);
            if let (Some(ua), Some(va), Some(na)) =
                (u_acc.get_mut(ci), v_acc.get_mut(ci), n_acc.get_mut(ci))
            {
                *ua += ((-38 * r as i32 - 74 * g as i32 + 112 * b as i32 + 128) >> 8) + 128;
                *va += ((112 * r as i32 - 94 * g as i32 - 18 * b as i32 + 128) >> 8) + 128;
                *na += 1;
            }
        }
    }
    let mut u = vec![128u8; u_acc.len()];
    let mut v = vec![128u8; v_acc.len()];
    for i in 0..u_acc.len() {
        let n = n_acc[i].max(1);
        u[i] = clip_u8(u_acc[i] / n);
        v[i] = clip_u8(v_acc[i] / n);
    }
    Ok((y, u, v))
}

/// Planes for one 8-bit picture.
pub struct Yuv<'a> {
    pub y: &'a [u8],
    pub u: &'a [u8],
    pub v: &'a [u8],
    pub width: u32,
    pub height: u32,
    pub y_stride: usize,
    pub c_stride: usize,
    pub sub_x: u32,
    pub sub_y: u32,
}

/// I420 (or other subsampling) planes to tightly packed RGB8.
pub fn planes_to_rgb(src: &Yuv<'_>) -> Result<Vec<u8>> {
    let width = src.width as usize;
    let height = src.height as usize;
    let out_len = width
        .checked_mul(height)
        .and_then(|n| n.checked_mul(3))
        .ok_or_else(|| corrupt("PIXEL", "frame dimensions overflow"))?;
    let mut rgb = vec![0u8; out_len];
    let sx = src.sub_x.max(1) as usize;
    let sy = src.sub_y.max(1) as usize;
    for row in 0..height {
        for col in 0..width {
            let y_i = row * src.y_stride + col;
            let c_i = (row / sy) * src.c_stride + (col / sx);
            let yy = i32::from(*src.y.get(y_i).unwrap_or(&16));
            let uu = i32::from(*src.u.get(c_i).unwrap_or(&128));
            let vv = i32::from(*src.v.get(c_i).unwrap_or(&128));
            let c = yy - 16;
            let d = uu - 128;
            let e = vv - 128;
            let r = clip_u8((298 * c + 409 * e + 128) >> 8);
            let g = clip_u8((298 * c - 100 * d - 208 * e + 128) >> 8);
            let b = clip_u8((298 * c + 516 * d + 128) >> 8);
            let o = (row * width + col) * 3;
            if let Some(slot) = rgb.get_mut(o..o + 3) {
                slot[0] = r;
                slot[1] = g;
                slot[2] = b;
            }
        }
    }
    Ok(rgb)
}
