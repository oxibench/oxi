//! Pipelines: recipes, the filter-string grammar and the in-memory executor.
//!
//! # Recipe (YAML or JSON)
//!
//! ```yaml
//! version: 1
//! steps:
//!   - tool: pdf.ocr
//!     opts: { lang: eng }
//!   - tool: pdf.compress
//!     opts: { quality: 70 }
//! output: pdf          # optional: format of the final result
//! ```
//!
//! A step reads the outputs of the step before it. To build a DAG, give steps
//! an `id` and list `inputs` by id; the id `input` names the pipeline inputs.
//!
//! # Filter string
//!
//! ```text
//! chain = step *( "|" step )
//! step  = name [ ":" arg *( "," arg ) ]
//! arg   = key "=" value | value
//! value = bare text | 'single quoted' | "double quoted"
//! ```
//!
//! `name` is a full tool id (`pdf.compress`) or just the verb (`compress`),
//! resolved against the kind of the data at that point. `key` is an option
//! name, flag or alias. A bare `value` fills the tool's positional option.
//! Quote values that contain `|`, `,`, `=`, `:` or spaces. A backslash escapes
//! the next character, so `\,` and `\|` are a comma and a pipe inside a value.

use crate::ctx::Ctx;
use crate::error::{OxiError, Result};
use crate::event::Event;
use crate::planner::route_cost;
use crate::registry::Registry;
use crate::tool::{Arity, Role, Tool, family_of, verb_of};
use crate::value::{Kind, Value};
use serde_json::{Map, Value as Json};
use std::collections::HashMap;

/// Key under which a bare filter-string value is stored until the tool is known.
pub const POSITIONAL_KEY: &str = "_";

/// One step of a pipeline.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    /// Tool id (`pdf.compress`) or verb (`compress`).
    pub tool: String,
    /// Raw options, validated against the tool's schema at run time.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub opts: Map<String, Json>,
    /// Name other steps can refer to in `inputs`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Ids of the steps whose outputs feed this one. Empty means the previous step.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inputs: Vec<String>,
}

/// A saved pipeline. Serializes to the recipe format.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pipeline {
    /// Recipe version. Old versions keep running.
    #[serde(default = "one")]
    pub version: u32,
    /// The steps in order.
    #[serde(default)]
    pub steps: Vec<Step>,
    /// Format id or extension the final outputs are converted to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
}

fn one() -> u32 {
    1
}

impl Default for Pipeline {
    fn default() -> Self {
        Self {
            version: 1,
            steps: Vec::new(),
            output: None,
        }
    }
}

impl Pipeline {
    /// A pipeline of one step.
    pub fn single(tool: impl Into<String>, opts: Map<String, Json>) -> Self {
        Self {
            steps: vec![Step {
                tool: tool.into(),
                opts,
                ..Step::default()
            }],
            ..Self::default()
        }
    }

    /// Parse a YAML or JSON recipe.
    pub fn from_recipe(text: &str) -> Result<Self> {
        let pipeline: Pipeline = serde_yaml_ng::from_str(text)
            .map_err(|e| OxiError::usage("E-RECIPE-PARSE", format!("invalid recipe: {e}")))?;
        if pipeline.version != 1 {
            return Err(OxiError::usage(
                "E-RECIPE-VERSION",
                format!(
                    "recipe version {} is not supported by this build",
                    pipeline.version
                ),
            ));
        }
        Ok(pipeline)
    }

    /// Serialize as a YAML recipe.
    pub fn to_yaml(&self) -> Result<String> {
        serde_yaml_ng::to_string(self)
            .map_err(|e| OxiError::internal(format!("recipe serialization failed: {e}")))
    }

    /// Serialize as a JSON recipe.
    pub fn to_json(&self) -> Result<String> {
        serde_json::to_string(self)
            .map_err(|e| OxiError::internal(format!("recipe serialization failed: {e}")))
    }

