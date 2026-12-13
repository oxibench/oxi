//! User tools over tables: merge, split, dedupe, sort, select, clean, schema,
//! stats and head.

use crate::csvio::encode_cp1252;
use crate::infer::infer_column;
use crate::table::{CellRef, CellVal, build_column, format_datetime, get, sheet_rows, take_rows};
use crate::{check_cells, one_table};
use oxi_core::format::FormatId;
use oxi_core::ir::{Column, Data, Sheet, Table};
use oxi_core::{
    Blob, Ctx, IrKind, Kind, OptionSchema, OxiError, Result, Role, Signature, Tool, ToolOptions,
    Value,
};
use std::cmp::Ordering;
use std::collections::HashSet;

fn table_sig() -> Signature {
    Signature::transform(Kind::Ir(IrKind::Table))
}

fn inspect_sig() -> Signature {
    Signature::new(
        Kind::Ir(IrKind::Table),
        Kind::Ir(IrKind::Data),
        Role::Inspect,
    )
}

/// Run `f` on every sheet that has all `needed` columns. Sheets without them are
/// kept unchanged with a warning; if no sheet has them, fail with `E-SHEET-COLUMN`.
pub(crate) fn apply_to_sheets(
    ctx: &Ctx,
    table: Table,
    needed: &[String],
    verb: &str,
    mut f: impl FnMut(&Sheet) -> Result<Sheet>,
) -> Result<Table> {
    let has_all = |s: &Sheet| needed.iter().all(|n| s.columns.iter().any(|(c, _)| c == n));
    if !table.sheets.is_empty() && !table.sheets.iter().any(has_all) {
        let missing: Vec<&str> = needed
            .iter()
            .filter(|n| {
                !table
                    .sheets
                    .iter()
                    .any(|s| s.columns.iter().any(|(c, _)| c == *n))
            })
            .map(String::as_str)
            .collect();
        let available: Vec<&str> = table
            .sheets
            .first()
            .map(|s| s.columns.iter().map(|(n, _)| n.as_str()).collect())
            .unwrap_or_default();
        let what = if missing.is_empty() {
            needed.join(", ")
        } else {
            missing.join(", ")
        };
        return Err(OxiError::usage(
            "E-SHEET-COLUMN",
            format!("no sheet has the column(s) {what}"),
        )
        .with_hint(format!("columns are: {}", available.join(", "))));
    }
    let n = table.sheets.len() as u64;
    let mut sheets = Vec::with_capacity(table.sheets.len());
    for (i, s) in table.sheets.into_iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, n, "page");
        if has_all(&s) {
            sheets.push(f(&s)?);
        } else {
            ctx.warn(
                "W-SHEET-SKIPPED",
                format!(
                    "sheet `{}` lacks the columns {verb} needs and was left unchanged",
                    s.name
                ),
            );
            sheets.push(s);
        }
    }
    Ok(Table { sheets })
}

fn with_rows(sheet: &Sheet, idx: &[usize]) -> Sheet {
    Sheet {
        name: sheet.name.clone(),
        columns: sheet
            .columns
            .iter()
            .map(|(n, c)| (n.clone(), take_rows(c, idx)))
            .collect(),
    }
}

// ---------------------------------------------------------------- merge

#[derive(ToolOptions)]
struct MergeOpts {
    /// append: stack rows, matching columns by name; sheets: keep each input sheet separate
    #[opt(default = "append", choices = ["append", "sheets"])]
    mode: String,
}

/// Unique sheet name: `Name`, then `Name (2)`, `Name (3)`.
fn unique_sheet_name(seen: &mut HashSet<String>, name: &str) -> String {
    let mut candidate = name.to_string();
    let mut n = 2;
    while !seen.insert(candidate.clone()) {
        candidate = format!("{name} ({n})");
        n += 1;
    }
    candidate
}

