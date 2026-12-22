//! Pipeline builder, CLI command and recipe YAML.
//!
//! The filter string is [`oxi::Pipeline::to_filter`] after tool ids are shown
//! as verbs, which is the form `oxi input.pdf -f "compress:quality=70" out.pdf`
//! teaches. The YAML is [`oxi::Pipeline::to_yaml`] with the full tool id, and
//! it parses back through [`oxi::Pipeline::from_recipe`].

use crate::forms::{options_json, validate_values};
use oxi::{FormatId, OxiError, Pipeline, Step};
use serde_json::Map;
use std::collections::BTreeMap;

/// One step the user is editing, before it is compiled.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BuiltStep {
    /// Registry tool id (`pdf.compress`) or a verb.
    pub tool: String,
    /// Form text keyed by option name or alias. Empty values are dropped at compile time.
    pub values: BTreeMap<String, String>,
}

/// An ordered list of steps plus an optional target format.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PipelineBuilder {
    /// Steps in run order.
    pub steps: Vec<BuiltStep>,
    /// Format id or extension for the pipeline's `output` field.
    pub output: Option<String>,
}

impl PipelineBuilder {
    /// Append a tool with no options filled in yet.
    pub fn add_tool(&mut self, id: impl Into<String>) {
        self.steps.push(BuiltStep {
            tool: id.into(),
            values: BTreeMap::new(),
        });
    }

    /// Set one option on `index`. Fails with `E-UI-STEP` when the index is past the end.
    pub fn set_value(
        &mut self,
        index: usize,
        name: impl Into<String>,
        value: impl Into<String>,
    ) -> oxi::Result<()> {
        let Some(step) = self.steps.get_mut(index) else {
            return Err(OxiError::usage(
                "E-UI-STEP",
                format!("there is no pipeline step {index}"),
            ));
        };
        step.values.insert(name.into(), value.into());
        Ok(())
    }

    /// Drop the step at `index`.
    pub fn remove(&mut self, index: usize) -> oxi::Result<()> {
        if index >= self.steps.len() {
            return Err(OxiError::usage(
                "E-UI-STEP",
                format!("there is no pipeline step {index}"),
            ));
        }
        self.steps.remove(index);
        Ok(())
    }

    /// Validate every step against the registry and build a [`Pipeline`].
    ///
    /// Only options the user typed are stored. Schema defaults stay implicit
    /// so the CLI line matches what was asked for. Unknown tools are
    /// `E-TOOL-UNKNOWN`. Unknown formats are `E-FORMAT-UNKNOWN`.
    pub fn compile(&self, registry: &oxi::Registry) -> oxi::Result<Pipeline> {
        let mut steps = Vec::with_capacity(self.steps.len());
        for step in &self.steps {
            let tool = registry.get(&step.tool).ok_or_else(|| {
                OxiError::usage("E-TOOL-UNKNOWN", format!("unknown tool `{}`", step.tool))
                    .with_hint("tool ids come from the registry, for example pdf.compress")
            })?;
            let pairs: Vec<(String, String)> = step
                .values
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            let raw = crate::forms::raw_from_text(&pairs);
            let resolved = validate_values(tool.options(), &raw)?;
            let resolved_json = options_json(&resolved);
            let mut opts = Map::new();
            for spec in tool.options().options {
                let mentioned = raw.keys().any(|key| {
                    tool.options()
                        .find(key)
                        .is_some_and(|found| found.name == spec.name)
                });
                if !mentioned {
                    continue;
                }
                if let Some(value) = resolved_json.get(spec.name) {
                    opts.insert(spec.name.to_string(), value.clone());
                }
            }
            steps.push(Step {
                tool: step.tool.clone(),
                opts,
                ..Step::default()
            });
        }
        let output = match &self.output {
            Some(fmt) if !fmt.trim().is_empty() => {
                let fmt = fmt.trim();
                if FormatId::parse(fmt).is_none() {
                    return Err(OxiError::unsupported(
                        "E-FORMAT-UNKNOWN",
                        format!("unknown format `{fmt}`"),
                    ));
                }
                Some(fmt.to_string())
            }
            _ => None,
        };
        Ok(Pipeline {
            version: 1,
            steps,
            output,
        })
    }
}

/// `oxi <input> -f "<filter>" <output>`, or without `-f` when the pipeline has no steps.
pub fn cli_command(input: &str, output: &str, pipeline: &Pipeline) -> oxi::Result<String> {
    let mut shown = pipeline.clone();
    for step in &mut shown.steps {
        step.tool = cli_tool_name(&step.tool).to_string();
    }
    let filter = shown.to_filter()?;
    let mut parts = Vec::with_capacity(5);
    parts.push("oxi".to_string());
    parts.push(shell_quote(input));
    if !filter.is_empty() {
        parts.push("-f".to_string());
        parts.push(shell_quote(&filter));
    }
    parts.push(shell_quote(output));
    Ok(parts.join(" "))
}

/// Recipe YAML (`version`, `steps`, optional `output`) from the engine's own serializer.
pub fn recipe_yaml(pipeline: &Pipeline) -> oxi::Result<String> {
    pipeline.to_yaml()
}

/// File name for a pipeline result: the input stem plus the target extension.
pub fn output_name(input_name: &str, pipeline: &Pipeline) -> String {
    let stem = file_stem(input_name);
    let ext = pipeline.output.as_deref().map_or_else(
        || {
            input_name
                .rsplit_once('.')
                .map(|(_, ext)| ext)
                .unwrap_or("bin")
        },
        |fmt| FormatId::parse(fmt).map_or(fmt, |id| id.extension()),
    );
    if ext.is_empty() {
        stem
    } else {
        format!("{stem}.{ext}")
    }
}

/// [`output_name`] for a command run next to its input, where the same name
/// would write over the file being read. Batch writes elsewhere and keeps it.
pub fn output_beside(input_name: &str, pipeline: &Pipeline) -> String {
    let name = output_name(input_name, pipeline);
    if name != input_name.rsplit(['/', '\\']).next().unwrap_or(input_name) {
        return name;
    }
    match name.split_once('.') {
        Some((stem, ext)) => format!("{stem}-out.{ext}"),
        None => format!("{name}-out"),
    }
}

fn file_stem(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let lower = base.to_ascii_lowercase();
    for suffix in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
        if lower.ends_with(suffix) {
            let end = base.len().saturating_sub(suffix.len());
            return base.get(..end).unwrap_or(base).to_string();
        }
    }
    match base.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem.to_string(),
        _ => base.to_string(),
    }
}

fn cli_tool_name(id: &str) -> &str {
    match id.split_once('.') {
        Some((_, verb)) if !verb.is_empty() => verb,
        _ => id,
    }
}

fn shell_quote(s: &str) -> String {
    if is_bare(s) {
        return s.to_string();
    }
    if !s.contains('\'') && s.chars().any(|c| matches!(c, '$' | '`' | '\\' | '!')) {
        return format!("'{s}'");
    }
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

fn is_bare(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '/' | '_' | '-' | '+'))
}
