//! Local ML models in the desktop app: the Models screen state and the
//! "this tool needs a model" offer.
//!
//! The download, verify and delete work is `oxi::io::models`, the same code
//! `oxi models` runs. This module is plain Rust state so the view stays thin
//! and the tests need no window: [`ModelsPanel`] holds the rows and the one
//! download in flight, [`required_models`] says which weights a pipeline
//! runs, and [`offer_from_error`] turns a missing-model failure into an offer
//! to download instead of a raw error.

pub use crate::model::ModelOffer;
use oxi::io::model_dir::runs_ml;
use oxi::io::models::{
    self as mm, Consent, Fetcher, Installed, ModelSpec, ModelStatus, licence_allowed,
};
use oxi::{CancelToken, OxiError, Pipeline, Registry};
use serde_json::{Map, Value as Json};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// The models compiled into this build. Empty without the `ml` feature.
pub fn manifest() -> Vec<ModelSpec> {
    #[cfg(feature = "ml")]
    {
        oxi_ml::manifest()
            .iter()
            .map(|m| ModelSpec {
                name: m.name.to_string(),
                version: m.version.to_string(),
                summary: m.summary.to_string(),
                licence: m.licence.to_string(),
                runnable: m.runnable,
                files: m
                    .files
                    .iter()
                    .map(|f| mm::FileSpec {
                        name: f.name.to_string(),
                        bytes: f.bytes,
                        sha256: f.sha256.to_string(),
                        url: f.url.to_string(),
                    })
                    .collect(),
            })
            .collect()
    }
    #[cfg(not(feature = "ml"))]
    {
        Vec::new()
    }
}

/// The weights `ml.<verb>` runs with `opts`, or `None` when the options name
/// the caller's own model files (bring-your-own) or the tool needs none.
pub fn model_for(verb: &str, opts: &Map<String, Json>) -> Option<&'static str> {
    let has = |key: &str| opts.get(key).is_some_and(|v| !v.is_null());
    match verb {
        "ocr" if !has("det_model") && !has("rec_model") => Some("ocrs-en"),
        "remove-background" if !has("model") => Some("u2netp"),
        "transcribe" => match opts.get("model").and_then(Json::as_str) {
            Some("base") => Some("whisper-base"),
            _ => Some("whisper-tiny"),
        },
        _ => None,
    }
}

/// Every model the steps of `pipeline` will run, in step order, without
/// repeats. A step counts when it is an `ml.*` tool, or a tool such as
/// `pdf.ocr` whose engine picks one ([`runs_ml`]).
pub fn required_models(reg: &Registry, pipeline: &Pipeline) -> Vec<&'static str> {
    let mut out = Vec::new();
    for step in &pipeline.steps {
        let Some(tool) = reg.get(&step.tool) else {
            continue;
        };
        if !runs_ml(reg, tool, &step.opts) {
            continue;
        }
        let verb = oxi::tool::verb_of(tool.id());
        if let Some(name) = model_for(verb, &step.opts)
            && !out.contains(&name)
        {
            out.push(name);
        }
    }
    out
}

/// Every file of `m` is in `dir` with the manifest size. A cheap check (no
/// hashing) before a run; the tool itself verifies the SHA-256.
pub fn looks_installed(m: &ModelSpec, dir: &Path) -> bool {
    m.files.iter().all(|f| {
        std::fs::symlink_metadata(dir.join(&f.name))
            .is_ok_and(|meta| meta.is_file() && meta.len() == f.bytes)
    })
}

/// The first model `pipeline` needs that is not in `dir`.
pub fn first_missing(
    reg: &Registry,
    pipeline: &Pipeline,
    specs: &[ModelSpec],
    dir: &Path,
) -> Option<String> {
    required_models(reg, pipeline).into_iter().find_map(|name| {
        let spec = specs.iter().find(|m| m.name == name)?;
        (!looks_installed(spec, dir)).then(|| name.to_string())
    })
}