/// Stack the rows of every sheet, matching columns by name.
pub(crate) fn append_sheets(ctx: &Ctx, sheets: &[&Sheet]) -> Result<Sheet> {
    let mut names: Vec<String> = Vec::new();
    for s in sheets {
        for (n, _) in &s.columns {
            if !names.contains(n) {
                names.push(n.clone());
            }
        }
    }
    let total_rows: usize = sheets.iter().map(|s| sheet_rows(s)).sum();
    check_cells(ctx, (total_rows as u64).saturating_mul(names.len() as u64))?;
    let mut columns = Vec::with_capacity(names.len());
    for name in names {
        let mut cells = Vec::with_capacity(total_rows);
        for s in sheets {
            let rows = sheet_rows(s);
            match s.columns.iter().find(|(n, _)| *n == name) {
                Some((_, c)) => cells.extend((0..rows).map(|r| get(c, r).to_owned_val())),
                None => cells.extend((0..rows).map(|_| CellVal::Null)),
            }
        }
        columns.push((name, build_column(cells)));
        ctx.check_cancelled()?;
    }
    Ok(Sheet {
        name: sheets
            .first()
            .map_or_else(|| "Sheet1".to_string(), |s| s.name.clone()),
        columns,
    })
}

/// `sheet.merge`
pub(crate) struct Merge;
impl Tool for Merge {
    fn id(&self) -> &'static str {
        "sheet.merge"
    }
    fn summary(&self) -> &'static str {
        "Combine tables: append rows by column name, or keep inputs as separate sheets"
    }
    fn signature(&self) -> Signature {
        table_sig().many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        MergeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = MergeOpts::from_options(opts)?;
        let tables = inputs
            .into_iter()
            .map(Value::into_table)
            .collect::<Result<Vec<_>>>()?;
        let all: Vec<&Sheet> = tables.iter().flat_map(|t| t.sheets.iter()).collect();
        ctx.limits.check_pages(all.len() as u64)?;
        let out = if o.mode == "sheets" {
            let mut seen = HashSet::new();
            Table {
                sheets: all
                    .iter()
                    .map(|s| Sheet {
                        name: unique_sheet_name(&mut seen, &s.name),
                        columns: s.columns.clone(),
                    })
                    .collect(),
            }
        } else {
            Table {
                sheets: vec![append_sheets(ctx, &all)?],
            }
        };
        Ok(vec![out.into()])
    }
}

// ---------------------------------------------------------------- split

#[derive(ToolOptions)]
struct SplitOpts {
    /// Format of each output file
    #[opt(default = "xlsx", choices = ["xlsx", "ods", "csv", "tsv", "parquet"])]
    format: String,
}

fn file_stem(name: &str, index: usize) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let s = s.trim().trim_matches('.').to_string();
    if s.is_empty() {
        format!("sheet-{}", index + 1)
    } else {
        s
    }
}

/// `sheet.split`
pub(crate) struct Split;
impl Tool for Split {
    fn id(&self) -> &'static str {
        "sheet.split"
    }
    fn summary(&self) -> &'static str {
        "Write each sheet to its own file, named after the sheet"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Table), Kind::Any, Role::Transform).many_out()
    }
    fn options(&self) -> &'static OptionSchema {
        SplitOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = SplitOpts::from_options(opts)?;
        let format = FormatId::from_id(&o.format).ok_or_else(|| {
            OxiError::usage("E-OPT-CHOICE", format!("unknown format `{}`", o.format))
        })?;
        let table = one_table(inputs)?;
        if table.sheets.is_empty() {
            return Err(OxiError::usage(
                "E-SHEET-NO-SHEET",
                "the table has no sheets to split",
            ));
        }
        let n = table.sheets.len() as u64;
        let mut seen = HashSet::new();
        let mut out = Vec::with_capacity(table.sheets.len());
        for (i, sheet) in table.sheets.into_iter().enumerate() {
            ctx.check_cancelled()?;
            ctx.progress(i as u64, n, "page");
            let stem = unique_sheet_name(&mut seen, &file_stem(&sheet.name, i));
            let one = Table {
                sheets: vec![sheet],
            };
            let blob: Blob = ctx.to_format(one.into(), format)?;
            out.push(blob.named(format!("{stem}.{}", format.extension())).into());
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- dedupe

#[derive(Debug, PartialEq, Eq, Hash)]
enum Key<'a> {
    Null,
    Bool(bool),
    Int(i64),
    Float(u64),
    Str(&'a str),
    Date(i64),
}

fn key(c: CellRef<'_>) -> Key<'_> {
    match c {
        CellRef::Null => Key::Null,
        CellRef::Bool(b) => Key::Bool(b),
        CellRef::Int(i) => Key::Int(i),
        CellRef::Float(f) => Key::Float(if f == 0.0 {
            0
        } else if f.is_nan() {
            u64::MAX
        } else {
            f.to_bits()
        }),
        CellRef::Str(s) => Key::Str(s),
        CellRef::Date(d) => Key::Date(d),
    }
}

#[derive(ToolOptions)]
struct DedupeOpts {
    /// Columns that define a duplicate; empty means all columns
    #[opt(positional)]
    columns: Vec<String>,
    /// Which of the duplicate rows to keep
    #[opt(default = "first", choices = ["first", "last"])]
    keep: String,
}

/// `sheet.dedupe`
pub(crate) struct Dedupe;
impl Tool for Dedupe {
    fn id(&self) -> &'static str {
        "sheet.dedupe"
    }
    fn summary(&self) -> &'static str {
        "Remove duplicate rows, comparing all or chosen columns"
    }
    fn signature(&self) -> Signature {
        table_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        DedupeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = DedupeOpts::from_options(opts)?;
        let cols: Vec<String> = o.columns.into_iter().filter(|c| !c.is_empty()).collect();
        let last = o.keep == "last";
        let table = one_table(inputs)?;
        let out = apply_to_sheets(ctx, table, &cols, "dedupe", |sheet| {
            let keys: Vec<&Column> = if cols.is_empty() {
                sheet.columns.iter().map(|(_, c)| c).collect()
            } else {
                cols.iter()
                    .filter_map(|n| sheet.columns.iter().find(|(c, _)| c == n).map(|(_, c)| c))
                    .collect()
            };
            let rows = sheet_rows(sheet);
            let order: Box<dyn Iterator<Item = usize>> = if last {
                Box::new((0..rows).rev())
            } else {
                Box::new(0..rows)
            };
            let mut seen = HashSet::new();
            let mut keep = Vec::new();
            for r in order {
                let k: Vec<Key<'_>> = keys.iter().map(|c| key(get(c, r))).collect();
                if seen.insert(k) {
                    keep.push(r);
                }
            }
            if last {
                keep.reverse();
            }
            Ok(with_rows(sheet, &keep))
        })?;
        Ok(vec![out.into()])
    }
}

