//! Cell values, column building and date helpers shared by every codec and tool.

use crate::check_cells;
use oxi_core::ir::{Column, Sheet};
use oxi_core::{Ctx, Result};

/// One cell while decoding, before the column type is known.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum CellVal {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    /// Milliseconds since the Unix epoch, UTC.
    Date(i64),
}

/// A borrowed view of one cell of a typed column.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum CellRef<'a> {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(&'a str),
    Date(i64),
}

impl CellRef<'_> {
    pub(crate) fn is_null(self) -> bool {
        matches!(self, CellRef::Null)
    }
    pub(crate) fn to_owned_val(self) -> CellVal {
        match self {
            CellRef::Null => CellVal::Null,
            CellRef::Bool(b) => CellVal::Bool(b),
            CellRef::Int(i) => CellVal::Int(i),
            CellRef::Float(f) => CellVal::Float(f),
            CellRef::Str(s) => CellVal::Str(s.to_string()),
            CellRef::Date(d) => CellVal::Date(d),
        }
    }
    /// Display text: what a person would see in the cell.
    pub(crate) fn display(self) -> String {
        match self {
            CellRef::Null => String::new(),
            CellRef::Bool(true) => "TRUE".into(),
            CellRef::Bool(false) => "FALSE".into(),
            CellRef::Int(i) => i.to_string(),
            CellRef::Float(f) => format!("{f}"),
            CellRef::Str(s) => s.to_string(),
            CellRef::Date(d) => format_datetime(d),
        }
    }
    /// Text that parses back to the same typed value (`2.0` stays a float).
    pub(crate) fn typed_text(self) -> String {
        match self {
            CellRef::Null => String::new(),
            CellRef::Bool(b) => b.to_string(),
            CellRef::Int(i) => i.to_string(),
            CellRef::Float(f) => format!("{f:?}"),
            CellRef::Str(s) => s.to_string(),
            CellRef::Date(d) => format_datetime(d),
        }
    }
    /// Text for delimited files: numbers the way spreadsheet apps write them
    /// (`878`, not `878.0`; `565.565`, not `565.5649999999999`).
    pub(crate) fn delimited_text(self) -> String {
        match self {
            CellRef::Float(f) => excel_number(f),
            v => v.typed_text(),
        }
    }
    /// Numeric value, for ints and floats.
    pub(crate) fn as_f64(self) -> Option<f64> {
        match self {
            CellRef::Int(i) => Some(i as f64),
            CellRef::Float(f) => Some(f),
            _ => None,
        }
    }
}

/// The cell at `row`, or `Null` past the end of the column.
pub(crate) fn get(col: &Column, row: usize) -> CellRef<'_> {
    match col {
        Column::Bool(v) => v
            .get(row)
            .copied()
            .flatten()
            .map_or(CellRef::Null, CellRef::Bool),
        Column::Int(v) => v
            .get(row)
            .copied()
            .flatten()
            .map_or(CellRef::Null, CellRef::Int),
        Column::Float(v) => v
            .get(row)
            .copied()
            .flatten()
            .map_or(CellRef::Null, CellRef::Float),
        Column::DateTime(v) => v
            .get(row)
            .copied()
            .flatten()
            .map_or(CellRef::Null, CellRef::Date),
        Column::Str(v) => v
            .get(row)
            .and_then(|s| s.as_deref())
            .map_or(CellRef::Null, CellRef::Str),
    }
}

/// A new column of the same type holding the rows at `idx`, in that order.
pub(crate) fn take_rows(col: &Column, idx: &[usize]) -> Column {
    fn pick<T: Clone>(v: &[Option<T>], idx: &[usize]) -> Vec<Option<T>> {
        idx.iter().map(|&i| v.get(i).cloned().flatten()).collect()
    }
    match col {
        Column::Bool(v) => Column::Bool(pick(v, idx)),
        Column::Int(v) => Column::Int(pick(v, idx)),
        Column::Float(v) => Column::Float(pick(v, idx)),
        Column::DateTime(v) => Column::DateTime(pick(v, idx)),
        Column::Str(v) => Column::Str(pick(v, idx)),
    }
}

/// Number of rows of a sheet, taking the longest column so ragged input is safe.
pub(crate) fn sheet_rows(sheet: &Sheet) -> usize {
    sheet
        .columns
        .iter()
        .map(|(_, c)| c.len())
        .max()
        .unwrap_or(0)
}

