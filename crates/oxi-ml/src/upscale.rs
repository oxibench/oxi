//! Super-resolution through `rten`: tiled, with feathered overlaps.
//!
//! The image is cut into tiles of `tile` input pixels. Each tile is run with
//! `PAD` extra pixels of context on every side (edge pixels are repeated past
//! the border), and neighbouring tiles overlap by `2 × PAD`. In the overlap,
//! each tile's weight falls linearly to zero at its window edge, so the
//! weights of two neighbours sum to one and no seam is visible. Tiles are
//! processed one row at a time into a band of output rows that is written
//! out as soon as no later tile can touch it, so memory stays near the size
//! of the output image.
//!
//! A model that upscales by more than `scale` (a 4× model for `scale=2`) has
//! each tile's output reduced with an area (box) filter before blending.

use crate::infer::{
    MAX_MODEL_SIDE, fixed, guarded, infer_err, input_dims, output_dims, planes, reserve,
};
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};
use rten::{Dimension, Model};
use rten_tensor::NdTensor;
use rten_tensor::prelude::*;

/// Context pixels on each side of a tile, in input pixels.
const PAD: u32 = 16;
/// Largest model factor accepted.
const MAX_FACTOR: u32 = 8;
/// Side of the probe image run once to learn the factor of an open-shape model.
const PROBE_SIDE: u32 = 16;
/// Smallest fixed input side accepted from a model.
const MIN_FIXED_SIDE: usize = 8;

/// A super-resolution model whose shapes were checked on a probe input.
pub(crate) struct SrModel<'a> {
    model: &'a Model,
    /// Output side / input side.
    factor: u32,
    /// Fixed input `(height, width)` sides, if the model declares them.
    fixed_h: Option<u32>,
    fixed_w: Option<u32>,
}

impl SrModel<'_> {
    /// The model's upscaling factor.
    pub(crate) fn factor(&self) -> u32 {
        self.factor
    }
}

/// Check the declared input / output shapes of `model`, then run it once on a
/// small grey probe to learn its factor and confirm the output is
/// `[1, 3, H × f, W × f]` and finite.
pub(crate) fn check_model(model: &Model) -> Result<SrModel<'_>> {
    let mut fixed_h = None;
    let mut fixed_w = None;
    if let Some(dims) = input_dims(model) {
        if dims.len() != 4 {
            return Err(shape_err(format!(
                "the upscaling model takes a {}-dimensional input; expected [1, 3, H, W]",
                dims.len()
            )));
        }
        if fixed(dims.first()).is_some_and(|n| n != 1) {
            return Err(shape_err(format!(
                "the upscaling model takes {dims:?}; expected a batch of 1"
            )));
        }
        if fixed(dims.get(1)).is_some_and(|c| c != 3) {
            return Err(shape_err(format!(
                "the upscaling model takes {dims:?}; expected 3 channels (RGB)"
            )));
        }
        let side = |d: Option<&Dimension>| -> Result<Option<u32>> {
            match fixed(d) {
                None => Ok(None),
                Some(n) if (MIN_FIXED_SIDE..=MAX_MODEL_SIDE).contains(&n) => u32::try_from(n)
                    .map(Some)
                    .map_err(|_| shape_err("the model's input side overflows")),
                Some(n) => Err(shape_err(format!(
                    "the upscaling model declares an input side of {n}; expected {MIN_FIXED_SIDE} to {MAX_MODEL_SIDE}"
                ))),
            }
        };
        fixed_h = side(dims.get(2))?;
        fixed_w = side(dims.get(3))?;
    }
    if let Some(out) = output_dims(model)
        && (out.len() != 4 || fixed(out.get(1)).is_some_and(|c| c != 3))
    {
        return Err(shape_err(format!(
            "the upscaling model returns {out:?}; expected [1, 3, H, W]"
        )));
    }
    let ph = fixed_h.unwrap_or(PROBE_SIDE);
    let pw = fixed_w.unwrap_or(PROBE_SIDE);
    let (ph_us, pw_us) = (ph as usize, pw as usize);
    let len = ph_us.saturating_mul(pw_us).saturating_mul(3);
    let mut data = reserve::<f32>(len, "the probe image")?;
    for i in 0..len {
        // A gentle ramp, so the model sees something other than a flat field.
        data.push(0.25 + 0.5 * (i % 97) as f32 / 96.0);
    }
    let input = NdTensor::try_from_data([1, 3, ph_us, pw_us], data)
        .map_err(|e| OxiError::internal(format!("probe tensor: {e}")))?;
    let out = run_tile(model, input)?;
    let shape = out.shape().to_vec();
    let factor = match shape.as_slice() {
        [1, 3, oh, ow]
            if *oh > 0 && oh % ph_us == 0 && ow % pw_us == 0 && oh / ph_us == ow / pw_us =>
        {
            u32::try_from(oh / ph_us).unwrap_or(u32::MAX)
        }
        _ => {
            return Err(shape_err(format!(
                "on a [1, 3, {ph}, {pw}] input the upscaling model returned {shape:?}; expected [1, 3, {ph}·f, {pw}·f]"
            )));
        }
    };
    if !(2..=MAX_FACTOR).contains(&factor) {
        return Err(shape_err(format!(
            "the upscaling model scales by {factor}; expected 2 to {MAX_FACTOR}"
        )));
    }
    if out.iter().any(|v| !v.is_finite()) {
        return Err(infer_err(
            "the upscaling model returned a value that is not finite on a plain test image",
        ));
    }
    Ok(SrModel {
        model,
        factor,
        fixed_h,
        fixed_w,
    })
}

