//! User tools: `data.format`, `data.minify`, `data.validate`, `data.query`,
//! `data.diff`, `data.merge` and `data.sort-keys`.

use crate::codecs::{decode, encode};
use crate::model::{DecodeCfg, EncodeCfg, Fmt, pointer_push, sort_keys};
use oxi_core::ir::Data;
use oxi_core::{
    Blob, Cost, Ctx, ErrorKind, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport,
    Registry, Result, Role, Signature, Tool, ToolOptions, Value,
};
use std::collections::{HashMap, HashSet};

pub(crate) fn register(reg: &mut Registry) {
    reg.add(Format);
    reg.add(Minify);
    reg.add(Validate);
    reg.add(Query);
    reg.add(Diff);
    reg.add(Merge);
    reg.add(SortKeys);
}

fn data_kind() -> Kind {
    Kind::Ir(IrKind::Data)
}

/// The data format of a blob, or `E-DATA-FORMAT`.
fn blob_fmt(ctx: &Ctx, blob: &Blob, tool: &str) -> Result<Fmt> {
    let id = ctx.format_of(blob)?;
    Fmt::from_id(id).ok_or_else(|| {
        OxiError::unsupported(
            "E-DATA-FORMAT",
            format!("{tool} works on JSON, NDJSON, YAML, TOML and XML files, not {id}"),
        )
    })
}

/// Decode a blob, re-encode it in the same format with `cfg`.
fn reformat(ctx: &Ctx, inputs: Vec<Value>, cfg: &EncodeCfg, tool: &str) -> Result<Vec<Value>> {
    let mut out = Vec::with_capacity(inputs.len());
    for input in inputs {
        let blob = input.into_blob()?;
        let fmt = blob_fmt(ctx, &blob, tool)?;
        let d = decode(ctx, fmt, &blob.data, &DecodeCfg::default())?;
        let bytes = encode(ctx, fmt, &d, cfg)?;
        let mut res = Blob::new(bytes, fmt.id());
        res.name = blob.name;
        out.push(Value::Bytes(res));
    }
    Ok(out)
}

// ---------------------------------------------------------------- format / minify

#[derive(ToolOptions)]
struct FormatOpts {
    /// Spaces per indentation level (JSON and XML; YAML always uses 2)
    #[opt(default = 2, range = 1..=16, positional)]
    indent: u32,
    /// Sort object keys
    sort_keys: bool,
}

struct Format;

impl Tool for Format {
    fn id(&self) -> &'static str {
        "data.format"
    }
    fn summary(&self) -> &'static str {
        "Pretty-print a JSON, NDJSON, YAML, TOML or XML file in its own format"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Any)
    }
    fn options(&self) -> &'static OptionSchema {
        FormatOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = FormatOpts::from_options(opts)?;
        let cfg = EncodeCfg {
            indent: o.indent as usize,
            sort_keys: o.sort_keys,
            ..EncodeCfg::default()
        };
        reformat(ctx, inputs, &cfg, self.id())
    }
}

struct Minify;

impl Tool for Minify {
    fn id(&self) -> &'static str {
        "data.minify"
    }
    fn summary(&self) -> &'static str {
        "Remove insignificant whitespace (YAML becomes one-line flow style)"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Any)
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let cfg = EncodeCfg {
            indent: 0,
            ..EncodeCfg::default()
        };
        reformat(ctx, inputs, &cfg, self.id())
    }
}

// ---------------------------------------------------------------- validate

#[derive(ToolOptions)]
struct ValidateOpts {
    /// The JSON Schema itself, as JSON or YAML text; without it the last input is the schema
    schema: Option<String>,
    /// Fail the run (exit code 4) when any document is invalid
    strict: bool,
}

struct Validate;

/// Most violations listed per document.
const MAX_VIOLATIONS: usize = 10_000;

fn to_json(d: &Data) -> serde_json::Value {
    serde_json::Value::from(d.clone())
}

