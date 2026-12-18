//! CSV and TSV codecs.
//!
//! Decoding detects a byte-order mark, the encoding (UTF-8, UTF-16 with a BOM,
//! or Windows-1252 as the fallback for bytes that are not UTF-8), and the
//! delimiter, then infers column types without losing data. Encoding writes the
//! first sheet only and is lossy: types and other sheets are not kept.

use crate::infer::infer_column;
use crate::table::{CellRef, get, sheet_rows, unique_names};
use crate::{check_cells, one_blob, one_table};
use oxi_core::format::{CSV, TSV};
use oxi_core::ir::{Column, Sheet, Table};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};

// ---------------------------------------------------------------- text decoding

/// Windows-1252 code points for bytes 0x80 to 0x9F. Undefined bytes map to C1 controls.
const CP1252_HIGH: [u16; 32] = [
    0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039,
    0x0152, 0x008D, 0x017D, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
    0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178,
];

/// Decode Windows-1252 (a superset of Latin-1 for printable text).
pub(crate) fn decode_cp1252(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|&b| match b {
            0x80..=0x9F => CP1252_HIGH
                .get(usize::from(b - 0x80))
                .and_then(|&u| char::from_u32(u32::from(u)))
                .unwrap_or('\u{FFFD}'),
            _ => char::from(b),
        })
        .collect()
}

/// The Windows-1252 byte for a character, if it has one.
pub(crate) fn encode_cp1252(c: char) -> Option<u8> {
    let u = u32::from(c);
    if u < 0x80 || (0xA0..=0xFF).contains(&u) {
        return u8::try_from(u).ok();
    }
    CP1252_HIGH
        .iter()
        .position(|&x| u32::from(x) == u)
        .and_then(|i| u8::try_from(0x80 + i).ok())
}

/// Text of a delimited file and the encoding it was read as.
pub(crate) fn decode_text(ctx: &Ctx, data: &[u8]) -> Result<(String, &'static str)> {
    ctx.limits.check_input(data.len() as u64)?;
    // The decoded text and the parsed cells both live in memory; bound them up front.
    ctx.limits.check_decompressed(data.len() as u64, u64::MAX)?;
    if let Some(rest) = data.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        let text = String::from_utf8(rest.to_vec()).map_err(|_| {
            OxiError::corrupt(
                "E-SHEET-ENCODING",
                "the file starts with a UTF-8 byte-order mark but is not valid UTF-8",
            )
        })?;
        return Ok((text, "utf-8-bom"));
    }
    let utf16 = |rest: &[u8], le: bool, name: &'static str| -> Result<(String, &'static str)> {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&p| {
                if le {
                    u16::from_le_bytes(p)
                } else {
                    u16::from_be_bytes(p)
                }
            })
            .collect();
        String::from_utf16(&units)
            .map(|s| (s, name))
            .map_err(|_| OxiError::corrupt("E-SHEET-ENCODING", "invalid UTF-16 text"))
    };
    if let Some(rest) = data.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true, "utf-16le");
    }
    if let Some(rest) = data.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false, "utf-16be");
    }
    match std::str::from_utf8(data) {
        Ok(s) => Ok((s.to_string(), "utf-8")),
        Err(_) => {
            ctx.warn(
                "W-SHEET-ENCODING",
                "the file is not UTF-8; it was read as Windows-1252 (Latin-1)",
            );
            Ok((decode_cp1252(data), "windows-1252"))
        }
    }
}

