//! Models screen, missing-model offer and the ML landing pages, without a
//! window. Registries here are built by hand so the Windows/Linux case (no
//! Apple Vision) runs on every host. Downloads use a fake `curl` script.

use crate::model::{OutputArtifact, Workbench, readable_result, subtitle_artifacts};
use crate::models::{self, Job, ModelsPanel};
use crate::present::NoticeLevel;
use crate::routes::{parse_route, resolve_tool, vision_landings};
use oxi::io::models::{FileSpec, Installed, ModelSpec, ModelStatus};
use oxi::{
    CancelToken, Cost, Ctx, Kind, OxiError, Pipeline, Registry, Signature, Tool, ToolOptions, Value,
};
use serde_json::{Map, Value as Json};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const ABC_SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

#[allow(dead_code)]
#[derive(ToolOptions)]
struct OcrOpts {
    /// Model directory
    model_dir: Option<PathBuf>,
    /// Detection model
    det_model: Option<String>,
    /// Recognition model
    rec_model: Option<String>,
}

#[allow(dead_code)]
#[derive(ToolOptions)]
struct CutOpts {
    /// Model directory
    model_dir: Option<PathBuf>,
    /// Own model
    model: Option<String>,
}

#[allow(dead_code)]
#[derive(ToolOptions)]
struct TranscribeOpts {
    /// Model directory
    model_dir: Option<PathBuf>,
    /// Whisper size
    #[opt(default = "tiny", choices = ["tiny", "base"])]
    model: String,
    /// Subtitles
    #[opt(default = "none", choices = ["none", "srt", "vtt"])]
    subtitle: String,
}

#[allow(dead_code)]
#[derive(ToolOptions)]
struct NoOpts {
    /// Accuracy
    level: Option<String>,
}

macro_rules! tool {
    ($ty:ident, $id:literal, $opts:ty) => {
        struct $ty;
        impl Tool for $ty {
            fn id(&self) -> &'static str {
                $id
            }
            fn stability(&self) -> oxi::Stability {
                oxi::Stability::Experimental
            }
            fn summary(&self) -> &'static str {
                "test"
            }
            fn signature(&self) -> Signature {
                Signature::transform(Kind::Any)
            }
            fn options(&self) -> &'static oxi::OptionSchema {
                <$opts>::schema()
            }
            fn estimate(&self, _: Option<&oxi::ProbeReport>) -> Cost {
                Cost::default()
            }
            fn run(&self, _: &Ctx, i: Vec<Value>, _: &oxi::Options) -> oxi::Result<Vec<Value>> {
                Ok(i)
            }
        }
    };
}
tool!(MlOcr, "ml.ocr", OcrOpts);
tool!(MlCut, "ml.remove-background", CutOpts);
tool!(MlTranscribe, "ml.transcribe", TranscribeOpts);
tool!(AppleOcrPdf, "apple.ocr-pdf", NoOpts);
tool!(AppleCut, "apple.remove-bg", NoOpts);

/// A Windows or Linux build: the cross-platform ML tools, no Apple Vision.
fn ml_only() -> Registry {
    let mut r = Registry::new();
    r.add(MlOcr);
    r.add(MlCut);
    r.add(MlTranscribe);
    r
}

fn with_apple() -> Registry {
    let mut r = ml_only();
    r.add(AppleOcrPdf);
    r.add(AppleCut);
    r
}

fn spec(name: &str, licence: &str, files: &[&str]) -> ModelSpec {
    ModelSpec {
        name: name.into(),
        version: "1".into(),
        summary: "test weights".into(),
        licence: licence.into(),
        runnable: true,
        files: files
            .iter()
            .map(|f| FileSpec {
                name: (*f).into(),
                bytes: 3,
                sha256: ABC_SHA.into(),
                url: "https://example.invalid/abc.bin".into(),
            })
            .collect(),
    }
}

