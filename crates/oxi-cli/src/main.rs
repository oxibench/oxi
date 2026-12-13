//! `oxi`: the Oxibench command-line tool.
//!
//! The grammar, flags, exit codes and machine output follow the "CLI
//! specification" in `docs/architecture.md`. All work goes through
//! [`oxi::Engine`]; tool flags are generated from each tool's option schema, so
//! there is no per-tool code here.
//!
//! Start-up is kept cheap: `--version` and `--help` are answered before the
//! registry, the engine or the full command tree is built.

mod args;
mod models;
mod report;
mod tools;
mod units;

#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use args::Mode;
use clap::ArgMatches;
use oxi::core::pipeline::resolve_tool;
use oxi::io::InputSpec;
use oxi::{
    CancelToken, Config, Engine, Input, Job, Limits, OptType, Output, OxiError, Pipeline, Registry,
    Reporter, Result, Role, RunSummary, Tool,
};
use report::{HumanReporter, JsonReporter, Style};
use serde_json::{Map, Value as Json};
use std::io::{IsTerminal, Write};
use std::sync::{Arc, OnceLock};

fn main() {
    std::process::exit(real_main());
}

/// Write text to stdout, treating `BrokenPipe` (e.g. `oxi tools | head`) as a
/// clean exit while surfacing real write errors (such as a full disk).
fn write_stdout(text: &str) -> Result<()> {
    let mut out = std::io::stdout().lock();
    match out.write_all(text.as_bytes()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(()),
        Err(e) => Err(OxiError::internal(format!("failed writing stdout: {e}"))),
    }
}

fn real_main() -> i32 {
    let raw: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let mode = args::prescan(&raw);
    match mode {
        Mode::Version => {
            if let Err(e) = write_stdout(&format!("oxi {}\n", env!("CARGO_PKG_VERSION"))) {
                report::report_error(&e, false);
                return e.exit_code();
            }
            return 0;
        }
        Mode::Help => {
            let help = args::root().render_long_help();
            if raw.is_empty() {
                let _ = writeln!(std::io::stderr().lock(), "{help}");
                return 2;
            }
            if let Err(e) = write_stdout(&format!("{help}\n")) {
                report::report_error(&e, false);
                return e.exit_code();
            }
            return 0;
        }
        _ => {}
    }
    report::install_hook();
    // Install the Ctrl-C handler before any work, so an early Ctrl-C cancels
    // cleanly (exit 130) instead of killing the process mid-write.
    let _ = cancel_token();
    let json = raw.iter().any(|a| a == "--json");
    match dispatch(mode, &raw, json) {
        Ok(code) => code,
        Err(e) => {
            report::report_error(&e, json);
            e.exit_code()
        }
    }
}

/// Turn a clap error into an exit code, printing help or a usage error.
fn clap_exit(e: &clap::Error, json: bool) -> i32 {
    use clap::error::ErrorKind as K;
    match e.kind() {
        K::DisplayHelp | K::DisplayVersion => {
            let _ = e.print();
            0
        }
        K::DisplayHelpOnMissingArgumentOrSubcommand => {
            let _ = e.print();
            2
        }
        _ => {
            let text = e.render().to_string();
            let mut lines = text.lines().filter(|l| !l.trim().is_empty());
            let message = lines
                .next()
                .unwrap_or("invalid arguments")
                .trim_start_matches("error: ")
                .to_string();
            let tip = text
                .lines()
                .find_map(|l| l.trim().strip_prefix("tip: "))
                .map_or_else(
                    || "run `oxi --help`, or `oxi help <tool>` for a tool's options".to_string(),
                    str::to_string,
                );
            report::report_error(&OxiError::usage("E-USAGE", message).with_hint(tip), json);
            2
        }
    }
}

fn argv(raw: &[String]) -> Vec<String> {
    std::iter::once("oxi".to_string())
        .chain(raw.iter().cloned())
        .collect()
}

