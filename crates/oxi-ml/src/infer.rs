//! Forward passes through `rten`, the pure-Rust ONNX and `.rten` runtime.
//!
//! Bytes arrive already read (and, for manifest models, hash-checked) by
//! [`crate::store`]. Third-party code runs inside [`guarded`], so a panic in
//! the runtime on a hostile model becomes `E-ML-INFER` where unwinding is on.

use crate::preprocess::{WordBox, normalize_nchw, resize_bilinear};
use ocrs::{ImageSource, OcrEngine, OcrEngineParams};
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};
use rten::{Dimension, Model};
use rten_tensor::NdTensor;
use rten_tensor::prelude::*;
use std::panic::{AssertUnwindSafe, catch_unwind};

/// Square input U²-Net was trained on; used when the model leaves it open.
const MATTE_SIDE: u32 = 320;
/// Largest fixed input side accepted from a model's declared shape.
pub(crate) const MAX_MODEL_SIDE: usize = 4_096;
const IMAGENET_MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const IMAGENET_STD: [f32; 3] = [0.229, 0.224, 0.225];

pub(crate) fn infer_err(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-ML-INFER", message)
}

/// Run third-party code and turn an unwinding panic into `E-ML-INFER`.
pub(crate) fn guarded<T>(what: &str, f: impl FnOnce() -> T) -> Result<T> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|_| {
        infer_err(format!("the model runtime failed while {what}"))
            .with_hint("the model file is damaged or has an architecture this tool does not run")
    })
}

/// Parse ONNX or `.rten` bytes (the format is detected from the bytes).
pub(crate) fn load_model(name: &str, bytes: Vec<u8>) -> Result<Model> {
    guarded(&format!("loading `{name}`"), || Model::load(bytes))?.map_err(|err| {
        infer_err(format!("model `{name}` could not be loaded: {err}"))
            .with_hint("pass an ONNX (.onnx) or RTen (.rten) model file")
    })
}

/// Declared `[N, C, H, W]` input shape of the first input, if any.
pub(crate) fn input_dims(model: &Model) -> Option<Vec<Dimension>> {
    model.input_shape(0)
}

/// Declared shape of the first output, if the model states one.
pub(crate) fn output_dims(model: &Model) -> Option<Vec<Dimension>> {
    let id = model.output_ids().first().copied()?;
    model.node_info(id).and_then(|info| info.shape())
}

pub(crate) fn fixed(dim: Option<&Dimension>) -> Option<usize> {
    match dim {
        Some(Dimension::Fixed(n)) => Some(*n),
        _ => None,
    }
}

// ------------------------------------------------------------ pixel access

/// Packed RGB in `[0, 1]` and alpha in `[0, 1]` of the first frame.
pub(crate) struct Planes {
    pub(crate) rgb: Vec<f32>,
    pub(crate) alpha: Vec<f32>,
}

fn sample(format: PixelFormat, data: &[u8], index: usize) -> Result<f32> {
    let short = || OxiError::corrupt("E-ML-RASTER-SHAPE", "a pixel was cut off");
    match format.bytes_per_sample() {
        1 => data
            .get(index)
            .map(|b| f32::from(*b) / 255.0)
            .ok_or_else(short),
        2 => {
            let at = index.checked_mul(2).ok_or_else(short)?;
            let b = data.get(at..at.saturating_add(2)).ok_or_else(short)?;
            let mut buf = [0u8; 2];
            buf.copy_from_slice(b);
            Ok(f32::from(u16::from_ne_bytes(buf)) / 65_535.0)
        }
        _ => {
            let at = index.checked_mul(4).ok_or_else(short)?;
            let b = data.get(at..at.saturating_add(4)).ok_or_else(short)?;
            let mut buf = [0u8; 4];
            buf.copy_from_slice(b);
            let v = f32::from_ne_bytes(buf);
            if v.is_finite() {
                Ok(v.clamp(0.0, 1.0))
            } else {
                Err(OxiError::corrupt(
                    "E-ML-RASTER-SAMPLE",
                    "a pixel is not finite",
                ))
            }
        }
    }
}

fn pixel_count(raster: &Raster) -> Result<usize> {
    let n = u64::from(raster.width)
        .checked_mul(u64::from(raster.height))
        .ok_or_else(|| OxiError::corrupt("E-ML-RASTER-SHAPE", "image dimensions overflow"))?;
    usize::try_from(n).map_err(|_| OxiError::corrupt("E-ML-RASTER-SHAPE", "image too large"))
}