fn specs() -> Vec<ModelSpec> {
    vec![
        spec("whisper-tiny", "Apache-2.0", &["whisper/tiny/a.bin"]),
        spec("ocrs-en", "CC-BY-SA-4.0", &["ocr/det.bin", "ocr/rec.bin"]),
        spec("u2netp", "Apache-2.0", &["matting/u2netp.bin"]),
    ]
}

struct Tmp(PathBuf);

impl Tmp {
    fn new(label: &str) -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("oxi-ui-models-{label}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(std::fs::canonicalize(dir).unwrap())
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn panel(dir: &Path) -> ModelsPanel {
    ModelsPanel::new(specs(), Some((dir.to_path_buf(), "OXI_MODEL_DIR")))
}

// ------------------------------------------------------------ routes

#[test]
fn without_apple_vision_the_ml_tools_take_every_vision_page() {
    let reg = ml_only();
    let paths: Vec<&str> = vision_landings(&reg).iter().map(|l| l.path).collect();
    assert_eq!(paths, ["/ocr", "/remove-bg", "/transcribe"]);
    for (path, id) in [
        ("/ocr", "ml.ocr"),
        ("/remove-bg", "ml.remove-background"),
        ("/transcribe", "ml.transcribe"),
    ] {
        let landing = parse_route(path).unwrap();
        assert_eq!(resolve_tool(&reg, landing), Some(id), "{path}");
        let mut session = Workbench::default();
        session.apply_route(&reg, path).unwrap();
        assert_eq!(session.selected_tool.as_deref(), Some(id));
        assert!(session.armed && session.notice.is_none());
    }
}

#[test]
fn apple_vision_stays_preferred_where_it_exists() {
    let reg = with_apple();
    let ids: Vec<Option<&str>> = vision_landings(&reg)
        .iter()
        .map(|l| resolve_tool(&reg, l))
        .collect();
    assert_eq!(
        ids,
        [
            Some("apple.ocr-pdf"),
            Some("apple.remove-bg"),
            Some("ml.transcribe")
        ]
    );
}

#[test]
fn transcribe_page_presets_srt_subtitles_or_says_it_is_missing() {
    let reg = ml_only();
    let mut session = Workbench::default();
    session.apply_route(&reg, "/transcribe").unwrap();
    assert_eq!(session.landing_title, "Transcribe audio");
    assert_eq!(
        session.form_values.get("subtitle").map(String::as_str),
        Some("srt")
    );
    // The preset differs from the default, so it reaches the pipeline.
    let pipeline = session.armed_pipeline(&reg).unwrap();
    let step = pipeline.steps.first().unwrap();
    assert_eq!(step.tool, "ml.transcribe");
    assert_eq!(step.opts.get("subtitle"), Some(&Json::String("srt".into())));

    // A build without ml.transcribe: a warning, never an armed export.
    let mut bare = Workbench::default();
    bare.apply_route(&Registry::new(), "/transcribe").unwrap();
    assert!(!bare.armed);
    assert_eq!(bare.notice_level, NoticeLevel::Warning);
    assert!(bare.notice.as_deref().unwrap().contains("not available"));
}

// ------------------------------------------------------------ which model

#[test]
fn the_model_a_step_needs_follows_its_options() {
    let none = Map::new();
    assert_eq!(models::model_for("ocr", &none), Some("ocrs-en"));
    assert_eq!(
        models::model_for("remove-background", &none),
        Some("u2netp")
    );
    assert_eq!(models::model_for("transcribe", &none), Some("whisper-tiny"));
    let mut base = Map::new();
    base.insert("model".into(), Json::String("base".into()));
    assert_eq!(models::model_for("transcribe", &base), Some("whisper-base"));
    // Bring-your-own weights need no download.
    assert_eq!(models::model_for("remove-background", &base), None);
    let mut own = Map::new();
    own.insert("det_model".into(), Json::String("mine.onnx".into()));
    assert_eq!(models::model_for("ocr", &own), None);
    assert_eq!(models::model_for("resize", &none), None);

    let reg = ml_only();
    let p = Pipeline::from_filter("ml.ocr | ml.transcribe:model=base | ml.ocr").unwrap();
    assert_eq!(
        models::required_models(&reg, &p),
        ["ocrs-en", "whisper-base"]
    );
}

#[test]
fn a_missing_model_is_offered_before_the_run() {
    let tmp = Tmp::new("prepare");
    let reg = ml_only();
    let all = specs();
    let mut p = Pipeline::from_filter("ml.transcribe:subtitle=vtt").unwrap();
    let missing = models::prepare_run(&reg, &mut p, &all, Some(tmp.path()));
    assert_eq!(missing.as_deref(), Some("whisper-tiny"));
    // The step was given the model folder (the shells' default directory).
    let dir = Json::String(tmp.path().to_string_lossy().into_owned());
    assert_eq!(p.steps[0].opts.get("model_dir"), Some(&dir));
    // With the file in place there is nothing to offer.
    std::fs::create_dir_all(tmp.path().join("whisper/tiny")).unwrap();
    std::fs::write(tmp.path().join("whisper/tiny/a.bin"), b"abc").unwrap();
    let mut p = Pipeline::from_filter("ml.transcribe").unwrap();
    assert_eq!(
        models::prepare_run(&reg, &mut p, &all, Some(tmp.path())),
        None
    );
    // No folder (no home directory): nothing is injected or offered.
    let mut p = Pipeline::from_filter("ml.transcribe").unwrap();
    assert_eq!(models::prepare_run(&reg, &mut p, &all, None), None);
    assert!(p.steps[0].opts.get("model_dir").is_none());
}

#[test]
fn offering_a_model_stops_the_run_without_an_error() {
    let mut session = Workbench {
        running: true,
        ..Workbench::default()
    };
    let reg = ml_only();
    let p = Pipeline::from_filter("ml.transcribe").unwrap();
    session.offer_model("whisper-tiny", models::task_for(&reg, &p), true);
    assert!(!session.running);
    assert_eq!(session.notice_level, NoticeLevel::Warning);
    let offer = session.model_offer.clone().unwrap();
    assert_eq!(offer.model, "whisper-tiny");
    assert_eq!(offer.task, "Transcribe audio");
    assert!(offer.rerun);
    let text = models::offer_text(&panel(Path::new("/m")), &offer);
    assert!(
        text.contains("whisper-tiny") && text.contains("Apache-2.0"),
        "{text}"
    );
    // Opening another page drops the offer.
    session.apply_route(&reg, "/ocr").unwrap();
    assert!(session.model_offer.is_none());
}

#[test]
fn only_model_errors_become_an_offer() {
    let reg = ml_only();
    let p = Pipeline::from_filter("ml.ocr").unwrap();
    let other = OxiError::usage("E-OPT-RANGE", "bad");
    assert_eq!(models::offer_from_error(&other, &reg, &p), None);
    let no_ml = Pipeline::from_filter("apple.ocr-pdf").unwrap();
    let missing = OxiError::usage("E-ML-MODEL-MISSING", "absent");
    assert_eq!(
        models::offer_from_error(&missing, &with_apple(), &no_ml),
        None
    );
    // With the real manifest compiled in, the OCR weights are offered.
    let want = if cfg!(feature = "ml") {
        Some("ocrs-en".to_string())
    } else {
        None
    };
    assert_eq!(models::offer_from_error(&missing, &reg, &p), want);
}

// ------------------------------------------------------------ Models screen

#[test]
fn a_restricted_licence_needs_an_explicit_yes() {
    let tmp = Tmp::new("licence");
    let mut state = panel(tmp.path());
    // CC-BY-SA: no plan, the licence question instead.
    assert_eq!(state.request_download("ocrs-en"), None);
    let Job::Confirming { model, notice } = &state.job else {
        panic!("expected the licence question, got {:?}", state.job);
    };
    assert_eq!(model, "ocrs-en");
    assert!(notice.contains("CC-BY-SA-4.0") && notice.contains("source:"));
    // No: nothing downloads.
    state.decline_licence();
    assert_eq!(state.job, Job::Idle);
    assert!(state.notice.as_deref().unwrap().contains("not downloaded"));
    // Accepting a licence that was never shown does nothing.
    assert_eq!(state.accept_licence("ocrs-en"), None);
    // Yes: a plan that carries the acceptance.
    assert_eq!(state.request_download("ocrs-en"), None);
    let plan = state.accept_licence("ocrs-en").unwrap();
    assert!(plan.accepted);
    assert!(state.busy());
    // A second download waits.
    assert_eq!(state.request_download("u2netp"), None);
    assert!(state.notice_error);

    // The worker re-checks: a plan without acceptance never reaches curl.
    let unaccepted = models::DownloadPlan {
        accepted: false,
        ..plan
    };
    let err = models::run_download(
        &unaccepted,
        OsStr::new("/nonexistent/oxi-test-curl"),
        &CancelToken::new(),
        &|_, _| {},
    )
    .unwrap_err();
    assert_eq!(err.code, "E-MODELS-LICENCE");
}

#[test]
fn a_permissive_model_downloads_at_once() {
    let tmp = Tmp::new("free");
    let mut state = panel(tmp.path());
    let plan = state.request_download("u2netp").unwrap();
    assert!(!plan.accepted);
    assert_eq!(
        state.job,
        Job::Downloading {
            model: "u2netp".into(),
            done: 0,
            total: 3
        }
    );
    state.progress("u2netp", 2, 3);
    let (text, done, total) = state.progress_text().unwrap();
    assert!(text.starts_with("u2netp:"), "{text}");
    assert_eq!((done, total), (2, 3));
    // A missing curl is reported plainly and the job ends.
    let err = models::run_download(
        &plan,
        OsStr::new("/nonexistent/oxi-test-curl"),
        &CancelToken::new(),
        &|_, _| {},
    );
    assert!(!state.finish("u2netp", &err));
    assert_eq!(state.job, Job::Idle);
    assert!(state.notice_error);
    assert!(state.notice.as_deref().unwrap().contains("E-MODELS-CURL"));
    assert!(state.notice.as_deref().unwrap().contains("install curl"));
    // Unknown names and a panel with no folder are refused, not panics.
    assert_eq!(state.request_download("../u2netp"), None);
    let mut nowhere = ModelsPanel::new(specs(), None);
    assert_eq!(nowhere.request_download("u2netp"), None);
    assert!(nowhere.notice.as_deref().unwrap().contains("E-MODELS-DIR"));
}

#[cfg(unix)]
#[test]
fn cancelling_keeps_nothing_and_says_so() {
    let tmp = Tmp::new("cancel");
    let mut state = panel(tmp.path());
    let plan = state.request_download("u2netp").unwrap();
    let cancel = CancelToken::new();
    cancel.cancel();
    let result = models::run_download(&plan, OsStr::new("/bin/sleep"), &cancel, &|_, _| {});
    assert!(!state.finish("u2netp", &result));
    assert!(!state.notice_error);
    assert!(state.notice.as_deref().unwrap().contains("cancelled"));
    assert!(std::fs::read_dir(tmp.path()).unwrap().all(|e| {
        let name = e.unwrap().file_name();
        !name.to_string_lossy().ends_with(".part")
    }));
}

/// A fake `curl` on disk that writes `abc` to stdout (oxi passes `--output -`).
#[cfg(unix)]
fn fake_curl(bin: &Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = bin.join("curl");
    std::fs::write(
        &path,
        "#!/bin/sh\nout=\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output ]; then out=$2; fi\n  shift\ndone\nprintf 'abc'\nexit 0\n",
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

#[cfg(unix)]
#[test]
fn download_then_delete_through_the_panel() {
    let bin = Tmp::new("bin");
    let tmp = Tmp::new("dl");
    let curl = fake_curl(bin.path());
    let mut state = panel(tmp.path());
    state.refresh(&CancelToken::new());
    assert_eq!(
        state.row("ocrs-en").unwrap().status,
        Some(ModelStatus::Missing)
    );
    assert_eq!(state.request_download("ocrs-en"), None);
    let plan = state.accept_licence("ocrs-en").unwrap();
    let seen = std::sync::Mutex::new(Vec::new());
    let result = models::run_download(&plan, curl.as_os_str(), &CancelToken::new(), &|d, t| {
        seen.lock().unwrap().push((d, t));
    });
    assert_eq!(result.as_ref().ok(), Some(&Installed::Downloaded));
    assert_eq!(seen.lock().unwrap().last(), Some(&(6, 6)));
    assert!(state.finish("ocrs-en", &result));
    assert_eq!(
        state.row("ocrs-en").unwrap().status,
        Some(ModelStatus::Installed)
    );
    assert_eq!(state.row("ocrs-en").unwrap().status_label(), "Installed");
    // What the window shows after "Check again" matches the disk.
    state.refresh(&CancelToken::new());
    assert_eq!(
        state.row("ocrs-en").unwrap().status,
        Some(ModelStatus::Installed)
    );
    // Delete removes the files and the empty folder.
    assert_eq!(state.delete("ocrs-en").unwrap(), 2);
    assert!(!tmp.path().join("ocr").exists());
    assert_eq!(
        state.row("ocrs-en").unwrap().status,
        Some(ModelStatus::Missing)
    );
}

#[test]
fn a_model_cannot_be_deleted_while_it_downloads() {
    let tmp = Tmp::new("busy");
    let mut state = panel(tmp.path());
    let _plan = state.request_download("u2netp").unwrap();
    assert_eq!(state.delete("u2netp").unwrap_err().code, "E-MODELS-BUSY");
    assert_eq!(state.delete("nope").unwrap_err().code, "E-MODELS-UNKNOWN");
}

#[cfg(feature = "ml")]
#[test]
fn the_compiled_manifest_fills_the_models_screen() {
    let all = models::manifest();
    for name in ["ocrs-en", "u2netp", "whisper-tiny", "whisper-base"] {
        assert!(all.iter().any(|m| m.name == name), "{name}");
    }
    let state = ModelsPanel::new(all, Some((PathBuf::from("/m"), "default")));
    assert!(state.row("ocrs-en").unwrap().needs_consent());
    assert!(!state.row("whisper-tiny").unwrap().needs_consent());
}

// ------------------------------------------------------------ subtitles

fn transcript(name: &str, subtitle: Option<&str>) -> OutputArtifact {
    let mut body = serde_json::json!({
        "text": "hello world",
        "language": "en",
        "segments": [],
    });
    if let Some(sub) = subtitle {
        body["subtitle"] = Json::String(sub.into());
    }
    let bytes = serde_json::to_vec_pretty(&body).unwrap();
    OutputArtifact {
        name: name.into(),
        format: "json".into(),
        size: bytes.len() as u64,
        bytes,
        from_inspect: true,
    }
}

#[test]
fn transcripts_export_srt_or_vtt_next_to_the_text() {
    let srt = "1\n00:00:00,000 --> 00:00:01,000\nhello world\n";
    let got = subtitle_artifacts(&[transcript("my-talk-transcribe.json", Some(srt))]);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].name, "my-talk.srt");
    assert_eq!(got[0].format, "srt");
    assert_eq!(got[0].bytes, srt.as_bytes());

    let vtt = "WEBVTT\n\n00:00.000 --> 00:01.000\nhello world\n";
    let got = subtitle_artifacts(&[transcript("talk-transcribe.json", Some(vtt))]);
    assert_eq!(got[0].name, "talk.vtt");

    // No subtitle asked for, or not JSON: nothing extra.
    assert!(subtitle_artifacts(&[transcript("t-transcribe.json", None)]).is_empty());
    let junk = OutputArtifact {
        bytes: b"{not json".to_vec(),
        ..transcript("j-transcribe.json", None)
    };
    assert!(subtitle_artifacts(&[junk]).is_empty());

    // The result card still shows the transcript with the subtitle file alongside.
    let mut outputs = vec![transcript("talk-transcribe.json", Some(srt))];
    outputs.extend(subtitle_artifacts(&outputs));
    let card = readable_result(&outputs).unwrap();
    assert_eq!(card.text, "hello world");
}
