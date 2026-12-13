//! Prober for XLSX, ODS, CSV, TSV and (with the `parquet` feature) Parquet.
//!
//! Reads structure only: sheet names and, where the file states them, row and
//! column counts; author metadata; macros, external links and embedded objects.
//! Nothing is evaluated or followed.

use crate::csvio::{decode_text, sniff_delimiter};
use crate::ods::MIMETYPE;
use crate::xlsx::{parse_ref, parse_rels, read_workbook, rels_path, resolve_target};
use crate::xml::{X, XmlReader, attr, local};
use crate::zipio::Package;
use oxi_core::format::{CSV, ODS, TSV, XLSX};
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, FormatId, ProbeReport, Prober, Result};
use serde_json::{Map, Value as Json, json};

/// The spreadsheet prober.
pub(crate) struct SheetProber;

#[cfg(feature = "parquet")]
const FORMATS: &[FormatId] = &[XLSX, ODS, CSV, TSV, oxi_core::format::PARQUET];
#[cfg(not(feature = "parquet"))]
const FORMATS: &[FormatId] = &[XLSX, ODS, CSV, TSV];

impl Prober for SheetProber {
    fn formats(&self) -> &'static [FormatId] {
        FORMATS
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let format = match report.format_id() {
            Some(f) => f,
            None => ctx.format_of(blob)?,
        };
        let details = match format {
            XLSX => probe_xlsx(ctx, blob, report)?,
            ODS => probe_ods(ctx, blob, report)?,
            CSV | TSV => probe_delimited(ctx, blob, format == TSV)?,
            #[cfg(feature = "parquet")]
            oxi_core::format::PARQUET => crate::parquet_io::probe(ctx, blob)?,
            _ => return Ok(()),
        };
        report.set_details("sheet", Json::Object(details));
        Ok(())
    }
}

/// Text content of the first elements with the given local names in an XML part.
fn xml_fields(ctx: &Ctx, text: &str, what: &str, names: &[&str]) -> Result<Map<String, Json>> {
    let mut out = Map::new();
    let mut x = XmlReader::new(ctx, text, what);
    let mut current: Option<String> = None;
    let mut buf = String::new();
    loop {
        match x.next()? {
            X::Start(e) => {
                let l = String::from_utf8_lossy(&local(&e)).into_owned();
                if names.contains(&l.as_str()) && !out.contains_key(&l) {
                    current = Some(l);
                    buf.clear();
                }
            }
            X::Text(t) => {
                if current.is_some() {
                    buf.push_str(&t);
                }
            }
            X::End => {
                if let Some(name) = current.take() {
                    let v = buf.trim();
                    if !v.is_empty() {
                        out.insert(name, Json::String(v.to_string()));
                    }
                }
            }
            X::Empty(_) => {}
            X::Eof => break,
        }
    }
    Ok(out)
}

