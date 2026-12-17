//! RGB ↔ planar YUV in the stream's own colour matrix (BT.601, BT.709 or
//! BT.2020) and range. A stream that does not say uses BT.709 from 720p up
//! and BT.601 below, as browsers and players do.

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

/// How YUV maps to RGB: the matrix's luma weights and the sample range.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Space {
    /// Red and blue luma weights (green is the rest).
    pub kr: f64,
    pub kb: f64,
    /// Full range (0–255) rather than studio swing (16–235, 16–240).
    pub full: bool,
}

pub const BT601: Space = Space {
    kr: 0.299,
    kb: 0.114,
    full: false,
};
pub const BT709: Space = Space {
    kr: 0.2126,
    kb: 0.0722,
    full: false,
};
pub const BT2020: Space = Space {
    kr: 0.2627,
    kb: 0.0593,
    full: false,
};

impl Space {
    /// What players assume for a stream that does not say.
    pub fn guess(width: u32, height: u32) -> Self {
        if width >= 1280 || height >= 720 {
            BT709
        } else {
            BT601
        }
    }

    /// From the H.273 `matrix_coefficients` code used by H.264, HEVC, AV1,
    /// MP4 `colr` and Matroska; unspecified and unknown codes fall back to
    /// [`Space::guess`].
    pub fn from_h273(matrix: u8, full: bool, width: u32, height: u32) -> Self {
        let base = match matrix {
            1 => BT709,
            5 | 6 => BT601,
            9 | 10 => BT2020,
            _ => Self::guess(width, height),
        };
        Self { full, ..base }
    }

    /// The H.273 code for this matrix.
    pub fn h273(self) -> u8 {
        if self.kr == BT709.kr {
            1
        } else if self.kr == BT2020.kr {
            9
        } else {
            6
        }
    }

    /// Fixed-point (16.16) factors: luma scale, Cr→R, Cb→G, Cr→G, Cb→B.
    fn to_rgb(self) -> [i32; 5] {
        let kg = 1.0 - self.kr - self.kb;
        let (ys, cs) = if self.full {
            (1.0, 1.0)
        } else {
            (255.0 / 219.0, 255.0 / 224.0)
        };
        let f = |v: f64| (v * 65536.0).round() as i32;
        [
            f(ys),
            f(2.0 * (1.0 - self.kr) * cs),
            f(2.0 * self.kb * (1.0 - self.kb) / kg * cs),
            f(2.0 * self.kr * (1.0 - self.kr) / kg * cs),
            f(2.0 * (1.0 - self.kb) * cs),
        ]
    }

    /// Fixed-point (16.16) rows for Y, Cb and Cr from R, G, B.
    fn to_yuv(self) -> [[i32; 3]; 3] {
        let kg = 1.0 - self.kr - self.kb;
        let (ys, cs) = if self.full {
            (1.0, 1.0)
        } else {
            (219.0 / 255.0, 224.0 / 255.0)
        };
        let f = |v: f64| (v * 65536.0).round() as i32;
        let cb = cs / (2.0 * (1.0 - self.kb));
        let cr = cs / (2.0 * (1.0 - self.kr));
        [
            [f(self.kr * ys), f(kg * ys), f(self.kb * ys)],
            [f(-self.kr * cb), f(-kg * cb), f((1.0 - self.kb) * cb)],
            [f((1.0 - self.kr) * cr), f(-kg * cr), f(-self.kb * cr)],
        ]
    }

    fn offsets(self) -> (i32, i32) {
        if self.full { (0, 128) } else { (16, 128) }
    }
}

