//! XLSX (SpreadsheetML) codec, written directly over `zip` and `quick-xml` so
//! every limit is enforced while reading: ZIP budget, XML depth, no DTDs, cell
//! coordinates within Excel's grid, and a cell cap before any dense allocation.
//!
//! Formulas are never evaluated; the cached `<v>` value is read. External
//! workbook links are never opened.

use crate::table::{
    CellRef, CellVal, column_letters, get, ms_to_serial, parse_datetime, serial_to_ms,
    sheet_from_cells, sheet_rows,
};
use crate::xml::{X, XmlReader, attr, escape, escape_into, local};
use crate::zipio::{Package, PackageWriter};
use crate::{check_cells, one_blob, one_table};
use oxi_core::format::XLSX;
use oxi_core::ir::{Column, Sheet, Table};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};
use std::collections::HashMap;

/// Excel's grid: 1,048,576 rows by 16,384 columns.
pub(crate) const MAX_ROWS: u32 = 1 << 20;
pub(crate) const MAX_COLS: u32 = 1 << 14;

// ---------------------------------------------------------------- package parts

/// One relationship from a `.rels` part.
#[derive(Debug, Clone)]
pub(crate) struct Rel {
    pub id: String,
    pub kind: String,
    pub target: String,
    pub external: bool,
}

