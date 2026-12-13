//! The [`Registry`] of tools, probers and the detector.
//!
//! Each family crate exposes `pub fn register(reg: &mut Registry)`. The `oxi`
//! facade calls them for every enabled feature. Registration is explicit rather
//! than link-time so it works the same on native, static-library and WASM builds.

use crate::format::FormatId;
use crate::probe::{Detection, Detector, Prober};
use crate::tool::{Role, Tool};
use std::collections::BTreeMap;

/// All tools, probers and the detector of one engine.
#[derive(Default)]
pub struct Registry {
    tools: BTreeMap<&'static str, Box<dyn Tool>>,
    probers: Vec<Box<dyn Prober>>,
    detector: Option<Box<dyn Detector>>,
}

impl std::fmt::Debug for Registry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Registry")
            .field("tools", &self.tools.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

impl Registry {
    /// An empty registry.
    pub fn new() -> Self {
        Self::default()
    }
    /// Register a tool. A later tool with the same id replaces the earlier one.
    pub fn add(&mut self, tool: impl Tool) {
        self.tools.insert(tool.id(), Box::new(tool));
    }
    /// Register a prober.
    pub fn add_prober(&mut self, prober: impl Prober) {
        self.probers.push(Box::new(prober));
    }
    /// Install the format detector.
    pub fn set_detector(&mut self, detector: impl Detector) {
        self.detector = Some(Box::new(detector));
    }
    /// Look a tool up by exact id.
    pub fn get(&self, id: &str) -> Option<&dyn Tool> {
        self.tools.get(id).map(|t| &**t)
    }
    /// All tools, sorted by id.
    pub fn tools(&self) -> impl Iterator<Item = &dyn Tool> {
        self.tools.values().map(|t| &**t)
    }
    /// User-facing tools (transforms and inspectors), sorted by id.
    pub fn user_tools(&self) -> impl Iterator<Item = &dyn Tool> {
        self.tools()
            .filter(|t| matches!(t.signature().role, Role::Transform | Role::Inspect))
    }
    /// The prober for a format, if any.
    pub fn prober_for(&self, format: FormatId) -> Option<&dyn Prober> {
        self.probers
            .iter()
            .find(|p| p.formats().contains(&format))
            .map(|p| &**p)
    }
    /// Detect the format of `data`. Falls back to the file extension when no
    /// detector is installed.
    pub fn detect(&self, data: &[u8], name: Option<&str>) -> Option<Detection> {
        match &self.detector {
            Some(d) => d.detect(data, name),
            None => name
                .and_then(FormatId::from_file_name)
                .map(|format| Detection {
                    format,
                    confidence: 0.3,
                    ext_mismatch: false,
                }),
        }
    }
}
