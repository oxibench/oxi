//! Option schemas: the single source of truth for a tool's options.
//!
//! A tool declares a struct with `#[derive(ToolOptions)]`. From that one
//! definition come the CLI flags, the JSON Schema, the UI form, the MCP tool
//! schema and the docs table.
//!
//! ```
//! use oxi_core::{ToolOptions, Options};
//!
//! #[derive(ToolOptions, Debug)]
//! struct CompressOpts {
//!     /// Target quality, 1-100
//!     #[opt(default = 75, range = 1..=100, alias = "q")]
//!     quality: u8,
//!     /// Downsample images above this DPI
//!     #[opt(default = 150)]
//!     max_dpi: u32,
//! }
//!
//! let schema = <CompressOpts as oxi_core::options::ToolOptions>::schema();
//! let raw = serde_json::json!({"q": "70"});
//! let opts = schema.resolve(raw.as_object().unwrap()).unwrap();
//! let typed = <CompressOpts as oxi_core::options::ToolOptions>::from_options(&opts).unwrap();
//! assert_eq!((typed.quality, typed.max_dpi), (70, 150));
//! ```
//!
//! Supported `#[opt(...)]` keys: `default = <literal>`, `range = a..=b`,
//! `choices = ["a", "b"]`, `alias = "q"`, `required`, `positional`.
//! Supported field types: `bool`, integers, floats, `String`, `PathBuf`,
//! and `Option<T>` / `Vec<T>` of those.

use crate::error::{OxiError, Result};
use serde_json::{Map, Value as Json};
use std::path::PathBuf;

/// Type of one option.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OptType {
    /// `true` or `false`.
    Bool,
    /// Whole number.
    Int,
    /// Decimal number.
    Float,
    /// Text.
    String,
    /// File-system path.
    Path,
    /// List of the inner type. On the CLI: repeat the flag or separate with `;`.
    List(&'static OptType),
}

/// One option of a tool.
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct OptionSpec {
    /// snake_case name used in recipes and bindings. The CLI flag is the kebab-case form.
    pub name: &'static str,
    /// Short alias accepted in filter strings, such as `q`.
    pub alias: Option<&'static str>,
    /// One-line description from the field's doc comment.
    pub doc: &'static str,
    /// Value type.
    pub ty: OptType,
    /// Default, written as it would be typed on the CLI.
    pub default: Option<&'static str>,
    /// Whether the option must be given.
    pub required: bool,
    /// Inclusive lower bound for numbers.
    pub min: Option<f64>,
    /// Inclusive upper bound for numbers.
    pub max: Option<f64>,
    /// Allowed values for strings; empty means any.
    pub choices: &'static [&'static str],
    /// Whether a bare value in a filter string (`resize:800`) fills this option.
    pub positional: bool,
}

/// All options of one tool.
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct OptionSchema {
    /// The options in declaration order.
    pub options: &'static [OptionSpec],
}

/// Schema of a tool without options.
pub static NO_OPTIONS: OptionSchema = OptionSchema { options: &[] };

/// Validated options with defaults applied. Keys are snake_case names.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Options {
    values: Map<String, Json>,
}

impl Options {
    /// Empty options, for tools with no options.
    pub fn empty() -> Self {
        Self::default()
    }
    /// Value of an option, if set or defaulted.
    pub fn get(&self, name: &str) -> Option<&Json> {
        self.values.get(name)
    }
    /// The underlying JSON object.
    pub fn as_map(&self) -> &Map<String, Json> {
        &self.values
    }
}

impl OptionSpec {
    /// CLI flag name without dashes, such as `max-dpi`.
    pub fn flag(&self) -> String {
        self.name.replace('_', "-")
    }

