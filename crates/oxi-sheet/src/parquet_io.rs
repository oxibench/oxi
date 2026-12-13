//! Apache Parquet codec (feature `parquet`), through `arrow` record batches.
//!
//! Parquet holds one table, so the encoder writes the first sheet and keeps its
//! name in the file's key-value metadata. Types map one to one: bool, int64,
//! float64, UTF-8 and millisecond UTC timestamps. On decode, other Arrow types
//! become the nearest `Table` type, or exact text when no type fits.
//! Compression codecs: Snappy, gzip, LZ4 and uncompressed. Zstd and Brotli are
//! left out because they would bring C code or extra weight.

use crate::table::sheet_rows;
use crate::{check_cells, csvio::pick_sheet, one_blob, one_table};
use arrow_array::cast::AsArray;
use arrow_array::types::{
    Date32Type, Date64Type, Float16Type, Float32Type, Float64Type, Int8Type, Int16Type, Int32Type,
    Int64Type, TimestampMicrosecondType, TimestampMillisecondType, TimestampNanosecondType,
    TimestampSecondType, UInt8Type, UInt16Type, UInt32Type, UInt64Type,
};
use arrow_array::{
    Array, ArrayRef, BooleanArray, Float64Array, Int64Array, RecordBatch, StringArray,
    TimestampMillisecondArray,
};
use arrow_cast::display::{ArrayFormatter, FormatOptions};
use arrow_schema::{DataType, Field, Schema, TimeUnit};
use oxi_core::format::PARQUET;
use oxi_core::ir::{Column, Sheet, Table};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};
use parquet::arrow::ArrowWriter;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::basic::Compression;
use parquet::file::metadata::KeyValue;
use parquet::file::properties::WriterProperties;
use serde_json::{Map, Value as Json, json};
use std::sync::Arc;

const SHEET_KEY: &str = "oxi:sheet";

fn corrupt(e: impl std::fmt::Display) -> OxiError {
    OxiError::corrupt("E-SHEET-PARQUET", format!("unreadable Parquet file: {e}"))
}

/// Accumulates one column across record batches.
enum Acc {
    Bool(Vec<Option<bool>>),
    Int(Vec<Option<i64>>),
    UInt(Vec<Option<u64>>),
    Float(Vec<Option<f64>>),
    Str(Vec<Option<String>>),
    Date(Vec<Option<i64>>),
}

fn acc_for(dt: &DataType) -> Acc {
    match dt {
        DataType::Boolean => Acc::Bool(Vec::new()),
        DataType::Int8 | DataType::Int16 | DataType::Int32 | DataType::Int64 => {
            Acc::Int(Vec::new())
        }
        DataType::UInt8 | DataType::UInt16 | DataType::UInt32 => Acc::Int(Vec::new()),
        DataType::UInt64 => Acc::UInt(Vec::new()),
        DataType::Float16 | DataType::Float32 | DataType::Float64 => Acc::Float(Vec::new()),
        DataType::Timestamp(_, _) | DataType::Date32 | DataType::Date64 => Acc::Date(Vec::new()),
        _ => Acc::Str(Vec::new()),
    }
}

fn push_prim<T: arrow_array::ArrowPrimitiveType>(
    out: &mut Vec<Option<i64>>,
    a: &dyn Array,
    f: impl Fn(T::Native) -> Option<i64>,
) {
    let p = a.as_primitive::<T>();
    out.extend(p.iter().map(|v| v.and_then(&f)));
}

