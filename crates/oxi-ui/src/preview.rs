//! Safe previews.
//!
//! The format id comes from [`oxi::Engine::probe_bytes`]. PDF pages, and office
//! files converted to PDF, are rendered with `pdf.render` at [`PREVIEW_DPI`].
//! Spreadsheets become a table via CSV. Images larger than [`MAX_INLINE`] are
//! scaled down with `image.resize` instead of being refused. Archives become a
//! file list from `archive.list`. Nothing here parses a container format itself.

use oxi::{CancelToken, Engine, Event, Input, Job, Output, Pipeline, Reporter, Step};
use std::sync::Arc;

/// How many characters of a text preview to keep.
const MAX_TEXT: usize = 4_000;
/// Inline image ceiling. Larger images are scaled down before they are inlined.
pub const MAX_INLINE: usize = 2_000_000;
/// Page previews are rendered at this resolution.
pub const PREVIEW_DPI: u64 = 144;
/// Widest thumbnail `image.resize` is asked for.
pub const PREVIEW_MAX_WIDTH: u64 = 1_600;
/// Data rows kept from a table preview.
const MAX_ROWS: usize = 20;
/// Columns kept from a table preview.
const MAX_COLS: usize = 12;
/// Pages drawn for one document. Later pages stay available to the engine, not the strip.
pub const MAX_PREVIEW_PAGES: usize = 8;

/// One rendered page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageShot {
    /// 1-based page number.
    pub number: u32,
    /// `data:image/png;base64,...`
    pub data_uri: String,
}

/// One archive entry row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveRow {
    /// Path inside the archive.
    pub path: String,
    /// Uncompressed size in bytes.
    pub size: u64,
    /// Kind and flags (`file`, `encrypted`, ...).
    pub flags: String,
}

/// A preview the workbench can show without executing the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Preview {
    /// PNG or JPEG bytes as a data URI.
    Image {
        /// MIME type from the probe, or `image/png` after a conversion.
        mime: String,
        /// `data:<mime>;base64,...`
        data_uri: String,
    },
    /// PDF pages rendered to PNG. `index` is the page on the canvas.
    Pages {
        /// Rendered pages, in order.
        pages: Vec<PageShot>,
        /// 0-based page shown in the canvas.
        index: usize,
    },
    /// A sheet reduced to CSV by the engine.
    Table {
        /// Header cells.
        columns: Vec<String>,
        /// Body rows, capped for display.
        rows: Vec<Vec<String>>,
        /// Sheet name when the probe recorded one.
        sheet: String,
        /// Data rows in the sheet, including ones the preview did not draw.
        row_count: usize,
    },
    /// A text snippet. File contents are not interpreted as HTML.
    Text {
        /// Display text.
        body: String,
        /// Whether `body` was cut to [`MAX_TEXT`] characters.
        truncated: bool,
        /// Format id the snippet came from (`json`, `txt`, ...).
        kind: String,
    },
    /// Archive entries from `archive.list`.
    Archive {
        /// Entries, capped for display.
        entries: Vec<ArchiveRow>,
    },
}

/// Options passed to `pdf.render` for one preview page.
pub fn preview_page_options(page: u32) -> serde_json::Map<String, serde_json::Value> {
    let mut opts = serde_json::Map::new();
    opts.insert(
        "pages".to_string(),
        serde_json::Value::String(page.to_string()),
    );
    opts.insert("dpi".to_string(), serde_json::Value::from(PREVIEW_DPI));
    opts
}

/// Probe `data` and build a preview. Corrupt or unrecognised input is an error.
pub fn preview(engine: &Engine, data: &[u8], name: Option<&str>) -> oxi::Result<Preview> {
    preview_with(engine, data, name, &CancelToken::new())
}

