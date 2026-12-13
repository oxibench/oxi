//! The serializable job model: [`Config`], [`Input`], [`Output`], [`Job`] and
//! [`RunSummary`]. Their JSON form is the contract shared with the C ABI, the
//! language bindings and the MCP server; see `docs/engine-api.md`.

use super::b64;
use oxi_core::error::Location;
use oxi_core::{Bytes, Limits, OxiError, Pipeline, Result};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value as Json};
use std::path::PathBuf;

/// Engine-wide settings. Every field has a default, so `{}` is a valid config.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// Resource limits applied to every input. The library default wall-time
    /// limit is 60 s (`limits.timeout_ms = 60000`); the CLI sets 0 (none).
    pub limits: Limits,
    /// Worker threads in the engine's rayon pool. 0 means one per CPU.
    pub jobs: usize,
    /// Memory budget in bytes for inputs in flight. Each input reserves three
    /// times its size (at least 1 MiB) before it is read. 0 disables the budget.
    pub mem_limit: u64,
    /// Parent directory for per-run temp directories. `None` uses the system one.
    pub temp_dir: Option<PathBuf>,
    /// Extra font directories, searched before bundled fonts.
    pub font_dirs: Vec<PathBuf>,
    /// Use the platform's system fonts as a fallback for characters no
    /// bundled or `font_dirs` font covers (Arabic, CJK, Indic, ...). Nothing
    /// is read unless layout needs it. `OXI_NO_SYSTEM_FONTS=1` also turns it
    /// off.
    pub system_fonts: bool,
    /// Byte-identical output for identical input: `now_epoch` becomes
    /// `SOURCE_DATE_EPOCH` (or 0) and tools fix ids and ordering.
    pub deterministic: bool,
    /// Embed images a Markdown or HTML input names by a relative path
    /// (`![](img/a.png)`), read from the input file's directory. Only for
    /// inputs given as paths; never outside that directory. Default true.
    pub local_resources: bool,
}

/// Default memory budget: 2 GiB.
pub const DEFAULT_MEM_LIMIT: u64 = 2 << 30;

impl Default for Config {
    fn default() -> Self {
        Self {
            limits: Limits::default(),
            jobs: 0,
            mem_limit: DEFAULT_MEM_LIMIT,
            temp_dir: None,
            font_dirs: Vec::new(),
            system_fonts: true,
            deterministic: false,
            local_resources: true,
        }
    }
}

impl Config {
    /// Parse a config from JSON. Unknown keys are an error (`E-CONFIG-PARSE`).
    pub fn from_json(json: &str) -> Result<Self> {
        if json.trim().is_empty() {
            return Ok(Self::default());
        }
        serde_json::from_str(json)
            .map_err(|e| OxiError::usage("E-CONFIG-PARSE", format!("invalid engine config: {e}")))
    }
    /// Serialize to JSON.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".to_string())
    }
}

/// One input of a job.
#[derive(Debug, Clone, PartialEq)]
pub enum Input {
    /// A file on disk. Read with a memory map when large. Not glob-expanded.
    Path(PathBuf),
    /// Bytes already in memory. `name` (a file name such as `a.pdf`) helps
    /// detection break ties and names the outputs.
    Bytes {
        /// The content.
        data: Bytes,
        /// File name hint.
        name: Option<String>,
    },
    /// Standard input of the process.
    Stdin,
}