fn append(ctx: &Ctx, acc: &mut Acc, a: &ArrayRef, lossy_time: &mut bool) -> Result<()> {
    let a = a.as_ref();
    match acc {
        Acc::Bool(v) => v.extend(a.as_boolean().iter()),
        Acc::Int(v) => match a.data_type() {
            DataType::Int8 => push_prim::<Int8Type>(v, a, |x| Some(i64::from(x))),
            DataType::Int16 => push_prim::<Int16Type>(v, a, |x| Some(i64::from(x))),
            DataType::Int32 => push_prim::<Int32Type>(v, a, |x| Some(i64::from(x))),
            DataType::Int64 => push_prim::<Int64Type>(v, a, Some),
            DataType::UInt8 => push_prim::<UInt8Type>(v, a, |x| Some(i64::from(x))),
            DataType::UInt16 => push_prim::<UInt16Type>(v, a, |x| Some(i64::from(x))),
            DataType::UInt32 => push_prim::<UInt32Type>(v, a, |x| Some(i64::from(x))),
            _ => return Err(OxiError::internal("parquet column type changed mid-file")),
        },
        Acc::UInt(v) => v.extend(a.as_primitive::<UInt64Type>().iter()),
        Acc::Float(v) => match a.data_type() {
            DataType::Float16 => v.extend(
                a.as_primitive::<Float16Type>()
                    .iter()
                    .map(|x| x.map(f64::from)),
            ),
            DataType::Float32 => v.extend(
                a.as_primitive::<Float32Type>()
                    .iter()
                    .map(|x| x.map(f64::from)),
            ),
            _ => v.extend(a.as_primitive::<Float64Type>().iter()),
        },
        Acc::Date(v) => {
            let mut scaled = |div: i64, x: i64| {
                if x % div != 0 {
                    *lossy_time = true;
                }
                Some(x.div_euclid(div))
            };
            match a.data_type() {
                DataType::Timestamp(TimeUnit::Second, _) => {
                    push_prim::<TimestampSecondType>(v, a, |x| x.checked_mul(1000));
                }
                DataType::Timestamp(TimeUnit::Millisecond, _) => {
                    push_prim::<TimestampMillisecondType>(v, a, Some);
                }
                DataType::Timestamp(TimeUnit::Microsecond, _) => v.extend(
                    a.as_primitive::<TimestampMicrosecondType>()
                        .iter()
                        .map(|x| x.and_then(|x| scaled(1000, x))),
                ),
                DataType::Timestamp(TimeUnit::Nanosecond, _) => v.extend(
                    a.as_primitive::<TimestampNanosecondType>()
                        .iter()
                        .map(|x| x.and_then(|x| scaled(1_000_000, x))),
                ),
                DataType::Date32 => {
                    push_prim::<Date32Type>(v, a, |d| i64::from(d).checked_mul(86_400_000));
                }
                _ => push_prim::<Date64Type>(v, a, Some),
            }
        }
        Acc::Str(v) => match a.data_type() {
            DataType::Utf8 => v.extend(a.as_string::<i32>().iter().map(|s| s.map(str::to_string))),
            DataType::LargeUtf8 => {
                v.extend(a.as_string::<i64>().iter().map(|s| s.map(str::to_string)));
            }
            DataType::Utf8View => {
                v.extend(a.as_string_view().iter().map(|s| s.map(str::to_string)));
            }
            _ => {
                let fmt = ArrayFormatter::try_new(a, &FormatOptions::default()).map_err(corrupt)?;
                for i in 0..a.len() {
                    if a.is_null(i) {
                        v.push(None);
                    } else {
                        v.push(Some(fmt.value(i).to_string()));
                    }
                    if i.is_multiple_of(65_536) {
                        ctx.check_cancelled()?;
                    }
                }
            }
        },
    }
    Ok(())
}

fn finish(acc: Acc) -> Column {
    match acc {
        Acc::Bool(v) => Column::Bool(v),
        Acc::Int(v) => Column::Int(v),
        Acc::UInt(v) => {
            if v.iter().flatten().all(|x| i64::try_from(*x).is_ok()) {
                Column::Int(
                    v.into_iter()
                        .map(|x| x.and_then(|x| i64::try_from(x).ok()))
                        .collect(),
                )
            } else {
                Column::Str(v.into_iter().map(|x| x.map(|x| x.to_string())).collect())
            }
        }
        Acc::Float(v) => Column::Float(v),
        Acc::Str(v) => Column::Str(v),
        Acc::Date(v) => Column::DateTime(v),
    }
}

fn check_sizes(ctx: &Ctx, meta: &parquet::file::metadata::ParquetMetaData) -> Result<()> {
    let mut compressed = 0u64;
    let mut uncompressed = 0u64;
    for rg in meta.row_groups() {
        for c in rg.columns() {
            compressed = compressed.saturating_add(u64::try_from(c.compressed_size()).unwrap_or(0));
            uncompressed = uncompressed
                .saturating_add(u64::try_from(c.uncompressed_size()).unwrap_or(u64::MAX));
        }
    }
    ctx.limits.check_decompressed(uncompressed, compressed)
}

