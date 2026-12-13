//! The [`Tool`] trait. Every operation, decoder and encoder is a tool.

use crate::ctx::Ctx;
use crate::error::Result;
use crate::options::{OptionSchema, Options};
use crate::probe::ProbeReport;
use crate::value::{Kind, Value};

/// How many values a port takes or gives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Arity {
    /// Exactly one value. Given several, the executor runs the tool once per value.
    One,
    /// One or more values in a single call (`pdf.merge`, `archive.create`).
    Many,
}

/// What a tool is for. Decides whether the planner may route through it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    /// Format to IR. A planner edge. Id: `<family>.decode.<format>`.
    Decode,
    /// IR to format. A planner edge. Id: `<family>.encode.<format>`.
    Encode,
    /// IR to IR or format to format without user intent, such as `Doc` to `Pages`.
    /// A planner edge. Id: `<family>.convert.<from>-<to>`.
    Convert,
    /// A user-facing operation such as `pdf.merge`. Never chosen by the planner.
    Transform,
    /// Reads without producing a file: returns `Value::Data` (`text.count`, `crypto.hash`).
    Inspect,
}

/// Input and output shape of a tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Signature {
    /// Kind the tool accepts. The executor converts inputs to it first.
    pub input: Kind,
    /// How many inputs one call takes.
    pub input_arity: Arity,
    /// Kind the tool produces.
    pub output: Kind,
    /// How many outputs one call gives. `Many` outputs should carry `Blob::name`s.
    pub output_arity: Arity,
    /// Role.
    pub role: Role,
}

impl Signature {
    /// One input, one output.
    pub const fn new(input: Kind, output: Kind, role: Role) -> Self {
        Self {
            input,
            input_arity: Arity::One,
            output,
            output_arity: Arity::One,
            role,
        }
    }
    /// A decoder from a format to an IR.
    pub const fn decode(format: crate::FormatId, ir: crate::IrKind) -> Self {
        Self::new(Kind::Format(format), Kind::Ir(ir), Role::Decode)
    }
    /// An encoder from an IR to a format.
    pub const fn encode(ir: crate::IrKind, format: crate::FormatId) -> Self {
        Self::new(Kind::Ir(ir), Kind::Format(format), Role::Encode)
    }
    /// A user-facing operation that keeps the kind (`Raster` in, `Raster` out).
    pub const fn transform(kind: Kind) -> Self {
        Self::new(kind, kind, Role::Transform)
    }
    /// Accept one or more inputs in a single call.
    #[must_use]
    pub const fn many_in(mut self) -> Self {
        self.input_arity = Arity::Many;
        self
    }
    /// Produce one or more outputs per call.
    #[must_use]
    pub const fn many_out(mut self) -> Self {
        self.output_arity = Arity::Many;
        self
    }
    /// Whether the planner may use this tool as an edge.
    pub fn is_edge(&self) -> bool {
        matches!(self.role, Role::Decode | Role::Encode | Role::Convert)
            && self.input_arity == Arity::One
            && self.output_arity == Arity::One
            && self.input != Kind::Any
            && self.output != Kind::Any
    }
}

/// Planner cost of running a tool.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Cost {
    /// Whether information is lost. Lossy steps are heavily penalised.
    pub lossy: bool,
    /// Relative time, 1 (trivial) to 100 (very slow). Default 10.
    pub time: u32,
    /// Estimated peak memory in bytes, 0 if unknown.
    pub memory: u64,
}

impl Default for Cost {
    fn default() -> Self {
        Self {
            lossy: false,
            time: 10,
            memory: 0,
        }
    }
}

impl Cost {
    /// A lossless step with default time.
    pub const LOSSLESS: Cost = Cost {
        lossy: false,
        time: 10,
        memory: 0,
    };
    /// A lossy step with default time.
    pub const LOSSY: Cost = Cost {
        lossy: true,
        time: 10,
        memory: 0,
    };
    /// Scalar weight used by the planner.
    pub fn weight(&self) -> u64 {
        // The lossy penalty dwarfs any realistic sum of time and memory terms,
        // so a lossless route always beats a lossy one.
        u64::from(self.time.min(1000))
            + (self.memory / (64 << 20)).min(1000)
            + if self.lossy { 1_000_000 } else { 0 }
    }
}

/// Stability tier of a tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stability {
    /// Frozen within a major version.
    Stable,
    /// May change in any minor release; needs `-X` on the CLI.
    Experimental,
}

/// One operation. Implementations are stateless unit structs registered with
/// [`Registry::add`](crate::Registry::add).
pub trait Tool: Send + Sync + 'static {
    /// Stable id: `family.verb` for user tools (`pdf.merge`), or
    /// `family.decode.<format>` / `family.encode.<format>` for codecs.
    fn id(&self) -> &'static str;
    /// One-line description, shown in `oxi tools` and docs.
    fn summary(&self) -> &'static str;
    /// Input and output shape.
    fn signature(&self) -> Signature;
    /// Option schema, normally `<MyOpts as ToolOptions>::schema()`.
    fn options(&self) -> &'static OptionSchema {
        &crate::options::NO_OPTIONS
    }
    /// Stability tier.
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    /// Cost for the planner. `probe` is the input's report when known.
    fn estimate(&self, _probe: Option<&ProbeReport>) -> Cost {
        Cost::default()
    }
    /// Whether the tool can run with no inputs (`crypto.keygen`).
    ///
    /// The default is false. A tool that returns true is invoked once, with an
    /// empty input list, when the job has no files.
    fn allows_empty_input(&self) -> bool {
        false
    }

    /// Run the tool.
    ///
    /// `inputs` already match `signature().input` and its arity: exactly one value
    /// for [`Arity::One`], one or more for [`Arity::Many`]. `opts` are validated
    /// against `options()` with defaults applied. Implementations must respect
    /// `ctx.limits`, call `ctx.check_cancelled()` per page, frame or chunk, and
    /// report progress with `ctx.progress(..)`.
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>>;
}

/// The family part of a tool id (`pdf` for `pdf.merge`).
pub fn family_of(id: &str) -> &str {
    id.split('.').next().unwrap_or(id)
}

/// The verb part of a tool id (`merge` for `pdf.merge`, `decode.png` for codecs).
pub fn verb_of(id: &str) -> &str {
    id.split_once('.').map_or("", |(_, v)| v)
}