impl Tool for Validate {
    fn id(&self) -> &'static str {
        "data.validate"
    }
    fn summary(&self) -> &'static str {
        "Validate documents against a JSON Schema (draft 2020-12 by default), listing every violation"
    }
    fn signature(&self) -> Signature {
        Signature::new(data_kind(), data_kind(), Role::Inspect).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        ValidateOpts::schema()
    }
    fn run(&self, ctx: &Ctx, mut inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ValidateOpts::from_options(opts)?;
        let schema = match &o.schema {
            Some(text) => parse_schema_text(ctx, text)?,
            None => {
                if inputs.len() < 2 {
                    return Err(OxiError::usage(
                        "E-DATA-SCHEMA-MISSING",
                        "data.validate needs a schema: pass --schema '<schema text>' or give the schema as the last input",
                    ));
                }
                let last = inputs
                    .pop()
                    .ok_or_else(|| OxiError::internal("no schema input"))?;
                last.as_data()?.clone()
            }
        };
        let validator = jsonschema::validator_for(&to_json(&schema)).map_err(|e| {
            OxiError::corrupt(
                "E-DATA-SCHEMA-BAD",
                format!("the schema itself is invalid: {e}"),
            )
            .with_hint("remote and file $ref targets are never fetched; inline them with $defs")
        })?;
        let mut reports = Vec::with_capacity(inputs.len());
        let mut failures: Vec<String> = Vec::new();
        for (n, input) in inputs.iter().enumerate() {
            ctx.check_cancelled()?;
            ctx.progress(n as u64, inputs.len() as u64, "file");
            let instance = to_json(input.as_data()?);
            let mut errors = Vec::new();
            let mut total = 0usize;
            for err in validator.iter_errors(&instance) {
                total += 1;
                if errors.len() >= MAX_VIOLATIONS {
                    continue;
                }
                let path = err.instance_path().as_str().to_string();
                let message = err.to_string();
                if failures.len() < 5 {
                    let at = if path.is_empty() { "/" } else { path.as_str() };
                    failures.push(format!("{at}: {message}"));
                }
                errors.push(Data::Object(vec![
                    ("instance_path".into(), Data::String(path)),
                    (
                        "schema_path".into(),
                        Data::String(err.schema_path().as_str().to_string()),
                    ),
                    ("message".into(), Data::String(message)),
                ]));
            }
            if total > MAX_VIOLATIONS {
                ctx.warn(
                    "W-DATA-SCHEMA-TRUNCATED",
                    format!(
                        "{total} violations found; the report lists the first {MAX_VIOLATIONS}"
                    ),
                );
            }
            reports.push(Value::from(Data::Object(vec![
                ("valid".into(), Data::Bool(total == 0)),
                ("error_count".into(), Data::Int(total as i64)),
                ("errors".into(), Data::Array(errors)),
            ])));
        }
        if o.strict && !failures.is_empty() {
            return Err(OxiError::new(
                ErrorKind::Corrupt,
                "E-DATA-SCHEMA-INVALID",
                format!(
                    "the document does not match the schema: {}",
                    failures.join("; ")
                ),
            ));
        }
        Ok(reports)
    }
}

/// Parse schema text given in an option: JSON first, then YAML.
fn parse_schema_text(ctx: &Ctx, text: &str) -> Result<Data> {
    let cfg = DecodeCfg::default();
    decode(ctx, Fmt::Json, text.as_bytes(), &cfg)
        .or_else(|_| decode(ctx, Fmt::Yaml, text.as_bytes(), &cfg))
        .map_err(|e| {
            OxiError::usage(
                "E-DATA-SCHEMA-PARSE",
                format!("the schema option is neither JSON nor YAML: {}", e.message),
            )
            .with_hint("the schema option takes the schema text itself; pass a schema file as the last input instead")
        })
}

// ---------------------------------------------------------------- query