/// Normalise a ZIP path, resolving `.` and `..`.
fn normalize(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for p in path.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

/// Resolve a relationship target against the directory of its source part.
pub(crate) fn resolve_target(source_part: &str, target: &str) -> String {
    if let Some(abs) = target.strip_prefix('/') {
        return normalize(abs);
    }
    let dir = source_part.rsplit_once('/').map_or("", |(d, _)| d);
    normalize(&format!("{dir}/{target}"))
}

/// The `.rels` part that belongs to a part (`xl/workbook.xml` → `xl/_rels/workbook.xml.rels`).
pub(crate) fn rels_path(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

pub(crate) fn parse_rels(ctx: &Ctx, text: &str, what: &str) -> Result<Vec<Rel>> {
    let mut x = XmlReader::new(ctx, text, what);
    let mut rels = Vec::new();
    loop {
        match x.next()? {
            X::Start(e) | X::Empty(e) if local(&e) == b"Relationship" => {
                rels.push(Rel {
                    id: attr(&e, "Id", what)?.unwrap_or_default(),
                    kind: attr(&e, "Type", what)?.unwrap_or_default(),
                    target: attr(&e, "Target", what)?.unwrap_or_default(),
                    external: attr(&e, "TargetMode", what)?
                        .is_some_and(|m| m.eq_ignore_ascii_case("external")),
                });
            }
            X::Eof => break,
            _ => {}
        }
    }
    Ok(rels)
}

/// What `xl/workbook.xml` declares.
pub(crate) struct Workbook {
    pub path: String,
    /// `(name, part path or None when the relationship is missing, is a worksheet)`.
    pub sheets: Vec<(String, Option<String>, bool)>,
    pub date1904: bool,
    pub rels: Vec<Rel>,
}

/// Locate and parse the workbook part.
pub(crate) fn read_workbook(ctx: &Ctx, pkg: &mut Package) -> Result<Workbook> {
    let mut path = "xl/workbook.xml".to_string();
    if let Some(text) = pkg.read_text(ctx, "_rels/.rels")? {
        for rel in parse_rels(ctx, &text, "_rels/.rels")? {
            if rel.kind.ends_with("/officeDocument") && !rel.external {
                path = resolve_target("", &rel.target);
            }
        }
    }
    let text = pkg.read_text(ctx, &path)?.ok_or_else(|| {
        OxiError::corrupt(
            "E-SHEET-XLSX",
            "the package has no workbook part; it is not an XLSX workbook",
        )
    })?;
    let rels_part = rels_path(&path);
    let rels = match pkg.read_text(ctx, &rels_part)? {
        Some(t) => parse_rels(ctx, &t, &rels_part)?,
        None => Vec::new(),
    };
    let by_id: HashMap<&str, &Rel> = rels.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut sheets = Vec::new();
    let mut date1904 = false;
    let mut x = XmlReader::new(ctx, &text, "xl/workbook.xml");
    loop {
        match x.next()? {
            X::Start(e) | X::Empty(e) => match local(&e).as_slice() {
                b"sheet" => {
                    let name = attr(&e, "name", &path)?.unwrap_or_default();
                    let rel = attr(&e, "id", &path)?.and_then(|id| by_id.get(id.as_str()).copied());
                    let target = rel
                        .filter(|r| !r.external)
                        .map(|r| resolve_target(&path, &r.target));
                    let is_ws = rel.is_some_and(|r| r.kind.ends_with("/worksheet"));
                    sheets.push((name, target, is_ws));
                    ctx.limits.check_pages(sheets.len() as u64)?;
                }
                b"workbookPr" => {
                    date1904 = attr(&e, "date1904", &path)?
                        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                }
                _ => {}
            },
            X::Eof => break,
            _ => {}
        }
    }
    Ok(Workbook {
        path,
        sheets,
        date1904,
        rels,
    })
}

/// Decode the `_xHHHH_` escapes OOXML uses for characters XML cannot hold.
pub(crate) fn ooxml_unescape(s: &str) -> String {
    if !s.contains("_x") {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(pos) = rest.find("_x") {
        out.push_str(rest.get(..pos).unwrap_or_default());
        let after = rest.get(pos..).unwrap_or_default();
        let decoded = after
            .get(2..6)
            .filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()))
            .filter(|_| after.as_bytes().get(6) == Some(&b'_'))
            .and_then(|h| u32::from_str_radix(h, 16).ok())
            .and_then(char::from_u32);
        match decoded {
            Some(c) => {
                out.push(c);
                rest = after.get(7..).unwrap_or_default();
            }
            None => {
                out.push('_');
                rest = after.get(1..).unwrap_or_default();
            }
        }
    }
    out.push_str(rest);
    out
}

/// Encode characters XML cannot hold as `_xHHHH_`, and protect literal `_xHHHH_` text.
fn ooxml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let b = s.as_bytes();
    for (i, c) in s.char_indices() {
        let looks_escaped = c == '_'
            && b.get(i + 1) == Some(&b'x')
            && b.get(i + 2..i + 6)
                .is_some_and(|h| h.iter().all(u8::is_ascii_hexdigit))
            && b.get(i + 6) == Some(&b'_');
        if looks_escaped {
            out.push_str("_x005F_");
        } else if (c < ' ' && !matches!(c, '\t' | '\n' | '\r'))
            || matches!(c, '\u{FFFE}' | '\u{FFFF}')
        {
            out.push_str(&format!("_x{:04X}_", u32::from(c)));
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_shared_strings(ctx: &Ctx, text: &str, what: &str) -> Result<Vec<String>> {
    let mut x = XmlReader::new(ctx, text, what);
    let mut out = Vec::new();
    let mut cur: Option<(String, u32)> = None;
    let mut in_t = false;
    loop {
        match x.next()? {
            X::Start(e) => match local(&e).as_slice() {
                b"si" => cur = Some((String::new(), x.depth())),
                b"rPh" => x.skip()?,
                b"t" if cur.is_some() => in_t = true,
                _ => {}
            },
            X::Empty(e) => {
                if local(&e) == b"si" {
                    out.push(String::new());
                    check_cells(ctx, out.len() as u64)?;
                }
            }
            X::Text(t) => {
                if in_t && let Some((s, _)) = cur.as_mut() {
                    s.push_str(&t);
                }
            }
            X::End => {
                if in_t {
                    in_t = false;
                } else if let Some((s, d)) = cur.take() {
                    if x.depth() < d {
                        out.push(ooxml_unescape(&s));
                        check_cells(ctx, out.len() as u64)?;
                    } else {
                        cur = Some((s, d));
                    }
                }
            }
            X::Eof => break,
        }
    }
    Ok(out)
}

/// Whether a number format code displays a date or time.
fn is_date_format(code: &str) -> bool {
    let mut cleaned = String::new();
    let mut chars = code.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                for d in chars.by_ref() {
                    if d == '"' {
                        break;
                    }
                }
            }
            '[' => {
                let mut inner = String::new();
                for d in chars.by_ref() {
                    if d == ']' {
                        break;
                    }
                    inner.push(d);
                }
                let lower = inner.to_ascii_lowercase();
                if matches!(lower.as_str(), "h" | "hh" | "m" | "mm" | "s" | "ss") {
                    cleaned.push('h');
                }
            }
            '\\' | '_' | '*' => {
                chars.next();
            }
            ';' => break,
            c => cleaned.push(c.to_ascii_lowercase()),
        }
    }
    cleaned.contains(['y', 'm', 'd', 'h', 's'])
}

