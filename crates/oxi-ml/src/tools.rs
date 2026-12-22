//! The `ml.*` tools. `ml.remove-background`, `ml.ocr`, `ml.upscale` and
//! `ml.transcribe` and `ml.separate` run ONNX / `.rten` models through `rten`.

use crate::manifest::{manifest, model};
use crate::store::{self, FileSpec};
use crate::whisper::mel::Resampler;
use crate::whisper::{Lang, Whisper};
use crate::{infer, preprocess, separate, upscale};
use oxi_core::format::WAV;
use oxi_core::ir::{Audio, Data, PixelFormat, Raster};
use oxi_core::{
    Cost, Ctx, IrKind, Kind, Options, OxiError, Registry, Result, Role, Signature, Stability, Tool,
    ToolOptions, Value,
};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub(crate) fn register(reg: &mut Registry) {
    reg.add(ModelsTool);
    reg.add(OcrTool);
    reg.add(RemoveBackgroundTool);
    reg.add(UpscaleTool);
    reg.add(TranscribeTool);
    reg.add(SeparateTool);
}

#[derive(ToolOptions, Debug)]
struct ModelsOpts {
    /// Directory of model files. When omitted, every model is reported missing.
    model_dir: Option<PathBuf>,
}

#[derive(ToolOptions, Debug)]
struct OcrOpts {
    /// Directory of model files: MODELS.md entries and your own ONNX / .rten models.
    model_dir: Option<PathBuf>,
    /// Recognition language. Without `alphabet`, only English (Latin) is accepted.
    #[opt(default = "eng")]
    lang: String,
    /// Text-detection model (.onnx or .rten), relative to model_dir.
    det_model: Option<String>,
    /// Text-recognition model (.onnx or .rten), relative to model_dir.
    rec_model: Option<String>,
    /// Characters of a custom recognition model, in class order after the CTC blank.
    alphabet: Option<String>,
}

#[derive(ToolOptions, Debug)]
struct BackgroundOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
    /// Your own ONNX / .rten matting model, relative to model_dir. Default: the
    /// hash-checked matting/u2netp.onnx.
    model: Option<String>,
    /// Hard alpha cut-off from 0 to 1. Omit to keep the soft matte.
    #[opt(range = 0.0..=1.0)]
    threshold: Option<f32>,
}

#[derive(ToolOptions, Debug)]
struct UpscaleOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
    /// Scale factor, 2 or 4. A 4× model's output is reduced with an area filter for 2.
    #[opt(default = 2, range = 2..=4)]
    scale: u32,
    /// `general` (realesr-general-x4v3, fast), `x4plus` (RealESRGAN_x4plus, about 15× slower),
    /// or your own ONNX / .rten model relative to model_dir.
    #[opt(default = "general")]
    model: String,
    /// Tile side in input pixels. Each tile is run with 16 px of context on every side.
    #[opt(default = 256, range = 32..=1024)]
    tile: u32,
}

#[derive(ToolOptions, Debug)]
struct TranscribeOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
    /// Whisper size: `tiny` (whisper-tiny) or `base` (whisper-base).
    #[opt(default = "tiny", choices = ["tiny", "base"])]
    model: String,
    /// Spoken language code such as `en` or `de`, or `auto` to detect it from the first 30 s.
    #[opt(default = "auto")]
    lang: String,
    /// Longest audio accepted, in seconds. Longer input is `E-LIMIT-DURATION`.
    #[opt(default = 10800, range = 1..=86400)]
    max_seconds: u32,
    /// Also return captions in the result's `subtitle` field: `none`, `srt` or `vtt`.
    #[opt(default = "none", choices = ["none", "srt", "vtt"])]
    subtitle: String,
}

#[derive(ToolOptions, Debug)]
struct SeparateOpts {
    /// Directory of model files listed in MODELS.md.
    model_dir: Option<PathBuf>,
    /// `all`: vocals, drums, bass and other. `vocals`: vocals and instrumental,
    /// which needs only the vocals model and is about four times faster.
    #[opt(default = "all", choices = ["all", "vocals"])]
    stems: String,
    /// Longest audio accepted, in seconds. Longer input is `E-LIMIT-DURATION`.
    #[opt(default = 900, range = 1..=7200)]
    max_seconds: u32,
}

struct ModelsTool;
struct OcrTool;
struct RemoveBackgroundTool;
struct UpscaleTool;
struct TranscribeTool;
struct SeparateTool;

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
                        model: entry.name,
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
        "Recognise words and their pixel boxes on a raster with local ONNX / .rten detection and recognition models (ocrs) run in pure Rust by rten"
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
        if opts.alphabet.is_some() {
            require_language(&opts.lang)?;
        } else {
            require_english(&opts.lang)?;
        }
        if opts.alphabet.as_deref().is_some_and(str::is_empty) {
            return Err(
                OxiError::usage("E-ML-ALPHABET", "alphabet is empty").with_hint(
                    "omit alphabet to use the ocrs default, or list the model's characters",
                ),
            );
        }
        let raster = raster_from(inputs)?;
        validate_raster(ctx, &raster)?;
        let dir = opts.model_dir.as_deref();
        let Some((det, rec)) = ocr_model_paths(dir, &opts)? else {
            return Err(legacy_ocr(ctx, dir));
        };
        let det_model = read_byo(ctx, "ml.ocr", "det_model and rec_model", dir, &det)?;
        let rec_model = read_byo(ctx, "ml.ocr", "det_model and rec_model", dir, &rec)?;
        ctx.check_cancelled()?;
        let words = infer::ocr(ctx, &raster, det_model, rec_model, opts.alphabet)?;
        Ok(vec![Value::from(preprocess::ocr_data(&words))])
    }
}

impl Tool for RemoveBackgroundTool {
    fn id(&self) -> &'static str {
        "ml.remove-background"
    }
    fn summary(&self) -> &'static str {
        "Cut out the foreground of a raster with a local U²-Net ONNX matte (u2netp) run in pure Rust by rten"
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
        if let Some(t) = opts.threshold
            && !(0.0..=1.0).contains(&t)
        {
            return Err(OxiError::usage(
                "E-OPT-RANGE",
                format!("threshold {t} is not between 0 and 1"),
            ));
        }
        let raster = raster_from(inputs)?;
        validate_raster(ctx, &raster)?;
        let dir = opts.model_dir.as_deref();
        let model = match &opts.model {
            Some(name) => read_byo(ctx, "ml.remove-background", "model", dir, name)?,
            None => {
                let bytes = read_manifest_file(ctx, "ml.remove-background", dir, "u2netp")?;
                infer::load_model("matting/u2netp.onnx", bytes)?
            }
        };
        let out = infer::remove_background(ctx, &model, &raster, opts.threshold)?;
        Ok(vec![Value::from(out)])
    }
}

impl Tool for UpscaleTool {
    fn id(&self) -> &'static str {
        "ml.upscale"
    }
    fn summary(&self) -> &'static str {
        "Upscale a raster 2× or 4× with Real-ESRGAN (ONNX) run locally in pure Rust by rten, tile by tile"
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
        if !matches!(opts.scale, 2 | 4) {
            return Err(OxiError::usage(
                "E-ML-SCALE",
                format!("scale {} is not supported", opts.scale),
            )
            .with_hint("use 2 or 4"));
        }
        let raster = raster_from(inputs)?;
        if raster.width == 0 || raster.height == 0 || raster.frames.is_empty() {
            return Err(
                OxiError::corrupt("E-ML-RASTER-EMPTY", "the image has no pixels")
                    .with_hint("pass an image with a non-zero width and height"),
            );
        }
        // The output size is checked before the input is scanned or a model read.
        let too_big = || {
            OxiError::limit("pixels", "the upscaled size overflows")
                .with_hint("use a smaller image or scale")
        };
        let width = raster.width.checked_mul(opts.scale).ok_or_else(too_big)?;
        let height = raster.height.checked_mul(opts.scale).ok_or_else(too_big)?;
        ctx.limits.check_pixels(width, height, 1)?;
        validate_raster(ctx, &raster)?;
        let dir = opts.model_dir.as_deref();
        let model = match opts.model.as_str() {
            "general" | "realesr-general-x4v3" => {
                let name = "realesr-general-x4v3";
                let bytes = read_manifest_file(ctx, "ml.upscale", dir, name)?;
                infer::load_model("upscale/realesr-general-x4v3.onnx", bytes)?
            }
            "x4plus" | "realesrgan-x4plus" => {
                let name = "realesrgan-x4plus";
                let bytes = read_manifest_file(ctx, "ml.upscale", dir, name)?;
                infer::load_model("upscale/RealESRGAN_x4plus.onnx", bytes)?
            }
            path => read_byo(ctx, "ml.upscale", "model", dir, path).map_err(|err| {
                if err.code == "E-ML-MODEL-FORMAT" {
                    err.with_hint(
                        "use model=general or model=x4plus, or an .onnx / .rten file in model_dir",
                    )
                } else {
                    err
                }
            })?,
        };
        ctx.check_cancelled()?;
        let sr = upscale::check_model(&model)?;
        if sr.factor() < opts.scale {
            return Err(OxiError::usage(
                "E-ML-SCALE",
                format!(
                    "the model upscales by {}; scale {} needs a model that upscales by at least that",
                    sr.factor(),
                    opts.scale
                ),
            )
            .with_hint(format!("use scale {}", sr.factor())));
        }
        let out = upscale::upscale(ctx, &sr, &raster, opts.scale, opts.tile)?;
        Ok(vec![Value::from(out)])
    }
}

