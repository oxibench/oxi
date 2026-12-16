//! TOML through `toml_edit`, which keeps document order.

use crate::model::{EncodeCfg, pointer_push};
use oxi_core::ir::Data;
use oxi_core::{Ctx, OxiError, Result};
use toml_edit::{Array, ArrayOfTables, DocumentMut, InlineTable, Item, Table, Value};

// ---------------------------------------------------------------- decoding

/// Decode a TOML document. Datetimes become strings holding their TOML text.
pub(crate) fn decode(ctx: &Ctx, bytes: &[u8]) -> Result<Data> {
    ctx.limits.check_input(bytes.len() as u64)?;
    let text = crate::json::utf8(bytes, "TOML")?;
    // The TOML parser is recursive descent; measure bracket nesting first so a
    // hostile file fails with E-LIMIT-DEPTH before the parser sees it.
    ctx.limits.check_depth(bracket_depth(text))?;
    let doc: DocumentMut = text.parse().map_err(|e: toml_edit::TomlError| {
        let msg = e.to_string();
        if msg.contains("recursion limit") {
            return OxiError::limit("depth", format!("TOML nesting is too deep: {msg}"));
        }
        let err = OxiError::corrupt("E-DATA-TOML-PARSE", format!("invalid TOML: {}", msg.trim()));
        match e.span() {
            Some(span) => err.at_offset(span.start as u64),
            None => err,
        }
    })?;
    table(ctx, doc.as_table(), 1)
}

fn table(ctx: &Ctx, t: &Table, level: u32) -> Result<Data> {
    ctx.limits.check_depth(level)?;
    let mut out = Vec::with_capacity(t.len());
    for (k, item) in t.iter() {
        if let Some(v) = item_value(ctx, item, level)? {
            out.push((k.to_string(), v));
        }
    }
    Ok(Data::Object(out))
}

fn item_value(ctx: &Ctx, item: &Item, level: u32) -> Result<Option<Data>> {
    Ok(match item {
        Item::None => None,
        Item::Value(v) => Some(value(ctx, v, level)?),
        Item::Table(t) => Some(table(ctx, t, level + 1)?),
        Item::ArrayOfTables(a) => {
            ctx.limits.check_depth(level + 1)?;
            let mut items = Vec::with_capacity(a.len());
            for t in a.iter() {
                items.push(table(ctx, t, level + 2)?);
            }
            Some(Data::Array(items))
        }
    })
}

fn value(ctx: &Ctx, v: &Value, level: u32) -> Result<Data> {
    Ok(match v {
        Value::String(s) => Data::String(s.value().clone()),
        Value::Integer(i) => Data::Int(*i.value()),
        Value::Float(f) => Data::Float(*f.value()),
        Value::Boolean(b) => Data::Bool(*b.value()),
        Value::Datetime(d) => Data::String(d.value().to_string()),
        Value::Array(a) => {
            ctx.limits.check_depth(level + 1)?;
            let mut items = Vec::with_capacity(a.len());
            for v in a.iter() {
                items.push(value(ctx, v, level + 1)?);
            }
            Data::Array(items)
        }
        Value::InlineTable(t) => {
            ctx.limits.check_depth(level + 1)?;
            let mut out = Vec::with_capacity(t.len());
            for (k, v) in t.iter() {
                out.push((k.to_string(), value(ctx, v, level + 1)?));
            }
            Data::Object(out)
        }
    })
}

