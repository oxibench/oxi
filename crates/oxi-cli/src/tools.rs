//! Everything generated from the registry at run time: tool subcommands with
//! flags from each tool's [`OptionSchema`], `oxi tools`, `oxi help <tool>`,
//! completions and man pages. There is no per-tool code here.

use crate::args::{self, GLOBAL_LONGS, GLOBAL_SHORTS};
use clap::{Arg, ArgAction, ArgMatches, Command, ValueHint};
use oxi::core::options::{OptType, OptionSpec};
use oxi::core::tool::{family_of, verb_of};
use oxi::{OxiError, Registry, Role, Stability, Tool};
use serde_json::{Map, Value as Json};
use std::fmt::Write as _;

/// clap id of a tool option.
fn opt_id(spec: &OptionSpec) -> String {
    format!("opt:{}", spec.name)
}

/// The long flag of a tool option: kebab-case, renamed `opt-<name>` when it
/// clashes with a global flag.
pub fn long_flag(spec: &OptionSpec) -> String {
    let flag = spec.flag();
    if GLOBAL_LONGS.contains(&flag.as_str()) {
        format!("opt-{flag}")
    } else {
        flag
    }
}

fn type_name(t: &OptType) -> &'static str {
    match t {
        OptType::Bool => "BOOL",
        OptType::Int => "N",
        OptType::Float => "NUM",
        OptType::String => "TEXT",
        OptType::Path => "PATH",
        OptType::List(inner) => type_name(inner),
    }
}

fn fmt_num(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

/// Help text with the default, range and choices appended.
pub fn option_help(spec: &OptionSpec) -> String {
    let mut h = spec.doc.to_string();
    if spec.required {
        h.push_str(" [required]");
    }
    if spec.min.is_some() || spec.max.is_some() {
        let lo = spec.min.map_or_else(String::new, fmt_num);
        let hi = spec.max.map_or_else(String::new, fmt_num);
        let _ = write!(h, " [range: {lo}..={hi}]");
    }
    if let Some(d) = spec.default {
        let _ = write!(h, " [default: {d}]");
    }
    if matches!(spec.ty, OptType::List(_)) {
        h.push_str(" [repeatable, or separate with ;]");
    }
    if let Some(a) = spec.alias {
        let _ = write!(h, " [filter alias: {a}]");
    }
    h
}

/// One clap argument for one tool option.
pub fn option_arg(spec: &'static OptionSpec) -> Arg {
    let mut arg = Arg::new(opt_id(spec))
        .long(long_flag(spec))
        .help(option_help(spec));
    if let Some(alias) = spec.alias {
        let mut chars = alias.chars();
        match (chars.next(), chars.next()) {
            (Some(c), None) if !GLOBAL_SHORTS.contains(&c) && c.is_ascii_alphanumeric() => {
                arg = arg.short(c);
            }
            (Some(_), Some(_)) if !GLOBAL_LONGS.contains(&alias) && alias != spec.flag() => {
                arg = arg.alias(alias);
            }
            _ => {}
        }
    }
    match &spec.ty {
        OptType::Bool => arg
            .num_args(0..=1)
            .require_equals(true)
            .default_missing_value("true")
            .value_name("BOOL")
            .value_parser(["true", "false", "yes", "no", "on", "off", "1", "0"])
            .hide_possible_values(true),
        ty => {
            arg = arg.num_args(1).value_name(type_name(ty));
            if !spec.choices.is_empty() {
                arg = arg.value_parser(clap::builder::PossibleValuesParser::new(
                    spec.choices.iter().copied(),
                ));
            }
            if matches!(ty, OptType::Path)
                || matches!(ty, OptType::List(inner) if matches!(inner, OptType::Path))
            {
                arg = arg.value_hint(ValueHint::AnyPath);
            }
            if matches!(ty, OptType::List(_)) {
                arg = arg.action(ArgAction::Append);
            }
            arg
        }
    }
}

/// Raw options from matches, keyed by snake_case name, for `Step::opts`.
pub fn collect_options(tool: &dyn Tool, m: &ArgMatches) -> Map<String, Json> {
    let mut out = Map::new();
    for spec in tool.options().options {
        let id = opt_id(spec);
        let Ok(Some(values)) = m.try_get_many::<String>(&id) else {
            continue;
        };
        let values: Vec<Json> = values.map(|v| Json::String(v.clone())).collect();
        let value = match &spec.ty {
            OptType::List(_) => Json::Array(values),
            _ => values.into_iter().next().unwrap_or(Json::Null),
        };
        out.insert(spec.name.to_string(), value);
    }
    out
}

fn tool_about(tool: &dyn Tool) -> String {
    let mut s = tool.summary().to_string();
    if tool.stability() == Stability::Experimental {
        s.push_str(" [experimental: needs -X]");
    }
    s
}

/// The `oxi <family> <verb>` subcommand of one tool.
pub fn tool_command(tool: &dyn Tool) -> Command {
    let sig = tool.signature();
    let inputs = Arg::new("inputs")
        .value_name("INPUTS")
        .num_args(0..)
        .value_hint(ValueHint::FilePath)
        .help(if tool.allows_empty_input() {
            "Optional. This tool runs with no input file (globs, `-`, @list.txt)"
        } else if sig.input_arity == oxi::Arity::Many {
            "Input files, all processed together (globs, `-`, @list.txt)"
        } else {
            "Input files, each processed on its own (globs, `-`, @list.txt)"
        });
    let mut cmd = Command::new(verb_of(tool.id()).to_string())
        .about(tool_about(tool))
        .after_help(format!(
            "Tool id: {}  ({} -> {})\nSee `oxi help {}` for examples.",
            tool.id(),
            sig.input,
            sig.output,
            tool.id()
        ))
        .arg(inputs);
    if tool.stability() == Stability::Experimental {
        cmd = cmd.before_help("experimental: may change in any minor release; enable with -X");
    }
    for spec in tool.options().options {
        cmd = cmd.arg(option_arg(spec));
    }
    cmd
}

/// User tools of one family.
pub fn family_tools<'r>(reg: &'r Registry, family: &str) -> Vec<&'r dyn Tool> {
    reg.user_tools()
        .filter(|t| family_of(t.id()) == family)
        .collect()
}

