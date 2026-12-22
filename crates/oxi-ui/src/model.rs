//! Probe view, intent groups, the batch queue and the workbench session.
//!
//! Which tools apply is decided by each tool's [`oxi::Signature`] and by
//! [`oxi::planner`]. A tool is shown when its input is the probed format,
//! `Kind::Any`, or an IR owned by the same family (a PDF can reach a table,
//! and that route is real, but `sheet.sort` stays hidden).
//! Codecs stay hidden. Conversion targets are the formats
//! [`oxi::planner::reachable`] lists.

use crate::cli_gen::{self, PipelineBuilder};
use crate::forms::{form_from_schema, initial_text};
use crate::present::{self, NoticeLevel};
use crate::preview::{self, Preview};
use crate::routes::{self, Focus};
use crate::sound::Sound;
use oxi::{
    CancelToken, Engine, Event, FormatId, Input, Job, Kind, Output, OxiError, Pipeline,
    ProbeReport, Reporter, Role,
};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};

/// Flags the probe banner draws as warnings. Names are the engine's constants.
const HIGHLIGHT: &[&str] = &[
    oxi::probe::flags::MACROS,
    oxi::probe::flags::JAVASCRIPT,
    oxi::probe::flags::EXTERNAL_REFS,
    oxi::probe::flags::ZIP_BOMB_RATIO,
    oxi::probe::flags::PATH_TRAVERSAL,
    oxi::probe::flags::GPS_LOCATION,
    oxi::probe::flags::EXT_MISMATCH,
];

/// Where a user-facing tool sits in the sidebar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Intent {
    /// Change format, or a tool whose id says it converts.
    Convert,
    /// Change the content and keep the same kind of file.
    Edit,
    /// Merge, split, reorder and the other structure tools.
    Organize,
    /// Encrypt, strip, redact, sign, hash.
    Secure,
    /// Pull something out, or an inspect tool that is not a security check.
    Extract,
}

/// One sidebar action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Action {
    /// Registry tool id.
    pub id: String,
    /// Verb shown in the CLI filter (`compress` for `pdf.compress`).
    pub verb: String,
    /// The tool's own summary.
    pub summary: String,
    /// Sidebar group.
    pub intent: Intent,
    /// `estimate` reported the step as lossy.
    pub lossy: bool,
}

/// A format the planner can reach from the probed file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertTarget {
    /// Format id (`jpeg`, `yaml`).
    pub format: String,
    /// Human name from the format table.
    pub label: String,
    /// Preferred extension without the dot.
    pub extension: String,
    /// Planner cost. Lower is cheaper.
    pub cost: u64,
}

/// Applicable tools, grouped, plus conversion targets.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ActionGroups {
    /// User tools classified as convert.
    pub convert: Vec<Action>,
    /// Formats reachable from the probed format.
    pub targets: Vec<ConvertTarget>,
    /// Edit tools.
    pub edit: Vec<Action>,
    /// Organize tools.
    pub organize: Vec<Action>,
    /// Secure tools.
    pub secure: Vec<Action>,
    /// Extract and inspect tools.
    pub extract: Vec<Action>,
}

impl ActionGroups {
    /// Whether any group contains `id`.
    pub fn contains(&self, id: &str) -> bool {
        self.iter().any(|action| action.id == id)
    }

    /// Every action, convert group first.
    pub fn iter(&self) -> impl Iterator<Item = &Action> {
        self.convert
            .iter()
            .chain(self.edit.iter())
            .chain(self.organize.iter())
            .chain(self.secure.iter())
            .chain(self.extract.iter())
    }
}

/// One security or informational flag.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeFlag {
    /// Flag name (`javascript`, `ext-mismatch`, ...).
    pub name: String,
    /// Whether the banner should highlight it.
    pub security: bool,
}

/// Probe fields the banner renders.
#[derive(Debug, Clone, PartialEq)]
pub struct ProbeView {
    /// Format id.
    pub format: String,
    /// MIME type.
    pub mime: String,
    /// Detection confidence, 0.0 to 1.0.
    pub confidence: f32,
    /// Size in bytes.
    pub size: u64,
    /// BLAKE3 hex digest, when the engine filled it.
    pub blake3: Option<String>,
    /// Family detail objects, keyed by family name, compact JSON.
    pub details: Vec<(String, String)>,
    /// Flags from the report, highlight bit set for the security set.
    pub flags: Vec<ProbeFlag>,
}

/// Outcome of one file in a batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BatchStatus {
    /// Not started.
    Pending,
    /// The engine is running this file.
    Running,
    /// The file finished with no failure.
    Ok,
    /// The file or the job failed.
    Failed,
}

/// Per-file queue row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchFile {
    /// Input path as given.
    pub path: String,
    /// File name for the row label.
    pub name: String,
    /// Queue state.
    pub status: BatchStatus,
    /// Last progress count.
    pub done: u64,
    /// Last progress total. `1` after the file finishes when the tool reported none.
    pub total: u64,
    /// Progress unit (`page`, `file`, ...).
    pub unit: String,
    /// Warning codes (`W-...`).
    pub warnings: Vec<String>,
    /// `code: message` when the file failed.
    pub error: Option<String>,
    /// Paths the engine wrote.
    pub outputs: Vec<String>,
}

/// One file the studio is holding.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenFile {
    /// File name shown in the rail.
    pub name: String,
    /// File bytes.
    pub bytes: Vec<u8>,
    /// Where it was opened from, when it came from disk.
    pub path: Option<PathBuf>,
    /// Probe of [`Self::bytes`].
    pub probe: ProbeView,
}

/// One output the user can save. The bytes stay in memory until Save As.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OutputArtifact {
    /// File name (`report.pdf`, `page-001.png`).
    pub name: String,
    /// Format id (`pdf`, `png`, `yaml`).
    pub format: String,
    /// Output bytes. Never discarded after a successful run.
    pub bytes: Vec<u8>,
    /// [`Self::bytes`] length.
    pub size: u64,
    /// The report of an inspect tool (OCR, barcode scan, hash), not a converted file.
    /// Only these are read for OCR text or scanned codes by [`readable_result`].
    pub from_inspect: bool,
}

/// A progress or completion message from a background run.
#[derive(Debug)]
pub enum RunUpdate {
    /// Units finished so far.
    Progress {
        /// Units finished.
        done: u64,
        /// Total units. `0` when the tool has not reported a total.
        total: u64,
        /// `page`, `file`, `byte`, ...
        unit: String,
    },
    /// The run finished. The error string is `code: message`.
    Finished(Result<MemoryRun, String>),
}

