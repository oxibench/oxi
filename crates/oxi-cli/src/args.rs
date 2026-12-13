//! Global flags, the static command skeleton and the pre-scan that picks a mode
//! without building the registry.

use clap::{Arg, ArgAction, ArgMatches, Command, ValueHint};

/// Reserved first words. Anything else that is not a family name starts an
/// implicit convert (`oxi a.docx a.pdf`). Use `./pdf` for a file named `pdf`.
pub const COMMANDS: &[&str] = &[
    "run",
    "probe",
    "tools",
    "help",
    "mcp",
    "models",
    "completions",
    "manpages",
];

/// Every family name, in the order `oxi --help` lists them.
pub const FAMILIES: &[&str] = &[
    "pdf", "image", "office", "slides", "sheet", "archive", "data", "font", "crypto", "text",
    "audio", "video", "ml", "apple", "render",
];

/// Global flags that take a value, for the pre-scan.
const VALUE_FLAGS: &[&str] = &[
    "-o",
    "--output",
    "--via",
    "--format",
    "-j",
    "--jobs",
    "--mem-limit",
    "--timeout",
    "--font-dir",
    "--opt",
    "-f",
    "--filter",
    "--limit-input",
    "--limit-pixels",
    "--limit-pages",
    "--limit-ratio",
    "--limit-decompressed",
    "--limit-depth",
    "--limit-entries",
    "--limit-time",
];

/// What the command line asks for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mode {
    /// `oxi --version`.
    Version,
    /// `oxi`, `oxi --help` or `oxi -h`.
    Help,
    /// A reserved command such as `probe`.
    Command(String),
    /// `oxi <family> ...`.
    Family(String),
    /// `oxi <input>... <output>`, with or without `-f`.
    Convert,
}

/// The first word that is not a flag or a flag's value.
pub fn first_word(args: &[String]) -> Option<&str> {
    let mut i = 0;
    while let Some(a) = args.get(i) {
        match a.as_str() {
            "--" => return args.get(i + 1).map(String::as_str),
            s if s.starts_with("--") && VALUE_FLAGS.contains(&s) => i += 1,
            s if s.len() == 2 && s.starts_with('-') && VALUE_FLAGS.contains(&s) => i += 1,
            s if s.starts_with('-') && s.len() > 1 => {}
            s => return Some(s),
        }
        i += 1;
    }
    None
}

/// Decide the mode from raw arguments (without the program name).
pub fn prescan(args: &[String]) -> Mode {
    let mut i = 0;
    let mut saw_help = false;
    while let Some(a) = args.get(i) {
        match a.as_str() {
            "--version" | "-V" => return Mode::Version,
            "--help" | "-h" => saw_help = true,
            "--" => break,
            s if s.starts_with("--") => {
                if VALUE_FLAGS.contains(&s) {
                    i += 1;
                }
            }
            s if s.starts_with('-') && s.len() > 1 => {
                // `-o out.pdf` takes the next word; `-oout.pdf` and `-yn` do not.
                if s.len() == 2 && VALUE_FLAGS.contains(&s) {
                    i += 1;
                }
            }
            s if COMMANDS.contains(&s) => return Mode::Command(s.to_string()),
            s if FAMILIES.contains(&s) => return Mode::Family(s.to_string()),
            _ => return if saw_help { Mode::Help } else { Mode::Convert },
        }
        i += 1;
    }
    if args.is_empty() || saw_help {
        Mode::Help
    } else {
        Mode::Convert
    }
}

/// Long names of every global flag; tool options that clash are renamed `--opt-<name>`.
pub const GLOBAL_LONGS: &[&str] = &[
    "output",
    "yes",
    "overwrite",
    "dry-run",
    "explain",
    "via",
    "format",
    "json",
    "jobs",
    "mem-limit",
    "timeout",
    "password",
    "strip-metadata",
    "deterministic",
    "in-place",
    "follow-symlinks",
    "font-dir",
    "no-system-fonts",
    "no-local-resources",
    "experimental",
    "quiet",
    "verbose",
    "opt",
    "filter",
    "help",
    "version",
    "limit-input",
    "limit-pixels",
    "limit-pages",
    "limit-ratio",
    "limit-decompressed",
    "limit-depth",
    "limit-entries",
    "limit-time",
];

/// Short flags taken by global options.
pub const GLOBAL_SHORTS: &[char] = &['o', 'y', 'n', 'j', 'X', 'q', 'v', 'h', 'V', 'f'];