fn probe_xlsx(ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<Map<String, Json>> {
    let mut d = Map::new();
    let mut pkg = match Package::open(ctx, &blob.data) {
        Ok(p) => p,
        Err(e) if e.code == "E-SHEET-ENCRYPTED" => {
            report.flag(flags::ENCRYPTED);
            d.insert("encrypted".into(), Json::Bool(true));
            return Ok(d);
        }
        Err(e) => return Err(e),
    };
    d.insert("encrypted".into(), Json::Bool(false));
    let names: Vec<String> = pkg.names().to_vec();
    let content_types = pkg
        .read_text(ctx, "[Content_Types].xml")?
        .unwrap_or_default();
    let macros = content_types.to_ascii_lowercase().contains("macroenabled")
        || names
            .iter()
            .any(|n| n.to_ascii_lowercase().ends_with("vbaproject.bin"));
    let wb = read_workbook(ctx, &mut pkg)?;

    let mut sheets = Vec::new();
    for (name, path, is_ws) in &wb.sheets {
        let mut s = Map::new();
        s.insert("name".into(), Json::String(name.clone()));
        s.insert(
            "kind".into(),
            Json::String(if *is_ws { "worksheet" } else { "other" }.into()),
        );
        if *is_ws
            && let Some(path) = path
            && let Some(text) = pkg.read_text(ctx, path)?
        {
            let head = text.split("<sheetData").next().unwrap_or_default();
            if let Some(pos) = head.find("<dimension") {
                let r = head
                    .get(pos..)
                    .and_then(|t| t.split_once("ref=\""))
                    .and_then(|(_, t)| t.split_once('"'))
                    .map(|(r, _)| r.to_string());
                if let Some(r) = r {
                    let (a, b) = r.split_once(':').unwrap_or((&r, &r));
                    if let (Some((r0, c0)), Some((r1, c1))) = (parse_ref(a), parse_ref(b)) {
                        s.insert("rows".into(), json!(u64::from(r1.saturating_sub(r0)) + 1));
                        s.insert(
                            "columns".into(),
                            json!(u64::from(c1.saturating_sub(c0)) + 1),
                        );
                    }
                    s.insert("dimension".into(), Json::String(r));
                }
            }
        }
        sheets.push(Json::Object(s));
    }
    d.insert("sheet_count".into(), json!(sheets.len()));
    d.insert("sheets".into(), Json::Array(sheets));
    d.insert("date1904".into(), Json::Bool(wb.date1904));

    if let Some(core) = pkg.read_text(ctx, "docProps/core.xml")? {
        let f = xml_fields(
            ctx,
            &core,
            "docProps/core.xml",
            &["creator", "lastModifiedBy", "title", "created", "modified"],
        )?;
        for (k, key) in [
            ("creator", "author"),
            ("lastModifiedBy", "last_modified_by"),
            ("title", "title"),
            ("created", "created"),
            ("modified", "modified"),
        ] {
            if let Some(v) = f.get(k) {
                d.insert(key.into(), v.clone());
            }
        }
    }
    if let Some(app) = pkg.read_text(ctx, "docProps/app.xml")? {
        let f = xml_fields(ctx, &app, "docProps/app.xml", &["Application"])?;
        if let Some(v) = f.get("Application") {
            d.insert("application".into(), v.clone());
        }
    }

    // External workbook links: never opened, only listed.
    let mut external = Vec::new();
    for rel in &wb.rels {
        if rel.kind.ends_with("/externalLink") && !rel.external {
            let part = resolve_target(&wb.path, &rel.target);
            let rp = rels_path(&part);
            if let Some(t) = pkg.read_text(ctx, &rp)? {
                for r in parse_rels(ctx, &t, &rp)? {
                    if r.external {
                        external.push(Json::String(r.target));
                    }
                }
            } else {
                external.push(Json::String(part));
            }
        }
    }
    for n in &names {
        if n.starts_with("xl/externalLinks/externalLink")
            && n.ends_with(".xml")
            && !wb
                .rels
                .iter()
                .any(|r| resolve_target(&wb.path, &r.target) == *n)
        {
            external.push(Json::String(n.clone()));
        }
    }
    let connections = names.iter().any(|n| n == "xl/connections.xml");
    if !external.is_empty() || connections {
        report.flag(flags::EXTERNAL_REFS);
    }
    d.insert("external_links".into(), Json::Array(external));
    d.insert("data_connections".into(), Json::Bool(connections));

    let embedded: Vec<Json> = names
        .iter()
        .filter(|n| {
            (n.starts_with("xl/embeddings/") || n.starts_with("xl/activeX/")) && !n.ends_with('/')
        })
        .map(|n| Json::String(n.clone()))
        .collect();
    if !embedded.is_empty() {
        report.flag(flags::EMBEDDED_FILES);
    }
    d.insert("embedded_objects".into(), Json::Array(embedded));
    if macros {
        report.flag(flags::MACROS);
    }
    d.insert("macros".into(), Json::Bool(macros));
    Ok(d)
}

fn probe_ods(ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<Map<String, Json>> {
    let mut d = Map::new();
    let mut pkg = Package::open(ctx, &blob.data)?;
    let names: Vec<String> = pkg.names().to_vec();
    if let Some(m) = pkg.read(ctx, "mimetype")? {
        d.insert(
            "mimetype".into(),
            Json::String(String::from_utf8_lossy(&m).trim().to_string()),
        );
        if m.trim_ascii() != MIMETYPE.as_bytes() {
            d.insert("mimetype_mismatch".into(), Json::Bool(true));
        }
    }
    let manifest = pkg
        .read_text(ctx, "META-INF/manifest.xml")?
        .unwrap_or_default();
    let encrypted = manifest.contains("encryption-data");
    if encrypted {
        report.flag(flags::ENCRYPTED);
    }
    d.insert("encrypted".into(), Json::Bool(encrypted));

    let mut sheets = Vec::new();
    let mut external = Vec::new();
    if !encrypted && let Some(content) = pkg.read_text(ctx, "content.xml")? {
        let mut x = XmlReader::new(ctx, &content, "content.xml");
        loop {
            match x.next()? {
                X::Start(e) | X::Empty(e) => match local(&e).as_slice() {
                    b"table" => {
                        let name = attr(&e, "name", "content.xml")?.unwrap_or_default();
                        sheets.push(json!({ "name": name }));
                        ctx.limits.check_pages(sheets.len() as u64)?;
                    }
                    b"table-source" | b"dde-source" | b"cell-range-source" => {
                        let href = attr(&e, "href", "content.xml")?
                            .or(attr(&e, "dde-topic", "content.xml")?)
                            .unwrap_or_default();
                        external.push(Json::String(href));
                    }
                    _ => {}
                },
                X::Eof => break,
                _ => {}
            }
        }
    }
    d.insert("sheet_count".into(), json!(sheets.len()));
    d.insert("sheets".into(), Json::Array(sheets));

    if let Some(meta) = pkg.read_text(ctx, "meta.xml")? {
        let f = xml_fields(
            ctx,
            &meta,
            "meta.xml",
            &[
                "initial-creator",
                "creator",
                "title",
                "creation-date",
                "date",
                "generator",
            ],
        )?;
        for (k, key) in [
            ("initial-creator", "author"),
            ("creator", "last_modified_by"),
            ("title", "title"),
            ("creation-date", "created"),
            ("date", "modified"),
            ("generator", "application"),
        ] {
            if let Some(v) = f.get(k) {
                d.insert(key.into(), v.clone());
            }
        }
    }

    let macros = names
        .iter()
        .any(|n| (n.starts_with("Basic/") || n.starts_with("Scripts/")) && !n.ends_with('/'));
    if macros {
        report.flag(flags::MACROS);
    }
    d.insert("macros".into(), Json::Bool(macros));
    if !external.is_empty() {
        report.flag(flags::EXTERNAL_REFS);
    }
    d.insert("external_links".into(), Json::Array(external));
    let mut embedded: Vec<String> = names
        .iter()
        .filter(|n| n.starts_with("Object ") && !n.ends_with('/'))
        .filter_map(|n| n.split('/').next().map(str::to_string))
        .collect();
    embedded.dedup();
    if !embedded.is_empty() {
        report.flag(flags::EMBEDDED_FILES);
    }
    d.insert(
        "embedded_objects".into(),
        Json::Array(embedded.into_iter().map(Json::String).collect()),
    );
    Ok(d)
}

fn probe_delimited(ctx: &Ctx, blob: &Blob, tsv: bool) -> Result<Map<String, Json>> {
    let mut d = Map::new();
    let (text, encoding) = decode_text(ctx, &blob.data)?;
    let delim = if tsv { b'\t' } else { sniff_delimiter(&text) };
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delim)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());
    let mut records = 0u64;
    let mut max_fields = 0usize;
    let mut header: Vec<Json> = Vec::new();
    let mut record = csv::ByteRecord::new();
    loop {
        match reader.read_byte_record(&mut record) {
            Ok(true) => {
                if records == 0 {
                    header = record
                        .iter()
                        .map(|f| Json::String(String::from_utf8_lossy(f).into_owned()))
                        .collect();
                }
                records += 1;
                max_fields = max_fields.max(record.len());
                if records.is_multiple_of(65_536) {
                    ctx.check_cancelled()?;
                }
            }
            Ok(false) => break,
            Err(e) => {
                return Err(oxi_core::OxiError::corrupt(
                    "E-SHEET-CSV",
                    format!("malformed delimited text: {e}"),
                ));
            }
        }
    }
    d.insert("encoding".into(), Json::String(encoding.into()));
    d.insert(
        "delimiter".into(),
        Json::String(char::from(delim).to_string()),
    );
    d.insert("sheet_count".into(), json!(1));
    d.insert(
        "sheets".into(),
        json!([{
            "name": blob.stem().unwrap_or("Sheet1"),
            "rows": records.saturating_sub(1),
            "columns": max_fields,
        }]),
    );
    d.insert("header".into(), Json::Array(header));
    d.insert("macros".into(), Json::Bool(false));
    Ok(d)
}