pub(crate) fn reserve<T>(len: usize, what: &str) -> Result<Vec<T>> {
    let mut v = Vec::new();
    v.try_reserve(len).map_err(|_| {
        OxiError::limit("pixels", format!("{what} does not fit in memory"))
            .with_hint("use a smaller image or raise the pixel limit")
    })?;
    Ok(v)
}

pub(crate) fn planes(ctx: &Ctx, raster: &Raster) -> Result<Planes> {
    let frame = raster
        .frames
        .first()
        .ok_or_else(|| OxiError::corrupt("E-ML-RASTER-EMPTY", "the image has no frames"))?;
    let data: &[u8] = &frame.data;
    let n = pixel_count(raster)?;
    let ch = raster.format.channels();
    let mut rgb = reserve(n.saturating_mul(3), "the RGB image")?;
    let mut alpha = reserve(n, "the alpha plane")?;
    let width = raster.width as usize;
    for i in 0..n {
        if width > 0 && i.is_multiple_of(width) {
            ctx.check_cancelled()?;
        }
        let base = i
            .checked_mul(ch)
            .ok_or_else(|| OxiError::corrupt("E-ML-RASTER-SHAPE", "image dimensions overflow"))?;
        let s = |c: usize| sample(raster.format, data, base.saturating_add(c));
        let (r, g, b, a) = match ch {
            1 => {
                let v = s(0)?;
                (v, v, v, 1.0)
            }
            2 => {
                let v = s(0)?;
                (v, v, v, s(1)?)
            }
            3 => (s(0)?, s(1)?, s(2)?, 1.0),
            _ => (s(0)?, s(1)?, s(2)?, s(3)?),
        };
        rgb.extend_from_slice(&[r, g, b]);
        alpha.push(a);
    }
    Ok(Planes { rgb, alpha })
}

// ------------------------------------------------------------- matting

/// Remove the background of the first frame of `raster` with a salient-object
/// model such as U²-Net. Returns RGBA at the input's bit depth; colour samples
/// are copied unchanged and alpha is `matte × original alpha`.
pub(crate) fn remove_background(
    ctx: &Ctx,
    model: &Model,
    raster: &Raster,
    threshold: Option<f32>,
) -> Result<Raster> {
    let (side_h, side_w) = matte_input_size(model)?;
    let src = planes(ctx, raster)?;
    let resized = resize_bilinear(ctx, &src.rgb, raster.width, raster.height, side_w, side_h)?;
    let nchw = normalize_nchw(&resized, side_w, side_h, IMAGENET_MEAN, IMAGENET_STD)?;
    drop(resized);
    let input = NdTensor::try_from_data([1, 3, side_h as usize, side_w as usize], nchw)
        .map_err(|e| OxiError::internal(format!("matte input tensor: {e}")))?;

    ctx.check_cancelled()?;
    ctx.progress(0, 1, "pass");
    let output = guarded("running the matting model", || {
        model.run_one(input.into(), None)
    })?
    .map_err(|err| {
        infer_err(format!("the matting model failed: {err}")).with_hint(
            "the model must take one [1, 3, H, W] float image and return a [1, 1, H, W] matte",
        )
    })?;
    ctx.progress(1, 1, "pass");
    ctx.check_cancelled()?;
    let tensor = output
        .into_tensor::<f32>()
        .ok_or_else(|| infer_err("the matting model's first output is not a float tensor"))?;
    let (matte, mw, mh) = first_plane(ctx, &tensor)?;
    let matte = min_max(&matte)?;
    compose(ctx, raster, &src.alpha, &matte, mw, mh, threshold)
}

/// `(height, width)` from a declared `[N, 3, H, W]` input, or 320×320.
fn matte_input_size(model: &Model) -> Result<(u32, u32)> {
    let Some(dims) = input_dims(model) else {
        return Ok((MATTE_SIDE, MATTE_SIDE));
    };
    if dims.len() != 4 {
        return Err(infer_err(format!(
            "the matting model takes a {}-dimensional input; expected [N, 3, H, W]",
            dims.len()
        )));
    }
    if let Some(c) = fixed(dims.get(1))
        && c != 3
    {
        return Err(infer_err(format!(
            "the matting model takes {c} channels; expected 3 (RGB)"
        )));
    }
    let side = |d: Option<&Dimension>| -> Result<u32> {
        match fixed(d) {
            None => Ok(MATTE_SIDE),
            Some(n) if (1..=MAX_MODEL_SIDE).contains(&n) => {
                u32::try_from(n).map_err(|_| infer_err("model input side overflows"))
            }
            Some(n) => Err(infer_err(format!(
                "the matting model declares an input side of {n}; the limit is {MAX_MODEL_SIDE}"
            ))),
        }
    };
    Ok((side(dims.get(2))?, side(dims.get(3))?))
}

