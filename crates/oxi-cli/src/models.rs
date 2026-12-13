//! `oxi models`: list, download and verify the local ML weights, and the
//! per-user model directory every `ml.*` tool gets as `model_dir`.
//!
//! The manager itself (manifest view, file checks, the curl downloader, the
//! licence gate) lives in `oxi::io::models`, shared with the desktop app; the
//! directory rules and `model_dir` injection in `oxi::io::model_dir`, shared
//! with the MCP server. This file is the command-line surface over them.

use oxi::io::models::{
    Consent, Fetcher, FileState, Installed, ModelSpec, gate, human_size, install_file,
    licence_allowed, licence_notice, model_status, require_model_dir, select, states_of,
};
use oxi::{CancelToken, OxiError, Pipeline, Registry, Result};
use serde_json::{Map, Value as Json};
use std::ffi::OsStr;
use std::io::{IsTerminal, Write};
use std::path::Path;

pub use oxi::io::model_dir::{add_model_dir, check_experimental_engines, model_dir};
pub use oxi::io::models::remove_partial_downloads;

// ------------------------------------------------------------ manifest view

/// The models compiled into this build (`oxi_ml::manifest`).
#[cfg(any(feature = "ml", feature = "full"))]
fn manifest() -> Result<Vec<ModelSpec>> {
    Ok(oxi_ml::manifest()
        .iter()
        .map(|m| ModelSpec {
            name: m.name.to_string(),
            version: m.version.to_string(),
            summary: m.summary.to_string(),
            licence: m.licence.to_string(),
            runnable: m.runnable,
            files: m
                .files
                .iter()
                .map(|f| oxi::io::models::FileSpec {
                    name: f.name.to_string(),
                    bytes: f.bytes,
                    sha256: f.sha256.to_string(),
                    url: f.url.to_string(),
                })
                .collect(),
        })
        .collect())
}

#[cfg(not(any(feature = "ml", feature = "full")))]
fn manifest() -> Result<Vec<ModelSpec>> {
    Err(OxiError::unsupported(
        "E-MODELS-UNAVAILABLE",
        "this build of oxi has no ML tools, so it has no models to manage",
    )
    .with_hint("rebuild with `cargo build -p oxi-cli --features ml` (or `full`)"))
}

// ------------------------------------------------------------ model_dir injection

/// Every step of `pipeline` whose tool takes `model_dir` and has none gets the
/// default directory. See [`oxi::io::model_dir::add_model_dir_to_pipeline`].
pub fn add_model_dir_to_pipeline(reg: &Registry, pipeline: &mut Pipeline) {
    let Some((dir, _)) = model_dir() else {
        return;
    };
    oxi::io::model_dir::add_model_dir_to_pipeline(reg, pipeline, &dir);
}

fn ask_tty(notice: &str) -> Result<bool> {
    let mut err = std::io::stderr().lock();
    let _ = write!(err, "{notice}\nDownload it? [y/N] ");
    let _ = err.flush();
    drop(err);
    let mut line = String::new();
    std::io::stdin()
        .read_line(&mut line)
        .map_err(|e| OxiError::io("cannot read the answer", e))?;
    Ok(matches!(
        line.trim().to_ascii_lowercase().as_str(),
        "y" | "yes"
    ))
}

// ------------------------------------------------------------ output

fn model_json(m: &ModelSpec, dir: &Path, states: &[FileState], status: &str) -> Map<String, Json> {
    let files: Vec<Json> = m
        .files
        .iter()
        .zip(states)
        .map(|(f, s)| {
            serde_json::json!({
                "name": f.name,
                "path": dir.join(&f.name).to_string_lossy(),
                "size": f.bytes,
                "sha256": f.sha256,
                "url": f.url,
                "state": s.word(),
            })
        })
        .collect();
    let mut body = Map::new();
    body.insert("name".into(), m.name.clone().into());
    body.insert("version".into(), m.version.clone().into());
    body.insert("summary".into(), m.summary.clone().into());
    body.insert("licence".into(), m.licence.clone().into());
    body.insert("licence_allowed".into(), licence_allowed(&m.licence).into());
    body.insert("size".into(), m.bytes().into());
    body.insert("status".into(), status.into());
    body.insert("runnable".into(), m.runnable.into());
    body.insert("files".into(), Json::Array(files));
    body
}

