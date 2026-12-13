//! Task landing routes.
//!
//! Each path is one of the pages named in the architecture doc. The route only
//! names a registry tool id or a target format id; it does not decide whether
//! that tool can run. [`crate::model::Workbench::apply_route`] checks the registry.

use crate::cli_gen::PipelineBuilder;

/// What a landing page opens first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Focus {
    /// The full workbench, with no extra mode.
    Workbench,
    /// The convert group, optionally with a target format.
    Convert,
    /// Probe details, before any tool is chosen.
    Probe,
    /// The batch queue.
    Batch,
}

/// One task page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Landing {
    /// URL path, including the leading slash.
    pub path: &'static str,
    /// Short title shown in the switcher.
    pub title: &'static str,
    /// Registry tool id to select, when the page is a single tool.
    pub tool_id: Option<&'static str>,
    /// Tools tried in order when [`Self::tool_id`] is not registered in this build.
    pub alternates: &'static [&'static str],
    /// Output format id or extension to pre-fill.
    pub target_format: Option<&'static str>,
    /// Which part of the workbench the page emphasises.
    pub focus: Focus,
    /// Form values set when the page opens, such as `subtitle=srt` for
    /// Transcribe. Each key is an option of the resolved tool.
    pub presets: &'static [(&'static str, &'static str)],
}

const LANDINGS: &[Landing] = &[
    Landing {
        path: "/",
        title: "Workbench",
        tool_id: None,
        alternates: &[],
        target_format: None,
        focus: Focus::Workbench,
        presets: &[],
    },
    Landing {
        path: "/compress-pdf",
        title: "Compress PDF",
        alternates: &[],
        tool_id: Some("pdf.compress"),
        target_format: Some("pdf"),
        focus: Focus::Workbench,
        presets: &[],
    },
    Landing {
        path: "/merge-pdf",
        title: "Merge PDF",
        alternates: &[],
        tool_id: Some("pdf.merge"),
        target_format: Some("pdf"),
        focus: Focus::Workbench,
        presets: &[],
    },
    Landing {
        path: "/docx-to-pdf",
        title: "DOCX to PDF",
        tool_id: None,
        alternates: &[],
        target_format: Some("pdf"),
        focus: Focus::Convert,
        presets: &[],
    },
    Landing {
        path: "/convert-image",
        title: "Convert image",
        tool_id: None,
        alternates: &[],
        target_format: None,
        focus: Focus::Convert,
        presets: &[],
    },
    Landing {
        path: "/resize-image",
        title: "Resize image",
        alternates: &[],
        tool_id: Some("image.resize"),
        target_format: None,
        focus: Focus::Workbench,
        presets: &[],
    },
    Landing {
        path: "/vectorize",
        title: "Image to SVG",
        alternates: &[],
        tool_id: Some("image.trace"),
        target_format: Some("svg"),
        focus: Focus::Workbench,
        presets: &[],
    },
    Landing {
        path: "/xlsx-to-csv",
        title: "XLSX to CSV",
        tool_id: None,
        alternates: &[],
        target_format: Some("csv"),
        focus: Focus::Convert,
        presets: &[],
    },
    Landing {
        path: "/json-to-yaml",
        title: "JSON to YAML",
        tool_id: None,
        alternates: &[],
        target_format: Some("yaml"),
        focus: Focus::Convert,
        presets: &[],
    },
    Landing {
        path: "/ocr",
        title: "OCR to PDF",
        tool_id: Some("apple.ocr-pdf"),
        alternates: &["ml.ocr"],
        target_format: None,
        focus: Focus::Workbench,
        presets: &[],
    },
    Landing {
        path: "/remove-bg",
        title: "Remove background",
        tool_id: Some("apple.remove-bg"),
        alternates: &["ml.remove-background"],
        target_format: None,
        focus: Focus::Workbench,
        presets: &[],
    },
    Landing {
        path: "/transcribe",
        title: "Transcribe audio",
        tool_id: Some("ml.transcribe"),
        alternates: &[],
        target_format: None,
        focus: Focus::Workbench,
        presets: &[("subtitle", "srt")],
    },
    Landing {
        path: "/probe",
        title: "Probe",
        tool_id: None,
        alternates: &[],
        target_format: None,
        focus: Focus::Probe,
        presets: &[],
    },
    Landing {
        path: "/batch",
        title: "Batch",
        tool_id: None,
        alternates: &[],
        target_format: None,
        focus: Focus::Batch,
        presets: &[],
    },
];

/// Every landing page, in switcher order.
pub fn landings() -> &'static [Landing] {
    LANDINGS
}

/// Resolve `path` to a landing page.
///
/// Accepts a query string, a fragment, a trailing slash, and a path with or
/// without the leading slash. Unknown paths are `None`.
pub fn parse_route(path: &str) -> Option<&'static Landing> {
    let key = normalize(path);
    LANDINGS.iter().find(|landing| landing.path == key)
}

/// The first of the landing's tool and its alternates that `registry` has.
///
/// `None` when the page names no tool, or when this build has none of them.
pub fn resolve_tool(registry: &oxi::Registry, landing: &Landing) -> Option<&'static str> {
    landing
        .tool_id
        .into_iter()
        .chain(landing.alternates.iter().copied())
        .find(|id| registry.get(id).is_some())
}

/// On-device vision / ML pages (`/ocr`, `/remove-bg`, `/transcribe`) whose
/// primary or alternate tool is registered in this build: macOS Apple Vision
/// when present, otherwise the cross-platform `ml.*` tools (Windows, Linux,
/// and macOS builds without `apple`).
pub fn vision_landings(registry: &oxi::Registry) -> Vec<&'static Landing> {
    LANDINGS
        .iter()
        .filter(|landing| matches!(landing.path, "/ocr" | "/remove-bg" | "/transcribe"))
        .filter(|landing| resolve_tool(registry, landing).is_some())
        .collect()
}

/// Point `builder` at the target format the landing page names.
///
/// Probe and batch pages leave an in-progress pipeline alone. A conversion
/// page clears the steps and sets the target format. A tool page also clears
/// the steps and sets the format; the workbench selects the tool's form
/// separately, and the step is added when the user confirms it.
pub fn apply_landing(builder: &mut PipelineBuilder, landing: &Landing) {
    if landing.tool_id.is_none() && landing.target_format.is_none() {
        return;
    }
    builder.steps.clear();
    builder.output = landing.target_format.map(str::to_string);
}

fn normalize(path: &str) -> String {
    let mut path = path.trim();
    if let Some((before, _)) = path.split_once('?') {
        path = before;
    }
    if let Some((before, _)) = path.split_once('#') {
        path = before;
    }
    path = path.trim();
    path = path.trim_end_matches('/');
    if path.is_empty() {
        return "/".to_string();
    }
    if let Some(rest) = path.strip_prefix('/') {
        format!("/{rest}")
    } else {
        format!("/{path}")
    }
}