/// Tightly packed I420 planes from interleaved 8-bit pixels.
pub fn rgb_to_i420(
    rgb: &[u8],
    w: u32,
    h: u32,
    bpp: usize,
    space: Space,
) -> Result<(Vec<u8>, Vec<u8>, Vec<u8>)> {
    let m = space.to_yuv();
    let (y_off, c_off) = space.offsets();
    let dot = |row: [i32; 3], r: u8, g: u8, b: u8| {
        (row[0] * i32::from(r) + row[1] * i32::from(g) + row[2] * i32::from(b) + (1 << 15)) >> 16
    };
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
            let yv = dot(m[0], r, g, b) + y_off;
            if let Some(slot) = y.get_mut(row * width + col) {
                *slot = clip_u8(yv);
            }
            let ci = (row / 2) * cw + (col / 2);
            if let (Some(ua), Some(va), Some(na)) =
                (u_acc.get_mut(ci), v_acc.get_mut(ci), n_acc.get_mut(ci))
            {
                *ua += dot(m[1], r, g, b) + c_off;
                *va += dot(m[2], r, g, b) + c_off;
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
    pub space: Space,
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
    let [ys, cr_r, cb_g, cr_g, cb_b] = src.space.to_rgb();
    let (y_off, c_off) = src.space.offsets();
    let half = 1 << 15;
    for row in 0..height {
        for col in 0..width {
            let y_i = row * src.y_stride + col;
            let c_i = (row / sy) * src.c_stride + (col / sx);
            let c = i32::from(*src.y.get(y_i).unwrap_or(&16)) - y_off;
            let d = i32::from(*src.u.get(c_i).unwrap_or(&128)) - c_off;
            let e = i32::from(*src.v.get(c_i).unwrap_or(&128)) - c_off;
            let l = ys * c + half;
            let r = clip_u8((l + cr_r * e) >> 16);
            let g = clip_u8((l - cb_g * d - cr_g * e) >> 16);
            let b = clip_u8((l + cb_b * d) >> 16);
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

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    const SWATCHES: [[u8; 3]; 8] = [
        [0, 0, 0],
        [255, 255, 255],
        [255, 0, 0],
        [0, 255, 0],
        [0, 0, 255],
        [0, 255, 255],
        [253, 0, 252],
        [120, 80, 40],
    ];

    fn round_trip(space: Space) {
        // 2x2 blocks of one colour, so chroma subsampling loses nothing.
        let (w, h) = (16u32, 2u32);
        let mut rgb = Vec::new();
        for _ in 0..h {
            for x in 0..w {
                rgb.extend_from_slice(&SWATCHES[(x / 2) as usize]);
            }
        }
        let (y, u, v) = rgb_to_i420(&rgb, w, h, 3, space).unwrap();
        let back = planes_to_rgb(&Yuv {
            y: &y,
            u: &u,
            v: &v,
            width: w,
            height: h,
            y_stride: w as usize,
            c_stride: (w / 2) as usize,
            sub_x: 2,
            sub_y: 2,
            space,
        })
        .unwrap();
        for (i, (a, b)) in back.iter().zip(&rgb).enumerate() {
            assert!(a.abs_diff(*b) <= 2, "{space:?} byte {i}: {a} vs {b}");
        }
    }

    #[test]
    fn every_space_round_trips() {
        for base in [BT601, BT709, BT2020] {
            round_trip(base);
            round_trip(Space { full: true, ..base });
        }
    }

    #[test]
    fn bt709_green_matches_the_standard() {
        // BT.709 limited range: pure green is Y 173, Cb 42, Cr 26.
        let px = planes_to_rgb(&Yuv {
            y: &[173],
            u: &[42],
            v: &[26],
            width: 1,
            height: 1,
            y_stride: 1,
            c_stride: 1,
            sub_x: 1,
            sub_y: 1,
            space: BT709,
        })
        .unwrap();
        for (g, w) in px.iter().zip([0u8, 255, 0]) {
            assert!(g.abs_diff(w) <= 2, "{px:?}");
        }
    }

    #[test]
    fn unspecified_streams_follow_their_size() {
        assert_eq!(Space::from_h273(2, false, 1920, 1080), BT709);
        assert_eq!(Space::from_h273(2, false, 640, 480), BT601);
        assert_eq!(Space::from_h273(1, false, 640, 480), BT709);
        assert_eq!(
            Space::from_h273(6, true, 1920, 1080),
            Space {
                full: true,
                ..BT601
            }
        );
        assert_eq!(Space::from_h273(9, false, 3840, 2160), BT2020);
        assert_eq!(Space::from_h273(200, false, 320, 240), BT601);
    }
}