/// Guess the delimiter from the first lines: the candidate that appears the same
/// non-zero number of times on every line wins, then the most frequent one.
pub(crate) fn sniff_delimiter(text: &str) -> u8 {
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    for c in text.chars().take(64 * 1024) {
        match c {
            '"' => {
                in_quotes = !in_quotes;
                current.push(c);
            }
            '\n' if !in_quotes => {
                lines.push(std::mem::take(&mut current));
                if lines.len() >= 50 {
                    break;
                }
            }
            _ => current.push(c),
        }
    }
    if !current.trim().is_empty() && lines.len() < 50 {
        lines.push(current);
    }
    lines.retain(|l| !l.trim().is_empty());
    let mut best = (false, 0usize, b',');
    for cand in *b",;\t|" {
        let counts: Vec<usize> = lines
            .iter()
            .map(|l| {
                let mut q = false;
                l.bytes()
                    .filter(|&b| {
                        if b == b'"' {
                            q = !q;
                        }
                        !q && b == cand
                    })
                    .count()
            })
            .collect();
        let Some(&first) = counts.first() else {
            continue;
        };
        let consistent = first > 0 && counts.iter().all(|&c| c == first);
        let total: usize = counts.iter().sum();
        let score = if consistent { first } else { total };
        if total > 0 && (consistent, score) > (best.0, best.1) {
            best = (consistent, score, cand);
        }
    }
    best.2
}

/// Parse a delimiter option: one ASCII character, or `tab`.
fn delimiter_byte(s: &str) -> Result<u8> {
    match s {
        "tab" | "\\t" | "\t" => Ok(b'\t'),
        _ if s.len() == 1 && s.is_ascii() && s != "\"" && s != "\n" && s != "\r" => {
            Ok(s.as_bytes().first().copied().unwrap_or(b','))
        }
        _ => Err(OxiError::usage(
            "E-SHEET-DELIMITER",
            format!("`{s}` is not a usable delimiter"),
        )
        .with_hint("use one ASCII character such as , ; | or the word tab")),
    }
}

/// Decode delimited text to a one-sheet table.
pub(crate) fn decode_delimited(
    ctx: &Ctx,
    blob: &Blob,
    delimiter: Option<u8>,
    header: bool,
    infer: bool,
) -> Result<Table> {
    let (text, _) = decode_text(ctx, &blob.data)?;
    let delim = delimiter.unwrap_or_else(|| sniff_delimiter(&text));
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delim)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());
    let mut names: Vec<String> = Vec::new();
    let mut cols: Vec<Vec<Option<String>>> = Vec::new();
    let mut rows = 0usize;
    let mut first = true;
    let mut ragged = false;
    let mut record = csv::StringRecord::new();
    loop {
        let more = reader.read_record(&mut record).map_err(|e| {
            OxiError::corrupt("E-SHEET-CSV", format!("malformed delimited text: {e}"))
        })?;
        if !more {
            break;
        }
        if first && header {
            first = false;
            names = record.iter().map(str::to_string).collect();
            cols = names.iter().map(|_| Vec::new()).collect();
            continue;
        }
        first = false;
        if record.len() > cols.len() {
            if !cols.is_empty() {
                ragged = true;
            }
            while cols.len() < record.len() {
                cols.push(vec![None; rows]);
                names.push(String::new());
            }
        } else if record.len() < cols.len() {
            ragged = true;
        }
        rows += 1;
        check_cells(ctx, (rows as u64).saturating_mul(cols.len() as u64))?;
        for (i, col) in cols.iter_mut().enumerate() {
            let cell = record.get(i).filter(|s| !s.is_empty()).map(str::to_string);
            col.push(cell);
        }
        if rows.is_multiple_of(10_000) {
            ctx.check_cancelled()?;
            ctx.progress(rows as u64, 0, "row");
        }
    }
    if ragged {
        ctx.warn(
            "W-SHEET-RAGGED",
            "rows have different numbers of fields; short rows were padded with empty cells",
        );
    }
    let names = if header {
        unique_names(names)
    } else {
        (1..=cols.len()).map(|i| format!("column_{i}")).collect()
    };
    let columns = names
        .into_iter()
        .zip(cols)
        .map(|(n, c)| {
            let col = if infer {
                infer_column(c)
            } else {
                Column::Str(c)
            };
            (n, col)
        })
        .collect();
    let name = blob.stem().unwrap_or("Sheet1").to_string();
    Ok(Table {
        sheets: vec![Sheet { name, columns }],
    })
}