fn shape_err(message: impl Into<String>) -> OxiError {
    infer_err(message).with_hint(
        "the model must take one [1, 3, H, W] RGB float image in [0, 1] and return [1, 3, H·f, W·f]",
    )
}

fn run_tile(model: &Model, input: NdTensor<f32, 4>) -> Result<rten_tensor::Tensor<f32>> {
    let output = guarded("running the upscaling model", || {
        model.run_one(input.into(), None)
    })?
    .map_err(|err| infer_err(format!("the upscaling model failed: {err}")))?;
    output
        .into_tensor::<f32>()
        .ok_or_else(|| infer_err("the upscaling model's first output is not a float tensor"))
}

/// Tile geometry along one axis.
#[derive(Debug, Clone, Copy)]
struct Axis {
    /// Core tile side (the stride between tiles).
    core: u32,
    /// Context on each side.
    pad: u32,
    /// Fixed window side, if the model demands one.
    window: Option<u32>,
}

impl Axis {
    fn new(fixed: Option<u32>, tile: u32) -> Self {
        match fixed {
            Some(side) => {
                let pad = (side / 4).min(PAD);
                Self {
                    core: side.saturating_sub(pad.saturating_mul(2)).max(1),
                    pad,
                    window: Some(side),
                }
            }
            None => Self {
                core: tile.max(PAD.saturating_mul(2)),
                pad: PAD,
                window: None,
            },
        }
    }

    /// Window side for a tile whose core is `len` pixels.
    fn window_len(self, len: u32) -> u32 {
        self.window
            .unwrap_or_else(|| len.saturating_add(self.pad.saturating_mul(2)))
    }

    fn tiles(self, size: u32) -> u64 {
        u64::from(size).div_ceil(u64::from(self.core.max(1)))
    }
}

/// Weight of a sample `u` input pixels into a window of `len` pixels: rises
/// linearly from 0 at the edges to 1 at `2 × pad` inside.
fn ramp(u: f32, len: f32, pad: u32) -> f32 {
    let d = u.min(len - u);
    let span = (2 * pad.max(1)) as f32;
    (d / span).clamp(1e-4, 1.0)
}