fn builtin_is_date(id: u32) -> bool {
    matches!(id, 14..=22 | 27..=36 | 45..=47 | 50..=58)
}

/// For each cell style index, whether it formats a date.
fn parse_date_styles(ctx: &Ctx, text: &str, what: &str) -> Result<Vec<bool>> {
    let mut x = XmlReader::new(ctx, text, what);
    let mut custom: HashMap<u32, bool> = HashMap::new();
    let mut xfs = Vec::new();
    let mut in_cell_xfs = false;
    let mut cell_xfs_depth = 0;
    loop {
        match x.next()? {
            X::Start(e) | X::Empty(e) => match local(&e).as_slice() {
                b"numFmt" => {
                    if let (Some(id), Some(code)) =
                        (attr(&e, "numFmtId", what)?, attr(&e, "formatCode", what)?)
                        && let Ok(id) = id.parse()
                    {
                        custom.insert(id, is_date_format(&code));
                    }
                }
                b"cellXfs" => {
                    in_cell_xfs = true;
                    cell_xfs_depth = x.depth();
                }
                b"xf" if in_cell_xfs => {
                    let id: u32 = attr(&e, "numFmtId", what)?
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(0);
                    xfs.push(custom.get(&id).copied().unwrap_or(builtin_is_date(id)));
                    check_cells(ctx, xfs.len() as u64)?;
                }
                _ => {}
            },
            X::End => {
                if in_cell_xfs && x.depth() < cell_xfs_depth {
                    in_cell_xfs = false;
                }
            }
            X::Eof => break,
            X::Text(_) => {}
        }
    }
    Ok(xfs)
}

/// Parse `A1` into 0-based `(row, col)`, within Excel's grid.
pub(crate) fn parse_ref(s: &str) -> Option<(u32, u32)> {
    let letters = s.bytes().take_while(u8::is_ascii_alphabetic).count();
    if letters == 0 || letters > 3 {
        return None;
    }
    let mut col: u32 = 0;
    for b in s.bytes().take(letters) {
        col = col * 26 + u32::from(b.to_ascii_uppercase() - b'A') + 1;
    }
    let row: u32 = s.get(letters..)?.parse().ok()?;
    if row == 0 || row > MAX_ROWS || col > MAX_COLS {
        return None;
    }
    Some((row - 1, col - 1))
}

struct CellCtx {
    row: u32,
    col: u32,
    t: String,
    style: usize,
    v: String,
    has_v: bool,
    has_f: bool,
    inline: String,
    depth: u32,
}

#[derive(PartialEq)]
enum Mode {
    None,
    V,
    T,
}

struct SheetCtx<'a> {
    shared: &'a [String],
    dates: &'a [bool],
    date1904: bool,
    what: &'a str,
}

fn bad_ref(what: &str, r: &str) -> OxiError {
    OxiError::corrupt(
        "E-SHEET-CELL-REF",
        format!("{what} has a cell or row reference `{r}` outside the 1,048,576 x 16,384 grid"),
    )
}