#[derive(ToolOptions)]
struct QueryOpts {
    /// JSONPath expression (RFC 9535), such as $.store.book[?@.price < 10].title
    #[opt(required, positional)]
    path: String,
    /// Return {path, value} objects with each match's normalized path
    with_paths: bool,
    /// Return the first match itself instead of an array (null when nothing matches)
    first: bool,
}

struct Query;

/// Longest accepted JSONPath expression, and deepest bracket nesting in it.
const MAX_PATH_LEN: usize = 4096;

impl Tool for Query {
    fn id(&self) -> &'static str {
        "data.query"
    }
    fn summary(&self) -> &'static str {
        "Select values with a JSONPath expression (RFC 9535); returns an array of matches"
    }
    fn signature(&self) -> Signature {
        Signature::transform(data_kind())
    }
    fn options(&self) -> &'static OptionSchema {
        QueryOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = QueryOpts::from_options(opts)?;
        let path = compile_path(ctx, &o.path)?;
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            ctx.check_cancelled()?;
            let doc = to_json(input.as_data()?);
            let located = path.query_located(&doc);
            let result = if o.first {
                located
                    .first()
                    .map(|n| match_value(n.location().to_string(), n.node(), o.with_paths))
                    .unwrap_or(Data::Null)
            } else {
                Data::Array(
                    located
                        .iter()
                        .map(|n| match_value(n.location().to_string(), n.node(), o.with_paths))
                        .collect(),
                )
            };
            out.push(Value::from(result));
        }
        Ok(out)
    }
}

fn match_value(path: String, v: &serde_json::Value, with_paths: bool) -> Data {
    let value = Data::from(v.clone());
    if with_paths {
        Data::Object(vec![
            ("path".into(), Data::String(path)),
            ("value".into(), value),
        ])
    } else {
        value
    }
}

fn compile_path(ctx: &Ctx, text: &str) -> Result<serde_json_path::JsonPath> {
    if text.len() > MAX_PATH_LEN {
        return Err(OxiError::usage(
            "E-DATA-QUERY-PARSE",
            format!("the JSONPath expression is longer than {MAX_PATH_LEN} characters"),
        ));
    }
    // The JSONPath parser is recursive: bound nesting before it runs.
    let mut depth = 0u32;
    let mut max = 0u32;
    for c in text.chars() {
        match c {
            '[' | '(' => {
                depth += 1;
                max = max.max(depth);
            }
            ']' | ')' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    ctx.limits.check_depth(max)?;
    serde_json_path::JsonPath::parse(text).map_err(|e| {
        OxiError::usage(
            "E-DATA-QUERY-PARSE",
            format!("invalid JSONPath expression: {e}"),
        )
        .with_hint("JSONPath starts with $, for example $.items[*].name or $..id")
    })
}

// ---------------------------------------------------------------- diff

#[derive(ToolOptions)]
struct DiffOpts {
    /// report: a structural change list; patch: an RFC 6902 JSON Patch that turns the first input into the second
    #[opt(default = "report", choices = ["report", "patch"])]
    output: String,
}

struct Diff;

impl Tool for Diff {
    fn id(&self) -> &'static str {
        "data.diff"
    }
    fn summary(&self) -> &'static str {
        "Compare two documents structurally; report changes or produce a JSON Patch"
    }
    fn signature(&self) -> Signature {
        Signature::new(data_kind(), data_kind(), Role::Inspect).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        DiffOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = DiffOpts::from_options(opts)?;
        let [a, b] = inputs.as_slice() else {
            return Err(OxiError::usage(
                "E-DATA-DIFF-INPUTS",
                format!(
                    "data.diff compares exactly two documents, got {}",
                    inputs.len()
                ),
            ));
        };
        let (a, b) = (a.as_data()?, b.as_data()?);
        let mut changes = Vec::new();
        diff(ctx, a, b, "", &mut changes)?;
        let result = if o.output == "patch" {
            Data::Array(changes.into_iter().map(Change::into_patch).collect())
        } else {
            let count = |op: &str| changes.iter().filter(|c| c.op == op).count() as i64;
            let summary = Data::Object(vec![
                ("added".into(), Data::Int(count("add"))),
                ("removed".into(), Data::Int(count("remove"))),
                ("changed".into(), Data::Int(count("replace"))),
            ]);
            Data::Object(vec![
                ("equal".into(), Data::Bool(changes.is_empty())),
                ("summary".into(), summary),
                (
                    "changes".into(),
                    Data::Array(changes.into_iter().map(Change::into_report).collect()),
                ),
            ])
        };
        Ok(vec![Value::from(result)])
    }
}