// ---------------------------------------------------------------- sort

#[derive(ToolOptions)]
struct SortOpts {
    /// Sort keys in order: `col`, `col:desc` or `-col`
    #[opt(positional, required)]
    by: Vec<String>,
    /// Where empty cells go
    #[opt(default = "last", choices = ["first", "last"])]
    nulls: String,
}

fn parse_sort_key(raw: &str, sheet_cols: &[String]) -> (String, bool) {
    let raw = raw.trim();
    for suffix in [":desc", " desc", ":DESC", " DESC"] {
        if let Some(c) = raw.strip_suffix(suffix) {
            return (c.trim().to_string(), true);
        }
    }
    for suffix in [":asc", " asc", ":ASC", " ASC"] {
        if let Some(c) = raw.strip_suffix(suffix) {
            return (c.trim().to_string(), false);
        }
    }
    if let Some(c) = raw.strip_prefix('-')
        && !sheet_cols.iter().any(|n| n == raw)
    {
        return (c.to_string(), true);
    }
    (raw.to_string(), false)
}

fn cmp_cells(a: CellRef<'_>, b: CellRef<'_>) -> Ordering {
    match (a, b) {
        (CellRef::Int(x), CellRef::Int(y)) => x.cmp(&y),
        (CellRef::Float(x), CellRef::Float(y)) => x.total_cmp(&y),
        (CellRef::Bool(x), CellRef::Bool(y)) => x.cmp(&y),
        (CellRef::Date(x), CellRef::Date(y)) => x.cmp(&y),
        (CellRef::Str(x), CellRef::Str(y)) => x.cmp(y),
        (x, y) => match (x.as_f64(), y.as_f64()) {
            (Some(p), Some(q)) => p.total_cmp(&q),
            _ => x.display().cmp(&y.display()),
        },
    }
}