/// The first `H × W` plane of an output shaped `[.., H, W]`.
fn first_plane(ctx: &Ctx, tensor: &rten_tensor::Tensor<f32>) -> Result<(Vec<f32>, u32, u32)> {
    let shape = tensor.shape();
    let ndim = shape.len();
    if ndim < 2 {
        return Err(infer_err(format!(
            "the matting model returned a {ndim}-dimensional output; expected [.., H, W]"
        )));
    }
    let mh = shape.get(ndim - 2).copied().unwrap_or(0);
    let mw = shape.get(ndim - 1).copied().unwrap_or(0);
    let (Ok(mh32), Ok(mw32)) = (u32::try_from(mh), u32::try_from(mw)) else {
        return Err(infer_err("the matting model returned an oversized matte"));
    };
    if mh32 == 0 || mw32 == 0 {
        return Err(infer_err("the matting model returned an empty matte"));
    }
    ctx.limits.check_pixels(mw32, mh32, 1)?;
    let plane = mh
        .checked_mul(mw)
        .ok_or_else(|| infer_err("the matte size overflows"))?;
    let data = tensor.to_vec();
    let first = data
        .get(..plane)
        .ok_or_else(|| infer_err("the matting model returned fewer values than its shape"))?;
    Ok((first.to_vec(), mw32, mh32))
}

/// `(v - min) / (max - min)`, so logits and probabilities both map to `[0, 1]`.
fn min_max(values: &[f32]) -> Result<Vec<f32>> {
    let mut lo = f32::INFINITY;
    let mut hi = f32::NEG_INFINITY;
    for &v in values {
        if !v.is_finite() {
            return Err(infer_err(
                "the matting model returned a value that is not finite",
            ));
        }
        lo = lo.min(v);
        hi = hi.max(v);
    }
    let span = hi - lo;
    Ok(values
        .iter()
        .map(|&v| if span > 1e-6 { (v - lo) / span } else { 0.0 })
        .collect())
}

/// Bilinear sample of a single-channel `mw × mh` plane, half-pixel centres.
fn sample_plane(plane: &[f32], mw: u32, mh: u32, sx: f32, sy: f32) -> f32 {
    let x0 = (sx.floor().max(0.0) as u32).min(mw.saturating_sub(1));
    let y0 = (sy.floor().max(0.0) as u32).min(mh.saturating_sub(1));
    let x1 = x0.saturating_add(1).min(mw.saturating_sub(1));
    let y1 = y0.saturating_add(1).min(mh.saturating_sub(1));
    let tx = (sx - x0 as f32).clamp(0.0, 1.0);
    let ty = (sy - y0 as f32).clamp(0.0, 1.0);
    let at = |x: u32, y: u32| {
        plane
            .get(y as usize * mw as usize + x as usize)
            .copied()
            .unwrap_or(0.0)
    };
    let top = at(x0, y0) + (at(x1, y0) - at(x0, y0)) * tx;
    let bot = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * tx;
    top + (bot - top) * ty
}