fn finish_cell(ctx: &Ctx, sc: &SheetCtx<'_>, c: CellCtx, warned: &mut bool) -> Result<CellVal> {
    let v = c.v.trim();
    Ok(match c.t.as_str() {
        "s" => {
            let idx: usize = v.parse().map_err(|_| {
                OxiError::corrupt(
                    "E-SHEET-XLSX",
                    format!("{}: bad shared string index `{v}`", sc.what),
                )
            })?;
            CellVal::Str(sc.shared.get(idx).cloned().ok_or_else(|| {
                OxiError::corrupt(
                    "E-SHEET-XLSX",
                    format!("{}: shared string {idx} does not exist", sc.what),
                )
            })?)
        }
        "b" => match v {
            "1" | "true" => CellVal::Bool(true),
            "0" | "false" => CellVal::Bool(false),
            "" => CellVal::Null,
            other => {
                return Err(OxiError::corrupt(
                    "E-SHEET-XLSX",
                    format!("{}: bad boolean `{other}`", sc.what),
                ));
            }
        },
        "str" if c.has_v => CellVal::Str(ooxml_unescape(&c.v)),
        "inlineStr" => CellVal::Str(ooxml_unescape(&c.inline)),
        "e" => {
            if !*warned {
                *warned = true;
                ctx.warn(
                    "W-SHEET-CELL-ERROR",
                    format!(
                        "{}: cells holding errors such as `{v}` were read as empty",
                        sc.what
                    ),
                );
            }
            CellVal::Null
        }
        "d" if !v.is_empty() => {
            parse_datetime(v).map_or_else(|| CellVal::Str(v.into()), CellVal::Date)
        }
        _ if v.is_empty() => {
            if c.has_f && !*warned {
                *warned = true;
                ctx.warn(
                    "W-SHEET-FORMULA-NO-CACHE",
                    format!("{}: formula cells without a cached value were read as empty (formulas are never evaluated)", sc.what),
                );
            }
            CellVal::Null
        }
        _ => {
            let is_date = sc.dates.get(c.style).copied().unwrap_or(false);
            let integral = !v.contains(['.', 'e', 'E']);
            match (integral, v.parse::<i64>(), v.parse::<f64>()) {
                (true, Ok(i), _) if !is_date => CellVal::Int(i),
                (_, _, Ok(f)) if f.is_finite() => {
                    if is_date {
                        serial_to_ms(f, sc.date1904).map_or(CellVal::Float(f), CellVal::Date)
                    } else {
                        CellVal::Float(f)
                    }
                }
                _ => {
                    return Err(OxiError::corrupt(
                        "E-SHEET-XLSX",
                        format!("{}: bad number `{v}`", sc.what),
                    ));
                }
            }
        }
    })
}

fn parse_worksheet(ctx: &Ctx, text: &str, sc: &SheetCtx<'_>) -> Result<Vec<(u32, u32, CellVal)>> {
    let what = sc.what;
    let mut x = XmlReader::new(ctx, text, what);
    let mut cells: Vec<(u32, u32, CellVal)> = Vec::new();
    let mut row: u32 = 0; // 1-based; 0 before the first row
    let mut next_col: u32 = 0;
    let mut cur: Option<CellCtx> = None;
    let mut mode = Mode::None;
    let mut warned = false;
    let push = |cells: &mut Vec<(u32, u32, CellVal)>, r: u32, c: u32, v: CellVal| -> Result<()> {
        if !matches!(v, CellVal::Null) {
            cells.push((r, c, v));
            check_cells(ctx, cells.len() as u64)?;
            if cells.len().is_multiple_of(65_536) {
                ctx.check_cancelled()?;
            }
        }
        Ok(())
    };
    loop {
        let ev = x.next()?;
        let (e, empty) = match ev {
            X::Start(e) => (e, false),
            X::Empty(e) => (e, true),
            X::Text(t) => {
                if let Some(c) = cur.as_mut() {
                    match mode {
                        Mode::V => c.v.push_str(&t),
                        Mode::T => c.inline.push_str(&t),
                        Mode::None => {}
                    }
                }
                continue;
            }
            X::End => {
                if mode != Mode::None {
                    mode = Mode::None;
                } else if cur.as_ref().is_some_and(|c| x.depth() < c.depth)
                    && let Some(c) = cur.take()
                {
                    let (r, col) = (c.row, c.col);
                    let v = finish_cell(ctx, sc, c, &mut warned)?;
                    push(&mut cells, r, col, v)?;
                }
                continue;
            }
            X::Eof => break,
        };
        match local(&e).as_slice() {
            b"row" => {
                row = match attr(&e, "r", what)? {
                    Some(r) => r
                        .trim()
                        .parse::<u32>()
                        .ok()
                        .filter(|n| (1..=MAX_ROWS).contains(n))
                        .ok_or_else(|| bad_ref(what, &r))?,
                    None => row.saturating_add(1),
                };
                if row > MAX_ROWS {
                    return Err(bad_ref(what, &row.to_string()));
                }
                next_col = 0;
            }
            b"c" => {
                let (r, c) = match attr(&e, "r", what)? {
                    Some(rf) => {
                        let (r, c) = parse_ref(rf.trim()).ok_or_else(|| bad_ref(what, &rf))?;
                        (r, c)
                    }
                    None => {
                        if row == 0 || next_col >= MAX_COLS {
                            return Err(bad_ref(what, "(implicit)"));
                        }
                        (row - 1, next_col)
                    }
                };
                next_col = c.saturating_add(1);
                if !empty {
                    cur = Some(CellCtx {
                        row: r,
                        col: c,
                        t: attr(&e, "t", what)?.unwrap_or_default(),
                        style: attr(&e, "s", what)?
                            .and_then(|s| s.trim().parse().ok())
                            .unwrap_or(0),
                        v: String::new(),
                        has_v: false,
                        has_f: false,
                        inline: String::new(),
                        depth: x.depth(),
                    });
                }
            }
            b"v" if !empty => {
                if let Some(c) = cur.as_mut() {
                    c.has_v = true;
                    mode = Mode::V;
                }
            }
            b"f" => {
                if let Some(c) = cur.as_mut() {
                    c.has_f = true;
                }
                if !empty {
                    x.skip()?;
                }
            }
            b"t" if !empty && cur.is_some() => mode = Mode::T,
            b"rPh" if !empty => x.skip()?,
            _ => {}
        }
    }
    Ok(cells)
}