/// Bytes from a memory run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryRun {
    /// Output blobs, in engine order. Kept so older callers can read the bytes directly.
    pub bytes: Vec<Vec<u8>>,
    /// Warning codes emitted during the run.
    pub warnings: Vec<String>,
    /// Named outputs. This is what Save As writes.
    pub artifacts: Vec<OutputArtifact>,
}

/// The session the Dioxus tree renders.
#[derive(Debug, Clone, PartialEq)]
pub struct Workbench {
    /// File name of the open document.
    pub name: String,
    /// Bytes of the open document. Empty when nothing is open.
    pub bytes: Vec<u8>,
    /// Last successful probe.
    pub probe: Option<ProbeView>,
    /// Actions for [`Self::probe`].
    pub groups: ActionGroups,
    /// Last preview.
    pub preview: Option<Preview>,
    /// Pipeline being built.
    pub pipeline: PipelineBuilder,
    /// Form for [`Self::selected_tool`].
    pub form: Vec<crate::forms::Field>,
    /// Current form text.
    pub form_values: BTreeMap<String, String>,
    /// Text the form had when the tool was selected. Unchanged values are not written into the recipe.
    pub form_defaults: BTreeMap<String, String>,
    /// Tool id whose form is open.
    pub selected_tool: Option<String>,
    /// Last batch result.
    pub batch: Vec<BatchFile>,
    /// Landing path, such as `/compress-pdf`.
    pub landing_path: String,
    /// Landing title.
    pub landing_title: String,
    /// Landing focus.
    pub focus: Focus,
    /// A non-fatal notice, such as a preview that could not be drawn.
    pub notice: Option<String>,
    /// Colour of [`Self::notice`]. Success uses the clean status, never danger.
    pub notice_level: NoticeLevel,
    /// Every file open in the studio, in order.
    pub files: Vec<OpenFile>,
    /// Index into [`Self::files`] of the file on the canvas.
    pub active_index: usize,
    /// Outputs of the last successful run. Empty until a run finishes.
    pub outputs: Vec<OutputArtifact>,
    /// Byte size of the inputs that produced [`Self::outputs`].
    pub output_before: u64,
    /// Byte size of [`Self::outputs`].
    pub output_after: u64,
    /// Preview of the first output, when one could be drawn.
    pub output_preview: Option<Preview>,
    /// Text pulled out of an inspect result (OCR text, scanned codes), for the result card.
    pub output_text: Option<ReadableResult>,
    /// Paths written by the last Save As or batch.
    pub saved_paths: Vec<PathBuf>,
    /// A run is in flight.
    pub running: bool,
    /// Bumped each time a run starts, so a late result cannot clobber a newer one.
    pub run_id: u64,
    /// Last progress count.
    pub progress_done: u64,
    /// Last progress total.
    pub progress_total: u64,
    /// Last progress unit.
    pub progress_unit: String,
    /// The selected tool or target is ready to export without an extra confirm step.
    pub armed: bool,
    /// The next tool click appends a step instead of replacing the pipeline.
    pub chain_mode: bool,
    /// Directory the batch queue writes into.
    pub batch_dir: String,
    /// Last sound cue raised by the session (export done, error, save).
    pub sound: Option<Sound>,
    /// Bumped with every [`Self::sound`] cue, so the view plays each one once.
    pub sound_seq: u64,
    /// A tool needs local ML weights that are not installed: the view offers
    /// to download them instead of showing a raw error.
    pub model_offer: Option<ModelOffer>,
}

/// "This tool needs a model" offer on the workbench.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelOffer {
    /// Model name, such as `whisper-tiny`.
    pub model: String,
    /// The task that needs it, for the card text (`Transcribe audio`).
    pub task: String,
    /// Run Export again once the download finishes.
    pub rerun: bool,
}

impl Default for Workbench {
    fn default() -> Self {
        Self {
            name: String::new(),
            bytes: Vec::new(),
            probe: None,
            groups: ActionGroups::default(),
            preview: None,
            pipeline: PipelineBuilder::default(),
            form: Vec::new(),
            form_values: BTreeMap::new(),
            form_defaults: BTreeMap::new(),
            selected_tool: None,
            batch: Vec::new(),
            landing_path: "/".to_string(),
            landing_title: "Workbench".to_string(),
            focus: Focus::Workbench,
            notice: None,
            notice_level: NoticeLevel::Success,
            files: Vec::new(),
            active_index: 0,
            outputs: Vec::new(),
            output_before: 0,
            output_after: 0,
            output_preview: None,
            output_text: None,
            saved_paths: Vec::new(),
            running: false,
            run_id: 0,
            progress_done: 0,
            progress_total: 0,
            progress_unit: String::new(),
            armed: false,
            chain_mode: false,
            batch_dir: String::new(),
            sound: None,
            sound_seq: 0,
            model_offer: None,
        }
    }
}

impl Workbench {
    /// Probe `bytes`, replace the open file list with that one file, and preview it.
    pub fn open_bytes(&mut self, engine: &Engine, name: &str, bytes: Vec<u8>) -> oxi::Result<()> {
        let file = open_one(engine, name, bytes, None)?;
        self.install(engine, vec![file], true, true)
    }

    /// Append probed files. An empty `files` is a no-op.
    ///
    /// A file that fails to probe is skipped. When every file fails, the error
    /// from the first one is returned and the session is unchanged. When some
    /// succeed, they are kept and the failure is a warning.
    pub fn add_files(
        &mut self,
        engine: &Engine,
        files: Vec<(String, Vec<u8>, Option<PathBuf>)>,
    ) -> oxi::Result<()> {
        if files.is_empty() {
            return Ok(());
        }
        let mut opened = Vec::with_capacity(files.len());
        let mut first_err: Option<OxiError> = None;
        for (name, bytes, path) in files {
            match open_one(engine, &name, bytes, path) {
                Ok(file) => opened.push(file),
                Err(err) => {
                    if first_err.is_none() {
                        first_err = Some(err);
                    }
                }
            }
        }
        if opened.is_empty() {
            return Err(first_err
                .unwrap_or_else(|| OxiError::usage("E-UI-OPEN", "no file could be opened")));
        }
        let warning = first_err.map(|err| err.to_string());
        self.install(engine, opened, false, true)?;
        if let Some(warning) = warning {
            self.notice_level = NoticeLevel::Warning;
            self.notice = Some(warning);
        }
        Ok(())
    }