fn compose(
    ctx: &Ctx,
    raster: &Raster,
    alpha: &[f32],
    matte: &[f32],
    mw: u32,
    mh: u32,
    threshold: Option<f32>,
) -> Result<Raster> {
    let frame = raster
        .frames
        .first()
        .ok_or_else(|| OxiError::corrupt("E-ML-RASTER-EMPTY", "the image has no frames"))?;
    let data: &[u8] = &frame.data;
    let (out_format, bps) = match raster.format.bytes_per_sample() {
        1 => (PixelFormat::Rgba8, 1usize),
        2 => (PixelFormat::Rgba16, 2),
        _ => (PixelFormat::RgbaF32, 4),
    };
    let in_ch = raster.format.channels();
    let n = pixel_count(raster)?;
    let mut out: Vec<u8> = reserve(n.saturating_mul(4).saturating_mul(bps), "the RGBA image")?;
    let (w, h) = (raster.width, raster.height);
    let (sx_scale, sy_scale) = (mw as f32 / w as f32, mh as f32 / h as f32);
    let cut = || OxiError::corrupt("E-ML-RASTER-SHAPE", "a pixel was cut off");
    for y in 0..h {
        ctx.check_cancelled()?;
        ctx.progress(u64::from(y) + 1, u64::from(h), "row");
        let sy = (y as f32 + 0.5) * sy_scale - 0.5;
        for x in 0..w {
            let i = y as usize * w as usize + x as usize;
            let sx = (x as f32 + 0.5) * sx_scale - 0.5;
            let mut m = sample_plane(matte, mw, mh, sx, sy).clamp(0.0, 1.0);
            if let Some(t) = threshold {
                m = if m >= t { 1.0 } else { 0.0 };
            }
            let a = (m * alpha.get(i).copied().unwrap_or(1.0)).clamp(0.0, 1.0);
            // Colour: copy the original sample bytes, replicating grey.
            let base = i.checked_mul(in_ch).ok_or_else(cut)?;
            for c in 0..3 {
                let src_c = if in_ch < 3 { 0 } else { c };
                let at = base.saturating_add(src_c).saturating_mul(bps);
                let bytes = data.get(at..at.saturating_add(bps)).ok_or_else(cut)?;
                out.extend_from_slice(bytes);
            }
            match bps {
                1 => out.push((a * 255.0).round() as u8),
                2 => out.extend_from_slice(&((a * 65_535.0).round() as u16).to_ne_bytes()),
                _ => out.extend_from_slice(&a.to_ne_bytes()),
            }
        }
    }
    let mut result = Raster::still(w, h, out_format, out);
    result.color = raster.color;
    result.icc = raster.icc.clone();
    result.exif = raster.exif.clone();
    result.xmp = raster.xmp.clone();
    result.dpi = raster.dpi;
    Ok(result)
}

// ------------------------------------------------------------------- OCR

/// Fixed input sizes the OCR models were checked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct OcrShapes {
    det_h: usize,
    det_w: usize,
    /// Line height ocrs feeds the recogniser: the fixed H, or 50 when open.
    rec_h: usize,
}

/// Line height `ocrs` uses when the recogniser leaves H open.
const OCRS_OPEN_LINE_HEIGHT: usize = 50;

/// Check the shapes `ocrs` indexes into without bounds checks, so a model
/// with another architecture fails here with a message instead of in `ocrs`
/// (where a panic aborts the process in the `panic = "abort"` profiles).
fn check_ocr_shapes(det: &Model, rec: &Model) -> Result<OcrShapes> {
    let det_dims = input_dims(det).ok_or_else(|| {
        infer_err("the text-detection model does not declare its input shape")
            .with_hint("export the model with a fixed [1, 1, H, W] input")
    })?;
    let ok_det = det_dims.len() == 4
        && fixed(det_dims.get(1)).is_none_or(|c| c == 1)
        && fixed(det_dims.get(2)).is_some_and(|n| (1..=MAX_MODEL_SIDE).contains(&n))
        && fixed(det_dims.get(3)).is_some_and(|n| (1..=MAX_MODEL_SIDE).contains(&n));
    if !ok_det {
        return Err(infer_err(format!(
            "the text-detection model takes {det_dims:?}; expected [N, 1, H, W] with a fixed H and W up to {MAX_MODEL_SIDE}"
        ))
        .with_hint(DET_HINT));
    }
    let det_h = fixed(det_dims.get(2)).unwrap_or(0);
    let det_w = fixed(det_dims.get(3)).unwrap_or(0);
    // A declared output must be [N, 1, H, W] with the input's H and W.
    if let Some(out) = output_dims(det) {
        let same = |i: usize, n: usize| match out.get(i) {
            Some(Dimension::Fixed(m)) => *m == n,
            Some(Dimension::Symbolic(_)) => true,
            None => false,
        };
        if out.len() != 4 || !same(1, 1) || !same(2, det_h) || !same(3, det_w) {
            return Err(infer_err(format!(
                "the text-detection model returns {out:?}; expected [N, 1, {det_h}, {det_w}], the size of its input"
            ))
            .with_hint(DET_HINT));
        }
    }
    let rec_dims = input_dims(rec).ok_or_else(|| {
        infer_err("the text-recognition model does not declare its input shape")
            .with_hint("export the model with a [N, 1, 64, W] input")
    })?;
    let ok_rec = rec_dims.len() == 4
        && fixed(rec_dims.get(1)).is_none_or(|c| c == 1)
        && match rec_dims.get(2) {
            Some(Dimension::Fixed(n)) => (1..=512).contains(n),
            Some(Dimension::Symbolic(_)) => true,
            None => false,
        };
    if !ok_rec {
        return Err(infer_err(format!(
            "the text-recognition model takes {rec_dims:?}; expected [N, 1, H, W] with H up to 512"
        ))
        .with_hint(REC_HINT));
    }
    if let Some(out) = output_dims(rec)
        && (out.len() != 3 || matches!(out.get(2), Some(Dimension::Fixed(c)) if *c < 2))
    {
        return Err(infer_err(format!(
            "the text-recognition model returns {out:?}; expected [sequence, N, classes]"
        ))
        .with_hint(REC_HINT));
    }
    let rec_h = fixed(rec_dims.get(2)).unwrap_or(OCRS_OPEN_LINE_HEIGHT);
    Ok(OcrShapes {
        det_h,
        det_w,
        rec_h,
    })
}

