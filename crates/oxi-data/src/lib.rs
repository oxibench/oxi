//! Oxibench: structured data family.
//!
//! Codecs between JSON, NDJSON, YAML, TOML, XML and the `Data` IR, the
//! bridges between `Data` and the spreadsheet family's `Table` IR, the
//! `data.*` user tools and a prober for every data format.
//!
//! # Behaviour shared by every decoder
//!
//! - Object key order is kept exactly as written.
//! - Integers become `Data::Int`, numbers with a fraction or exponent become
//!   `Data::Float`. Encoders write floats so they read back as floats (`1.0`,
//!   never `1`).
//! - Nesting deeper than `ctx.limits.max_depth` fails with `E-LIMIT-DEPTH`
//!   before the parser recurses further, so a file of 100,000 open brackets is an
//!   error, not a stack overflow.
//! - **Numbers beyond `i64` and `f64`** (option `big_numbers`, default `string`):
//!   an integer outside the `i64` range, a decimal that overflows or underflows
//!   `f64`, or a decimal with more than 17 significant digits whose value `f64`
//!   cannot hold exactly is never rounded silently. With `string` it is kept as a
//!   `Data::String` holding the exact digits, with warning
//!   `W-DATA-BIG-NUMBER`; with `float` it is rounded to the nearest `f64`, with
//!   the same warning; with `error` decoding fails with `E-DATA-BIG-NUMBER`.
//!   JSON applies this to every number. YAML applies it to integers up to 128
//!   bits; YAML integers wider than 128 bits are read as floats by the YAML
//!   parser and cannot be detected.
//! - **Duplicate keys** (option `duplicate_keys`, default `last`): `last` keeps
//!   the key at its first position with the last value, `first` keeps the first
//!   value, `error` fails with `E-DATA-DUPLICATE-KEY`. Either way the decoder
//!   warns `W-DATA-DUPLICATE-KEY`. TOML forbids duplicates and always fails.
//!
//! # Format notes
//!
//! - **JSON** input must be UTF-8 (a UTF-8 BOM is skipped). Lone UTF-16
//!   surrogates in `\u` escapes become U+FFFD with warning `W-DATA-LONE-SURROGATE`.
//!   Non-finite floats (from YAML `.nan` or `.inf`) are written as `null` with
//!   warning `W-DATA-NONFINITE`.
//! - **NDJSON** decodes to an array with one item per non-blank line and encodes
//!   an array as one line per item; any other value is written as one line, with
//!   warning `W-DATA-NDJSON-SINGLE`.
//! - **YAML** is read with `serde_yaml_ng`. Anchors and aliases are expanded,
//!   `<<` merge keys are applied (explicit keys win, earlier merge sources win
//!   over later ones), custom tags are dropped with warning `W-DATA-YAML-TAG`,
//!   non-string keys are written as their scalar text (complex keys as compact
//!   JSON, with warning `W-DATA-YAML-KEY`). Alias expansion is capped by a node
//!   budget of `max(input bytes, 4096) * limits.max_ratio`; a file that expands
//!   beyond it (a "billion laughs" alias bomb) fails with `E-LIMIT-RATIO`.
//!   Several documents in one stream decode to an array of documents, with
//!   warning `W-DATA-YAML-MULTIDOC`.
//! - **TOML** datetimes have no `Data` variant: they decode to strings holding
//!   their TOML text (`1979-05-27T07:32:00Z`) and encode back as strings, so a
//!   TOML to TOML round trip turns datetimes into quoted strings. Encoding needs
//!   an object at the root (`E-DATA-TOML-ROOT`), unless the `wrap_key` option names
//!   a key to write any other root under (warning `W-DATA-TOML-WRAPPED`), and fails on `null` anywhere
//!   (`E-DATA-TOML-NULL`). Key order is kept: a table is written as a `[header]`
//!   section only when no plain value follows it, otherwise inline.
//! - **XML** follows the mapping in [`xml`]. DTDs are never processed and
//!   entities other than the five predefined ones and character references are
//!   rejected with `E-DATA-XML-ENTITY`, so external entities are never read and
//!   entity-expansion bombs cannot expand.

use oxi_core::Registry;

mod bridge;
mod codecs;
mod json;
mod model;
mod probe;
mod toml;
mod tools;
pub mod xml;
mod yaml;

/// Register this crate's tools and prober.
pub fn register(reg: &mut Registry) {
    register_codecs(reg);
    tools::register(reg);
}

/// The codecs (JSON, NDJSON, YAML, TOML, XML), the table bridges and the
/// prober, without the user tools: what conversions through structured data
/// need. Builds that must stay small (the WebAssembly family modules) register
/// only these, so `data.validate`'s JSON Schema engine is not linked in.
pub fn register_codecs(reg: &mut Registry) {
    codecs::register(reg);
    bridge::register(reg);
    reg.add_prober(probe::DataProber);
}