    /// Move the file at `index` by `delta` positions (`-1` is up). The active file stays active.
    pub fn move_file(&mut self, index: usize, delta: isize) -> bool {
        let Some(target) = index.checked_add_signed(delta) else {
            return false;
        };
        if index >= self.files.len() || target >= self.files.len() {
            return false;
        }
        self.files.swap(index, target);
        if self.active_index == index {
            self.active_index = target;
        } else if self.active_index == target {
            self.active_index = index;
        }
        true
    }

    /// Drop the file at `index` and refresh the active probe.
    pub fn remove_file(&mut self, engine: &Engine, index: usize) -> oxi::Result<bool> {
        if index >= self.files.len() {
            return Ok(false);
        }
        self.files.remove(index);
        if self.files.is_empty() {
            self.clear_document();
            return Ok(true);
        }
        if self.active_index > index || self.active_index >= self.files.len() {
            self.active_index = index.min(self.files.len().saturating_sub(1));
        }
        self.bind_active(engine)?;
        Ok(true)
    }

    /// Show the file at `index` on the canvas without drawing a preview.
    ///
    /// Preview generation is separate so a window can do it off the UI thread
    /// without holding the session lock.
    pub fn focus_file(&mut self, engine: &Engine, index: usize) -> oxi::Result<()> {
        if index >= self.files.len() {
            return Err(OxiError::usage(
                "E-UI-FILE",
                format!("there is no open file {index}"),
            ));
        }
        self.active_index = index;
        self.bind_active(engine)
    }

    /// Install already-probed files without drawing a preview.
    pub fn attach_opened(
        &mut self,
        engine: &Engine,
        files: Vec<OpenFile>,
        replace: bool,
    ) -> oxi::Result<()> {
        if files.is_empty() {
            return Ok(());
        }
        self.install(engine, files, replace, false)
    }

    /// Point the canvas at a rendered page. Out-of-range indexes are ignored.
    pub fn show_page(&mut self, index: usize) {
        if let Some(Preview::Pages { pages, index: slot }) = self.preview.as_mut()
            && index < pages.len()
        {
            *slot = index;
        }
    }

    /// Move the canvas `delta` pages. Returns whether the page changed.
    pub fn step_page(&mut self, delta: isize) -> bool {
        let Some(Preview::Pages { pages, index }) = self.preview.as_mut() else {
            return false;
        };
        let Some(next) = index.checked_add_signed(delta) else {
            return false;
        };
        if next >= pages.len() || next == *index {
            return false;
        }
        *index = next;
        true
    }

    /// Replace the pipeline with `id` unless a chain is being built, and open its form.
    pub fn arm_tool(&mut self, registry: &oxi::Registry, id: &str) -> oxi::Result<()> {
        if !self.chain_mode {
            self.pipeline.steps.clear();
        }
        self.select_tool(registry, id)?;
        self.armed = true;
        Ok(())
    }

    /// Arm a pure conversion to `format`. Reachability is the caller's job.
    pub fn arm_target(&mut self, format: &str) {
        self.pipeline.output = Some(format.to_string());
        if !self.chain_mode {
            self.pipeline.steps.clear();
            self.selected_tool = None;
            self.form.clear();
            self.form_values.clear();
            self.form_defaults.clear();
        }
        self.armed = true;
        self.notice = None;
    }

    /// Append the current tool so the next click adds another step.
    pub fn begin_chain(&mut self, registry: &oxi::Registry) -> oxi::Result<()> {
        let selected = self.selected_tool.clone();
        let last_same = self
            .pipeline
            .steps
            .last()
            .is_some_and(|step| Some(&step.tool) == selected.as_ref());
        if selected.is_some() && !last_same {
            self.push_selected(registry)?;
        }
        self.chain_mode = true;
        self.armed = true;
        Ok(())
    }

    /// The pipeline Export runs: the built steps, plus the armed tool when it is not already last.
    pub fn armed_pipeline(&self, registry: &oxi::Registry) -> oxi::Result<Pipeline> {
        self.staged_builder().compile(registry)
    }

    /// Inputs for a studio run. Many-input tools receive every open file, in order.
    pub fn conversion_inputs(
        &self,
        registry: &oxi::Registry,
        pipeline: &Pipeline,
    ) -> Vec<(Vec<u8>, String)> {
        let every = pipeline_uses_every_file(registry, pipeline);
        if every {
            return self
                .files
                .iter()
                .map(|file| (file.bytes.clone(), file.name.clone()))
                .collect();
        }
        if let Some(file) = self.files.get(self.active_index) {
            return vec![(file.bytes.clone(), file.name.clone())];
        }
        if self.bytes.is_empty() {
            Vec::new()
        } else {
            vec![(self.bytes.clone(), self.name.clone())]
        }
    }

    /// Keep `run` so Save As can write it, and raise a clean or warning notice.
    pub fn store_run(&mut self, run: MemoryRun, before: u64) {
        let after = run
            .artifacts
            .iter()
            .fold(0u64, |sum, artifact| sum.saturating_add(artifact.size));
        self.output_before = before;
        self.output_after = after;
        self.output_text = readable_result(&run.artifacts);
        self.outputs = run.artifacts;
        self.output_preview = None;
        let change = present::size_change(before, after);
        if run.warnings.is_empty() {
            self.notice_level = NoticeLevel::Success;
            self.notice = Some(format!("Ready. {change}"));
        } else {
            self.notice_level = NoticeLevel::Warning;
            self.notice = Some(format!("{} — {change}", run.warnings.join(", ")));
        }
        self.cue(Sound::Success);
    }

    /// Draw a preview of the first output. A failure leaves the success notice alone.
    pub fn attach_output_preview(&mut self, engine: &Engine) {
        self.output_preview = self.outputs.first().and_then(|artifact| {
            preview::preview(engine, &artifact.bytes, Some(&artifact.name)).ok()
        });
    }

    /// Record a failure. The notice uses the danger status.
    pub fn fail(&mut self, err: &OxiError) {
        self.notice_level = NoticeLevel::Error;
        self.notice = Some(format!("{}: {}", err.code, err.message));
        self.running = false;
        // The Cancel button already played its own cue.
        if err.code != "E-CANCELLED" {
            self.cue(Sound::Error);
        }
    }

