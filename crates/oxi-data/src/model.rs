//! Shared types and helpers: formats, decode and encode settings, object
//! building with duplicate-key policy, and small `Data` utilities.

use oxi_core::format::{JSON, NDJSON, TOML, XML, YAML};
use oxi_core::ir::Data;
use oxi_core::{Ctx, FormatId, OxiError, Result};
use std::collections::HashMap;

/// The structured data formats this crate reads and writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Fmt {
    Json,
    Ndjson,
    Yaml,
    Toml,
    Xml,
}

impl Fmt {
    pub(crate) const ALL: [Fmt; 5] = [Fmt::Json, Fmt::Ndjson, Fmt::Yaml, Fmt::Toml, Fmt::Xml];

    pub(crate) fn id(self) -> FormatId {
        match self {
            Fmt::Json => JSON,
            Fmt::Ndjson => NDJSON,
            Fmt::Yaml => YAML,
            Fmt::Toml => TOML,
            Fmt::Xml => XML,
        }
    }

    pub(crate) fn from_id(id: FormatId) -> Option<Fmt> {
        Fmt::ALL.into_iter().find(|f| f.id() == id)
    }
}

/// What to do with numbers `i64` or `f64` cannot hold exactly.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BigNumbers {
    String,
    Float,
    Error,
}

/// What to do with a key that appears twice in one object.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DupKeys {
    Last,
    First,
    Error,
}

/// Decoder settings.
#[derive(Debug, Clone, Copy)]
pub(crate) struct DecodeCfg {
    pub big_numbers: BigNumbers,
    pub duplicate_keys: DupKeys,
}

impl Default for DecodeCfg {
    fn default() -> Self {
        Self {
            big_numbers: BigNumbers::String,
            duplicate_keys: DupKeys::Last,
        }
    }
}

impl DecodeCfg {
    pub(crate) fn from_names(big_numbers: &str, duplicate_keys: &str) -> Self {
        Self {
            big_numbers: match big_numbers {
                "float" => BigNumbers::Float,
                "error" => BigNumbers::Error,
                _ => BigNumbers::String,
            },
            duplicate_keys: match duplicate_keys {
                "first" => DupKeys::First,
                "error" => DupKeys::Error,
                _ => DupKeys::Last,
            },
        }
    }
}

/// Encoder settings. Each encoder uses the fields that make sense for it.
#[derive(Debug, Clone)]
pub(crate) struct EncodeCfg {
    /// Spaces per level; 0 means compact.
    pub indent: usize,
    pub sort_keys: bool,
    /// JSON: escape every non-ASCII character as `\uXXXX`.
    pub ascii: bool,
    /// XML: root element name when the data has no single root key.
    pub root: String,
    /// XML: element name for items of arrays that have no key of their own.
    pub item: String,
    /// TOML: key to write a root that is not a table under; `None` refuses it.
    pub wrap_key: Option<String>,
}

impl Default for EncodeCfg {
    fn default() -> Self {
        Self {
            indent: 2,
            sort_keys: false,
            ascii: false,
            root: "root".into(),
            item: "item".into(),
            wrap_key: None,
        }
    }
}

/// Counters for warnings that are emitted once per document, not once per key.
#[derive(Debug, Default)]
pub(crate) struct Notes {
    pub duplicate_keys: u64,
    pub big_numbers: u64,
    pub lone_surrogates: u64,
    pub nonfinite: u64,
}

impl Notes {
    pub(crate) fn emit(&self, ctx: &Ctx, what: &str) {
        if self.duplicate_keys > 0 {
            ctx.warn(
                "W-DATA-DUPLICATE-KEY",
                format!(
                    "{what}: {} duplicate object key(s) found",
                    self.duplicate_keys
                ),
            );
        }
        if self.big_numbers > 0 {
            ctx.warn(
                "W-DATA-BIG-NUMBER",
                format!(
                    "{what}: {} number(s) do not fit a 64-bit integer or float exactly",
                    self.big_numbers
                ),
            );
        }
        if self.lone_surrogates > 0 {
            ctx.warn(
                "W-DATA-LONE-SURROGATE",
                format!(
                    "{what}: {} lone UTF-16 surrogate escape(s) replaced with U+FFFD",
                    self.lone_surrogates
                ),
            );
        }
        if self.nonfinite > 0 {
            ctx.warn(
                "W-DATA-NONFINITE",
                format!(
                    "{what}: {} NaN or infinite float(s) written as null",
                    self.nonfinite
                ),
            );
        }
    }
}

/// Builds an object while applying the duplicate-key policy in O(1) per key.
pub(crate) struct ObjBuilder {
    entries: Vec<(String, Data)>,
    index: HashMap<String, usize>,
}