/// Upscale the first frame of `raster` by `scale` (which must divide the
/// model's factor). Returns the input's pixel format at `scale ×` the size.
pub(crate) fn upscale(
    ctx: &Ctx,
    sr: &SrModel<'_>,
    raster: &Raster,
    scale: u32,
    tile: u32,
) -> Result<Raster> {
    if scale == 0 || !sr.factor.is_multiple_of(scale) {
        return Err(OxiError::usage(
            "E-ML-SCALE",
            format!(
                "the model upscales by {}; scale {scale} is not a divisor of that",
                sr.factor
            ),
        )
        .with_hint(format!(
            "use scale {} with this model, or a model whose factor is a multiple of {scale}",
            sr.factor
        )));
    }
    let reduce = sr.factor / scale;
    let (w, h) = (raster.width, raster.height);
    let too_big = || {
        OxiError::limit("pixels", "the upscaled image size overflows")
            .with_hint("use a smaller image or scale")
    };
    let out_w = w.checked_mul(scale).ok_or_else(too_big)?;
    let out_h = h.checked_mul(scale).ok_or_else(too_big)?;
    ctx.limits.check_pixels(out_w, out_h, 1)?;
    if w == 0 || h == 0 {
        return Err(OxiError::corrupt(
            "E-ML-RASTER-EMPTY",
            "the image has no pixels",
        ));
    }

    let src = planes(ctx, raster)?;
    let has_alpha = matches!(raster.format.channels(), 2 | 4);
    let ax = Axis::new(sr.fixed_w, tile);
    let ay = Axis::new(sr.fixed_h, tile);
    let total = ax.tiles(w).saturating_mul(ay.tiles(h));

    let out_ch = raster.format.channels();
    let bps = raster.format.bytes_per_sample();
    let out_len = (out_w as usize)
        .checked_mul(out_h as usize)
        .and_then(|n| n.checked_mul(out_ch))
        .and_then(|n| n.checked_mul(bps))
        .ok_or_else(too_big)?;
    let mut out: Vec<u8> = reserve(out_len, "the upscaled image")?;

    let ow = out_w as usize;
    // Band of unfinished output rows: RGB sums and weight sums.
    let mut band_start: u32 = 0;
    let mut acc: Vec<f32> = Vec::new();
    let mut wsum: Vec<f32> = Vec::new();
    let mut done: u64 = 0;
    ctx.progress(0, total, "tile");

    let mut ty: u32 = 0;
    while ty < h {
        let ch = ay.core.min(h - ty);
        let wy0 = i64::from(ty) - i64::from(ay.pad);
        let win_h = ay.window_len(ch);
        let last_row = ty.saturating_add(ay.core) >= h;
        // Output rows this tile row writes end here.
        let end = (u64::from(ty) + u64::from(ch) + u64::from(ay.pad))
            .saturating_mul(u64::from(scale))
            .min(u64::from(out_h)) as u32;
        let rows = (end - band_start) as usize;
        let need = rows.checked_mul(ow).ok_or_else(too_big)?;
        grow(&mut wsum, need)?;
        grow(&mut acc, need.checked_mul(3).ok_or_else(too_big)?)?;

        let mut tx: u32 = 0;
        while tx < w {
            ctx.check_cancelled()?;
            let cw = ax.core.min(w - tx);
            let wx0 = i64::from(tx) - i64::from(ax.pad);
            let win_w = ax.window_len(cw);
            let input = window(&src.rgb, w, h, wx0, wy0, win_w, win_h)?;
            let output = run_tile(sr.model, input)?;
            let f = sr.factor as usize;
            let (mh, mw) = (win_h as usize * f, win_w as usize * f);
            if output.shape() != [1, 3, mh, mw] {
                return Err(shape_err(format!(
                    "on a [1, 3, {win_h}, {win_w}] tile the upscaling model returned {:?}; expected [1, 3, {mh}, {mw}]",
                    output.shape()
                )));
            }
            let data = output.to_vec();
            blend(
                &data,
                Tile {
                    wx0,
                    wy0,
                    win_w,
                    win_h,
                    pad_x: ax.pad,
                    pad_y: ay.pad,
                },
                scale,
                reduce,
                Band {
                    start: band_start,
                    end,
                    width: out_w,
                },
                &mut acc,
                &mut wsum,
            )?;
            done += 1;
            ctx.progress(done, total, "tile");
            tx = tx.saturating_add(ax.core);
        }

        // Rows the next tile row cannot reach are final.
        let final_end = if last_row {
            out_h
        } else {
            (u64::from(ty) + u64::from(ay.core) - u64::from(ay.pad))
                .saturating_mul(u64::from(scale))
                .min(u64::from(out_h)) as u32
        };
        let ready = (final_end.saturating_sub(band_start) as usize).saturating_mul(ow);
        write_rows(
            &acc[..ready.saturating_mul(3).min(acc.len())],
            &wsum[..ready.min(wsum.len())],
            raster.format,
            &mut out,
        );
        acc.drain(..ready.saturating_mul(3).min(acc.len()));
        wsum.drain(..ready.min(wsum.len()));
        band_start = final_end;
        ty = ty.saturating_add(ay.core);
    }
    if has_alpha {
        fill_alpha(ctx, &src.alpha, w, h, out_w, out_h, raster.format, &mut out)?;
    }
    if out.len() != out_len {
        return Err(OxiError::internal(format!(
            "upscale wrote {} bytes, expected {out_len}",
            out.len()
        )));
    }
    let mut result = Raster::still(out_w, out_h, raster.format, out);
    result.color = raster.color;
    result.icc = raster.icc.clone();
    result.exif = raster.exif.clone();
    result.xmp = raster.xmp.clone();
    result.dpi = raster
        .dpi
        .map(|(x, y)| (x * scale as f32, y * scale as f32));
    Ok(result)
}