/// `oxi <family>` with one subcommand per tool.
pub fn family_command(reg: &Registry, family: &str) -> Command {
    let tools = family_tools(reg, family);
    let mut cmd = Command::new(family.to_string())
        .about(format!("{family} tools"))
        .subcommand_required(true)
        .arg_required_else_help(true);
    if tools.is_empty() {
        cmd = cmd.about(format!("{family} tools (none in this build)"));
    }
    for t in tools {
        cmd = cmd.subcommand(tool_command(t));
    }
    cmd
}

/// The whole command tree, for completions and man pages.
pub fn full_command(reg: &Registry) -> Command {
    let mut cmd = args::root().subcommands(args::static_subcommands());
    for family in args::FAMILIES {
        if !family_tools(reg, family).is_empty() {
            cmd = cmd.subcommand(family_command(reg, family));
        }
    }
    cmd
}

fn role_name(r: Role) -> &'static str {
    match r {
        Role::Decode => "decode",
        Role::Encode => "encode",
        Role::Convert => "convert",
        Role::Transform => "transform",
        Role::Inspect => "inspect",
    }
}

/// JSON description of a tool, as `oxi tools --json` prints it.
pub fn tool_json(tool: &dyn Tool) -> Json {
    let sig = tool.signature();
    serde_json::json!({
        "id": tool.id(),
        "family": family_of(tool.id()),
        "summary": tool.summary(),
        "role": role_name(sig.role),
        "stability": match tool.stability() { Stability::Stable => "stable", Stability::Experimental => "experimental" },
        "input": sig.input.to_string(),
        "output": sig.output.to_string(),
        "input_arity": if sig.input_arity == oxi::Arity::Many { "many" } else { "one" },
        "output_arity": if sig.output_arity == oxi::Arity::Many { "many" } else { "one" },
        "options": tool.options().json_schema(),
    })
}

/// Tools selected for `oxi tools`.
pub fn select<'r>(
    reg: &'r Registry,
    family: Option<&str>,
    stable: bool,
    all: bool,
) -> Vec<&'r dyn Tool> {
    let base: Vec<&dyn Tool> = if all {
        reg.tools().collect()
    } else {
        reg.user_tools().collect()
    };
    base.into_iter()
        .filter(|t| family.is_none_or(|f| family_of(t.id()) == f))
        .filter(|t| !stable || t.stability() == Stability::Stable)
        .collect()
}