/// Pick a sheet by name or 1-based number, or the first.
pub(crate) fn pick_sheet<'t>(table: &'t Table, which: Option<&str>) -> Result<&'t Sheet> {
    let found = match which {
        None => table.sheets.first(),
        Some(w) => table.sheets.iter().find(|s| s.name == w).or_else(|| {
            w.parse::<usize>()
                .ok()
                .and_then(|n| n.checked_sub(1))
                .and_then(|i| table.sheets.get(i))
        }),
    };
    found.ok_or_else(|| {
        OxiError::usage(
            "E-SHEET-NO-SHEET",
            match which {
                Some(w) => format!("the table has no sheet `{w}`"),
                None => "the table has no sheets".to_string(),
            },
        )
    })
}

fn encode_delimited(
    ctx: &Ctx,
    table: &Table,
    delimiter: u8,
    header: bool,
    bom: bool,
    crlf: bool,
    sheet: Option<&str>,
) -> Result<Vec<u8>> {
    let empty = Sheet::default();
    let s = if table.sheets.is_empty() && sheet.is_none() {
        &empty
    } else {
        pick_sheet(table, sheet)?
    };
    if table.sheets.len() > 1 {
        ctx.warn(
            "W-SHEET-SHEETS-DROPPED",
            format!(
                "delimited text holds one sheet; wrote `{}` and dropped {} other sheet(s)",
                s.name,
                table.sheets.len() - 1
            ),
        );
    }
    let mut out = Vec::new();
    if bom {
        out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    let terminator = if crlf {
        csv::Terminator::CRLF
    } else {
        csv::Terminator::Any(b'\n')
    };
    let mut w = csv::WriterBuilder::new()
        .delimiter(delimiter)
        .terminator(terminator)
        .flexible(true)
        .from_writer(out);
    let err = |e: csv::Error| OxiError::internal(format!("CSV write failed: {e}"));
    if header && !s.columns.is_empty() {
        w.write_record(s.columns.iter().map(|(n, _)| n.as_str()))
            .map_err(err)?;
    }
    let rows = sheet_rows(s);
    let mut fields: Vec<String> = Vec::with_capacity(s.columns.len());
    for r in 0..rows {
        fields.clear();
        fields.extend(s.columns.iter().map(|(_, c)| match get(c, r) {
            CellRef::Null => String::new(),
            v => v.delimited_text(),
        }));
        // The csv writer quotes a lone empty field, so such rows survive a round trip.
        w.write_record(&fields).map_err(err)?;
        if r.is_multiple_of(10_000) {
            ctx.check_cancelled()?;
            ctx.progress(r as u64, rows as u64, "row");
        }
    }
    w.into_inner()
        .map_err(|e| OxiError::internal(format!("CSV write failed: {e}")))
}

// ---------------------------------------------------------------- tools

#[derive(ToolOptions)]
struct CsvDecodeOpts {
    /// Field delimiter: auto, one character, or tab
    #[opt(default = "auto")]
    delimiter: String,
    /// Treat the first row as column names
    #[opt(default = true)]
    header: bool,
    /// Infer column types; off keeps every cell as text
    #[opt(default = true)]
    infer: bool,
}

#[derive(ToolOptions)]
struct TsvDecodeOpts {
    /// Treat the first row as column names
    #[opt(default = true)]
    header: bool,
    /// Infer column types; off keeps every cell as text
    #[opt(default = true)]
    infer: bool,
}

#[derive(ToolOptions)]
struct CsvEncodeOpts {
    /// Field delimiter: one character, or tab
    #[opt(default = ",")]
    delimiter: String,
    /// Write column names as the first row
    #[opt(default = true)]
    header: bool,
    /// Start with a UTF-8 byte-order mark, which helps Excel detect UTF-8
    bom: bool,
    /// Line ending
    #[opt(default = "lf", choices = ["lf", "crlf"])]
    line_ending: String,
    /// Sheet to write, by name or 1-based number; default the first
    sheet: Option<String>,
}

#[derive(ToolOptions)]
struct TsvEncodeOpts {
    /// Write column names as the first row
    #[opt(default = true)]
    header: bool,
    /// Start with a UTF-8 byte-order mark
    bom: bool,
    /// Line ending
    #[opt(default = "lf", choices = ["lf", "crlf"])]
    line_ending: String,
    /// Sheet to write, by name or 1-based number; default the first
    sheet: Option<String>,
}

/// `sheet.decode.csv`
pub(crate) struct DecodeCsv;
impl Tool for DecodeCsv {
    fn id(&self) -> &'static str {
        "sheet.decode.csv"
    }
    fn summary(&self) -> &'static str {
        "Read CSV, detecting encoding, delimiter and column types"
    }
    fn signature(&self) -> Signature {
        Signature::decode(CSV, IrKind::Table)
    }
    fn options(&self) -> &'static OptionSchema {
        CsvDecodeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = CsvDecodeOpts::from_options(opts)?;
        let blob = one_blob(inputs)?;
        let delim = match o.delimiter.as_str() {
            "auto" | "" => None,
            d => Some(delimiter_byte(d)?),
        };
        Ok(vec![
            decode_delimited(ctx, &blob, delim, o.header, o.infer)?.into(),
        ])
    }
}