// ------------------------------------------------------------ commands

/// Global output switches that `oxi models` honours.
#[derive(Clone, Copy)]
pub struct Out {
    pub json: bool,
    pub quiet: bool,
}

fn out_text(text: &str) -> Result<()> {
    crate::write_stdout(text)
}

/// `oxi models list`.
pub fn list(out: Out, cancel: &CancelToken) -> Result<i32> {
    let all = manifest()?;
    let (dir, source) = require_model_dir()?;
    let mut text = String::new();
    if !out.json {
        text.push_str(&format!(
            "Model directory: {} ({source})\n\n",
            dir.display()
        ));
        text.push_str(&format!(
            "{:<20} {:>9}  {:<14} {}\n",
            "NAME", "SIZE", "LICENCE", "STATUS"
        ));
    }
    for m in &all {
        let states = states_of(m, &dir, cancel)?;
        let status = model_status(&states).word();
        if out.json {
            let mut body = model_json(m, &dir, &states, status);
            body.insert("dir".into(), dir.to_string_lossy().into_owned().into());
            crate::report::extra_line("model", body);
        } else {
            let mark = if licence_allowed(&m.licence) {
                ""
            } else {
                " *"
            };
            let note = if m.runnable { "" } else { "  (not run yet)" };
            text.push_str(&format!(
                "{:<20} {:>9}  {:<14} {status}{note}\n",
                m.name,
                human_size(m.bytes()),
                format!("{}{mark}", m.licence),
            ));
        }
    }
    if !out.json {
        if all.iter().any(|m| !licence_allowed(&m.licence)) {
            text.push_str(
                "\n* not a permissive licence: download needs --accept-licence (see MODELS.md)\n",
            );
        }
        if all.iter().any(|m| !m.runnable) {
            text.push_str(
                "(not run yet): the tool only checks these weights, then returns E-ML-NOT-IMPLEMENTED; \
`download --all` skips them, so name one to download it\n",
            );
        }
        out_text(&text)?;
    }
    Ok(0)
}

/// `oxi models path`.
pub fn path(out: Out) -> Result<i32> {
    let (dir, source) = require_model_dir()?;
    if out.json {
        let mut body = Map::new();
        body.insert("path".into(), dir.to_string_lossy().into_owned().into());
        body.insert("source".into(), source.into());
        body.insert("exists".into(), dir.is_dir().into());
        crate::report::extra_line("models-path", body);
    } else {
        out_text(&format!("{}\n", dir.display()))?;
    }
    Ok(0)
}

/// `oxi models download <name>... [--all] [--accept-licence]`.
pub fn download(
    out: Out,
    names: &[String],
    every: bool,
    accept: bool,
    cancel: &CancelToken,
) -> Result<i32> {
    let all = manifest()?;
    let picked = select(&all, names, every)?;
    let (dir, _) = require_model_dir()?;
    if every && !out.quiet && !out.json {
        let skipped: Vec<&str> = all
            .iter()
            .filter(|m| !m.runnable && !names.contains(&m.name))
            .map(|m| m.name.as_str())
            .collect();
        if !skipped.is_empty() {
            let _ = writeln!(
                std::io::stderr().lock(),
                "skipping {} (no tool runs them yet); name a model to download it anyway",
                skipped.join(", ")
            );
        }
    }
    let interactive =
        !out.json && std::io::stdin().is_terminal() && std::io::stderr().is_terminal();
    let consent = Consent {
        flag: accept,
        interactive,
    };
    gate(&picked, &consent, &mut ask_tty)?;
    let tty = std::io::stderr().is_terminal();
    let fetcher = Fetcher {
        program: OsStr::new("curl"),
        progress: tty && !out.json && !out.quiet,
        cancel,
        on_bytes: None,
    };
    download_into(&fetcher, out, &picked, &dir)
}

