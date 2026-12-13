//! Shared test helpers.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::format::{CSV, JSON, NDJSON, TOML, XML, YAML};
use oxi_core::ir::{Column, Data, Sheet, Table};
use oxi_core::{
    Blob, Ctx, Event, FormatId, IrKind, Kind, OxiError, Registry, Reporter, Result, Signature,
    Tool, Value,
};
use std::sync::{Arc, Mutex};

/// Collects warning codes.
#[derive(Default)]
pub struct Warnings(pub Mutex<Vec<String>>);

impl Reporter for Warnings {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, .. } = event {
            self.0.lock().unwrap().push(code);
        }
    }
}

pub fn registry() -> Registry {
    let mut reg = Registry::new();
    oxi_data::register(&mut reg);
    reg
}

pub fn ctx() -> Ctx {
    Ctx::new(Arc::new(registry()))
}

/// A context that records warnings.
pub fn ctx_warn() -> (Ctx, Arc<Warnings>) {
    let w = Arc::new(Warnings::default());
    let mut c = ctx();
    c.reporter = w.clone();
    (c, w)
}

pub fn blob(text: &str, fmt: FormatId) -> Value {
    Value::Bytes(Blob::new(text.as_bytes().to_vec(), fmt))
}

pub fn decode_with(ctx: &Ctx, text: &[u8], fmt: FormatId, opts: serde_json::Value) -> Result<Data> {
    let v = Value::Bytes(Blob::new(text.to_vec(), fmt));
    let map = opts.as_object().cloned().unwrap_or_default();
    let tool = ctx.registry.get(&format!("data.decode.{fmt}")).unwrap();
    let resolved = tool.options().resolve(&map)?;
    let mut out = tool.run(ctx, vec![v], &resolved)?;
    out.pop().unwrap().into_data()
}

pub fn decode(text: &str, fmt: FormatId) -> Result<Data> {
    decode_with(&ctx(), text.as_bytes(), fmt, serde_json::json!({}))
}

pub fn encode_with(ctx: &Ctx, d: &Data, fmt: FormatId, opts: serde_json::Value) -> Result<String> {
    let map = opts.as_object().cloned().unwrap_or_default();
    let tool = ctx.registry.get(&format!("data.encode.{fmt}")).unwrap();
    let resolved = tool.options().resolve(&map)?;
    let mut out = tool.run(ctx, vec![Value::from(d.clone())], &resolved)?;
    let blob = out.pop().unwrap().into_blob()?;
    Ok(String::from_utf8(blob.data.to_vec()).unwrap())
}

pub fn encode(d: &Data, fmt: FormatId) -> Result<String> {
    encode_with(&ctx(), d, fmt, serde_json::json!({}))
}

/// Run a tool by id with raw options.
pub fn run(ctx: &Ctx, id: &str, inputs: Vec<Value>, opts: serde_json::Value) -> Result<Vec<Value>> {
    let tool = ctx.registry.get(id).unwrap();
    let map = opts.as_object().cloned().unwrap_or_default();
    let resolved = tool.options().resolve(&map)?;
    let sig = tool.signature();
    let inputs = inputs
        .into_iter()
        .map(|v| {
            if sig.input == Kind::Any {
                Ok(v)
            } else {
                ctx.convert(v, sig.input)
            }
        })
        .collect::<Result<Vec<_>>>()?;
    tool.run(ctx, inputs, &resolved)
}

pub fn j(v: serde_json::Value) -> Data {
    Data::from(v)
}

pub fn obj(entries: &[(&str, Data)]) -> Data {
    Data::Object(
        entries
            .iter()
            .map(|(k, v)| ((*k).to_string(), v.clone()))
            .collect(),
    )
}

pub fn keys(d: &Data) -> Vec<String> {
    match d {
        Data::Object(e) => e.iter().map(|(k, _)| k.clone()).collect(),
        _ => vec![],
    }
}

