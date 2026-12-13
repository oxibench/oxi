//! Command-line flags for the `oxi-mcp` binary.

use oxi::{Config, OxiError, Result};
use oxi_mcp::{McpConfig, McpMode};
use std::path::PathBuf;

/// What the binary should do.
#[derive(Debug)]
pub(crate) enum Cli {
    /// Print usage and exit.
    Help,
    /// Print the version and exit.
    Version,
    /// Serve MCP on stdio.
    Serve(Box<McpConfig>),
}

/// Parse `args` (without the program name).
pub(crate) fn parse(args: &[String]) -> Result<Cli> {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        return Ok(Cli::Help);
    }
    if args.iter().any(|a| a == "--version" || a == "-V") {
        return Ok(Cli::Version);
    }
    let mut allow_dirs = Vec::new();
    let mut mode = McpMode::Compact;
    let mut families = Vec::new();
    let mut jobs = None;
    let mut mem_limit = None;
    let mut timeout_ms = None;
    let mut deterministic = false;
    let mut experimental = false;
    let mut model_dir = None;
    let mut it = args.iter().map(String::as_str);
    while let Some(arg) = it.next() {
        if let Some(value) = arg.strip_prefix("--allow-dir=") {
            allow_dirs.push(dir_value("--allow-dir", value)?);
        } else if let Some(value) = arg.strip_prefix("--mode=") {
            mode = parse_mode(value)?;
        } else if let Some(value) = arg.strip_prefix("--families=") {
            families = parse_families(value);
        } else if let Some(value) = arg.strip_prefix("--jobs=") {
            jobs = Some(parse_jobs(value)?);
        } else if let Some(value) = arg.strip_prefix("--mem-limit=") {
            mem_limit = Some(parse_size(value)?);
        } else if let Some(value) = arg.strip_prefix("--model-dir=") {
            model_dir = Some(dir_value("--model-dir", value)?);
        } else if let Some(value) = arg.strip_prefix("--timeout=") {
            timeout_ms = Some(parse_duration_ms(value)?);
        } else {
            match arg {
                "--allow-dir" => {
                    allow_dirs.push(dir_value("--allow-dir", next_value(&mut it, arg)?)?)
                }
                "--mode" => mode = parse_mode(next_value(&mut it, arg)?)?,
                "--families" => families = parse_families(next_value(&mut it, arg)?),
                "--jobs" => jobs = Some(parse_jobs(next_value(&mut it, arg)?)?),
                "--mem-limit" => mem_limit = Some(parse_size(next_value(&mut it, arg)?)?),
                "--timeout" => timeout_ms = Some(parse_duration_ms(next_value(&mut it, arg)?)?),
                "--model-dir" => {
                    model_dir = Some(dir_value("--model-dir", next_value(&mut it, arg)?)?)
                }
                "--deterministic" => deterministic = true,
                "--experimental" | "-X" => experimental = true,
                other if other.starts_with('-') => {
                    return Err(
                        OxiError::usage("E-USAGE", format!("unknown flag `{other}`"))
                            .with_hint("run oxi-mcp --help for the flag list"),
                    );
                }
                other => {
                    return Err(OxiError::usage(
                        "E-USAGE",
                        format!("unexpected argument `{other}`"),
                    )
                    .with_hint("oxi-mcp takes flags only; paths belong in tool calls"));
                }
            }
        }
    }
    let mut engine_config = Config::default();
    if let Some(n) = jobs {
        engine_config.jobs = n;
    }
    if let Some(n) = mem_limit {
        engine_config.mem_limit = n;
    }
    if let Some(ms) = timeout_ms {
        engine_config.limits.timeout_ms = ms;
    }
    engine_config.deterministic = deterministic;
    Ok(Cli::Serve(Box::new(McpConfig {
        allow_dirs,
        engine_config,
        allow_experimental: experimental,
        mode,
        families,
        model_dir: model_dir.or_else(|| oxi_mcp::model_dir::model_dir().map(|(dir, _)| dir)),
    })))
}

fn parse_mode(value: &str) -> Result<McpMode> {
    match value {
        "compact" => Ok(McpMode::Compact),
        "full" => Ok(McpMode::Full),
        _ => Err(OxiError::usage(
            "E-CLI-VALUE",
            format!("--mode expects compact or full, got `{value}`"),
        )),
    }
}

fn parse_families(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(|part| part.trim().to_string())
        .filter(|part| !part.is_empty())
        .collect()
}