fn download_into(f: &Fetcher<'_>, out: Out, picked: &[&ModelSpec], dir: &Path) -> Result<i32> {
    for m in picked {
        if !licence_allowed(&m.licence) && !out.quiet && !out.json {
            let _ = writeln!(std::io::stderr().lock(), "{}", licence_notice(m));
        }
        let mut downloaded = false;
        for file in &m.files {
            if !out.quiet && !out.json {
                let _ = writeln!(
                    std::io::stderr().lock(),
                    "{}: {} ({})",
                    m.name,
                    file.name,
                    human_size(file.bytes)
                );
            }
            downloaded |= install_file(f, dir, file)? == Installed::Downloaded;
        }
        let states = states_of(m, dir, f.cancel)?;
        let status = if downloaded { "downloaded" } else { "present" };
        if out.json {
            let mut body = model_json(m, dir, &states, model_status(&states).word());
            body.insert("action".into(), status.into());
            body.insert("dir".into(), dir.to_string_lossy().into_owned().into());
            crate::report::extra_line("model", body);
        } else if !out.quiet {
            let _ = writeln!(
                std::io::stderr().lock(),
                "{}: {} in {}",
                m.name,
                if downloaded {
                    "downloaded and verified"
                } else {
                    "already installed"
                },
                dir.display()
            );
        }
    }
    Ok(0)
}