impl ObjBuilder {
    pub(crate) fn new() -> Self {
        Self {
            entries: Vec::new(),
            index: HashMap::new(),
        }
    }

    pub(crate) fn contains(&self, key: &str) -> bool {
        self.index.contains_key(key)
    }

    /// Insert a key, applying `policy` when it already exists.
    pub(crate) fn insert(
        &mut self,
        key: String,
        value: Data,
        policy: DupKeys,
        notes: &mut Notes,
    ) -> Result<()> {
        match self.index.get(&key) {
            Some(&i) => {
                notes.duplicate_keys += 1;
                match policy {
                    DupKeys::Error => {
                        return Err(OxiError::corrupt(
                            "E-DATA-DUPLICATE-KEY",
                            format!("key `{key}` appears more than once in the same object"),
                        )
                        .with_hint(
                            "use duplicate_keys=last or duplicate_keys=first to accept it",
                        ));
                    }
                    DupKeys::First => {}
                    DupKeys::Last => {
                        if let Some(slot) = self.entries.get_mut(i) {
                            slot.1 = value;
                        }
                    }
                }
            }
            None => {
                self.index.insert(key.clone(), self.entries.len());
                self.entries.push((key, value));
            }
        }
        Ok(())
    }

    pub(crate) fn finish(self) -> Data {
        Data::Object(self.entries)
    }
}

/// Lower-case name of a value's type, as used in reports.
pub(crate) fn type_name(d: &Data) -> &'static str {
    match d {
        Data::Null => "null",
        Data::Bool(_) => "bool",
        Data::Int(_) => "int",
        Data::Float(_) => "float",
        Data::String(_) => "string",
        Data::Array(_) => "array",
        Data::Object(_) => "object",
    }
}

/// Fail with `E-LIMIT-DEPTH` if a value nests deeper than the limit. Used before
/// recursive encoders run on values that did not come from our decoders.
pub(crate) fn check_data_depth(ctx: &Ctx, d: &Data) -> Result<()> {
    // Walk iteratively so a hostile value cannot overflow the stack here.
    let mut stack: Vec<(&Data, u32)> = vec![(d, 0)];
    while let Some((node, level)) = stack.pop() {
        match node {
            Data::Array(items) => {
                ctx.limits.check_depth(level + 1)?;
                stack.extend(items.iter().map(|i| (i, level + 1)));
            }
            Data::Object(entries) => {
                ctx.limits.check_depth(level + 1)?;
                stack.extend(entries.iter().map(|(_, v)| (v, level + 1)));
            }
            _ => {}
        }
    }
    Ok(())
}

/// Sort object keys by byte order, recursively when `recursive` is set.
pub(crate) fn sort_keys(d: &mut Data, recursive: bool) {
    match d {
        Data::Object(entries) => {
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            if recursive {
                for (_, v) in entries.iter_mut() {
                    sort_keys(v, true);
                }
            }
        }
        Data::Array(items) if recursive => {
            for v in items.iter_mut() {
                sort_keys(v, true);
            }
        }
        _ => {}
    }
}

/// Append one JSON Pointer token (RFC 6901 escaping).
pub(crate) fn pointer_push(base: &str, token: &str) -> String {
    let mut out = String::with_capacity(base.len() + token.len() + 1);
    out.push_str(base);
    out.push('/');
    for c in token.chars() {
        match c {
            '~' => out.push_str("~0"),
            '/' => out.push_str("~1"),
            c => out.push(c),
        }
    }
    out
}

/// 1-based line and column of a byte offset, for error messages.
pub(crate) fn line_col(text: &[u8], offset: usize) -> (usize, usize) {
    let upto = text.get(..offset.min(text.len())).unwrap_or(text);
    let line = upto.iter().filter(|&&b| b == b'\n').count() + 1;
    let col = upto.iter().rev().take_while(|&&b| b != b'\n').count() + 1;
    (line, col)
}

/// Text of a scalar for places that need a string (YAML keys, XML text, CSV-like cells).
pub(crate) fn scalar_text(d: &Data) -> Option<String> {
    match d {
        Data::Null => Some(String::new()),
        Data::Bool(b) => Some(b.to_string()),
        Data::Int(i) => Some(i.to_string()),
        Data::Float(f) => Some(float_text(*f)),
        Data::String(s) => Some(s.clone()),
        Data::Array(_) | Data::Object(_) => None,
    }
}

/// Shortest text that reads back as the same float, always with a `.` or an
/// exponent so it stays a float (`1.0`, `1e300`, `NaN`, `inf`).
pub(crate) fn float_text(f: f64) -> String {
    if f.is_nan() {
        "NaN".into()
    } else if f.is_infinite() {
        if f > 0.0 { "inf".into() } else { "-inf".into() }
    } else {
        format!("{f:?}")
    }
}