/// Human listing for `oxi tools`.
pub fn tools_text(tools: &[&dyn Tool]) -> String {
    let width = tools.iter().map(|t| t.id().len()).max().unwrap_or(0);
    let mut s = String::new();
    for t in tools {
        let exp = if t.stability() == Stability::Experimental {
            " [experimental]"
        } else {
            ""
        };
        let _ = writeln!(s, "{:width$}  {}{exp}", t.id(), t.summary());
    }
    if tools.is_empty() {
        s.push_str("no tools match\n");
    }
    s
}

/// Find a tool from `help` words: `pdf.merge`, `pdf merge` or a unique verb.
pub fn find_tool<'r>(reg: &'r Registry, words: &[String]) -> Result<&'r dyn Tool, OxiError> {
    let id = match words {
        [one] => one.clone(),
        [family, verb] => format!("{family}.{verb}"),
        _ => String::new(),
    };
    if let Some(t) = reg.get(&id) {
        return Ok(t);
    }
    if let [verb] = words {
        let matches: Vec<&dyn Tool> = reg
            .user_tools()
            .filter(|t| verb_of(t.id()) == verb)
            .collect();
        if let [only] = matches.as_slice() {
            return Ok(*only);
        }
        if matches.len() > 1 {
            let ids: Vec<&str> = matches.iter().map(|t| t.id()).collect();
            return Err(OxiError::usage(
                "E-TOOL-AMBIGUOUS",
                format!("`{verb}` names several tools"),
            )
            .with_hint(format!("pick one: {}", ids.join(", "))));
        }
    }
    Err(OxiError::usage(
        "E-TOOL-UNKNOWN",
        format!("no tool named `{}`", words.join(" ")),
    )
    .with_hint("run `oxi tools` to list available tools"))
}