impl Input {
    /// A path input.
    pub fn path(p: impl Into<PathBuf>) -> Self {
        Self::Path(p.into())
    }
    /// An in-memory input.
    pub fn bytes(data: impl Into<Bytes>, name: Option<&str>) -> Self {
        Self::Bytes {
            data: data.into(),
            name: name.map(str::to_string),
        }
    }
    /// Name used in events and summaries: the path, the name hint, or `-`.
    pub fn display_name(&self) -> String {
        match self {
            Self::Path(p) => p.display().to_string(),
            Self::Bytes { name, .. } => name.clone().unwrap_or_else(|| "<memory>".to_string()),
            Self::Stdin => "-".to_string(),
        }
    }
    /// File name passed to detection and used to name outputs.
    pub fn file_name(&self) -> Option<String> {
        match self {
            Self::Path(p) => p.file_name().map(|n| n.to_string_lossy().into_owned()),
            Self::Bytes { name, .. } => name
                .as_deref()
                .map(|n| n.rsplit(['/', '\\']).next().unwrap_or(n).to_string()),
            Self::Stdin => None,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum InputTagged {
    Path {
        path: PathBuf,
    },
    Bytes {
        /// Base64 (standard alphabet, padding optional).
        data: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    Stdin,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum InputRepr {
    Short(String),
    Tagged(InputTagged),
}

impl Serialize for Input {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            Self::Path(p) => InputTagged::Path { path: p.clone() },
            Self::Bytes { data, name } => InputTagged::Bytes {
                data: b64::encode(data),
                name: name.clone(),
            },
            Self::Stdin => InputTagged::Stdin,
        }
        .serialize(s)
    }
}

impl<'de> Deserialize<'de> for Input {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        Ok(match InputRepr::deserialize(d)? {
            InputRepr::Short(s) if s == "-" => Self::Stdin,
            InputRepr::Short(s) => Self::Path(PathBuf::from(s)),
            InputRepr::Tagged(InputTagged::Path { path }) => Self::Path(path),
            InputRepr::Tagged(InputTagged::Bytes { data, name }) => Self::Bytes {
                data: Bytes::from(b64::decode(&data).map_err(serde::de::Error::custom)?),
                name,
            },
            InputRepr::Tagged(InputTagged::Stdin) => Self::Stdin,
        })
    }
}

/// Where a job's outputs go.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Output {
    /// One file. With several outputs per input, `-001`, `-002`, ... is
    /// inserted before the extension.
    Path(PathBuf),
    /// A directory; each output keeps the file name the pipeline gave it.
    Dir(PathBuf),
    /// A template such as `out/{stem}-p{page:03}.png`.
    Template(String),
    /// Standard output of the process. Only one output may go there.
    Stdout,
    /// Keep the bytes in [`RunSummary::outputs`]. The default. With
    /// [`Job::in_place`], outputs replace their inputs instead.
    #[default]
    Memory,
}

impl Output {
    /// Parse a CLI-style output argument: `-`, `dir/`, a template with `{...}`, or a path.
    pub fn parse(arg: &str) -> Result<Self> {
        Ok(match oxi_io::OutputSpec::parse(arg)? {
            oxi_io::OutputSpec::Path(p) => Self::Path(p),
            oxi_io::OutputSpec::Dir(p) => Self::Dir(p),
            oxi_io::OutputSpec::Template(t) => Self::Template(t),
            oxi_io::OutputSpec::Stdout => Self::Stdout,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum OutputTagged {
    Path { path: PathBuf },
    Dir { path: PathBuf },
    Template { template: String },
    Stdout,
    Memory,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum OutputRepr {
    Short(String),
    Tagged(OutputTagged),
}

impl Serialize for Output {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            Self::Path(p) => OutputTagged::Path { path: p.clone() },
            Self::Dir(p) => OutputTagged::Dir { path: p.clone() },
            Self::Template(t) => OutputTagged::Template {
                template: t.clone(),
            },
            Self::Stdout => OutputTagged::Stdout,
            Self::Memory => OutputTagged::Memory,
        }
        .serialize(s)
    }
}

impl<'de> Deserialize<'de> for Output {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        Ok(match OutputRepr::deserialize(d)? {
            OutputRepr::Short(s) => Self::parse(&s).map_err(serde::de::Error::custom)?,
            OutputRepr::Tagged(OutputTagged::Path { path }) => Self::Path(path),
            OutputRepr::Tagged(OutputTagged::Dir { path }) => Self::Dir(path),
            OutputRepr::Tagged(OutputTagged::Template { template }) => Self::Template(template),
            OutputRepr::Tagged(OutputTagged::Stdout) => Self::Stdout,
            OutputRepr::Tagged(OutputTagged::Memory) => Self::Memory,
        })
    }
}

fn pipeline_de<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Pipeline, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Repr {
        Filter(String),
        Recipe(Pipeline),
    }
    match Repr::deserialize(d)? {
        Repr::Filter(f) if f.trim().is_empty() => Ok(Pipeline::default()),
        Repr::Filter(f) => Pipeline::from_filter(&f).map_err(serde::de::Error::custom),
        Repr::Recipe(p) => Ok(p),
    }
}

fn yes() -> bool {
    true
}

/// One unit of work: inputs, a pipeline and where to write. Its JSON form is
/// the "recipe JSON" the C ABI and bindings pass to `run`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Job {
    /// Inputs, in order. At least one.
    pub inputs: Vec<Input>,
    /// Steps to run. Empty means "convert to the output format". In JSON, a
    /// recipe object or a filter string such as `"ocr:lang=eng | compress"`.
    #[serde(deserialize_with = "pipeline_de")]
    pub pipeline: Pipeline,
    /// Where outputs go. Default: memory.
    pub output: Output,
    /// Explicit output format (id or extension). Overrides the output's extension.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// Replace existing output files (`-y`).
    pub overwrite: bool,
    /// Plan and validate only; write nothing (`-n`).
    pub dry_run: bool,
    /// Allow outputs to replace inputs (`--in-place`).
    pub in_place: bool,
    /// Password for encrypted inputs and outputs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// Remove EXIF, author and document metadata.
    pub strip_metadata: bool,
    /// Options offered to implicit conversion steps (`{"quality": 80}`).
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub convert_opts: Map<String, Json>,
    /// Force the conversion through this format (id or extension).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    /// Per-input wall-time limit in milliseconds, overriding the config. 0 = none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout: Option<u64>,
    /// Allow experimental tools. Default true; the CLI sets it from `-X`.
    #[serde(default = "yes")]
    pub allow_experimental: bool,
    /// When packing an archive, read through symbolic links. Off by default:
    /// a symlink input is refused with `E-IO-SYMLINK` instead of storing the
    /// target's contents.
    #[serde(default)]
    pub follow_symlinks: bool,
}

impl Default for Job {
    fn default() -> Self {
        Self {
            inputs: Vec::new(),
            pipeline: Pipeline::default(),
            output: Output::Memory,
            format: None,
            overwrite: false,
            dry_run: false,
            in_place: false,
            password: None,
            strip_metadata: false,
            convert_opts: Map::new(),
            via: None,
            timeout: None,
            allow_experimental: true,
            follow_symlinks: false,
        }
    }
}

impl Job {
    /// Parse a job from JSON (`E-JOB-PARSE` on failure).
    pub fn from_json(json: &str) -> Result<Self> {
        serde_json::from_str(json)
            .map_err(|e| OxiError::usage("E-JOB-PARSE", format!("invalid job JSON: {e}")))
    }
    /// Serialize to JSON.
    pub fn to_json(&self) -> Result<String> {
        serde_json::to_string(self)
            .map_err(|e| OxiError::internal(format!("job serialization failed: {e}")))
    }
}

/// One output of a run.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OutputRecord {
    /// The input it came from (display name).
    pub input: String,
    /// Path written; `-` for stdout; the file name for memory outputs.
    pub path: String,
    /// Format id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// Size in bytes.
    pub size: u64,
    /// The bytes, for `Output::Memory` only. Not serialized.
    #[serde(skip)]
    pub data: Option<Bytes>,
}