/// [`preview`] that stops when `cancel` is signalled.
pub fn preview_with(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    cancel: &CancelToken,
) -> oxi::Result<Preview> {
    let report = engine.probe_bytes(data.to_vec(), name)?;
    let format = report.format.as_str();
    match format {
        "pdf" => preview_pdf_pages(engine, data, name, cancel),
        "png" | "jpeg" => preview_raster(engine, data, name, &report.mime, cancel),
        "gif" | "webp" | "bmp" | "tiff" | "ico" | "qoi" | "avif" | "heic" => {
            let png = convert_to(engine, data, name, &Pipeline::default(), "png", cancel)?;
            preview_raster(engine, &png, name, "image/png", cancel)
        }
        "svg" => {
            let png = convert_to(engine, data, name, &Pipeline::default(), "png", cancel)?;
            inline_image("image/png", &png)
        }
        "csv" | "tsv" | "xlsx" | "ods" => preview_table(engine, data, name, format, &report),
        "docx" | "pptx" | "odt" | "odp" | "rtf" | "epub" | "markdown" | "html" | "typst" => {
            preview_document(engine, data, name, format, cancel)
        }
        "json" | "ndjson" | "yaml" | "toml" | "xml" => {
            let body = match format_data(engine, data, name, cancel) {
                Ok(text) => text,
                Err(_) => lossy_prefix(data),
            };
            Ok(snippet(
                body,
                data.len() > MAX_TEXT.saturating_mul(4),
                format,
            ))
        }
        "txt" => Ok(snippet(lossy_prefix(data), false, format)),
        "zip" | "tar" | "7z" | "gz" | "bz2" | "xz" | "zstd" | "tgz" | "tbz2" | "txz" | "tzst"
        | "rar" => preview_archive(engine, data, name, cancel),
        _ if data.starts_with(b"PK") => preview_archive(engine, data, name, cancel),
        _ => Ok(snippet(lossy_prefix(data), false, format)),
    }
}

fn preview_document(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    format: &str,
    cancel: &CancelToken,
) -> oxi::Result<Preview> {
    match convert_to(engine, data, name, &Pipeline::default(), "pdf", cancel) {
        Ok(pdf) => preview_pdf_pages(engine, &pdf, Some("preview.pdf"), cancel),
        Err(_) => text_not_zip(engine, data, name, format, cancel),
    }
}

fn text_not_zip(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    format: &str,
    cancel: &CancelToken,
) -> oxi::Result<Preview> {
    if !data.starts_with(b"PK") && !matches!(format, "docx" | "pptx" | "odt" | "odp" | "epub") {
        return Ok(snippet(lossy_prefix(data), false, format));
    }
    match convert_to(engine, data, name, &Pipeline::default(), "txt", cancel) {
        Ok(text) if !text.starts_with(b"PK") => Ok(snippet(lossy_prefix(&text), false, format)),
        Ok(_) => Err(oxi::OxiError::unsupported(
            "E-UI-PREVIEW",
            "this document could not be previewed as pages or text",
        )),
        Err(err) => Err(err),
    }
}

fn preview_pdf_pages(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    cancel: &CancelToken,
) -> oxi::Result<Preview> {
    let report = engine.probe_bytes(data.to_vec(), name)?;
    let count = page_count(&report).clamp(1, MAX_PREVIEW_PAGES);
    let mut pages = Vec::with_capacity(count);
    for number in 1..=count {
        if cancel.is_cancelled() {
            return Err(oxi::OxiError::cancelled());
        }
        let png = render_page(engine, data, name, number as u32, cancel)?;
        pages.push(PageShot {
            number: number as u32,
            data_uri: data_uri("image/png", &png)?,
        });
    }
    if pages.is_empty() {
        return Err(oxi::OxiError::corrupt(
            "E-UI-PREVIEW",
            "the document has no pages to draw",
        ));
    }
    Ok(Preview::Pages { pages, index: 0 })
}

fn render_page(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    page: u32,
    cancel: &CancelToken,
) -> oxi::Result<Vec<u8>> {
    let pipeline = Pipeline {
        version: 1,
        steps: vec![Step {
            tool: "pdf.render".to_string(),
            opts: preview_page_options(page),
            ..Step::default()
        }],
        output: Some("png".to_string()),
    };
    convert_to(engine, data, name, &pipeline, "png", cancel)
}

fn page_count(report: &oxi::ProbeReport) -> usize {
    for value in report.details.values() {
        if let Some(pages) = value.get("pages").and_then(serde_json::Value::as_u64) {
            return pages.max(1) as usize;
        }
    }
    1
}

fn preview_raster(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    mime: &str,
    cancel: &CancelToken,
) -> oxi::Result<Preview> {
    if data.len() <= MAX_INLINE {
        return inline_image(mime, data);
    }
    let widths = [PREVIEW_MAX_WIDTH, 800, 400];
    let mut last_err = None;
    for width in widths {
        match downscale(engine, data, name, width, cancel) {
            Ok(bytes) if bytes.len() <= MAX_INLINE => {
                let mime = if bytes.starts_with(b"\x89PNG") {
                    "image/png"
                } else {
                    "image/jpeg"
                };
                return inline_image(mime, &bytes);
            }
            Ok(_) => {}
            Err(err) => last_err = Some(err),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        oxi::OxiError::limit(
            "input",
            "the image is too large to preview even after scaling",
        )
    }))
}

