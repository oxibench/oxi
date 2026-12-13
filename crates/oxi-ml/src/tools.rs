//! The `ml.*` tools. Inference returns `E-ML-NOT-IMPLEMENTED`.

use crate::error::not_implemented;
use crate::manifest::{manifest, model};
use crate::store::{self, FileSpec};
use oxi_core::ir::{Audio, PixelFormat, Raster};
use oxi_core::{
    Cost, Ctx, IrKind, Kind, Options, OxiError, Registry, Result, Role, Signature, Stability, Tool,
    ToolOptions, Value,
};
use std::path::PathBuf;
use std::sync::Arc;

pub(crate) fn register(reg: &mut Registry) {
    reg.add(ModelsTool);
    reg.add(OcrTool);
    reg.add(RemoveBackgroundTool);
    reg.add(UpscaleTool);
    reg.add(TranscribeTool);
}

#[derive(ToolOptions, Debug)]
struct ModelsOpts {
    /// Directory of model files. When omitted, every model is reported missing.
    model_dir: Option<PathBuf>,
}

#[derive(ToolOptions, Debug)]
struct OcrOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
    /// Recognition language. Only English weights are shipped.
    #[opt(default = "eng")]
    lang: String,
}

#[derive(ToolOptions, Debug)]
struct BackgroundOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
}

#[derive(ToolOptions, Debug)]
struct UpscaleOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
    /// Scale factor, 2 or 4.
    #[opt(default = 2, range = 2..=4)]
    scale: u32,
}

#[derive(ToolOptions, Debug)]
struct TranscribeOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
    /// Language hint, or `auto`.
    #[opt(default = "auto")]
    language: String,
    /// Also write captions once a transcript exists: `none`, `srt` or `vtt`.
    #[opt(default = "none", choices = ["none", "srt", "vtt"])]
    subtitle: String,
}

struct ModelsTool;
struct OcrTool;
struct RemoveBackgroundTool;
struct UpscaleTool;
struct TranscribeTool;

impl Tool for ModelsTool {
    fn id(&self) -> &'static str {
        "ml.models"
    }
    fn summary(&self) -> &'static str {
        "List manifest models, their size and licence, and whether model_dir holds a matching file"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        ModelsOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Experimental
    }
    fn estimate(&self, _: Option<&oxi_core::ProbeReport>) -> Cost {
        Cost {
            lossy: false,
            time: 5,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, _inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = ModelsOpts::from_options(opts)?;
        if let Some(dir) = &opts.model_dir {
            match std::fs::metadata(dir) {
                Ok(meta) if meta.is_dir() => {}
                Ok(_) => {
                    return Err(OxiError::usage(
                        "E-ML-MODEL-PATH",
                        format!("model directory `{}` is not a directory", dir.display()),
                    )
                    .with_hint("pass a directory as model_dir"));
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    return Err(OxiError::io(
                        format!("model directory {}", dir.display()),
                        err,
                    ));
                }
            }
        }
        let mut models = Vec::new();
        for entry in manifest() {
            ctx.check_cancelled()?;
            let mut files = Vec::new();
            let mut present = true;
            let mut valid = true;
            for file in entry.files {
                let state = store::inspect_file(
                    ctx,
                    opts.model_dir.as_deref(),
                    &FileSpec {
                        name: file.name,
                        bytes: file.bytes,
                        sha256: file.sha256,
                        url: file.url,
                    },
                )?;
                present &= state.present;
                valid &= state.valid;
                files.push(serde_json::json!({
                    "name": file.name,
                    "size": file.bytes,
                    "sha256": file.sha256,
                    "url": file.url,
                    "present": state.present,
                    "valid": state.valid,
                    "reason": state.reason,
                }));
            }
            if entry.files.is_empty() {
                present = false;
                valid = false;
            }
            models.push(serde_json::json!({
                "name": entry.name,
                "version": entry.version,
                "summary": entry.summary,
                "licence": entry.licence,
                "size": entry.bytes(),
                "present": present,
                "valid": valid,
                "files": files,
            }));
        }
        let body = serde_json::json!({
            "model_dir": opts.model_dir.as_ref().map(|p| p.display().to_string()),
            "models": models,
        });
        Ok(vec![Value::from(oxi_core::ir::Data::from(body))])
    }
}

