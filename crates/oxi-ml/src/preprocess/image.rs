//! Bilinear resize and per-channel normalisation of packed RGB.

use oxi_core::{Ctx, OxiError, Result};

/// Resize packed RGB (`src.len() == sw * sh * 3`, values in any finite range)
/// with the half-pixel bilinear map `src = (dst + 0.5) * scale - 0.5`.
pub fn resize_bilinear(
    ctx: &Ctx,
    src: &[f32],
    sw: u32,
    sh: u32,
    dw: u32,
    dh: u32,
) -> Result<Vec<f32>> {
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            "resize was given a zero dimension",
        ));
    }
    let need = u64::from(sw)
        .checked_mul(u64::from(sh))
        .and_then(|n| n.checked_mul(3))
        .ok_or_else(|| OxiError::corrupt("E-ML-PREPROCESS", "source dimensions overflow"))?;
    let need = usize::try_from(need)
        .map_err(|_| OxiError::corrupt("E-ML-PREPROCESS", "source dimensions overflow"))?;
    if src.len() != need {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            format!(
                "RGB buffer has {} floats; {sw}×{sh} needs {need}",
                src.len()
            ),
        ));
    }
    ctx.limits.check_pixels(dw, dh, 1)?;
    let out_len = usize::try_from(
        u64::from(dw)
            .checked_mul(u64::from(dh))
            .and_then(|n| n.checked_mul(3))
            .ok_or_else(|| OxiError::corrupt("E-ML-PREPROCESS", "output dimensions overflow"))?,
    )
    .map_err(|_| OxiError::corrupt("E-ML-PREPROCESS", "output dimensions overflow"))?;
    let mut out = Vec::new();
    out.try_reserve(out_len).map_err(|_| {
        OxiError::limit("pixels", "resized image does not fit in memory")
            .with_hint("raise the pixel limit or resize in smaller tiles")
    })?;
    let sw_f = sw as f32;
    let sh_f = sh as f32;
    let dw_f = dw as f32;
    let dh_f = dh as f32;
    for y in 0..dh {
        ctx.check_cancelled()?;
        ctx.progress(u64::from(y) + 1, u64::from(dh), "row");
        let sy = (y as f32 + 0.5) * sh_f / dh_f - 0.5;
        for x in 0..dw {
            let sx = (x as f32 + 0.5) * sw_f / dw_f - 0.5;
            for c in 0..3 {
                out.push(bilinear(src, sw, sh, sx, sy, c)?);
            }
        }
    }
    Ok(out)
}

fn bilinear(src: &[f32], sw: u32, sh: u32, sx: f32, sy: f32, c: usize) -> Result<f32> {
    let x0 = sx.floor().max(0.0) as u32;
    let y0 = sy.floor().max(0.0) as u32;
    let x0 = x0.min(sw - 1);
    let y0 = y0.min(sh - 1);
    let x1 = (x0 + 1).min(sw - 1);
    let y1 = (y0 + 1).min(sh - 1);
    let tx = (sx - x0 as f32).clamp(0.0, 1.0);
    let ty = (sy - y0 as f32).clamp(0.0, 1.0);
    let v00 = at(src, sw, x0, y0, c)?;
    let v10 = at(src, sw, x1, y0, c)?;
    let v01 = at(src, sw, x0, y1, c)?;
    let v11 = at(src, sw, x1, y1, c)?;
    let top = v00 + (v10 - v00) * tx;
    let bot = v01 + (v11 - v01) * tx;
    Ok(top + (bot - top) * ty)
}

fn at(src: &[f32], sw: u32, x: u32, y: u32, c: usize) -> Result<f32> {
    let i = (y as usize * sw as usize + x as usize) * 3 + c;
    src.get(i)
        .copied()
        .ok_or_else(|| OxiError::corrupt("E-ML-PREPROCESS", "resize read past the RGB buffer"))
}