fn dispatch(mode: Mode, raw: &[String], json: bool) -> Result<i32> {
    match mode {
        Mode::Convert => {
            // A first word naming a family that only the registry knows about
            // (and that is not a file) selects that family.
            if let Some(word) = args::first_word(raw)
                && !std::path::Path::new(word).exists()
                && !word.contains(['.', '/', '\\', '*'])
            {
                let reg = oxi::registry();
                if !tools::family_tools(&reg, word).is_empty() {
                    return dispatch(Mode::Family(word.to_string()), raw, json);
                }
            }
            let m = match args::convert_command().try_get_matches_from(argv(raw)) {
                Ok(m) => m,
                Err(e) => return Ok(clap_exit(&e, json)),
            };
            cmd_convert(&m)
        }
        Mode::Family(family) => {
            let reg = oxi::registry();
            if tools::family_tools(&reg, &family).is_empty() {
                return Err(OxiError::unsupported(
                    "E-FAMILY-EMPTY",
                    format!("this build has no {family} tools"),
                )
                .with_hint("run `oxi tools` to list the tools in this build"));
            }
            let cmd = args::root().subcommand(tools::family_command(&reg, &family));
            let m = match cmd.try_get_matches_from(argv(raw)) {
                Ok(m) => m,
                Err(e) => return Ok(clap_exit(&e, json)),
            };
            cmd_tool(&m, reg)
        }
        Mode::Command(_) => {
            let cmd = args::root().subcommands(args::static_subcommands());
            let m = match cmd.try_get_matches_from(argv(raw)) {
                Ok(m) => m,
                Err(e) => return Ok(clap_exit(&e, json)),
            };
            match m.subcommand() {
                Some(("run", sub)) => cmd_run(sub),
                Some(("probe", sub)) => cmd_probe(sub),
                Some(("tools", sub)) => cmd_tools(sub),
                Some(("help", sub)) => cmd_help(sub),
                Some(("mcp", sub)) => cmd_mcp(sub),
                Some(("models", sub)) => cmd_models(sub),
                Some(("completions", sub)) => cmd_completions(sub),
                Some(("manpages", sub)) => cmd_manpages(sub),
                _ => Ok(2),
            }
        }
        Mode::Version | Mode::Help => Ok(0),
    }
}

// ------------------------------------------------------------ settings

/// Global flags, resolved.
struct Settings {
    style: Style,
    config: Config,
    output: Option<String>,
    explain: bool,
    job: Job,
}

fn opt_str<'a>(m: &'a ArgMatches, id: &str) -> Option<&'a String> {
    m.try_get_one::<String>(id).ok().flatten()
}

fn flag(m: &ArgMatches, id: &str) -> bool {
    m.try_get_one::<bool>(id)
        .ok()
        .flatten()
        .copied()
        .unwrap_or(false)
}

