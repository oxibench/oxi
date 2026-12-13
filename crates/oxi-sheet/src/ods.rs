//! ODS (OpenDocument spreadsheet) codec over `zip` and `quick-xml`.
//!
//! Repeated rows and cells (`number-rows-repeated`, `number-columns-repeated`)
//! are the classic ODS bomb: a file can declare a million repeated rows in a
//! few bytes. Empty repeats only advance a counter; repeats of a value are
//! materialised only after the cell cap allows them.

use crate::table::{
    CellRef, CellVal, format_datetime_local, get, parse_datetime, sheet_from_cells, sheet_rows,
};
use crate::xlsx::{HeaderOpts, MAX_COLS, MAX_ROWS, column_chars, sanitize_sheet_names};
use crate::xml::{X, XmlReader, attr, escape, escape_into, local};
use crate::zipio::{Package, PackageWriter};
use crate::{check_cells, one_blob, one_table};
use oxi_core::format::ODS;
use oxi_core::ir::{Sheet, Table};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};

/// A sheet name and its sparse `(row, col, value)` cells.
type RawSheet = (String, Vec<(u32, u32, CellVal)>);

pub(crate) const MIMETYPE: &str = "application/vnd.oasis.opendocument.spreadsheet";

struct OdsCell {
    value_type: Option<String>,
    value: Option<String>,
    date: Option<String>,
    boolean: Option<String>,
    string: Option<String>,
    text: String,
    paragraphs: u32,
    /// Depth of the open `<text:p>`, while inside one.
    p_depth: Option<u32>,
    repeat: u64,
    depth: u32,
}

fn repeat_attr(e: &quick_xml::events::BytesStart<'_>, name: &str, what: &str) -> Result<u64> {
    Ok(attr(e, name, what)?
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(1)
        .max(1))
}

fn cell_value(c: &OdsCell) -> CellVal {
    let number = |v: &str| -> Option<CellVal> {
        let v = v.trim();
        if !v.contains(['.', 'e', 'E'])
            && let Ok(i) = v.parse::<i64>()
        {
            return Some(CellVal::Int(i));
        }
        v.parse::<f64>()
            .ok()
            .filter(|f| f.is_finite())
            .map(CellVal::Float)
    };
    let text = || {
        if c.text.is_empty() && c.paragraphs == 0 {
            CellVal::Null
        } else {
            CellVal::Str(c.text.clone())
        }
    };
    match c.value_type.as_deref() {
        Some("float" | "percentage" | "currency") => {
            c.value.as_deref().and_then(number).unwrap_or_else(text)
        }
        Some("date") => c
            .date
            .as_deref()
            .and_then(|d| parse_datetime(d.trim()))
            .map_or_else(text, CellVal::Date),
        Some("boolean") => match c.boolean.as_deref().map(str::trim) {
            Some("true" | "1") => CellVal::Bool(true),
            Some("false" | "0") => CellVal::Bool(false),
            _ => text(),
        },
        Some("string") => c.string.clone().map_or_else(text, CellVal::Str),
        _ => text(),
    }
}

fn bad_size(what: &str) -> OxiError {
    OxiError::corrupt(
        "E-SHEET-CELL-REF",
        format!("{what} places a value outside the 1,048,576 x 16,384 grid"),
    )
}