impl Tool for TranscribeTool {
    fn id(&self) -> &'static str {
        "ml.transcribe"
    }
    fn summary(&self) -> &'static str {
        "Transcribe speech locally with Whisper (tiny or base): text, timed segments and the language"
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
        require_language(&opts.lang)?;
        if !matches!(opts.subtitle.as_str(), "none" | "srt" | "vtt") {
            return Err(OxiError::usage(
                "E-ML-CAPTION",
                format!(
                    "subtitle format `{}` is not none, srt or vtt",
                    opts.subtitle
                ),
            ));
        }
        let name = match opts.model.as_str() {
            "tiny" => "whisper-tiny",
            "base" => "whisper-base",
            other => {
                return Err(OxiError::usage(
                    "E-ML-MODEL",
                    format!("Whisper model `{other}` is not tiny or base"),
                ));
            }
        };
        let audio = audio_from(inputs)?;
        check_duration(&audio, opts.max_seconds)?;
        validate_audio(ctx, &audio)?;
        let entry =
            model(name).ok_or_else(|| OxiError::internal(format!("manifest has no `{name}`")))?;
        let files = read_all_files(ctx, "ml.transcribe", opts.model_dir.as_deref(), entry)?;
        let [encoder, decoder, tokenizer] = <[Vec<u8>; 3]>::try_from(files)
            .map_err(|_| OxiError::internal(format!("model `{name}` does not have 3 files")))?;
        let whisper = Whisper::load(encoder, decoder, &tokenizer)?;
        let lang = match opts.lang.to_ascii_lowercase().as_str() {
            "auto" => Lang::Auto,
            code => Lang::Code(code.to_string()),
        };
        let transcript = whisper.transcribe(ctx, &audio, &lang)?;
        let mut data = preprocess::transcript_data(&transcript.segments, &transcript.language);
        if opts.subtitle != "none" {
            let text = match opts.subtitle.as_str() {
                "srt" => preprocess::to_srt(&transcript.segments)?,
                _ => preprocess::to_vtt(&transcript.segments)?,
            };
            if let Data::Object(fields) = &mut data {
                fields.push(("subtitle".into(), Data::String(text)));
            }
        }
        Ok(vec![Value::from(data)])
    }
}

impl Tool for SeparateTool {
    fn id(&self) -> &'static str {
        "ml.separate"
    }
    fn summary(&self) -> &'static str {
        "Split music into vocals, drums, bass and other (or vocals and instrumental) with Open-Unmix run locally; WAV files at 44.1 kHz that add up to the original"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Audio), Kind::Format(WAV), Role::Transform).many_out()
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        SeparateOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Experimental
    }
    fn estimate(&self, _: Option<&oxi_core::ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 90,
            memory: 1 << 30,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = SeparateOpts::from_options(opts)?;
        let names: &[&str] = match opts.stems.as_str() {
            "all" => &SEPARATE_STEMS,
            "vocals" => &["vocals", "instrumental"],
            other => {
                return Err(OxiError::usage(
                    "E-ML-STEMS",
                    format!("stems `{other}` is not all or vocals"),
                ));
            }
        };
        let audio = audio_from(inputs)?;
        check_duration(&audio, opts.max_seconds)?;
        validate_audio(ctx, &audio)?;
        if audio.channels > 2 {
            return Err(OxiError::unsupported(
                "E-ML-CHANNELS",
                format!(
                    "the audio has {} channels; separation takes mono or stereo",
                    audio.channels
                ),
            )
            .with_hint("convert it to stereo first"));
        }
        let entry = model("umxhq").ok_or_else(|| OxiError::internal("manifest has no `umxhq`"))?;
        let wanted = if opts.stems == "vocals" {
            1
        } else {
            SEPARATE_STEMS.len()
        };
        let mut models = Vec::with_capacity(wanted);
        for spec in entry.spec().take(wanted) {
            let bytes = store::read_manifest(ctx, "ml.separate", opts.model_dir.as_deref(), &spec)?;
            models.push(infer::load_model(spec.name, bytes)?);
        }
        write_stems(ctx, &models, &audio, names)
    }
}

/// Separate and encode one WAV file per name.
pub(crate) fn write_stems(
    ctx: &Ctx,
    models: &[rten::Model],
    audio: &Audio,
    names: &[&str],
) -> Result<Vec<Value>> {
    let parts = separate_audio(ctx, models, audio)?;
    let channels = usize::from(audio.channels);
    let mut out = Vec::with_capacity(parts.len());
    for (name, part) in names.iter().zip(parts) {
        ctx.check_cancelled()?;
        let samples = if channels == 1 {
            part.as_chunks::<2>()
                .0
                .iter()
                .map(|[l, r]| 0.5 * (l + r))
                .collect()
        } else {
            part
        };
        let stem = Value::from(Audio {
            sample_rate: separate::SAMPLE_RATE,
            channels: audio.channels,
            samples,
            tags: audio.tags.clone(),
            source_bits: audio.source_bits,
        });
        let blob = ctx.to_format(stem, WAV)?.named(format!("{name}.wav"));
        out.push(Value::Bytes(blob));
    }
    Ok(out)
}

/// The order of the files of model `umxhq` and of `ml.separate`'s outputs.
const SEPARATE_STEMS: [&str; 4] = ["vocals", "drums", "bass", "other"];

/// Resample to 44.1 kHz stereo (mono is doubled) and separate.
fn separate_audio(ctx: &Ctx, models: &[rten::Model], audio: &Audio) -> Result<Vec<Vec<f32>>> {
    let channels = usize::from(audio.channels);
    let side = |ch: usize| -> Result<Vec<f32>> {
        let r = Resampler::new(&audio.samples, channels, audio.sample_rate)?
            .channel_at(ch, separate::SAMPLE_RATE)?;
        r.window(ctx, 0, r.len)
    };
    let left = side(0)?;
    let right = if channels > 1 { side(1)? } else { left.clone() };
    let mix = [left, right];
    if mix[0].is_empty() {
        return Err(OxiError::corrupt(
            "E-ML-AUDIO-EMPTY",
            "the audio is shorter than one sample at 44.1 kHz",
        ));
    }
    separate::separate(ctx, models, &mix)
}

/// `E-LIMIT-DURATION` when the audio is longer than `max_seconds`.
fn check_duration(audio: &Audio, max_seconds: u32) -> Result<()> {
    if audio.sample_rate == 0 || audio.channels == 0 {
        return Ok(()); // validate_audio reports these
    }
    let frames = audio.frames() as u64;
    let limit = u64::from(max_seconds).saturating_mul(u64::from(audio.sample_rate));
    if frames > limit {
        let secs = frames / u64::from(audio.sample_rate);
        return Err(OxiError::limit(
            "duration",
            format!("the audio is {secs} s long; the limit is {max_seconds} s"),
        )
        .with_hint("raise max_seconds (up to 86400), or cut the audio first"));
    }
    Ok(())
}

/// Read and hash-check every file of a manifest model, in manifest order.
fn read_all_files(
    ctx: &Ctx,
    tool: &str,
    dir: Option<&Path>,
    entry: &'static crate::manifest::Model,
) -> Result<Vec<Vec<u8>>> {
    if entry.files.is_empty() {
        return Err(OxiError::internal(format!(
            "model `{}` has no files",
            entry.name
        )));
    }
    entry
        .spec()
        .map(|spec| store::read_manifest(ctx, tool, dir, &spec))
        .collect()
}

fn load_model(ctx: &Ctx, tool: &str, dir: Option<&Path>, name: &str) -> Result<()> {
    let entry =
        model(name).ok_or_else(|| OxiError::internal(format!("manifest has no `{name}`")))?;
    store::require_model(ctx, tool, dir, entry)
}

/// Read and hash-check the single file of manifest model `name`.
fn read_manifest_file(ctx: &Ctx, tool: &str, dir: Option<&Path>, name: &str) -> Result<Vec<u8>> {
    let entry =
        model(name).ok_or_else(|| OxiError::internal(format!("manifest has no `{name}`")))?;
    let file = entry
        .files
        .first()
        .ok_or_else(|| OxiError::internal(format!("model `{name}` has no files")))?;
    store::read_manifest(
        ctx,
        tool,
        dir,
        &FileSpec {
            model: entry.name,
            name: file.name,
            bytes: file.bytes,
            sha256: file.sha256,
            url: file.url,
        },
    )
}

