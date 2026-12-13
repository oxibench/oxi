//! YAML through `serde_yaml_ng`, with our own visitor so we control key order,
//! merge keys, the depth limit and the alias-expansion budget.

use crate::model::{DecodeCfg, EncodeCfg, Notes, ObjBuilder, scalar_text};
use oxi_core::ir::Data;
use oxi_core::{Ctx, OxiError, Result};
use serde::de::{self, DeserializeSeed, EnumAccess, MapAccess, SeqAccess, VariantAccess, Visitor};
use serde::ser::{SerializeMap, SerializeSeq};
use std::fmt;

// ---------------------------------------------------------------- decoding

struct State<'c> {
    ctx: &'c Ctx,
    cfg: DecodeCfg,
    notes: Notes,
    /// Nodes left before the document counts as an alias bomb.
    budget: u64,
    tags: u64,
    complex_keys: u64,
    /// The real error when the visitor aborts; serde errors cannot carry it.
    error: Option<OxiError>,
}

impl State<'_> {
    fn fail<E: de::Error>(&mut self, err: OxiError) -> E {
        let msg = err.message.clone();
        self.error = Some(err);
        E::custom(msg)
    }

    fn node<E: de::Error>(&mut self) -> std::result::Result<(), E> {
        if self.budget == 0 {
            let err = OxiError::limit(
                "ratio",
                "YAML aliases expand to far more nodes than the file holds; this looks like an alias bomb",
            );
            return Err(self.fail(err));
        }
        self.budget -= 1;
        if self.budget.is_multiple_of(65_536)
            && let Err(e) = self.ctx.check_cancelled()
        {
            return Err(self.fail(e));
        }
        Ok(())
    }

    fn big<E: de::Error>(&mut self, text: String) -> std::result::Result<Data, E> {
        match crate::json::number_value(&text, false, self.cfg.big_numbers, &mut self.notes) {
            Ok(d) => Ok(d),
            Err(e) => Err(self.fail(e)),
        }
    }
}

/// Node budget for alias expansion: the file may expand to at most
/// `max_ratio` nodes per input byte (minimum 4 KiB of input).
fn budget(ctx: &Ctx, len: usize) -> u64 {
    (len.max(4096) as u64).saturating_mul(ctx.limits.max_ratio.max(1))
}

/// Decode a YAML stream: one document gives its value, several give an array.
pub(crate) fn decode(ctx: &Ctx, bytes: &[u8], cfg: &DecodeCfg) -> Result<Data> {
    ctx.limits.check_input(bytes.len() as u64)?;
    let text = crate::json::utf8(bytes, "YAML")?;
    // libyaml slows down sharply on deep flow nesting (`{a: {a: ...`), so a
    // hostile file fails with E-LIMIT-DEPTH before the parser sees it.
    ctx.limits.check_depth(flow_depth(text))?;
    let mut st = State {
        ctx,
        cfg: *cfg,
        notes: Notes::default(),
        budget: budget(ctx, text.len()),
        tags: 0,
        complex_keys: 0,
        error: None,
    };
    let mut docs = Vec::new();
    for doc in serde_yaml_ng::Deserializer::from_str(text) {
        ctx.check_cancelled()?;
        let seed = Seed {
            st: &mut st,
            level: 0,
        };
        match seed.deserialize(doc) {
            Ok(v) => docs.push(v),
            Err(e) => return Err(st.error.take().unwrap_or_else(|| map_error(&e))),
        }
    }
    st.notes.emit(ctx, "YAML");
    if st.tags > 0 {
        ctx.warn(
            "W-DATA-YAML-TAG",
            format!(
                "{} custom YAML tag(s) were dropped; their values were kept",
                st.tags
            ),
        );
    }
    if st.complex_keys > 0 {
        ctx.warn(
            "W-DATA-YAML-KEY",
            format!(
                "{} YAML key(s) that were sequences or mappings were written as JSON text",
                st.complex_keys
            ),
        );
    }
    Ok(match docs.len() {
        0 => Data::Null,
        1 => docs.pop().unwrap_or_default(),
        n => {
            ctx.warn(
                "W-DATA-YAML-MULTIDOC",
                format!("the YAML stream holds {n} documents; they were read as an array"),
            );
            Data::Array(docs)
        }
    })
}