    fn coerce(&self, ty: &OptType, value: &Json) -> Result<Json> {
        let bad = |want: &str| {
            OxiError::usage(
                "E-OPT-TYPE",
                format!(
                    "option `{}` expects {want}, got `{}`",
                    self.name,
                    json_text(value)
                ),
            )
        };
        Ok(match ty {
            OptType::Bool => match value {
                Json::Bool(_) => value.clone(),
                Json::String(s) => match s.to_ascii_lowercase().as_str() {
                    "true" | "1" | "yes" | "on" | "" => Json::Bool(true),
                    "false" | "0" | "no" | "off" => Json::Bool(false),
                    _ => return Err(bad("true or false")),
                },
                _ => return Err(bad("true or false")),
            },
            OptType::Int => {
                let n = match value {
                    Json::Number(n) => n.as_i64().or_else(|| {
                        n.as_f64()
                            .filter(|f| f.fract() == 0.0 && f.abs() < 9.0e18)
                            .map(|f| f as i64)
                    }),
                    Json::String(s) => s.trim().parse::<i64>().ok(),
                    _ => None,
                }
                .ok_or_else(|| bad("a whole number"))?;
                self.check_range(n as f64)?;
                Json::from(n)
            }
            OptType::Float => {
                let n = match value {
                    Json::Number(n) => n.as_f64(),
                    Json::String(s) => s.trim().parse::<f64>().ok(),
                    _ => None,
                }
                .filter(|f| f.is_finite())
                .ok_or_else(|| bad("a number"))?;
                self.check_range(n)?;
                Json::from(n)
            }
            OptType::String | OptType::Path => {
                let s = match value {
                    Json::String(s) => s.clone(),
                    Json::Number(n) => n.to_string(),
                    Json::Bool(b) => b.to_string(),
                    _ => return Err(bad("text")),
                };
                if !self.choices.is_empty() && !self.choices.contains(&s.as_str()) {
                    return Err(OxiError::usage(
                        "E-OPT-CHOICE",
                        format!("option `{}` does not accept `{s}`", self.name),
                    )
                    .with_hint(format!("choose one of: {}", self.choices.join(", "))));
                }
                Json::String(s)
            }
            OptType::List(inner) => {
                // `a;b` splits when the list arrives as one string. Items of an
                // array (a repeated flag or a JSON list) split only for lists
                // of numbers (`--sizes 16;32 --sizes 48`): text items keep any
                // `;` they carry (`--set "Copyright=A; all rights reserved"`).
                let split_items = !matches!(inner, OptType::String | OptType::Path);
                let split = |s: &str| -> Vec<Json> {
                    if s.is_empty() {
                        return Vec::new();
                    }
                    s.split(';')
                        .map(|p| Json::String(p.trim().to_string()))
                        .collect()
                };
                let items: Vec<Json> = match value {
                    Json::Array(a) => a
                        .iter()
                        .flat_map(|item| match item {
                            Json::String(s) if split_items && s.contains(';') => split(s),
                            other => vec![other.clone()],
                        })
                        .collect(),
                    Json::String(s) => split(s),
                    other => vec![other.clone()],
                };
                Json::Array(
                    items
                        .iter()
                        .map(|i| self.coerce(inner, i))
                        .collect::<Result<_>>()?,
                )
            }
        })
    }

    fn check_range(&self, n: f64) -> Result<()> {
        if self.min.is_some_and(|min| n < min) || self.max.is_some_and(|max| n > max) {
            let lo = self.min.map_or_else(|| "-inf".into(), |v| v.to_string());
            let hi = self.max.map_or_else(|| "inf".into(), |v| v.to_string());
            return Err(OxiError::usage(
                "E-OPT-RANGE",
                format!(
                    "option `{}` must be between {lo} and {hi}, got {n}",
                    self.name
                ),
            ));
        }
        Ok(())
    }
}

fn json_text(v: &Json) -> String {
    match v {
        Json::String(s) => s.clone(),
        other => other.to_string(),
    }
}