/// Default ocrs file names looked for in model_dir, `.rten` first.
const OCR_DEFAULTS: [(&str, &str); 2] = [
    ("ocr/text-detection.rten", "ocr/text-recognition.rten"),
    ("ocr/text-detection.onnx", "ocr/text-recognition.onnx"),
];

/// The detection and recognition model paths to run, or `None` to fall back
/// to the PaddleOCR manifest check.
fn ocr_model_paths(dir: Option<&Path>, opts: &OcrOpts) -> Result<Option<(String, String)>> {
    match (&opts.det_model, &opts.rec_model) {
        // Without model_dir the names are looked up in the in-memory store.
        (Some(det), Some(rec)) => Ok(Some((det.clone(), rec.clone()))),
        (Some(_), None) | (None, Some(_)) => Err(OxiError::usage(
            "E-ML-MODEL-PAIR",
            "ml.ocr needs both det_model and rec_model",
        )
        .with_hint(
            "pass a text-detection and a text-recognition model, both relative to model_dir",
        )),
        (None, None) => Ok(OCR_DEFAULTS
            .iter()
            .find(|(det, rec)| store::exists(dir, det) && store::exists(dir, rec))
            .map(|(det, rec)| ((*det).to_string(), (*rec).to_string()))),
    }
}

const OCR_BYO_HINT: &str = "run `oxi models download ocrs-en --accept-licence` (CC-BY-SA-4.0 weights), or place ocrs models at ocr/text-detection.rten and ocr/text-recognition.rten (or .onnx) in model_dir, or pass det_model and rec_model; see MODELS.md";

/// No ONNX / .rten OCR models: check the PaddleOCR archives as before and
/// explain that they are not executable.
fn legacy_ocr(ctx: &Ctx, dir: Option<&Path>) -> OxiError {
    match load_model(ctx, "ml.ocr", dir, "pp-ocr-en") {
        Ok(()) => OxiError::unsupported(
            "E-ML-MODEL-FORMAT",
            "the pp-ocr-en files are PaddlePaddle inference archives, which this build cannot execute",
        )
        .with_hint(OCR_BYO_HINT),
        Err(err) if err.code == "E-ML-MODEL-MISSING" => match dir {
            // The legacy archives are not runnable anyway: name what is.
            Some(dir) => OxiError::usage(
                "E-ML-MODEL-MISSING",
                format!(
                    "ml.ocr found no text-detection and text-recognition models in `{}`",
                    dir.display()
                ),
            )
            .with_hint(OCR_BYO_HINT),
            None => err,
        },
        Err(err) => err,
    }
}

fn byo_needs_dir(tool: &str, what: &str) -> OxiError {
    OxiError::usage(
        "E-ML-MODEL-MISSING",
        format!("{tool}: {what} are paths inside model_dir, and model_dir was not set"),
    )
    .with_hint("pass model_dir as well")
}