/// Get `pipeline` ready to run on this machine: every step that will run an
/// `ml.*` model gets `dir` as its `model_dir`, then the first model it needs
/// that is not installed is returned, so the window can offer a download
/// instead of starting a run that fails. `None` with no directory.
pub fn prepare_run(
    reg: &Registry,
    pipeline: &mut Pipeline,
    specs: &[ModelSpec],
    dir: Option<&Path>,
) -> Option<String> {
    let dir = dir?;
    oxi::io::model_dir::add_model_dir_to_pipeline(reg, pipeline, dir);
    first_missing(reg, pipeline, specs, dir)
}

/// Error codes that mean "the weights are not there or not usable".
const MODEL_ERRORS: &[&str] = &[
    "E-ML-MODEL-MISSING",
    "E-ML-MODEL-HASH",
    "E-ML-MODEL-SIZE",
    "E-ML-MODEL-FORMAT",
];

/// The model to offer for a failed run: the error is a missing or broken
/// model and the pipeline runs a model this build can download.
pub fn offer_from_error(err: &OxiError, reg: &Registry, pipeline: &Pipeline) -> Option<String> {
    if !MODEL_ERRORS.contains(&err.code.as_str()) {
        return None;
    }
    let specs = manifest();
    required_models(reg, pipeline)
        .into_iter()
        .find(|name| specs.iter().any(|m| m.name == *name))
        .map(str::to_string)
}

/// One row of the Models screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRow {
    /// The manifest entry.
    pub spec: ModelSpec,
    /// What is on disk. `None` until checked.
    pub status: Option<ModelStatus>,
}

impl ModelRow {
    /// `CC-BY-SA-4.0` and other licences off the permissive list.
    pub fn needs_consent(&self) -> bool {
        !licence_allowed(&self.spec.licence)
    }

    /// Short state text for the row.
    pub fn status_label(&self) -> &'static str {
        match self.status {
            None => "Checking…",
            Some(ModelStatus::Installed) => "Installed",
            Some(ModelStatus::Missing) => "Not installed",
            Some(ModelStatus::Partial) => "Incomplete",
            Some(ModelStatus::Invalid) => "Damaged",
        }
    }
}

/// What the Models screen is doing.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Job {
    /// Nothing in flight.
    #[default]
    Idle,
    /// The licence notice is shown for `model`; nothing downloads until the
    /// user accepts it.
    Confirming {
        /// Model awaiting a yes.
        model: String,
        /// The notice text ([`oxi::io::models::licence_notice`]).
        notice: String,
    },
    /// `model` is downloading.
    Downloading {
        /// Model in flight.
        model: String,
        /// Bytes written so far.
        done: u64,
        /// Bytes in all files.
        total: u64,
    },
}

/// A download the view starts on a worker thread ([`run_download`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadPlan {
    /// What to fetch.
    pub spec: ModelSpec,
    /// Where to put it.
    pub dir: PathBuf,
    /// The user accepted a restricted licence in the window.
    pub accepted: bool,
}

/// State of the Models screen, shared with the missing-model offer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ModelsPanel {
    /// The model directory, if one could be worked out.
    pub dir: Option<PathBuf>,
    /// `OXI_MODEL_DIR` or `default`.
    pub dir_source: &'static str,
    /// One row per manifest model.
    pub rows: Vec<ModelRow>,
    /// The one download or licence question in flight.
    pub job: Job,
    /// Last result line, such as `ocrs-en installed.`
    pub notice: Option<String>,
    /// [`Self::notice`] is a failure.
    pub notice_error: bool,
}