struct Change {
    op: &'static str,
    path: String,
    old: Option<Data>,
    new: Option<Data>,
}

impl Change {
    fn into_patch(self) -> Data {
        let mut obj = vec![
            ("op".into(), Data::String(self.op.into())),
            ("path".into(), Data::String(self.path)),
        ];
        if let Some(v) = self.new {
            obj.push(("value".into(), v));
        }
        Data::Object(obj)
    }
    fn into_report(self) -> Data {
        let mut obj = vec![
            ("op".into(), Data::String(self.op.into())),
            ("path".into(), Data::String(self.path)),
        ];
        if let Some(v) = self.old {
            obj.push(("old".into(), v));
        }
        if let Some(v) = self.new {
            obj.push(("new".into(), v));
        }
        Data::Object(obj)
    }
}

/// Structural diff. Objects compare by key, arrays by index; an int and a float
/// are different values. Array removals are listed from the end so the patch
/// applies in order.
fn diff(ctx: &Ctx, a: &Data, b: &Data, path: &str, out: &mut Vec<Change>) -> Result<()> {
    match (a, b) {
        (Data::Object(ea), Data::Object(eb)) => {
            ctx.limits
                .check_depth(path.matches('/').count() as u32 + 1)?;
            let in_b: HashMap<&str, &Data> = eb.iter().map(|(k, v)| (k.as_str(), v)).collect();
            let in_a: HashSet<&str> = ea.iter().map(|(k, _)| k.as_str()).collect();
            for (k, va) in ea {
                let here = pointer_push(path, k);
                match in_b.get(k.as_str()) {
                    Some(vb) => diff(ctx, va, vb, &here, out)?,
                    None => out.push(Change {
                        op: "remove",
                        path: here,
                        old: Some(va.clone()),
                        new: None,
                    }),
                }
            }
            for (k, vb) in eb {
                if !in_a.contains(k.as_str()) {
                    out.push(Change {
                        op: "add",
                        path: pointer_push(path, k),
                        old: None,
                        new: Some(vb.clone()),
                    });
                }
            }
        }
        (Data::Array(ia), Data::Array(ib)) => {
            ctx.limits
                .check_depth(path.matches('/').count() as u32 + 1)?;
            let common = ia.len().min(ib.len());
            for i in 0..common {
                if let (Some(x), Some(y)) = (ia.get(i), ib.get(i)) {
                    diff(ctx, x, y, &pointer_push(path, &i.to_string()), out)?;
                }
            }
            for i in (common..ia.len()).rev() {
                out.push(Change {
                    op: "remove",
                    path: pointer_push(path, &i.to_string()),
                    old: ia.get(i).cloned(),
                    new: None,
                });
            }
            for i in common..ib.len() {
                out.push(Change {
                    op: "add",
                    path: pointer_push(path, &i.to_string()),
                    old: None,
                    new: ib.get(i).cloned(),
                });
            }
        }
        _ if same(a, b) => {}
        _ => out.push(Change {
            op: "replace",
            path: path.to_string(),
            old: Some(a.clone()),
            new: Some(b.clone()),
        }),
    }
    Ok(())
}