/// Deepest nesting of `[` and `{` outside strings and comments. Table headers
/// count too, which only overstates by one or two.
pub(crate) fn bracket_depth(text: &str) -> u32 {
    let b = text.as_bytes();
    let mut i = 0usize;
    let mut depth: u32 = 0;
    let mut max: u32 = 0;
    while let Some(&c) = b.get(i) {
        match c {
            b'#' => {
                while let Some(&c) = b.get(i) {
                    if c == b'\n' {
                        break;
                    }
                    i += 1;
                }
                continue;
            }
            b'"' | b'\'' => {
                let triple = b.get(i..i + 3) == Some(&[c, c, c][..]);
                i += if triple { 3 } else { 1 };
                while let Some(&d) = b.get(i) {
                    if c == b'"' && d == b'\\' {
                        i += 2;
                        continue;
                    }
                    if d == c {
                        if !triple {
                            break;
                        }
                        if b.get(i..i + 3) == Some(&[c, c, c][..]) {
                            i += 2;
                            break;
                        }
                    }
                    if d == b'\n' && !triple {
                        break;
                    }
                    i += 1;
                }
            }
            b'[' | b'{' => {
                depth = depth.saturating_add(1);
                max = max.max(depth);
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
        i += 1;
    }
    max
}

// ---------------------------------------------------------------- encoding

/// Encode as a TOML document. A TOML document is a table: an object is written
/// as it is; any other root (a list of rows from a spreadsheet, a scalar) is
/// written under `cfg.wrap_key` with a warning, or refused without one. No value
/// may be null.
pub(crate) fn encode(ctx: &Ctx, d: &Data, cfg: &EncodeCfg) -> Result<Vec<u8>> {
    crate::model::check_data_depth(ctx, d)?;
    let wrapped;
    let entries = match (d, cfg.wrap_key.as_deref()) {
        (Data::Object(entries), _) => entries,
        (other, Some(key)) => {
            ctx.warn(
                "W-DATA-TOML-WRAPPED",
                format!(
                    "TOML documents are tables, so the {} is written under the key `{key}`",
                    crate::model::type_name(other)
                ),
            );
            wrapped = vec![(key.to_string(), other.clone())];
            &wrapped
        }
        (other, None) => {
            return Err(OxiError::corrupt(
                "E-DATA-TOML-ROOT",
                format!(
                    "TOML documents are tables, but the data is a {}",
                    crate::model::type_name(other)
                ),
            )
            .with_hint(
                "set wrap_key (such as rows) to write it under a key, wrap the value in an \
                 object, or write JSON or YAML instead",
            ));
        }
    };
    let root = build_table(entries, "", cfg)?;
    let mut doc = DocumentMut::new();
    *doc.as_table_mut() = root;
    Ok(doc.to_string().into_bytes())
}

/// An object, or a non-empty array of objects: what TOML can write as a section.
fn table_like(d: &Data) -> bool {
    match d {
        Data::Object(_) => true,
        Data::Array(items) => {
            !items.is_empty() && items.iter().all(|i| matches!(i, Data::Object(_)))
        }
        _ => false,
    }
}

fn ordered<'a>(entries: &'a [(String, Data)], cfg: &EncodeCfg) -> Vec<&'a (String, Data)> {
    let mut order: Vec<&(String, Data)> = entries.iter().collect();
    if cfg.sort_keys {
        order.sort_by(|a, b| a.0.cmp(&b.0));
    }
    order
}

fn build_table(entries: &[(String, Data)], path: &str, cfg: &EncodeCfg) -> Result<Table> {
    let order = ordered(entries, cfg);
    // Sections may only follow plain values, so anything table-like before the
    // last plain value is written inline to keep key order.
    let last_plain = order.iter().rposition(|(_, v)| !table_like(v));
    let mut t = Table::new();
    let mut has_plain = false;
    for (i, (k, v)) in order.into_iter().enumerate() {
        let here = pointer_push(path, k);
        let as_section = table_like(v) && last_plain.is_none_or(|lp| i > lp);
        let item = if as_section {
            match v {
                Data::Object(inner) => Item::Table(build_table(inner, &here, cfg)?),
                Data::Array(items) => {
                    let mut aot = ArrayOfTables::new();
                    for (n, item) in items.iter().enumerate() {
                        if let Data::Object(inner) = item {
                            aot.push(build_table(
                                inner,
                                &pointer_push(&here, &n.to_string()),
                                cfg,
                            )?);
                        }
                    }
                    Item::ArrayOfTables(aot)
                }
                _ => Item::Value(to_value(v, &here, cfg)?),
            }
        } else {
            has_plain = true;
            Item::Value(to_value(v, &here, cfg)?)
        };
        t.insert(k, item);
    }
    // A table that only holds sub-tables needs no header of its own.
    if !has_plain && !t.is_empty() {
        t.set_implicit(true);
    }
    Ok(t)
}

fn to_value(d: &Data, path: &str, cfg: &EncodeCfg) -> Result<Value> {
    Ok(match d {
        Data::Null => {
            let at = if path.is_empty() { "/" } else { path };
            return Err(OxiError::corrupt(
                "E-DATA-TOML-NULL",
                format!("TOML has no null value, but the data holds null at {at}"),
            )
            .with_hint("remove the null values, or write JSON or YAML instead"));
        }
        Data::Bool(b) => Value::from(*b),
        Data::Int(i) => Value::from(*i),
        Data::Float(f) => Value::from(*f),
        Data::String(s) => Value::from(s.as_str()),
        Data::Array(items) => {
            let mut a = Array::new();
            for (n, item) in items.iter().enumerate() {
                a.push(to_value(item, &pointer_push(path, &n.to_string()), cfg)?);
            }
            Value::Array(a)
        }
        Data::Object(entries) => {
            let mut t = InlineTable::new();
            for (k, v) in ordered(entries, cfg) {
                t.insert(k, to_value(v, &pointer_push(path, k), cfg)?);
            }
            Value::InlineTable(t)
        }
    })
}