/// `sheet.sort`
pub(crate) struct Sort;
impl Tool for Sort {
    fn id(&self) -> &'static str {
        "sheet.sort"
    }
    fn summary(&self) -> &'static str {
        "Sort rows by one or more columns, ascending or descending (stable)"
    }
    fn signature(&self) -> Signature {
        table_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        SortOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = SortOpts::from_options(opts)?;
        let raw: Vec<String> = o.by.into_iter().filter(|c| !c.trim().is_empty()).collect();
        if raw.is_empty() {
            return Err(OxiError::usage(
                "E-OPT-REQUIRED",
                "give at least one column to sort by",
            ));
        }
        let nulls_first = o.nulls == "first";
        let table = one_table(inputs)?;
        let all_cols: Vec<String> = table
            .sheets
            .iter()
            .flat_map(|s| s.columns.iter().map(|(n, _)| n.clone()))
            .collect();
        let keys: Vec<(String, bool)> = raw.iter().map(|k| parse_sort_key(k, &all_cols)).collect();
        let needed: Vec<String> = keys.iter().map(|(c, _)| c.clone()).collect();
        let out = apply_to_sheets(ctx, table, &needed, "sort", |sheet| {
            let cols: Vec<(&Column, bool)> = keys
                .iter()
                .filter_map(|(n, desc)| {
                    sheet
                        .columns
                        .iter()
                        .find(|(c, _)| c == n)
                        .map(|(_, c)| (c, *desc))
                })
                .collect();
            let mut idx: Vec<usize> = (0..sheet_rows(sheet)).collect();
            idx.sort_by(|&a, &b| {
                for (col, desc) in &cols {
                    let (x, y) = (get(col, a), get(col, b));
                    let ord = match (x.is_null(), y.is_null()) {
                        (true, true) => Ordering::Equal,
                        (true, false) if nulls_first => Ordering::Less,
                        (true, false) => Ordering::Greater,
                        (false, true) if nulls_first => Ordering::Greater,
                        (false, true) => Ordering::Less,
                        (false, false) if *desc => cmp_cells(y, x),
                        (false, false) => cmp_cells(x, y),
                    };
                    if ord != Ordering::Equal {
                        return ord;
                    }
                }
                Ordering::Equal
            });
            Ok(with_rows(sheet, &idx))
        })?;
        Ok(vec![out.into()])
    }
}

// ---------------------------------------------------------------- select

#[derive(ToolOptions)]
struct SelectOpts {
    /// Columns to keep, in order; rename with `old:new` or `old as new`
    #[opt(positional, required)]
    columns: Vec<String>,
}

fn parse_select(raw: &str) -> (String, String) {
    let raw = raw.trim();
    if let Some((a, b)) = raw.split_once(" as ").or_else(|| raw.split_once(" AS ")) {
        return (a.trim().to_string(), b.trim().to_string());
    }
    if let Some((a, b)) = raw.split_once(':') {
        return (a.trim().to_string(), b.trim().to_string());
    }
    (raw.to_string(), raw.to_string())
}

/// `sheet.select`
pub(crate) struct Select;
impl Tool for Select {
    fn id(&self) -> &'static str {
        "sheet.select"
    }
    fn summary(&self) -> &'static str {
        "Choose, reorder and rename columns"
    }
    fn signature(&self) -> Signature {
        table_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        SelectOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = SelectOpts::from_options(opts)?;
        let pairs: Vec<(String, String)> = o
            .columns
            .iter()
            .filter(|c| !c.trim().is_empty())
            .map(|c| parse_select(c))
            .collect();
        if pairs.is_empty() {
            return Err(OxiError::usage(
                "E-OPT-REQUIRED",
                "give at least one column to select",
            ));
        }
        let mut out_names = HashSet::new();
        for (_, new) in &pairs {
            if new.is_empty() || !out_names.insert(new.clone()) {
                return Err(OxiError::usage(
                    "E-SHEET-DUP-COLUMN",
                    format!("the output would have an empty or repeated column name `{new}`"),
                ));
            }
        }
        let needed: Vec<String> = pairs.iter().map(|(old, _)| old.clone()).collect();
        let table = one_table(inputs)?;
        let out = apply_to_sheets(ctx, table, &needed, "select", |sheet| {
            Ok(Sheet {
                name: sheet.name.clone(),
                columns: pairs
                    .iter()
                    .filter_map(|(old, new)| {
                        sheet
                            .columns
                            .iter()
                            .find(|(c, _)| c == old)
                            .map(|(_, c)| (new.clone(), c.clone()))
                    })
                    .collect(),
            })
        })?;
        Ok(vec![out.into()])
    }
}

// ---------------------------------------------------------------- clean

#[derive(ToolOptions)]
struct CleanOpts {
    /// Trim leading and trailing whitespace in cells and column names
    #[opt(default = true)]
    trim: bool,
    /// Turn empty text cells into empty (null) cells
    #[opt(default = true)]
    empty_to_null: bool,
    /// Repair UTF-8 text that was mis-decoded as Latin-1 (mojibake) and drop NUL and BOM characters
    #[opt(default = true)]
    fix_encoding: bool,
    /// Turn CR LF and lone CR line endings inside cells into LF
    #[opt(default = true)]
    line_endings: bool,
    /// Re-infer column types of text columns after cleaning
    retype: bool,
}