/// `(pixel - mean) / std` in NCHW order. `hwc` is packed RGB.
pub fn normalize_nchw(
    hwc: &[f32],
    width: u32,
    height: u32,
    mean: [f32; 3],
    std: [f32; 3],
) -> Result<Vec<f32>> {
    if std.iter().any(|s| !s.is_finite() || *s == 0.0) || mean.iter().any(|m| !m.is_finite()) {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            "normalisation mean or std is zero or not finite",
        ));
    }
    let pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .ok_or_else(|| OxiError::corrupt("E-ML-PREPROCESS", "image dimensions overflow"))?;
    let need = usize::try_from(pixels.saturating_mul(3))
        .map_err(|_| OxiError::corrupt("E-ML-PREPROCESS", "image dimensions overflow"))?;
    if width == 0 || height == 0 || hwc.len() != need {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            format!(
                "NCHW input has {} floats; {width}×{height} needs {need}",
                hwc.len()
            ),
        ));
    }
    let n = usize::try_from(pixels)
        .map_err(|_| OxiError::corrupt("E-ML-PREPROCESS", "image dimensions overflow"))?;
    let mut out = Vec::new();
    out.try_reserve(need).map_err(|_| {
        OxiError::limit("pixels", "normalised image does not fit in memory")
            .with_hint("raise the pixel limit")
    })?;
    out.resize(need, 0.0);
    for c in 0..3 {
        for i in 0..n {
            let v = hwc.get(i * 3 + c).copied().ok_or_else(|| {
                OxiError::corrupt("E-ML-PREPROCESS", "normalisation read past the buffer")
            })?;
            if !v.is_finite() {
                return Err(OxiError::corrupt(
                    "E-ML-PREPROCESS",
                    "a pixel is not finite",
                ));
            }
            let slot = c * n + i;
            if let Some(dst) = out.get_mut(slot) {
                *dst = (v - mean[c]) / std[c];
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    #[test]
    fn two_by_two_averages_to_the_centre_sample() {
        // Row-major RGB: black, white / black, white. The 1×1 sample sits at (0.5, 0.5).
        let src = vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0];
        let out = resize_bilinear(&ctx(), &src, 2, 2, 1, 1).unwrap();
        assert_eq!(out.len(), 3);
        for v in out {
            assert!((v - 0.5).abs() < 1e-6, "{v}");
        }
    }

    #[test]
    fn one_pixel_is_unchanged() {
        let src = vec![0.25, 0.5, 0.75];
        let out = resize_bilinear(&ctx(), &src, 1, 1, 1, 1).unwrap();
        assert_eq!(out, src);
    }

    #[test]
    fn a_short_buffer_and_a_zero_edge_are_errors() {
        let err = resize_bilinear(&ctx(), &[0.0, 0.0], 2, 2, 1, 1).unwrap_err();
        assert_eq!(err.code, "E-ML-PREPROCESS");
        let err = resize_bilinear(&ctx(), &[0.0, 0.0, 0.0], 1, 1, 0, 1).unwrap_err();
        assert_eq!(err.code, "E-ML-PREPROCESS");
    }

    #[test]
    fn output_over_the_pixel_limit_is_refused_before_allocation() {
        let mut c = ctx();
        c.limits.max_pixels = 1;
        let err = resize_bilinear(&c, &[0.0, 0.0, 0.0], 1, 1, 2, 2).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-PIXELS");
    }

    #[test]
    fn normalisation_is_channel_first() {
        // Two pixels: (1, 0, 0) and (0, 1, 0). mean 0, std 1.
        let hwc = vec![1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let out = normalize_nchw(&hwc, 2, 1, [0.0, 0.0, 0.0], [1.0, 1.0, 1.0]).unwrap();
        assert_eq!(out, vec![1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let white =
            normalize_nchw(&[1.0, 1.0, 1.0], 1, 1, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]).unwrap();
        assert_eq!(white, vec![1.0, 1.0, 1.0]);
    }

    #[test]
    fn a_zero_std_and_a_non_finite_pixel_are_errors() {
        assert_eq!(
            normalize_nchw(&[1.0, 1.0, 1.0], 1, 1, [0.0, 0.0, 0.0], [1.0, 0.0, 1.0])
                .unwrap_err()
                .code,
            "E-ML-PREPROCESS"
        );
        assert_eq!(
            normalize_nchw(
                &[f32::NAN, 0.0, 0.0],
                1,
                1,
                [0.0, 0.0, 0.0],
                [1.0, 1.0, 1.0]
            )
            .unwrap_err()
            .code,
            "E-ML-PREPROCESS"
        );
    }
}