    /// Parse a filter string such as `ocr:lang=eng | compress:q=70`.
    pub fn from_filter(filter: &str) -> Result<Self> {
        let mut steps = Vec::new();
        for part in split_quoted(filter, '|')? {
            let part = part.trim();
            if part.is_empty() {
                return Err(OxiError::usage(
                    "E-FILTER-PARSE",
                    "empty step in filter chain",
                ));
            }
            let (name, args) = match split_once_quoted(part, ':')? {
                Some((n, a)) => (n, Some(a)),
                None => (part.to_string(), None),
            };
            let name = name.trim();
            if name.is_empty()
                || !name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
            {
                return Err(OxiError::usage(
                    "E-FILTER-PARSE",
                    format!("invalid tool name `{name}`"),
                ));
            }
            let mut opts = Map::new();
            if let Some(args) = args {
                for arg in split_quoted(&args, ',')? {
                    let arg = arg.trim();
                    if arg.is_empty() {
                        continue;
                    }
                    let (key, value) = match split_once_quoted(arg, '=')? {
                        Some((k, v)) => (k.trim().replace('-', "_"), unquote(v.trim())),
                        None => (POSITIONAL_KEY.to_string(), unquote(arg)),
                    };
                    if opts.insert(key.clone(), Json::String(value)).is_some() {
                        return Err(OxiError::usage(
                            "E-FILTER-PARSE",
                            format!("option `{key}` given twice in `{name}`"),
                        ));
                    }
                }
            }
            steps.push(Step {
                tool: name.to_string(),
                opts,
                ..Step::default()
            });
        }
        Ok(Self {
            steps,
            ..Self::default()
        })
    }

    /// Print as a filter string. Fails for DAG pipelines, which only recipes can express.
    pub fn to_filter(&self) -> Result<String> {
        let mut parts = Vec::new();
        for step in &self.steps {
            if step.id.is_some() || !step.inputs.is_empty() {
                return Err(OxiError::usage(
                    "E-FILTER-DAG",
                    "a pipeline with named inputs cannot be written as a filter string",
                ));
            }
            let mut s = step.tool.clone();
            let args: Vec<String> = step
                .opts
                .iter()
                .map(|(k, v)| {
                    let text = match v {
                        Json::String(s) => s.clone(),
                        Json::Array(a) => a
                            .iter()
                            .map(|i| i.as_str().map_or_else(|| i.to_string(), str::to_string))
                            .collect::<Vec<_>>()
                            .join(";"),
                        other => other.to_string(),
                    };
                    let text = quote_if_needed(&text);
                    if k == POSITIONAL_KEY {
                        text
                    } else {
                        format!("{k}={text}")
                    }
                })
                .collect();
            if !args.is_empty() {
                s.push(':');
                s.push_str(&args.join(","));
            }
            parts.push(s);
        }
        Ok(parts.join(" | "))
    }
}

fn quote_if_needed(s: &str) -> String {
    if s.is_empty()
        || s.chars()
            .any(|c| matches!(c, '|' | ',' | '=' | ':' | ' ' | '\'' | '"'))
    {
        if s.contains('\'') {
            format!("\"{s}\"")
        } else {
            format!("'{s}'")
        }
    } else {
        s.to_string()
    }
}

fn unquote(s: &str) -> String {
    let b = s.as_bytes();
    if b.len() >= 2 && (b[0] == b'\'' || b[0] == b'"') && b[b.len() - 1] == b[0] {
        s[1..s.len() - 1].to_string()
    } else {
        s.to_string()
    }
}

/// Split on `sep` outside quotes. A backslash escapes the next character,
/// including the separator and quote marks, and is not kept.
fn split_quoted(s: &str, sep: char) -> Result<Vec<String>> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                // Only the separator (and quotes) is consumed here. Other
                // escapes stay so a later split, such as `,` after `|`,
                // still sees them.
                Some(escaped) if escaped == sep || escaped == '\'' || escaped == '"' => {
                    current.push(escaped);
                }
                Some(escaped) => {
                    current.push('\\');
                    current.push(escaped);
                }
                None => {
                    return Err(OxiError::usage(
                        "E-FILTER-PARSE",
                        "trailing escape in filter string",
                    ));
                }
            }
            continue;
        }
        match quote {
            Some(q) if c == q => {
                quote = None;
                current.push(c);
            }
            Some(_) => current.push(c),
            None if c == '\'' || c == '"' => {
                quote = Some(c);
                current.push(c);
            }
            None if c == sep => parts.push(std::mem::take(&mut current)),
            None => current.push(c),
        }
    }
    if quote.is_some() {
        return Err(OxiError::usage(
            "E-FILTER-PARSE",
            "unterminated quote in filter string",
        ));
    }
    parts.push(current);
    Ok(parts)
}

