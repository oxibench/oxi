//! Oxibench core.
//!
//! This crate is the frozen contract every other crate builds against:
//!
//! - [`error`]: [`OxiError`] with stable codes and exit-code classes.
//! - [`format`]: the table of every known file format.
//! - [`ir`]: the intermediate representations tools exchange.
//! - [`value`]: [`Value`], [`Blob`] and [`Kind`], the things that flow between tools.
//! - [`options`]: option schemas, the single source of truth for flags, forms and docs.
//! - [`tool`]: the [`Tool`] trait.
//! - [`ctx`]: [`Ctx`], limits, cancellation and codec lookup.
//! - [`registry`]: [`Registry`] of tools, probers and the detector.
//! - [`planner`]: shortest-path conversion routes.
//! - [`pipeline`]: recipes, the filter-string grammar and the in-memory executor.
//! - [`event`]: the event enum every shell consumes.
//! - [`probe`]: the probe report and the [`Prober`] trait.
//!
//! The core has no file-system, network or async code. File handling lives in
//! `oxi-io`, and the job runner lives in the `oxi` facade.

extern crate self as oxi_core;

pub mod ctx;
pub mod error;
pub mod event;
pub mod format;
pub mod ir;
pub mod options;
pub mod pipeline;
pub mod planner;
pub mod probe;
pub mod registry;
pub mod tool;
pub mod value;

pub use bytes::Bytes;
pub use ctx::{CancelToken, Ctx, Limits, ResourceResolver, normalize_resource_path};
pub use error::{ErrorKind, Location, OxiError, Result};
pub use event::{Event, NullReporter, Reporter};
pub use format::{Family, FormatId, FormatInfo};
pub use options::{OptField, OptType, OptionSchema, OptionSpec, Options, ToolOptions};
pub use oxi_schema::ToolOptions;
pub use pipeline::{Pipeline, Step};
pub use planner::Route;
pub use probe::{Detection, Detector, ProbeReport, Prober};
pub use registry::Registry;
pub use tool::{Arity, Cost, Role, Signature, Stability, Tool};
pub use value::{Blob, IrKind, Kind, Value};

/// Version of the JSON contracts (events, probe output, recipes).
pub const SCHEMA_VERSION: u32 = 1;