fn settings(m: &ArgMatches) -> Result<Settings> {
    let m = args::leaf(m);
    let style = Style {
        json: flag(m, "json"),
        quiet: flag(m, "quiet"),
        verbose: m
            .try_get_one::<u8>("verbose")
            .ok()
            .flatten()
            .copied()
            .unwrap_or(0),
    };
    // The CLI has no wall-time limit unless asked; the library default is 60 s.
    let mut limits = Limits {
        timeout_ms: 0,
        ..Limits::default()
    };
    let size = |id: &str| opt_str(m, id).map(|v| units::parse_size(id, v)).transpose();
    let count = |id: &str| {
        opt_str(m, id)
            .map(|v| units::parse_count(id, v))
            .transpose()
    };
    let dur = |id: &str| {
        opt_str(m, id)
            .map(|v| units::parse_duration_ms(id, v))
            .transpose()
    };
    if let Some(v) = size("limit-input")? {
        limits.max_input_bytes = v;
    }
    if let Some(v) = count("limit-pixels")? {
        limits.max_pixels = v;
    }
    if let Some(v) = count("limit-pages")? {
        limits.max_pages = v;
    }
    if let Some(v) = count("limit-ratio")? {
        limits.max_ratio = v;
    }
    if let Some(v) = size("limit-decompressed")? {
        limits.max_decompressed_bytes = v;
    }
    if let Some(v) = count("limit-depth")? {
        limits.max_depth = u32::try_from(v).unwrap_or(u32::MAX);
    }
    if let Some(v) = count("limit-entries")? {
        limits.max_entries = v;
    }
    if let Some(v) = dur("limit-time")? {
        limits.timeout_ms = v;
    }
    let timeout = dur("timeout")?;
    if let Some(v) = timeout {
        limits.timeout_ms = v;
    }
    let mut config = Config {
        limits,
        deterministic: flag(m, "deterministic"),
        ..Config::default()
    };
    if let Some(j) = count("jobs")? {
        config.jobs = usize::try_from(j).unwrap_or(0);
    }
    if let Some(v) = size("mem-limit")? {
        config.mem_limit = v;
    }
    let user_font_dirs: Vec<std::path::PathBuf> = match m.try_get_many::<String>("font-dir") {
        Ok(Some(dirs)) => dirs.map(Into::into).collect(),
        _ => Vec::new(),
    };
    // System fonts are a fallback for characters the bundled fonts lack. Only
    // the directory names go in; nothing is read unless layout needs them.
    let system_fonts =
        !flag(m, "no-system-fonts") && !oxi::io::system_fonts::system_fonts_disabled_by_env();
    config.font_dirs = oxi::io::system_fonts::font_dirs_with_system(user_font_dirs, system_fonts);
    let mut convert_opts = Map::new();
    if let Ok(Some(opts)) = m.try_get_many::<String>("opt") {
        for o in opts {
            let (k, v) = o.split_once('=').ok_or_else(|| {
                OxiError::usage("E-CLI-VALUE", format!("--opt expects KEY=VALUE, got `{o}`"))
            })?;
            convert_opts.insert(
                k.trim().replace('-', "_"),
                Json::String(expand_at_text(v, &config.limits)?),
            );
        }
    }
    let password = match std::env::var("OXI_PASSWORD") {
        Ok(p) if !p.is_empty() => Some(p),
        _ if flag(m, "password") => {
            if !std::io::stdin().is_terminal() {
                return Err(OxiError::password(
                    "E-PASSWORD-REQUIRED",
                    "a password is required and this is not an interactive terminal",
                )
                .with_hint("set the OXI_PASSWORD environment variable"));
            }
            Some(
                rpassword::prompt_password("Password: ")
                    .map_err(|e| OxiError::io("cannot read the password", e))?,
            )
        }
        _ => None,
    };
    let job = Job {
        format: opt_str(m, "format").cloned(),
        overwrite: flag(m, "yes"),
        dry_run: flag(m, "dry-run"),
        in_place: flag(m, "in-place"),
        password,
        strip_metadata: flag(m, "strip-metadata"),
        follow_symlinks: flag(m, "follow-symlinks"),
        convert_opts,
        via: opt_str(m, "via").cloned(),
        allow_experimental: flag(m, "experimental"),
        ..Job::default()
    };
    Ok(Settings {
        style,
        config,
        output: opt_str(m, "output").cloned(),
        explain: flag(m, "explain"),
        job,
    })
}

fn expand(raw: &[String]) -> Result<Vec<Input>> {
    Ok(oxi::io::expand_inputs(raw)?
        .into_iter()
        .map(|i| match i {
            InputSpec::Path(p) => Input::Path(p),
            InputSpec::Stdin => Input::Stdin,
        })
        .collect())
}

/// Whether the pipeline ends in an inspect tool, whose results are printed.
fn ends_in_inspect(reg: &Registry, pipeline: &Pipeline) -> bool {
    pipeline
        .steps
        .last()
        .and_then(|s| resolve_tool(reg, &s.tool, None).ok())
        .is_some_and(|t| t.signature().role == Role::Inspect)
}

/// The output when none was given: inspect results need none; `--in-place`
/// writes back; anything else is a usage error.
fn default_output(reg: &Registry, pipeline: &Pipeline, s: &Settings) -> Result<Output> {
    if ends_in_inspect(reg, pipeline) || s.job.in_place {
        return Ok(Output::Memory);
    }
    Err(OxiError::usage("E-OUTPUT-MISSING", "no output given")
        .with_hint("add an output: `-o out.pdf`, `-o out/`, `-o 'out/{stem}.pdf'` or `-o -`"))
}

// ------------------------------------------------------------ running