const DET_HINT: &str = "ml.ocr runs ocrs-compatible models: greyscale [N, 1, H, W] in, text probability [N, 1, H, W] out";
const REC_HINT: &str = "ml.ocr runs ocrs-compatible models: greyscale line images in, [W/4, N, classes] CTC scores out";

/// Width of the line images the recogniser probe runs on.
const PROBE_LINE_WIDTH: usize = 200;

/// Run both models once on blank input and check the shapes they really
/// return. `ocrs` slices and reshapes these outputs with panicking calls, and
/// a model can declare one shape and return another.
fn probe_ocr_models(det: &Model, rec: &Model, shapes: OcrShapes) -> Result<()> {
    let blank = |dims: [usize; 4]| -> Result<NdTensor<f32, 4>> {
        let len = dims.iter().try_fold(1usize, |acc, d| acc.checked_mul(*d));
        let len = len.ok_or_else(|| infer_err("the model input size overflows"))?;
        let mut data = reserve(len, "the model check input")?;
        // ocrs pads with black (-0.5); an all-white page is the common case.
        data.resize(len, 0.5f32);
        NdTensor::try_from_data(dims, data)
            .map_err(|e| OxiError::internal(format!("probe tensor: {e}")))
    };

    let input = blank([1, 1, shapes.det_h, shapes.det_w])?;
    let out = guarded("checking the text-detection model", || {
        det.run_one(input.into(), None)
    })?
    .map_err(|err| {
        infer_err(format!("the text-detection model failed: {err}")).with_hint(DET_HINT)
    })?;
    let out = out
        .into_tensor::<f32>()
        .ok_or_else(|| infer_err("the text-detection model's output is not a float tensor"))?;
    if out.shape() != [1, 1, shapes.det_h, shapes.det_w] {
        return Err(infer_err(format!(
            "the text-detection model returned {:?} for a [1, 1, {}, {}] input; expected the same shape",
            out.shape(),
            shapes.det_h,
            shapes.det_w
        ))
        .with_hint(DET_HINT));
    }

    // Two lines, so a model that ignores the batch size is caught too.
    let input = blank([2, 1, shapes.rec_h, PROBE_LINE_WIDTH])?;
    let out = guarded("checking the text-recognition model", || {
        rec.run_one(input.into(), None)
    })?
    .map_err(|err| {
        infer_err(format!("the text-recognition model failed: {err}")).with_hint(REC_HINT)
    })?;
    let out = out
        .into_tensor::<f32>()
        .ok_or_else(|| infer_err("the text-recognition model's output is not a float tensor"))?;
    let ok = matches!(out.shape(), [seq, 2, classes] if *seq >= 1 && *seq <= PROBE_LINE_WIDTH && *classes >= 2);
    if !ok {
        return Err(infer_err(format!(
            "the text-recognition model returned {:?} for 2 line images of width {PROBE_LINE_WIDTH}; expected [sequence, 2, classes]",
            out.shape()
        ))
        .with_hint(REC_HINT));
    }
    Ok(())
}