/// Build a typed column from cells that may mix types, never losing a value:
/// one type stays that type, ints and floats become floats when every int is
/// exactly representable, and anything else becomes a string column.
pub(crate) fn build_column(cells: Vec<CellVal>) -> Column {
    let (mut b, mut i, mut f, mut s, mut d) = (false, false, false, false, false);
    let mut big_int = false;
    for c in &cells {
        match c {
            CellVal::Null => {}
            CellVal::Bool(_) => b = true,
            CellVal::Int(n) => {
                i = true;
                big_int |= n.unsigned_abs() > (1u64 << 53);
            }
            CellVal::Float(_) => f = true,
            CellVal::Str(_) => s = true,
            CellVal::Date(_) => d = true,
        }
    }
    let kinds = [b, i, f, s, d].iter().filter(|x| **x).count();
    if kinds == 1 && b {
        return Column::Bool(
            cells
                .into_iter()
                .map(|c| match c {
                    CellVal::Bool(v) => Some(v),
                    _ => None,
                })
                .collect(),
        );
    }
    if kinds == 1 && i {
        return Column::Int(
            cells
                .into_iter()
                .map(|c| match c {
                    CellVal::Int(v) => Some(v),
                    _ => None,
                })
                .collect(),
        );
    }
    if kinds == 1 && d {
        return Column::DateTime(
            cells
                .into_iter()
                .map(|c| match c {
                    CellVal::Date(v) => Some(v),
                    _ => None,
                })
                .collect(),
        );
    }
    if f && !b && !s && !d && !big_int {
        return Column::Float(
            cells
                .into_iter()
                .map(|c| match c {
                    CellVal::Float(v) => Some(v),
                    CellVal::Int(v) => Some(v as f64),
                    _ => None,
                })
                .collect(),
        );
    }
    Column::Str(
        cells
            .into_iter()
            .map(|c| match c {
                CellVal::Null => None,
                CellVal::Str(v) => Some(v),
                CellVal::Bool(v) => Some(if v { "TRUE".into() } else { "FALSE".into() }),
                CellVal::Int(v) => Some(v.to_string()),
                CellVal::Float(v) => Some(format!("{v}")),
                CellVal::Date(v) => Some(format_datetime(v)),
            })
            .collect(),
    )
}

/// Make column names unique and non-empty: blanks become `column_<n>`, repeats get `_2`, `_3`.
pub(crate) fn unique_names(names: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(names.len());
    let mut seen = std::collections::HashSet::new();
    for (i, name) in names.into_iter().enumerate() {
        let base = if name.trim().is_empty() {
            format!("column_{}", i + 1)
        } else {
            name
        };
        let mut candidate = base.clone();
        let mut n = 2u64;
        while !seen.insert(candidate.clone()) {
            candidate = format!("{base}_{n}");
            n += 1;
        }
        out.push(candidate);
    }
    out
}

/// Build a sheet from sparse `(row, col, value)` cells. The bounding box of the
/// non-empty cells becomes the sheet; with `header`, its first row names the
/// columns. Fails before allocating when the box would exceed the cell cap.
pub(crate) fn sheet_from_cells(
    ctx: &Ctx,
    name: String,
    cells: Vec<(u32, u32, CellVal)>,
    header: bool,
) -> Result<Sheet> {
    let mut bbox: Option<(u32, u32, u32, u32)> = None;
    for (r, c, v) in &cells {
        if matches!(v, CellVal::Null) {
            continue;
        }
        bbox = Some(match bbox {
            None => (*r, *r, *c, *c),
            Some((r0, r1, c0, c1)) => (r0.min(*r), r1.max(*r), c0.min(*c), c1.max(*c)),
        });
    }
    let Some((r0, r1, c0, c1)) = bbox else {
        return Ok(Sheet {
            name,
            columns: Vec::new(),
        });
    };
    let height = u64::from(r1 - r0) + 1;
    let width = u64::from(c1 - c0) + 1;
    check_cells(ctx, height.saturating_mul(width))?;
    let (height, width) = (height as usize, width as usize);
    let mut grid: Vec<Vec<CellVal>> = (0..width).map(|_| vec![CellVal::Null; height]).collect();
    for (r, c, v) in cells {
        if matches!(v, CellVal::Null) {
            continue;
        }
        let (ri, ci) = ((r - r0) as usize, (c - c0) as usize);
        if let Some(slot) = grid.get_mut(ci).and_then(|col| col.get_mut(ri)) {
            *slot = v;
        }
    }
    let mut names = Vec::with_capacity(width);
    if header {
        for col in &mut grid {
            let head = if col.is_empty() {
                CellVal::Null
            } else {
                col.remove(0)
            };
            names.push(match head {
                CellVal::Null => String::new(),
                CellVal::Str(s) => s,
                other => cell_text(&other),
            });
        }
    } else {
        for i in 0..width {
            names.push(column_letters(c0 as usize + i));
        }
    }
    let names = unique_names(names);
    let columns = names
        .into_iter()
        .zip(grid)
        .map(|(n, cells)| (n, build_column(cells)))
        .collect();
    Ok(Sheet { name, columns })
}