fn grow(v: &mut Vec<f32>, len: usize) -> Result<()> {
    if v.len() < len {
        v.try_reserve(len - v.len()).map_err(|_| {
            OxiError::limit("pixels", "the upscaling buffer does not fit in memory")
                .with_hint("use a smaller image or tile")
        })?;
        v.resize(len, 0.0);
    }
    Ok(())
}

/// `[1, 3, win_h, win_w]` crop of packed RGB starting at `(x0, y0)`, with
/// coordinates outside the image clamped to the nearest edge pixel.
fn window(
    rgb: &[f32],
    w: u32,
    h: u32,
    x0: i64,
    y0: i64,
    win_w: u32,
    win_h: u32,
) -> Result<NdTensor<f32, 4>> {
    let (ww, wh) = (win_w as usize, win_h as usize);
    let plane = ww.saturating_mul(wh);
    let mut data = reserve::<f32>(plane.saturating_mul(3), "a tile")?;
    data.resize(plane.saturating_mul(3), 0.0);
    let max_x = i64::from(w) - 1;
    let max_y = i64::from(h) - 1;
    for j in 0..wh {
        let sy = (y0 + j as i64).clamp(0, max_y) as usize;
        for i in 0..ww {
            let sx = (x0 + i as i64).clamp(0, max_x) as usize;
            let at = (sy * w as usize + sx) * 3;
            let px = rgb
                .get(at..at + 3)
                .ok_or_else(|| OxiError::internal("tile read past the image"))?;
            let o = j * ww + i;
            for (c, v) in px.iter().enumerate() {
                if let Some(slot) = data.get_mut(c * plane + o) {
                    *slot = *v;
                }
            }
        }
    }
    NdTensor::try_from_data([1, 3, wh, ww], data)
        .map_err(|e| OxiError::internal(format!("tile tensor: {e}")))
}

/// Where a tile's window sits, in input pixels.
#[derive(Debug, Clone, Copy)]
struct Tile {
    wx0: i64,
    wy0: i64,
    win_w: u32,
    win_h: u32,
    pad_x: u32,
    pad_y: u32,
}

/// Output rows `[start, end)` held in the accumulation buffers.
#[derive(Debug, Clone, Copy)]
struct Band {
    start: u32,
    end: u32,
    width: u32,
}