/// Detect and recognise words with `ocrs`, returning pixel boxes.
pub(crate) fn ocr(
    ctx: &Ctx,
    raster: &Raster,
    det: Model,
    rec: Model,
    alphabet: Option<String>,
) -> Result<Vec<WordBox>> {
    let shapes = check_ocr_shapes(&det, &rec)?;
    probe_ocr_models(&det, &rec, shapes)?;
    // `ocrs` multiplies width × height in u32.
    if u64::from(raster.width) * u64::from(raster.height) > u64::from(u32::MAX) {
        return Err(OxiError::limit("pixels", "the image is too large for OCR")
            .with_hint("crop or downscale the image"));
    }
    let page = ocr_page(ctx, raster, shapes)?;

    let engine = OcrEngine::new(OcrEngineParams {
        detection_model: Some(det),
        recognition_model: Some(rec),
        alphabet,
        ..Default::default()
    })
    .map_err(|err| infer_err(format!("the OCR models could not be prepared: {err}")))?;
    let source = ImageSource::from_bytes(&page.grey, (page.width, page.height))
        .map_err(|err| OxiError::corrupt("E-ML-RASTER-SHAPE", format!("OCR input: {err}")))?;
    let input = guarded("preparing the OCR input", || engine.prepare_input(source))?
        .map_err(|err| infer_err(format!("the OCR input could not be prepared: {err}")))?;

    ctx.check_cancelled()?;
    ctx.progress(0, 2, "pass");
    let rects = guarded("detecting text", || engine.detect_words(&input))?
        .map_err(|err| infer_err(format!("text detection failed: {err}")))?;
    let mut lines = guarded("grouping text lines", || {
        engine.find_text_lines(&input, &rects)
    })?;
    let grow = box_growth(page.width, page.height, shapes);
    if grow > 0.0 {
        for rect in lines.iter_mut().flatten() {
            rect.resize(rect.width() + 2.0 * grow, rect.height() + 2.0 * grow);
        }
    }
    ctx.check_cancelled()?;
    ctx.progress(1, 2, "pass");
    let texts = guarded("recognising text", || engine.recognize_text(&input, &lines))?
        .map_err(|err| infer_err(format!("text recognition failed: {err}")))?;
    ctx.progress(2, 2, "pass");

    let mut words = Vec::new();
    for (i, line) in texts.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64 + 1, texts.len() as u64, "line");
        let Some(line) = line else { continue };
        for word in line.words() {
            if let Some(boxed) = word_box(&word, raster.width, raster.height) {
                words.push(boxed);
            }
        }
    }
    Ok(words)
}

/// Distance `ocrs` grows each detected word box by, in page pixels.
const OCRS_EXPAND_DIST: f32 = 3.0;

/// Extra growth per side for word boxes when the page was shrunk to fit the
/// detector. The detector marks a region shrunk by a few of *its* pixels and
/// ocrs adds back [`OCRS_EXPAND_DIST`] *page* pixels, which is too little once
/// the page is scaled down: boxes then clip ascenders and recognition drops
/// letters (`Hello` read as `Helo`). Adding the rest restores the margin the
/// recogniser was trained with.
fn box_growth(page_w: u32, page_h: u32, shapes: OcrShapes) -> f32 {
    if page_w == 0 || page_h == 0 {
        return 0.0;
    }
    let scale = (shapes.det_w as f32 / page_w as f32).min(shapes.det_h as f32 / page_h as f32);
    if !(scale.is_finite() && scale > 0.0 && scale < 1.0) {
        return 0.0;
    }
    // Capped so a huge page cannot make boxes swallow neighbouring lines.
    (OCRS_EXPAND_DIST / scale - OCRS_EXPAND_DIST).min(64.0)
}

/// Greyscale page handed to `ocrs`: the raster composited and padded so the
/// detector sees what it was trained on.
struct OcrPage {
    grey: Vec<u8>,
    width: u32,
    height: u32,
}

/// ITU BT.601 luma, the weights `ocrs` itself uses for RGB input.
fn luma(r: f32, g: f32, b: f32) -> f32 {
    0.299 * r + 0.587 * g + 0.114 * b
}

/// Size the page is padded to before detection. `ocrs` pads a page smaller
/// than the detector's fixed `det_w × det_h` input with *black*, which puts a
/// hard edge next to a light page that the detector reads as letters, and
/// resizes a larger page to that input *without* keeping its aspect ratio,
/// which squeezes wide text until letters merge. Padding here to at least the
/// input size, at the input's aspect ratio, makes ocrs's own pad a no-op and
/// its resize uniform. Text stays at the top-left, so word boxes keep the
/// raster's coordinates.
fn padded_size(width: u32, height: u32, det_w: usize, det_h: usize) -> Option<(u32, u32)> {
    let (dw, dh) = (u64::try_from(det_w).ok()?, u64::try_from(det_h).ok()?);
    if dw == 0 || dh == 0 {
        return None;
    }
    let w = u64::from(width).max(dw);
    let h = u64::from(height).max(dh);
    // Compare w/h with dw/dh without division.
    let (w, h) = if w.checked_mul(dh)? > h.checked_mul(dw)? {
        (w, w.checked_mul(dh)?.div_ceil(dw))
    } else {
        (h.checked_mul(dw)?.div_ceil(dh), h)
    };
    Some((u32::try_from(w).ok()?, u32::try_from(h).ok()?))
}

