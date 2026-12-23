//! Print settings a caller may set when a sheet is laid out as pages. They are
//! shared by the XLSX layout ([`crate::print`]) and the plain table layout
//! ([`crate::doc`]). `auto` keeps what the file says, or a readable default.

use oxi_core::ir::{Block, Doc, Field, Inline, ParaStyle};
use oxi_core::{OptionSchema, OxiError, Result, ToolOptions};

/// Options of the sheet-to-document tools.
#[derive(ToolOptions, Debug, Clone)]
pub(crate) struct PrintOpts {
    /// Size on paper: auto (as saved in the file, else wide sheets are fitted), actual, fit-width (all columns on one page), fit-page (each sheet on one page) or percent
    #[opt(default = "auto", choices = ["auto", "actual", "fit-width", "fit-page", "percent"])]
    pub scaling: String,
    /// Scale in percent, used with scaling=percent
    #[opt(default = 100, range = 10..=400)]
    pub scale: u32,
    /// Page orientation; auto keeps the file's, else turns wide sheets landscape
    #[opt(default = "auto", choices = ["auto", "portrait", "landscape"])]
    pub orientation: String,
    /// Paper size; auto keeps the file's
    #[opt(default = "auto", choices = ["auto", "a3", "a4", "a5", "letter", "legal", "tabloid"])]
    pub paper: String,
    /// Page margins; auto keeps the file's
    #[opt(default = "auto", choices = ["auto", "none", "narrow", "normal", "wide"])]
    pub margins: String,
    /// Sheets to print, by name or 1-based number, separated by commas; default every visible sheet
    pub sheets: Option<String>,
    /// Column widths: auto (as saved in the file; a column with none is fitted to its contents), file (as saved, else the spreadsheet default) or fit (fit every column to its contents). Only for XLSX.
    #[opt(default = "auto", choices = ["auto", "file", "fit"])]
    pub column_widths: String,
    /// Cell gridlines; auto follows the file (plain tables such as CSV have them)
    #[opt(default = "auto", choices = ["auto", "on", "off"])]
    pub gridlines: String,
    /// Column letters and row numbers
    #[opt(default = "auto", choices = ["auto", "on", "off"])]
    pub headings: String,
    /// Repeat the header row on every page; auto follows the file, else repeats a row that looks like a header
    #[opt(default = "auto", choices = ["auto", "on", "off"])]
    pub repeat_header: String,
    /// Add "page of pages" at the foot of each page, unless the file has its own footer
    pub page_numbers: bool,
}

impl Default for PrintOpts {
    fn default() -> Self {
        let auto = || "auto".to_string();
        Self {
            scaling: auto(),
            scale: 100,
            orientation: auto(),
            paper: auto(),
            margins: auto(),
            sheets: None,
            column_widths: auto(),
            gridlines: auto(),
            headings: auto(),
            repeat_header: auto(),
            page_numbers: false,
        }
    }
}

pub(crate) fn schema() -> &'static OptionSchema {
    <PrintOpts as ToolOptions>::schema()
}

/// Portrait width and height in points of a named paper size.
pub(crate) fn paper_points(name: &str) -> Option<(f32, f32)> {
    Some(match name {
        "a3" => (841.89, 1190.55),
        "a4" => (595.28, 841.89),
        "a5" => (419.53, 595.28),
        "letter" => (612.0, 792.0),
        "legal" => (612.0, 1008.0),
        "tabloid" => (792.0, 1224.0),
        _ => return None,
    })
}

/// A named margin in points, the same on all four sides.
pub(crate) fn margin_points(name: &str) -> Option<f32> {
    Some(match name {
        "none" => 0.0,
        "narrow" => 18.0,
        "normal" => 54.0,
        "wide" => 72.0,
        _ => return None,
    })
}

/// `on`, `off`, or `default` for `auto`.
pub(crate) fn switch(value: &str, default: bool) -> bool {
    match value {
        "on" => true,
        "off" => false,
        _ => default,
    }
}

/// The 0-based sheets named by `spec` (names or 1-based numbers, commas between),
/// in workbook order; `None` when the spec asks for no particular sheet.
pub(crate) fn pick_sheets(spec: Option<&str>, names: &[&str]) -> Result<Option<Vec<usize>>> {
    let Some(spec) = spec.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if spec.eq_ignore_ascii_case("all") {
        return Ok(None);
    }
    let find = |want: &str| {
        names
            .iter()
            .position(|n| n.eq_ignore_ascii_case(want))
            .or_else(|| {
                want.parse::<usize>()
                    .ok()
                    .and_then(|n| n.checked_sub(1))
                    .filter(|n| *n < names.len())
            })
    };
    // A sheet name may itself hold a comma.
    let parts: Vec<&str> = match find(spec) {
        Some(_) => vec![spec],
        None => spec
            .split(',')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect(),
    };
    let mut out = Vec::new();
    for part in parts {
        let i = find(part).ok_or_else(|| {
            let shown: String = part.chars().take(64).collect();
            OxiError::usage("E-SHEET-NO-SHEET", format!("there is no sheet `{shown}`"))
                .with_hint("give sheet names or numbers starting at 1, separated by commas")
        })?;
        out.push(i);
    }
    out.sort_unstable();
    out.dedup();
    if out.is_empty() {
        return Err(OxiError::usage("E-SHEET-NO-SHEET", "no sheet was named"));
    }
    Ok(Some(out))
}

/// Put "page / pages" at the foot of the document, unless it has a footer.
pub(crate) fn add_page_numbers(doc: &mut Doc) {
    if !doc.footer.is_empty() {
        return;
    }
    doc.footer = vec![Block::Para {
        style: ParaStyle {
            align: oxi_core::ir::Align::Center,
            ..ParaStyle::default()
        },
        inlines: vec![
            Inline::Field(Field::PageNumber),
            Inline::plain(" / "),
            Inline::Field(Field::PageCount),
        ],
    }];
}