impl OptionSchema {
    /// Find an option by snake_case name, kebab-case flag or alias.
    pub fn find(&self, key: &str) -> Option<&'static OptionSpec> {
        let key = key.replace('-', "_");
        self.options
            .iter()
            .find(|o| o.name == key || o.alias.is_some_and(|a| a.replace('-', "_") == key))
    }

    /// The option a bare filter-string value fills.
    pub fn positional(&self) -> Option<&'static OptionSpec> {
        self.options.iter().find(|o| o.positional)
    }

    /// Validate raw options: resolve aliases, coerce strings to typed values,
    /// check ranges and choices, apply defaults, and reject unknown keys
    /// with `E-OPT-UNKNOWN`.
    pub fn resolve(&self, raw: &Map<String, Json>) -> Result<Options> {
        self.resolve_impl(raw, true)
    }

    /// Like [`resolve`](Self::resolve) but silently ignores unknown keys. Used when
    /// one option bag is offered to every step of a conversion route.
    pub fn resolve_lenient(&self, raw: &Map<String, Json>) -> Result<Options> {
        self.resolve_impl(raw, false)
    }

    fn resolve_impl(&self, raw: &Map<String, Json>, strict: bool) -> Result<Options> {
        let mut values = Map::new();
        for (key, value) in raw {
            match self.find(key) {
                Some(spec) => {
                    if !value.is_null()
                        && values
                            .insert(spec.name.to_string(), spec.coerce(&spec.ty, value)?)
                            .is_some()
                    {
                        return Err(OxiError::usage(
                            "E-OPT-DUPLICATE",
                            format!("option `{}` is given more than once", spec.name),
                        ));
                    }
                }
                None if strict => {
                    let known: Vec<_> = self.options.iter().map(|o| o.name).collect();
                    let hint = if known.is_empty() {
                        "this tool takes no options".to_string()
                    } else {
                        format!("known options: {}", known.join(", "))
                    };
                    return Err(OxiError::usage(
                        "E-OPT-UNKNOWN",
                        format!("unknown option `{key}`"),
                    )
                    .with_hint(hint));
                }
                None => {}
            }
        }
        for spec in self.options {
            if values.contains_key(spec.name) {
                continue;
            }
            if let Some(default) = spec.default {
                values.insert(
                    spec.name.to_string(),
                    spec.coerce(&spec.ty, &Json::String(default.to_string()))?,
                );
            } else if spec.required {
                return Err(OxiError::usage(
                    "E-OPT-REQUIRED",
                    format!("option `{}` is required", spec.name),
                ));
            }
        }
        Ok(Options { values })
    }

    /// JSON Schema (draft 2020-12) object describing the options.
    pub fn json_schema(&self) -> Json {
        fn ty(t: &OptType) -> Json {
            match t {
                OptType::Bool => serde_json::json!({"type": "boolean"}),
                OptType::Int => serde_json::json!({"type": "integer"}),
                OptType::Float => serde_json::json!({"type": "number"}),
                OptType::String => serde_json::json!({"type": "string"}),
                OptType::Path => serde_json::json!({"type": "string", "format": "path"}),
                OptType::List(inner) => serde_json::json!({"type": "array", "items": ty(inner)}),
            }
        }
        let mut props = Map::new();
        let mut required = Vec::new();
        for o in self.options {
            let mut p = ty(&o.ty);
            if let Some(obj) = p.as_object_mut() {
                obj.insert("description".into(), Json::String(o.doc.to_string()));
                if let Some(min) = o.min {
                    obj.insert("minimum".into(), Json::from(min));
                }
                if let Some(max) = o.max {
                    obj.insert("maximum".into(), Json::from(max));
                }
                if !o.choices.is_empty() && matches!(o.ty, OptType::String) {
                    obj.insert("enum".into(), Json::from(o.choices.to_vec()));
                }
                if let Some(d) = o.default
                    && let Ok(v) = o.coerce(&o.ty, &Json::String(d.to_string()))
                {
                    obj.insert("default".into(), v);
                }
            }
            if o.required {
                required.push(Json::String(o.name.to_string()));
            }
            props.insert(o.name.to_string(), p);
        }
        serde_json::json!({
            "type": "object",
            "properties": props,
            "required": required,
            "additionalProperties": false,
        })
    }
}

/// Implemented by `#[derive(ToolOptions)]`.
pub trait ToolOptions: Sized {
    /// The static schema.
    fn schema() -> &'static OptionSchema;
    /// Build the typed struct from validated options.
    fn from_options(opts: &Options) -> Result<Self>;
}