impl ModelsPanel {
    /// Rows for `specs` in `dir`, statuses not yet checked.
    pub fn new(specs: Vec<ModelSpec>, dir: Option<(PathBuf, &'static str)>) -> Self {
        let (dir, dir_source) = match dir {
            Some((dir, source)) => (Some(dir), source),
            None => (None, ""),
        };
        Self {
            dir,
            dir_source,
            rows: specs
                .into_iter()
                .map(|spec| ModelRow { spec, status: None })
                .collect(),
            ..Self::default()
        }
    }

    /// The panel for this process: the compiled manifest and the default
    /// model directory.
    pub fn for_this_build() -> Self {
        Self::new(manifest(), oxi::io::model_dir::model_dir())
    }

    /// The row for `name`.
    pub fn row(&self, name: &str) -> Option<&ModelRow> {
        self.rows.iter().find(|r| r.spec.name == name)
    }

    /// Hash every model's files and record the statuses. Slow for large
    /// weights: the view calls it on a worker thread.
    pub fn refresh(&mut self, cancel: &CancelToken) {
        let Some(dir) = self.dir.clone() else {
            return;
        };
        for row in &mut self.rows {
            row.status = mm::status_of(&row.spec, &dir, cancel).ok();
        }
    }

    /// Set one row's status (after a download, delete or check).
    pub fn set_status(&mut self, name: &str, status: Option<ModelStatus>) {
        if let Some(row) = self.rows.iter_mut().find(|r| r.spec.name == name) {
            row.status = status;
        }
    }

    /// A download is in flight.
    pub fn busy(&self) -> bool {
        matches!(self.job, Job::Downloading { .. })
    }

    /// The user pressed Download for `name`. A permissive licence starts at
    /// once; anything else first shows the licence notice
    /// ([`Job::Confirming`]) and returns `None`.
    pub fn request_download(&mut self, name: &str) -> Option<DownloadPlan> {
        self.begin(name, false)
    }

    /// The user accepted the licence shown for `name`.
    pub fn accept_licence(&mut self, name: &str) -> Option<DownloadPlan> {
        match &self.job {
            Job::Confirming { model, .. } if model == name => self.begin(name, true),
            _ => None,
        }
    }

    /// The user declined the licence: nothing downloads.
    pub fn decline_licence(&mut self) {
        if let Job::Confirming { model, .. } = &self.job {
            self.notice = Some(format!("{model} was not downloaded."));
            self.notice_error = false;
            self.job = Job::Idle;
        }
    }

    fn begin(&mut self, name: &str, accepted: bool) -> Option<DownloadPlan> {
        if self.busy() {
            self.notice = Some("Wait for the current download to finish.".into());
            self.notice_error = true;
            return None;
        }
        let Some(row) = self.row(name) else {
            self.notice = Some(format!("E-MODELS-UNKNOWN: no model named `{name}`"));
            self.notice_error = true;
            return None;
        };
        let Some(dir) = self.dir.clone() else {
            self.notice =
                Some("E-MODELS-DIR: cannot tell where to keep models. Set OXI_MODEL_DIR.".into());
            self.notice_error = true;
            return None;
        };
        let spec = row.spec.clone();
        if row.needs_consent() && !accepted {
            self.job = Job::Confirming {
                model: spec.name.clone(),
                notice: mm::licence_notice(&spec),
            };
            return None;
        }
        self.job = Job::Downloading {
            model: spec.name.clone(),
            done: 0,
            total: spec.bytes(),
        };
        self.notice = None;
        Some(DownloadPlan {
            spec,
            dir,
            accepted,
        })
    }

    /// Progress from the worker.
    pub fn progress(&mut self, name: &str, done_now: u64, total_now: u64) {
        if let Job::Downloading { model, done, total } = &mut self.job
            && model == name
        {
            *done = done_now;
            *total = total_now;
        }
    }

    /// The worker finished. Returns whether the model is now installed.
    pub fn finish(&mut self, name: &str, result: &oxi::Result<Installed>) -> bool {
        if matches!(&self.job, Job::Downloading { model, .. } if model == name) {
            self.job = Job::Idle;
        }
        match result {
            Ok(_) => {
                self.set_status(name, Some(ModelStatus::Installed));
                self.notice = Some(format!("{name} is installed and verified."));
                self.notice_error = false;
                true
            }
            Err(err) if err.code == "E-CANCELLED" => {
                self.notice = Some(format!("{name}: download cancelled. Nothing was kept."));
                self.notice_error = false;
                false
            }
            Err(err) => {
                let hint = err
                    .hint
                    .as_deref()
                    .map(|h| format!(" — {h}"))
                    .unwrap_or_default();
                self.notice = Some(format!("{}: {}{hint}", err.code, err.message));
                self.notice_error = true;
                false
            }
        }
    }

    /// Delete `name`'s files. Refused while it downloads.
    pub fn delete(&mut self, name: &str) -> oxi::Result<usize> {
        if matches!(&self.job, Job::Downloading { model, .. } if model == name) {
            return Err(OxiError::usage(
                "E-MODELS-BUSY",
                format!("{name} is downloading; cancel it first"),
            ));
        }
        let (Some(dir), Some(row)) = (self.dir.clone(), self.row(name)) else {
            return Err(OxiError::usage(
                "E-MODELS-UNKNOWN",
                format!("no model named `{name}`"),
            ));
        };
        let spec = row.spec.clone();
        let removed = mm::remove_model(&dir, &spec)?;
        self.set_status(name, Some(ModelStatus::Missing));
        self.notice = Some(format!("{name} deleted."));
        self.notice_error = false;
        Ok(removed)
    }

    /// Text for the progress bar: `12.0 MB of 39.0 MB`.
    pub fn progress_text(&self) -> Option<(String, u64, u64)> {
        match &self.job {
            Job::Downloading { model, done, total } => Some((
                format!(
                    "{model}: {} of {}",
                    mm::human_size(*done),
                    mm::human_size(*total)
                ),
                *done,
                *total,
            )),
            _ => None,
        }
    }
}

/// Run `plan` with `program` (system `curl`): the licence gate again (a plan
/// built without acceptance cannot fetch restricted weights), then every
/// file, verified and renamed into place.
pub fn run_download(
    plan: &DownloadPlan,
    program: &OsStr,
    cancel: &CancelToken,
    progress: &(dyn Fn(u64, u64) + Sync),
) -> oxi::Result<Installed> {
    mm::gate(
        &[&plan.spec],
        &Consent {
            flag: plan.accepted,
            interactive: false,
        },
        &mut |_| Ok(false),
    )?;
    let fetcher = Fetcher::new(program, cancel);
    mm::install_model(&fetcher, &plan.dir, &plan.spec, progress)
}

/// Text for the missing-model card.
pub fn offer_text(panel: &ModelsPanel, offer: &ModelOffer) -> String {
    match panel.row(&offer.model) {
        Some(row) => format!(
            "{} needs the {} model ({}, {} licence). It is not installed yet.",
            offer.task,
            offer.model,
            mm::human_size(row.spec.bytes()),
            row.spec.licence
        ),
        None => format!("{} needs the {} model.", offer.task, offer.model),
    }
}

/// The task name of the first step that runs a model, for the offer card.
pub fn task_for(reg: &Registry, pipeline: &Pipeline) -> &'static str {
    pipeline
        .steps
        .iter()
        .find(|step| {
            reg.get(&step.tool)
                .is_some_and(|tool| runs_ml(reg, tool, &step.opts))
        })
        .and_then(|step| reg.get(&step.tool))
        .map_or("This tool", |tool| task_name(tool.id()))
}

/// A readable task name for a tool id, for the offer card.
pub fn task_name(tool: &str) -> &'static str {
    match oxi::tool::verb_of(tool) {
        "ocr" | "ocr-pdf" => "OCR",
        "remove-background" | "remove-bg" => "Remove background",
        "transcribe" => "Transcribe audio",
        "upscale" => "Upscale",
        _ => "This tool",
    }
}