fn flag(id: &'static str, long: &'static str, help: &'static str) -> Arg {
    Arg::new(id)
        .long(long)
        .help(help)
        .action(ArgAction::SetTrue)
        .global(true)
}

fn value(id: &'static str, long: &'static str, name: &'static str, help: &'static str) -> Arg {
    Arg::new(id)
        .long(long)
        .value_name(name)
        .help(help)
        .num_args(1)
        .global(true)
}

/// The global flags, shared by every command.
pub fn global_args() -> Vec<Arg> {
    let limit = |id: &'static str, name: &'static str, help: &'static str| {
        value(id, id, name, help).help_heading("Limits")
    };
    vec![
        value("output", "output", "PATH", "Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout")
            .short('o')
            .value_hint(ValueHint::AnyPath),
        flag("yes", "yes", "Overwrite existing outputs")
            .short('y')
            .visible_alias("overwrite"),
        flag("dry-run", "dry-run", "Plan and validate, write nothing").short('n'),
        flag("explain", "explain", "Print the planner's route and cost"),
        value("via", "via", "FORMAT", "Force the conversion through this format"),
        value("format", "format", "FORMAT", "Output format, when the output has no extension"),
        flag("json", "json", "NDJSON events on stdout, human text off"),
        value("jobs", "jobs", "N", "Worker threads [default: CPU count]").short('j'),
        value("mem-limit", "mem-limit", "SIZE", "Peak memory budget for inputs in flight, such as 2G [default: 2G]"),
        value("timeout", "timeout", "DURATION", "Abort a single file after this time, such as 60s [default: none]"),
        flag("password", "password", "Prompt for a password (or read OXI_PASSWORD)"),
        flag("strip-metadata", "strip-metadata", "Remove EXIF, author and document metadata"),
        flag("deterministic", "deterministic", "Byte-identical output for identical input"),
        flag("in-place", "in-place", "Allow outputs to replace their inputs"),
        flag("follow-symlinks", "follow-symlinks", "When creating an archive, store the contents of symbolic links")
            .visible_alias("dereference"),
        value("font-dir", "font-dir", "DIR", "Extra font directory (repeatable)")
            .action(ArgAction::Append)
            .value_hint(ValueHint::DirPath),
        flag("no-system-fonts", "no-system-fonts", "Never fall back to system fonts for scripts the bundled fonts lack (or set OXI_NO_SYSTEM_FONTS=1)"),
        flag("no-local-resources", "no-local-resources", "Do not read images a Markdown or HTML input names by a relative path"),
        flag("experimental", "experimental", "Enable experimental tools").short('X'),
        flag("quiet", "quiet", "Print only errors").short('q'),
        Arg::new("verbose")
            .short('v')
            .long("verbose")
            .help("More output (-vv for progress)")
            .action(ArgAction::Count)
            .global(true),
        value("opt", "opt", "KEY=VALUE", "Option for implicit conversion steps, such as quality=80 (repeatable)")
            .action(ArgAction::Append),
        limit("limit-input", "SIZE", "Largest input file [default: 2G]"),
        limit("limit-pixels", "N", "Most decoded pixels per image [default: 268000000]"),
        limit("limit-pages", "N", "Most pages, sheets or slides [default: 10000]"),
        limit("limit-ratio", "N", "Largest decompression ratio [default: 100]"),
        limit("limit-decompressed", "SIZE", "Most decompressed bytes in total [default: 4G]"),
        limit("limit-depth", "N", "Deepest XML or object nesting [default: 64]"),
        limit("limit-entries", "N", "Most archive entries [default: 100000]"),
        limit("limit-time", "DURATION", "Wall time per file, same as --timeout [default: none]"),
    ]
}

const USAGE: &str = "oxi <INPUT>... <OUTPUT>                  convert by extension: oxi a.docx a.pdf
       oxi <FAMILY> <ACTION> [INPUTS] [OPTS]    run a tool: oxi pdf merge a.pdf b.pdf -o out.pdf
       oxi <INPUT> -f \"<FILTER>\" <OUTPUT>       pipeline: oxi scan.pdf -f \"ocr:lang=eng | compress:q=70\" out.pdf
       oxi run <RECIPE> [INPUTS]                run a saved pipeline (YAML or JSON)
       oxi probe <FILE>... [--json]             say what a file is and what is inside
       oxi tools [--family F] [--json]          list tools and their options
       oxi help <TOOL>                          options, examples and limits of one tool
       oxi mcp                                  start the MCP server
       oxi models list|download|verify|path     manage local ML model weights";