/// A tool with no options.
impl ToolOptions for () {
    fn schema() -> &'static OptionSchema {
        &NO_OPTIONS
    }
    fn from_options(_: &Options) -> Result<Self> {
        Ok(())
    }
}

/// A Rust type usable as an option field. Used by the derive; rarely implemented by hand.
pub trait OptField: Sized {
    /// Schema type.
    const TYPE: OptType;
    /// Whether the field may be absent.
    const OPTIONAL: bool = false;
    /// Read from a validated JSON value. `None` means the option was not set.
    fn from_opt(value: Option<&Json>, name: &str) -> Result<Self>;
}

fn missing(name: &str) -> OxiError {
    OxiError::usage("E-OPT-REQUIRED", format!("option `{name}` is required"))
}

macro_rules! int_field {
    ($($t:ty),*) => {$(
        impl OptField for $t {
            const TYPE: OptType = OptType::Int;
            fn from_opt(value: Option<&Json>, name: &str) -> Result<Self> {
                let n = value.and_then(Json::as_i64).ok_or_else(|| missing(name))?;
                <$t>::try_from(n).map_err(|_| {
                    OxiError::usage("E-OPT-RANGE", format!("option `{name}` is out of range: {n}"))
                })
            }
        }
    )*};
}
int_field!(u8, u16, u32, u64, usize, i8, i16, i32, i64, isize);