    /// Offer to download `model` instead of failing: the run stops and a
    /// warning card names the model. Nothing downloads until the user says so.
    pub fn offer_model(&mut self, model: &str, task: &str, rerun: bool) {
        self.running = false;
        self.notice_level = NoticeLevel::Warning;
        self.notice = Some(format!(
            "{task} needs the {model} model, which is not installed."
        ));
        self.model_offer = Some(ModelOffer {
            model: model.to_string(),
            task: task.to_string(),
            rerun,
        });
    }

    /// Raise a sound cue. The view plays it once, if sound is on.
    pub fn cue(&mut self, sound: Sound) {
        self.sound = Some(sound);
        self.sound_seq = self.sound_seq.wrapping_add(1);
    }

    fn install(
        &mut self,
        engine: &Engine,
        files: Vec<OpenFile>,
        replace: bool,
        preview: bool,
    ) -> oxi::Result<()> {
        if replace || self.files.is_empty() {
            self.files = files;
            self.active_index = 0;
            self.outputs.clear();
            self.output_preview = None;
            self.output_text = None;
            self.saved_paths.clear();
            self.notice = None;
        } else {
            self.files.extend(files);
            self.active_index = self.files.len().saturating_sub(1);
        }
        self.bind_active(engine)?;
        if preview {
            self.load_preview(engine);
        }
        Ok(())
    }

    fn bind_active(&mut self, engine: &Engine) -> oxi::Result<()> {
        let Some(file) = self.files.get(self.active_index) else {
            self.clear_document();
            return Ok(());
        };
        self.name = file.name.clone();
        self.bytes = file.bytes.clone();
        let format = file.probe.format.clone();
        self.probe = Some(file.probe.clone());
        self.groups = actions_for(engine.registry(), &format)?;
        Ok(())
    }

    fn load_preview(&mut self, engine: &Engine) {
        if self.bytes.is_empty() {
            self.preview = None;
            return;
        }
        match preview::preview(engine, &self.bytes, Some(&self.name)) {
            Ok(preview) => self.preview = Some(preview),
            Err(err) => {
                self.preview = None;
                self.notice_level = NoticeLevel::Warning;
                self.notice = Some(err.to_string());
            }
        }
    }

    fn clear_document(&mut self) {
        self.name.clear();
        self.bytes.clear();
        self.probe = None;
        self.groups = ActionGroups::default();
        self.preview = None;
        self.active_index = 0;
    }

    fn staged_builder(&self) -> PipelineBuilder {
        let mut builder = self.pipeline.clone();
        let Some(id) = self.selected_tool.clone() else {
            return builder;
        };
        let last_same = builder.steps.last().is_some_and(|step| step.tool == id);
        let include = builder.steps.is_empty() || (self.chain_mode && !last_same);
        if !include {
            return builder;
        }
        builder.add_tool(id);
        let index = builder.steps.len().saturating_sub(1);
        for (key, value) in &self.form_values {
            let unchanged = self.form_defaults.get(key).map(String::as_str) == Some(value.as_str());
            if value.is_empty() || unchanged {
                continue;
            }
            if builder.set_value(index, key, value).is_err() {
                break;
            }
        }
        builder
    }

    /// Select `id` and fill its form from the option schema.
    pub fn select_tool(&mut self, registry: &oxi::Registry, id: &str) -> oxi::Result<()> {
        let tool = registry
            .get(id)
            .ok_or_else(|| OxiError::usage("E-TOOL-UNKNOWN", format!("unknown tool `{id}`")))?;
        let form = form_from_schema(tool.options());
        let mut values = BTreeMap::new();
        for field in &form {
            values.insert(field.name.clone(), initial_text(field));
        }
        self.form_defaults = values.clone();
        self.form_values = values;
        self.form = form;
        self.selected_tool = Some(id.to_string());
        self.notice = None;
        Ok(())
    }

    /// Append the selected tool. Options left at their defaults are omitted.
    ///
    /// On a validation error the pipeline is unchanged.
    pub fn push_selected(&mut self, registry: &oxi::Registry) -> oxi::Result<()> {
        let Some(id) = self.selected_tool.clone() else {
            return Err(OxiError::usage("E-UI-TOOL", "choose a tool first"));
        };
        let saved = self.pipeline.clone();
        self.pipeline.add_tool(id);
        let index = self.pipeline.steps.len().saturating_sub(1);
        for (key, value) in &self.form_values {
            let unchanged = self.form_defaults.get(key).map(String::as_str) == Some(value.as_str());
            if value.is_empty() || unchanged {
                continue;
            }
            self.pipeline.set_value(index, key, value)?;
        }
        if let Err(err) = self.pipeline.compile(registry) {
            self.pipeline = saved;
            return Err(err);
        }
        Ok(())
    }

    /// Apply a landing route. Unknown paths are `E-UI-ROUTE`.
    pub fn apply_route(&mut self, registry: &oxi::Registry, path: &str) -> oxi::Result<()> {
        let Some(landing) = routes::parse_route(path) else {
            return Err(OxiError::usage(
                "E-UI-ROUTE",
                format!("unknown route `{path}`"),
            ));
        };
        self.landing_path = landing.path.to_string();
        self.landing_title = landing.title.to_string();
        self.focus = landing.focus;
        routes::apply_landing(&mut self.pipeline, landing);
        self.chain_mode = false;
        self.model_offer = None;
        if let Some(id) = routes::resolve_tool(registry, landing) {
            self.select_tool(registry, id)?;
            for (key, value) in landing.presets {
                if self.form_values.contains_key(*key) {
                    self.form_values
                        .insert((*key).to_string(), (*value).to_string());
                }
            }
            self.armed = true;
        } else {
            self.selected_tool = None;
            self.form.clear();
            self.form_values.clear();
            self.form_defaults.clear();
            self.armed = landing.target_format.is_some();
            if landing.tool_id.is_some() {
                self.notice_level = NoticeLevel::Warning;
                self.notice = Some(format!(
                    "{} is not available in this build. Pick another tool.",
                    landing.title
                ));
            }
        }
        Ok(())
    }
}

/// Readable text from an inspect result, shown in the result card with a Copy button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadableResult {
    /// Card heading (`Extracted text`, `Scanned codes`).
    pub title: String,
    /// The text to show and copy. Never empty.
    pub text: String,
}

/// Largest output, in bytes, that the result card parses for text.
const READABLE_LIMIT: usize = 8 << 20;