/// Parse `content.xml` into sheets of sparse cells.
fn parse_content(ctx: &Ctx, text: &str) -> Result<Vec<RawSheet>> {
    let what = "content.xml";
    let mut x = XmlReader::new(ctx, text, what);
    let mut sheets: Vec<RawSheet> = Vec::new();
    let mut total_cells = 0u64;
    let mut in_table = false;
    let mut row: u64 = 0;
    let mut col: u64 = 0;
    let mut row_repeat: u64 = 1;
    let mut row_depth: Option<u32> = None;
    let mut row_cells: Vec<(u32, CellVal)> = Vec::new();
    let mut cell: Option<OdsCell> = None;

    loop {
        let (e, empty) = match x.next()? {
            X::Start(e) => (e, false),
            X::Empty(e) => (e, true),
            X::Text(t) => {
                if let Some(c) = cell.as_mut()
                    && c.p_depth.is_some()
                {
                    ctx.limits
                        .check_decompressed((c.text.len() + t.len()) as u64, u64::MAX)?;
                    c.text.push_str(&t);
                }
                continue;
            }
            X::End => {
                let d = x.depth();
                if let Some(c) = cell.as_mut() {
                    if c.p_depth.is_some_and(|p| d < p) {
                        c.p_depth = None;
                    }
                    if d < c.depth
                        && let Some(c) = cell.take()
                    {
                        place(
                            ctx,
                            &mut row_cells,
                            &mut col,
                            &mut total_cells,
                            cell_value(&c),
                            c.repeat,
                            what,
                        )?;
                    }
                } else if row_depth.is_some_and(|rd| d < rd) {
                    row_depth = None;
                    flush_row(
                        ctx,
                        &mut sheets,
                        &mut row_cells,
                        row,
                        row_repeat,
                        &mut total_cells,
                        what,
                    )?;
                    row = row.saturating_add(row_repeat);
                }
                continue;
            }
            X::Eof => break,
        };
        match local(&e).as_slice() {
            b"table" if cell.is_none() && row_depth.is_none() => {
                let name =
                    attr(&e, "name", what)?.unwrap_or_else(|| format!("Sheet{}", sheets.len() + 1));
                sheets.push((name, Vec::new()));
                ctx.limits.check_pages(sheets.len() as u64)?;
                ctx.check_cancelled()?;
                in_table = true;
                row = 0;
            }
            b"table-row" if in_table && cell.is_none() && row_depth.is_none() => {
                row_repeat = repeat_attr(&e, "number-rows-repeated", what)?;
                col = 0;
                row_cells.clear();
                if empty {
                    row = row.saturating_add(row_repeat);
                } else {
                    row_depth = Some(x.depth());
                }
            }
            b"table-cell" | b"covered-table-cell" if row_depth.is_some() && cell.is_none() => {
                let c = OdsCell {
                    value_type: attr(&e, "value-type", what)?,
                    value: attr(&e, "value", what)?,
                    date: attr(&e, "date-value", what)?,
                    boolean: attr(&e, "boolean-value", what)?,
                    string: attr(&e, "string-value", what)?,
                    text: String::new(),
                    paragraphs: 0,
                    p_depth: None,
                    repeat: repeat_attr(&e, "number-columns-repeated", what)?,
                    depth: x.depth(),
                };
                if empty {
                    place(
                        ctx,
                        &mut row_cells,
                        &mut col,
                        &mut total_cells,
                        cell_value(&c),
                        c.repeat,
                        what,
                    )?;
                } else {
                    cell = Some(c);
                }
            }
            b"p" | b"h" => {
                if let Some(c) = cell.as_mut()
                    && c.p_depth.is_none()
                {
                    if c.paragraphs > 0 {
                        c.text.push('\n');
                    }
                    c.paragraphs += 1;
                    if !empty {
                        c.p_depth = Some(x.depth());
                    }
                }
            }
            b"s" => {
                if let Some(c) = cell.as_mut().filter(|c| c.p_depth.is_some()) {
                    let n = attr(&e, "c", what)?
                        .and_then(|v| v.trim().parse::<u64>().ok())
                        .unwrap_or(1);
                    let len = (c.text.len() as u64).saturating_add(n);
                    ctx.limits.check_decompressed(len, u64::MAX)?;
                    c.text.extend(std::iter::repeat_n(' ', n as usize));
                }
                if !empty {
                    x.skip()?;
                }
            }
            b"tab" | b"line-break" => {
                if let Some(c) = cell.as_mut().filter(|c| c.p_depth.is_some()) {
                    c.text.push(if local(&e) == b"tab" { '\t' } else { '\n' });
                }
                if !empty {
                    x.skip()?;
                }
            }
            b"annotation" if !empty => x.skip()?,
            _ => {}
        }
    }
    Ok(sheets)
}