impl Tool for OcrTool {
    fn id(&self) -> &'static str {
        "ml.ocr"
    }
    fn summary(&self) -> &'static str {
        "Recognise words on a raster. This build verifies the English model, then returns E-ML-NOT-IMPLEMENTED"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Raster),
            Kind::Ir(IrKind::Data),
            Role::Inspect,
        )
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        OcrOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Experimental
    }
    fn estimate(&self, _: Option<&oxi_core::ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 80,
            memory: 512 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = OcrOpts::from_options(opts)?;
        require_english(&opts.lang)?;
        let raster = raster_from(inputs)?;
        validate_raster(ctx, &raster)?;
        load_model(ctx, "ml.ocr", opts.model_dir.as_deref(), "pp-ocr-en")?;
        Err(not_implemented("ml.ocr"))
    }
}

impl Tool for RemoveBackgroundTool {
    fn id(&self) -> &'static str {
        "ml.remove-background"
    }
    fn summary(&self) -> &'static str {
        "Matte a raster with U²-Net. This build verifies the weights, then returns E-ML-NOT-IMPLEMENTED"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Raster))
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        BackgroundOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Experimental
    }
    fn estimate(&self, _: Option<&oxi_core::ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 60,
            memory: 256 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = BackgroundOpts::from_options(opts)?;
        let raster = raster_from(inputs)?;
        validate_raster(ctx, &raster)?;
        load_model(
            ctx,
            "ml.remove-background",
            opts.model_dir.as_deref(),
            "u2netp",
        )?;
        Err(not_implemented("ml.remove-background"))
    }
}

impl Tool for UpscaleTool {
    fn id(&self) -> &'static str {
        "ml.upscale"
    }
    fn summary(&self) -> &'static str {
        "Scale a raster by 2 or 4. This build checks the output size and the weights, then returns E-ML-NOT-IMPLEMENTED"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Raster))
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        UpscaleOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Experimental
    }
    fn estimate(&self, _: Option<&oxi_core::ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 70,
            memory: 512 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = UpscaleOpts::from_options(opts)?;
        let raster = raster_from(inputs)?;
        validate_raster(ctx, &raster)?;
        let name = match opts.scale {
            2 => "realesrgan-x2plus",
            4 => "realesrgan-x4plus",
            other => {
                return Err(OxiError::usage(
                    "E-ML-SCALE",
                    format!("scale {other} is not supported"),
                )
                .with_hint("use 2 or 4"));
            }
        };
        let frames = u32::try_from(raster.frames.len()).unwrap_or(u32::MAX);
        let width = raster.width.checked_mul(opts.scale).ok_or_else(|| {
            OxiError::limit("pixels", "the upscaled width overflows")
                .with_hint("use a smaller image or scale")
        })?;
        let height = raster.height.checked_mul(opts.scale).ok_or_else(|| {
            OxiError::limit("pixels", "the upscaled height overflows")
                .with_hint("use a smaller image or scale")
        })?;
        ctx.limits.check_pixels(width, height, frames)?;
        load_model(ctx, "ml.upscale", opts.model_dir.as_deref(), name)?;
        Err(not_implemented("ml.upscale"))
    }
}