/// Pull readable text out of a run's outputs.
///
/// Recognises OCR results (a JSON object with a `text` string), barcode scans
/// (a `barcodes` array of `symbology` / `payload` objects) and a single plain
/// text or Markdown output. JSON is only read when it is an inspect report
/// ([`OutputArtifact::from_inspect`]): a converted JSON document that happens
/// to have a `text` key keeps its file preview. Anything else is `None`.
pub fn readable_result(artifacts: &[OutputArtifact]) -> Option<ReadableResult> {
    // Subtitle files made from a transcript ride along; the transcript speaks.
    let main: Vec<&OutputArtifact> = artifacts.iter().filter(|a| !is_subtitle(a)).collect();
    let [artifact] = main.as_slice() else {
        return None;
    };
    if artifact.bytes.is_empty() || artifact.bytes.len() > READABLE_LIMIT {
        return None;
    }
    let body = std::str::from_utf8(&artifact.bytes).ok()?;
    let format = artifact.format.to_ascii_lowercase();
    if format == "txt" || format == "text" {
        let text = body.trim();
        return (!text.is_empty()).then(|| ReadableResult {
            title: "Extracted text".to_string(),
            text: text.to_string(),
        });
    }
    if format == "md" || format == "markdown" {
        let text = body.trim();
        return (!text.is_empty()).then(|| ReadableResult {
            title: "Markdown".to_string(),
            text: text.to_string(),
        });
    }
    if !artifact.from_inspect || !body.trim_start().starts_with('{') {
        return None;
    }
    let value = serde_json::from_str::<serde_json::Value>(body).ok()?;
    if let Some(codes) = value.get("barcodes").and_then(serde_json::Value::as_array) {
        let lines: Vec<String> = codes
            .iter()
            .filter_map(|code| {
                let payload = code.get("payload").and_then(serde_json::Value::as_str)?;
                let symbology = code
                    .get("symbology")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("code");
                Some(format!("{}: {payload}", symbology.to_ascii_uppercase()))
            })
            .collect();
        let text = if lines.is_empty() {
            "No QR codes or barcodes found.".to_string()
        } else {
            lines.join("\n")
        };
        return Some(ReadableResult {
            title: "Scanned codes".to_string(),
            text,
        });
    }
    let text = value.get("text").and_then(serde_json::Value::as_str)?;
    let text = text.trim();
    Some(ReadableResult {
        title: "Extracted text".to_string(),
        text: if text.is_empty() {
            "No text found.".to_string()
        } else {
            text.to_string()
        },
    })
}

fn is_subtitle(artifact: &OutputArtifact) -> bool {
    matches!(artifact.format.as_str(), "srt" | "vtt")
}

/// SubRip or WebVTT files for every inspect report that carries a
/// `subtitle` string (`ml.transcribe` with `subtitle=srt|vtt`), named after
/// the report: `talk-transcribe.json` gives `talk.srt`.
pub fn subtitle_artifacts(artifacts: &[OutputArtifact]) -> Vec<OutputArtifact> {
    artifacts
        .iter()
        .filter(|a| a.from_inspect && a.bytes.len() <= READABLE_LIMIT)
        .filter_map(|a| {
            let value = serde_json::from_slice::<serde_json::Value>(&a.bytes).ok()?;
            let text = value.get("subtitle")?.as_str()?;
            if text.trim().is_empty() {
                return None;
            }
            let format = if text.trim_start().starts_with("WEBVTT") {
                "vtt"
            } else {
                "srt"
            };
            let base = a.name.strip_suffix(".json").unwrap_or(&a.name);
            let stem = base.rsplit_once('-').map_or(base, |(stem, _)| stem);
            let bytes = text.as_bytes().to_vec();
            Some(OutputArtifact {
                name: format!("{stem}.{format}"),
                format: format.to_string(),
                size: bytes.len() as u64,
                bytes,
                from_inspect: false,
            })
        })
        .collect()
}

/// A keyboard shortcut on the workbench root.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shortcut {
    /// Previous page of a paged preview (`ArrowLeft`).
    PrevPage,
    /// Next page of a paged preview (`ArrowRight`).
    NextPage,
    /// Run Export (`Meta+Enter` / `Ctrl+Enter`).
    Export,
    /// Cancel the running job (`Escape`).
    Cancel,
}

/// Keys a focused field (text input, slider, toggle) keeps for itself: they
/// move the caret or the value and must never turn the page.
pub fn field_owns_key(key: &str) -> bool {
    matches!(key, "ArrowLeft" | "ArrowRight")
}

/// Map a key press to a shortcut the session can act on right now.
///
/// `key` is the DOM key name (`ArrowLeft`, `Enter`, `Escape`). `command` is
/// Meta or Ctrl held. `in_field` is true when focus is in a text field or
/// slider, where arrow keys belong to the control.
pub fn shortcut_for(
    key: &str,
    command: bool,
    in_field: bool,
    session: &Workbench,
) -> Option<Shortcut> {
    match key {
        "Escape" if session.running => Some(Shortcut::Cancel),
        "Enter" if command && !session.running && !session.files.is_empty() => {
            Some(Shortcut::Export)
        }
        "ArrowLeft" | "ArrowRight" if !command && !(in_field && field_owns_key(key)) => {
            let Some(Preview::Pages { pages, index }) = session.preview.as_ref() else {
                return None;
            };
            if key == "ArrowLeft" {
                (*index > 0).then_some(Shortcut::PrevPage)
            } else {
                (index.saturating_add(1) < pages.len()).then_some(Shortcut::NextPage)
            }
        }
        _ => None,
    }
}

/// Shared engine for the window. Tests build their own with [`Engine::new`].
pub fn shared_engine() -> Result<&'static Engine, String> {
    use std::sync::OnceLock;
    static CELL: OnceLock<Result<Engine, String>> = OnceLock::new();
    match CELL.get_or_init(|| {
        Engine::new(oxi::Config {
            deterministic: true,
            ..oxi::Config::default()
        })
        .map_err(|err| err.to_string())
    }) {
        Ok(engine) => Ok(engine),
        Err(err) => Err(err.clone()),
    }
}

/// Probe bytes and map the report into a [`ProbeView`].
pub fn inspect_bytes(engine: &Engine, data: &[u8], name: Option<&str>) -> oxi::Result<ProbeView> {
    let report = engine.probe_bytes(data.to_vec(), name)?;
    Ok(view_of(&report))
}