/// Decode a Parquet file into a one-sheet table.
pub(crate) fn decode(ctx: &Ctx, blob: &Blob) -> Result<Table> {
    ctx.limits.check_input(blob.data.len() as u64)?;
    let builder = ParquetRecordBatchReaderBuilder::try_new(blob.data.clone()).map_err(corrupt)?;
    let meta = builder.metadata().clone();
    let rows = u64::try_from(meta.file_metadata().num_rows())
        .map_err(|_| corrupt("negative row count"))?;
    let schema = builder.schema().clone();
    check_cells(ctx, rows.saturating_mul(schema.fields().len() as u64))?;
    check_sizes(ctx, &meta)?;
    let name = meta
        .file_metadata()
        .key_value_metadata()
        .and_then(|kv| kv.iter().find(|k| k.key == SHEET_KEY))
        .and_then(|k| k.value.clone())
        .or_else(|| blob.stem().map(str::to_string))
        .unwrap_or_else(|| "Sheet1".to_string());
    let mut accs: Vec<Acc> = schema
        .fields()
        .iter()
        .map(|f| acc_for(f.data_type()))
        .collect();
    let reader = builder.with_batch_size(8192).build().map_err(corrupt)?;
    let mut lossy_time = false;
    let mut done = 0u64;
    for batch in reader {
        ctx.check_cancelled()?;
        let batch = batch.map_err(corrupt)?;
        done = done.saturating_add(batch.num_rows() as u64);
        check_cells(ctx, done.saturating_mul(accs.len() as u64))?;
        for (acc, col) in accs.iter_mut().zip(batch.columns()) {
            append(ctx, acc, col, &mut lossy_time)?;
        }
        ctx.progress(done, rows, "row");
    }
    if lossy_time {
        ctx.warn(
            "W-SHEET-PRECISION",
            "timestamps finer than a millisecond were truncated to milliseconds",
        );
    }
    let columns = schema
        .fields()
        .iter()
        .zip(accs)
        .map(|(f, a)| (f.name().clone(), finish(a)))
        .collect();
    Ok(Table {
        sheets: vec![Sheet { name, columns }],
    })
}

/// Encode the first sheet (or the one named) as Parquet.
pub(crate) fn encode(ctx: &Ctx, table: &Table, sheet: Option<&str>) -> Result<Vec<u8>> {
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
                "Parquet holds one table; wrote sheet `{}` and dropped {} other sheet(s)",
                s.name,
                table.sheets.len() - 1
            ),
        );
    }
    let rows = sheet_rows(s);
    let pad = |n: usize| rows.saturating_sub(n);
    let mut fields = Vec::with_capacity(s.columns.len());
    let mut arrays: Vec<ArrayRef> = Vec::with_capacity(s.columns.len());
    for (name, col) in &s.columns {
        let (dt, arr): (DataType, ArrayRef) = match col {
            Column::Bool(v) => {
                let mut v = v.clone();
                v.extend(std::iter::repeat_n(None, pad(v.len())));
                (DataType::Boolean, Arc::new(BooleanArray::from(v)))
            }
            Column::Int(v) => {
                let mut v = v.clone();
                v.extend(std::iter::repeat_n(None, pad(v.len())));
                (DataType::Int64, Arc::new(Int64Array::from(v)))
            }
            Column::Float(v) => {
                let mut v = v.clone();
                v.extend(std::iter::repeat_n(None, pad(v.len())));
                (DataType::Float64, Arc::new(Float64Array::from(v)))
            }
            Column::Str(v) => {
                let mut refs: Vec<Option<&str>> = v.iter().map(|s| s.as_deref()).collect();
                refs.extend(std::iter::repeat_n(None, pad(refs.len())));
                (DataType::Utf8, Arc::new(StringArray::from(refs)))
            }
            Column::DateTime(v) => {
                let mut v = v.clone();
                v.extend(std::iter::repeat_n(None, pad(v.len())));
                let a = TimestampMillisecondArray::from(v).with_timezone("UTC");
                (
                    DataType::Timestamp(TimeUnit::Millisecond, Some("UTC".into())),
                    Arc::new(a),
                )
            }
        };
        fields.push(Field::new(name, dt, true));
        arrays.push(arr);
        ctx.check_cancelled()?;
    }
    let schema = Arc::new(Schema::new(fields));
    let batch = if arrays.is_empty() {
        RecordBatch::new_empty(schema.clone())
    } else {
        RecordBatch::try_new(schema.clone(), arrays)
            .map_err(|e| OxiError::internal(format!("arrow batch: {e}")))?
    };
    let props = WriterProperties::builder()
        .set_compression(Compression::SNAPPY)
        .set_created_by("oxibench".to_string())
        .set_key_value_metadata(Some(vec![KeyValue::new(
            SHEET_KEY.to_string(),
            s.name.clone(),
        )]))
        .build();
    let mut w = ArrowWriter::try_new(Vec::new(), schema, Some(props))
        .map_err(|e| OxiError::internal(format!("parquet writer: {e}")))?;
    w.write(&batch)
        .map_err(|e| OxiError::internal(format!("parquet write: {e}")))?;
    w.into_inner()
        .map_err(|e| OxiError::internal(format!("parquet write: {e}")))
}

