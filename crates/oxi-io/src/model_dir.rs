//! The per-user model directory and how `ml.*` tools receive it.
//!
//! One source for every shell: the CLI, the MCP server (re-exported as
//! `oxi_mcp::model_dir`) and the desktop app use this module.
//!
//! The directory is `OXI_MODEL_DIR` when set, otherwise
//! `~/Library/Application Support/oxibench/models` on macOS,
//! `%LOCALAPPDATA%\oxibench\models` on Windows and
//! `$XDG_DATA_HOME/oxibench/models` (or `~/.local/share/oxibench/models`)
//! elsewhere.

use oxi_core::{Pipeline, Registry, Tool};
use serde_json::{Map, Value as Json};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The platform rules for the default directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    /// `~/Library/Application Support`.
    Mac,
    /// `%LOCALAPPDATA%`.
    Windows,
    /// XDG: `$XDG_DATA_HOME`, else `~/.local/share`.
    Other,
}

fn current_os() -> Os {
    if cfg!(target_os = "macos") {
        Os::Mac
    } else if cfg!(windows) {
        Os::Windows
    } else {
        Os::Other
    }
}

/// The model directory and where it came from (`OXI_MODEL_DIR` or `default`).
/// `get` reads an environment variable; empty values count as unset.
pub fn model_dir_with(
    os: Os,
    get: &dyn Fn(&str) -> Option<OsString>,
) -> Option<(PathBuf, &'static str)> {
    let var = |name: &str| get(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    if let Some(dir) = var("OXI_MODEL_DIR") {
        return Some((dir, "OXI_MODEL_DIR"));
    }
    let tail = |base: PathBuf| Some((base.join("oxibench").join("models"), "default"));
    match os {
        Os::Mac => tail(
            var("HOME")
                .filter(|h| h.is_absolute())?
                .join("Library")
                .join("Application Support"),
        ),
        Os::Windows => tail(var("LOCALAPPDATA").filter(|p| p.is_absolute())?),
        Os::Other => {
            // XDG: a relative XDG_DATA_HOME is invalid and is ignored.
            if let Some(xdg) = var("XDG_DATA_HOME").filter(|p| p.is_absolute()) {
                return tail(xdg);
            }
            tail(
                var("HOME")
                    .filter(|h| h.is_absolute())?
                    .join(".local")
                    .join("share"),
            )
        }
    }
}

/// The model directory for this process, from its environment.
pub fn model_dir() -> Option<(PathBuf, &'static str)> {
    let (dir, from) = model_dir_with(current_os(), &|name| std::env::var_os(name))?;
    Some((absolute_from(dir, std::env::current_dir().ok()), from))
}

/// A relative `OXI_MODEL_DIR` is taken from the working directory at the time
/// it is read, so a later `cd` (or a shell started elsewhere) does not move it.
/// `None` for the working directory leaves the path as given.
fn absolute_from(dir: PathBuf, cwd: Option<PathBuf>) -> PathBuf {
    match cwd {
        Some(cwd) if dir.is_relative() => cwd.join(dir),
        _ => dir,
    }
}

fn has_model_dir(tool: &dyn Tool) -> bool {
    tool.options().find("model_dir").is_some()
}

/// The value `opts` gives the option named `name` (any spelling).
fn opt_value<'a>(tool: &dyn Tool, opts: &'a Map<String, Json>, name: &str) -> Option<&'a Json> {
    opts.iter()
        .find(|(k, _)| tool.options().find(k).is_some_and(|spec| spec.name == name))
        .map(|(_, v)| v)
}

/// Whether `opts` already names the tool's `model_dir` (any spelling).
fn names_model_dir(tool: &dyn Tool, opts: &Map<String, Json>) -> bool {
    opt_value(tool, opts, "model_dir").is_some()
}

/// Whether running `tool` with `opts` runs an `ml.*` tool: it is one, or it
/// is a tool such as `pdf.ocr` whose `engine` picks `ml.<verb>`. That is
/// `engine=ml`, or `auto` when this build has no native `apple.<verb>`.
pub fn runs_ml(reg: &Registry, tool: &dyn Tool, opts: &Map<String, Json>) -> bool {
    let id = tool.id();
    if id.starts_with("ml.") {
        return true;
    }
    if tool.options().find("engine").is_none() {
        return false;
    }
    let Some((_, verb)) = id.split_once('.') else {
        return false;
    };
    let engine = opt_value(tool, opts, "engine")
        .and_then(Json::as_str)
        .unwrap_or("auto");
    match engine {
        "ml" => reg.get(&format!("ml.{verb}")).is_some(),
        "auto" => {
            reg.get(&format!("apple.{verb}")).is_none() && reg.get(&format!("ml.{verb}")).is_some()
        }
        _ => false,
    }
}

/// Whether the default directory belongs in `opts`. Not for a tool such as
/// `pdf.ocr` on macOS: with `engine=auto`, a `model_dir` would make it pick
/// the ML engine over Apple Vision.
fn wants_default_dir(reg: &Registry, tool: &dyn Tool, opts: &Map<String, Json>) -> bool {
    has_model_dir(tool) && !names_model_dir(tool, opts) && runs_ml(reg, tool, opts)
}

/// Give `opts` the default `model_dir` when the tool takes one, none is set,
/// and the tool will run an ML model ([`runs_ml`]).
pub fn add_model_dir(reg: &Registry, tool: &dyn Tool, opts: &mut Map<String, Json>, dir: &Path) {
    if wants_default_dir(reg, tool, opts) {
        opts.insert(
            "model_dir".into(),
            Json::String(dir.to_string_lossy().into_owned()),
        );
    }
}