/// Probe a filesystem path.
pub fn inspect_path(engine: &Engine, path: &Path) -> oxi::Result<ProbeView> {
    let report = engine.probe_path(path)?;
    Ok(view_of(&report))
}

/// Map a report into banner fields. Highlighted flags are the security set.
pub fn view_of(report: &ProbeReport) -> ProbeView {
    let mut keys: Vec<String> = report.details.keys().cloned().collect();
    keys.sort();
    let details = keys
        .into_iter()
        .filter_map(|key| {
            let value = report.details.get(&key)?;
            Some((key, value.to_string()))
        })
        .collect();
    let flags = report
        .flags
        .iter()
        .map(|name| ProbeFlag {
            security: is_highlighted(name),
            name: name.clone(),
        })
        .collect();
    ProbeView {
        format: report.format.clone(),
        mime: report.mime.clone(),
        confidence: report.confidence,
        size: report.size,
        blake3: report.blake3.clone(),
        details,
        flags,
    }
}

/// Whether `name` is one of the highlighted security flags.
pub fn is_highlighted(name: &str) -> bool {
    HIGHLIGHT.contains(&name)
}

/// Group the user tools that can run on `format`.
///
/// `format` is a format id (`pdf`, `png`, `json`). Unknown ids are `E-FORMAT-UNKNOWN`.
pub fn actions_for(registry: &oxi::Registry, format: &str) -> oxi::Result<ActionGroups> {
    let format_id = FormatId::from_id(format).ok_or_else(|| {
        OxiError::unsupported("E-FORMAT-UNKNOWN", format!("unknown format `{format}`"))
    })?;
    let from = Kind::Format(format_id);
    let reached = oxi::planner::reachable(registry, from);
    let mut groups = ActionGroups::default();
    for tool in registry.user_tools() {
        if !applies(from, format_id, tool) {
            continue;
        }
        let action = Action {
            id: tool.id().to_string(),
            verb: oxi::tool::verb_of(tool.id()).to_string(),
            summary: tool.summary().to_string(),
            intent: intent_of(tool.id(), tool.signature().role),
            lossy: tool.estimate(None).lossy,
        };
        match action.intent {
            Intent::Convert => groups.convert.push(action),
            Intent::Edit => groups.edit.push(action),
            Intent::Organize => groups.organize.push(action),
            Intent::Secure => groups.secure.push(action),
            Intent::Extract => groups.extract.push(action),
        }
    }
    sort_actions(&mut groups.convert);
    sort_actions(&mut groups.edit);
    sort_actions(&mut groups.organize);
    sort_actions(&mut groups.secure);
    sort_actions(&mut groups.extract);
    for (kind, cost) in reached {
        let Kind::Format(id) = kind else {
            continue;
        };
        groups.targets.push(ConvertTarget {
            format: id.as_str().to_string(),
            label: id.info().map_or(id.as_str(), |info| info.name).to_string(),
            extension: id.extension().to_string(),
            cost,
        });
    }
    Ok(groups)
}

/// Run `pipeline` on in-memory `data`. Output bytes stay in the summary.
pub fn run_memory(
    engine: &Engine,
    data: &[u8],
    name: &str,
    pipeline: &Pipeline,
    format: Option<&str>,
) -> oxi::Result<MemoryRun> {
    run_memory_live(
        engine,
        &[(data.to_vec(), name.to_string())],
        pipeline,
        format,
        &CancelToken::new(),
        progress_ignore(),
    )
}

/// Run `pipeline` on `inputs`, in order, reporting progress and honouring `cancel`.
///
/// The callback may run on a worker thread. It must be cheap.
pub fn run_memory_live<F>(
    engine: &Engine,
    inputs: &[(Vec<u8>, String)],
    pipeline: &Pipeline,
    format: Option<&str>,
    cancel: &CancelToken,
    progress: F,
) -> oxi::Result<MemoryRun>
where
    F: Fn(u64, u64, &str) + Send + Sync + 'static,
{
    let progress: ProgressHook = Arc::new(progress);
    if inputs.is_empty() {
        return Err(OxiError::usage("E-UI-INPUT", "open a file first"));
    }
    progress(0, 1, "file");
    let warnings = Arc::new(Mutex::new(Vec::new()));
    let reporter = Arc::new(LiveReporter {
        progress: Arc::clone(&progress),
        warnings: Arc::clone(&warnings),
    });
    let job = Job {
        inputs: inputs
            .iter()
            .map(|(bytes, name)| Input::bytes(bytes.clone(), Some(name.as_str())))
            .collect(),
        pipeline: pipeline.clone(),
        output: Output::Memory,
        format: format
            .map(str::to_string)
            .or_else(|| pipeline.output.clone()),
        // OCR, background removal and transcription run experimental `ml.*`
        // tools; the window turns them on rather than relying on the default.
        allow_experimental: true,
        ..Job::default()
    };
    let summary = engine.run(&job, reporter, cancel.clone())?;
    if cancel.is_cancelled() {
        return Err(OxiError::cancelled());
    }
    if let Some(failure) = summary.failures.first() {
        return Err(failure.to_error());
    }
    let artifacts = summary
        .outputs
        .into_iter()
        .map(|record| {
            let bytes = record.data.map(|b| b.to_vec()).unwrap_or_default();
            let size = if record.size == 0 {
                bytes.len() as u64
            } else {
                record.size
            };
            let name = artifact_name(&record.path, record.format.as_deref(), &inputs[0].1);
            OutputArtifact {
                format: record.format.unwrap_or_default(),
                bytes,
                size,
                name,
                from_inspect: false,
            }
        })
        .chain(summary.inspect.into_iter().map(|record| {
            // Inspect tools (OCR, barcode scan, hash) report JSON, not files.
            // Keep it as a named artifact so the result card and Save As see it.
            let bytes = serde_json::to_vec_pretty(&record.result).unwrap_or_default();
            let input = if !record.input.is_empty() && record.input != "memory" {
                record.input.as_str()
            } else {
                inputs
                    .first()
                    .map(|(_, name)| name.as_str())
                    .unwrap_or("output")
            };
            let stem = input.rsplit(['/', '\\']).next().unwrap_or(input);
            let stem = stem.rsplit_once('.').map(|(s, _)| s).unwrap_or(stem);
            let verb = oxi::tool::verb_of(&record.tool);
            OutputArtifact {
                name: format!("{stem}-{verb}.json"),
                format: "json".to_string(),
                size: bytes.len() as u64,
                bytes,
                from_inspect: true,
            }
        }))
        .collect::<Vec<_>>();
    let mut artifacts = artifacts;
    let subtitles = subtitle_artifacts(&artifacts);
    artifacts.extend(subtitles);
    progress(1, 1, "file");
    let bytes = artifacts
        .iter()
        .map(|artifact| artifact.bytes.clone())
        .collect();
    let warnings = warnings.lock().map(|g| g.clone()).unwrap_or_default();
    Ok(MemoryRun {
        bytes,
        warnings,
        artifacts,
    })
}