fn split_once_quoted(s: &str, sep: char) -> Result<Option<(String, String)>> {
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for (i, c) in s.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if c == '\\' {
            escaped = true;
            continue;
        }
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '\'' || c == '"' => quote = Some(c),
            None if c == sep => {
                return Ok(Some((
                    s[..i].to_string(),
                    s[i + c.len_utf8()..].to_string(),
                )));
            }
            None => {}
        }
    }
    if escaped {
        return Err(OxiError::usage(
            "E-FILTER-PARSE",
            "trailing escape in filter string",
        ));
    }
    if quote.is_some() {
        return Err(OxiError::usage(
            "E-FILTER-PARSE",
            "unterminated quote in filter string",
        ));
    }
    Ok(None)
}

/// Resolve a step's tool name against the registry and the kinds of its inputs.
///
/// A full id wins. A bare verb matches every `<family>.<verb>` user tool; when
/// several match, the one whose input kind is cheapest to reach from the first
/// input wins. Fails with `E-TOOL-UNKNOWN`.
pub fn resolve_tool<'r>(
    registry: &'r Registry,
    name: &str,
    first_input: Option<Kind>,
) -> Result<&'r dyn Tool> {
    if let Some(tool) = registry.get(name) {
        return Ok(tool);
    }
    let mut best: Option<(u64, &dyn Tool)> = None;
    for tool in registry.user_tools().filter(|t| verb_of(t.id()) == name) {
        let sig = tool.signature();
        let cost = match (first_input, sig.input) {
            (None, _) => 0,
            (Some(Kind::Format(f)), Kind::Any) => {
                if f.info()
                    .is_some_and(|i| i.family.as_str() == family_of(tool.id()))
                {
                    0
                } else {
                    500
                }
            }
            // A tool that takes a file cannot take an in-memory value.
            (Some(_), Kind::Any) => continue,
            (Some(from), to) => match route_cost(registry, from, to) {
                Some(c) => c,
                None => continue,
            },
        };
        if best.as_ref().is_none_or(|(c, _)| cost < *c) {
            best = Some((cost, tool));
        }
    }
    best.map(|(_, t)| t).ok_or_else(|| {
        let mut similar: Vec<&str> = registry
            .user_tools()
            .map(|t| t.id())
            .filter(|id| {
                id.contains(name) || verb_of(id).starts_with(name.get(..3).unwrap_or(name))
            })
            .take(6)
            .collect();
        similar.sort_unstable();
        let err = OxiError::usage(
            "E-TOOL-UNKNOWN",
            format!("no tool named `{name}` applies here"),
        );
        if similar.is_empty() {
            err.with_hint("run `oxi tools` to list available tools")
        } else {
            err.with_hint(format!("did you mean: {}", similar.join(", ")))
        }
    })
}

/// Options for [`execute`].
#[derive(Debug, Clone, Default)]
pub struct ExecOptions {
    /// Kind the final outputs are converted to. `None` keeps what the last step gave,
    /// unless the pipeline's `output` field names a format.
    pub target: Option<Kind>,
    /// Options offered to implicit conversion steps (`--quality 80` on `oxi a.png a.jpg`).
    pub convert_opts: Map<String, Json>,
}

#[derive(Clone)]
struct Item {
    value: Value,
    stem: Option<String>,
}

fn stem_of(value: &Value) -> Option<String> {
    match value {
        Value::Bytes(b) => b.stem().map(str::to_string),
        _ => None,
    }
}