/// Deepest nesting of flow collections (`[`, `{`), skipping comments and quoted
/// scalars. Brackets count only where a flow collection may start, so `a[b`
/// inside a plain scalar does not. It never undercounts real flow nesting.
pub(crate) fn flow_depth(text: &str) -> u32 {
    let b = text.as_bytes();
    let starts = |p: u8| matches!(p, b'\n' | b'[' | b'{' | b',' | b':' | b'-' | b'?');
    let mut i = 0usize;
    let mut prev = b'\n';
    let (mut depth, mut max) = (0u32, 0u32);
    while let Some(&c) = b.get(i) {
        match c {
            b'\n' => prev = b'\n',
            b' ' | b'\t' | b'\r' => {}
            b'#' if i == 0 || matches!(b.get(i - 1), Some(b' ' | b'\t' | b'\n' | b'\r')) => {
                while b.get(i).is_some_and(|&c| c != b'\n') {
                    i += 1;
                }
                continue;
            }
            b'"' | b'\'' if starts(prev) => {
                i += 1;
                while let Some(&d) = b.get(i) {
                    if c == b'"' && d == b'\\' {
                        i += 2;
                        continue;
                    }
                    if d == c {
                        if c == b'\'' && b.get(i + 1) == Some(&b'\'') {
                            i += 2;
                            continue;
                        }
                        break;
                    }
                    i += 1;
                }
                prev = b'a';
            }
            b'[' | b'{' if starts(prev) => {
                depth = depth.saturating_add(1);
                max = max.max(depth);
                prev = c;
            }
            b']' | b'}' if depth > 0 => {
                depth -= 1;
                prev = c;
            }
            _ => prev = c,
        }
        i += 1;
    }
    max
}

fn map_error(e: &serde_yaml_ng::Error) -> OxiError {
    let msg = e.to_string();
    if msg.contains("recursion limit exceeded") {
        return OxiError::limit("depth", format!("YAML nesting is too deep: {msg}"));
    }
    if msg.contains("repetition limit exceeded") {
        return OxiError::limit(
            "ratio",
            "YAML aliases expand to far more nodes than the file holds; this looks like an alias bomb",
        );
    }
    let err = OxiError::corrupt("E-DATA-YAML-PARSE", format!("invalid YAML: {msg}"));
    match e.location() {
        Some(loc) => err.at_offset(loc.index() as u64),
        None => err,
    }
}

struct Seed<'s, 'c> {
    st: &'s mut State<'c>,
    level: u32,
}

impl<'de> DeserializeSeed<'de> for Seed<'_, '_> {
    type Value = Data;
    fn deserialize<D: de::Deserializer<'de>>(self, d: D) -> std::result::Result<Data, D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Seed<'_, '_> {
    type Value = Data;

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("any YAML value")
    }

    fn visit_bool<E: de::Error>(self, v: bool) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::Bool(v))
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::Int(v))
    }
    fn visit_u64<E: de::Error>(self, v: u64) -> std::result::Result<Data, E> {
        self.st.node()?;
        match i64::try_from(v) {
            Ok(i) => Ok(Data::Int(i)),
            Err(_) => self.st.big(v.to_string()),
        }
    }
    fn visit_i128<E: de::Error>(self, v: i128) -> std::result::Result<Data, E> {
        self.st.node()?;
        match i64::try_from(v) {
            Ok(i) => Ok(Data::Int(i)),
            Err(_) => self.st.big(v.to_string()),
        }
    }
    fn visit_u128<E: de::Error>(self, v: u128) -> std::result::Result<Data, E> {
        self.st.node()?;
        match i64::try_from(v) {
            Ok(i) => Ok(Data::Int(i)),
            Err(_) => self.st.big(v.to_string()),
        }
    }
    fn visit_f64<E: de::Error>(self, v: f64) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::Float(v))
    }
    fn visit_str<E: de::Error>(self, v: &str) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::String(v.to_string()))
    }
    fn visit_string<E: de::Error>(self, v: String) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::String(v))
    }
    fn visit_bytes<E: de::Error>(self, v: &[u8]) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::String(String::from_utf8_lossy(v).into_owned()))
    }
    fn visit_unit<E: de::Error>(self) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::Null)
    }
    fn visit_none<E: de::Error>(self) -> std::result::Result<Data, E> {
        self.st.node()?;
        Ok(Data::Null)
    }
    fn visit_some<D: de::Deserializer<'de>>(self, d: D) -> std::result::Result<Data, D::Error> {
        d.deserialize_any(self)
    }
    fn visit_newtype_struct<D: de::Deserializer<'de>>(
        self,
        d: D,
    ) -> std::result::Result<Data, D::Error> {
        d.deserialize_any(self)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Data, A::Error> {
        self.st.node()?;
        let level = self.level + 1;
        if let Err(e) = self.st.ctx.limits.check_depth(level) {
            return Err(self.st.fail(e));
        }
        let mut items = Vec::new();
        while let Some(v) = seq.next_element_seed(Seed {
            st: &mut *self.st,
            level,
        })? {
            items.push(v);
        }
        Ok(Data::Array(items))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Data, A::Error> {
        self.st.node()?;
        let level = self.level + 1;
        if let Err(e) = self.st.ctx.limits.check_depth(level) {
            return Err(self.st.fail(e));
        }
        let mut obj = ObjBuilder::new();
        let mut merges: Vec<Data> = Vec::new();
        while let Some(key) = map.next_key_seed(Seed {
            st: &mut *self.st,
            level,
        })? {
            let value = map.next_value_seed(Seed {
                st: &mut *self.st,
                level,
            })?;
            let key = match key {
                Data::String(s) if s == "<<" && is_merge_source(&value) => {
                    merges.push(value);
                    continue;
                }
                other => match scalar_text(&other) {
                    Some(text) if !matches!(other, Data::Null) => text,
                    Some(_) => "null".to_string(),
                    None => {
                        self.st.complex_keys += 1;
                        crate::json::to_compact(&other)
                    }
                },
            };
            let policy = self.st.cfg.duplicate_keys;
            if let Err(e) = obj.insert(key, value, policy, &mut self.st.notes) {
                return Err(self.st.fail(e));
            }
        }
        // Merge keys: explicit keys win; among sources, earlier ones win.
        for source in merges {
            let sources = match source {
                Data::Array(items) => items,
                other => vec![other],
            };
            for src in sources {
                if let Data::Object(entries) = src {
                    for (k, v) in entries {
                        if !obj.contains(&k) {
                            let _ = obj.insert(
                                k,
                                v,
                                crate::model::DupKeys::First,
                                &mut Notes::default(),
                            );
                        }
                    }
                }
            }
        }
        Ok(obj.finish())
    }

    fn visit_enum<A: EnumAccess<'de>>(self, data: A) -> std::result::Result<Data, A::Error> {
        // serde_yaml_ng reports custom tags (`!foo value`) as enums. Keep the value.
        let (_tag, variant): (String, _) = data.variant()?;
        self.st.tags += 1;
        variant.newtype_variant_seed(self)
    }
}