/// Start `run_memory_live` on a background thread and return its cancel token and event channel.
pub fn spawn_memory_run(
    engine: &'static Engine,
    inputs: Vec<(Vec<u8>, String)>,
    pipeline: Pipeline,
    format: Option<String>,
) -> (CancelToken, Receiver<RunUpdate>) {
    let cancel = CancelToken::new();
    let token = cancel.clone();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let tx_progress = tx.clone();
        let progress = move |done, total, unit: &str| {
            let _ = tx_progress.send(RunUpdate::Progress {
                done,
                total,
                unit: unit.to_string(),
            });
        };
        let result = run_memory_live(
            engine,
            &inputs,
            &pipeline,
            format.as_deref(),
            &token,
            progress,
        );
        let _ = tx.send(RunUpdate::Finished(
            result.map_err(|err| format!("{}: {}", err.code, err.message)),
        ));
    });
    (cancel, rx)
}

/// A progress callback that drops every event.
pub fn progress_ignore() -> impl Fn(u64, u64, &str) + Send + Sync {
    |_: u64, _: u64, _: &str| {}
}

type ProgressHook = Arc<dyn Fn(u64, u64, &str) + Send + Sync>;
type RowHook = Arc<dyn Fn(usize, &BatchFile) + Send + Sync>;

/// Whether any step accepts every input in one call (`pdf.merge`, `image.montage`, ...).
pub fn pipeline_uses_every_file(registry: &oxi::Registry, pipeline: &Pipeline) -> bool {
    pipeline.steps.iter().any(|step| {
        registry
            .get(&step.tool)
            .is_some_and(|tool| tool.signature().input_arity == oxi::Arity::Many)
    })
}

/// Run `pipeline` on each path, one job at a time, writing `{stem}.{ext}` under `output_dir`.
///
/// A failure of one file is recorded on that row. The next file still runs.
/// Creating `output_dir` is a hard error (`E-IO-*`).
pub fn run_batch(
    engine: &Engine,
    files: &[PathBuf],
    pipeline: &Pipeline,
    output_dir: &Path,
) -> oxi::Result<Vec<BatchFile>> {
    run_batch_live(
        engine,
        files,
        pipeline,
        output_dir,
        &CancelToken::new(),
        |_, _| {},
    )
}

/// [`run_batch`] plus a callback each time a row's progress or status changes.
///
/// `on_row` may run on a worker thread while that file is in flight.
pub fn run_batch_live<F>(
    engine: &Engine,
    files: &[PathBuf],
    pipeline: &Pipeline,
    output_dir: &Path,
    cancel: &CancelToken,
    on_row: F,
) -> oxi::Result<Vec<BatchFile>>
where
    F: Fn(usize, &BatchFile) + Send + Sync + 'static,
{
    let on_row: RowHook = Arc::new(on_row);
    std::fs::create_dir_all(output_dir).map_err(|err| OxiError::io(output_dir.display(), err))?;
    let mut used = BTreeSet::new();
    let mut rows = Vec::with_capacity(files.len());
    for (index, path) in files.iter().enumerate() {
        if cancel.is_cancelled() {
            let mut row = pending_row(path);
            row.status = BatchStatus::Failed;
            row.error = Some("E-CANCELLED: the run was cancelled".to_string());
            finish_progress(&mut row);
            on_row(index, &row);
            rows.push(row);
            continue;
        }
        let name = file_label(path);
        let mut row = pending_row(path);
        row.status = BatchStatus::Running;
        on_row(index, &row);
        let desired = cli_gen::output_name(&name, pipeline);
        let dest = unique_output(output_dir, &desired, &mut used);
        let row_slot = Arc::new(Mutex::new(row.clone()));
        let hook = Arc::clone(&on_row);
        let reporter = Arc::new(BatchReporter {
            index,
            row: Arc::clone(&row_slot),
            on_row: hook,
        });
        let job = Job {
            inputs: vec![Input::path(path)],
            pipeline: pipeline.clone(),
            output: Output::Path(dest),
            overwrite: true,
            format: pipeline.output.clone(),
            allow_experimental: true,
            ..Job::default()
        };
        match engine.run(&job, reporter, cancel.clone()) {
            Ok(summary) => {
                if let Ok(guard) = row_slot.lock() {
                    row = guard.clone();
                }
                row.outputs = summary
                    .outputs
                    .iter()
                    .map(|record| record.path.clone())
                    .collect();
                if cancel.is_cancelled() {
                    row.status = BatchStatus::Failed;
                    row.error = Some("E-CANCELLED: the run was cancelled".to_string());
                } else if let Some(failure) = summary.failures.first() {
                    row.status = BatchStatus::Failed;
                    row.error = Some(format!("{}: {}", failure.code, failure.message));
                } else {
                    row.status = BatchStatus::Ok;
                }
            }
            Err(err) => {
                if let Ok(guard) = row_slot.lock() {
                    row = guard.clone();
                }
                row.status = BatchStatus::Failed;
                row.error = Some(format!("{}: {}", err.code, err.message));
            }
        }
        finish_progress(&mut row);
        on_row(index, &row);
        rows.push(row);
    }
    Ok(rows)
}

/// Probe `bytes` into an [`OpenFile`] without attaching it to a session.
pub fn open_one(
    engine: &Engine,
    name: &str,
    bytes: Vec<u8>,
    path: Option<PathBuf>,
) -> oxi::Result<OpenFile> {
    engine.config().limits.check_input(bytes.len() as u64)?;
    let probe = inspect_bytes(engine, &bytes, Some(name))?;
    Ok(OpenFile {
        name: name.to_string(),
        bytes,
        path,
        probe,
    })
}