/// Run a pipeline over in-memory values.
///
/// Each step's inputs are converted to the kind its tool declares, so
/// `resize` (a `Raster` tool) works directly on a JPEG file. Tools with
/// [`Arity::One`] run once per value. Output blobs always carry a `name`:
/// the tool's own, or the input's stem plus the output format's extension.
pub fn execute(
    ctx: &Ctx,
    pipeline: &Pipeline,
    inputs: Vec<Value>,
    exec: &ExecOptions,
) -> Result<Vec<Value>> {
    let mut current: Vec<Item> = Vec::with_capacity(inputs.len());
    for value in inputs {
        let stem = stem_of(&value);
        // Fix the format of undetected blobs up front so every step sees a
        // kind. Bytes no detector recognises stay unknown: a tool that takes
        // any file (hashing, encryption) can still use them, and every other
        // step reports E-DETECT-UNKNOWN when it asks for their kind.
        let value = match value {
            Value::Bytes(mut blob) if blob.format.is_none() => {
                if let Ok(format) = ctx.format_of(&blob) {
                    blob.format = Some(format);
                }
                Value::Bytes(blob)
            }
            other => other,
        };
        current.push(Item { value, stem });
    }
    // Keep only what a later step actually refers to, so a large input is not
    // held alive for the whole pipeline.
    let referenced: std::collections::HashSet<&str> = pipeline
        .steps
        .iter()
        .flat_map(|s| s.inputs.iter().map(String::as_str))
        .collect();
    let mut named: HashMap<String, Vec<Item>> = HashMap::new();
    if referenced.contains("input") {
        named.insert("input".to_string(), current.clone());
    }

    for step in &pipeline.steps {
        ctx.check_cancelled()?;
        let ins: Vec<Item> = if step.inputs.is_empty() {
            std::mem::take(&mut current)
        } else {
            let mut all = Vec::new();
            for (i, id) in step.inputs.iter().enumerate() {
                // A repeated id would let a short recipe double its work at every step.
                if step.inputs[..i].contains(id) {
                    return Err(OxiError::usage(
                        "E-RECIPE-INPUT",
                        format!("step `{}` lists input `{id}` more than once", step.tool),
                    ));
                }
                let items = named.get(id).ok_or_else(|| {
                    OxiError::usage(
                        "E-RECIPE-INPUT",
                        format!("step `{}` refers to unknown input `{id}`", step.tool),
                    )
                })?;
                all.extend(items.iter().cloned());
            }
            all
        };
        if ins.is_empty() {
            let tool = resolve_tool(&ctx.registry, &step.tool, None)?;
            if !tool.allows_empty_input() {
                return Err(OxiError::usage(
                    "E-PIPE-EMPTY",
                    format!("step `{}` has no input", step.tool),
                ));
            }
            let opts = tool.options().resolve(&step.opts)?;
            let produced = tool.run(ctx, Vec::new(), &opts)?;
            let mut outs = Vec::with_capacity(produced.len());
            for value in produced {
                outs.push(Item {
                    stem: stem_of(&value),
                    value,
                });
            }
            if outs.is_empty() && tool.signature().role != Role::Inspect {
                return Err(no_output(tool.id()));
            }
            ctx.limits.check_entries(outs.len() as u64)?;
            if let Some(id) = &step.id
                && referenced.contains(id.as_str())
            {
                named.insert(id.clone(), outs.clone());
            }
            current = outs;
            continue;
        }
        ctx.limits.check_entries(ins.len() as u64)?;
        let first_kind = match ctx.kind_of(&ins[0].value) {
            Ok(kind) => Some(kind),
            // Undetectable bytes can still go to a tool that takes any file.
            Err(e) if e.code == "E-DETECT-UNKNOWN" => {
                match resolve_tool(&ctx.registry, &step.tool, None) {
                    Ok(tool) if tool.signature().input == Kind::Any => None,
                    _ => return Err(e),
                }
            }
            Err(e) => return Err(e),
        };
        let tool = resolve_tool(&ctx.registry, &step.tool, first_kind)?;
        let sig = tool.signature();
        let schema = tool.options();

        let mut raw = step.opts.clone();
        if let Some(value) = raw.remove(POSITIONAL_KEY) {
            if let Some(spec) = schema.positional()
                && raw
                    .keys()
                    .any(|k| schema.find(k).is_some_and(|s| s.name == spec.name))
            {
                return Err(OxiError::usage(
                    "E-OPT-DUPLICATE",
                    format!(
                        "option `{}` is given both as a bare value and by name",
                        spec.name
                    ),
                ));
            }
            let spec = schema.positional().ok_or_else(|| {
                OxiError::usage(
                    "E-OPT-POSITIONAL",
                    format!("`{}` takes no bare value; use key=value", tool.id()),
                )
            })?;
            raw.insert(spec.name.to_string(), value);
        }
        let opts = schema.resolve(&raw)?;

        let mut adapted = Vec::with_capacity(ins.len());
        for item in ins {
            let value = if sig.input == Kind::Any {
                match item.value {
                    v @ Value::Bytes(_) => v,
                    other => {
                        let kind = other.kind().map_or_else(String::new, |k| k.to_string());
                        return Err(OxiError::usage(
                            "E-PIPE-KIND",
                            format!(
                                "`{}` needs a file but the previous step produced {kind}",
                                tool.id()
                            ),
                        )
                        .with_hint("add a `convert` step that names a file format before it"));
                    }
                }
            } else {
                ctx.convert_with(item.value, sig.input, &exec.convert_opts)?
            };
            adapted.push(Item {
                value,
                stem: item.stem,
            });
        }

        let mut outs: Vec<Item> = Vec::new();
        match sig.input_arity {
            Arity::One => {
                for item in adapted {
                    ctx.check_cancelled()?;
                    let stem = item.stem.clone();
                    for value in tool.run(ctx, vec![item.value], &opts)? {
                        outs.push(Item {
                            stem: stem_of(&value).or_else(|| stem.clone()),
                            value,
                        });
                    }
                }
            }
            Arity::Many => {
                let stem = adapted.first().and_then(|i| i.stem.clone());
                let values = adapted.into_iter().map(|i| i.value).collect();
                for value in tool.run(ctx, values, &opts)? {
                    outs.push(Item {
                        stem: stem_of(&value).or_else(|| stem.clone()),
                        value,
                    });
                }
            }
        }
        if outs.is_empty() && sig.role != Role::Inspect {
            return Err(no_output(tool.id()));
        }
        ctx.limits.check_entries(outs.len() as u64)?;
        if let Some(id) = &step.id
            && referenced.contains(id.as_str())
        {
            named.insert(id.clone(), outs.clone());
        }
        current = outs;
    }

    let target = match (exec.target, &pipeline.output) {
        (Some(kind), _) => Some(kind),
        (None, Some(name)) => Some(Kind::Format(crate::FormatId::parse(name).ok_or_else(
            || {
                OxiError::unsupported(
                    "E-FORMAT-UNKNOWN",
                    format!("unknown output format `{name}`"),
                )
            },
        )?)),
        (None, None) => None,
    };

    let mut results = Vec::with_capacity(current.len());
    for item in current {
        let mut value = match target {
            Some(kind) => ctx.convert_with(item.value, kind, &exec.convert_opts)?,
            None => item.value,
        };
        if let Value::Bytes(blob) = &mut value {
            match blob.format {
                // Unknown format: keep whatever name the tool gave (extracted or decrypted files).
                None => {
                    if blob.name.is_none() {
                        blob.name = Some(item.stem.unwrap_or_else(|| "output".to_string()));
                    }
                }
                Some(format) => {
                    let named_right = blob
                        .name
                        .as_deref()
                        .is_some_and(|n| crate::FormatId::from_file_name(n) == Some(format));
                    if !named_right {
                        let stem = blob
                            .stem()
                            .map(str::to_string)
                            .or(item.stem)
                            .unwrap_or_else(|| "output".to_string());
                        blob.name = Some(format!("{stem}.{}", format.extension()));
                    }
                }
            }
        }
        results.push(value);
    }
    Ok(results)
}

