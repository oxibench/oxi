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
const MAX_MODEL_SIDE: usize = 4_096;
const IMAGENET_MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const IMAGENET_STD: [f32; 3] = [0.229, 0.224, 0.225];

fn infer_err(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-ML-INFER", message)
}

/// Run third-party code and turn an unwinding panic into `E-ML-INFER`.
fn guarded<T>(what: &str, f: impl FnOnce() -> T) -> Result<T> {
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
fn input_dims(model: &Model) -> Option<Vec<Dimension>> {
    model.input_shape(0)
}

fn fixed(dim: Option<&Dimension>) -> Option<usize> {
    match dim {
        Some(Dimension::Fixed(n)) => Some(*n),
        _ => None,
    }
}

// ------------------------------------------------------------ pixel access

/// Packed RGB in `[0, 1]` and alpha in `[0, 1]` of the first frame.
struct Planes {
    rgb: Vec<f32>,
    alpha: Vec<f32>,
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

fn reserve<T>(len: usize, what: &str) -> Result<Vec<T>> {
    let mut v = Vec::new();
    v.try_reserve(len).map_err(|_| {
        OxiError::limit("pixels", format!("{what} does not fit in memory"))
            .with_hint("use a smaller image or raise the pixel limit")
    })?;
    Ok(v)
}

fn planes(ctx: &Ctx, raster: &Raster) -> Result<Planes> {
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

/// Check the shapes `ocrs` indexes into without bounds checks, so a model
/// with another architecture fails here with a message instead of in `ocrs`.
fn check_ocr_shapes(det: &Model, rec: &Model) -> Result<()> {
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
        .with_hint("ml.ocr runs ocrs-compatible models: greyscale [N, 1, H, W] in, text probability [N, 1, H, W] out"));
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
        .with_hint("ml.ocr runs ocrs-compatible models: greyscale line images in, [W/4, N, classes] CTC scores out"));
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
    check_ocr_shapes(&det, &rec)?;
    // `ocrs` multiplies width × height in u32.
    if u64::from(raster.width) * u64::from(raster.height) > u64::from(u32::MAX) {
        return Err(OxiError::limit("pixels", "the image is too large for OCR")
            .with_hint("crop or downscale the image"));
    }
    let src = planes(ctx, raster)?;
    let mut rgb8: Vec<u8> = reserve(src.rgb.len(), "the OCR image")?;
    rgb8.extend(
        src.rgb
            .iter()
            .map(|v| (v * 255.0).round().clamp(0.0, 255.0) as u8),
    );
    drop(src);

    let engine = OcrEngine::new(OcrEngineParams {
        detection_model: Some(det),
        recognition_model: Some(rec),
        alphabet,
        ..Default::default()
    })
    .map_err(|err| infer_err(format!("the OCR models could not be prepared: {err}")))?;
    let source = ImageSource::from_bytes(&rgb8, (raster.width, raster.height))
        .map_err(|err| OxiError::corrupt("E-ML-RASTER-SHAPE", format!("OCR input: {err}")))?;
    let input = guarded("preparing the OCR input", || engine.prepare_input(source))?
        .map_err(|err| infer_err(format!("the OCR input could not be prepared: {err}")))?;

    ctx.check_cancelled()?;
    ctx.progress(0, 2, "pass");
    let rects = guarded("detecting text", || engine.detect_words(&input))?
        .map_err(|err| infer_err(format!("text detection failed: {err}")))?;
    let lines = guarded("grouping text lines", || {
        engine.find_text_lines(&input, &rects)
    })?;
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
            if let Some(boxed) = word_box(&word) {
                words.push(boxed);
            }
        }
    }
    Ok(words)
}

fn word_box(word: &ocrs::TextWord<'_>) -> Option<WordBox> {
    use ocrs::TextItem;
    let chars = word.chars();
    let first = chars.first()?;
    let (mut l, mut t, mut r, mut b) = (
        first.rect.left(),
        first.rect.top(),
        first.rect.right(),
        first.rect.bottom(),
    );
    let mut text = String::new();
    for c in chars {
        l = l.min(c.rect.left());
        t = t.min(c.rect.top());
        r = r.max(c.rect.right());
        b = b.max(c.rect.bottom());
        text.push(c.char);
    }
    let text = text.trim().to_string();
    if text.is_empty() {
        return None;
    }
    Some(WordBox {
        text,
        x: l as f32,
        y: t as f32,
        w: r.saturating_sub(l).max(0) as f32,
        h: b.saturating_sub(t).max(0) as f32,
        // ocrs does not expose per-character scores; `ocr_data` writes null.
        confidence: f32::NAN,
    })
}
