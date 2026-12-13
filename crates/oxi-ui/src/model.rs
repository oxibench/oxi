//! Probe view, intent groups, the batch queue and the workbench session.
//!
//! Which tools apply is decided by each tool's [`oxi::Signature`] and by
//! [`oxi::planner`]. A tool is shown when its input is the probed format,
//! `Kind::Any`, or the cheapest IR the planner can reach (a JSON file's
//! raster route is real, and it is not that IR, so resize stays hidden).
//! Codecs stay hidden. Conversion targets are the formats
//! [`oxi::planner::reachable`] lists.

use crate::cli_gen::PipelineBuilder;
use crate::forms::{form_from_schema, initial_text};
use crate::preview::{self, Preview};
use crate::routes::{self, Focus};
use oxi::{
    CancelToken, Engine, Event, FormatId, Input, Job, Kind, Output, OxiError, Pipeline,
    ProbeReport, Role,
};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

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

/// Bytes from a memory run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryRun {
    /// Output blobs, in engine order.
    pub bytes: Vec<Vec<u8>>,
    /// Warning codes emitted during the run.
    pub warnings: Vec<String>,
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
        }
    }
}

impl Workbench {
    /// Probe `bytes`, refresh actions and preview, and keep the pipeline.
    pub fn open_bytes(&mut self, engine: &Engine, name: &str, bytes: Vec<u8>) -> oxi::Result<()> {
        let probe = inspect_bytes(engine, &bytes, Some(name))?;
        let groups = actions_for(engine.registry(), &probe.format)?;
        let preview = match preview::preview(engine, &bytes, Some(name)) {
            Ok(preview) => {
                self.notice = None;
                Some(preview)
            }
            Err(err) => {
                self.notice = Some(err.to_string());
                None
            }
        };
        self.name = name.to_string();
        self.bytes = bytes;
        self.probe = Some(probe);
        self.groups = groups;
        self.preview = preview;
        Ok(())
    }

    /// Read `path` after the engine's input-size limit, then [`Self::open_bytes`].
    pub fn open_path(&mut self, engine: &Engine, path: &Path) -> oxi::Result<()> {
        let meta = std::fs::metadata(path).map_err(|err| OxiError::io(path.display(), err))?;
        engine.config().limits.check_input(meta.len())?;
        let bytes = std::fs::read(path).map_err(|err| OxiError::io(path.display(), err))?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.display().to_string());
        self.open_bytes(engine, &name, bytes)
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
        if let Some(id) = landing.tool_id {
            self.select_tool(registry, id)?;
        } else {
            self.selected_tool = None;
            self.form.clear();
            self.form_values.clear();
            self.form_defaults.clear();
        }
        Ok(())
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
    let primary = reached.iter().find_map(|(kind, _)| match kind {
        Kind::Ir(ir) => Some(*ir),
        _ => None,
    });
    let mut groups = ActionGroups::default();
    for tool in registry.user_tools() {
        if !applies(from, primary, tool) {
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
    let job = Job {
        inputs: vec![Input::bytes(data.to_vec(), Some(name))],
        pipeline: pipeline.clone(),
        output: Output::Memory,
        format: format
            .map(str::to_string)
            .or_else(|| pipeline.output.clone()),
        ..Job::default()
    };
    let reporter = Arc::new(oxi::event::CollectReporter::default());
    let summary = engine.run(&job, reporter.clone(), CancelToken::new())?;
    if let Some(failure) = summary.failures.first() {
        return Err(failure.to_error());
    }
    let warnings = warning_codes(&reporter.take());
    let bytes = summary
        .outputs
        .into_iter()
        .filter_map(|record| record.data.map(|b| b.to_vec()))
        .collect();
    Ok(MemoryRun { bytes, warnings })
}

/// Run `pipeline` on each path, one job at a time, writing under `output_dir`.
///
/// A failure of one file is recorded on that row. The next file still runs.
/// Creating `output_dir` is a hard error (`E-IO-*`).
pub fn run_batch(
    engine: &Engine,
    files: &[PathBuf],
    pipeline: &Pipeline,
    output_dir: &Path,
) -> oxi::Result<Vec<BatchFile>> {
    std::fs::create_dir_all(output_dir).map_err(|err| OxiError::io(output_dir.display(), err))?;
    let mut rows = Vec::with_capacity(files.len());
    for (index, path) in files.iter().enumerate() {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.display().to_string());
        let mut row = BatchFile {
            path: path.display().to_string(),
            name,
            status: BatchStatus::Running,
            done: 0,
            total: 0,
            unit: String::new(),
            warnings: Vec::new(),
            error: None,
            outputs: Vec::new(),
        };
        let dest = output_dir.join(format!("{index:03}"));
        if let Err(err) = std::fs::create_dir_all(&dest) {
            row.status = BatchStatus::Failed;
            row.error = Some(OxiError::io(dest.display(), err).to_string());
            finish_progress(&mut row);
            rows.push(row);
            continue;
        }
        let job = Job {
            inputs: vec![Input::path(path)],
            pipeline: pipeline.clone(),
            output: Output::Dir(dest),
            overwrite: true,
            format: pipeline.output.clone(),
            ..Job::default()
        };
        let reporter = Arc::new(oxi::event::CollectReporter::default());
        match engine.run(&job, reporter.clone(), CancelToken::new()) {
            Ok(summary) => {
                apply_events(&mut row, &reporter.take());
                row.outputs = summary
                    .outputs
                    .iter()
                    .map(|record| record.path.clone())
                    .collect();
                if let Some(failure) = summary.failures.first() {
                    row.status = BatchStatus::Failed;
                    row.error = Some(format!("{}: {}", failure.code, failure.message));
                } else {
                    row.status = BatchStatus::Ok;
                }
            }
            Err(err) => {
                apply_events(&mut row, &reporter.take());
                row.status = BatchStatus::Failed;
                row.error = Some(format!("{}: {}", err.code, err.message));
            }
        }
        finish_progress(&mut row);
        rows.push(row);
    }
    Ok(rows)
}

fn finish_progress(row: &mut BatchFile) {
    if row.total == 0 {
        row.done = 1;
        row.total = 1;
        row.unit = "file".to_string();
    }
}

fn apply_events(row: &mut BatchFile, events: &[Event]) {
    for event in events {
        match event {
            Event::Progress { done, total, unit } => {
                row.done = *done;
                row.total = *total;
                row.unit = unit.clone();
            }
            Event::Warning { code, .. } => row.warnings.push(code.clone()),
            Event::Error { code, message, .. } => {
                row.error = Some(format!("{code}: {message}"));
            }
            Event::Started { .. } | Event::Output { .. } | Event::Finished { .. } => {}
        }
    }
}

fn warning_codes(events: &[Event]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            Event::Warning { code, .. } => Some(code.clone()),
            _ => None,
        })
        .collect()
}

fn sort_actions(actions: &mut [Action]) {
    actions.sort_by(|a, b| a.id.cmp(&b.id));
}

fn applies(from: Kind, primary: Option<oxi::IrKind>, tool: &dyn oxi::Tool) -> bool {
    match tool.signature().input {
        Kind::Any => true,
        Kind::Format(id) => Kind::Format(id) == from,
        Kind::Ir(ir) => primary == Some(ir),
    }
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
        || verb == "encoding-convert"
}