/// A number as Excel writes it to text: rounded to 15 significant digits, no
/// trailing `.0`, and scientific notation outside 1e-9 ..= 1e15.
pub(crate) fn excel_number(f: f64) -> String {
    if !f.is_finite() {
        return format!("{f}");
    }
    let r: f64 = format!("{f:.14e}").parse().unwrap_or(f);
    if r == 0.0 {
        return "0".into();
    }
    let a = r.abs();
    if !(1e-9..1e15).contains(&a) {
        format!("{r:e}")
    } else {
        format!("{r}")
    }
}

fn cell_text(v: &CellVal) -> String {
    match v {
        CellVal::Null => String::new(),
        CellVal::Bool(b) => if *b { "TRUE" } else { "FALSE" }.into(),
        CellVal::Int(i) => i.to_string(),
        CellVal::Float(f) => format!("{f}"),
        CellVal::Str(s) => s.clone(),
        CellVal::Date(d) => format_datetime(*d),
    }
}

/// Spreadsheet column letters for a 0-based index: 0 is `A`, 26 is `AA`.
pub(crate) fn column_letters(mut index: usize) -> String {
    let mut out = Vec::new();
    loop {
        out.push(b'A' + (index % 26) as u8);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

// ---------------------------------------------------------------- dates

const MS_PER_DAY: i64 = 86_400_000;

/// Days since 1970-01-01 of a proleptic Gregorian date.
pub(crate) fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = i64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Proleptic Gregorian date of a day count since 1970-01-01.
pub(crate) fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn days_in_month(y: i64, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        _ => 0,
    }
}

/// `(year, month, day, hour, minute, second, millisecond)` of a timestamp.
pub(crate) fn split_datetime(ms: i64) -> (i64, u32, u32, u32, u32, u32, u32) {
    let days = ms.div_euclid(MS_PER_DAY);
    let rem = ms.rem_euclid(MS_PER_DAY);
    let (y, m, d) = civil_from_days(days);
    let secs = rem / 1000;
    (
        y,
        m,
        d,
        (secs / 3600) as u32,
        (secs / 60 % 60) as u32,
        (secs % 60) as u32,
        (rem % 1000) as u32,
    )
}

/// ISO 8601 text: `2024-01-02` at midnight, else `2024-01-02T03:04:05Z`
/// (with `.123` milliseconds when non-zero).
pub(crate) fn format_datetime(ms: i64) -> String {
    let (y, m, d, hh, mm, ss, milli) = split_datetime(ms);
    if hh == 0 && mm == 0 && ss == 0 && milli == 0 {
        format!("{y:04}-{m:02}-{d:02}")
    } else if milli == 0 {
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
    } else {
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{milli:03}Z")
    }
}

/// ISO 8601 text without a zone, always with a time: `2024-01-02T03:04:05.123`.
pub(crate) fn format_datetime_local(ms: i64) -> String {
    let (y, m, d, hh, mm, ss, milli) = split_datetime(ms);
    if milli == 0 {
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}")
    } else {
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{milli:03}")
    }
}

fn digits(s: &[u8], n: usize) -> Option<u32> {
    let part = s.get(..n)?;
    if !part.iter().all(u8::is_ascii_digit) {
        return None;
    }
    part.iter()
        .try_fold(0u32, |acc, b| Some(acc * 10 + u32::from(b - b'0')))
}