/// Usage text for `--help`.
pub(crate) fn help_text() -> &'static str {
    "\
oxi-mcp — Oxibench MCP server (newline-delimited JSON-RPC on stdio)

Usage: oxi-mcp [options]

Options:
      --allow-dir <DIR>   Directory the server may read and write (repeatable)
      --mode <MODE>       compact (default, 5 tools) or full (every tool)
      --families <LIST>   In full mode, comma-separated families to expose
      --jobs <N>          Worker threads (0 = one per CPU)
      --mem-limit <SIZE>  Memory budget for inputs in flight, such as 64M or 2G
      --timeout <DUR>     Wall time per file, such as 500ms, 60s or 2m (0 = none)
      --model-dir <DIR>   Model weights for ml.* and pdf.ocr (default: OXI_MODEL_DIR,
                          else the per-user directory `oxi models path` prints)
      --deterministic     Byte-identical output for identical input
  -X, --experimental      Enable experimental tools
  -h, --help              Show this help
  -V, --version           Show the version

With no --allow-dir, every file path is refused (E-MCP-PATH-DENIED).
`-` (stdin/stdout) is always refused so tool output cannot corrupt the protocol.
"
}

fn next_value<'a>(it: &mut impl Iterator<Item = &'a str>, flag: &str) -> Result<&'a str> {
    match it.next() {
        Some(value) if !value.starts_with('-') => Ok(value),
        _ => Err(OxiError::usage(
            "E-CLI-VALUE",
            format!("{flag} needs a value"),
        )),
    }
}

fn dir_value(flag: &str, value: &str) -> Result<PathBuf> {
    if value.is_empty() || value.starts_with('-') {
        return Err(OxiError::usage(
            "E-CLI-VALUE",
            format!("{flag} needs a directory path"),
        ));
    }
    Ok(PathBuf::from(value))
}

fn parse_jobs(value: &str) -> Result<usize> {
    value.trim().replace('_', "").parse::<usize>().map_err(|_| {
        OxiError::usage(
            "E-CLI-VALUE",
            format!("--jobs expects a whole number, got `{value}`"),
        )
    })
}

/// Binary sizes: `512K`, `64M`, `2G`. A bare number is bytes.
fn parse_size(value: &str) -> Result<u64> {
    let text = value.trim();
    let split = text
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(text.len());
    let (num, unit) = text.split_at(split);
    let mult: u64 = match unit.trim().to_ascii_lowercase().as_str() {
        "" | "b" => 1,
        "k" | "kb" | "kib" => 1 << 10,
        "m" | "mb" | "mib" => 1 << 20,
        "g" | "gb" | "gib" => 1 << 30,
        "t" | "tb" | "tib" => 1 << 40,
        _ => {
            return Err(OxiError::usage(
                "E-CLI-VALUE",
                format!("--mem-limit expects a size such as 512M or 2G, got `{value}`"),
            ));
        }
    };
    scale(
        num,
        mult as f64,
        "--mem-limit",
        value,
        "a size such as 512M or 2G",
    )
}

/// Durations: `500ms`, `60s`, `2m`, `1h`. A bare number is seconds.
fn parse_duration_ms(value: &str) -> Result<u64> {
    let text = value.trim();
    let split = text
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(text.len());
    let (num, unit) = text.split_at(split);
    let mult = match unit.trim().to_ascii_lowercase().as_str() {
        "ms" => 1.0,
        "" | "s" | "sec" => 1000.0,
        "m" | "min" => 60_000.0,
        "h" => 3_600_000.0,
        _ => {
            return Err(OxiError::usage(
                "E-CLI-VALUE",
                format!("--timeout expects a duration such as 500ms or 60s, got `{value}`"),
            ));
        }
    };
    scale(
        num,
        mult,
        "--timeout",
        value,
        "a duration such as 500ms or 60s",
    )
}

fn scale(num: &str, mult: f64, flag: &str, got: &str, want: &str) -> Result<u64> {
    let n: f64 = num.parse().map_err(|_| {
        OxiError::usage("E-CLI-VALUE", format!("{flag} expects {want}, got `{got}`"))
    })?;
    let v = n * mult;
    if !v.is_finite() || v < 0.0 || v > u64::MAX as f64 {
        return Err(OxiError::usage(
            "E-CLI-VALUE",
            format!("{flag} expects {want}, got `{got}`"),
        ));
    }
    Ok(v.round() as u64)
}
