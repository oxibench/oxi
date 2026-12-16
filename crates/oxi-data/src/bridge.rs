//! Bridges between the spreadsheet family's `Table` IR and `Data`.
//!
//! - `data.convert.table-data`: one sheet becomes an array of row objects
//!   (column name to cell); several sheets become an object keyed by sheet
//!   name. Empty cells are `null`; datetime cells become RFC 3339 UTC strings
//!   (`2024-01-31T12:00:00Z`, with milliseconds when nonzero).
//! - `data.convert.data-table`: an array of objects becomes one sheet named
//!   `data`; an object whose values are all arrays of objects becomes one sheet
//!   per key; rows inside objects with one key (`{"fruits": {"fruit": [...]}}`,
//!   as XML decodes) become one sheet named by the innermost key. Columns are the union of keys in first-seen order. Each column's
//!   type is inferred from its non-null values: all booleans give `bool`, all
//!   integers `int`, integers and floats `float`, anything else `string`
//!   (numbers and booleans written as text). Nested arrays and objects are
//!   written as compact JSON text in string cells, so this step is lossy.
//!   Anything else fails with `E-DATA-NOT-TABULAR`.

use oxi_core::ir::{Column, Data, Sheet, Table};
use oxi_core::{
    Cost, Ctx, IrKind, Kind, OxiError, ProbeReport, Registry, Result, Role, Signature, Tool, Value,
};
use std::collections::HashMap;

pub(crate) struct TableToData;
pub(crate) struct DataToTable;

impl Tool for TableToData {
    fn id(&self) -> &'static str {
        "data.convert.table-data"
    }
    fn summary(&self) -> &'static str {
        "Turn a table into rows of objects (several sheets: an object keyed by sheet name)"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Table),
            Kind::Ir(IrKind::Data),
            Role::Convert,
        )
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            out.push(Value::from(table_to_data(ctx, input.as_table()?)?));
        }
        Ok(out)
    }
}

impl Tool for DataToTable {
    fn id(&self) -> &'static str {
        "data.convert.data-table"
    }
    fn summary(&self) -> &'static str {
        "Turn an array of flat objects into a table, inferring column types"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Data),
            Kind::Ir(IrKind::Table),
            Role::Convert,
        )
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Nested values become JSON text in string cells.
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            out.push(Value::from(data_to_table(ctx, input.as_data()?)?));
        }
        Ok(out)
    }
}

pub(crate) fn register(reg: &mut Registry) {
    reg.add(TableToData);
    reg.add(DataToTable);
}

// ---------------------------------------------------------------- Table to Data

fn cell(col: &Column, row: usize) -> Data {
    match col {
        Column::Bool(v) => v.get(row).copied().flatten().map_or(Data::Null, Data::Bool),
        Column::Int(v) => v.get(row).copied().flatten().map_or(Data::Null, Data::Int),
        Column::Float(v) => v
            .get(row)
            .copied()
            .flatten()
            .map_or(Data::Null, Data::Float),
        Column::Str(v) => v
            .get(row)
            .and_then(|s| s.clone())
            .map_or(Data::Null, Data::String),
        Column::DateTime(v) => v
            .get(row)
            .copied()
            .flatten()
            .map_or(Data::Null, |ms| Data::String(rfc3339_ms(ms))),
    }
}

fn sheet_rows(ctx: &Ctx, sheet: &Sheet) -> Result<Data> {
    let rows = sheet.rows();
    let mut out = Vec::with_capacity(rows);
    for r in 0..rows {
        if r.is_multiple_of(4096) {
            ctx.check_cancelled()?;
            ctx.progress(r as u64, rows as u64, "row");
        }
        let obj = sheet
            .columns
            .iter()
            .map(|(name, col)| (name.clone(), cell(col, r)))
            .collect();
        out.push(Data::Object(obj));
    }
    Ok(Data::Array(out))
}

pub(crate) fn table_to_data(ctx: &Ctx, table: &Table) -> Result<Data> {
    ctx.limits.check_pages(table.sheets.len() as u64)?;
    if let [only] = table.sheets.as_slice() {
        return sheet_rows(ctx, only);
    }
    let mut out: Vec<(String, Data)> = Vec::with_capacity(table.sheets.len());
    for sheet in &table.sheets {
        let mut name = sheet.name.clone();
        let mut n = 2;
        while out.iter().any(|(k, _)| *k == name) {
            name = format!("{} ({n})", sheet.name);
            n += 1;
        }
        out.push((name, sheet_rows(ctx, sheet)?));
    }
    Ok(Data::Object(out))
}

/// RFC 3339 UTC text for milliseconds since the Unix epoch.
pub(crate) fn rfc3339_ms(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let (hh, mm, ss) = (sod / 3600, (sod % 3600) / 60, sod % 60);
    if milli == 0 {
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
    } else {
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{milli:03}Z")
    }
}

/// Proleptic Gregorian date from days since 1970-01-01 (Howard Hinnant's algorithm).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z.saturating_add(719_468);
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

// ---------------------------------------------------------------- Data to Table

fn not_tabular(why: &str) -> OxiError {
    OxiError::corrupt(
        "E-DATA-NOT-TABULAR",
        format!("the data is not tabular: {why}"),
    )
    .with_hint("a table needs an array of objects (rows), or an object of such arrays (sheets); use data.query to select one")
}

fn is_rows(d: &Data) -> bool {
    matches!(d, Data::Array(items) if items.iter().all(|i| matches!(i, Data::Object(_))))
}