impl Tool for TranscribeTool {
    fn id(&self) -> &'static str {
        "ml.transcribe"
    }
    fn summary(&self) -> &'static str {
        "Transcribe speech with Whisper tiny. This build verifies the checkpoint, then returns E-ML-NOT-IMPLEMENTED"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Audio),
            Kind::Ir(IrKind::Data),
            Role::Inspect,
        )
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        TranscribeOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Experimental
    }
    fn estimate(&self, _: Option<&oxi_core::ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 90,
            memory: 512 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = TranscribeOpts::from_options(opts)?;
        require_language(&opts.language)?;
        if !matches!(opts.subtitle.as_str(), "none" | "srt" | "vtt") {
            return Err(OxiError::usage(
                "E-ML-CAPTION",
                format!(
                    "subtitle format `{}` is not none, srt or vtt",
                    opts.subtitle
                ),
            ));
        }
        let audio = audio_from(inputs)?;
        validate_audio(ctx, &audio)?;
        load_model(
            ctx,
            "ml.transcribe",
            opts.model_dir.as_deref(),
            "whisper-tiny",
        )?;
        Err(not_implemented("ml.transcribe"))
    }
}

fn load_model(ctx: &Ctx, tool: &str, dir: Option<&std::path::Path>, name: &str) -> Result<()> {
    let entry =
        model(name).ok_or_else(|| OxiError::internal(format!("manifest has no `{name}`")))?;
    store::require_model(ctx, tool, dir, entry)
}

fn require_english(lang: &str) -> Result<()> {
    match lang.to_ascii_lowercase().as_str() {
        "eng" | "en" => Ok(()),
        other => Err(OxiError::unsupported(
            "E-ML-LANG",
            format!("language `{other}` has no permissive OCR weights in this build"),
        )
        .with_hint("use lang=eng")),
    }
}

fn require_language(lang: &str) -> Result<()> {
    if lang == "auto" {
        return Ok(());
    }
    let ok = (2..=16).contains(&lang.len())
        && lang.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-');
    if ok {
        Ok(())
    } else {
        Err(OxiError::usage(
            "E-ML-LANG",
            format!("language `{lang}` is not `auto` or a short code"),
        )
        .with_hint("use auto, or a code such as en"))
    }
}

fn one(inputs: Vec<Value>) -> Result<Value> {
    if inputs.len() != 1 {
        return Err(OxiError::usage(
            "E-ML-INPUT",
            format!("expected one input, got {}", inputs.len()),
        ));
    }
    inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::usage("E-ML-INPUT", "expected one input"))
}

fn raster_from(inputs: Vec<Value>) -> Result<Raster> {
    match one(inputs)? {
        Value::Raster(raster) => Ok(Arc::unwrap_or_clone(raster)),
        _ => Err(OxiError::usage("E-ML-INPUT", "expected a raster image")),
    }
}

fn audio_from(inputs: Vec<Value>) -> Result<Audio> {
    match one(inputs)? {
        Value::Audio(audio) => Ok(Arc::unwrap_or_clone(audio)),
        _ => Err(OxiError::usage("E-ML-INPUT", "expected audio")),
    }
}

fn validate_raster(ctx: &Ctx, raster: &Raster) -> Result<()> {
    if raster.width == 0 || raster.height == 0 || raster.frames.is_empty() {
        return Err(
            OxiError::corrupt("E-ML-RASTER-EMPTY", "the image has no pixels")
                .with_hint("pass an image with a non-zero width and height"),
        );
    }
    let frames = u32::try_from(raster.frames.len()).unwrap_or(u32::MAX);
    ctx.limits
        .check_pixels(raster.width, raster.height, frames)?;
    let expect = expected_len(raster)?;
    for (i, frame) in raster.frames.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((i as u64) + 1, raster.frames.len() as u64, "frame");
        if frame.data.len() != expect {
            return Err(OxiError::corrupt(
                "E-ML-RASTER-SHAPE",
                format!(
                    "frame {} has {} bytes; {}×{} needs {expect}",
                    i + 1,
                    frame.data.len(),
                    raster.width,
                    raster.height
                ),
            ));
        }
        scan_pixels(ctx, raster.format, &frame.data)?;
    }
    if raster.frames.len() > 1 {
        ctx.warn(
            "W-ML-ANIMATED",
            "only the first frame would be used; later frames were checked and then ignored",
        );
    }
    Ok(())
}