/// `oxi help <tool>`.
pub fn tool_help(tool: &dyn Tool) -> String {
    let sig = tool.signature();
    let family = family_of(tool.id());
    let verb = verb_of(tool.id());
    let mut s = String::new();
    let _ = writeln!(s, "{}: {}", tool.id(), tool.summary());
    if tool.stability() == Stability::Experimental {
        let _ = writeln!(
            s,
            "experimental: may change in any minor release; enable with -X"
        );
    }
    let _ = writeln!(
        s,
        "\nTakes {} ({}), gives {} ({}); role: {}",
        sig.input,
        if sig.input_arity == oxi::Arity::Many {
            "several at once"
        } else {
            "one at a time"
        },
        sig.output,
        if sig.output_arity == oxi::Arity::Many {
            "several files"
        } else {
            "one file"
        },
        role_name(sig.role),
    );
    let opts = tool.options().options;
    if opts.is_empty() {
        s.push_str("\nOptions: none\n");
    } else {
        s.push_str("\nOptions:\n");
        let width = opts
            .iter()
            .map(|o| long_flag(o).len() + type_name(&o.ty).len() + 3)
            .max()
            .unwrap_or(0);
        for o in opts {
            let flag = format!("--{} {}", long_flag(o), type_name(&o.ty));
            let _ = writeln!(s, "  {flag:width$}  {}", option_help(o));
            if !o.choices.is_empty() {
                let _ = writeln!(s, "  {:width$}  choices: {}", "", o.choices.join(", "));
            }
        }
    }
    let ext = match sig.input {
        oxi::Kind::Format(f) => f.extension().to_string(),
        _ => match family {
            "pdf" => "pdf".into(),
            "image" | "apple" => "png".into(),
            "sheet" => "xlsx".into(),
            "office" => "docx".into(),
            "slides" => "pptx".into(),
            "archive" => "zip".into(),
            "video" => "mp4".into(),
            "audio" => "wav".into(),
            "font" => "ttf".into(),
            "data" => "json".into(),
            "ml" if verb == "transcribe" => "wav".into(),
            "ml" => "png".into(),
            "crypto" => "pdf".into(),
            _ => "txt".into(),
        },
    };
    let first_opt = opts.iter().find(|o| o.default.is_some() || o.required);
    let example_opt = first_opt.map_or_else(String::new, |o| {
        let v = o.default.unwrap_or("VALUE");
        if matches!(o.ty, OptType::Bool) {
            format!(" --{}", long_flag(o))
        } else {
            format!(" --{} {v}", long_flag(o))
        }
    });
    s.push_str("\nExamples:\n");
    let inputs = if sig.input_arity == oxi::Arity::Many {
        format!("a.{ext} b.{ext}")
    } else {
        format!("in.{ext}")
    };
    if sig.role == Role::Inspect {
        let _ = writeln!(s, "  oxi {family} {verb} {inputs}{example_opt}");
        let _ = writeln!(s, "  oxi {family} {verb} {inputs} --json");
    } else {
        let out = match sig.output {
            oxi::Kind::Format(f) => f.extension().to_string(),
            _ => ext.clone(),
        };
        let target = if sig.output_arity == oxi::Arity::Many {
            "out/".to_string()
        } else {
            format!("out.{out}")
        };
        let _ = writeln!(s, "  oxi {family} {verb} {inputs}{example_opt} -o {target}");
        if sig.input_arity == oxi::Arity::One {
            let filter_arg = first_opt.map_or_else(String::new, |o| {
                format!(
                    ":{}={}",
                    o.alias.unwrap_or(o.name),
                    o.default.unwrap_or("VALUE")
                )
            });
            let _ = writeln!(s, "  oxi in.{ext} -f \"{verb}{filter_arg}\" {target}");
            let _ = writeln!(s, "  oxi {family} {verb} '*.{ext}' -o 'out/{{stem}}.{out}'");
        }
    }
    s.push_str(
        "\nLimits: inputs are checked against --limit-input, --limit-pixels, --limit-pages,\n\
         --limit-ratio, --limit-decompressed, --limit-depth and --limit-entries before\n\
         decoding; --timeout aborts a single file. Hitting a limit exits with code 5.\n",
    );
    s
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi::ToolOptions;

    #[derive(oxi::ToolOptions)]
    #[allow(dead_code)]
    struct Opts {
        /// Target quality
        #[opt(default = 75, range = 1..=100, alias = "q")]
        quality: u8,
        /// Keep metadata
        keep_metadata: bool,
        /// Pages
        pages: Vec<u32>,
        /// Mode
        #[opt(default = "fast", choices = ["fast", "slow"])]
        mode: String,
        /// Clashes with the global --output
        output: Option<String>,
    }

    #[test]
    fn flags_from_schema() {
        let schema = <Opts as ToolOptions>::schema();
        let mut cmd = Command::new("t").arg(Arg::new("inputs").num_args(0..));
        for spec in schema.options {
            cmd = cmd.arg(option_arg(spec));
        }
        cmd.clone().debug_assert();
        let m = cmd
            .clone()
            .try_get_matches_from([
                "t",
                "a.pdf",
                "--quality",
                "70",
                "--keep-metadata",
                "--pages",
                "1",
                "--pages",
                "3",
                "--opt-output",
                "x",
            ])
            .unwrap();
        struct T;
        impl Tool for T {
            fn id(&self) -> &'static str {
                "pdf.t"
            }
            fn summary(&self) -> &'static str {
                "t"
            }
            fn signature(&self) -> oxi::Signature {
                oxi::Signature::transform(oxi::Kind::Format(oxi::core::format::PDF))
            }
            fn options(&self) -> &'static oxi::OptionSchema {
                <Opts as ToolOptions>::schema()
            }
            fn run(
                &self,
                _: &oxi::Ctx,
                i: Vec<oxi::Value>,
                _: &oxi::Options,
            ) -> oxi::Result<Vec<oxi::Value>> {
                Ok(i)
            }
        }
        let opts = collect_options(&T, &m);
        assert_eq!(opts["quality"], "70");
        assert_eq!(opts["keep_metadata"], "true");
        assert_eq!(opts["pages"], serde_json::json!(["1", "3"]));
        assert_eq!(opts["output"], "x");
        assert!(!opts.contains_key("mode"));
        let resolved = schema.resolve(&opts).unwrap();
        assert_eq!(resolved.get("quality").unwrap(), 70);
        assert!(
            cmd.clone()
                .try_get_matches_from(["t", "--mode", "medium"])
                .is_err()
        );
        let help = tool_help(&T);
        assert!(help.contains("[range: 1..=100]"), "{help}");
        assert!(help.contains("--opt-output"), "{help}");
    }
}