/// Load a user-supplied `.onnx` / `.rten` model jailed inside `dir`, or from
/// the in-memory store when `dir` is not set. `what` names the option, for the
/// error when neither has it.
fn read_byo(
    ctx: &Ctx,
    tool: &str,
    what: &str,
    dir: Option<&Path>,
    name: &str,
) -> Result<rten::Model> {
    let missing = || {
        if cfg!(target_arch = "wasm32") {
            crate::error::not_installed(tool, name)
        } else {
            byo_needs_dir(tool, what)
        }
    };
    if dir.is_none() && !store::exists(None, name) {
        return Err(missing());
    }
    let lower = name.to_ascii_lowercase();
    if !(lower.ends_with(".onnx") || lower.ends_with(".rten")) {
        return Err(OxiError::unsupported(
            "E-ML-MODEL-FORMAT",
            format!("model `{name}` is not an .onnx or .rten file"),
        )
        .with_hint("export the model to ONNX, or convert it with rten-convert"));
    }
    let bytes = store::read_user(ctx, dir, name, &missing)?;
    infer::load_model(name, bytes)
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
    fn six_experimental_tools_are_registered() {
        let c = ctx();
        for id in [
            "ml.models",
            "ml.ocr",
            "ml.remove-background",
            "ml.upscale",
            "ml.separate",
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
        assert_eq!(whisper["licence"].as_str(), Some("Apache-2.0"));
        assert_eq!(whisper["size"].as_i64(), Some(153_939_285));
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
    fn ocr_with_an_empty_model_dir_points_at_the_ocrs_download() {
        let tmp = Tmp::new();
        let err = run(
            "ml.ocr",
            vec![solid(2, 2)],
            json!({"lang": "eng", "model_dir": tmp.dir()}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        assert!(err.message.contains(&tmp.dir()), "{}", err.message);
        let hint = err.hint.as_deref().unwrap_or("");
        assert!(hint.contains("oxi models download ocrs-en"), "{hint}");
    }

    #[test]
    fn missing_matting_weights_name_the_download_command() {
        let tmp = Tmp::new();
        let err = run(
            "ml.remove-background",
            vec![solid(2, 2)],
            json!({"model_dir": tmp.dir()}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        let hint = err.hint.as_deref().unwrap_or("");
        assert!(hint.contains("oxi models download u2netp"), "{hint}");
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
        // The output limit is enforced before the input is scanned or a
        // model is read: 4×4 at scale 2 is 64 pixels.
        let mut c = ctx();
        c.limits.max_pixels = 20;
        let err = run_on(&c, "ml.upscale", vec![solid(4, 4)], json!({"scale": 2})).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-PIXELS");
        c.limits.max_pixels = 63;
        let err = run_on(&c, "ml.upscale", vec![solid(4, 4)], json!({"scale": 2})).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-PIXELS");
        // u32 overflow of the output side.
        let huge = Raster::still(u32::MAX / 2 + 1, 1, PixelFormat::Rgb8, vec![]);
        let err = run("ml.upscale", vec![Value::from(huge)], json!({"scale": 2})).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-PIXELS");
        let err = run("ml.upscale", vec![solid(2, 2)], json!({"scale": 4})).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        assert!(
            err.hint
                .as_deref()
                .unwrap_or("")
                .contains("realesr-general-x4v3.onnx"),
            "{err}"
        );
        let err = run("ml.upscale", vec![solid(2, 2)], json!({"model": "x4plus"})).unwrap_err();
        assert!(
            err.hint
                .as_deref()
                .unwrap_or("")
                .contains("RealESRGAN_x4plus.onnx"),
            "{err}"
        );
        // Own models need model_dir; the tile size is range-checked.
        let err = run(
            "ml.upscale",
            vec![solid(2, 2)],
            json!({"model": "mine.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        let tool = c.registry.get("ml.upscale").unwrap();
        for bad in [json!({"tile": 8}), json!({"tile": 4096})] {
            assert!(tool.options().resolve(bad.as_object().unwrap()).is_err());
        }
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
                .contains("whisper/tiny/encoder_model.onnx")
        );
        assert_eq!(
            run(
                "ml.transcribe",
                vec![tone(vec![0.0])],
                json!({"lang": "!!!"})
            )
            .unwrap_err()
            .code,
            "E-ML-LANG"
        );
        // An empty model_dir names the base files for model=base.
        let tmp = Tmp::new();
        let err = run(
            "ml.transcribe",
            vec![tone(vec![0.0; 16])],
            json!({"model": "base", "model_dir": tmp.dir()}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        assert!(
            err.message.contains("whisper/base/encoder_model.onnx"),
            "{err}"
        );
    }

    #[test]
    fn transcribe_refuses_ten_hours_before_reading_samples_or_models() {
        // 10 h at 1 Hz: 36000 samples, checked against max_seconds first.
        let long = Audio {
            sample_rate: 1,
            channels: 1,
            samples: vec![0.0; 36_000],
            tags: Vec::new(),
            source_bits: None,
        };
        let err = run("ml.transcribe", vec![Value::from(long.clone())], json!({})).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-DURATION", "{err}");
        let err = run(
            "ml.transcribe",
            vec![Value::from(long)],
            json!({"max_seconds": 86_400}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING", "{err}");
        // max_seconds is range-checked by the schema.
        let c = ctx();
        let tool = c.registry.get("ml.transcribe").unwrap();
        assert!(
            tool.options()
                .resolve(json!({"max_seconds": 0}).as_object().unwrap())
                .is_err()
        );
    }

    /// Word error rate of `got` against `want`, ignoring case and punctuation.
    fn wer(want: &str, got: &str) -> f64 {
        let words = |s: &str| -> Vec<String> {
            s.split_whitespace()
                .map(|w| {
                    w.chars()
                        .filter(|c| c.is_alphanumeric())
                        .collect::<String>()
                        .to_lowercase()
                })
                .filter(|w| !w.is_empty())
                .collect()
        };
        let (a, b) = (words(want), words(got));
        let mut row: Vec<usize> = (0..=b.len()).collect();
        for (i, wa) in a.iter().enumerate() {
            let mut prev = row[0];
            row[0] = i + 1;
            for (j, wb) in b.iter().enumerate() {
                let cur = row[j + 1];
                row[j + 1] = if wa == wb {
                    prev
                } else {
                    1 + prev.min(row[j]).min(cur)
                };
                prev = cur;
            }
        }
        row[b.len()] as f64 / a.len().max(1) as f64
    }

    #[test]
    fn wer_counts_edits() {
        assert_eq!(wer("the quick brown fox", "The quick, brown fox."), 0.0);
        assert_eq!(wer("a b c d", "a x c"), 0.5);
    }

    /// Real speech from macOS `say`, transcribed by the installed
    /// whisper-tiny. Skips when the weights or `say` are absent.
    #[test]
    fn real_whisper_tiny_transcribes_generated_speech() {
        let dir = std::env::var_os("OXI_MODEL_DIR")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| {
                    std::path::PathBuf::from(h).join("Library/Application Support/oxibench/models")
                })
            });
        let Some(dir) = dir.filter(|d| d.join("whisper/tiny/encoder_model.onnx").is_file()) else {
            return;
        };
        let tmp = Tmp::new();
        let wav = tmp.path.join("speech.wav");
        let sentence = "The quick brown fox jumps over the lazy dog.";
        let made = std::process::Command::new("say")
            .args(["--file-format=WAVE", "--data-format=LEI16@16000", "-o"])
            .arg(&wav)
            .arg(sentence)
            .status()
            .is_ok_and(|s| s.success());
        if !made {
            return;
        }
        let audio = crate::whisper::tests::read_wav(&std::fs::read(&wav).unwrap());
        let out = run(
            "ml.transcribe",
            vec![Value::from(audio)],
            json!({"model_dir": dir, "subtitle": "vtt"}),
        )
        .unwrap();
        let data = Json::from(out.into_iter().next().unwrap().into_data().unwrap());
        let text = data["text"].as_str().unwrap();
        assert_eq!(data["language"], "en", "{data}");
        assert!(wer(sentence, text) <= 0.2, "{text}");
        assert!(data["subtitle"].as_str().unwrap().starts_with("WEBVTT"));
        let seg = &data["segments"][0];
        assert!(seg["start"].as_f64().unwrap() < 1.0 && seg["end"].as_f64().unwrap() > 1.0);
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
    fn real_weights_are_accepted_then_matting_and_upscaling_run() {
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
        let out = run_on(
            &c,
            "ml.remove-background",
            vec![image.clone()],
            json!({"model_dir": &dir}),
        )
        .unwrap();
        let matte = out.into_iter().next().unwrap().into_raster().unwrap();
        assert_eq!((matte.width, matte.height), (8, 8));
        assert_eq!(matte.format, PixelFormat::Rgba8);
        let err = run_on(
            &c,
            "ml.ocr",
            vec![image.clone()],
            json!({"model_dir": &dir, "lang": "eng"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-FORMAT", "{err}");
        let out = run_on(
            &c,
            "ml.upscale",
            vec![image],
            json!({"model_dir": &dir, "scale": 2}),
        )
        .unwrap();
        let big = out.into_iter().next().unwrap().into_raster().unwrap();
        assert_eq!((big.width, big.height), (16, 16));
        // A second of near-silence: Whisper runs and returns valid JSON.
        let out = run_on(
            &c,
            "ml.transcribe",
            vec![tone(vec![0.0; 16_000])],
            json!({"model_dir": &dir, "subtitle": "srt", "lang": "en"}),
        )
        .unwrap();
        let data = Json::from(out.into_iter().next().unwrap().into_data().unwrap());
        assert_eq!(data["language"], "en");
        assert!(data["subtitle"].is_string());
    }

    // ------------------------------------------------ real rten inference

    struct Tmp {
        path: std::path::PathBuf,
    }

    impl Tmp {
        fn new() -> Self {
            use std::sync::atomic::{AtomicU64, Ordering};
            static N: AtomicU64 = AtomicU64::new(0);
            let n = N.fetch_add(1, Ordering::Relaxed);
            let path =
                std::env::temp_dir().join(format!("oxi-ml-tools-{}-{n}", std::process::id()));
            std::fs::create_dir_all(path.join("models")).unwrap();
            Self { path }
        }
        fn models(&self) -> std::path::PathBuf {
            self.path.join("models")
        }
        fn put(&self, name: &str, bytes: &[u8]) {
            let p = self.models().join(name);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, bytes).unwrap();
        }
        fn dir(&self) -> String {
            self.models().to_string_lossy().into_owned()
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    /// 4×2 RGB: two white columns, then two black columns.
    fn half_white() -> Vec<u8> {
        let mut data = Vec::new();
        for _ in 0..2 {
            for x in 0..4 {
                let v = if x < 2 { 255 } else { 0 };
                data.extend_from_slice(&[v, v, v]);
            }
        }
        data
    }

    fn raster_of(out: Vec<Value>) -> Raster {
        out.into_iter().next().unwrap().into_raster().unwrap()
    }

    #[test]
    fn models_installed_in_memory_run_without_model_dir() {
        // Process-wide store: a name no other test uses.
        crate::install_model(
            "memtest-tools/matte.onnx",
            crate::onnx_fixture::mean_matte(),
        )
        .unwrap();
        let input = half_white();
        let out = run(
            "ml.remove-background",
            vec![rgb(4, 2, input)],
            json!({"model": "memtest-tools/matte.onnx"}),
        )
        .unwrap();
        let r = raster_of(out);
        assert_eq!((r.width, r.height, r.format), (4, 2, PixelFormat::Rgba8));
        let data = &r.frames[0].data;
        assert!(data[3] >= 250 && data[15] <= 5, "{data:?}");
        // A name that is not installed, without model_dir, is still missing.
        let err = run(
            "ml.remove-background",
            vec![rgb(4, 2, half_white())],
            json!({"model": "memtest-tools/other.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING", "{err}");
        // OCR with both models from the store.
        crate::install_model(
            "memtest-tools/det.onnx",
            crate::onnx_fixture::dark_detector(200, 64),
        )
        .unwrap();
        crate::install_model(
            "memtest-tools/rec.onnx",
            crate::onnx_fixture::dark_recogniser(),
        )
        .unwrap();
        let out = run(
            "ml.ocr",
            vec![two_blocks()],
            json!({
                "det_model": "memtest-tools/det.onnx",
                "rec_model": "memtest-tools/rec.onnx",
                "alphabet": " X",
            }),
        )
        .unwrap();
        let data = Json::from(out.into_iter().next().unwrap().into_data().unwrap());
        assert_eq!(data["text"].as_str(), Some("X X"), "{data}");
    }

    #[test]
    fn remove_background_runs_an_onnx_matte_through_rten() {
        let tmp = Tmp::new();
        tmp.put("my/matte.onnx", &crate::onnx_fixture::mean_matte());
        let input = half_white();
        let out = run(
            "ml.remove-background",
            vec![rgb(4, 2, input.clone())],
            json!({"model_dir": tmp.dir(), "model": "my/matte.onnx"}),
        )
        .unwrap();
        let r = raster_of(out);
        assert_eq!((r.width, r.height, r.format), (4, 2, PixelFormat::Rgba8));
        let data = &r.frames[0].data;
        assert_eq!(data.len(), 4 * 2 * 4);
        for (i, px) in data.chunks(4).enumerate() {
            // Colour is copied unchanged.
            assert_eq!(&px[..3], &input[i * 3..i * 3 + 3], "pixel {i}");
            let x = i % 4;
            if x == 0 {
                assert!(px[3] >= 250, "white edge kept: {px:?}");
            }
            if x == 3 {
                assert!(px[3] <= 5, "black edge removed: {px:?}");
            }
        }
    }

    #[test]
    fn threshold_makes_a_hard_matte_and_source_alpha_is_multiplied() {
        let tmp = Tmp::new();
        tmp.put("m.onnx", &crate::onnx_fixture::mean_matte());
        let out = run(
            "ml.remove-background",
            vec![rgb(4, 2, half_white())],
            json!({"model_dir": tmp.dir(), "model": "m.onnx", "threshold": 0.5}),
        )
        .unwrap();
        let r = raster_of(out);
        for px in r.frames[0].data.chunks(4) {
            assert!(px[3] == 0 || px[3] == 255, "{px:?}");
        }
        // Grey + alpha 128 input: alpha out is matte × 128.
        let mut la = Vec::new();
        for _ in 0..2 {
            for x in 0..4 {
                la.extend_from_slice(&[if x < 2 { 255 } else { 0 }, 128]);
            }
        }
        let out = run(
            "ml.remove-background",
            vec![Value::from(Raster::still(4, 2, PixelFormat::La8, la))],
            json!({"model_dir": tmp.dir(), "model": "m.onnx", "threshold": 0.5}),
        )
        .unwrap();
        let r = raster_of(out);
        assert_eq!(r.format, PixelFormat::Rgba8);
        let first = &r.frames[0].data[..4];
        assert_eq!(first, &[255, 255, 255, 128]);
        let last = &r.frames[0].data[28..32];
        assert_eq!(last, &[0, 0, 0, 0]);
    }

    #[test]
    fn sixteen_bit_and_float_inputs_keep_their_depth() {
        let tmp = Tmp::new();
        tmp.put("m.onnx", &crate::onnx_fixture::mean_matte());
        let mut f = Vec::new();
        for x in 0..4 {
            let v: f32 = if x < 2 { 1.0 } else { 0.0 };
            for _ in 0..3 {
                f.extend_from_slice(&v.to_ne_bytes());
            }
        }
        let out = run(
            "ml.remove-background",
            vec![Value::from(Raster::still(4, 1, PixelFormat::RgbF32, f))],
            json!({"model_dir": tmp.dir(), "model": "m.onnx"}),
        )
        .unwrap();
        let r = raster_of(out);
        assert_eq!(r.format, PixelFormat::RgbaF32);
        assert_eq!(r.frames[0].data.len(), 4 * 4 * 4);
        let mut g = Vec::new();
        for x in 0..4u16 {
            g.extend_from_slice(&(if x < 2 { 65_535u16 } else { 0 }).to_ne_bytes());
        }
        let out = run(
            "ml.remove-background",
            vec![Value::from(Raster::still(4, 1, PixelFormat::L16, g))],
            json!({"model_dir": tmp.dir(), "model": "m.onnx"}),
        )
        .unwrap();
        let r = raster_of(out);
        assert_eq!(r.format, PixelFormat::Rgba16);
        assert_eq!(r.frames[0].data.len(), 4 * 4 * 2);
    }

    #[test]
    fn corrupt_and_wrong_architecture_models_are_e_ml_infer() {
        let tmp = Tmp::new();
        tmp.put(
            "bad.onnx",
            b"\x08\x07\xff\xff\xff this is not a protobuf graph",
        );
        let err = run(
            "ml.remove-background",
            vec![solid(4, 4)],
            json!({"model_dir": tmp.dir(), "model": "bad.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
        tmp.put(
            "random.rten",
            &[0x52, 0x54, 0x45, 0x4e, 1, 0, 0, 0, 9, 9, 9, 9],
        );
        let err = run(
            "ml.remove-background",
            vec![solid(4, 4)],
            json!({"model_dir": tmp.dir(), "model": "random.rten"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
        tmp.put("empty.onnx", b"");
        let err = run(
            "ml.remove-background",
            vec![solid(4, 4)],
            json!({"model_dir": tmp.dir(), "model": "empty.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-SIZE", "{err}");
        // A matte model is not an OCR model: refused by the shape check.
        tmp.put("ocr/det.onnx", &crate::onnx_fixture::mean_matte());
        tmp.put("ocr/rec.onnx", &crate::onnx_fixture::mean_matte());
        let err = run(
            "ml.ocr",
            vec![solid(4, 4)],
            json!({"model_dir": tmp.dir(), "det_model": "ocr/det.onnx", "rec_model": "ocr/rec.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
        // Garbage bytes for OCR are E-ML-INFER too.
        tmp.put("ocr/bad.rten", b"garbage");
        let err = run(
            "ml.ocr",
            vec![solid(4, 4)],
            json!({"model_dir": tmp.dir(), "det_model": "ocr/bad.rten", "rec_model": "ocr/rec.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
    }

    #[test]
    fn custom_model_paths_are_jailed_in_model_dir() {
        let tmp = Tmp::new();
        std::fs::write(
            tmp.path.join("outside.onnx"),
            crate::onnx_fixture::mean_matte(),
        )
        .unwrap();
        tmp.put("ok.onnx", &crate::onnx_fixture::mean_matte());
        let abs = tmp.path.join("outside.onnx").to_string_lossy().into_owned();
        let mut names = vec![
            "../outside.onnx".to_string(),
            "a/../../outside.onnx".into(),
            abs,
        ];
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                tmp.path.join("outside.onnx"),
                tmp.models().join("link.onnx"),
            )
            .unwrap();
            names.push("link.onnx".into());
        }
        for name in &names {
            let err = run(
                "ml.remove-background",
                vec![solid(2, 2)],
                json!({"model_dir": tmp.dir(), "model": name}),
            )
            .unwrap_err();
            assert_eq!(err.code, "E-ML-MODEL-PATH", "model {name}: {err}");
            for (det, rec) in [(name.as_str(), "ok.onnx"), ("ok.onnx", name.as_str())] {
                let err = run(
                    "ml.ocr",
                    vec![solid(2, 2)],
                    json!({"model_dir": tmp.dir(), "det_model": det, "rec_model": rec}),
                )
                .unwrap_err();
                assert_eq!(err.code, "E-ML-MODEL-PATH", "{det} {rec}: {err}");
            }
        }
    }

    #[test]
    fn custom_model_options_are_checked() {
        let tmp = Tmp::new();
        tmp.put("weights.pth", b"not onnx");
        let err = run(
            "ml.remove-background",
            vec![solid(2, 2)],
            json!({"model_dir": tmp.dir(), "model": "weights.pth"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-FORMAT");
        let err = run(
            "ml.remove-background",
            vec![solid(2, 2)],
            json!({"model": "m.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        let err = run(
            "ml.remove-background",
            vec![solid(2, 2)],
            json!({"model_dir": tmp.dir(), "model": "absent.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        let err = run(
            "ml.ocr",
            vec![solid(2, 2)],
            json!({"model_dir": tmp.dir(), "det_model": "d.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-PAIR");
        // model_dir without OCR models: the hint names the ocrs-en download
        // and the bring-your-own route, not the unrunnable PaddleOCR archives.
        let err = run("ml.ocr", vec![solid(2, 2)], json!({"model_dir": tmp.dir()})).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        let hint = err.hint.clone().unwrap_or_default();
        assert!(hint.contains("ocrs-en"), "{hint}");
        assert!(hint.contains("det_model"), "{hint}");
        assert!(!hint.contains("PP-OCR"), "{hint}");
        let mut c = ctx();
        c.limits.max_input_bytes = 8;
        tmp.put("big.onnx", &[0u8; 64]);
        let err = run_on(
            &c,
            "ml.remove-background",
            vec![solid(2, 2)],
            json!({"model_dir": tmp.dir(), "model": "big.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-LIMIT-INPUT");
    }

    /// 200×64 white page with two black 40×24 blocks on one line.
    fn two_blocks() -> Value {
        let (w, h) = (200usize, 64usize);
        let mut data = vec![255u8; w * h * 3];
        for y in 20..44 {
            for x in (20..60).chain(100..140) {
                let i = (y * w + x) * 3;
                data[i..i + 3].copy_from_slice(&[0, 0, 0]);
            }
        }
        rgb(w as u32, h as u32, data)
    }

    #[test]
    fn ocr_runs_detection_and_recognition_models_end_to_end() {
        let tmp = Tmp::new();
        tmp.put("ocr/det.onnx", &crate::onnx_fixture::dark_detector(200, 64));
        tmp.put("ocr/rec.onnx", &crate::onnx_fixture::dark_recogniser());
        let out = run(
            "ml.ocr",
            vec![two_blocks()],
            json!({
                "model_dir": tmp.dir(),
                "det_model": "ocr/det.onnx",
                "rec_model": "ocr/rec.onnx",
                "alphabet": " X",
            }),
        )
        .unwrap();
        let data = Json::from(out.into_iter().next().unwrap().into_data().unwrap());
        assert_eq!(data["text"].as_str(), Some("X X"), "{data}");
        let words = data["words"].as_array().unwrap();
        assert_eq!(words.len(), 2, "{data}");
        let x0 = words[0]["x"].as_f64().unwrap();
        let x1 = words[1]["x"].as_f64().unwrap();
        assert!((10.0..=30.0).contains(&x0), "{data}");
        assert!((90.0..=110.0).contains(&x1), "{data}");
        for w in words {
            let y = w["y"].as_f64().unwrap();
            let h = w["h"].as_f64().unwrap();
            assert!((10.0..=24.0).contains(&y), "{w}");
            assert!((20.0..=40.0).contains(&h), "{w}");
            assert!(w["w"].as_f64().unwrap() > 0.0, "{w}");
        }
        // The default ocrs file names in model_dir are picked up without options.
        tmp.put(
            "ocr/text-detection.onnx",
            &crate::onnx_fixture::dark_detector(200, 64),
        );
        tmp.put(
            "ocr/text-recognition.onnx",
            &crate::onnx_fixture::dark_recogniser(),
        );
        let out = run(
            "ml.ocr",
            vec![two_blocks()],
            json!({"model_dir": tmp.dir(), "alphabet": " X"}),
        )
        .unwrap();
        let data = Json::from(out.into_iter().next().unwrap().into_data().unwrap());
        assert_eq!(data["text"].as_str(), Some("X X"), "{data}");
        // Without the custom alphabet the 3-class model does not fit ocrs's default.
        let err = run(
            "ml.ocr",
            vec![two_blocks()],
            json!({"model_dir": tmp.dir()}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
    }

    /// Reviewer repro: a detector that declares `[1, 1, 64, 200]` in but
    /// returns `[1, 1, 1, 1]` used to panic inside rten-tensor (process abort
    /// in the `panic = "abort"` profiles). Both the honest declaration and a
    /// lying one must give `E-ML-INFER`.
    #[test]
    fn ocr_refuses_a_detector_whose_output_is_not_its_input_size() {
        use crate::onnx_fixture::{Attr, Dim, Node, model};
        let input: &[Dim] = &[
            Dim::Fixed(1),
            Dim::Fixed(1),
            Dim::Fixed(64),
            Dim::Fixed(200),
        ];
        let reduce = || Node {
            op: "ReduceMean",
            inputs: vec!["image"],
            output: "prob",
            attrs: vec![("axes", Attr::Ints(vec![2, 3])), ("keepdims", Attr::Int(1))],
        };
        let honest = model(
            ("image", input),
            (
                "prob",
                &[Dim::Fixed(1), Dim::Fixed(1), Dim::Fixed(1), Dim::Fixed(1)],
            ),
            &[reduce()],
            &[],
        );
        let lying = model(("image", input), ("prob", input), &[reduce()], &[]);
        let open = model(
            ("image", input),
            (
                "prob",
                &[Dim::Sym("n"), Dim::Sym("c"), Dim::Sym("h"), Dim::Sym("w")],
            ),
            &[reduce()],
            &[],
        );
        for (name, det) in [("honest", honest), ("lying", lying), ("open", open)] {
            let tmp = Tmp::new();
            tmp.put("ocr/det.onnx", &det);
            tmp.put("ocr/rec.onnx", &crate::onnx_fixture::dark_recogniser());
            let err = run(
                "ml.ocr",
                vec![two_blocks()],
                json!({
                    "model_dir": tmp.dir(),
                    "det_model": "ocr/det.onnx",
                    "rec_model": "ocr/rec.onnx",
                    "alphabet": " X",
                }),
            )
            .unwrap_err();
            assert_eq!(err.code, "E-ML-INFER", "{name}: {err}");
            assert!(err.message.contains("text-detection"), "{name}: {err}");
        }
    }

    /// A recogniser that collapses the batch, or returns a 4-D tensor, is
    /// refused before ocrs indexes into its output.
    #[test]
    fn ocr_refuses_a_recogniser_with_the_wrong_output_shape() {
        use crate::onnx_fixture::{Attr, Dim, Node, model};
        let input: &[Dim] = &[
            Dim::Sym("batch"),
            Dim::Fixed(1),
            Dim::Fixed(64),
            Dim::Sym("width"),
        ];
        // [N, 1, 64, W] -> [1, 1, 64, W]: the batch is averaged away.
        let collapsed = model(
            ("line", input),
            (
                "scores",
                &[Dim::Sym("a"), Dim::Sym("b"), Dim::Sym("c"), Dim::Sym("d")],
            ),
            &[Node {
                op: "ReduceMean",
                inputs: vec!["line"],
                output: "scores",
                attrs: vec![("axes", Attr::Ints(vec![0])), ("keepdims", Attr::Int(1))],
            }],
            &[],
        );
        // Declares 3-D output, returns the 4-D input.
        let lying = model(
            ("line", input),
            ("scores", &[Dim::Sym("s"), Dim::Sym("n"), Dim::Fixed(3)]),
            &[Node {
                op: "Relu",
                inputs: vec!["line"],
                output: "scores",
                attrs: vec![],
            }],
            &[],
        );
        for (name, rec) in [("collapsed", collapsed), ("lying", lying)] {
            let tmp = Tmp::new();
            tmp.put("ocr/det.onnx", &crate::onnx_fixture::dark_detector(200, 64));
            tmp.put("ocr/rec.onnx", &rec);
            let err = run(
                "ml.ocr",
                vec![two_blocks()],
                json!({
                    "model_dir": tmp.dir(),
                    "det_model": "ocr/det.onnx",
                    "rec_model": "ocr/rec.onnx",
                    "alphabet": " X",
                }),
            )
            .unwrap_err();
            assert_eq!(err.code, "E-ML-INFER", "{name}: {err}");
            assert!(err.message.contains("text-recognition"), "{name}: {err}");
        }
    }

    // ------------------------------------------------------------ upscale

    /// Deterministic noisy RGB8 image, so every pixel differs from its
    /// neighbours and a seam or an off-by-one shows up as a mismatch.
    fn noise(w: u32, h: u32, ch: usize) -> Vec<u8> {
        let mut x: u32 = 0x1234_5678;
        (0..(w * h) as usize * ch)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x >> 24) as u8
            })
            .collect()
    }

    /// Nearest-neighbour reference: every source pixel repeated `s × s`.
    fn nearest(data: &[u8], w: u32, h: u32, ch: usize, s: u32) -> Vec<u8> {
        let mut out = Vec::new();
        for y in 0..h * s {
            for x in 0..w * s {
                let at = ((y / s) * w + x / s) as usize * ch;
                out.extend_from_slice(&data[at..at + ch]);
            }
        }
        out
    }

    fn upscale_with(model: &[u8], input: Value, opts: Json) -> Result<Raster> {
        let tmp = Tmp::new();
        tmp.put("sr.onnx", model);
        let mut o = opts;
        o["model_dir"] = json!(tmp.dir());
        o["model"] = json!("sr.onnx");
        run("ml.upscale", vec![input], o).map(raster_of)
    }

    #[test]
    fn tiles_and_seams_reproduce_a_nearest_neighbour_model_exactly() {
        let x4 = crate::onnx_fixture::nearest_upscaler(4, None, None);
        // 70×45 with 32-pixel tiles: 3×2 tiles, ragged last row and column.
        let (w, h) = (70, 45);
        let data = noise(w, h, 3);
        let out = upscale_with(
            &x4,
            rgb(w, h, data.clone()),
            json!({"scale": 4, "tile": 32}),
        )
        .unwrap();
        assert_eq!(
            (out.width, out.height, out.format),
            (280, 180, PixelFormat::Rgb8)
        );
        assert!(
            out.frames[0].data == nearest(&data, w, h, 3, 4),
            "4× differs"
        );
        // scale=2 from a 4× model: the area filter of a 4× nearest result is
        // the 2× nearest result.
        let out = upscale_with(
            &x4,
            rgb(w, h, data.clone()),
            json!({"scale": 2, "tile": 48}),
        )
        .unwrap();
        assert_eq!((out.width, out.height), (140, 90));
        assert!(
            out.frames[0].data == nearest(&data, w, h, 3, 2),
            "2× differs"
        );
        // Default tile (256) is a single tile here: same answer.
        let out = upscale_with(&x4, rgb(w, h, data.clone()), json!({"scale": 4})).unwrap();
        assert!(out.frames[0].data == nearest(&data, w, h, 3, 4));
    }

    #[test]
    fn a_fixed_input_model_is_fed_fixed_windows() {
        // [1, 3, 24, 24] → [1, 3, 48, 48]: core 12, context 6.
        let x2 = crate::onnx_fixture::nearest_upscaler(2, Some(24), None);
        let (w, h) = (50, 31);
        let data = noise(w, h, 3);
        let out = upscale_with(&x2, rgb(w, h, data.clone()), json!({"scale": 2})).unwrap();
        assert_eq!((out.width, out.height), (100, 62));
        assert!(out.frames[0].data == nearest(&data, w, h, 3, 2));
        // A 2× model cannot make 4×.
        let err = upscale_with(&x2, rgb(w, h, data), json!({"scale": 4})).unwrap_err();
        assert_eq!(err.code, "E-ML-SCALE", "{err}");
    }

    #[test]
    fn tiny_and_one_pixel_wide_images_upscale() {
        let x4 = crate::onnx_fixture::nearest_upscaler(4, None, None);
        for (w, h) in [(1, 1), (1, 9), (9, 1), (2, 300)] {
            let data = noise(w, h, 3);
            let out = upscale_with(
                &x4,
                rgb(w, h, data.clone()),
                json!({"scale": 4, "tile": 32}),
            )
            .unwrap();
            assert_eq!((out.width, out.height), (w * 4, h * 4));
            assert!(out.frames[0].data == nearest(&data, w, h, 3, 4), "{w}×{h}");
        }
    }

    #[test]
    fn alpha_grey_sixteen_bit_and_float_keep_their_layout() {
        let x4 = crate::onnx_fixture::nearest_upscaler(4, None, None);
        // RGBA8: colour from the model, alpha bicubic (flat alpha stays flat).
        let mut rgba = noise(5, 3, 4);
        for px in rgba.chunks_mut(4) {
            px[3] = 128;
        }
        let out = upscale_with(
            &x4,
            Value::from(Raster::still(5, 3, PixelFormat::Rgba8, rgba.clone())),
            json!({"scale": 2}),
        )
        .unwrap();
        assert_eq!(
            (out.width, out.height, out.format),
            (10, 6, PixelFormat::Rgba8)
        );
        let want = nearest(&rgba, 5, 3, 4, 2);
        for (got, want) in out.frames[0].data.chunks(4).zip(want.chunks(4)) {
            assert_eq!(&got[..3], &want[..3]);
            assert_eq!(got[3], 128);
        }
        // A hard alpha edge stays monotone and inside [0, 255].
        let mut edge = vec![0u8; 4 * 4 * 2];
        for (i, px) in edge.chunks_mut(4).enumerate() {
            px[3] = if i % 4 < 2 { 255 } else { 0 };
        }
        let out = upscale_with(
            &x4,
            Value::from(Raster::still(4, 2, PixelFormat::Rgba8, edge)),
            json!({"scale": 4}),
        )
        .unwrap();
        let row: Vec<u8> = out.frames[0]
            .data
            .chunks(4)
            .take(16)
            .map(|p| p[3])
            .collect();
        assert_eq!(row[0], 255);
        assert_eq!(row[15], 0);
        assert!(row.windows(2).all(|p| p[0] >= p[1]), "{row:?}");
        // L16: grey in, grey out, values exact.
        let grey: Vec<u16> = (0..12u16).map(|i| i * 5_000).collect();
        let bytes: Vec<u8> = grey.iter().flat_map(|v| v.to_ne_bytes()).collect();
        let out = upscale_with(
            &x4,
            Value::from(Raster::still(4, 3, PixelFormat::L16, bytes.clone())),
            json!({"scale": 4}),
        )
        .unwrap();
        assert_eq!(out.format, PixelFormat::L16);
        assert!(out.frames[0].data == nearest(&bytes, 4, 3, 2, 4));
        // RgbF32 in [0, 1].
        let floats: Vec<u8> = (0..6 * 3)
            .flat_map(|i| (i as f32 / 17.0).to_ne_bytes())
            .collect();
        let out = upscale_with(
            &x4,
            Value::from(Raster::still(3, 2, PixelFormat::RgbF32, floats.clone())),
            json!({"scale": 2}),
        )
        .unwrap();
        assert_eq!(out.format, PixelFormat::RgbF32);
        let want = nearest(&floats, 3, 2, 12, 2);
        let f = |b: &[u8]| f32::from_ne_bytes(b.try_into().unwrap());
        assert_eq!(out.frames[0].data.len(), want.len());
        for (got, want) in out.frames[0].data.chunks(4).zip(want.chunks(4)) {
            assert!((f(got) - f(want)).abs() < 1e-5, "{} vs {}", f(got), f(want));
        }
    }

    #[test]
    fn upscale_refuses_wrong_shaped_identity_and_non_finite_models() {
        let image = rgb(6, 6, noise(6, 6, 3));
        // [1, 1, H, W] matte: wrong channel count.
        let err =
            upscale_with(&crate::onnx_fixture::mean_matte(), image.clone(), json!({})).unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
        // 1×: not an upscaler.
        let err = upscale_with(
            &crate::onnx_fixture::identity_image(),
            image.clone(),
            json!({}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
        assert!(err.message.contains("scales by 1"), "{err}");
        // Not an ONNX file at all.
        let err = upscale_with(b"garbage", image.clone(), json!({})).unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
        // Log of a black pixel is -inf: the probe passes (no black), the
        // tile holding the black pixel fails.
        let log = crate::onnx_fixture::nearest_upscaler(4, None, Some("Log"));
        let mut data = vec![200u8; 40 * 40 * 3];
        data[(30 * 40 + 35) * 3] = 0;
        let err = upscale_with(&log, rgb(40, 40, data), json!({"tile": 32})).unwrap_err();
        assert_eq!(err.code, "E-ML-INFER", "{err}");
        assert!(err.message.contains("not finite"), "{err}");
    }

    struct CancelAfter {
        token: oxi_core::CancelToken,
        tiles: std::sync::atomic::AtomicU64,
    }

    impl oxi_core::Reporter for CancelAfter {
        fn emit(&self, event: oxi_core::Event) {
            if let oxi_core::Event::Progress { done, unit, .. } = event
                && unit == "tile"
            {
                self.tiles.store(done, std::sync::atomic::Ordering::SeqCst);
                if done >= 2 {
                    self.token.cancel();
                }
            }
        }
    }

    #[test]
    fn upscale_stops_between_tiles_when_cancelled() {
        let tmp = Tmp::new();
        tmp.put(
            "sr.onnx",
            &crate::onnx_fixture::nearest_upscaler(4, None, None),
        );
        let mut c = ctx();
        let reporter = Arc::new(CancelAfter {
            token: c.cancel.clone(),
            tiles: Default::default(),
        });
        c.reporter = reporter.clone();
        let err = run_on(
            &c,
            "ml.upscale",
            vec![rgb(128, 128, noise(128, 128, 3))],
            json!({"model_dir": tmp.dir(), "model": "sr.onnx", "tile": 32}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-CANCELLED");
        // 16 tiles in all; it stopped right after the second.
        assert_eq!(reporter.tiles.load(std::sync::atomic::Ordering::SeqCst), 2);
        // A deadline that has passed is E-LIMIT-TIME.
        let mut c = ctx();
        c.deadline = Some(Arc::new(|| true));
        let err = run_on(
            &c,
            "ml.upscale",
            vec![rgb(8, 8, noise(8, 8, 3))],
            json!({"model_dir": tmp.dir(), "model": "sr.onnx"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-LIMIT-TIME");
    }

    // ------------------------------------------- real weights, if present

    fn installed_model_dir(file: &str) -> Option<std::path::PathBuf> {
        std::env::var_os("OXI_MODEL_DIR")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| {
                    std::path::PathBuf::from(h).join("Library/Application Support/oxibench/models")
                })
            })
            .filter(|d| d.join(file).is_file())
    }

    /// Packed RGB8 of a 24- or 32-bit uncompressed BMP (what `sips` writes).
    fn read_bmp(bytes: &[u8]) -> (u32, u32, Vec<u8>) {
        let u32_at = |o: usize| u32::from_le_bytes(bytes[o..o + 4].try_into().unwrap());
        let off = u32_at(10) as usize;
        let w = u32_at(18);
        let h_raw = i32::from_le_bytes(bytes[22..26].try_into().unwrap());
        let bpp = u16::from_le_bytes(bytes[28..30].try_into().unwrap()) as usize / 8;
        assert!(bpp == 3 || bpp == 4, "{bpp}");
        let h = h_raw.unsigned_abs();
        let stride = (w as usize * bpp).div_ceil(4) * 4;
        let mut out = Vec::new();
        for y in 0..h as usize {
            let row = if h_raw > 0 { h as usize - 1 - y } else { y };
            for x in 0..w as usize {
                let p = off + row * stride + x * bpp;
                out.extend_from_slice(&[bytes[p + 2], bytes[p + 1], bytes[p]]);
            }
        }
        (w, h, out)
    }

    /// A detailed, anti-aliased picture (4×4 supersampled), like an SVG
    /// render: a textured background, discs, a rotated grating and thin
    /// glyph-like strokes.
    fn synthetic(w: u32, h: u32) -> Vec<u8> {
        let shade = |x: f32, y: f32| -> [f32; 3] {
            let tex = 0.5
                + 0.15 * (x * 0.21).sin() * (y * 0.17).cos()
                + 0.1 * ((x + 2.0 * y) * 0.09).sin();
            let mut c = [tex * 0.9, tex * 0.8, tex * 0.6];
            let disc = |cx: f32, cy: f32, r: f32| (x - cx).hypot(y - cy) < r;
            if disc(60.0, 50.0, 34.0) {
                c = [0.85, 0.2, 0.15];
            }
            if disc(150.0, 100.0, 22.0) {
                c = [0.1, 0.3, 0.8];
            }
            let (u, v) = (0.8 * x + 0.6 * y, -0.6 * x + 0.8 * y);
            if (100.0..180.0).contains(&x) && y < 60.0 && (u / 5.0).floor() as i32 % 2 == 0 {
                c = [0.95, 0.95, 0.9];
            }
            // "Text": strokes 1.5 px wide on a 12×16 grid in the lower left.
            if x < 110.0 && y > 95.0 {
                let (gx, gy) = (x % 12.0, (y - 95.0) % 16.0);
                let k = ((x / 12.0) as i32 * 7 + ((y - 95.0) / 16.0) as i32 * 3) % 4;
                let stroke = match k {
                    0 => gx < 1.5 || gy < 1.5,
                    1 => (gx - gy * 0.6).abs() < 1.0,
                    2 => (gx - 6.0).abs() < 0.75 || (gy - 8.0).abs() < 0.75,
                    _ => (gx - 6.0).hypot(gy - 8.0) < 4.5 && (gx - 6.0).hypot(gy - 8.0) > 3.0,
                };
                if stroke && gy < 13.0 && gx < 10.0 {
                    c = [0.05, 0.05, 0.08];
                }
            }
            let _ = v;
            c
        };
        let mut out = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let mut acc = [0.0f32; 3];
                for j in 0..4 {
                    for i in 0..4 {
                        let c = shade(
                            x as f32 + (i as f32 + 0.5) / 4.0,
                            y as f32 + (j as f32 + 0.5) / 4.0,
                        );
                        for k in 0..3 {
                            acc[k] += c[k] / 16.0;
                        }
                    }
                }
                out.extend(
                    acc.iter()
                        .map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8),
                );
            }
        }
        out
    }

    fn box_down(data: &[u8], w: u32, h: u32, f: u32) -> Vec<u8> {
        let (dw, dh) = (w / f, h / f);
        let mut out = Vec::new();
        for y in 0..dh {
            for x in 0..dw {
                for c in 0..3 {
                    let mut sum = 0u32;
                    for j in 0..f {
                        for i in 0..f {
                            sum +=
                                u32::from(data[(((y * f + j) * w + x * f + i) * 3 + c) as usize]);
                        }
                    }
                    out.push(((sum as f32) / (f * f) as f32).round() as u8);
                }
            }
        }
        out
    }

    fn luma(data: &[u8]) -> Vec<f32> {
        data.chunks(3)
            .map(|p| 0.299 * f32::from(p[0]) + 0.587 * f32::from(p[1]) + 0.114 * f32::from(p[2]))
            .collect()
    }

    fn psnr(a: &[u8], b: &[u8]) -> f64 {
        let mse = a
            .iter()
            .zip(b)
            .map(|(x, y)| (f64::from(*x) - f64::from(*y)).powi(2))
            .sum::<f64>()
            / a.len() as f64;
        10.0 * (255.0f64 * 255.0 / mse.max(1e-12)).log10()
    }

    /// Mean SSIM of the luma over 8×8 blocks.
    fn ssim(a: &[u8], b: &[u8], w: u32, h: u32) -> f64 {
        let (la, lb) = (luma(a), luma(b));
        let (c1, c2) = ((0.01f64 * 255.0).powi(2), (0.03f64 * 255.0).powi(2));
        let mut total = 0.0;
        let mut n = 0.0;
        for by in 0..h / 8 {
            for bx in 0..w / 8 {
                let idx: Vec<usize> = (0..64)
                    .map(|k| ((by * 8 + k / 8) * w + bx * 8 + k % 8) as usize)
                    .collect();
                let ma = idx.iter().map(|&i| f64::from(la[i])).sum::<f64>() / 64.0;
                let mb = idx.iter().map(|&i| f64::from(lb[i])).sum::<f64>() / 64.0;
                let (mut va, mut vb, mut cov) = (0.0, 0.0, 0.0);
                for &i in &idx {
                    let (da, db) = (f64::from(la[i]) - ma, f64::from(lb[i]) - mb);
                    va += da * da;
                    vb += db * db;
                    cov += da * db;
                }
                let (va, vb, cov) = (va / 63.0, vb / 63.0, cov / 63.0);
                total += ((2.0 * ma * mb + c1) * (2.0 * cov + c2))
                    / ((ma * ma + mb * mb + c1) * (va + vb + c2));
                n += 1.0;
            }
        }
        total / n
    }

    fn bicubic_rgb(data: &[u8], w: u32, h: u32, s: u32) -> Vec<u8> {
        let c = ctx();
        let planes: Vec<Vec<f32>> = (0..3)
            .map(|ch| {
                let p: Vec<f32> = data.chunks(3).map(|px| f32::from(px[ch]) / 255.0).collect();
                crate::upscale::bicubic_plane(&c, &p, w, h, w * s, h * s).unwrap()
            })
            .collect();
        (0..(w * s * h * s) as usize)
            .flat_map(|i| planes.iter().map(move |p| (p[i] * 255.0).round() as u8))
            .collect()
    }

    /// Downscale an original 4× (and 2×), upscale back with the installed
    /// weights and with bicubic, and compare both against the original.
    /// Set OXI_UPSCALE_PHOTO to a 24/32-bit BMP of a photo (for example from
    /// `sips -s format bmp`); otherwise a synthetic picture is used. Skips
    /// when the weights are absent.
    #[test]
    fn real_esrgan_weights_upscale_and_are_compared_with_bicubic() {
        let Some(dir) = installed_model_dir("upscale/realesr-general-x4v3.onnx") else {
            return;
        };
        let (w, h, orig) = match std::env::var_os("OXI_UPSCALE_PHOTO") {
            Some(p) => read_bmp(&std::fs::read(p).unwrap()),
            None => (192, 144, synthetic(192, 144)),
        };
        let (w, h) = (w / 4 * 4, h / 4 * 4);
        let orig: Vec<u8> = orig
            .chunks((orig.len() / 3 / h.max(1) as usize).max(1) * 3)
            .take(h as usize)
            .flat_map(|row| row[..w as usize * 3].to_vec())
            .collect();
        let mut models = vec!["general"];
        if dir.join("upscale/RealESRGAN_x4plus.onnx").is_file() {
            models.push("x4plus");
        }
        for s in [4u32, 2] {
            let small = box_down(&orig, w, h, s);
            let (sw, sh) = (w / s, h / s);
            let bic = bicubic_rgb(&small, sw, sh, s);
            eprintln!(
                "{w}x{h} from {sw}x{sh} ({s}x): bicubic PSNR {:.2} dB SSIM {:.4}",
                psnr(&orig, &bic),
                ssim(&orig, &bic, w, h)
            );
            for m in &models {
                let t = std::time::Instant::now();
                let out = run(
                    "ml.upscale",
                    vec![rgb(sw, sh, small.clone())],
                    json!({"model_dir": &dir, "model": m, "scale": s, "tile": 64}),
                )
                .map(raster_of)
                .unwrap();
                assert_eq!((out.width, out.height), (w, h));
                let got = &out.frames[0].data;
                if let Some(d) = std::env::var_os("OXI_UPSCALE_DUMP") {
                    let d = std::path::PathBuf::from(d);
                    let ppm = |name: &str, px: &[u8]| {
                        let mut f = format!("P6 {w} {h} 255\n").into_bytes();
                        f.extend_from_slice(px);
                        std::fs::write(d.join(name), f).unwrap();
                    };
                    ppm("orig.ppm", &orig);
                    ppm(&format!("bicubic-{s}x.ppm"), &bic);
                    ppm(&format!("{m}-{s}x.ppm"), got);
                }
                let p = psnr(&orig, got);
                eprintln!(
                    "  {m}: PSNR {p:.2} dB SSIM {:.4} ({:?})",
                    ssim(&orig, got, w, h),
                    t.elapsed()
                );
                // Within a few dB of bicubic: a swapped channel or a wrong
                // normalisation costs far more than that.
                assert!(p > psnr(&orig, &bic) - 6.0, "{m} {s}x PSNR {p}");
            }
        }
        // Tiling: 32-pixel tiles against one tile for the whole image.
        let (sw, sh) = (w / 4, h / 4);
        let small = box_down(&orig, w, h, 4);
        let one = |tile: u32| {
            run(
                "ml.upscale",
                vec![rgb(sw, sh, small.clone())],
                json!({"model_dir": &dir, "scale": 4, "tile": tile}),
            )
            .map(raster_of)
            .unwrap()
            .frames[0]
                .data
                .clone()
        };
        let (tiled, whole) = (one(32), one(1024));
        let max = tiled
            .iter()
            .zip(&whole)
            .map(|(a, b)| a.abs_diff(*b))
            .max()
            .unwrap();
        let mean = tiled
            .iter()
            .zip(&whole)
            .map(|(a, b)| f64::from(a.abs_diff(*b)))
            .sum::<f64>()
            / tiled.len() as f64;
        eprintln!(
            "  tile 32 vs one tile: max |diff| {max}, mean {mean:.4}, PSNR {:.2} dB",
            psnr(&tiled, &whole)
        );
        assert!(psnr(&tiled, &whole) > 40.0, "seams: max {max} mean {mean}");
    }

    /// Release-build timings with the installed weights. Run with
    /// `OXI_UPSCALE_TIMING=1 cargo test --release -p oxi-ml timings -- --nocapture`.
    #[test]
    fn real_esrgan_timings() {
        if std::env::var_os("OXI_UPSCALE_TIMING").is_none() {
            return;
        }
        let Some(dir) = installed_model_dir("upscale/realesr-general-x4v3.onnx") else {
            return;
        };
        let cases: [(&str, u32, u32, u32); 5] = [
            ("general", 256, 256, 4),
            ("general", 1000, 750, 4),
            ("general", 1000, 750, 2),
            ("x4plus", 256, 256, 4),
            ("x4plus", 1000, 750, 2),
        ];
        let only = std::env::var("OXI_UPSCALE_TIMING").unwrap_or_default();
        for (m, w, h, s) in cases {
            if only == "quick" && (m == "x4plus" || w > 256) {
                continue;
            }
            let image = rgb(w, h, synthetic(w, h));
            let t = std::time::Instant::now();
            let out = run(
                "ml.upscale",
                vec![image],
                json!({"model_dir": &dir, "model": m, "scale": s}),
            )
            .map(raster_of)
            .unwrap();
            eprintln!(
                "{m} {w}x{h} -> {}x{} : {:?}",
                out.width,
                out.height,
                t.elapsed()
            );
        }
    }
}