/// Describe what [`execute`] would do, without running anything: the resolved
/// tool ids and the implicit conversions between them. Used by `--dry-run` and
/// `--explain`.
pub fn explain(
    registry: &Registry,
    pipeline: &Pipeline,
    input: Kind,
    target: Option<Kind>,
) -> Result<Vec<String>> {
    let mut lines = Vec::new();
    let mut kind = input;
    for step in &pipeline.steps {
        let tool = resolve_tool(registry, &step.tool, Some(kind))?;
        let sig = tool.signature();
        if sig.input != Kind::Any && sig.input != kind {
            let route = crate::planner::plan(registry, kind, sig.input)?;
            lines.push(format!("convert  {}", route.explain(registry)));
        }
        lines.push(format!(
            "run      {}  ({} -> {})",
            tool.id(),
            sig.input,
            sig.output
        ));
        if sig.output != Kind::Any {
            kind = sig.output;
        }
    }
    if let Some(target) = target
        && target != kind
    {
        let route = crate::planner::plan(registry, kind, target)?;
        lines.push(format!("convert  {}", route.explain(registry)));
    }
    Ok(lines)
}

/// Emit a `Started` event for an input. Shells call this before [`execute`].
pub fn announce(ctx: &Ctx, input: &str, pipeline: &Pipeline) {
    let tool = if pipeline.steps.len() == 1 {
        Some(pipeline.steps[0].tool.clone())
    } else {
        None
    };
    ctx.emit(Event::Started {
        input: input.to_string(),
        tool,
    });
}