/// Families this binary actually compiled in. `audio`, `video` and `ml` are
/// advertised only with `--features full`.
pub fn advertised_families() -> Vec<&'static str> {
    FAMILIES
        .iter()
        .copied()
        .filter(|name| match *name {
            "audio" | "video" => cfg!(feature = "full"),
            "ml" => cfg!(any(feature = "full", feature = "ml")),
            "apple" => cfg!(target_os = "macos") || cfg!(feature = "apple"),
            "render" => true,
            _ => cfg!(feature = "families"),
        })
        .collect()
}

fn after_help() -> String {
    format!(
        "Families: {}\n\
Inputs: paths, globs (`'*.pdf'`, expanded by oxi), `-` for stdin, `@list.txt` for a file list.\n\
Exit codes: 0 ok, 1 internal, 2 usage, 3 unsupported, 4 corrupt input, 5 limit, 6 password, 7 batch partly failed, 130 cancelled.",
        advertised_families().join(" ")
    )
}

/// The skeleton every command shares: name, version, usage and global flags.
pub fn root() -> Command {
    Command::new("oxi")
        .version(env!("CARGO_PKG_VERSION"))
        .about("Read, transform and write every common file format")
        .override_usage(USAGE)
        .after_help(after_help())
        .disable_help_subcommand(true)
        .args(global_args())
}

/// The commands that need no registry.
pub fn static_subcommands() -> Vec<Command> {
    let inputs = || {
        Arg::new("inputs")
            .value_name("INPUTS")
            .num_args(0..)
            .value_hint(ValueHint::FilePath)
            .help("Input files, globs, `-` or @list.txt")
    };
    vec![
        Command::new("run")
            .about("Run a saved pipeline (YAML or JSON recipe) over inputs")
            .arg(
                Arg::new("recipe")
                    .required(true)
                    .value_name("RECIPE")
                    .value_hint(ValueHint::FilePath),
            )
            .arg(inputs()),
        Command::new("probe")
            .about("Say what a file is and what is inside it")
            .arg(
                Arg::new("files")
                    .required(true)
                    .num_args(1..)
                    .value_name("FILE")
                    .value_hint(ValueHint::FilePath),
            ),
        Command::new("tools")
            .about("List tools and their options")
            .arg(
                Arg::new("family")
                    .long("family")
                    .value_name("FAMILY")
                    .value_parser(clap::builder::PossibleValuesParser::new(
                        advertised_families(),
                    )),
            )
            .arg(
                Arg::new("stable")
                    .long("stable")
                    .action(ArgAction::SetTrue)
                    .help("Only stable tools (frozen within a major version)"),
            )
            .arg(
                Arg::new("all")
                    .long("all")
                    .action(ArgAction::SetTrue)
                    .help("Include codecs and converters, not only user tools"),
            ),
        Command::new("help")
            .about("Show options, examples and limits of a tool")
            .arg(Arg::new("topic").num_args(0..).value_name("TOOL")),
        Command::new("mcp")
            .about("Start the MCP server over stdio")
            .override_help(
                "\
oxi mcp — MCP server (newline-delimited JSON-RPC on stdio)

Usage: oxi mcp --allow-dir <DIR> [--mode compact|full] [--families LIST]

Options:
      --allow-dir <DIR>     Directory the server may read and write (repeatable, required)
      --mode <MODE>         compact (default: 5 tools) or full (every registered tool)
      --families <LIST>     In full mode, comma-separated families to expose
      --jobs <N>            Worker threads
      --mem-limit <SIZE>    Memory budget for inputs in flight
      --timeout <DURATION>  Wall time per file
      --deterministic       Byte-identical output for identical input
  -X, --experimental        Enable experimental tools
  -h, --help                Show this help

compact tools/list returns oxi_probe, oxi_convert, oxi_search_tools, oxi_run_tool
and oxi_explain. full returns every user tool. Paths must sit inside --allow-dir.
",
            )
            .arg(
                Arg::new("allow-dir")
                    .long("allow-dir")
                    .value_name("DIR")
                    .value_hint(ValueHint::DirPath)
                    .action(ArgAction::Append)
                    .help("Allow reading and writing files inside DIR (repeatable)"),
            )
            .arg(
                Arg::new("mode")
                    .long("mode")
                    .value_name("MODE")
                    .value_parser(["compact", "full"])
                    .default_value("compact")
                    .help("compact lists 5 tools; full lists every tool"),
            )
            .arg(
                Arg::new("families")
                    .long("families")
                    .value_name("LIST")
                    .help("Comma-separated families to expose in full mode, such as pdf,image"),
            ),
        models_command(),
        Command::new("completions")
            .hide(true)
            .about("Generate shell completions")
            .arg(Arg::new("shell").required(true).value_parser([
                "bash",
                "zsh",
                "fish",
                "powershell",
                "elvish",
            ])),
        Command::new("manpages")
            .hide(true)
            .about("Generate man pages")
            .arg(
                Arg::new("dir")
                    .long("dir")
                    .value_name("DIR")
                    .value_hint(ValueHint::DirPath)
                    .help("Write one page per command into DIR instead of printing oxi.1"),
            ),
    ]
}