fn ocr_page(ctx: &Ctx, raster: &Raster, shapes: OcrShapes) -> Result<OcrPage> {
    let src = planes(ctx, raster)?;
    let (w, h) = (raster.width as usize, raster.height as usize);
    let n = pixel_count(raster)?;
    let lum = |i: usize| -> f32 {
        let at = i.saturating_mul(3);
        match src.rgb.get(at..at.saturating_add(3)) {
            Some([r, g, b]) => luma(*r, *g, *b),
            _ => 1.0,
        }
    };
    let alpha = |i: usize| src.alpha.get(i).copied().unwrap_or(1.0);

    // Transparent pixels have no colour of their own (often black, which
    // hides black text). Composite over white, or over black when the ink
    // (the opaque pixels) is light.
    let mut ink = 0.0f64;
    let mut cover = 0.0f64;
    let mut transparent = false;
    for i in 0..n {
        let a = alpha(i);
        transparent |= a < 1.0;
        ink += f64::from(a * lum(i));
        cover += f64::from(a);
    }
    let matte = if transparent && cover > 0.0 && ink / cover > 0.5 {
        0.0
    } else {
        1.0
    };
    let mut grey: Vec<f32> = reserve(n, "the OCR image")?;
    for i in 0..n {
        if w > 0 && i.is_multiple_of(w) {
            ctx.check_cancelled()?;
        }
        let a = alpha(i);
        grey.push(lum(i) * a + matte * (1.0 - a));
    }
    drop(src);

    // Pad with the page's own background: the mean of its border pixels.
    let mut edge = 0.0f64;
    let mut edges = 0u64;
    for (i, v) in grey.iter().enumerate() {
        let (x, y) = (i % w.max(1), i / w.max(1));
        if x == 0 || y == 0 || x + 1 == w || y + 1 == h {
            edge += f64::from(*v);
            edges += 1;
        }
    }
    let background = if edges > 0 {
        (edge / edges as f64) as f32
    } else {
        1.0
    };
    let to_u8 = |v: f32| (v * 255.0).round().clamp(0.0, 255.0) as u8;

    let (pw, ph) = match padded_size(raster.width, raster.height, shapes.det_w, shapes.det_h) {
        Some((pw, ph))
            if ctx.limits.check_pixels(pw, ph, 1).is_ok()
                && u64::from(pw) * u64::from(ph) <= u64::from(u32::MAX) =>
        {
            (pw, ph)
        }
        _ => {
            ctx.warn(
                "W-ML-OCR-ASPECT",
                "the page is too long and narrow to pad to the detector's shape; text detection may be less accurate",
            );
            (raster.width, raster.height)
        }
    };
    let total = (pw as usize).saturating_mul(ph as usize);
    let mut out: Vec<u8> = reserve(total, "the padded OCR image")?;
    let fill = to_u8(background);
    for y in 0..ph as usize {
        if y < h {
            let row = grey
                .get(y * w..(y + 1) * w)
                .ok_or_else(|| OxiError::internal("OCR page row out of range"))?;
            out.extend(row.iter().map(|v| to_u8(*v)));
            out.resize(
                out.len().saturating_add((pw as usize).saturating_sub(w)),
                fill,
            );
        } else {
            out.resize(out.len().saturating_add(pw as usize), fill);
        }
    }
    Ok(OcrPage {
        grey: out,
        width: pw,
        height: ph,
    })
}

fn word_box(word: &ocrs::TextWord<'_>, width: u32, height: u32) -> Option<WordBox> {
    use ocrs::TextItem;
    let mut text = String::new();
    let rects = word.chars().iter().map(|c| {
        text.push(c.char);
        (c.rect.left(), c.rect.top(), c.rect.right(), c.rect.bottom())
    });
    let rect = clamp_box(rects, width, height);
    let text = text.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let (x, y, w, h) = rect?;
    Some(WordBox {
        text,
        x,
        y,
        w,
        h,
        // ocrs does not expose per-character scores; `ocr_data` writes null.
        confidence: f32::NAN,
    })
}