/// Equality where NaN equals NaN, so a document always equals itself.
fn same(a: &Data, b: &Data) -> bool {
    match (a, b) {
        (Data::Float(x), Data::Float(y)) => x == y || (x.is_nan() && y.is_nan()),
        _ => a == b,
    }
}

// ---------------------------------------------------------------- merge

#[derive(ToolOptions)]
struct MergeOpts {
    /// How arrays combine: replace (later wins), concat (append), merge (deep-merge by index), union (append items not already present)
    #[opt(default = "replace", choices = ["replace", "concat", "merge", "union"])]
    arrays: String,
}

struct Merge;

impl Tool for Merge {
    fn id(&self) -> &'static str {
        "data.merge"
    }
    fn summary(&self) -> &'static str {
        "Deep-merge documents left to right: objects merge by key, later scalars win"
    }
    fn signature(&self) -> Signature {
        Signature::transform(data_kind()).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        MergeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = MergeOpts::from_options(opts)?;
        let mut iter = inputs.into_iter();
        let mut acc = match iter.next() {
            Some(v) => v.into_data()?,
            None => {
                return Err(OxiError::usage(
                    "E-DATA-MERGE-INPUTS",
                    "data.merge needs at least one input",
                ));
            }
        };
        for (n, v) in iter.enumerate() {
            ctx.check_cancelled()?;
            ctx.progress(n as u64 + 1, 0, "file");
            let next = v.into_data()?;
            acc = merge(ctx, acc, next, &o.arrays, 1)?;
        }
        Ok(vec![Value::from(acc)])
    }
}

fn merge(ctx: &Ctx, a: Data, b: Data, arrays: &str, level: u32) -> Result<Data> {
    Ok(match (a, b) {
        (Data::Object(mut ea), Data::Object(eb)) => {
            ctx.limits.check_depth(level)?;
            for (k, vb) in eb {
                match ea.iter().position(|(ka, _)| *ka == k) {
                    Some(i) => {
                        if let Some(slot) = ea.get_mut(i) {
                            let va = std::mem::take(&mut slot.1);
                            slot.1 = merge(ctx, va, vb, arrays, level + 1)?;
                        }
                    }
                    None => ea.push((k, vb)),
                }
            }
            Data::Object(ea)
        }
        (Data::Array(mut ia), Data::Array(ib)) => {
            ctx.limits.check_depth(level)?;
            match arrays {
                "concat" => {
                    ia.extend(ib);
                    Data::Array(ia)
                }
                "union" => {
                    for item in ib {
                        if !ia.iter().any(|x| same(x, &item)) {
                            ia.push(item);
                        }
                    }
                    Data::Array(ia)
                }
                "merge" => {
                    let mut out = Vec::with_capacity(ia.len().max(ib.len()));
                    let mut ib = ib.into_iter();
                    for x in ia {
                        out.push(match ib.next() {
                            Some(y) => merge(ctx, x, y, arrays, level + 1)?,
                            None => x,
                        });
                    }
                    out.extend(ib);
                    Data::Array(out)
                }
                _ => Data::Array(ib),
            }
        }
        (_, b) => b,
    })
}

// ---------------------------------------------------------------- sort-keys

#[derive(ToolOptions)]
struct SortKeysOpts {
    /// Sort only the top-level object instead of every object
    shallow: bool,
}

struct SortKeys;

impl Tool for SortKeys {
    fn id(&self) -> &'static str {
        "data.sort-keys"
    }
    fn summary(&self) -> &'static str {
        "Sort object keys alphabetically (by Unicode code point), recursively by default"
    }
    fn signature(&self) -> Signature {
        Signature::transform(data_kind())
    }
    fn options(&self) -> &'static OptionSchema {
        SortKeysOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = SortKeysOpts::from_options(opts)?;
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let mut d = input.into_data()?;
            crate::model::check_data_depth(ctx, &d)?;
            sort_keys(&mut d, !o.shallow);
            out.push(Value::from(d));
        }
        Ok(out)
    }
}