/// `oxi models verify [<name>...]`: re-hash named models, or every model that
/// has at least one file on disk.
pub fn verify(out: Out, names: &[String], cancel: &CancelToken) -> Result<i32> {
    let all = manifest()?;
    let (dir, _) = require_model_dir()?;
    let named = !names.is_empty();
    let picked = if named {
        select(&all, names, false)?
    } else {
        all.iter().collect()
    };
    let mut codes = Vec::new();
    let mut text = String::new();
    for m in picked {
        let states = states_of(m, &dir, cancel)?;
        let status = model_status(&states).word();
        if status == "missing" && !named {
            continue;
        }
        let code = match status {
            "installed" => 0,
            "missing" | "partial" => 2,
            _ => 4,
        };
        codes.push(code);
        if out.json {
            let mut body = model_json(m, &dir, &states, status);
            body.insert("dir".into(), dir.to_string_lossy().into_owned().into());
            crate::report::extra_line("model", body);
        } else {
            text.push_str(&format!("{:<20} {status}\n", m.name));
            for (f, s) in m.files.iter().zip(&states) {
                if *s != FileState::Ok {
                    let why = match s {
                        FileState::Size(got) => format!("{got} bytes, expected {}", f.bytes),
                        FileState::Hash => "SHA-256 does not match".into(),
                        FileState::Unreadable(why) => why.clone(),
                        _ => "missing".into(),
                    };
                    text.push_str(&format!("  {}: {why}\n", f.name));
                }
            }
        }
    }
    if !out.json {
        if codes.is_empty() {
            text.push_str(&format!("no models installed in {}\n", dir.display()));
        } else if codes.iter().any(|c| *c != 0) {
            text.push_str("fix with `oxi models download <name>`\n");
        }
        if !out.quiet || codes.iter().any(|c| *c != 0) {
            out_text(&text)?;
        }
    }
    let failed: Vec<i32> = codes.iter().copied().filter(|c| *c != 0).collect();
    Ok(match failed.first() {
        None => 0,
        Some(first) if failed.iter().all(|c| c == first) => *first,
        Some(_) => 7,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    // The download, licence and file-check tests moved with the code to
    // `crates/oxi-io/src/models/tests.rs`.
    use super::*;
    use oxi::io::model_dir as shared;
    use std::path::PathBuf;

    #[cfg(any(feature = "ml", feature = "full"))]
    #[test]
    fn the_compiled_manifest_marks_unimplemented_models() {
        let all = manifest().unwrap();
        let picked = select(&all, &[], true).unwrap();
        // `--all` takes exactly the models a tool runs; which ones those are
        // follows `oxi_ml::manifest`, so it is not listed here.
        for m in &all {
            let taken = picked.iter().any(|p| p.name == m.name);
            assert_eq!(taken, m.runnable, "{}", m.name);
        }
        assert!(picked.iter().any(|m| m.name == "ocrs-en"));
        assert!(picked.iter().any(|m| m.name == "whisper-tiny"));
        let tiny = all.iter().find(|m| m.name == "whisper-tiny").unwrap();
        let names: Vec<&str> = tiny.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "whisper/tiny/encoder_model.onnx",
                "whisper/tiny/decoder_model_merged.onnx",
                "whisper/tiny/tokenizer.json"
            ]
        );
        assert!(picked.iter().any(|m| m.name == "u2netp"));
        assert!(picked.iter().all(|m| m.runnable));
    }

    // ------------------------------------------------ model_dir injection

    use oxi::{Cost, Ctx, Options, Signature, Tool, ToolOptions, Value};

    #[allow(dead_code)]
    #[derive(ToolOptions)]
    struct WithDir {
        /// Model directory
        model_dir: Option<PathBuf>,
    }

    #[allow(dead_code)]
    #[derive(ToolOptions)]
    struct WithEngine {
        /// Engine
        #[opt(default = "auto", choices = ["auto", "apple", "ml"])]
        engine: String,
        /// Model directory
        model_dir: Option<PathBuf>,
    }

    #[allow(dead_code)]
    #[derive(ToolOptions)]
    struct NoDir {
        /// Something
        lang: Option<String>,
    }

    macro_rules! tool {
        ($ty:ident, $id:literal, $opts:ty) => {
            tool!($ty, $id, $opts, oxi::Stability::Stable);
        };
        ($ty:ident, $id:literal, $opts:ty, $stability:expr) => {
            struct $ty;
            impl Tool for $ty {
                fn id(&self) -> &'static str {
                    $id
                }
                fn stability(&self) -> oxi::Stability {
                    $stability
                }
                fn summary(&self) -> &'static str {
                    "test"
                }
                fn signature(&self) -> Signature {
                    Signature::transform(oxi::Kind::Any)
                }
                fn options(&self) -> &'static oxi::OptionSchema {
                    <$opts>::schema()
                }
                fn estimate(&self, _: Option<&oxi::ProbeReport>) -> Cost {
                    Cost::default()
                }
                fn run(&self, _: &Ctx, i: Vec<Value>, _: &Options) -> oxi::Result<Vec<Value>> {
                    Ok(i)
                }
            }
        };
    }
    tool!(MlOcr, "ml.ocr", WithDir, oxi::Stability::Experimental);
    tool!(PdfOcr, "pdf.ocr", WithEngine);
    tool!(AppleOcr, "apple.ocr", NoDir);
    tool!(MlCut, "ml.cut", WithDir);

    fn reg() -> Registry {
        let mut r = Registry::new();
        r.add(MlOcr);
        r.add(AppleOcr);
        r.add(MlCut);
        r.add(PdfOcr);
        r
    }

    /// `pdf.ocr` gets the default directory only when it will run `ml.ocr`:
    /// with `engine=auto` a model_dir would turn Apple Vision off.
    #[test]
    fn an_engine_tool_gets_the_dir_only_when_it_runs_ml() {
        let dir = Path::new("/models");
        let d = Json::String("/models".into());
        let with_apple = reg();
        let mut p = Pipeline::from_filter(
            "pdf.ocr | pdf.ocr:engine=ml | pdf.ocr:engine=apple | pdf.ocr:engine=auto",
        )
        .unwrap();
        shared::add_model_dir_to_pipeline(&with_apple, &mut p, dir);
        let got: Vec<Option<&Json>> = p.steps.iter().map(|s| s.opts.get("model_dir")).collect();
        assert_eq!(got, vec![None, Some(&d), None, None]);

        // No Apple Vision in this build: auto means ml.ocr, so it gets the dir.
        let mut no_apple = Registry::new();
        no_apple.add(MlOcr);
        no_apple.add(PdfOcr);
        let mut p = Pipeline::from_filter("pdf.ocr | pdf.ocr:engine=apple").unwrap();
        shared::add_model_dir_to_pipeline(&no_apple, &mut p, dir);
        let got: Vec<Option<&Json>> = p.steps.iter().map(|s| s.opts.get("model_dir")).collect();
        assert_eq!(got, vec![Some(&d), None]);

        let mut opts = Map::new();
        add_model_dir(&with_apple, &PdfOcr, &mut opts, dir);
        assert!(opts.is_empty());
        opts.insert("engine".into(), Json::String("ml".into()));
        add_model_dir(&with_apple, &PdfOcr, &mut opts, dir);
        assert_eq!(opts.get("model_dir"), Some(&d));
    }

    /// A stable tool that would run the experimental ml.ocr needs -X too.
    #[test]
    fn running_ml_ocr_through_pdf_ocr_is_experimental() {
        let with_apple = reg();
        let gate = |r: &Registry, filter: &str| {
            check_experimental_engines(r, &Pipeline::from_filter(filter).unwrap())
        };
        let err = gate(&with_apple, "pdf.ocr:engine=ml").unwrap_err();
        assert_eq!(err.code, "E-TOOL-EXPERIMENTAL");
        assert!(err.message.contains("ml.ocr"), "{err}");
        assert!(gate(&with_apple, "pdf.ocr").is_ok());
        assert!(gate(&with_apple, "pdf.ocr:engine=apple").is_ok());
        // ml.ocr itself is gated by the engine, not here.
        assert!(gate(&with_apple, "ml.ocr").is_ok());
        let mut no_apple = Registry::new();
        no_apple.add(MlOcr);
        no_apple.add(PdfOcr);
        assert_eq!(
            gate(&no_apple, "pdf.ocr").unwrap_err().code,
            "E-TOOL-EXPERIMENTAL"
        );
    }

    #[test]
    fn default_dir_goes_only_where_the_tool_takes_it() {
        let r = reg();
        let dir = Path::new("/models");
        let mut p = Pipeline::from_filter("ml.ocr | apple.ocr | cut | ocr").unwrap();
        shared::add_model_dir_to_pipeline(&r, &mut p, dir);
        let got: Vec<Option<&Json>> = p.steps.iter().map(|s| s.opts.get("model_dir")).collect();
        let d = Json::String("/models".into());
        // ml.ocr and the unambiguous verb `cut` gain it; apple.ocr never;
        // `ocr` is ambiguous with apple.ocr, so it is left alone.
        assert_eq!(got, vec![Some(&d), None, Some(&d), None]);
    }

    #[test]
    fn an_explicit_model_dir_is_kept_in_any_spelling() {
        let r = reg();
        let mut p =
            Pipeline::from_filter("ml.ocr:model-dir=/mine | ml.cut:model_dir=/also").unwrap();
        shared::add_model_dir_to_pipeline(&r, &mut p, Path::new("/models"));
        let first = p.steps.first().unwrap();
        assert_eq!(first.opts.len(), 1);
        assert_eq!(
            first.opts.get("model_dir"),
            Some(&Json::String("/mine".into()))
        );
        let mut opts = Map::new();
        opts.insert("model_dir".into(), Json::String("/x".into()));
        add_model_dir(&r, &MlOcr, &mut opts, Path::new("/models"));
        assert_eq!(opts.get("model_dir"), Some(&Json::String("/x".into())));
        let mut opts = Map::new();
        add_model_dir(&r, &AppleOcr, &mut opts, Path::new("/models"));
        assert!(opts.is_empty());
    }
}
