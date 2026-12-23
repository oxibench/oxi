//! Extraction tools: text, images, tables and attachments.

use crate::image::{self, Stored};
use crate::interp;
use crate::layout::{self, Item};
use crate::util::{self, PageRef, get_array, get_dict, load_input, pages, parse_pages, resolve};
use lopdf::{Document, Object, ObjectId};
use oxi_core::format::{JPEG, PDF, PNG, TXT};
use oxi_core::ir::{Column, Sheet, Table};
use oxi_core::{
    Blob, Ctx, FormatId, IrKind, Kind, OxiError, Result, Signature, ToolOptions, Value,
};
use std::collections::BTreeSet;
use std::sync::Arc;

const PDF_KIND: Kind = Kind::Format(PDF);

/// Lay out one page.
pub(crate) fn page_layout(ctx: &Ctx, doc: &Document, page: &PageRef) -> Result<layout::Layout> {
    let scan = interp::scan_page(ctx, doc, page, true)?;
    let (b, _) = util::page_geometry(doc, page);
    Ok(layout::layout(&scan, b[2] - b[0]))
}

// ---------------------------------------------------------------- text

/// Options for `pdf.extract-text`.
#[derive(ToolOptions, Debug)]
pub struct ExtractTextOpts {
    /// Pages to read, such as `1-3,7` (default all)
    #[opt(positional)]
    pages: Option<String>,
    /// Text between pages
    #[opt(default = "\u{c}")]
    page_separator: String,
}

pdf_tool! {
    /// `pdf.extract-text`: plain text in reading order.
    ExtractText {
        id: "pdf.extract-text",
        summary: "Extract text in reading order (columns detected, tables as tab-separated rows)",
        signature: Signature::new(PDF_KIND, Kind::Format(TXT), oxi_core::Role::Transform),
        options: ExtractTextOpts,
        run: extract_text,
        cost: oxi_core::Cost::LOSSY,
    }
}

/// Text of the selected pages.
pub(crate) fn document_text(
    ctx: &Ctx,
    doc: &Document,
    spec: Option<&str>,
    sep: &str,
) -> Result<String> {
    let all = pages(ctx, doc)?;
    let picks = parse_pages(spec, all.len())?;
    let mut parts = Vec::with_capacity(picks.len());
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(p) = all.get(i) else { continue };
        let l = page_layout(ctx, doc, p).map_err(|e| e.at_page(i as u64 + 1))?;
        parts.push(layout::plain_text(&l));
    }
    let mut text = parts.join(&format!("\n{sep}"));
    text.push('\n');
    Ok(text)
}

fn extract_text(ctx: &Ctx, inputs: Vec<Value>, o: ExtractTextOpts) -> Result<Vec<Value>> {
    let (doc, name) = load_input(ctx, inputs)?;
    let text = document_text(ctx, &doc, o.pages.as_deref(), &o.page_separator)?;
    if text.trim().is_empty() {
        ctx.warn(
            "W-PDF-NO-TEXT",
            "no text found; the pages may be scanned images (try pdf.ocr first)",
        );
    }
    let mut blob = Blob::new(text.into_bytes(), TXT);
    if let Some(stem) = name
        .as_deref()
        .map(|n| n.rsplit_once('.').map_or(n, |(s, _)| s))
    {
        blob = blob.named(format!("{stem}.txt"));
    }
    Ok(vec![Value::Bytes(blob)])
}

// ---------------------------------------------------------------- images

/// Options for `pdf.extract-images`.
#[derive(ToolOptions, Debug)]
pub struct ExtractImagesOpts {
    /// Pages to read, such as `1-3,7` (default all)
    #[opt(positional)]
    pages: Option<String>,
    /// Skip images smaller than this many pixels on either side
    #[opt(default = 1, range = 1..=100000)]
    min_size: u32,
}

pdf_tool! {
    /// `pdf.extract-images`: every image as a file.
    ExtractImages {
        id: "pdf.extract-images",
        summary: "Extract images: JPEGs as stored, other images as PNG (or raw pixels without a PNG encoder)",
        signature: Signature::new(PDF_KIND, Kind::Any, oxi_core::Role::Transform).many_out(),
        options: ExtractImagesOpts,
        run: extract_images,
    }
}