/// `sheet.decode.tsv`
pub(crate) struct DecodeTsv;
impl Tool for DecodeTsv {
    fn id(&self) -> &'static str {
        "sheet.decode.tsv"
    }
    fn summary(&self) -> &'static str {
        "Read tab-separated values, detecting encoding and column types"
    }
    fn signature(&self) -> Signature {
        Signature::decode(TSV, IrKind::Table)
    }
    fn options(&self) -> &'static OptionSchema {
        TsvDecodeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = TsvDecodeOpts::from_options(opts)?;
        let blob = one_blob(inputs)?;
        Ok(vec![
            decode_delimited(ctx, &blob, Some(b'\t'), o.header, o.infer)?.into(),
        ])
    }
}

/// `sheet.encode.csv`
pub(crate) struct EncodeCsv;
impl Tool for EncodeCsv {
    fn id(&self) -> &'static str {
        "sheet.encode.csv"
    }
    fn summary(&self) -> &'static str {
        "Write the first sheet as CSV (column types and other sheets are lost)"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Table, CSV)
    }
    fn options(&self) -> &'static OptionSchema {
        CsvEncodeOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = CsvEncodeOpts::from_options(opts)?;
        let table = one_table(inputs)?;
        let delim = match o.delimiter.as_str() {
            "auto" | "" => b',',
            d => delimiter_byte(d)?,
        };
        let bytes = encode_delimited(
            ctx,
            &table,
            delim,
            o.header,
            o.bom,
            o.line_ending == "crlf",
            o.sheet.as_deref(),
        )?;
        Ok(vec![Blob::new(bytes, CSV).into()])
    }
}

/// `sheet.encode.tsv`
pub(crate) struct EncodeTsv;
impl Tool for EncodeTsv {
    fn id(&self) -> &'static str {
        "sheet.encode.tsv"
    }
    fn summary(&self) -> &'static str {
        "Write the first sheet as tab-separated values (types and other sheets are lost)"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Table, TSV)
    }
    fn options(&self) -> &'static OptionSchema {
        TsvEncodeOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = TsvEncodeOpts::from_options(opts)?;
        let table = one_table(inputs)?;
        let bytes = encode_delimited(
            ctx,
            &table,
            b'\t',
            o.header,
            o.bom,
            o.line_ending == "crlf",
            o.sheet.as_deref(),
        )?;
        Ok(vec![Blob::new(bytes, TSV).into()])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn sniffing() {
        assert_eq!(sniff_delimiter("a;b;c\n1;2;3\n"), b';');
        assert_eq!(sniff_delimiter("a\tb\n1\t2\n"), b'\t');
        assert_eq!(sniff_delimiter("a,b\n\"x;y\",2\n"), b',');
        assert_eq!(sniff_delimiter("single\n"), b',');
    }

    #[test]
    fn cp1252_round_trip() {
        let s = decode_cp1252(&[0x63, 0x61, 0x66, 0xE9, 0x80]);
        assert_eq!(s, "café€");
        assert_eq!(encode_cp1252('€'), Some(0x80));
        assert_eq!(encode_cp1252('é'), Some(0xE9));
        assert_eq!(encode_cp1252('中'), None);
    }
}