/// Decode an XLSX workbook.
pub(crate) fn decode(ctx: &Ctx, blob: &Blob, header: bool) -> Result<Table> {
    let mut pkg = Package::open(ctx, &blob.data)?;
    let wb = read_workbook(ctx, &mut pkg)?;
    let mut shared = Vec::new();
    let mut dates = Vec::new();
    for rel in &wb.rels {
        if rel.external {
            continue;
        }
        let path = resolve_target(&wb.path, &rel.target);
        if rel.kind.ends_with("/sharedStrings") {
            if let Some(t) = pkg.read_text(ctx, &path)? {
                shared = parse_shared_strings(ctx, &t, &path)?;
            }
        } else if rel.kind.ends_with("/styles")
            && let Some(t) = pkg.read_text(ctx, &path)?
        {
            dates = parse_date_styles(ctx, &t, &path)?;
        }
    }
    let total = wb.sheets.len() as u64;
    let mut sheets = Vec::new();
    let mut cells_total = 0u64;
    for (i, (name, path, is_ws)) in wb.sheets.into_iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, total, "page");
        let Some(path) = path.filter(|_| is_ws) else {
            ctx.warn(
                "W-SHEET-SKIPPED",
                format!("sheet `{name}` is not a worksheet (a chart sheet or a broken link) and was skipped"),
            );
            continue;
        };
        let text = pkg.read_text(ctx, &path)?.ok_or_else(|| {
            OxiError::corrupt(
                "E-SHEET-XLSX",
                format!("worksheet part `{path}` for sheet `{name}` is missing"),
            )
        })?;
        let sc = SheetCtx {
            shared: &shared,
            dates: &dates,
            date1904: wb.date1904,
            what: &path,
        };
        let cells = parse_worksheet(ctx, &text, &sc).map_err(|e| e.at_page(i as u64 + 1))?;
        drop(text);
        let sheet = sheet_from_cells(ctx, name, cells, header)?;
        cells_total = cells_total.saturating_add((sheet_rows(&sheet) * sheet.columns.len()) as u64);
        check_cells(ctx, cells_total)?;
        sheets.push(sheet);
    }
    Ok(Table { sheets })
}

// ---------------------------------------------------------------- encoding

