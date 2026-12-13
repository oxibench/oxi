//! Safe previews.
//!
//! The format id comes from [`oxi::Engine::probe_bytes`]. PDF pages are rendered
//! by running `pdf.render` and encoding PNG through the engine. Spreadsheets are
//! converted to CSV through the engine and then split for display. Images that
//! are already PNG or JPEG become a data URI of those bytes. Other text is a
//! snippet, with JSON, YAML, TOML and XML passed through `data.format` when
//! that tool accepts them. Nothing here parses a container format itself.

use oxi::{CancelToken, Engine, Input, Job, Output, Pipeline, Step};
use std::sync::Arc;

/// How many characters of a text preview to keep.
const MAX_TEXT: usize = 4_000;
/// Inline image ceiling. Larger files are refused with `E-LIMIT-INPUT` rather than inlined.
const MAX_INLINE: usize = 2_000_000;
/// Data rows kept from a table preview.
const MAX_ROWS: usize = 20;
/// Columns kept from a table preview.
const MAX_COLS: usize = 12;

/// A preview the workbench can show without executing the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Preview {
    /// PNG or JPEG bytes as a data URI.
    Image {
        /// MIME type from the probe.
        mime: String,
        /// `data:<mime>;base64,...`
        data_uri: String,
    },
    /// One PDF page rendered to PNG.
    Page {
        /// `data:image/png;base64,...`
        data_uri: String,
    },
    /// A sheet reduced to CSV by the engine.
    Table {
        /// Header cells.
        columns: Vec<String>,
        /// Body rows.
        rows: Vec<Vec<String>>,
    },
    /// A text snippet. File contents are not interpreted as HTML.
    Text {
        /// Display text.
        body: String,
        /// Whether `body` was cut to [`MAX_TEXT`] characters.
        truncated: bool,
    },
}

/// Probe `data` and build a preview. Corrupt or unrecognised input is an error.
pub fn preview(engine: &Engine, data: &[u8], name: Option<&str>) -> oxi::Result<Preview> {
    let report = engine.probe_bytes(data.to_vec(), name)?;
    let format = report.format.as_str();
    match format {
        "pdf" => preview_pdf(engine, data, name),
        "png" | "jpeg" => inline_image(&report.mime, data),
        "gif" | "webp" | "bmp" | "tiff" | "ico" | "qoi" | "avif" | "heic" => {
            let png = convert_to(engine, data, name, &Pipeline::default(), "png")?;
            inline_image("image/png", &png)
        }
        "csv" | "tsv" | "xlsx" | "ods" => preview_table(engine, data, name, format),
        "json" | "ndjson" | "yaml" | "toml" | "xml" => {
            let body = match format_data(engine, data, name) {
                Ok(text) => text,
                Err(_) => lossy_prefix(data),
            };
            Ok(snippet(body, data.len() > MAX_TEXT.saturating_mul(4)))
        }
        "markdown" | "html" | "txt" | "typst" => Ok(snippet(lossy_prefix(data), false)),
        _ => Ok(snippet(lossy_prefix(data), false)),
    }
}

fn preview_pdf(engine: &Engine, data: &[u8], name: Option<&str>) -> oxi::Result<Preview> {
    let mut opts = serde_json::Map::new();
    opts.insert(
        "pages".to_string(),
        serde_json::Value::String("1".to_string()),
    );
    opts.insert("dpi".to_string(), serde_json::Value::from(72_u64));
    let pipeline = Pipeline {
        version: 1,
        steps: vec![Step {
            tool: "pdf.render".to_string(),
            opts,
            ..Step::default()
        }],
        output: Some("png".to_string()),
    };
    let png = convert_to(engine, data, name, &pipeline, "png")?;
    let data_uri = data_uri("image/png", &png)?;
    Ok(Preview::Page { data_uri })
}

fn preview_table(
    engine: &Engine,
    data: &[u8],
    name: Option<&str>,
    format: &str,
) -> oxi::Result<Preview> {
    let csv = if format == "csv" {
        data.to_vec()
    } else {
        convert_to(engine, data, name, &Pipeline::default(), "csv")?
    };
    let text = String::from_utf8_lossy(&csv);
    let (columns, rows) = parse_csv_preview(&text);
    if columns.is_empty() && rows.is_empty() {
        return Err(oxi::OxiError::corrupt(
            "E-UI-PREVIEW",
            "the table preview was empty",
        ));
    }
    Ok(Preview::Table { columns, rows })
}

fn format_data(engine: &Engine, data: &[u8], name: Option<&str>) -> oxi::Result<String> {
    if data.len() > 256 * 1024 {
        return Ok(lossy_prefix(data));
    }
    let pipeline = Pipeline::single("data.format", serde_json::Map::new());
    let bytes = convert_to(engine, data, name, &pipeline, "")?;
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
) -> oxi::Result<Vec<u8>> {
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
    let reporter = Arc::new(oxi::event::CollectReporter::default());
    let summary = engine.run(&job, reporter.clone(), CancelToken::new())?;
    if let Some(failure) = summary.failures.first() {
        return Err(failure.to_error());
    }
    summary
        .outputs
        .into_iter()
        .find_map(|record| record.data)
        .map(|bytes| bytes.to_vec())
        .ok_or_else(|| oxi::OxiError::internal("the preview run produced no bytes"))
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

fn snippet(body: String, force_truncated: bool) -> Preview {
    let count = body.chars().count();
    if count > MAX_TEXT {
        let body = body.chars().take(MAX_TEXT).collect();
        Preview::Text {
            body,
            truncated: true,
        }
    } else {
        Preview::Text {
            body,
            truncated: force_truncated,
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
            .is_some_and(|b| b & 0b1100_0000 == 0b1000_0000)
    {
        cut -= 1;
    }
    let slice = slice.get(..cut).unwrap_or(slice);
    String::from_utf8_lossy(slice).into_owned()
}

fn parse_csv_preview(text: &str) -> (Vec<String>, Vec<Vec<String>>) {
    let text = text
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut lines = text
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.is_empty());
    let Some(header) = lines.next() else {
        return (Vec::new(), Vec::new());
    };
    let columns = limit_cols(split_csv(header));
    let mut rows = Vec::new();
    for line in lines {
        if rows.len() >= MAX_ROWS {
            break;
        }
        rows.push(limit_cols(split_csv(line)));
    }
    (columns, rows)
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

fn base64_encode(data: &[u8]) -> String {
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