/// Union of `(left, top, right, bottom)` rects clamped to a `width × height`
/// raster, as `(x, y, w, h)`. `None` when nothing is left inside the raster.
/// ocrs grows word boxes past the page edge, so this is needed for real input.
fn clamp_box(
    rects: impl Iterator<Item = (i32, i32, i32, i32)>,
    width: u32,
    height: u32,
) -> Option<(f32, f32, f32, f32)> {
    let mut acc: Option<(i32, i32, i32, i32)> = None;
    for (l, t, r, b) in rects {
        acc = Some(match acc {
            None => (l, t, r, b),
            Some((al, at, ar, ab)) => (al.min(l), at.min(t), ar.max(r), ab.max(b)),
        });
    }
    let (l, t, r, b) = acc?;
    let w = i64::from(width);
    let h = i64::from(height);
    let l = i64::from(l).clamp(0, w);
    let r = i64::from(r).clamp(0, w);
    let t = i64::from(t).clamp(0, h);
    let b = i64::from(b).clamp(0, h);
    if r <= l || b <= t {
        return None;
    }
    Some((l as f32, t as f32, (r - l) as f32, (b - t) as f32))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::{OcrShapes, box_growth, clamp_box, padded_size};

    #[test]
    fn word_boxes_grow_only_when_the_page_was_shrunk() {
        let shapes = OcrShapes {
            det_h: 800,
            det_w: 600,
            rec_h: 64,
        };
        assert_eq!(box_growth(600, 800, shapes), 0.0);
        assert_eq!(box_growth(300, 400, shapes), 0.0);
        let g = box_growth(1200, 1600, shapes);
        assert!((g - 3.0).abs() < 1e-4, "{g}");
        assert_eq!(box_growth(600_000, 800_000, shapes), 64.0);
        assert_eq!(box_growth(0, 10, shapes), 0.0);
    }

    #[test]
    fn pages_are_padded_to_the_detector_shape() {
        // ocrs detector: 600 wide, 800 high.
        // Small page: padded to the input size, no resize at all.
        assert_eq!(padded_size(300, 100, 600, 800), Some((600, 800)));
        // Wide page: taller, so the resize to 600x800 is uniform.
        assert_eq!(padded_size(2048, 512, 600, 800), Some((2048, 2731)));
        // Tall page: wider.
        assert_eq!(padded_size(600, 2000, 600, 800), Some((1500, 2000)));
        // Exactly the aspect ratio: unchanged.
        assert_eq!(padded_size(1200, 1600, 600, 800), Some((1200, 1600)));
        assert_eq!(padded_size(10, 10, 0, 800), None);
        // Overflow is None, not a panic.
        assert_eq!(padded_size(u32::MAX, 1, 1, usize::MAX), None);
    }

    #[test]
    fn boxes_are_clamped_to_the_raster() {
        // Observed from ocrs: x of -3 and a height past the bottom edge.
        let got = clamp_box([(-3, 10, 40, 30), (35, 5, 60, 900)].into_iter(), 100, 50);
        assert_eq!(got, Some((0.0, 5.0, 60.0, 45.0)));
        // Entirely inside: unchanged union.
        let got = clamp_box([(10, 10, 20, 20)].into_iter(), 100, 50);
        assert_eq!(got, Some((10.0, 10.0, 10.0, 10.0)));
    }

    #[test]
    fn boxes_outside_or_with_zero_area_are_dropped() {
        assert_eq!(clamp_box([(-20, 0, -5, 10)].into_iter(), 100, 50), None);
        assert_eq!(clamp_box([(120, 0, 130, 10)].into_iter(), 100, 50), None);
        assert_eq!(clamp_box([(10, 10, 10, 20)].into_iter(), 100, 50), None);
        assert_eq!(clamp_box([(10, 60, 20, 70)].into_iter(), 100, 50), None);
        assert_eq!(clamp_box(std::iter::empty(), 100, 50), None);
        assert_eq!(clamp_box([(0, 0, 10, 10)].into_iter(), 0, 0), None);
    }

    #[test]
    fn extreme_coordinates_do_not_overflow() {
        let got = clamp_box([(i32::MIN, i32::MIN, i32::MAX, i32::MAX)].into_iter(), 7, 9);
        assert_eq!(got, Some((0.0, 0.0, 7.0, 9.0)));
    }
}
