//! Shared helpers for the oxi-sheet integration tests.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::event::{CollectReporter, Event};
use oxi_core::ir::{Column, Sheet, Table};
use oxi_core::{Blob, Ctx, FormatId, OxiError, Registry, Value};
use std::io::{Cursor, Write};
use std::sync::Arc;

pub fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_sheet::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

/// A context whose warnings can be inspected.
pub fn ctx_with_events() -> (Ctx, Arc<CollectReporter>) {
    let mut c = ctx();
    let events = Arc::new(CollectReporter::default());
    c.reporter = events.clone();
    (c, events)
}

pub fn warnings(events: &CollectReporter) -> Vec<String> {
    events
        .take()
        .into_iter()
        .filter_map(|e| match e {
            Event::Warning { code, .. } => Some(code),
            _ => None,
        })
        .collect()
}

pub fn run(
    ctx: &Ctx,
    id: &str,
    inputs: Vec<Value>,
    opts: serde_json::Value,
) -> Result<Vec<Value>, OxiError> {
    let tool = ctx
        .registry
        .get(id)
        .unwrap_or_else(|| panic!("no tool {id}"));
    let opts = tool.options().resolve(opts.as_object().unwrap())?;
    tool.run(ctx, inputs, &opts)
}

pub fn run1(ctx: &Ctx, id: &str, input: Value, opts: serde_json::Value) -> Result<Value, OxiError> {
    let mut out = run(ctx, id, vec![input], opts)?;
    assert_eq!(out.len(), 1, "{id} returned {} values", out.len());
    Ok(out.remove(0))
}

pub fn decode(
    ctx: &Ctx,
    format: FormatId,
    bytes: impl Into<oxi_core::Bytes>,
) -> Result<Table, OxiError> {
    let id = format!("sheet.decode.{}", format.as_str());
    run1(
        ctx,
        &id,
        Blob::new(bytes.into(), format).into(),
        serde_json::json!({}),
    )?
    .into_table()
}

pub fn decode_with(
    ctx: &Ctx,
    format: FormatId,
    bytes: impl Into<oxi_core::Bytes>,
    opts: serde_json::Value,
) -> Result<Table, OxiError> {
    let id = format!("sheet.decode.{}", format.as_str());
    run1(ctx, &id, Blob::new(bytes.into(), format).into(), opts)?.into_table()
}

pub fn encode(ctx: &Ctx, format: FormatId, table: &Table) -> Result<Vec<u8>, OxiError> {
    let id = format!("sheet.encode.{}", format.as_str());
    let blob = run1(ctx, &id, table.clone().into(), serde_json::json!({}))?.into_blob()?;
    assert_eq!(blob.format, Some(format));
    Ok(blob.data.to_vec())
}

pub fn ms(s: &str) -> i64 {
    // Days since epoch via the civil algorithm, mirrored here so tests do not depend on crate internals.
    let (date, time) = s.split_once('T').unwrap_or((s, "00:00:00Z"));
    let p: Vec<i64> = date.split('-').map(|x| x.parse().unwrap()).collect();
    let (y, m, d) = (p[0], p[1], p[2]);
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let t = time.trim_end_matches('Z');
    let (hms, frac) = t.split_once('.').unwrap_or((t, "0"));
    let q: Vec<i64> = hms.split(':').map(|x| x.parse().unwrap()).collect();
    days * 86_400_000 + ((q[0] * 60 + q[1]) * 60 + q[2]) * 1000 + frac.parse::<i64>().unwrap()
}

pub fn s(v: &str) -> Option<String> {
    Some(v.to_string())
}

/// A typed sheet covering every column type, nulls and extreme values.
pub fn people() -> Sheet {
    Sheet {
        name: "People".into(),
        columns: vec![
            (
                "name".into(),
                Column::Str(vec![s("Ada"), s("Bob"), None, s("Dee")]),
            ),
            (
                "age".into(),
                Column::Int(vec![Some(36), None, Some(-5), Some(i64::MAX)]),
            ),
            (
                "score".into(),
                Column::Float(vec![Some(1.5), Some(2.0), Some(-0.001), None]),
            ),
            (
                "active".into(),
                Column::Bool(vec![Some(true), Some(false), None, Some(true)]),
            ),
            (
                "joined".into(),
                Column::DateTime(vec![
                    Some(ms("2024-01-02T03:04:05.006Z")),
                    None,
                    Some(ms("1999-12-31")),
                    Some(0),
                ]),
            ),
        ],
    }
}

/// Text that stresses escaping and whitespace handling.
pub fn notes() -> Sheet {
    Sheet {
        name: "Notes & <More>".into(),
        columns: vec![(
            "text".into(),
            Column::Str(vec![
                s("line1\nline2"),
                None,
                s("  lead and trail  "),
                s("tab\there"),
                s("cr\r\nlf"),
                s("<&>\"'"),
                s("_x0041_ literal"),
                s("emoji \u{1F600} and \u{4E2D}\u{6587}"),
                s("a  b   c"),
                s(""),
                s("last"),
            ]),
        )],
    }
}

pub fn workbook() -> Table {
    Table {
        sheets: vec![people(), notes()],
    }
}

/// Build a ZIP from `(name, bytes)` parts, deflated.
pub fn zip_parts(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in parts {
        w.start_file(
            *name,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

pub const WORKBOOK_RELS_SHARED: &str = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;

pub const ROOT_RELS: &str = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;

pub const WORKBOOK: &str = r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>"#;

pub const STYLES: &str = r#"<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="170" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs></styleSheet>"#;

/// A one-sheet XLSX with the given worksheet and shared strings, plus extra parts.
pub fn xlsx_with(sheet: &str, shared: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
    let mut parts: Vec<(&str, &[u8])> = vec![
        (
            "[Content_Types].xml",
            b"<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"/>",
        ),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", WORKBOOK.as_bytes()),
        (
            "xl/_rels/workbook.xml.rels",
            WORKBOOK_RELS_SHARED.as_bytes(),
        ),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/sharedStrings.xml", shared.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ];
    parts.extend_from_slice(extra);
    zip_parts(&parts)
}

pub fn sheet_xml(rows: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{rows}</sheetData></worksheet>"#
    )
}

pub fn table_of(sheet: Sheet) -> Table {
    Table {
        sheets: vec![sheet],
    }
}

pub fn col<'a>(t: &'a Table, sheet: usize, name: &str) -> &'a Column {
    &t.sheets[sheet]
        .columns
        .iter()
        .find(|(n, _)| n == name)
        .unwrap_or_else(|| panic!("no column {name}"))
        .1
}

pub fn names(t: &Table, sheet: usize) -> Vec<String> {
    t.sheets[sheet]
        .columns
        .iter()
        .map(|(n, _)| n.clone())
        .collect()
}