fn expected_len(raster: &Raster) -> Result<usize> {
    let bytes = u64::from(raster.width)
        .checked_mul(u64::from(raster.height))
        .and_then(|n| n.checked_mul(raster.format.bytes_per_pixel() as u64))
        .ok_or_else(|| OxiError::corrupt("E-ML-RASTER-SHAPE", "image dimensions overflow"))?;
    usize::try_from(bytes)
        .map_err(|_| OxiError::corrupt("E-ML-RASTER-SHAPE", "image dimensions overflow"))
}

fn scan_pixels(ctx: &Ctx, format: PixelFormat, data: &[u8]) -> Result<()> {
    if !matches!(format, PixelFormat::RgbF32 | PixelFormat::RgbaF32) {
        return Ok(());
    }
    let mut off = 0usize;
    while off + 4 <= data.len() {
        if off.is_multiple_of(65_536) {
            ctx.check_cancelled()?;
        }
        let bytes = data
            .get(off..off + 4)
            .ok_or_else(|| OxiError::corrupt("E-ML-RASTER-SHAPE", "a float pixel was cut off"))?;
        let mut buf = [0u8; 4];
        buf.copy_from_slice(bytes);
        if !f32::from_ne_bytes(buf).is_finite() {
            return Err(OxiError::corrupt(
                "E-ML-RASTER-SAMPLE",
                "a pixel is not finite",
            ));
        }
        off += 4;
    }
    Ok(())
}