/// `@path` in a string option is the file's text. `@@` keeps a literal `@`.
fn expand_at_text(text: &str, limits: &Limits) -> Result<String> {
    if let Some(rest) = text.strip_prefix("@@") {
        return Ok(format!("@{rest}"));
    }
    let Some(path) = text.strip_prefix('@') else {
        return Ok(text.to_string());
    };
    if path.is_empty() {
        return Ok(text.to_string());
    }
    let meta =
        std::fs::metadata(path).map_err(|err| OxiError::io(format!("cannot read @{path}"), err))?;
    if !meta.is_file() {
        return Err(
            OxiError::usage("E-OPT-TYPE", format!("@{path} is not a file")).with_hint(
                "name the file that holds the option text, such as --schema @schema.json",
            ),
        );
    }
    limits
        .check_input(meta.len())
        .map_err(|err| err.in_file(path))?;
    std::fs::read_to_string(path).map_err(|err| {
        OxiError::io(format!("cannot read @{path}"), err).with_hint("the file must be UTF-8 text")
    })
}

fn expand_at_json(value: &mut Json, limits: &Limits) -> Result<()> {
    if let Json::String(text) = value {
        *text = expand_at_text(text, limits)?;
    }
    Ok(())
}

fn expand_at_options(tool: &dyn Tool, opts: &mut Map<String, Json>, limits: &Limits) -> Result<()> {
    for (key, value) in opts.iter_mut() {
        let Some(spec) = tool.options().find(key) else {
            continue;
        };
        match spec.ty {
            OptType::String => expand_at_json(value, limits)?,
            OptType::List(&OptType::String) => {
                if let Json::Array(items) = value {
                    for item in items {
                        expand_at_json(item, limits)?;
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn cancel_token() -> CancelToken {
    static TOKEN: OnceLock<CancelToken> = OnceLock::new();
    TOKEN
        .get_or_init(|| {
            let token = CancelToken::new();
            let handler = token.clone();
            let _ = ctrlc::set_handler(move || {
                if handler.is_cancelled() {
                    // Second Ctrl-C: stop now, but delete half-written model
                    // downloads first (exit skips their drop guards).
                    models::remove_partial_downloads();
                    std::process::exit(130);
                }
                handler.cancel();
            });
            token
        })
        .clone()
}

fn execute(engine: &Engine, job: Job, s: &Settings) -> Result<i32> {
    if s.style.json && matches!(job.output, Output::Stdout) {
        return Err(OxiError::usage(
            "E-CLI-JSON-STDOUT",
            "--json writes events to stdout, so the output cannot also go there",
        )
        .with_hint("write the output to a file, or drop --json"));
    }
    if !job.allow_experimental {
        models::check_experimental_engines(engine.registry().as_ref(), &job.pipeline)?;
    }
    // `--explain -n` already prints the plan from the dry run. Printing the
    // explain lines as well repeats it. JSON keeps both events.
    if s.explain && !(job.dry_run && !s.style.json) {
        let lines = engine.explain(&job)?;
        if s.style.json {
            let mut body = Map::new();
            body.insert("lines".into(), lines.into());
            report::extra_line("explain", body);
        } else if job.dry_run {
            let mut buf = String::new();
            for l in &lines {
                buf.push_str(l);
                buf.push('\n');
            }
            write_stdout(&buf)?;
        } else {
            let mut err = std::io::stderr().lock();
            for l in &lines {
                let _ = writeln!(err, "{l}");
            }
        }
    }
    let reporter: Arc<dyn Reporter> = if s.style.json {
        Arc::new(JsonReporter)
    } else {
        Arc::new(HumanReporter { style: s.style })
    };
    let summary = engine.run(&job, reporter, cancel_token())?;
    print_results(&summary, s);
    Ok(summary.exit_code())
}

fn print_results(summary: &RunSummary, s: &Settings) {
    let mut out = std::io::stdout().lock();
    for r in &summary.inspect {
        if s.style.json {
            let mut body = Map::new();
            body.insert("input".into(), r.input.clone().into());
            body.insert("tool".into(), r.tool.clone().into());
            body.insert("result".into(), r.result.clone());
            drop(out);
            report::extra_line("result", body);
            out = std::io::stdout().lock();
        } else {
            if summary.inspect.len() > 1 {
                let _ = writeln!(out, "{}:", r.input);
            }
            let text = serde_json::to_string_pretty(&r.result).unwrap_or_default();
            let _ = writeln!(out, "{text}");
        }
    }
    for p in &summary.planned {
        if s.style.json {
            let mut body = Map::new();
            body.insert("input".into(), p.input.clone().into());
            body.insert("format".into(), p.format.clone().into());
            body.insert("steps".into(), p.steps.clone().into());
            body.insert("outputs".into(), p.outputs.clone().into());
            drop(out);
            report::extra_line("plan", body);
            out = std::io::stdout().lock();
        } else {
            let format = if p.format.is_empty() {
                "unknown format"
            } else {
                p.format.as_str()
            };
            let _ = writeln!(out, "{} ({format})", p.input);
            for step in &p.steps {
                let _ = writeln!(out, "  {step}");
            }
            for o in &p.outputs {
                let _ = writeln!(out, "  write    {o}");
            }
        }
    }
    let _ = out.flush();
}

fn engine(s: &Settings, reg: Arc<Registry>) -> Result<Engine> {
    Engine::with_registry(s.config.clone(), reg)
}

// ------------------------------------------------------------ commands

/// `oxi <input>... <output>` and `oxi <input> -f "<filter>" <output>`.
fn cmd_convert(m: &ArgMatches) -> Result<i32> {
    let s = settings(m)?;
    let reg = oxi::registry();
    let mut positional: Vec<String> = m
        .get_many::<String>("args")
        .map(|v| v.cloned().collect())
        .unwrap_or_default();
    let mut pipeline = match opt_str(m, "filter") {
        Some(f) => Pipeline::from_filter(f)?,
        None => Pipeline::default(),
    };
    models::add_model_dir_to_pipeline(&reg, &mut pipeline);
    let output_arg = match &s.output {
        Some(o) => Some(o.clone()),
        None if positional.len() >= 2 && !ends_in_inspect(&reg, &pipeline) => positional.pop(),
        None => None,
    };
    let output = match output_arg {
        Some(o) => Output::parse(&o)?,
        None if pipeline.steps.is_empty() && !s.job.in_place => {
            return Err(
                OxiError::usage("E-OUTPUT-MISSING", "no output given").with_hint(
                    "convert with `oxi in.docx out.pdf`, or inspect with `oxi probe in.docx`",
                ),
            );
        }
        None => default_output(&reg, &pipeline, &s)?,
    };
    let job = Job {
        inputs: expand(&positional)?,
        pipeline,
        output,
        ..s.job.clone()
    };
    execute(&engine(&s, reg)?, job, &s)
}

/// `oxi <family> <action> [inputs] [opts]`.
fn cmd_tool(m: &ArgMatches, reg: Arc<Registry>) -> Result<i32> {
    let s = settings(m)?;
    let (family, fm) = m
        .subcommand()
        .ok_or_else(|| OxiError::usage("E-USAGE", "missing family"))?;
    let (verb, tm) = fm.subcommand().ok_or_else(|| {
        OxiError::usage("E-USAGE", format!("missing action after `{family}`"))
            .with_hint(format!("run `oxi {family} --help` to list actions"))
    })?;
    let id = format!("{family}.{verb}");
    let tool = reg.get(&id).ok_or_else(|| {
        OxiError::usage("E-TOOL-UNKNOWN", format!("no tool named `{id}`"))
            .with_hint("run `oxi tools` to list available tools")
    })?;
    let mut opts = tools::collect_options(tool, tm);
    expand_at_options(tool, &mut opts, &s.config.limits)?;
    if let Some((dir, _)) = models::model_dir() {
        models::add_model_dir(&reg, tool, &mut opts, &dir);
    }
    let pipeline = Pipeline::single(tool.id(), opts);
    let inputs: Vec<String> = tm
        .get_many::<String>("inputs")
        .map(|v| v.cloned().collect())
        .unwrap_or_default();
    let output = match &s.output {
        Some(o) => Output::parse(o)?,
        None => default_output(&reg, &pipeline, &s)?,
    };
    let job = Job {
        inputs: expand(&inputs)?,
        pipeline,
        output,
        ..s.job.clone()
    };
    execute(&engine(&s, reg.clone())?, job, &s)
}

/// `oxi run <recipe> [inputs]`. The recipe is a pipeline (YAML or JSON) or a
/// whole job in JSON; command-line inputs and flags are added to it.
fn cmd_run(m: &ArgMatches) -> Result<i32> {
    let s = settings(m)?;
    let reg = oxi::registry();
    let path = m
        .get_one::<String>("recipe")
        .ok_or_else(|| OxiError::usage("E-USAGE", "missing recipe"))?;
    let text = if path == "-" {
        let mut t = String::new();
        std::io::Read::read_to_string(&mut std::io::stdin(), &mut t)
            .map_err(|e| OxiError::io("cannot read the recipe from stdin", e))?;
        t
    } else {
        std::fs::read_to_string(path)
            .map_err(|e| OxiError::io(format!("cannot read recipe {path}"), e))?
    };
    let raw_inputs: Vec<String> = m
        .get_many::<String>("inputs")
        .map(|v| v.cloned().collect())
        .unwrap_or_default();
    let is_job = text.trim_start().starts_with('{')
        && serde_json::from_str::<Json>(&text)
            .ok()
            .is_some_and(|v| v.get("inputs").is_some());
    let mut job = if is_job {
        let mut j = Job::from_json(&text)?;
        let f = &s.job;
        j.overwrite |= f.overwrite;
        j.dry_run |= f.dry_run;
        j.in_place |= f.in_place;
        j.strip_metadata |= f.strip_metadata;
        j.allow_experimental = f.allow_experimental || j.allow_experimental;
        j.password = f.password.clone().or(j.password);
        j.format = f.format.clone().or(j.format);
        j.via = f.via.clone().or(j.via);
        j.convert_opts.extend(f.convert_opts.clone());
        j
    } else {
        Job {
            pipeline: Pipeline::from_recipe(&text)?,
            output: Output::Memory,
            ..s.job.clone()
        }
    };
    models::add_model_dir_to_pipeline(&reg, &mut job.pipeline);
    job.inputs.extend(expand(&raw_inputs)?);
    if let Some(o) = &s.output {
        job.output = Output::parse(o)?;
    } else if !is_job {
        job.output = default_output(&reg, &job.pipeline, &s)?;
    }
    execute(&engine(&s, reg)?, job, &s)
}

fn print_probe(r: &oxi::ProbeReport, name: &str) -> String {
    let mut s = String::new();
    use std::fmt::Write as _;
    let _ = writeln!(s, "{name}");
    let _ = writeln!(
        s,
        "  format:     {} ({}), confidence {:.2}",
        r.format, r.mime, r.confidence
    );
    let _ = writeln!(s, "  size:       {} bytes", r.size);
    if let Some(h) = &r.blake3 {
        let _ = writeln!(s, "  blake3:     {h}");
    }
    for (family, details) in &r.details {
        let _ = writeln!(s, "  {family}:");
        write_json(&mut s, details, 4);
    }
    let flags = if r.flags.is_empty() {
        "none".to_string()
    } else {
        r.flags.join(", ")
    };
    let _ = writeln!(s, "  flags:      {flags}");
    s
}

fn write_json(s: &mut String, v: &Json, indent: usize) {
    use std::fmt::Write as _;
    let pad = " ".repeat(indent);
    match v {
        Json::Object(map) => {
            for (k, v) in map {
                match v {
                    Json::Object(_) | Json::Array(_) if !is_flat(v) => {
                        let _ = writeln!(s, "{pad}{k}:");
                        write_json(s, v, indent + 2);
                    }
                    other => {
                        let _ = writeln!(s, "{pad}{k}: {}", scalar(other));
                    }
                }
            }
        }
        Json::Array(items) => {
            for item in items {
                if is_flat(item) {
                    let _ = writeln!(s, "{pad}- {}", scalar(item));
                } else {
                    let _ = writeln!(s, "{pad}-");
                    write_json(s, item, indent + 2);
                }
            }
        }
        other => {
            let _ = writeln!(s, "{pad}{}", scalar(other));
        }
    }
}

fn is_flat(v: &Json) -> bool {
    match v {
        Json::Array(a) => a.len() <= 8 && a.iter().all(|i| !i.is_object() && !i.is_array()),
        Json::Object(_) => false,
        _ => true,
    }
}

fn scalar(v: &Json) -> String {
    match v {
        Json::String(s) => s.clone(),
        Json::Array(a) => format!("[{}]", a.iter().map(scalar).collect::<Vec<_>>().join(", ")),
        other => other.to_string(),
    }
}

/// `oxi probe <file>... [--json]`.
fn cmd_probe(m: &ArgMatches) -> Result<i32> {
    let s = settings(m)?;
    let files: Vec<String> = m
        .get_many::<String>("files")
        .map(|v| v.cloned().collect())
        .unwrap_or_default();
    let inputs = oxi::io::expand_inputs(&files)?;
    let engine = engine(&s, oxi::registry())?;
    let mut codes = Vec::new();
    for input in &inputs {
        let (name, result) = match input {
            InputSpec::Path(p) => (p.display().to_string(), engine.probe_path(p)),
            InputSpec::Stdin => ("-".to_string(), engine.probe_stdin()),
        };
        match result {
            Ok(report) => {
                codes.push(0);
                if s.style.json {
                    report::ndjson_line(&serde_json::to_string(&report).unwrap_or_default());
                } else {
                    write_stdout(&print_probe(&report, &name))?;
                }
            }
            Err(e) => {
                let e = if e.location.is_none() {
                    e.in_file(name)
                } else {
                    e
                };
                codes.push(e.exit_code());
                report::report_error(&e, s.style.json);
            }
        }
    }
    let failed: Vec<i32> = codes.iter().copied().filter(|c| *c != 0).collect();
    Ok(match failed.first() {
        None => 0,
        Some(first) if failed.len() == codes.len() && failed.iter().all(|c| c == first) => *first,
        Some(_) => 7,
    })
}

/// `oxi tools [--family X] [--json] [--stable] [--all]`.
fn cmd_tools(m: &ArgMatches) -> Result<i32> {
    let s = settings(m)?;
    let reg = oxi::registry();
    let selected = tools::select(
        &reg,
        opt_str(m, "family").map(String::as_str),
        flag(m, "stable"),
        flag(m, "all"),
    );
    if s.style.json {
        let list: Vec<Json> = selected.iter().map(|t| tools::tool_json(*t)).collect();
        let mut body = serde_json::to_string_pretty(&Json::Array(list)).unwrap_or_default();
        body.push('\n');
        write_stdout(&body)?;
    } else {
        write_stdout(&tools::tools_text(&selected))?;
    }
    Ok(0)
}

/// `oxi help [<tool> | <family> | <family> <verb>]`.
fn cmd_help(m: &ArgMatches) -> Result<i32> {
    let words: Vec<String> = m
        .get_many::<String>("topic")
        .map(|v| v.cloned().collect())
        .unwrap_or_default();
    let reg = oxi::registry();
    match words.as_slice() {
        [] => {
            write_stdout(&format!(
                "{}\n",
                tools::full_command(&reg).render_long_help()
            ))?;
        }
        [family] if args::FAMILIES.contains(&family.as_str()) && reg.get(family).is_none() => {
            let mut cmd = tools::family_command(&reg, family);
            let mut body = format!("{}\n", cmd.render_long_help());
            body.push_str(&tools::tools_text(&tools::family_tools(&reg, family)));
            write_stdout(&body)?;
        }
        _ => {
            write_stdout(&tools::tool_help(tools::find_tool(&reg, &words)?))?;
        }
    }
    Ok(0)
}

/// `oxi models <list|download|verify|path>`.
fn cmd_models(m: &ArgMatches) -> Result<i32> {
    let s = settings(m)?;
    let out = models::Out {
        json: s.style.json,
        quiet: s.style.quiet,
    };
    let names = |sub: &ArgMatches| -> Vec<String> {
        sub.get_many::<String>("names")
            .map(|v| v.cloned().collect())
            .unwrap_or_default()
    };
    let cancel = cancel_token();
    match m.subcommand() {
        Some(("list", _)) => models::list(out, &cancel),
        Some(("path", _)) => models::path(out),
        Some(("verify", sub)) => models::verify(out, &names(sub), &cancel),
        Some(("download", sub)) => models::download(
            out,
            &names(sub),
            flag(sub, "all"),
            flag(sub, "accept-licence"),
            &cancel,
        ),
        _ => Err(OxiError::usage("E-USAGE", "missing models action")
            .with_hint("run `oxi models --help`")),
    }
}

/// `oxi mcp --allow-dir <DIR>...`.
#[cfg(feature = "mcp")]
fn cmd_mcp(m: &ArgMatches) -> Result<i32> {
    let s = settings(m)?;
    let allow_dirs: Vec<std::path::PathBuf> = m
        .get_many::<String>("allow-dir")
        .map(|vals| vals.map(std::path::PathBuf::from).collect())
        .unwrap_or_default();
    if allow_dirs.is_empty() {
        return Err(OxiError::usage(
            "E-MCP-ALLOW-DIR",
            "at least one --allow-dir is required to start the MCP server",
        )
        .with_hint("pass `--allow-dir /path/to/workspace` to confine file access"));
    }
    let mut engine_config = s.config;
    // Match library/MCP default 60s timeout unless user explicitly set --timeout or --limit-time.
    if opt_str(m, "timeout").is_none() && opt_str(m, "limit-time").is_none() {
        engine_config.limits.timeout_ms = Limits::default().timeout_ms;
    }
    let mode = match opt_str(m, "mode").map(String::as_str) {
        Some("full") => oxi_mcp::McpMode::Full,
        _ => oxi_mcp::McpMode::Compact,
    };
    let families = opt_str(m, "families")
        .map(|list| {
            list.split(',')
                .map(|part| part.trim().to_string())
                .filter(|part| !part.is_empty())
                .collect()
        })
        .unwrap_or_default();
    oxi_mcp::serve_stdio(oxi_mcp::McpConfig {
        allow_dirs,
        engine_config,
        allow_experimental: s.job.allow_experimental,
        mode,
        families,
        model_dir: models::model_dir().map(|(dir, _)| dir),
    })?;
    Ok(0)
}

#[cfg(not(feature = "mcp"))]
fn cmd_mcp(_m: &ArgMatches) -> Result<i32> {
    Err(OxiError::unsupported(
        "E-MCP-UNAVAILABLE",
        "the MCP server feature was disabled in this build",
    )
    .with_hint("rebuild oxi-cli with the `mcp` feature enabled"))
}

/// Hidden: `oxi completions <shell>`.
fn cmd_completions(m: &ArgMatches) -> Result<i32> {
    use clap_complete::Shell;
    let shell = match m.get_one::<String>("shell").map(String::as_str) {
        Some("bash") => Shell::Bash,
        Some("zsh") => Shell::Zsh,
        Some("fish") => Shell::Fish,
        Some("powershell") => Shell::PowerShell,
        Some("elvish") => Shell::Elvish,
        _ => return Err(OxiError::usage("E-USAGE", "unknown shell")),
    };
    let reg = oxi::registry();
    let mut cmd = tools::full_command(&reg);
    clap_complete::generate(shell, &mut cmd, "oxi", &mut std::io::stdout());
    Ok(0)
}

fn render_man(cmd: clap::Command) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    clap_mangen::Man::new(cmd)
        .render(&mut buf)
        .map_err(|e| OxiError::io("cannot render the man page", e))?;
    Ok(buf)
}

/// Hidden: `oxi manpages [--dir DIR]`.
fn cmd_manpages(m: &ArgMatches) -> Result<i32> {
    let reg = oxi::registry();
    let cmd = tools::full_command(&reg);
    let Some(dir) = opt_str(m, "dir") else {
        let page = render_man(cmd)?;
        std::io::stdout()
            .write_all(&page)
            .map_err(|e| OxiError::io("cannot write to stdout", e))?;
        return Ok(0);
    };
    let dir = std::path::Path::new(dir);
    std::fs::create_dir_all(dir)
        .map_err(|e| OxiError::io(format!("cannot create {}", dir.display()), e))?;
    let opts = oxi::io::WriteOptions {
        overwrite: true,
        ..Default::default()
    };
    let mut pages = vec![("oxi".to_string(), cmd.clone())];
    for sub in cmd.get_subcommands().filter(|c| !c.is_hide_set()) {
        let name = format!("oxi-{}", sub.get_name());
        for leaf in sub.get_subcommands() {
            pages.push((
                format!("{name}-{}", leaf.get_name()),
                leaf.clone().name(format!("{name}-{}", leaf.get_name())),
            ));
        }
        pages.push((name.clone(), sub.clone().name(name)));
    }
    for (name, page) in pages {
        let path = dir.join(format!("{name}.1"));
        oxi::io::write_atomic(&path, &render_man(page)?, &opts)?;
    }
    Ok(0)
}