/// Probe details for a Parquet file: footer metadata only.
pub(crate) fn probe(ctx: &Ctx, blob: &Blob) -> Result<Map<String, Json>> {
    ctx.limits.check_input(blob.data.len() as u64)?;
    let builder = ParquetRecordBatchReaderBuilder::try_new(blob.data.clone()).map_err(corrupt)?;
    let meta = builder.metadata();
    let fm = meta.file_metadata();
    let columns: Vec<Json> = builder
        .schema()
        .fields()
        .iter()
        .map(|f| json!({"name": f.name(), "type": f.data_type().to_string()}))
        .collect();
    let name = fm
        .key_value_metadata()
        .and_then(|kv| kv.iter().find(|k| k.key == SHEET_KEY))
        .and_then(|k| k.value.clone())
        .or_else(|| blob.stem().map(str::to_string))
        .unwrap_or_else(|| "Sheet1".to_string());
    let mut d = Map::new();
    d.insert("sheet_count".into(), json!(1));
    d.insert(
        "sheets".into(),
        json!([{"name": name, "rows": fm.num_rows(), "columns": columns.len()}]),
    );
    d.insert("columns".into(), Json::Array(columns));
    d.insert("row_groups".into(), json!(meta.num_row_groups()));
    if let Some(c) = fm.created_by() {
        d.insert("application".into(), Json::String(c.to_string()));
    }
    d.insert("macros".into(), Json::Bool(false));
    Ok(d)
}

#[derive(ToolOptions)]
struct ParquetEncodeOpts {
    /// Sheet to write, by name or 1-based number; default the first
    sheet: Option<String>,
}

/// `sheet.decode.parquet`
pub(crate) struct DecodeParquet;
impl Tool for DecodeParquet {
    fn id(&self) -> &'static str {
        "sheet.decode.parquet"
    }
    fn summary(&self) -> &'static str {
        "Read an Apache Parquet file"
    }
    fn signature(&self) -> Signature {
        Signature::decode(PARQUET, IrKind::Table)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let blob = one_blob(inputs)?;
        Ok(vec![decode(ctx, &blob)?.into()])
    }
}

/// `sheet.encode.parquet`
pub(crate) struct EncodeParquet;
impl Tool for EncodeParquet {
    fn id(&self) -> &'static str {
        "sheet.encode.parquet"
    }
    fn summary(&self) -> &'static str {
        "Write the first sheet as Apache Parquet (types kept)"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Table, PARQUET)
    }
    fn options(&self) -> &'static OptionSchema {
        ParquetEncodeOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = ParquetEncodeOpts::from_options(opts)?;
        let table = one_table(inputs)?;
        Ok(vec![
            Blob::new(encode(ctx, &table, o.sheet.as_deref())?, PARQUET).into(),
        ])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;

    fn ctx() -> Ctx {
        let mut reg = Registry::new();
        crate::register(&mut reg);
        Ctx::new(Arc::new(reg))
    }

    fn sample() -> Table {
        Table {
            sheets: vec![Sheet {
                name: "Data".into(),
                columns: vec![
                    (
                        "b".into(),
                        Column::Bool(vec![Some(true), None, Some(false)]),
                    ),
                    ("i".into(), Column::Int(vec![Some(i64::MIN), Some(0), None])),
                    ("f".into(), Column::Float(vec![Some(1.5), None, Some(-2.0)])),
                    (
                        "s".into(),
                        Column::Str(vec![Some("x".into()), Some(String::new()), None]),
                    ),
                    (
                        "d".into(),
                        Column::DateTime(vec![None, Some(1_700_000_000_123), Some(-1)]),
                    ),
                ],
            }],
        }
    }

    #[test]
    fn round_trip_is_lossless() {
        let ctx = ctx();
        let bytes = encode(&ctx, &sample(), None).unwrap();
        assert_eq!(&bytes[..4], b"PAR1");
        let back = decode(&ctx, &Blob::new(bytes, PARQUET)).unwrap();
        assert_eq!(back, sample());
        assert!(!EncodeParquet.estimate(None).lossy);
    }

    #[test]
    fn probe_reads_the_footer() {
        let ctx = ctx();
        let bytes = encode(&ctx, &sample(), None).unwrap();
        let d = probe(&ctx, &Blob::new(bytes, PARQUET)).unwrap();
        assert_eq!(d["sheets"][0]["rows"], 3);
        assert_eq!(d["sheets"][0]["name"], "Data");
        assert!(
            d["columns"][4]["type"]
                .as_str()
                .unwrap()
                .starts_with("Timestamp")
        );
    }

    #[test]
    fn malformed_and_limited_input_fail() {
        let ctx = ctx();
        let e = decode(&ctx, &Blob::new(&b"PAR1 not really PAR1"[..], PARQUET)).unwrap_err();
        assert_eq!(e.code, "E-SHEET-PARQUET");
        let bytes = encode(&ctx, &sample(), None).unwrap();
        let e = decode(&ctx, &Blob::new(bytes[..bytes.len() / 2].to_vec(), PARQUET)).unwrap_err();
        assert_eq!(e.code, "E-SHEET-PARQUET");
        let mut low = ctx.clone();
        low.limits.max_decompressed_bytes = 64 * 4;
        let e = decode(&low, &Blob::new(bytes, PARQUET)).unwrap_err();
        assert_eq!(e.code, "E-LIMIT-DECOMPRESSED");
    }
}