/// Make sheet names valid and unique for spreadsheets: at most 31 characters,
/// none of `[]:*?/\`, not empty, unique ignoring case.
pub(crate) fn sanitize_sheet_names(ctx: &Ctx, sheets: &[Sheet]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(sheets.len());
    for (i, s) in sheets.iter().enumerate() {
        let mut base: String = s
            .name
            .chars()
            .map(|c| {
                if matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\') || c.is_control() {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        base = base.trim_matches('\'').to_string();
        if base.trim().is_empty() {
            base = format!("Sheet{}", i + 1);
        }
        base = base.chars().take(31).collect();
        let mut name = base.clone();
        let mut n = 2;
        while !seen.insert(name.to_lowercase()) {
            let suffix = format!(" ({n})");
            let keep = 31usize.saturating_sub(suffix.chars().count());
            name = base.chars().take(keep).collect::<String>() + &suffix;
            n += 1;
        }
        if name != s.name {
            ctx.warn(
                "W-SHEET-NAME",
                format!("sheet name `{}` was changed to `{name}`", s.name),
            );
        }
        out.push(name);
    }
    out
}

/// Width in characters for each column, from the header and the first rows.
pub(crate) fn column_chars(sheet: &Sheet, sample: usize) -> Vec<usize> {
    let rows = sheet_rows(sheet).min(sample);
    sheet
        .columns
        .iter()
        .map(|(name, col)| {
            let mut w = name.chars().count();
            for r in 0..rows {
                let len = get(col, r)
                    .display()
                    .lines()
                    .map(|l| l.chars().count())
                    .max()
                    .unwrap_or(0);
                w = w.max(len);
            }
            w
        })
        .collect()
}

const S_DATETIME: u32 = 1;
const S_HEADER: u32 = 2;
const S_DATE: u32 = 3;

fn styles_xml() -> &'static str {
    concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        "\n",
        r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#,
        r#"<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\-mm\-dd\ hh:mm:ss"/><numFmt numFmtId="165" formatCode="yyyy\-mm\-dd"/></numFmts>"#,
        r#"<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>"#,
        r#"<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>"#,
        r#"<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>"#,
        r#"<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>"#,
        r#"<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>"#,
        r#"<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>"#,
        r#"<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>"#,
        r#"<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>"#,
        r#"<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>"#,
        r#"</styleSheet>"#
    )
}

struct SharedStrings {
    index: HashMap<String, usize>,
    list: Vec<String>,
    refs: u64,
}

impl SharedStrings {
    fn id(&mut self, s: &str) -> usize {
        self.refs += 1;
        if let Some(&i) = self.index.get(s) {
            return i;
        }
        let i = self.list.len();
        self.list.push(s.to_string());
        self.index.insert(s.to_string(), i);
        i
    }
}