pub fn get<'a>(d: &'a Data, key: &str) -> &'a Data {
    match d {
        Data::Object(e) => &e.iter().find(|(k, _)| k == key).unwrap().1,
        _ => panic!("not an object: {d:?}"),
    }
}

pub fn code(r: Result<impl std::fmt::Debug>) -> String {
    r.unwrap_err().code.clone()
}

pub const DATA_FORMATS: [FormatId; 5] = [JSON, NDJSON, YAML, TOML, XML];

// ---- a toy CSV codec standing in for the spreadsheet family ----

/// `sheet.decode.csv`: header row, then rows; ints, floats, else strings.
pub struct CsvDecode;
/// `sheet.encode.csv`.
pub struct CsvEncode;

impl Tool for CsvDecode {
    fn id(&self) -> &'static str {
        "sheet.decode.csv"
    }
    fn summary(&self) -> &'static str {
        "toy"
    }
    fn signature(&self) -> Signature {
        Signature::decode(CSV, IrKind::Table)
    }
    fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let blob = inputs.into_iter().next().unwrap().into_blob()?;
        let text = String::from_utf8(blob.data.to_vec()).map_err(|_| OxiError::internal("utf8"))?;
        let mut lines = text.lines();
        let header: Vec<String> = lines
            .next()
            .unwrap_or("")
            .split(',')
            .map(String::from)
            .collect();
        let rows: Vec<Vec<String>> = lines
            .map(|l| l.split(',').map(String::from).collect())
            .collect();
        let mut columns = Vec::new();
        for (i, name) in header.iter().enumerate() {
            let cells: Vec<Option<String>> = rows
                .iter()
                .map(|r| r.get(i).filter(|s| !s.is_empty()).cloned())
                .collect();
            let col = if cells.iter().flatten().all(|c| c.parse::<i64>().is_ok()) {
                Column::Int(
                    cells
                        .iter()
                        .map(|c| c.as_ref().map(|s| s.parse().unwrap()))
                        .collect(),
                )
            } else if cells.iter().flatten().all(|c| c.parse::<f64>().is_ok()) {
                Column::Float(
                    cells
                        .iter()
                        .map(|c| c.as_ref().map(|s| s.parse().unwrap()))
                        .collect(),
                )
            } else {
                Column::Str(cells)
            };
            columns.push((name.clone(), col));
        }
        Ok(vec![Value::from(Table {
            sheets: vec![Sheet {
                name: "Sheet1".into(),
                columns,
            }],
        })])
    }
}

impl Tool for CsvEncode {
    fn id(&self) -> &'static str {
        "sheet.encode.csv"
    }
    fn summary(&self) -> &'static str {
        "toy"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Table, CSV)
    }
    fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let t = inputs.into_iter().next().unwrap().into_table()?;
        let sheet = &t.sheets[0];
        let mut out = sheet
            .columns
            .iter()
            .map(|(n, _)| n.clone())
            .collect::<Vec<_>>()
            .join(",");
        out.push('\n');
        for r in 0..sheet.rows() {
            let cells: Vec<String> = sheet
                .columns
                .iter()
                .map(|(_, c)| match c {
                    Column::Int(v) => v[r].map(|x| x.to_string()).unwrap_or_default(),
                    Column::Float(v) => v[r].map(|x| format!("{x:?}")).unwrap_or_default(),
                    Column::Bool(v) => v[r].map(|x| x.to_string()).unwrap_or_default(),
                    Column::Str(v) => v[r].clone().unwrap_or_default(),
                    Column::DateTime(v) => v[r].map(|x| x.to_string()).unwrap_or_default(),
                })
                .collect();
            out.push_str(&cells.join(","));
            out.push('\n');
        }
        Ok(vec![Value::Bytes(Blob::new(out.into_bytes(), CSV))])
    }
}

pub fn ctx_with_csv() -> Ctx {
    let mut reg = registry();
    reg.add(CsvDecode);
    reg.add(CsvEncode);
    Ctx::new(Arc::new(reg))
}