impl OptField for f64 {
    const TYPE: OptType = OptType::Float;
    fn from_opt(value: Option<&Json>, name: &str) -> Result<Self> {
        value.and_then(Json::as_f64).ok_or_else(|| missing(name))
    }
}
impl OptField for f32 {
    const TYPE: OptType = OptType::Float;
    fn from_opt(value: Option<&Json>, name: &str) -> Result<Self> {
        let f = f64::from_opt(value, name)? as f32;
        if f.is_finite() {
            Ok(f)
        } else {
            Err(OxiError::usage(
                "E-OPT-RANGE",
                format!("option `{name}` is out of range"),
            ))
        }
    }
}
impl OptField for bool {
    const TYPE: OptType = OptType::Bool;
    const OPTIONAL: bool = true;
    fn from_opt(value: Option<&Json>, _: &str) -> Result<Self> {
        Ok(value.and_then(Json::as_bool).unwrap_or(false))
    }
}
impl OptField for String {
    const TYPE: OptType = OptType::String;
    fn from_opt(value: Option<&Json>, name: &str) -> Result<Self> {
        value
            .and_then(Json::as_str)
            .map(str::to_string)
            .ok_or_else(|| missing(name))
    }
}
impl OptField for PathBuf {
    const TYPE: OptType = OptType::Path;
    fn from_opt(value: Option<&Json>, name: &str) -> Result<Self> {
        value
            .and_then(Json::as_str)
            .map(PathBuf::from)
            .ok_or_else(|| missing(name))
    }
}
impl<T: OptField> OptField for Option<T> {
    const TYPE: OptType = T::TYPE;
    const OPTIONAL: bool = true;
    fn from_opt(value: Option<&Json>, name: &str) -> Result<Self> {
        value.map(|v| T::from_opt(Some(v), name)).transpose()
    }
}
impl<T: OptField> OptField for Vec<T> {
    const TYPE: OptType = OptType::List(&T::TYPE);
    const OPTIONAL: bool = true;
    fn from_opt(value: Option<&Json>, name: &str) -> Result<Self> {
        match value.and_then(Json::as_array) {
            Some(items) => items.iter().map(|v| T::from_opt(Some(v), name)).collect(),
            None => Ok(Vec::new()),
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::ToolOptions as Derive;

    #[derive(Derive, Debug, PartialEq)]
    struct Demo {
        /// Target quality, 1-100
        #[opt(default = 75, range = 1..=100, alias = "q")]
        quality: u8,
        /// Output width
        #[opt(positional)]
        width: Option<u32>,
        /// Resampling filter
        #[opt(default = "lanczos3", choices = ["nearest", "bilinear", "lanczos3"])]
        filter: String,
        /// Keep metadata
        keep_metadata: bool,
        /// Pages to keep
        pages: Vec<u32>,
        /// Scale factor
        #[opt(default = 1.0, range = 0.1..=10.0)]
        scale: f32,
    }

    fn raw(v: Json) -> Map<String, Json> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn defaults_aliases_and_coercion() {
        let schema = Demo::schema();
        let o = schema
            .resolve(&raw(
                serde_json::json!({"q": "70", "pages": "1;2;3", "keep-metadata": "true"}),
            ))
            .unwrap();
        let d = Demo::from_options(&o).unwrap();
        assert_eq!(
            d,
            Demo {
                quality: 70,
                width: None,
                filter: "lanczos3".into(),
                keep_metadata: true,
                pages: vec![1, 2, 3],
                scale: 1.0
            }
        );
        assert_eq!(schema.positional().unwrap().name, "width");
        assert_eq!(
            schema.find("keep-metadata").unwrap().flag(),
            "keep-metadata"
        );
    }

    #[test]
    fn list_items_split_on_semicolons_from_repeated_flags_too() {
        let schema = Demo::schema();
        let pages = |v: Json| {
            let o = schema
                .resolve(&raw(serde_json::json!({ "pages": v })))
                .unwrap();
            Demo::from_options(&o).unwrap().pages
        };
        // `--pages 1;2 --pages 3` arrives as an array of strings.
        assert_eq!(pages(serde_json::json!(["1;2", "3"])), vec![1, 2, 3]);
        assert_eq!(pages(serde_json::json!(["4"])), vec![4]);
        assert_eq!(pages(serde_json::json!([5, 6])), vec![5, 6]);
        assert_eq!(pages(serde_json::json!("7; 8")), vec![7, 8]);
        assert_eq!(
            schema
                .resolve(&raw(serde_json::json!({"pages": ["1;x"]})))
                .unwrap_err()
                .code,
            "E-OPT-TYPE"
        );
    }

    #[derive(Derive, Debug, PartialEq)]
    struct Tags {
        /// Tag=Value pairs
        set: Vec<String>,
    }

    #[test]
    fn text_list_items_keep_their_semicolons() {
        let set = |v: Json| {
            let o = Tags::schema()
                .resolve(&raw(serde_json::json!({ "set": v })))
                .unwrap();
            Tags::from_options(&o).unwrap().set
        };
        // A repeated flag or a JSON list keeps `;` inside text items.
        assert_eq!(
            set(serde_json::json!(["Copyright=A; all rights", "B=c"])),
            vec!["Copyright=A; all rights", "B=c"]
        );
        // One string still splits, as the `;` list syntax promises.
        assert_eq!(set(serde_json::json!("a;b")), vec!["a", "b"]);
    }

    #[test]
    fn rejects_bad_input() {
        let schema = Demo::schema();
        let code = |v: Json| schema.resolve(&raw(v)).unwrap_err().code.clone();
        assert_eq!(code(serde_json::json!({"quality": 0})), "E-OPT-RANGE");
        assert_eq!(code(serde_json::json!({"quality": "abc"})), "E-OPT-TYPE");
        assert_eq!(code(serde_json::json!({"filter": "cubic"})), "E-OPT-CHOICE");
        assert_eq!(code(serde_json::json!({"nope": 1})), "E-OPT-UNKNOWN");
        assert_eq!(
            code(serde_json::json!({"quality": 70, "q": 90})),
            "E-OPT-DUPLICATE"
        );
        assert_eq!(code(serde_json::json!({"scale": 1e39})), "E-OPT-RANGE");
        assert!(
            schema
                .resolve_lenient(&raw(serde_json::json!({"nope": 1})))
                .is_ok()
        );
    }

    #[test]
    fn json_schema_shape() {
        let s = Demo::schema().json_schema();
        assert_eq!(s["properties"]["quality"]["default"], 75);
        assert_eq!(s["properties"]["quality"]["maximum"], 100.0);
        assert_eq!(s["properties"]["pages"]["items"]["type"], "integer");
        assert_eq!(s["properties"]["filter"]["enum"][0], "nearest");
    }
}