/// Repair mojibake: text whose characters are all Windows-1252 and whose bytes
/// in that encoding form different, valid UTF-8 (`cafÃ©` becomes `café`).
pub(crate) fn fix_mojibake(s: &str) -> Option<String> {
    if s.is_ascii() {
        return None;
    }
    let bytes: Option<Vec<u8>> = s.chars().map(encode_cp1252).collect();
    let fixed = String::from_utf8(bytes?).ok()?;
    (fixed != s && !fixed.is_ascii()).then_some(fixed)
}

fn clean_text(s: &str, o: &CleanOpts) -> Option<String> {
    let mut t = s.to_string();
    if o.fix_encoding {
        if let Some(f) = fix_mojibake(&t) {
            t = f;
        }
        t.retain(|c| c != '\0' && c != '\u{FEFF}');
    }
    if o.line_endings && t.contains('\r') {
        t = t.replace("\r\n", "\n").replace('\r', "\n");
    }
    if o.trim {
        let trimmed = t.trim();
        if trimmed.len() != t.len() {
            t = trimmed.to_string();
        }
    }
    if o.empty_to_null && t.is_empty() {
        return None;
    }
    Some(t)
}

/// `sheet.clean`
pub(crate) struct Clean;
impl Tool for Clean {
    fn id(&self) -> &'static str {
        "sheet.clean"
    }
    fn summary(&self) -> &'static str {
        "Trim whitespace, turn empty strings into nulls, fix encodings and line endings"
    }
    fn signature(&self) -> Signature {
        table_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        CleanOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = CleanOpts::from_options(opts)?;
        let header_opts = CleanOpts {
            empty_to_null: false,
            ..o_copy(&o)
        };
        let table = one_table(inputs)?;
        let out = apply_to_sheets(ctx, table, &[], "clean", |sheet| {
            let mut names = Vec::with_capacity(sheet.columns.len());
            let mut cols = Vec::with_capacity(sheet.columns.len());
            for (name, col) in &sheet.columns {
                names.push(clean_text(name, &header_opts).unwrap_or_default());
                cols.push(match col {
                    Column::Str(v) => {
                        let cleaned: Vec<Option<String>> = v
                            .iter()
                            .map(|c| c.as_deref().and_then(|s| clean_text(s, &o)))
                            .collect();
                        if o.retype {
                            infer_column(cleaned)
                        } else {
                            Column::Str(cleaned)
                        }
                    }
                    other => other.clone(),
                });
                ctx.check_cancelled()?;
            }
            let names = crate::table::unique_names(names);
            Ok(Sheet {
                name: sheet.name.clone(),
                columns: names.into_iter().zip(cols).collect(),
            })
        })?;
        Ok(vec![out.into()])
    }
}

fn o_copy(o: &CleanOpts) -> CleanOpts {
    CleanOpts {
        trim: o.trim,
        empty_to_null: o.empty_to_null,
        fix_encoding: o.fix_encoding,
        line_endings: o.line_endings,
        retype: o.retype,
    }
}

// ---------------------------------------------------------------- schema and stats

fn obj(fields: Vec<(&str, Data)>) -> Data {
    Data::Object(
        fields
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn null_count(col: &Column) -> usize {
    (0..col.len()).filter(|&r| get(col, r).is_null()).count()
}

/// `sheet.schema`
pub(crate) struct Schema;
impl Tool for Schema {
    fn id(&self) -> &'static str {
        "sheet.schema"
    }
    fn summary(&self) -> &'static str {
        "Report column names, types (and inferred types of text columns) and null counts"
    }
    fn signature(&self) -> Signature {
        inspect_sig()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let table = one_table(inputs)?;
        let mut sheets = Vec::new();
        for s in &table.sheets {
            ctx.check_cancelled()?;
            let columns = s
                .columns
                .iter()
                .map(|(name, col)| {
                    let mut f = vec![
                        ("name", Data::String(name.clone())),
                        ("type", Data::String(col.type_name().into())),
                        ("nulls", Data::Int(null_count(col) as i64)),
                    ];
                    if let Column::Str(v) = col {
                        f.push((
                            "inferred",
                            Data::String(infer_column(v.clone()).type_name().into()),
                        ));
                    }
                    obj(f)
                })
                .collect();
            sheets.push(obj(vec![
                ("name", Data::String(s.name.clone())),
                ("rows", Data::Int(sheet_rows(s) as i64)),
                ("columns", Data::Array(columns)),
            ]));
        }
        Ok(vec![obj(vec![("sheets", Data::Array(sheets))]).into()])
    }
}