fn extract_images(ctx: &Ctx, inputs: Vec<Value>, o: ExtractImagesOpts) -> Result<Vec<Value>> {
    let (doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let mut seen: BTreeSet<ObjectId> = BTreeSet::new();
    let mut out = Vec::new();
    let mut warned_png = false;
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(page) = all.get(i) else { continue };
        let scan = interp::scan_page(ctx, &doc, page, true)?;
        let mut n = 0;
        for placed in scan.images {
            let Some(id) = placed.id else { continue };
            if !seen.insert(id) {
                continue;
            }
            let Some(Object::Stream(stream)) = doc.objects.get(&id) else {
                continue;
            };
            if placed.pixels.0 < o.min_size || placed.pixels.1 < o.min_size {
                continue;
            }
            n += 1;
            let stem = format!("page-{:03}-img-{n:02}", i + 1);
            match image::read_image(ctx, &doc, stream) {
                Ok(Stored::Jpeg(bytes)) => {
                    out.push(Value::Bytes(
                        Blob::new(bytes, JPEG).named(format!("{stem}.jpg")),
                    ));
                }
                Ok(Stored::Pixels(raster)) => {
                    let value = Value::Raster(Arc::new(raster));
                    match ctx.to_format(value.clone(), PNG) {
                        Ok(blob) => out.push(Value::Bytes(blob.named(format!("{stem}.png")))),
                        Err(_) => {
                            if !warned_png {
                                ctx.warn("W-PDF-NO-PNG-ENCODER", "no PNG encoder is registered; images are returned as raw pixels");
                                warned_png = true;
                            }
                            out.push(value);
                        }
                    }
                }
                Err(e) => ctx.warn(
                    "W-PDF-IMAGE-SKIPPED",
                    format!("page {}: an image was skipped: {}", i + 1, e.message),
                ),
            }
        }
    }
    if out.is_empty() {
        ctx.warn("W-PDF-NO-IMAGES", "no extractable images were found");
    }
    Ok(out)
}

// ---------------------------------------------------------------- tables

/// Options for `pdf.extract-tables`.
#[derive(ToolOptions, Debug)]
pub struct ExtractTablesOpts {
    /// Pages to read, such as `1-3,7` (default all)
    #[opt(positional)]
    pages: Option<String>,
    /// Treat the first row of each table as column names
    #[opt(default = true)]
    header: bool,
}

pdf_tool! {
    /// `pdf.extract-tables`: tables found by ruling lines or alignment.
    ExtractTables {
        id: "pdf.extract-tables",
        summary: "Extract tables (from ruling lines, or from column alignment) as one sheet per table",
        signature: Signature::new(PDF_KIND, Kind::Ir(IrKind::Table), oxi_core::Role::Transform),
        options: ExtractTablesOpts,
        run: extract_tables,
        cost: oxi_core::Cost::LOSSY,
    }
}

/// Turn rows of strings into a sheet.
pub(crate) fn sheet(name: String, rows: &[Vec<String>], header: bool) -> Sheet {
    let width = rows.iter().map(Vec::len).max().unwrap_or(0);
    let (names, body): (Vec<String>, &[Vec<String>]) = match rows.split_first() {
        Some((first, rest)) if header => {
            let mut names: Vec<String> = Vec::new();
            for c in 0..width {
                let base = first
                    .get(c)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map_or_else(|| format!("column{}", c + 1), str::to_string);
                let mut candidate = base.clone();
                let mut k = 2;
                while names.contains(&candidate) {
                    candidate = format!("{base}_{k}");
                    k += 1;
                }
                names.push(candidate);
            }
            (names, rest)
        }
        _ => ((1..=width).map(|c| format!("column{c}")).collect(), rows),
    };
    let columns = names
        .into_iter()
        .enumerate()
        .map(|(c, n)| {
            let values = body
                .iter()
                .map(|r| r.get(c).filter(|s| !s.is_empty()).cloned())
                .collect();
            (n, Column::Str(values))
        })
        .collect();
    Sheet { name, columns }
}

fn table_sheets(ctx: &Ctx, doc: &Document, picks: &[usize], header: bool) -> Result<Vec<Sheet>> {
    let all = pages(ctx, doc)?;
    ctx.limits.check_pages(all.len() as u64)?;
    let mut sheets = Vec::new();
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(p) = all.get(i) else { continue };
        let l = page_layout(ctx, doc, p)?;
        let mut n = 0;
        for item in l.items {
            if let Item::Table(t) = item {
                n += 1;
                sheets.push(sheet(format!("page{}-table{n}", i + 1), &t.rows, header));
            }
        }
    }
    Ok(sheets)
}