/// The result of an inspect tool (`Role::Inspect`) for one input.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InspectRecord {
    /// The input it came from.
    pub input: String,
    /// Tool id that produced it.
    pub tool: String,
    /// The result as JSON.
    pub result: Json,
}

/// One failed input.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Failure {
    /// The input that failed.
    pub input: String,
    /// Stable error code.
    pub code: String,
    /// What happened.
    pub message: String,
    /// What to do next.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// Where it happened.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<Location>,
    /// Exit code of the error class.
    pub exit_code: i32,
}

impl Failure {
    pub(crate) fn from_error(input: &str, err: &OxiError) -> Self {
        Self {
            input: input.to_string(),
            code: err.code.clone(),
            message: err.message.clone(),
            hint: err.hint.clone(),
            location: err.location.clone(),
            exit_code: err.exit_code(),
        }
    }
    /// Rebuild an [`OxiError`] (without its source chain) for rendering.
    pub fn to_error(&self) -> OxiError {
        let kind = match self.exit_code {
            2 => oxi_core::ErrorKind::Usage,
            3 => oxi_core::ErrorKind::Unsupported,
            4 => oxi_core::ErrorKind::Corrupt,
            5 => oxi_core::ErrorKind::Limit,
            6 => oxi_core::ErrorKind::Password,
            7 => oxi_core::ErrorKind::Partial,
            130 => oxi_core::ErrorKind::Cancelled,
            _ => oxi_core::ErrorKind::Internal,
        };
        let mut e = OxiError::new(kind, self.code.clone(), self.message.clone());
        e.hint = self.hint.clone();
        e.location = self.location.clone();
        e
    }
}

/// What a dry run would do for one input.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Planned {
    /// The input.
    pub input: String,
    /// Its detected format.
    pub format: String,
    /// Steps, as `pipeline::explain` prints them.
    pub steps: Vec<String>,
    /// Paths that would be written (`-` for stdout, `memory` for memory).
    pub outputs: Vec<String>,
}

/// The outcome of [`Engine::run`](super::Engine::run).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct RunSummary {
    /// Number of inputs in the job.
    pub inputs: u64,
    /// Outputs written, in input order.
    pub outputs: Vec<OutputRecord>,
    /// Results of inspect tools, in input order.
    pub inspect: Vec<InspectRecord>,
    /// Inputs that failed, in input order.
    pub failures: Vec<Failure>,
    /// Dry-run plan, in input order. Empty unless `dry_run`.
    pub planned: Vec<Planned>,
    /// Wall time of the whole run in milliseconds.
    pub elapsed_ms: u64,
}

impl RunSummary {
    /// Whether every input succeeded.
    pub fn ok(&self) -> bool {
        self.failures.is_empty()
    }
    /// Process exit code: 0 on success; the failure's own code when every input
    /// failed with the same class; 7 when only some inputs failed (or classes differ).
    pub fn exit_code(&self) -> i32 {
        let Some(first) = self.failures.first() else {
            return 0;
        };
        let all_failed = self.failures.len() as u64 >= self.inputs.max(1);
        if all_failed && self.failures.iter().all(|f| f.exit_code == first.exit_code) {
            first.exit_code
        } else {
            7
        }
    }
    /// Serialize to JSON (memory output bytes are omitted).
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".to_string())
    }
}