fn downscale(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    width: u64,
    cancel: &CancelToken,
) -> oxi::Result<Vec<u8>> {
    let mut opts = serde_json::Map::new();
    opts.insert("width".to_string(), serde_json::Value::from(width));
    opts.insert(
        "fit".to_string(),
        serde_json::Value::String("contain".to_string()),
    );
    opts.insert("no_upscale".to_string(), serde_json::Value::Bool(true));
    let pipeline = Pipeline::single("image.resize", opts);
    convert_to(engine, data, name, &pipeline, "jpeg", cancel)
}

fn preview_table(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    format: &str,
    report: &oxi::ProbeReport,
) -> oxi::Result<Preview> {
    let csv = if format == "csv" || format == "tsv" {
        data.to_vec()
    } else {
        convert_to(
            engine,
            data,
            name,
            &Pipeline::default(),
            "csv",
            &CancelToken::new(),
        )?
    };
    let text = String::from_utf8_lossy(&csv);
    let (columns, rows, row_count) = parse_csv_preview(&text);
    if columns.is_empty() && rows.is_empty() {
        return Err(oxi::OxiError::corrupt(
            "E-UI-PREVIEW",
            "the table preview was empty",
        ));
    }
    Ok(Preview::Table {
        columns,
        rows,
        sheet: sheet_label(report),
        row_count,
    })
}

fn sheet_label(report: &oxi::ProbeReport) -> String {
    for value in report.details.values() {
        if let Some(name) = value.get("sheet").and_then(serde_json::Value::as_str)
            && !name.is_empty()
        {
            return name.to_string();
        }
        if let Some(sheets) = value.get("sheets").and_then(serde_json::Value::as_array)
            && let Some(name) = sheets
                .first()
                .and_then(|sheet| sheet.get("name"))
                .and_then(serde_json::Value::as_str)
            && !name.is_empty()
        {
            return name.to_string();
        }
    }
    "Sheet".to_string()
}

fn preview_archive(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    cancel: &CancelToken,
) -> oxi::Result<Preview> {
    let value = run_inspect(engine, data, name, "archive.list", cancel)?;
    let Some(list) = value.get("entries").and_then(serde_json::Value::as_array) else {
        return Err(oxi::OxiError::corrupt(
            "E-UI-PREVIEW",
            "the archive listing had no entries",
        ));
    };
    let mut entries = Vec::new();
    for item in list.iter().take(200) {
        let path = item
            .get("path")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let size = item
            .get("size")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0);
        let kind = item
            .get("kind")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("file");
        let encrypted = item
            .get("encrypted")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        let mut flags = kind.to_string();
        if encrypted {
            if !flags.is_empty() {
                flags.push_str(", ");
            }
            flags.push_str("encrypted");
        }
        entries.push(ArchiveRow { path, size, flags });
    }
    if entries.is_empty() {
        return Err(oxi::OxiError::corrupt(
            "E-UI-PREVIEW",
            "the archive listing was empty",
        ));
    }
    Ok(Preview::Archive { entries })
}

fn format_data(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    cancel: &CancelToken,
) -> oxi::Result<String> {
    if data.len() > 256 * 1024 {
        return Ok(lossy_prefix(data));
    }
    let pipeline = Pipeline::single("data.format", serde_json::Map::new());
    let bytes = convert_to(engine, data, name, &pipeline, "", cancel)?;
    Ok(lossy_prefix(&bytes))
}

fn inline_image(mime: &str, data: &[u8]) -> oxi::Result<Preview> {
    let data_uri = data_uri(mime, data)?;
    Ok(Preview::Image {
        mime: mime.to_string(),
        data_uri,
    })
}

fn convert_to(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    pipeline: &Pipeline,
    format: &str,
    cancel: &CancelToken,
) -> oxi::Result<Vec<u8>> {
    let outputs = run_outputs(engine, data, name, pipeline, format, cancel)?;
    outputs
        .into_iter()
        .next()
        .ok_or_else(|| oxi::OxiError::internal("the preview run produced no bytes"))
}

fn run_outputs(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    pipeline: &Pipeline,
    format: &str,
    cancel: &CancelToken,
) -> oxi::Result<Vec<Vec<u8>>> {
    let job = Job {
        inputs: vec![Input::bytes(data.to_vec(), name)],
        pipeline: pipeline.clone(),
        output: Output::Memory,
        format: if format.is_empty() {
            None
        } else {
            Some(format.to_string())
        },
        ..Job::default()
    };
    let reporter = Arc::new(Quiet);
    let summary = engine.run(&job, reporter, cancel.clone())?;
    if cancel.is_cancelled() {
        return Err(oxi::OxiError::cancelled());
    }
    if let Some(failure) = summary.failures.first() {
        return Err(failure.to_error());
    }
    Ok(summary
        .outputs
        .into_iter()
        .filter_map(|record| record.data.map(|bytes| bytes.to_vec()))
        .collect())
}

