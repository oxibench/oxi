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
    /// Output format id or extension to pre-fill.
    pub target_format: Option<&'static str>,
    /// Which part of the workbench the page emphasises.
    pub focus: Focus,
}

const LANDINGS: &[Landing] = &[
    Landing {
        path: "/",
        title: "Workbench",
        tool_id: None,
        target_format: None,
        focus: Focus::Workbench,
    },
    Landing {
        path: "/compress-pdf",
        title: "Compress PDF",
        tool_id: Some("pdf.compress"),
        target_format: Some("pdf"),
        focus: Focus::Workbench,
    },
    Landing {
        path: "/merge-pdf",
        title: "Merge PDF",
        tool_id: Some("pdf.merge"),
        target_format: Some("pdf"),
        focus: Focus::Workbench,
    },
    Landing {
        path: "/docx-to-pdf",
        title: "DOCX to PDF",
        tool_id: None,
        target_format: Some("pdf"),
        focus: Focus::Convert,
    },
    Landing {
        path: "/convert-image",
        title: "Convert image",
        tool_id: None,
        target_format: None,
        focus: Focus::Convert,
    },
    Landing {
        path: "/resize-image",
        title: "Resize image",
        tool_id: Some("image.resize"),
        target_format: None,
        focus: Focus::Workbench,
    },
    Landing {
        path: "/xlsx-to-csv",
        title: "XLSX to CSV",
        tool_id: None,
        target_format: Some("csv"),
        focus: Focus::Convert,
    },
    Landing {
        path: "/json-to-yaml",
        title: "JSON to YAML",
        tool_id: None,
        target_format: Some("yaml"),
        focus: Focus::Convert,
    },
    Landing {
        path: "/probe",
        title: "Probe",
        tool_id: None,
        target_format: None,
        focus: Focus::Probe,
    },
    Landing {
        path: "/batch",
        title: "Batch",
        tool_id: None,
        target_format: None,
        focus: Focus::Batch,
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