fn validate_audio(ctx: &Ctx, audio: &Audio) -> Result<()> {
    if audio.sample_rate == 0 || audio.channels == 0 || audio.samples.is_empty() {
        return Err(
            OxiError::corrupt("E-ML-AUDIO-EMPTY", "the audio has no samples").with_hint(
                "pass audio with a sample rate, at least one channel, and at least one sample",
            ),
        );
    }
    let channels = usize::from(audio.channels);
    if !audio.samples.len().is_multiple_of(channels) {
        return Err(OxiError::corrupt(
            "E-ML-AUDIO-SHAPE",
            "the sample count is not a multiple of the channel count",
        ));
    }
    let bytes = (audio.samples.len() as u64).saturating_mul(4);
    ctx.limits.check_input(bytes)?;
    for (i, sample) in audio.samples.iter().enumerate() {
        if i.is_multiple_of(4_096) {
            ctx.check_cancelled()?;
            ctx.progress(i as u64, audio.samples.len() as u64, "frame");
        }
        if !sample.is_finite() {
            return Err(OxiError::corrupt(
                "E-ML-AUDIO-SAMPLE",
                "a sample is not finite",
            ));
        }
    }
    ctx.progress(
        audio.samples.len() as u64,
        audio.samples.len() as u64,
        "frame",
    );
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use serde_json::{Value as Json, json};

    fn ctx() -> Ctx {
        let mut reg = Registry::new();
        register(&mut reg);
        Ctx::new(Arc::new(reg))
    }

    fn run_on(c: &Ctx, id: &str, inputs: Vec<Value>, raw: Json) -> Result<Vec<Value>> {
        let tool = c.registry.get(id).unwrap();
        let opts = tool.options().resolve(raw.as_object().unwrap()).unwrap();
        tool.run(c, inputs, &opts)
    }

    fn run(id: &str, inputs: Vec<Value>, raw: Json) -> Result<Vec<Value>> {
        run_on(&ctx(), id, inputs, raw)
    }

    fn rgb(w: u32, h: u32, data: Vec<u8>) -> Value {
        Value::from(Raster::still(w, h, PixelFormat::Rgb8, data))
    }

    fn solid(w: u32, h: u32) -> Value {
        rgb(w, h, vec![0; (w as usize) * (h as usize) * 3])
    }

    fn tone(samples: Vec<f32>) -> Value {
        Value::from(Audio {
            sample_rate: 16_000,
            channels: 1,
            samples,
            tags: Vec::new(),
            source_bits: None,
        })
    }

    #[test]
    fn five_experimental_tools_are_registered() {
        let c = ctx();
        for id in [
            "ml.models",
            "ml.ocr",
            "ml.remove-background",
            "ml.upscale",
            "ml.transcribe",
        ] {
            let tool = c.registry.get(id).unwrap();
            assert_eq!(tool.stability(), Stability::Experimental);
            assert!(tool.estimate(None).lossy || id == "ml.models");
        }
    }

    #[test]
    fn models_lists_the_manifest_as_missing_without_a_directory() {
        let out = run("ml.models", vec![], json!({})).unwrap();
        let data = serde_json::Value::from(out.into_iter().next().unwrap().into_data().unwrap());
        assert!(data["model_dir"].is_null());
        let whisper = data["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["name"].as_str() == Some("whisper-tiny"))
            .unwrap();
        assert_eq!(whisper["present"].as_bool(), Some(false));
        assert_eq!(whisper["valid"].as_bool(), Some(false));
        assert_eq!(whisper["licence"].as_str(), Some("MIT"));
        assert_eq!(whisper["size"].as_i64(), Some(75_572_083));
        assert_eq!(whisper["files"][0]["reason"].as_str(), Some("missing"));
    }

    #[test]
    fn models_rejects_a_file_used_as_the_directory() {
        let path = std::env::temp_dir().join(format!("oxi-ml-notdir-{}", std::process::id()));
        std::fs::write(&path, b"x").unwrap();
        let err = run(
            "ml.models",
            vec![],
            json!({"model_dir": path.to_string_lossy()}),
        )
        .unwrap_err();
        let _ = std::fs::remove_file(&path);
        assert_eq!(err.code, "E-ML-MODEL-PATH");
    }

    #[test]
    fn ocr_rejects_an_empty_raster_a_bad_buffer_and_too_many_pixels() {
        let err = run("ml.ocr", vec![rgb(0, 0, vec![])], json!({})).unwrap_err();
        assert_eq!(err.code, "E-ML-RASTER-EMPTY");
        let err = run("ml.ocr", vec![rgb(2, 2, vec![0; 3])], json!({})).unwrap_err();
        assert_eq!(err.code, "E-ML-RASTER-SHAPE");
        let mut c = ctx();
        c.limits.max_pixels = 10;
        let err = run_on(&c, "ml.ocr", vec![solid(8, 8)], json!({})).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-PIXELS");
    }

    #[test]
    fn ocr_names_the_detection_archive_when_model_dir_is_absent() {
        let err = run("ml.ocr", vec![solid(2, 2)], json!({"lang": "eng"})).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        let hint = err.hint.as_deref().unwrap_or("");
        assert!(hint.contains("model_dir"), "{hint}");
        assert!(hint.contains("ocr/en_PP-OCRv3_det_infer.tar"), "{hint}");
        let err = run("ml.ocr", vec![solid(2, 2)], json!({"lang": "zzz"})).unwrap_err();
        assert_eq!(err.code, "E-ML-LANG");
    }

    #[test]
    fn background_removal_rejects_empty_nan_and_a_missing_model() {
        assert_eq!(
            run("ml.remove-background", vec![rgb(0, 1, vec![])], json!({}))
                .unwrap_err()
                .code,
            "E-ML-RASTER-EMPTY"
        );
        let mut data = Vec::new();
        data.extend_from_slice(&f32::NAN.to_ne_bytes());
        data.extend_from_slice(&0f32.to_ne_bytes());
        data.extend_from_slice(&0f32.to_ne_bytes());
        let err = run(
            "ml.remove-background",
            vec![Value::from(Raster::still(1, 1, PixelFormat::RgbF32, data))],
            json!({}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-RASTER-SAMPLE");
        let err = run("ml.remove-background", vec![solid(2, 2)], json!({})).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        assert!(
            err.hint
                .as_deref()
                .unwrap_or("")
                .contains("matting/u2netp.onnx")
        );
    }

    #[test]
    fn upscale_checks_scale_and_the_output_pixel_limit() {
        assert_eq!(
            run("ml.upscale", vec![rgb(0, 0, vec![])], json!({}))
                .unwrap_err()
                .code,
            "E-ML-RASTER-EMPTY"
        );
        assert_eq!(
            run("ml.upscale", vec![solid(2, 2)], json!({"scale": 3}))
                .unwrap_err()
                .code,
            "E-ML-SCALE"
        );
        let mut c = ctx();
        c.limits.max_pixels = 20;
        let err = run_on(&c, "ml.upscale", vec![solid(4, 4)], json!({"scale": 2})).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-PIXELS");
        let err = run("ml.upscale", vec![solid(2, 2)], json!({"scale": 4})).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        assert!(
            err.hint
                .as_deref()
                .unwrap_or("")
                .contains("RealESRGAN_x4plus.pth")
        );
    }

    #[test]
    fn transcribe_rejects_empty_audio_a_nan_sample_and_a_missing_checkpoint() {
        assert_eq!(
            run("ml.transcribe", vec![tone(vec![])], json!({}))
                .unwrap_err()
                .code,
            "E-ML-AUDIO-EMPTY"
        );
        let silent = Audio {
            sample_rate: 0,
            channels: 1,
            samples: vec![0.0],
            tags: Vec::new(),
            source_bits: None,
        };
        assert_eq!(
            run("ml.transcribe", vec![Value::from(silent)], json!({}))
                .unwrap_err()
                .code,
            "E-ML-AUDIO-EMPTY"
        );
        assert_eq!(
            run("ml.transcribe", vec![tone(vec![f32::NAN])], json!({}))
                .unwrap_err()
                .code,
            "E-ML-AUDIO-SAMPLE"
        );
        let err = run(
            "ml.transcribe",
            vec![tone(vec![0.0; 16])],
            json!({"subtitle": "vtt"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        assert!(
            err.hint
                .as_deref()
                .unwrap_or("")
                .contains("whisper/tiny.pt")
        );
        assert_eq!(
            run(
                "ml.transcribe",
                vec![tone(vec![0.0])],
                json!({"language": "!!!"})
            )
            .unwrap_err()
            .code,
            "E-ML-LANG"
        );
    }

    #[test]
    fn cancellation_is_reported() {
        let c = ctx();
        c.cancel.cancel();
        assert_eq!(
            run_on(&c, "ml.ocr", vec![solid(2, 2)], json!({}))
                .unwrap_err()
                .code,
            "E-CANCELLED"
        );
    }

    #[test]
    fn real_weights_are_accepted_then_inference_is_refused() {
        let Ok(dir) = std::env::var("OXI_ML_MODEL_DIR") else {
            return;
        };
        let c = ctx();
        let out = run_on(&c, "ml.models", vec![], json!({"model_dir": &dir})).unwrap();
        let data = Json::from(out.into_iter().next().unwrap().into_data().unwrap());
        for entry in data["models"].as_array().unwrap() {
            assert_eq!(entry["valid"].as_bool(), Some(true), "{entry}");
        }
        let image = solid(8, 8);
        let cases = [
            (
                "ml.ocr",
                image.clone(),
                json!({"model_dir": &dir, "lang": "eng"}),
            ),
            (
                "ml.remove-background",
                image.clone(),
                json!({"model_dir": &dir}),
            ),
            ("ml.upscale", image, json!({"model_dir": &dir, "scale": 2})),
            (
                "ml.transcribe",
                tone(vec![0.0; 160]),
                json!({"model_dir": &dir, "subtitle": "srt"}),
            ),
        ];
        for (id, input, raw) in cases {
            let err = run_on(&c, id, vec![input], raw).unwrap_err();
            assert_eq!(err.code, "E-ML-NOT-IMPLEMENTED", "{id}: {err}");
        }
    }
}