/// Place a cell value `repeat` times at the current column and advance it.
fn place(
    ctx: &Ctx,
    row_cells: &mut Vec<(u32, CellVal)>,
    col: &mut u64,
    total: &mut u64,
    v: CellVal,
    repeat: u64,
    what: &str,
) -> Result<()> {
    if !matches!(v, CellVal::Null) {
        if col.saturating_add(repeat - 1) >= u64::from(MAX_COLS) {
            return Err(bad_size(what));
        }
        *total = total.saturating_add(repeat);
        check_cells(ctx, *total)?;
        for k in 0..repeat {
            row_cells.push(((*col + k) as u32, v.clone()));
        }
    }
    *col = col.saturating_add(repeat);
    Ok(())
}

fn flush_row(
    ctx: &Ctx,
    sheets: &mut [RawSheet],
    row_cells: &mut Vec<(u32, CellVal)>,
    row: u64,
    repeat: u64,
    total: &mut u64,
    what: &str,
) -> Result<()> {
    let last = row.saturating_add(repeat - 1);
    if row_cells.is_empty() {
        return Ok(());
    }
    if last >= u64::from(MAX_ROWS) {
        return Err(bad_size(what));
    }
    let n = row_cells.len() as u64;
    // The cells were counted once already; count the extra repeats before copying.
    *total = total.saturating_add(n.saturating_mul(repeat - 1));
    check_cells(ctx, *total)?;
    let Some((_, cells)) = sheets.last_mut() else {
        row_cells.clear();
        return Ok(());
    };
    for k in 0..repeat {
        let r = (row + k) as u32;
        if k + 1 == repeat {
            cells.extend(row_cells.drain(..).map(|(c, v)| (r, c, v)));
        } else {
            cells.extend(row_cells.iter().map(|(c, v)| (r, *c, v.clone())));
        }
    }
    Ok(())
}

/// Decode an ODS workbook.
pub(crate) fn decode(ctx: &Ctx, blob: &Blob, header: bool) -> Result<Table> {
    let mut pkg = Package::open(ctx, &blob.data)?;
    if let Some(m) = pkg.read(ctx, "mimetype")?
        && m.trim_ascii() != MIMETYPE.as_bytes()
    {
        return Err(OxiError::corrupt(
            "E-SHEET-ODS",
            format!(
                "the package is `{}`, not an OpenDocument spreadsheet",
                String::from_utf8_lossy(&m)
            ),
        ));
    }
    if pkg.has("META-INF/manifest.xml") && !pkg.has("content.xml") {
        return Err(OxiError::unsupported(
            "E-SHEET-ENCRYPTED",
            "the spreadsheet has no readable content; it may be encrypted",
        ));
    }
    let text = pkg
        .read_text(ctx, "content.xml")?
        .ok_or_else(|| OxiError::corrupt("E-SHEET-ODS", "the package has no content.xml"))?;
    let raw = parse_content(ctx, &text)?;
    drop(text);
    let n = raw.len() as u64;
    let mut sheets = Vec::with_capacity(raw.len());
    for (i, (name, cells)) in raw.into_iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, n, "page");
        sheets.push(sheet_from_cells(ctx, name, cells, header)?);
    }
    Ok(Table { sheets })
}

// ---------------------------------------------------------------- encoding