/// The tools a step can resolve to: its id, or every user tool with that verb.
fn candidates<'r>(reg: &'r Registry, name: &str) -> Vec<&'r dyn Tool> {
    match reg.get(name) {
        Some(tool) => vec![tool],
        None => reg
            .user_tools()
            .filter(|t| t.id().rsplit_once('.').is_some_and(|(_, v)| v == name))
            .collect(),
    }
}

/// Every step of `pipeline` that gets the default directory under
/// [`add_model_dir`] gets `dir`. A bare verb (`ocr`) counts only when every
/// tool with that verb qualifies, so no step gains an option its tool rejects.
pub fn add_model_dir_to_pipeline(reg: &Registry, pipeline: &mut Pipeline, dir: &Path) {
    for step in &mut pipeline.steps {
        let tools = candidates(reg, &step.tool);
        if tools.is_empty() || !tools.iter().all(|t| wants_default_dir(reg, *t, &step.opts)) {
            continue;
        }
        step.opts.insert(
            "model_dir".into(),
            Json::String(dir.to_string_lossy().into_owned()),
        );
    }
}

/// `E-TOOL-EXPERIMENTAL` for a stable tool that would run an experimental
/// `ml.*` tool as its engine (`pdf.ocr --engine ml`). The engine gates only
/// the tools a pipeline names, so the shells check this before they run it.
pub fn check_experimental_engines(reg: &Registry, pipeline: &Pipeline) -> oxi_core::Result<()> {
    for step in &pipeline.steps {
        let Some(tool) = reg.get(&step.tool) else {
            continue;
        };
        if tool.id().starts_with("ml.") || !runs_ml(reg, tool, &step.opts) {
            continue;
        }
        let Some((_, verb)) = tool.id().split_once('.') else {
            continue;
        };
        let engine_id = format!("ml.{verb}");
        let experimental = reg
            .get(&engine_id)
            .is_some_and(|e| e.stability() == oxi_core::Stability::Experimental);
        if experimental {
            return Err(oxi_core::OxiError::usage(
                "E-TOOL-EXPERIMENTAL",
                format!(
                    "`{}` would run the experimental `{engine_id}` as its engine",
                    tool.id()
                ),
            )
            .with_hint("pass -X to enable experimental tools"));
        }
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<OsString> {
        move |name| {
            pairs
                .iter()
                .find(|(k, _)| *k == name)
                .map(|(_, v)| OsString::from(v))
        }
    }

    #[test]
    fn a_relative_model_dir_is_anchored_to_the_working_directory() {
        assert_eq!(
            absolute_from(PathBuf::from("models"), Some(PathBuf::from("/work"))),
            PathBuf::from("/work/models")
        );
        assert_eq!(
            absolute_from(PathBuf::from("/m"), Some(PathBuf::from("/work"))),
            PathBuf::from("/m")
        );
        assert_eq!(absolute_from(PathBuf::from("m"), None), PathBuf::from("m"));
        // model_dir() itself never returns a relative path when the
        // working directory is known.
        if let Some((dir, _)) = model_dir() {
            assert!(dir.is_absolute() || std::env::current_dir().is_err());
        }
    }

    #[test]
    fn oxi_model_dir_wins_on_every_platform() {
        for os in [Os::Mac, Os::Windows, Os::Other] {
            let get = env(&[("OXI_MODEL_DIR", "/m"), ("HOME", "/h")]);
            assert_eq!(
                model_dir_with(os, &get),
                Some((PathBuf::from("/m"), "OXI_MODEL_DIR"))
            );
        }
    }

    // `/Users/a` is not an absolute path on Windows.
    #[cfg(not(windows))]
    #[test]
    fn platform_defaults() {
        let get = env(&[("HOME", "/Users/a")]);
        assert_eq!(
            model_dir_with(Os::Mac, &get).unwrap().0,
            Path::new("/Users/a/Library/Application Support/oxibench/models")
        );
        let get = env(&[("HOME", "/home/a")]);
        assert_eq!(
            model_dir_with(Os::Other, &get).unwrap().0,
            Path::new("/home/a/.local/share/oxibench/models")
        );
        let get = env(&[("HOME", "/home/a"), ("XDG_DATA_HOME", "/data")]);
        assert_eq!(
            model_dir_with(Os::Other, &get).unwrap().0,
            Path::new("/data/oxibench/models")
        );
        // A relative XDG_DATA_HOME is ignored, as the XDG spec says.
        let get = env(&[("HOME", "/home/a"), ("XDG_DATA_HOME", "rel")]);
        assert_eq!(
            model_dir_with(Os::Other, &get).unwrap().0,
            Path::new("/home/a/.local/share/oxibench/models")
        );
        // Empty values are unset.
        let get = env(&[("OXI_MODEL_DIR", ""), ("HOME", "/home/a")]);
        assert_eq!(model_dir_with(Os::Other, &get).unwrap().1, "default");
    }

    #[cfg(windows)]
    #[test]
    fn windows_uses_localappdata() {
        let get = env(&[("LOCALAPPDATA", r"C:\Users\a\AppData\Local")]);
        assert_eq!(
            model_dir_with(Os::Windows, &get).unwrap().0,
            Path::new(r"C:\Users\a\AppData\Local\oxibench\models")
        );
    }

    #[test]
    fn no_home_means_no_default() {
        assert_eq!(model_dir_with(Os::Mac, &env(&[])), None);
        assert_eq!(model_dir_with(Os::Other, &env(&[("HOME", "rel")])), None);
        assert_eq!(model_dir_with(Os::Windows, &env(&[("HOME", "/h")])), None);
    }
}