/// `oxi models <list|download|verify|path>`.
fn models_command() -> Command {
    let names = || {
        Arg::new("names")
            .value_name("NAME")
            .num_args(0..)
            .help("Model names, as `oxi models list` shows them")
    };
    Command::new("models")
        .about("List, download and verify local ML model weights")
        .long_about(
            "List, download and verify local ML model weights.\n\n\
Models live in OXI_MODEL_DIR, or the per-user data directory (`oxi models path`). \
Every ml.* tool uses it when --model-dir is not given, and so does pdf.ocr when it runs ml.ocr \
(--engine ml, or auto without Apple Vision); that path is experimental like ml.ocr and needs -X. \
Downloads use the system curl over HTTPS and are checked against the SHA-256 in MODELS.md.",
        )
        .subcommand_required(true)
        .arg_required_else_help(true)
        .subcommand(Command::new("list").about("Every known model: size, licence and whether it is installed"))
        .subcommand(
            Command::new("download")
                .about("Download models with curl, verify them and move them into place")
                .arg(names())
                .arg(
                    Arg::new("all")
                        .long("all")
                        .action(ArgAction::SetTrue)
                        .help("Download every model a tool runs (not the ones marked `not run yet`; name those)"),
                )
                .arg(
                    Arg::new("accept-licence")
                        .long("accept-licence")
                        .visible_alias("accept-license")
                        .action(ArgAction::SetTrue)
                        .help("Accept a non-permissive weight licence (such as CC-BY-SA-4.0) without asking"),
                ),
        )
        .subcommand(
            Command::new("verify")
                .about("Re-hash installed models (or the named ones) against the manifest")
                .arg(names()),
        )
        .subcommand(Command::new("path").about("Print the model directory"))
}

/// The implicit-convert command: positional arguments and `-f`.
pub fn convert_command() -> Command {
    root()
        .arg(
            Arg::new("args")
                .value_name("ARGS")
                .num_args(1..)
                .required(true)
                .allow_hyphen_values(false)
                .value_hint(ValueHint::AnyPath)
                .help("Inputs, then the output unless -o is given"),
        )
        .arg(
            Arg::new("filter")
                .short('f')
                .long("filter")
                .value_name("FILTER")
                .help("Pipeline such as \"ocr:lang=eng | compress:q=70\""),
        )
}

/// The deepest subcommand's matches, where global flags are visible.
pub fn leaf(m: &ArgMatches) -> &ArgMatches {
    let mut m = m;
    while let Some((_, sub)) = m.subcommand() {
        m = sub;
    }
    m
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn prescan_modes() {
        assert_eq!(prescan(&s(&[])), Mode::Help);
        assert_eq!(prescan(&s(&["--version"])), Mode::Version);
        assert_eq!(prescan(&s(&["-h"])), Mode::Help);
        assert_eq!(prescan(&s(&["a.docx", "a.pdf"])), Mode::Convert);
        assert_eq!(prescan(&s(&["-o", "pdf", "a.txt"])), Mode::Convert);
        assert_eq!(
            prescan(&s(&["--json", "pdf", "merge"])),
            Mode::Family("pdf".into())
        );
        assert_eq!(
            prescan(&s(&["-y", "probe", "x"])),
            Mode::Command("probe".into())
        );
        assert_eq!(
            prescan(&s(&["--jobs", "4", "tools"])),
            Mode::Command("tools".into())
        );
        assert_eq!(prescan(&s(&["--jobs=4", "a", "b"])), Mode::Convert);
        assert_eq!(prescan(&s(&["pdf", "--help"])), Mode::Family("pdf".into()));
    }

    #[test]
    fn commands_build() {
        root().subcommands(static_subcommands()).debug_assert();
        convert_command().debug_assert();
    }
}