fn run_inspect(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    tool: &str,
    cancel: &CancelToken,
) -> oxi::Result<serde_json::Value> {
    let pipeline = Pipeline::single(tool, serde_json::Map::new());
    let job = Job {
        inputs: vec![Input::bytes(data.to_vec(), name)],
        pipeline,
        output: Output::Memory,
        ..Job::default()
    };
    let summary = engine.run(&job, Arc::new(Quiet), cancel.clone())?;
    if let Some(failure) = summary.failures.first() {
        return Err(failure.to_error());
    }
    summary
        .inspect
        .into_iter()
        .next()
        .map(|record| record.result)
        .ok_or_else(|| oxi::OxiError::internal("the inspect tool returned no result"))
}

struct Quiet;

impl Reporter for Quiet {
    fn emit(&self, event: Event) {
        let _ = event;
    }
}

fn data_uri(mime: &str, data: &[u8]) -> oxi::Result<String> {
    if data.len() > MAX_INLINE {
        return Err(oxi::OxiError::limit(
            "input",
            format!(
                "preview is {} bytes; inline previews stop at {MAX_INLINE}",
                data.len()
            ),
        ));
    }
    Ok(format!("data:{mime};base64,{}", base64_encode(data)))
}

fn snippet(body: String, force_truncated: bool, kind: &str) -> Preview {
    let count = body.chars().count();
    if count > MAX_TEXT {
        let body = body.chars().take(MAX_TEXT).collect();
        Preview::Text {
            body,
            truncated: true,
            kind: kind.to_string(),
        }
    } else {
        Preview::Text {
            body,
            truncated: force_truncated,
            kind: kind.to_string(),
        }
    }
}

fn lossy_prefix(data: &[u8]) -> String {
    let cap = MAX_TEXT.saturating_mul(4);
    let end = data.len().min(cap);
    let slice = data.get(..end).unwrap_or(data);
    let mut cut = slice.len();
    while cut > 0
        && slice
            .get(cut - 1)
            .is_some_and(|byte| byte & 0b1100_0000 == 0b1000_0000)
    {
        cut -= 1;
    }
    let slice = slice.get(..cut).unwrap_or(slice);
    String::from_utf8_lossy(slice).into_owned()
}

fn parse_csv_preview(text: &str) -> (Vec<String>, Vec<Vec<String>>, usize) {
    let text = text
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut lines = text
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.is_empty());
    let Some(header) = lines.next() else {
        return (Vec::new(), Vec::new(), 0);
    };
    let columns = limit_cols(split_csv(header));
    let mut rows = Vec::new();
    let mut row_count = 0usize;
    for line in lines {
        row_count = row_count.saturating_add(1);
        if rows.len() >= MAX_ROWS {
            continue;
        }
        rows.push(limit_cols(split_csv(line)));
    }
    (columns, rows, row_count)
}

fn limit_cols(mut cells: Vec<String>) -> Vec<String> {
    if cells.len() > MAX_COLS {
        cells.truncate(MAX_COLS);
    }
    for cell in &mut cells {
        if cell.chars().count() > 200 {
            *cell = cell.chars().take(200).collect();
        }
    }
    cells
}

fn split_csv(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cur.push('"');
                    let _ = chars.next();
                } else {
                    quoted = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' && cur.is_empty() {
            quoted = true;
        } else if c == ',' {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
    }
    out.push(cur);
    out
}

pub(crate) fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let (a, b, c, pad) = match *chunk {
            [a, b, c] => (a, b, c, 0),
            [a, b] => (a, b, 0, 1),
            [a] => (a, 0, 0, 2),
            _ => continue,
        };
        let n = (u32::from(a) << 16) | (u32::from(b) << 8) | u32::from(c);
        let i0 = ((n >> 18) & 63) as usize;
        let i1 = ((n >> 12) & 63) as usize;
        let i2 = ((n >> 6) & 63) as usize;
        let i3 = (n & 63) as usize;
        let ch = |i: usize| char::from(*TABLE.get(i).unwrap_or(&b'A'));
        out.push(ch(i0));
        out.push(ch(i1));
        if pad == 2 {
            out.push('=');
            out.push('=');
        } else if pad == 1 {
            out.push(ch(i2));
            out.push('=');
        } else {
            out.push(ch(i2));
            out.push(ch(i3));
        }
    }
    out
}
