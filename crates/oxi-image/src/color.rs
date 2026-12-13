//! Colour management: convert pixels from an embedded ICC profile (or a known
//! non-sRGB colour space) to sRGB with `moxcms`.

use crate::raster::{convert_format, is_gray, with_frames};
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};
use oxi_core::ir::{ColorSpace, Frame, PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};

fn profile_for(r: &Raster) -> Result<Option<ColorProfile>> {
    if let Some(icc) = &r.icc {
        let p = ColorProfile::new_from_slice(icc).map_err(|e| {
            OxiError::corrupt(
                "E-IMAGE-ICC-INVALID",
                format!("the embedded ICC profile cannot be read: {e:?}"),
            )
            .with_hint("drop it with `image.strip`, or convert with `icc=keep`")
        })?;
        return Ok(Some(p));
    }
    Ok(match r.color {
        ColorSpace::DisplayP3 => Some(ColorProfile::new_display_p3()),
        ColorSpace::AdobeRgb => Some(ColorProfile::new_adobe_rgb()),
        _ => None,
    })
}

/// Whether the raster's pixels are already sRGB (or plain gray).
pub(crate) fn is_srgb(r: &Raster) -> bool {
    r.icc.is_none() && matches!(r.color, ColorSpace::Srgb | ColorSpace::Gray)
}

/// Convert pixels to sRGB and drop the ICC profile. Gray images stay gray when
/// their profile is a gray profile.
pub(crate) fn to_srgb(ctx: &Ctx, r: &Raster) -> Result<Raster> {
    let Some(src) = profile_for(r)? else {
        return Ok(r.clone());
    };
    // Work in 8 or 16 bits.
    let work = match r.format {
        PixelFormat::RgbF32 => convert_format(ctx, r, PixelFormat::Rgb16)?,
        PixelFormat::RgbaF32 => convert_format(ctx, r, PixelFormat::Rgba16)?,
        _ => r.clone(),
    };
    let gray_data = is_gray(work.format);
    let gray_profile = src.color_space == DataColorSpace::Gray;
    let alpha = work.format.has_alpha();
    let src_layout = match (gray_data, alpha) {
        (true, false) => Layout::Gray,
        (true, true) => Layout::GrayAlpha,
        (false, false) => Layout::Rgb,
        (false, true) => Layout::Rgba,
    };
    if gray_data != gray_profile {
        ctx.warn(
            "W-IMAGE-ICC-MISMATCH",
            "the ICC profile does not match the pixel data and was ignored",
        );
        let mut out = work;
        out.icc = None;
        out.color = if gray_data {
            ColorSpace::Gray
        } else {
            ColorSpace::Srgb
        };
        return Ok(out);
    }
    let (dst, dst_layout, out_format) = if gray_data {
        (
            ColorProfile::new_gray_with_gamma(2.2),
            src_layout,
            work.format,
        )
    } else {
        (ColorProfile::new_srgb(), src_layout, work.format)
    };
    let cms_err = |e: moxcms::CmsError| {
        OxiError::unsupported(
            "E-IMAGE-ICC-TRANSFORM",
            format!("the colour transform could not be built: {e:?}"),
        )
    };
    let deep = work.format.bytes_per_sample() == 2;
    let mut frames = Vec::with_capacity(work.frames.len());
    if deep {
        let t = src
            .create_transform_16bit(src_layout, &dst, dst_layout, TransformOptions::default())
            .map_err(cms_err)?;
        for f in &work.frames {
            ctx.check_cancelled()?;
            let input: Vec<u16> = f
                .data
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_ne_bytes([c[0], c[1]]))
                .collect();
            let mut output = vec![0u16; input.len()];
            t.transform(&input, &mut output).map_err(cms_err)?;
            frames.push(Frame {
                data: output.iter().flat_map(|v| v.to_ne_bytes()).collect(),
                delay_ms: f.delay_ms,
            });
        }
    } else {
        let t = src
            .create_transform_8bit(src_layout, &dst, dst_layout, TransformOptions::default())
            .map_err(cms_err)?;
        for f in &work.frames {
            ctx.check_cancelled()?;
            let mut output = vec![0u8; f.data.len()];
            t.transform(&f.data, &mut output).map_err(cms_err)?;
            frames.push(Frame {
                data: output,
                delay_ms: f.delay_ms,
            });
        }
    }
    let mut out = with_frames(&work, work.width, work.height, out_format, frames);
    out.icc = None;
    out.color = if gray_data {
        ColorSpace::Gray
    } else {
        ColorSpace::Srgb
    };
    Ok(out)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    #[test]
    fn display_p3_red_is_out_of_srgb_gamut() {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let icc = ColorProfile::new_display_p3().encode().unwrap();
        let mut r = Raster::still(1, 1, PixelFormat::Rgb8, vec![255, 0, 0]);
        r.icc = Some(icc.into());
        let out = to_srgb(&ctx, &r).unwrap();
        assert!(out.icc.is_none());
        // P3 red clips to full sRGB red; green and blue stay near zero.
        assert!(out.frames[0].data[0] >= 250, "{:?}", out.frames[0].data);
    }

    #[test]
    fn garbage_icc_is_an_error() {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let mut r = Raster::still(1, 1, PixelFormat::Rgb8, vec![1, 2, 3]);
        r.icc = Some(oxi_core::Bytes::from_static(b"not a profile"));
        assert_eq!(to_srgb(&ctx, &r).unwrap_err().code, "E-IMAGE-ICC-INVALID");
    }
}