fn cell_data(c: CellRef<'_>) -> Data {
    match c {
        CellRef::Null => Data::Null,
        CellRef::Bool(b) => Data::Bool(b),
        CellRef::Int(i) => Data::Int(i),
        CellRef::Float(f) => Data::Float(f),
        CellRef::Str(s) => Data::String(s.to_string()),
        CellRef::Date(d) => Data::String(format_datetime(d)),
    }
}

fn column_stats(col: &Column) -> Data {
    let rows = col.len();
    let mut nulls = 0usize;
    let mut distinct = HashSet::new();
    let mut min: Option<CellRef<'_>> = None;
    let mut max: Option<CellRef<'_>> = None;
    let mut sum = 0.0f64;
    let mut numeric = 0usize;
    for r in 0..rows {
        let c = get(col, r);
        if c.is_null() {
            nulls += 1;
            continue;
        }
        distinct.insert(key(c));
        if min.is_none_or(|m| cmp_cells(c, m) == Ordering::Less) {
            min = Some(c);
        }
        if max.is_none_or(|m| cmp_cells(c, m) == Ordering::Greater) {
            max = Some(c);
        }
        if let Some(f) = c.as_f64() {
            sum += f;
            numeric += 1;
        }
    }
    let mut f = vec![
        ("type", Data::String(col.type_name().into())),
        ("count", Data::Int((rows - nulls) as i64)),
        ("nulls", Data::Int(nulls as i64)),
        ("distinct", Data::Int(distinct.len() as i64)),
        ("min", min.map_or(Data::Null, cell_data)),
        ("max", max.map_or(Data::Null, cell_data)),
    ];
    if matches!(col, Column::Int(_) | Column::Float(_)) {
        f.push(("sum", Data::Float(sum)));
        f.push((
            "mean",
            if numeric > 0 {
                Data::Float(sum / numeric as f64)
            } else {
                Data::Null
            },
        ));
    }
    obj(f)
}

/// `sheet.stats`
pub(crate) struct Stats;
impl Tool for Stats {
    fn id(&self) -> &'static str {
        "sheet.stats"
    }
    fn summary(&self) -> &'static str {
        "Report row counts and per-column min, max, mean and distinct count"
    }
    fn signature(&self) -> Signature {
        inspect_sig()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let table = one_table(inputs)?;
        let mut sheets = Vec::new();
        for s in &table.sheets {
            let mut columns = Vec::new();
            for (name, col) in &s.columns {
                ctx.check_cancelled()?;
                columns.push((name.clone(), column_stats(col)));
            }
            sheets.push(obj(vec![
                ("name", Data::String(s.name.clone())),
                ("rows", Data::Int(sheet_rows(s) as i64)),
                ("columns", Data::Object(columns)),
            ]));
        }
        Ok(vec![obj(vec![("sheets", Data::Array(sheets))]).into()])
    }
}

// ---------------------------------------------------------------- head

#[derive(ToolOptions)]
struct HeadOpts {
    /// Number of rows to keep from the top of each sheet
    #[opt(positional, default = 10, alias = "n")]
    rows: u64,
}

/// `sheet.head`
pub(crate) struct Head;
impl Tool for Head {
    fn id(&self) -> &'static str {
        "sheet.head"
    }
    fn summary(&self) -> &'static str {
        "Keep the first N rows of each sheet"
    }
    fn signature(&self) -> Signature {
        table_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        HeadOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = HeadOpts::from_options(opts)?;
        let table = one_table(inputs)?;
        let out = apply_to_sheets(ctx, table, &[], "head", |sheet| {
            let n = usize::try_from(o.rows)
                .unwrap_or(usize::MAX)
                .min(sheet_rows(sheet));
            let idx: Vec<usize> = (0..n).collect();
            Ok(with_rows(sheet, &idx))
        })?;
        Ok(vec![out.into()])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn mojibake_repair() {
        assert_eq!(fix_mojibake("cafÃ©").as_deref(), Some("café"));
        assert_eq!(fix_mojibake("café"), None);
        assert_eq!(fix_mojibake("plain"), None);
        assert_eq!(fix_mojibake("â‚¬5").as_deref(), Some("€5"));
    }
}