/// Write text as `<text:p>` paragraphs, keeping runs of spaces, tabs and line breaks.
fn paragraphs(out: &mut String, s: &str) {
    for line in s.split('\n') {
        out.push_str("<text:p>");
        let mut spaces = 0usize;
        let mut at_start = true;
        let flush = |out: &mut String, spaces: &mut usize, at_start: bool| {
            if *spaces == 0 {
                return;
            }
            // ODF collapses whitespace: keep one literal space mid-text, encode the rest.
            let literal = usize::from(!at_start);
            if literal == 1 {
                out.push(' ');
            }
            let rest = *spaces - literal;
            if rest == 1 {
                out.push_str("<text:s/>");
            } else if rest > 1 {
                out.push_str(&format!(r#"<text:s text:c="{rest}"/>"#));
            }
            *spaces = 0;
        };
        for c in line.chars() {
            match c {
                ' ' => spaces += 1,
                '\t' => {
                    flush(out, &mut spaces, at_start);
                    out.push_str("<text:tab/>");
                    at_start = false;
                }
                c => {
                    flush(out, &mut spaces, at_start);
                    at_start = false;
                    let mut buf = [0u8; 4];
                    escape_into(out, c.encode_utf8(&mut buf));
                }
            }
        }
        // Trailing spaces are always encoded so they survive whitespace handling.
        if spaces > 0 {
            if spaces == 1 {
                out.push_str("<text:s/>");
            } else {
                out.push_str(&format!(r#"<text:s text:c="{spaces}"/>"#));
            }
        }
        out.push_str("</text:p>");
    }
}

const NS: &str = concat!(
    r#"xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" "#,
    r#"xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" "#,
    r#"xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" "#,
    r#"xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" "#,
    r#"xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" "#,
    r#"xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" "#,
    r#"office:version="1.3""#
);

/// Encode a table as an ODS workbook.
pub(crate) fn encode(ctx: &Ctx, table: &Table, header: bool) -> Result<Vec<u8>> {
    ctx.limits.check_pages(table.sheets.len() as u64)?;
    let placeholder;
    let sheets: &[Sheet] = if table.sheets.is_empty() {
        placeholder = [Sheet {
            name: "Sheet1".into(),
            columns: Vec::new(),
        }];
        &placeholder
    } else {
        &table.sheets
    };
    let names = sanitize_sheet_names(ctx, sheets);
    let mut c = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<office:document-content {NS}><office:automatic-styles>"#
    );
    c.push_str(concat!(
        r#"<number:date-style style:name="N1"><number:year number:style="long"/><number:text>-</number:text>"#,
        r#"<number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/>"#,
        r#"<number:text> </number:text><number:hours number:style="long"/><number:text>:</number:text>"#,
        r#"<number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/></number:date-style>"#,
        r#"<style:style style:name="ce1" style:family="table-cell" style:data-style-name="N1"/>"#,
        r#"<style:style style:name="ce2" style:family="table-cell"><style:text-properties fo:font-weight="bold"/></style:style>"#,
    ));
    for (i, sheet) in sheets.iter().enumerate() {
        for (j, w) in column_chars(sheet, 1000).into_iter().enumerate() {
            let cm = ((w + 2).clamp(8, 60) as f64) * 0.19;
            c.push_str(&format!(
                r#"<style:style style:name="co{i}_{j}" style:family="table-column"><style:table-column-properties style:column-width="{cm:.2}cm"/></style:style>"#
            ));
        }
    }
    c.push_str("</office:automatic-styles><office:body><office:spreadsheet>");
    let n = sheets.len() as u64;
    for (i, (sheet, name)) in sheets.iter().zip(&names).enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, n, "page");
        let rows = sheet_rows(sheet);
        let ncols = sheet.columns.len();
        if rows + usize::from(header) > MAX_ROWS as usize || ncols > MAX_COLS as usize {
            return Err(OxiError::unsupported(
                "E-SHEET-TOO-LARGE",
                format!(
                    "sheet `{}` is larger than an ODS sheet can hold",
                    sheet.name
                ),
            )
            .with_hint("write CSV or Parquet instead"));
        }
        c.push_str(&format!(r#"<table:table table:name="{}">"#, escape(name)));
        for j in 0..ncols {
            c.push_str(&format!(
                r#"<table:table-column table:style-name="co{i}_{j}"/>"#
            ));
        }
        if header && ncols > 0 {
            c.push_str("<table:table-row>");
            for (col_name, _) in &sheet.columns {
                c.push_str(
                    r#"<table:table-cell table:style-name="ce2" office:value-type="string">"#,
                );
                paragraphs(&mut c, col_name);
                c.push_str("</table:table-cell>");
            }
            c.push_str("</table:table-row>");
        }
        for r in 0..rows {
            c.push_str("<table:table-row>");
            for (_, col) in &sheet.columns {
                match get(col, r) {
                    CellRef::Null => c.push_str("<table:table-cell/>"),
                    CellRef::Bool(b) => c.push_str(&format!(
                        r#"<table:table-cell office:value-type="boolean" office:boolean-value="{b}"><text:p>{}</text:p></table:table-cell>"#,
                        if b { "TRUE" } else { "FALSE" }
                    )),
                    CellRef::Int(v) => c.push_str(&format!(
                        r#"<table:table-cell office:value-type="float" office:value="{v}"><text:p>{v}</text:p></table:table-cell>"#
                    )),
                    CellRef::Float(v) if v.is_finite() => c.push_str(&format!(
                        r#"<table:table-cell office:value-type="float" office:value="{v:?}"><text:p>{v}</text:p></table:table-cell>"#
                    )),
                    CellRef::Float(v) => {
                        c.push_str(r#"<table:table-cell office:value-type="string">"#);
                        paragraphs(&mut c, &v.to_string());
                        c.push_str("</table:table-cell>");
                    }
                    CellRef::Str(s) => {
                        c.push_str(r#"<table:table-cell office:value-type="string">"#);
                        paragraphs(&mut c, s);
                        c.push_str("</table:table-cell>");
                    }
                    CellRef::Date(ms) => {
                        let iso = format_datetime_local(ms);
                        c.push_str(&format!(
                            r#"<table:table-cell table:style-name="ce1" office:value-type="date" office:date-value="{iso}"><text:p>{}</text:p></table:table-cell>"#,
                            iso.replace('T', " ")
                        ));
                    }
                }
            }
            c.push_str("</table:table-row>");
            if r.is_multiple_of(10_000) {
                ctx.check_cancelled()?;
            }
        }
        c.push_str("</table:table>");
    }
    c.push_str("</office:spreadsheet></office:body></office:document-content>");

    let styles = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles {NS}><office:styles/></office:document-styles>"#
    );
    let manifest = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        "\n",
        r#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">"#,
        r#"<manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>"#,
        r#"<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>"#,
        r#"<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>"#,
        r#"</manifest:manifest>"#
    );
    let mut pkg = PackageWriter::new();
    pkg.add("mimetype", MIMETYPE.as_bytes(), true)?;
    pkg.add("META-INF/manifest.xml", manifest.as_bytes(), false)?;
    pkg.add("content.xml", c.as_bytes(), false)?;
    pkg.add("styles.xml", styles.as_bytes(), false)?;
    pkg.finish()
}

// ---------------------------------------------------------------- tools

/// `sheet.decode.ods`
pub(crate) struct DecodeOds;
impl Tool for DecodeOds {
    fn id(&self) -> &'static str {
        "sheet.decode.ods"
    }
    fn summary(&self) -> &'static str {
        "Read every sheet of an OpenDocument spreadsheet (cached formula values)"
    }
    fn signature(&self) -> Signature {
        Signature::decode(ODS, IrKind::Table)
    }
    fn options(&self) -> &'static OptionSchema {
        HeaderOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let header = HeaderOpts::from_options(opts)?.header;
        let blob = one_blob(inputs)?;
        Ok(vec![decode(ctx, &blob, header)?.into()])
    }
}

/// `sheet.encode.ods`
pub(crate) struct EncodeOds;
impl Tool for EncodeOds {
    fn id(&self) -> &'static str {
        "sheet.encode.ods"
    }
    fn summary(&self) -> &'static str {
        "Write every sheet to an OpenDocument spreadsheet"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Table, ODS)
    }
    fn options(&self) -> &'static OptionSchema {
        HeaderOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let header = HeaderOpts::from_options(opts)?.header;
        let table = one_table(inputs)?;
        Ok(vec![Blob::new(encode(ctx, &table, header)?, ODS).into()])
    }
}