fn extract_tables(ctx: &Ctx, inputs: Vec<Value>, o: ExtractTablesOpts) -> Result<Vec<Value>> {
    let (doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let sheets = table_sheets(ctx, &doc, &picks, o.header)?;
    if sheets.is_empty() {
        ctx.warn("W-PDF-NO-TABLES", "no tables were found");
    }
    Ok(vec![Value::Table(Arc::new(Table { sheets }))])
}

/// Options for `pdf.decode.table`.
#[derive(oxi_core::ToolOptions, Debug)]
pub struct DecodeTableOpts {
    /// Pages to read, such as `1-3,7` (default all)
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.decode.table`: detected tables as the `Table` IR (planner edge).
    DecodeTable {
        id: "pdf.decode.table",
        summary: "Read tables from a PDF into a sheet (ruling lines or aligned columns)",
        signature: Signature::new(PDF_KIND, Kind::Ir(IrKind::Table), oxi_core::Role::Decode),
        options: DecodeTableOpts,
        run: decode_table,
        cost: oxi_core::Cost::LOSSY,
    }
}

fn decode_table(ctx: &Ctx, inputs: Vec<Value>, opts: DecodeTableOpts) -> Result<Vec<Value>> {
    let (doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = crate::util::parse_pages(opts.pages.as_deref(), all.len())?;
    let sheets = table_sheets(ctx, &doc, &picks, true)?;
    if sheets.is_empty() {
        return Err(
            OxiError::unsupported("E-PDF-NO-TABLES", "no tables were found in this PDF")
                .with_hint("tables are detected from ruling lines or from aligned columns"),
        );
    }
    Ok(vec![Value::Table(Arc::new(Table { sheets }))])
}

// ---------------------------------------------------------------- attachments

pdf_tool! {
    /// `pdf.extract-attachments`: embedded files.
    ExtractAttachments {
        id: "pdf.extract-attachments",
        summary: "Extract embedded files (document attachments and file attachment annotations)",
        signature: Signature::new(PDF_KIND, Kind::Any, oxi_core::Role::Transform).many_out(),
        options: (),
        run: extract_attachments,
    }
}

/// A file specification: `(name, embedded file stream id or object)`.
pub(crate) struct Attachment {
    pub name: String,
    pub data: Vec<u8>,
}

/// Walk the EmbeddedFiles name tree and attachment annotations.
pub(crate) fn attachments(ctx: &Ctx, doc: &Document, load_data: bool) -> Result<Vec<Attachment>> {
    let mut specs: Vec<(Option<String>, &Object)> = Vec::new();
    if let Some(tree) = doc
        .catalog()
        .ok()
        .and_then(|c| get_dict(doc, c, b"Names"))
        .and_then(|n| n.get(b"EmbeddedFiles").ok())
    {
        let mut stack = vec![(tree, 0u32)];
        let mut seen = BTreeSet::new();
        while let Some((node, depth)) = stack.pop() {
            ctx.limits.check_depth(depth)?;
            if let Object::Reference(r) = node
                && !seen.insert(*r)
            {
                continue;
            }
            let Some(d) = util::dict_of(doc, node) else {
                continue;
            };
            if let Some(names) = get_array(doc, d, b"Names") {
                for pair in names.chunks(2) {
                    if let [key, spec] = pair {
                        specs.push((util::text_of(doc, key), spec));
                    }
                }
            }
            if let Some(kids) = get_array(doc, d, b"Kids") {
                ctx.limits
                    .check_entries((specs.len() + kids.len()) as u64)?;
                stack.extend(kids.iter().map(|k| (k, depth + 1)));
            }
        }
    }
    for obj in doc.objects.values() {
        if let Object::Dictionary(d) = obj
            && d.get(b"Subtype").and_then(Object::as_name).ok()
                == Some(b"FileAttachment".as_slice())
            && let Ok(fs) = d.get(b"FS")
        {
            specs.push((None, fs));
        }
    }
    ctx.limits.check_entries(specs.len() as u64)?;
    let mut out = Vec::new();
    let mut seen_streams = BTreeSet::new();
    for (key, spec) in specs {
        let Some(fs) = util::dict_of(doc, spec) else {
            continue;
        };
        let name = [b"UF".as_slice(), b"F", b"DOS", b"Unix"]
            .iter()
            .find_map(|k| fs.get(k).ok().and_then(|o| util::text_of(doc, o)))
            .or(key)
            .unwrap_or_else(|| "attachment".into());
        let Some(ef) = get_dict(doc, fs, b"EF") else {
            continue;
        };
        let Some(raw) = ef.get(b"F").ok().or_else(|| ef.get(b"UF").ok()) else {
            continue;
        };
        if let Object::Reference(r) = raw
            && !seen_streams.insert(*r)
        {
            continue;
        }
        let Some(Object::Stream(s)) = resolve(doc, raw) else {
            continue;
        };
        let data = if load_data {
            util::stream_data(ctx, s)?
        } else {
            Vec::new()
        };
        out.push(Attachment {
            name: safe_name(&name),
            data,
        });
    }
    Ok(out)
}

/// A file name without directories or control characters.
fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let clean: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    if clean.is_empty() {
        "attachment".into()
    } else {
        clean
    }
}

fn extract_attachments(ctx: &Ctx, inputs: Vec<Value>, _: ()) -> Result<Vec<Value>> {
    let (doc, _) = load_input(ctx, inputs)?;
    let found = attachments(ctx, &doc, true)?;
    let mut used = BTreeSet::new();
    let total = found.len();
    let mut out = Vec::new();
    for (k, a) in found.into_iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, total as u64, "entry");
        let mut name = a.name.clone();
        let mut n = 2;
        while !used.insert(name.clone()) {
            name = match a.name.rsplit_once('.') {
                Some((s, e)) => format!("{s}-{n}.{e}"),
                None => format!("{}-{n}", a.name),
            };
            n += 1;
        }
        let format = FormatId::from_file_name(&name);
        let blob = Blob {
            data: a.data.into(),
            format,
            name: Some(name),
        };
        out.push(Value::Bytes(blob));
    }
    if out.is_empty() {
        ctx.warn("W-PDF-NO-ATTACHMENTS", "the PDF has no embedded files");
    }
    Ok(out)
}