fn file_label(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

fn pending_row(path: &Path) -> BatchFile {
    BatchFile {
        path: path.display().to_string(),
        name: file_label(path),
        status: BatchStatus::Pending,
        done: 0,
        total: 0,
        unit: String::new(),
        warnings: Vec::new(),
        error: None,
        outputs: Vec::new(),
    }
}

fn unique_output(dir: &Path, desired: &str, used: &mut BTreeSet<String>) -> PathBuf {
    let (stem, ext) = split_output_name(desired);
    let mut n = 0u32;
    loop {
        let name = if n == 0 {
            desired.to_string()
        } else if ext.is_empty() {
            format!("{stem}-{n}")
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let path = dir.join(&name);
        let fresh = used.insert(name.clone());
        if fresh && !path.exists() {
            return path;
        }
        if fresh {
            used.remove(&name);
        }
        n = n.saturating_add(1);
        if n > 10_000 {
            return dir.join(desired);
        }
    }
}

fn split_output_name(name: &str) -> (String, String) {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => {
            (stem.to_string(), ext.to_string())
        }
        _ => (name.to_string(), String::new()),
    }
}

fn artifact_name(path: &str, format: Option<&str>, input_name: &str) -> String {
    let base = path.rsplit(['/', '\\']).next().unwrap_or(path);
    if !base.is_empty() && base != "-" && base != "memory" {
        return base.to_string();
    }
    let stem = input_name.rsplit(['/', '\\']).next().unwrap_or(input_name);
    let stem = stem.rsplit_once('.').map(|(s, _)| s).unwrap_or(stem);
    match format {
        Some(fmt) if !fmt.is_empty() => format!("{stem}.{fmt}"),
        _ => stem.to_string(),
    }
}

struct LiveReporter {
    progress: ProgressHook,
    warnings: Arc<Mutex<Vec<String>>>,
}

impl Reporter for LiveReporter {
    fn emit(&self, event: Event) {
        match event {
            Event::Progress { done, total, unit } => (self.progress)(done, total, &unit),
            Event::Warning { code, .. } => {
                if let Ok(mut guard) = self.warnings.lock() {
                    guard.push(code);
                }
            }
            _ => {}
        }
    }
}

struct BatchReporter {
    index: usize,
    row: Arc<Mutex<BatchFile>>,
    on_row: RowHook,
}

impl Reporter for BatchReporter {
    fn emit(&self, event: Event) {
        let Ok(mut row) = self.row.lock() else {
            return;
        };
        match event {
            Event::Progress { done, total, unit } => {
                row.done = done;
                row.total = total;
                row.unit = unit;
            }
            Event::Warning { code, .. } => row.warnings.push(code),
            Event::Error { code, message, .. } => {
                row.error = Some(format!("{code}: {message}"));
            }
            _ => return,
        }
        let snapshot = row.clone();
        drop(row);
        (self.on_row)(self.index, &snapshot);
    }
}

fn finish_progress(row: &mut BatchFile) {
    if row.total == 0 {
        row.done = 1;
        row.total = 1;
        row.unit = "file".to_string();
    }
}

fn sort_actions(actions: &mut [Action]) {
    actions.sort_by(|a, b| a.id.cmp(&b.id));
}

fn applies(from: Kind, format: FormatId, tool: &dyn oxi::Tool) -> bool {
    let family = oxi::tool::family_of(tool.id());
    if family == "apple" {
        let is_image = format
            .info()
            .is_some_and(|info| info.family == oxi::format::Family::Image);
        let is_pdf = format == oxi::format::PDF;
        return match tool.signature().input {
            Kind::Any => is_image || is_pdf,
            Kind::Ir(oxi::IrKind::Raster) => is_image,
            Kind::Format(id) => Kind::Format(id) == from,
            _ => false,
        };
    }
    match tool.signature().input {
        Kind::Any => reads_any(tool.id(), format),
        Kind::Format(id) => Kind::Format(id) == from,
        // The one IR tool that reads another family: pictures into a PDF.
        Kind::Ir(_) if tool.id() == "pdf.from-images" => format
            .info()
            .is_some_and(|info| info.family == oxi::format::Family::Image),
        // IR tools stay in their own family. A PDF can reach a table, and that
        // route is real, but sheet.sort is not a PDF action.
        Kind::Ir(_) => format
            .info()
            .is_some_and(|info| family == info.family.as_str()),
    }
}

/// Which files a `Kind::Any` tool is worth offering for. The signature says it
/// takes any bytes, but "Split font" on a PDF can only fail.
fn reads_any(id: &str, format: FormatId) -> bool {
    if matches!(
        id,
        "archive.create" | "crypto.encrypt" | "crypto.hash" | "crypto.verify"
    ) {
        return true;
    }
    let Some(info) = format.info() else {
        return false;
    };
    let family = oxi::tool::family_of(id);
    if family == "text" {
        use oxi::format::Family;
        return matches!(info.family, Family::Text | Family::Data)
            || matches!(
                info.id.as_str(),
                "markdown" | "html" | "typst" | "csv" | "tsv" | "svg"
            );
    }
    family == info.family.as_str()
}

fn intent_of(id: &str, role: Role) -> Intent {
    let verb = oxi::tool::verb_of(id);
    if role == Role::Inspect {
        return if secure_verb(verb) {
            Intent::Secure
        } else {
            Intent::Extract
        };
    }
    if verb == "ocr" || verb.starts_with("extract") {
        return Intent::Extract;
    }
    if secure_verb(verb) {
        return Intent::Secure;
    }
    if organize_verb(verb) {
        return Intent::Organize;
    }
    if convert_verb(verb) {
        return Intent::Convert;
    }
    Intent::Edit
}

fn head(verb: &str) -> &str {
    verb.split(['-', '.']).next().unwrap_or(verb)
}

fn secure_verb(verb: &str) -> bool {
    matches!(
        head(verb),
        "strip"
            | "redact"
            | "sign"
            | "protect"
            | "unlock"
            | "encrypt"
            | "decrypt"
            | "verify"
            | "hash"
            | "keygen"
    ) || verb.starts_with("sign-")
}

fn organize_verb(verb: &str) -> bool {
    matches!(
        head(verb),
        "merge" | "split" | "concat" | "reorder" | "join" | "montage"
    ) || verb.contains("split")
        || verb.contains("join")
        || verb.starts_with("contact")
}

fn convert_verb(verb: &str) -> bool {
    verb == "convert"
        || verb.starts_with("convert.")
        || verb.starts_with("to-")
        || verb.starts_with("from-")
        || verb.starts_with("ocr-")
        || verb == "encoding-convert"
}