/// Objects with one key around the rows (`{"fruits": {"fruit": [...]}}`, as XML
/// decodes): the rows and their key, so such data still makes a table. Looks
/// through at most 8 such wrappers.
fn unwrap_rows(d: &Data) -> Option<(&str, &[Data])> {
    let mut cur = d;
    for _ in 0..8 {
        let Data::Object(entries) = cur else {
            return None;
        };
        let [(key, value)] = entries.as_slice() else {
            return None;
        };
        if let Data::Array(items) = value {
            return (!items.is_empty() && is_rows(value))
                .then_some((key.as_str(), items.as_slice()));
        }
        cur = value;
    }
    None
}

pub(crate) fn data_to_table(ctx: &Ctx, d: &Data) -> Result<Table> {
    if let Data::Object(entries) = d
        && !(entries.iter().all(|(_, v)| is_rows(v)) && !entries.is_empty())
        && let Some((name, items)) = unwrap_rows(d)
    {
        return Ok(Table {
            sheets: vec![rows_to_sheet(ctx, name, items)?],
        });
    }
    match d {
        Data::Array(items) => {
            if !is_rows(d) {
                return Err(not_tabular("the array holds values that are not objects"));
            }
            Ok(Table {
                sheets: vec![rows_to_sheet(ctx, "data", items)?],
            })
        }
        Data::Object(entries) if !entries.is_empty() && entries.iter().all(|(_, v)| is_rows(v)) => {
            ctx.limits.check_pages(entries.len() as u64)?;
            let mut sheets = Vec::with_capacity(entries.len());
            for (name, v) in entries {
                if let Data::Array(items) = v {
                    sheets.push(rows_to_sheet(ctx, name, items)?);
                }
            }
            Ok(Table { sheets })
        }
        Data::Object(_) => Err(not_tabular(
            "it is an object whose values are not all arrays of objects",
        )),
        other => Err(not_tabular(&format!(
            "it is a single {}",
            crate::model::type_name(other)
        ))),
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Inferred {
    Empty,
    Bool,
    Int,
    Float,
    Str,
}

fn rows_to_sheet(ctx: &Ctx, name: &str, rows: &[Data]) -> Result<Sheet> {
    // Union of keys in first-seen order.
    let mut names: Vec<String> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for row in rows {
        if let Data::Object(entries) = row {
            for (k, _) in entries {
                if !index.contains_key(k) {
                    index.insert(k.clone(), names.len());
                    names.push(k.clone());
                }
            }
        }
    }
    // Gather cells column-major: cells[col][row].
    let mut cells: Vec<Vec<Option<&Data>>> = vec![vec![None; rows.len()]; names.len()];
    for (r, row) in rows.iter().enumerate() {
        if r.is_multiple_of(4096) {
            ctx.check_cancelled()?;
            ctx.progress(r as u64, rows.len() as u64, "row");
        }
        if let Data::Object(entries) = row {
            for (k, v) in entries {
                if let Some(slot) = index
                    .get(k)
                    .and_then(|&c| cells.get_mut(c))
                    .and_then(|c| c.get_mut(r))
                {
                    *slot = Some(v);
                }
            }
        }
    }
    let mut nested = 0u64;
    let mut columns = Vec::with_capacity(names.len());
    for (name, col) in names.into_iter().zip(cells) {
        let mut kind = Inferred::Empty;
        for v in col.iter().flatten() {
            let k = match v {
                Data::Null => continue,
                Data::Bool(_) => Inferred::Bool,
                Data::Int(_) => Inferred::Int,
                Data::Float(_) => Inferred::Float,
                _ => Inferred::Str,
            };
            kind = match (kind, k) {
                (Inferred::Empty, k) => k,
                (a, b) if a == b => a,
                (Inferred::Int, Inferred::Float) | (Inferred::Float, Inferred::Int) => {
                    Inferred::Float
                }
                _ => Inferred::Str,
            };
        }
        let column = match kind {
            Inferred::Bool => Column::Bool(
                col.iter()
                    .map(|v| match v {
                        Some(Data::Bool(b)) => Some(*b),
                        _ => None,
                    })
                    .collect(),
            ),
            Inferred::Int => Column::Int(
                col.iter()
                    .map(|v| match v {
                        Some(Data::Int(i)) => Some(*i),
                        _ => None,
                    })
                    .collect(),
            ),
            Inferred::Float => Column::Float(
                col.iter()
                    .map(|v| match v {
                        Some(Data::Int(i)) => Some(*i as f64),
                        Some(Data::Float(f)) => Some(*f),
                        _ => None,
                    })
                    .collect(),
            ),
            Inferred::Empty | Inferred::Str => Column::Str(
                col.iter()
                    .map(|v| match v {
                        None | Some(Data::Null) => None,
                        Some(d @ (Data::Array(_) | Data::Object(_))) => {
                            nested += 1;
                            Some(crate::json::to_compact(d))
                        }
                        Some(d) => crate::model::scalar_text(d),
                    })
                    .collect(),
            ),
        };
        columns.push((name, column));
    }
    if nested > 0 {
        ctx.warn(
            "W-DATA-NESTED-CELLS",
            format!("sheet `{name}`: {nested} nested value(s) were written as JSON text"),
        );
    }
    Ok(Sheet {
        name: name.to_string(),
        columns,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(rfc3339_ms(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339_ms(951_782_400_000), "2000-02-29T00:00:00Z");
        assert_eq!(rfc3339_ms(-1), "1969-12-31T23:59:59.999Z");
        assert_eq!(rfc3339_ms(1_706_702_400_123), "2024-01-31T12:00:00.123Z");
    }
}