/// Parse an ISO 8601 date or date-time: `YYYY-MM-DD`, optionally followed by
/// `T` or a space, `HH:MM[:SS[.fff]]`, and `Z` or `±HH:MM`. No zone means UTC.
/// Returns `None` for anything else, including fractions finer than a
/// millisecond, so a parsed value always formats back to the same instant.
pub(crate) fn parse_datetime(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 10 || b.get(4) != Some(&b'-') || b.get(7) != Some(&b'-') {
        return None;
    }
    let y = i64::from(digits(b, 4)?);
    let m = digits(b.get(5..)?, 2)?;
    let d = digits(b.get(8..)?, 2)?;
    if !(1..=12).contains(&m) || d == 0 || d > days_in_month(y, m) {
        return None;
    }
    let mut ms = days_from_civil(y, m, d).checked_mul(MS_PER_DAY)?;
    let mut rest = b.get(10..)?;
    if rest.is_empty() {
        return Some(ms);
    }
    if !matches!(rest.first(), Some(b'T' | b' ')) {
        return None;
    }
    rest = rest.get(1..)?;
    let hh = digits(rest, 2)?;
    if rest.get(2) != Some(&b':') {
        return None;
    }
    let mi = digits(rest.get(3..)?, 2)?;
    rest = rest.get(5..)?;
    let mut ss = 0;
    let mut milli = 0;
    if rest.first() == Some(&b':') {
        ss = digits(rest.get(1..)?, 2)?;
        rest = rest.get(3..)?;
        if rest.first() == Some(&b'.') {
            rest = rest.get(1..)?;
            let n = rest.iter().take_while(|c| c.is_ascii_digit()).count();
            if n == 0 {
                return None;
            }
            let frac = rest.get(..n)?;
            if frac.iter().skip(3).any(|c| *c != b'0') {
                return None;
            }
            for i in 0..3 {
                milli = milli * 10 + frac.get(i).map_or(0, |c| u32::from(c - b'0'));
            }
            rest = rest.get(n..)?;
        }
    }
    if hh > 23 || mi > 59 || ss > 59 {
        return None;
    }
    ms = ms.checked_add(i64::from(((hh * 60 + mi) * 60 + ss) * 1000 + milli))?;
    match rest {
        [] | [b'Z'] => Some(ms),
        [sign @ (b'+' | b'-'), tail @ ..] => {
            let oh = digits(tail, 2)?;
            let om = match tail.get(2..)? {
                [b':', m @ ..] if m.len() == 2 => digits(m, 2)?,
                m if m.len() == 2 => digits(m, 2)?,
                _ => return None,
            };
            if oh > 23 || om > 59 {
                return None;
            }
            let off = i64::from((oh * 60 + om) * 60_000);
            if *sign == b'+' {
                ms.checked_sub(off)
            } else {
                ms.checked_add(off)
            }
        }
        _ => None,
    }
}

/// Spreadsheet serial day (days since 1899-12-30) to Unix milliseconds.
pub(crate) fn serial_to_ms(serial: f64, date1904: bool) -> Option<i64> {
    let serial = if date1904 { serial + 1462.0 } else { serial };
    let ms = ((serial - 25_569.0) * MS_PER_DAY as f64).round();
    (ms.is_finite() && ms.abs() < 9.0e15).then_some(ms as i64)
}

/// Unix milliseconds to a spreadsheet serial day.
pub(crate) fn ms_to_serial(ms: i64) -> f64 {
    ms as f64 / MS_PER_DAY as f64 + 25_569.0
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn numbers_written_like_spreadsheet_apps() {
        assert_eq!(excel_number(878.0), "878");
        assert_eq!(excel_number(13573.56 / 24.0), "565.565");
        assert_eq!(excel_number(0.1 + 0.2), "0.3");
        assert_eq!(excel_number(-2.5), "-2.5");
        assert_eq!(excel_number(-0.0), "0");
        assert_eq!(excel_number(1e20), "1e20");
        assert_eq!(excel_number(1.5e-12), "1.5e-12");
        assert_eq!(excel_number(f64::NAN), "NaN");
        assert_eq!(CellRef::Float(5.0).delimited_text(), "5");
        assert_eq!(CellRef::Int(7).delimited_text(), "7");
    }

    #[test]
    fn dates_round_trip() {
        for s in [
            "2024-02-29",
            "1969-12-31T23:59:59Z",
            "2000-01-01T00:00:00.123Z",
            "0001-01-01",
        ] {
            let ms = parse_datetime(s).unwrap();
            assert_eq!(format_datetime(ms), s);
        }
        assert_eq!(
            parse_datetime("2024-01-01T01:00:00+01:00"),
            parse_datetime("2024-01-01")
        );
        assert!(parse_datetime("2023-02-29").is_none());
        assert!(parse_datetime("2024-01-01T00:00:00.1234").is_none());
        assert!(parse_datetime("2024-13-01").is_none());
        let ms = parse_datetime("2024-05-06T07:08:09.010Z").unwrap();
        assert_eq!(serial_to_ms(ms_to_serial(ms), false), Some(ms));
    }

    #[test]
    fn mixed_columns_never_lose_values() {
        assert_eq!(
            build_column(vec![CellVal::Int(1), CellVal::Float(1.5)]),
            Column::Float(vec![Some(1.0), Some(1.5)])
        );
        assert_eq!(
            build_column(vec![CellVal::Int(i64::MAX), CellVal::Float(1.5)]),
            Column::Str(vec![Some(i64::MAX.to_string()), Some("1.5".into())])
        );
        assert_eq!(column_letters(0), "A");
        assert_eq!(column_letters(27), "AB");
        assert_eq!(column_letters(16_383), "XFD");
    }
}