/// Add one tile's output (NCHW at `scale × reduce`) into the band, reduced
/// by `reduce` with a box filter and weighted by the overlap ramp.
fn blend(
    data: &[f32],
    t: Tile,
    scale: u32,
    reduce: u32,
    band: Band,
    acc: &mut [f32],
    wsum: &mut [f32],
) -> Result<()> {
    let r = reduce as usize;
    let mw = t.win_w as usize * scale as usize * r;
    let mh = t.win_h as usize * scale as usize * r;
    let plane = mw * mh;
    let tw = t.win_w as usize * scale as usize;
    let th = t.win_h as usize * scale as usize;
    let ox0 = t.wx0 * i64::from(scale);
    let oy0 = t.wy0 * i64::from(scale);
    let inv = 1.0 / (r * r) as f32;
    let sf = scale as f32;
    let not_finite = || infer_err("the upscaling model returned a value that is not finite");
    for j in 0..th {
        let oy = oy0 + j as i64;
        if oy < i64::from(band.start) || oy >= i64::from(band.end) {
            continue;
        }
        let row = (oy - i64::from(band.start)) as usize;
        let wy = ramp((j as f32 + 0.5) / sf, t.win_h as f32, t.pad_y);
        for i in 0..tw {
            let ox = ox0 + i as i64;
            if ox < 0 || ox >= i64::from(band.width) {
                continue;
            }
            let wx = ramp((i as f32 + 0.5) / sf, t.win_w as f32, t.pad_x);
            let weight = wx * wy;
            let at = row * band.width as usize + ox as usize;
            for c in 0..3 {
                let mut sum = 0.0f32;
                for b in 0..r {
                    let base = c * plane + (j * r + b) * mw + i * r;
                    let vals = data.get(base..base + r).ok_or_else(not_finite)?;
                    for v in vals {
                        if !v.is_finite() {
                            return Err(not_finite());
                        }
                        sum += v;
                    }
                }
                if let Some(slot) = acc.get_mut(at * 3 + c) {
                    *slot += sum * inv * weight;
                }
            }
            if let Some(slot) = wsum.get_mut(at) {
                *slot += weight;
            }
        }
    }
    Ok(())
}

/// Normalise finished rows and append them in `format` (alpha left at 1; it
/// is overwritten by [`fill_alpha`]).
fn write_rows(acc: &[f32], wsum: &[f32], format: PixelFormat, out: &mut Vec<u8>) {
    let ch = format.channels();
    let bps = format.bytes_per_sample();
    for (px, ws) in acc.as_chunks::<3>().0.iter().zip(wsum) {
        let k = if *ws > 0.0 { 1.0 / ws } else { 0.0 };
        let mut rgb = [0.0f32; 3];
        for (dst, v) in rgb.iter_mut().zip(px) {
            *dst = (v * k).clamp(0.0, 1.0);
        }
        let grey = (rgb[0] + rgb[1] + rgb[2]) / 3.0;
        let vals: &[f32] = match ch {
            1 | 2 => std::slice::from_ref(&grey),
            _ => &rgb,
        };
        for &v in vals {
            push(out, v, bps);
        }
        if matches!(ch, 2 | 4) {
            push(out, 1.0, bps);
        }
    }
}

fn push(out: &mut Vec<u8>, v: f32, bps: usize) {
    match bps {
        1 => out.push((v * 255.0).round() as u8),
        2 => out.extend_from_slice(&((v * 65_535.0).round() as u16).to_ne_bytes()),
        _ => out.extend_from_slice(&v.to_ne_bytes()),
    }
}

/// Catmull-Rom weights for the four taps around fractional offset `t`.
fn cubic_weights(t: f32) -> [f32; 4] {
    let t2 = t * t;
    let t3 = t2 * t;
    [
        0.5 * (-t3 + 2.0 * t2 - t),
        0.5 * (3.0 * t3 - 5.0 * t2 + 2.0),
        0.5 * (-3.0 * t3 + 4.0 * t2 + t),
        0.5 * (t3 - t2),
    ]
}

