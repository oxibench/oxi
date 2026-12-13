//! Option forms built from [`oxi::OptionSchema`].
//!
//! Field kinds, ranges and choices are copied off the tool's schema. Validation
//! is `OptionSchema::resolve`, the same function the engine uses at run time.

use oxi::{OptType, OptionSchema, OptionSpec, Options};
use serde_json::{Map, Value as Json};

/// A control the workbench can render for one option.
#[derive(Debug, Clone, PartialEq)]
pub enum FieldKind {
    /// Checkbox. Absent values become false when the tool reads them.
    Bool,
    /// Whole number, with the schema's inclusive bounds when it declared any.
    Int {
        /// Inclusive lower bound.
        min: Option<f64>,
        /// Inclusive upper bound.
        max: Option<f64>,
    },
    /// Decimal number, with the schema's inclusive bounds when it declared any.
    Float {
        /// Inclusive lower bound.
        min: Option<f64>,
        /// Inclusive upper bound.
        max: Option<f64>,
    },
    /// Free text, including file paths.
    String,
    /// One of a fixed set of strings.
    Choice {
        /// Allowed values, in schema order.
        choices: Vec<String>,
    },
    /// A list. The workbench edits it as `;`-separated text, which is what the schema accepts.
    List {
        /// Element type.
        inner: Box<FieldKind>,
    },
}

/// One generated form field.
#[derive(Debug, Clone, PartialEq)]
pub struct Field {
    /// Canonical snake_case option name.
    pub name: String,
    /// Short flag alias, when the schema has one.
    pub alias: Option<String>,
    /// Doc comment from the tool.
    pub doc: String,
    /// Control type.
    pub kind: FieldKind,
    /// CLI default text, when the schema declares one.
    pub default_text: Option<String>,
    /// Whether the schema marks the option required.
    pub required: bool,
}

/// Build a form for every option on `schema`, in declaration order.
pub fn form_from_schema(schema: &OptionSchema) -> Vec<Field> {
    schema
        .options
        .iter()
        .map(|spec| Field {
            name: spec.name.to_string(),
            alias: spec.alias.map(str::to_string),
            doc: spec.doc.to_string(),
            kind: kind_of(spec),
            default_text: spec.default.map(str::to_string),
            required: spec.required,
        })
        .collect()
}

/// Text the form shows before the user edits a field.
pub fn initial_text(field: &Field) -> String {
    if let Some(text) = &field.default_text {
        return text.clone();
    }
    if field.kind == FieldKind::Bool {
        return "false".to_string();
    }
    String::new()
}

/// Validate stringly form values against `schema`.
///
/// Empty strings are omitted so schema defaults apply. Every other value is
/// handed to [`OptionSchema::resolve`] as text; the schema coerces, checks
/// ranges and choices, and rejects unknown keys.
pub fn validate_values(schema: &OptionSchema, values: &Map<String, Json>) -> oxi::Result<Options> {
    schema.resolve(values)
}

/// Build the raw option map from the strings a form is holding.
///
/// Keys are option names (or aliases). Empty values are left out.
pub fn raw_from_text<K, V>(values: &[(K, V)]) -> Map<String, Json>
where
    K: AsRef<str>,
    V: AsRef<str>,
{
    let mut raw = Map::new();
    for (key, value) in values {
        let value = value.as_ref().trim();
        if value.is_empty() {
            continue;
        }
        raw.insert(key.as_ref().to_string(), Json::String(value.to_string()));
    }
    raw
}

/// The JSON object inside a resolved [`Options`] value.
pub fn options_json(opts: &Options) -> Map<String, Json> {
    opts.as_map().clone()
}

fn kind_of(spec: &OptionSpec) -> FieldKind {
    kind_of_ty(&spec.ty, spec)
}

fn kind_of_ty(ty: &OptType, spec: &OptionSpec) -> FieldKind {
    match ty {
        OptType::Bool => FieldKind::Bool,
        OptType::Int => FieldKind::Int {
            min: spec.min,
            max: spec.max,
        },
        OptType::Float => FieldKind::Float {
            min: spec.min,
            max: spec.max,
        },
        OptType::String | OptType::Path if !spec.choices.is_empty() => FieldKind::Choice {
            choices: spec.choices.iter().map(|c| (*c).to_string()).collect(),
        },
        OptType::String | OptType::Path => FieldKind::String,
        OptType::List(inner) => FieldKind::List {
            inner: Box::new(kind_of_ty(inner, spec)),
        },
    }
}