/// A transform that produced nothing: the input held nothing it could make
/// (an empty archive, a filter that matched nothing), not a crash.
fn no_output(tool: &str) -> OxiError {
    OxiError::usage(
        "E-NO-OUTPUT",
        format!("tool `{tool}` produced no output for this input"),
    )
    .with_hint("the input may be empty, or the options may exclude everything it holds")
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::format::{JPEG, PNG, TXT};
    use crate::ir::{PixelFormat, Raster};
    use crate::options::{Options, ToolOptions};
    use crate::tool::{Cost, Signature};
    use crate::value::{Blob, IrKind};
    use crate::{Ctx, Registry};
    use std::sync::Arc;

    // Toy codecs: a "png" is `P<w>x<h>`, a "jpeg" is `J<w>x<h>`.
    fn parse(data: &[u8]) -> (u32, u32) {
        let s = std::str::from_utf8(&data[1..]).unwrap();
        let (w, h) = s.split_once('x').unwrap();
        (w.parse().unwrap(), h.parse().unwrap())
    }
    struct Dec(&'static str, crate::FormatId);
    impl Tool for Dec {
        fn id(&self) -> &'static str {
            self.0
        }
        fn summary(&self) -> &'static str {
            "decode"
        }
        fn signature(&self) -> Signature {
            Signature::decode(self.1, IrKind::Raster)
        }
        fn run(&self, _: &Ctx, mut inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let blob = inputs.remove(0).into_blob()?;
            let (w, h) = parse(&blob.data);
            Ok(vec![
                Raster::still(w, h, PixelFormat::L8, vec![0; (w * h) as usize]).into(),
            ])
        }
    }
    struct Enc(&'static str, crate::FormatId, char, bool);
    impl Tool for Enc {
        fn id(&self) -> &'static str {
            self.0
        }
        fn summary(&self) -> &'static str {
            "encode"
        }
        fn signature(&self) -> Signature {
            Signature::encode(IrKind::Raster, self.1)
        }
        fn estimate(&self, _: Option<&crate::ProbeReport>) -> Cost {
            if self.3 { Cost::LOSSY } else { Cost::LOSSLESS }
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let r = inputs[0].as_raster()?;
            Ok(vec![
                Blob::new(
                    format!("{}{}x{}", self.2, r.width, r.height).into_bytes(),
                    self.1,
                )
                .into(),
            ])
        }
    }
    #[derive(crate::ToolOptions)]
    struct ResizeOpts {
        /// New width
        #[opt(positional, range = 1..=10000)]
        width: u32,
    }
    struct Resize;
    impl Tool for Resize {
        fn id(&self) -> &'static str {
            "image.resize"
        }
        fn summary(&self) -> &'static str {
            "resize"
        }
        fn signature(&self) -> Signature {
            Signature::transform(Kind::Ir(IrKind::Raster))
        }
        fn options(&self) -> &'static crate::OptionSchema {
            ResizeOpts::schema()
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
            let o = ResizeOpts::from_options(opts)?;
            let r = inputs[0].as_raster()?;
            Ok(vec![
                Raster::still(
                    o.width,
                    r.height,
                    r.format,
                    vec![0; (o.width * r.height) as usize],
                )
                .into(),
            ])
        }
    }

    fn ctx() -> Ctx {
        let mut reg = Registry::new();
        reg.add(Dec("image.decode.png", PNG));
        reg.add(Dec("image.decode.jpeg", JPEG));
        reg.add(Enc("image.encode.png", PNG, 'P', false));
        reg.add(Enc("image.encode.jpeg", JPEG, 'J', true));
        reg.add(Resize);
        Ctx::new(Arc::new(reg))
    }

    #[test]
    fn filter_round_trip() {
        let p = Pipeline::from_filter("ocr:lang=eng | compress:q=70,'a|b' | strip").unwrap();
        assert_eq!(p.steps.len(), 3);
        assert_eq!(p.steps[1].opts["q"], "70");
        assert_eq!(p.steps[1].opts[POSITIONAL_KEY], "a|b");
        let again = Pipeline::from_filter(&p.to_filter().unwrap()).unwrap();
        assert_eq!(p, again);
        assert_eq!(
            Pipeline::from_filter("a | | b").unwrap_err().code,
            "E-FILTER-PARSE"
        );
        assert_eq!(
            Pipeline::from_filter("a:x='oops").unwrap_err().code,
            "E-FILTER-PARSE"
        );
        let quoted = Pipeline::from_filter(r#"watermark:text="A,B""#).unwrap();
        assert_eq!(quoted.steps[0].opts["text"], "A,B");
        let escaped = Pipeline::from_filter(r"watermark:text=A\,B").unwrap();
        assert_eq!(escaped.steps[0].opts["text"], "A,B");
        let pipes = Pipeline::from_filter(r"a:x=1\|2 | b:y=2").unwrap();
        assert_eq!(pipes.steps.len(), 2);
        assert_eq!(pipes.steps[0].opts["x"], "1|2");
        assert_eq!(pipes.steps[1].opts["y"], "2");
    }

    #[test]
    fn recipe_round_trip() {
        let yaml =
            "version: 1\nsteps:\n  - tool: pdf.compress\n    opts: { quality: 70 }\noutput: pdf\n";
        let p = Pipeline::from_recipe(yaml).unwrap();
        assert_eq!(p.steps[0].opts["quality"], 70);
        assert_eq!(Pipeline::from_recipe(&p.to_yaml().unwrap()).unwrap(), p);
        assert_eq!(Pipeline::from_recipe(&p.to_json().unwrap()).unwrap(), p);
        assert_eq!(
            Pipeline::from_recipe("version: 9\nsteps: []\n")
                .unwrap_err()
                .code,
            "E-RECIPE-VERSION"
        );
    }

    #[test]
    fn implicit_convert_and_naming() {
        let ctx = ctx();
        let input = Value::Bytes(Blob::unknown(&b"P4x3"[..]).named("photo.png"));
        let exec = ExecOptions {
            target: Some(Kind::Format(JPEG)),
            ..Default::default()
        };
        let out = execute(&ctx, &Pipeline::default(), vec![input], &exec).unwrap();
        let blob = out[0].as_blob().unwrap();
        assert_eq!(&blob.data[..], b"J4x3");
        assert_eq!(blob.name.as_deref(), Some("photo.jpg"));
    }

    #[test]
    fn verb_resolution_and_positional() {
        let ctx = ctx();
        let input = Value::Bytes(Blob::new(&b"P4x3"[..], PNG).named("a.png"));
        let p = Pipeline::from_filter("resize:8").unwrap();
        let exec = ExecOptions {
            target: Some(Kind::Format(PNG)),
            ..Default::default()
        };
        let out = execute(&ctx, &p, vec![input.clone()], &exec).unwrap();
        assert_eq!(&out[0].as_blob().unwrap().data[..], b"P8x3");

        let lines = explain(
            &ctx.registry,
            &p,
            Kind::Format(PNG),
            Some(Kind::Format(JPEG)),
        )
        .unwrap();
        assert_eq!(lines.len(), 3, "{lines:?}");
        assert!(lines[2].contains("lossy"));

        let bad = Pipeline::from_filter("resize:0").unwrap();
        assert_eq!(
            execute(&ctx, &bad, vec![input.clone()], &exec)
                .unwrap_err()
                .code,
            "E-OPT-RANGE"
        );
        let unknown = Pipeline::from_filter("frobnicate").unwrap();
        assert_eq!(
            execute(&ctx, &unknown, vec![input], &exec)
                .unwrap_err()
                .code,
            "E-TOOL-UNKNOWN"
        );
    }

    /// Takes any file and reports its length, like `crypto.hash`.
    struct Len;
    impl Tool for Len {
        fn id(&self) -> &'static str {
            "crypto.hash"
        }
        fn summary(&self) -> &'static str {
            "length of any file"
        }
        fn signature(&self) -> Signature {
            Signature::new(Kind::Any, Kind::Format(TXT), Role::Inspect)
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let n = inputs[0].as_blob()?.data.len();
            Ok(vec![Blob::new(n.to_string().into_bytes(), TXT).into()])
        }
    }

    #[test]
    fn undetectable_bytes_reach_any_file_tools_only() {
        let mut reg = Registry::new();
        reg.add(Len);
        reg.add(Resize);
        let ctx = Ctx::new(Arc::new(reg));
        let exec = ExecOptions::default();
        // No detector is installed, so these bytes have no known format.
        let unknown = || Value::Bytes(Blob::unknown(&b"\x00\x9f\x13 opaque"[..]));
        let out = execute(
            &ctx,
            &Pipeline::from_filter("hash").unwrap(),
            vec![unknown()],
            &exec,
        )
        .unwrap();
        assert_eq!(out[0].as_blob().unwrap().data.as_ref(), b"10");
        let err = execute(
            &ctx,
            &Pipeline::from_filter("resize:8").unwrap(),
            vec![unknown()],
            &exec,
        )
        .unwrap_err();
        assert_eq!(err.code, "E-DETECT-UNKNOWN");
    }

    /// A transform that finds nothing to produce, like extracting an
    /// archive that holds only folders.
    struct Nothing;
    impl Tool for Nothing {
        fn id(&self) -> &'static str {
            "archive.extract"
        }
        fn summary(&self) -> &'static str {
            "produces nothing"
        }
        fn signature(&self) -> Signature {
            Signature::new(Kind::Any, Kind::Any, Role::Transform).many_out()
        }
        fn run(&self, _: &Ctx, _: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            Ok(Vec::new())
        }
    }

    #[test]
    fn a_transform_with_no_output_is_a_usage_error_not_internal() {
        let mut reg = Registry::new();
        reg.add(Nothing);
        let ctx = Ctx::new(Arc::new(reg));
        let err = execute(
            &ctx,
            &Pipeline::from_filter("extract").unwrap(),
            vec![Value::Bytes(Blob::new(&b"x"[..], TXT))],
            &ExecOptions::default(),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-NO-OUTPUT");
        assert!(err.hint.is_some());
        assert_ne!(err.kind, crate::ErrorKind::Internal);
    }

    #[test]
    fn no_route_lists_alternatives() {
        let ctx = ctx();
        let err =
            crate::planner::plan(&ctx.registry, Kind::Format(PNG), Kind::Format(TXT)).unwrap_err();
        assert_eq!(err.code, "E-NO-ROUTE");
        assert_eq!(err.exit_code(), 3);
        assert!(err.hint.clone().unwrap().contains("jpeg"));
    }

    #[test]
    fn cancellation_stops_the_run() {
        let ctx = ctx();
        ctx.cancel.cancel();
        let input = Value::Bytes(Blob::new(&b"P4x3"[..], PNG));
        let err = execute(
            &ctx,
            &Pipeline::from_filter("resize:8").unwrap(),
            vec![input],
            &ExecOptions::default(),
        )
        .unwrap_err();
        assert_eq!(err.exit_code(), 130);
    }
}