/// Taps and weights of a half-pixel bicubic map from `src` to `dst` samples.
fn cubic_taps(src: u32, dst: u32) -> Vec<([usize; 4], [f32; 4])> {
    let scale = src as f32 / dst as f32;
    let max = i64::from(src) - 1;
    (0..dst)
        .map(|d| {
            let s = (d as f32 + 0.5) * scale - 0.5;
            let base = s.floor();
            let w = cubic_weights(s - base);
            let b = base as i64;
            let idx = [b - 1, b, b + 1, b + 2].map(|i| i.clamp(0, max) as usize);
            (idx, w)
        })
        .collect()
}

/// Bicubic upscale of one plane (values clamped to `[0, 1]`).
pub(crate) fn bicubic_plane(
    ctx: &Ctx,
    plane: &[f32],
    w: u32,
    h: u32,
    dw: u32,
    dh: u32,
) -> Result<Vec<f32>> {
    let xs = cubic_taps(w, dw);
    let ys = cubic_taps(h, dh);
    let n = (dw as usize).saturating_mul(dh as usize);
    let mut out = reserve::<f32>(n, "the upscaled plane")?;
    // Horizontal pass on the source rows first, then vertical.
    let mut rows = reserve::<f32>((dw as usize).saturating_mul(h as usize), "a resize buffer")?;
    for y in 0..h as usize {
        let src = plane
            .get(y * w as usize..(y + 1) * w as usize)
            .ok_or_else(|| OxiError::internal("resize read past the plane"))?;
        for (idx, wt) in &xs {
            let mut v = 0.0;
            for k in 0..4 {
                v += src.get(idx[k]).copied().unwrap_or(0.0) * wt[k];
            }
            rows.push(v);
        }
    }
    for (y, (idx, wt)) in ys.iter().enumerate() {
        if y % 64 == 0 {
            ctx.check_cancelled()?;
        }
        for x in 0..dw as usize {
            let mut v = 0.0;
            for k in 0..4 {
                v += rows.get(idx[k] * dw as usize + x).copied().unwrap_or(0.0) * wt[k];
            }
            out.push(v.clamp(0.0, 1.0));
        }
    }
    Ok(out)
}

/// Bicubic-upscale `alpha` and write it into the alpha samples of `out`.
#[allow(clippy::too_many_arguments)]
fn fill_alpha(
    ctx: &Ctx,
    alpha: &[f32],
    w: u32,
    h: u32,
    dw: u32,
    dh: u32,
    format: PixelFormat,
    out: &mut [u8],
) -> Result<()> {
    let up = bicubic_plane(ctx, alpha, w, h, dw, dh)?;
    let ch = format.channels();
    let bps = format.bytes_per_sample();
    let stride = ch * bps;
    let off = (ch - 1) * bps;
    let mut tmp = Vec::with_capacity(4);
    for (i, a) in up.iter().enumerate() {
        tmp.clear();
        push(&mut tmp, *a, bps);
        let at = i * stride + off;
        let dst = out
            .get_mut(at..at + bps)
            .ok_or_else(|| OxiError::internal("alpha write past the image"))?;
        dst.copy_from_slice(&tmp);
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn ramp_weights_of_neighbours_sum_to_one_in_the_overlap() {
        // Tile A window [0, 64), tile B window [32, 96) with pad 16: overlap
        // is [32, 64).
        for u in 32..64 {
            let p = u as f32 + 0.5;
            let a = ramp(p, 64.0, 16);
            let b = ramp(p - 32.0, 64.0, 16);
            assert!((a + b - 1.0).abs() < 1e-3, "{u}: {a} + {b}");
        }
    }

    #[test]
    fn cubic_weights_sum_to_one() {
        for k in 0..10 {
            let w = cubic_weights(k as f32 / 10.0);
            assert!((w.iter().sum::<f32>() - 1.0).abs() < 1e-5);
        }
    }

    #[test]
    fn bicubic_keeps_a_flat_plane_flat() {
        let ctx = Ctx::new(std::sync::Arc::new(oxi_core::Registry::new()));
        let out = bicubic_plane(&ctx, &[0.25; 6], 3, 2, 12, 8).unwrap();
        assert_eq!(out.len(), 96);
        assert!(out.iter().all(|v| (v - 0.25).abs() < 1e-5));
    }
}