fn worksheet_xml(
    ctx: &Ctx,
    sheet: &Sheet,
    header: bool,
    sst: &mut SharedStrings,
    nan_warned: &mut bool,
) -> Result<String> {
    let rows = sheet_rows(sheet);
    let ncols = sheet.columns.len();
    let total_rows = rows + usize::from(header);
    if total_rows > MAX_ROWS as usize || ncols > MAX_COLS as usize {
        return Err(OxiError::unsupported(
            "E-SHEET-TOO-LARGE",
            format!(
                "sheet `{}` has {rows} rows and {ncols} columns; XLSX holds at most 1,048,576 rows and 16,384 columns",
                sheet.name
            ),
        )
        .with_hint("write CSV or Parquet instead, or split the data"));
    }
    let letters: Vec<String> = (0..ncols).map(column_letters).collect();
    let date_only: Vec<bool> = sheet
        .columns
        .iter()
        .map(|(_, c)| match c {
            Column::DateTime(v) => v.iter().flatten().all(|ms| ms.rem_euclid(86_400_000) == 0),
            _ => false,
        })
        .collect();
    let mut x = String::with_capacity(256 + rows * ncols * 16);
    x.push_str(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#);
    x.push('\n');
    x.push_str(r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#);
    if ncols > 0 && total_rows > 0 {
        let last = letters.last().map_or("A", String::as_str);
        x.push_str(&format!(r#"<dimension ref="A1:{last}{total_rows}"/>"#));
    } else {
        x.push_str(r#"<dimension ref="A1"/>"#);
    }
    if header && ncols > 0 {
        x.push_str(r#"<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>"#);
    }
    x.push_str(r#"<sheetFormatPr defaultRowHeight="15"/>"#);
    if ncols > 0 {
        x.push_str("<cols>");
        for (i, w) in column_chars(sheet, 1000).into_iter().enumerate() {
            let width = (w + 2).clamp(8, 60);
            x.push_str(&format!(
                r#"<col min="{n}" max="{n}" width="{width}" customWidth="1"/>"#,
                n = i + 1
            ));
        }
        x.push_str("</cols>");
    }
    x.push_str("<sheetData>");
    let mut out_row = 0usize;
    if header && ncols > 0 {
        out_row += 1;
        x.push_str(r#"<row r="1">"#);
        for (i, (name, _)) in sheet.columns.iter().enumerate() {
            let id = sst.id(name);
            let l = letters.get(i).map_or("A", String::as_str);
            x.push_str(&format!(
                r#"<c r="{l}1" s="{S_HEADER}" t="s"><v>{id}</v></c>"#
            ));
        }
        x.push_str("</row>");
    }
    for r in 0..rows {
        out_row += 1;
        x.push_str(&format!(r#"<row r="{out_row}">"#));
        for (i, (_, col)) in sheet.columns.iter().enumerate() {
            let l = letters.get(i).map_or("A", String::as_str);
            match get(col, r) {
                CellRef::Null => {}
                CellRef::Bool(b) => {
                    x.push_str(&format!(
                        r#"<c r="{l}{out_row}" t="b"><v>{}</v></c>"#,
                        u8::from(b)
                    ));
                }
                CellRef::Int(n) => x.push_str(&format!(r#"<c r="{l}{out_row}"><v>{n}</v></c>"#)),
                CellRef::Float(f) if f.is_finite() => {
                    x.push_str(&format!(r#"<c r="{l}{out_row}"><v>{f:?}</v></c>"#));
                }
                CellRef::Float(f) => {
                    if !*nan_warned {
                        *nan_warned = true;
                        ctx.warn(
                            "W-SHEET-NAN",
                            format!(
                                "XLSX cannot hold `{f}`; such cells were written as #NUM! errors"
                            ),
                        );
                    }
                    x.push_str(&format!(r#"<c r="{l}{out_row}" t="e"><v>#NUM!</v></c>"#));
                }
                CellRef::Str(s) => {
                    let id = sst.id(s);
                    x.push_str(&format!(r#"<c r="{l}{out_row}" t="s"><v>{id}</v></c>"#));
                }
                CellRef::Date(ms) => {
                    let style = if date_only.get(i).copied().unwrap_or(false) {
                        S_DATE
                    } else {
                        S_DATETIME
                    };
                    let serial = ms_to_serial(ms);
                    x.push_str(&format!(
                        r#"<c r="{l}{out_row}" s="{style}"><v>{serial:?}</v></c>"#
                    ));
                }
            }
        }
        x.push_str("</row>");
        if r.is_multiple_of(10_000) {
            ctx.check_cancelled()?;
        }
    }
    x.push_str("</sheetData></worksheet>");
    Ok(x)
}

/// Encode a table as an XLSX workbook.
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
    let mut sst = SharedStrings {
        index: HashMap::new(),
        list: Vec::new(),
        refs: 0,
    };
    let mut pkg = PackageWriter::new();
    let mut nan_warned = false;
    let n = sheets.len();
    for (i, sheet) in sheets.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, n as u64, "page");
        let xml = worksheet_xml(ctx, sheet, header, &mut sst, &mut nan_warned)?;
        pkg.add(
            &format!("xl/worksheets/sheet{}.xml", i + 1),
            xml.as_bytes(),
            false,
        )?;
    }

    let mut ct = String::from(concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        "\n",
        r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#,
        r#"<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>"#,
        r#"<Default Extension="xml" ContentType="application/xml"/>"#,
        r#"<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>"#,
        r#"<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>"#,
        r#"<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>"#,
    ));
    for i in 1..=n {
        ct.push_str(&format!(r#"<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#));
    }
    ct.push_str("</Types>");

    let root_rels = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        "\n",
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
        r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>"#,
        r#"</Relationships>"#
    );

    let mut wb = String::from(concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        "\n",
        r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
        r#"<bookViews><workbookView/></bookViews><sheets>"#
    ));
    let mut wb_rels = String::from(concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        "\n",
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#
    ));
    for (i, name) in names.iter().enumerate() {
        let k = i + 1;
        wb.push_str(&format!(
            r#"<sheet name="{}" sheetId="{k}" r:id="rId{k}"/>"#,
            escape(name)
        ));
        wb_rels.push_str(&format!(r#"<Relationship Id="rId{k}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{k}.xml"/>"#));
    }
    wb.push_str("</sheets></workbook>");
    wb_rels.push_str(&format!(
        r#"<Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#,
        n + 1
    ));
    wb_rels.push_str(&format!(
        r#"<Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>"#,
        n + 2
    ));
    wb_rels.push_str("</Relationships>");

    let mut ss = format!(
        concat!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
            "\n",
            r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{}" uniqueCount="{}">"#
        ),
        sst.refs,
        sst.list.len()
    );
    for s in &sst.list {
        ss.push_str(r#"<si><t xml:space="preserve">"#);
        escape_into(&mut ss, &ooxml_escape(s));
        ss.push_str("</t></si>");
    }
    ss.push_str("</sst>");

    pkg.add("[Content_Types].xml", ct.as_bytes(), false)?;
    pkg.add("_rels/.rels", root_rels.as_bytes(), false)?;
    pkg.add("xl/workbook.xml", wb.as_bytes(), false)?;
    pkg.add("xl/_rels/workbook.xml.rels", wb_rels.as_bytes(), false)?;
    pkg.add("xl/styles.xml", styles_xml().as_bytes(), false)?;
    pkg.add("xl/sharedStrings.xml", ss.as_bytes(), false)?;
    pkg.finish()
}

// ---------------------------------------------------------------- tools

#[derive(ToolOptions)]
pub(crate) struct HeaderOpts {
    /// The first row holds column names
    #[opt(default = true)]
    pub(crate) header: bool,
}

/// `sheet.decode.xlsx`
pub(crate) struct DecodeXlsx;
impl Tool for DecodeXlsx {
    fn id(&self) -> &'static str {
        "sheet.decode.xlsx"
    }
    fn summary(&self) -> &'static str {
        "Read every sheet of an XLSX workbook (cached formula values, no evaluation)"
    }
    fn signature(&self) -> Signature {
        Signature::decode(XLSX, IrKind::Table)
    }
    fn options(&self) -> &'static OptionSchema {
        HeaderOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = HeaderOpts::from_options(opts)?;
        let blob = one_blob(inputs)?;
        Ok(vec![decode(ctx, &blob, o.header)?.into()])
    }
}

/// `sheet.encode.xlsx`
pub(crate) struct EncodeXlsx;
impl Tool for EncodeXlsx {
    fn id(&self) -> &'static str {
        "sheet.encode.xlsx"
    }
    fn summary(&self) -> &'static str {
        "Write every sheet to an XLSX workbook"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Table, XLSX)
    }
    fn options(&self) -> &'static OptionSchema {
        HeaderOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = HeaderOpts::from_options(opts)?;
        let table = one_table(inputs)?;
        Ok(vec![Blob::new(encode(ctx, &table, o.header)?, XLSX).into()])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn refs_and_formats() {
        assert_eq!(parse_ref("A1"), Some((0, 0)));
        assert_eq!(parse_ref("XFD1048576"), Some((1_048_575, 16_383)));
        assert_eq!(parse_ref("XFE1"), None);
        assert_eq!(parse_ref("A2147483648"), None);
        assert_eq!(parse_ref("A0"), None);
        assert!(is_date_format("yyyy-mm-dd"));
        assert!(is_date_format("[h]:mm"));
        assert!(!is_date_format("0.00"));
        assert!(!is_date_format("[Red]#,##0"));
        assert!(!is_date_format("\"days\" 0"));
        assert_eq!(
            resolve_target("xl/workbook.xml", "worksheets/s.xml"),
            "xl/worksheets/s.xml"
        );
        assert_eq!(resolve_target("xl/workbook.xml", "/xl/s.xml"), "xl/s.xml");
        assert_eq!(resolve_target("xl/workbook.xml", "../x.xml"), "x.xml");
    }

    #[test]
    fn ooxml_escapes_round_trip() {
        for s in ["a\u{1}b", "_x0041_", "plain", "_x12", "tab\there"] {
            assert_eq!(ooxml_unescape(&ooxml_escape(s)), s);
        }
    }
}