fn is_merge_source(v: &Data) -> bool {
    match v {
        Data::Object(_) => true,
        Data::Array(items) => {
            !items.is_empty() && items.iter().all(|i| matches!(i, Data::Object(_)))
        }
        _ => false,
    }
}

// ---------------------------------------------------------------- encoding

struct Ser<'a> {
    data: &'a Data,
    sort_keys: bool,
}

impl serde::Serialize for Ser<'_> {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self.data {
            Data::Null => s.serialize_unit(),
            Data::Bool(b) => s.serialize_bool(*b),
            Data::Int(i) => s.serialize_i64(*i),
            Data::Float(f) => s.serialize_f64(*f),
            Data::String(v) => s.serialize_str(v),
            Data::Array(items) => {
                let mut seq = s.serialize_seq(Some(items.len()))?;
                for item in items {
                    seq.serialize_element(&Ser {
                        data: item,
                        sort_keys: self.sort_keys,
                    })?;
                }
                seq.end()
            }
            Data::Object(entries) => {
                let mut order: Vec<&(String, Data)> = entries.iter().collect();
                if self.sort_keys {
                    order.sort_by(|a, b| a.0.cmp(&b.0));
                }
                let mut map = s.serialize_map(Some(order.len()))?;
                for (k, v) in order {
                    map.serialize_entry(
                        k,
                        &Ser {
                            data: v,
                            sort_keys: self.sort_keys,
                        },
                    )?;
                }
                map.end()
            }
        }
    }
}

/// Encode as one YAML document.
pub(crate) fn encode(ctx: &Ctx, d: &Data, cfg: &EncodeCfg) -> Result<Vec<u8>> {
    crate::model::check_data_depth(ctx, d)?;
    if cfg.indent == 0 && !has_nonfinite(d) {
        // Compact YAML: JSON is valid YAML 1.2 flow style.
        let mut text = crate::json::to_compact(d).into_bytes();
        text.push(b'\n');
        return Ok(text);
    }
    serde_yaml_ng::to_string(&Ser {
        data: d,
        sort_keys: cfg.sort_keys,
    })
    .map(String::into_bytes)
    .map_err(|e| OxiError::internal(format!("YAML serialization failed: {e}")))
}

fn has_nonfinite(d: &Data) -> bool {
    match d {
        Data::Float(f) => !f.is_finite(),
        Data::Array(items) => items.iter().any(has_nonfinite),
        Data::Object(entries) => entries.iter().any(|(_, v)| has_nonfinite(v)),
        _ => false,
    }
}
