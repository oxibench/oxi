//! Probe reports, format detection and the per-family [`Prober`] trait.

use crate::ctx::Ctx;
use crate::error::Result;
use crate::format::FormatId;
use crate::value::Blob;
use serde_json::{Map, Value as Json};

/// Result of sniffing bytes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Detection {
    /// Detected format.
    pub format: FormatId,
    /// Confidence from 0.0 to 1.0.
    pub confidence: f32,
    /// Whether the file extension disagreed with the content.
    pub ext_mismatch: bool,
}

/// Format sniffer. Implemented by `oxi-detect` and installed with
/// [`Registry::set_detector`](crate::Registry::set_detector).
pub trait Detector: Send + Sync + 'static {
    /// Detect the format of `data`. `name` is the file name, used only to break ties.
    fn detect(&self, data: &[u8], name: Option<&str>) -> Option<Detection>;
}

/// Stable security flag names reported by probe.
pub mod flags {
    #![allow(missing_docs)]
    pub const MACROS: &str = "macros";
    pub const JAVASCRIPT: &str = "javascript";
    pub const EXTERNAL_REFS: &str = "external-refs";
    pub const ZIP_BOMB_RATIO: &str = "zip-bomb-ratio";
    pub const PATH_TRAVERSAL: &str = "path-traversal";
    pub const GPS_LOCATION: &str = "gps-location";
    pub const EXT_MISMATCH: &str = "ext-mismatch";
    pub const ENCRYPTED: &str = "encrypted";
    pub const EMBEDDED_FILES: &str = "embedded-files";
}

/// What `oxi probe` prints. Serializes to the documented JSON shape: common
/// fields at the top level, then one object keyed by family (`"pdf": {...}`).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ProbeReport {
    /// Version of the probe schema.
    pub schema_version: u32,
    /// Format id.
    pub format: String,
    /// MIME type.
    pub mime: String,
    /// Detection confidence, 0.0 to 1.0.
    pub confidence: f32,
    /// Size in bytes.
    pub size: u64,
    /// BLAKE3 hash, hex. Filled by the facade when the `crypto` family is present.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blake3: Option<String>,
    /// Family-specific fields, keyed by family name.
    #[serde(flatten)]
    pub details: Map<String, Json>,
    /// Security flags, sorted and deduplicated. See [`flags`].
    pub flags: Vec<String>,
}

impl ProbeReport {
    /// A report with only the common fields.
    pub fn new(detection: Detection, size: u64) -> Self {
        let mut report = Self {
            schema_version: crate::SCHEMA_VERSION,
            format: detection.format.as_str().to_string(),
            mime: detection.format.mime().to_string(),
            confidence: detection.confidence,
            size,
            blake3: None,
            details: Map::new(),
            flags: Vec::new(),
        };
        if detection.ext_mismatch {
            report.flag(flags::EXT_MISMATCH);
        }
        report
    }
    /// Add a security flag.
    pub fn flag(&mut self, flag: &str) {
        if !self.flags.iter().any(|f| f == flag) {
            self.flags.push(flag.to_string());
            self.flags.sort();
        }
    }
    /// Set the family-specific object, such as `set_details("pdf", json!({...}))`.
    pub fn set_details(&mut self, family: &str, details: Json) {
        self.details.insert(family.to_string(), details);
    }
    /// The detected format.
    pub fn format_id(&self) -> Option<FormatId> {
        FormatId::from_id(&self.format)
    }
}

/// Fills the family-specific part of a probe report. One per family crate.
///
/// Probers must be fast and must not decode pixel, audio or page content they
/// do not need: read headers and structure only.
pub trait Prober: Send + Sync + 'static {
    /// Formats this prober understands.
    fn formats(&self) -> &'static [FormatId];
    /// Add details and flags to `report`. A corrupt file is an `Err`.
    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()>;
}
