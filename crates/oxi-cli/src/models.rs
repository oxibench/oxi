//! `oxi models`: list, download and verify the local ML weights, and the
//! per-user model directory every `ml.*` tool gets as `model_dir`.
//!
//! Family crates never touch the network, so the shell downloads. It does so
//! without a TLS stack of its own: it runs the system `curl` with fixed
//! arguments (no shell), into a temporary file next to the target, checks the
//! size and SHA-256 from the compiled manifest, then renames it into place.

use oxi::{CancelToken, OxiError, Pipeline, Registry, Result, Tool};
use serde_json::{Map, Value as Json};
use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{IsTerminal, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

// ------------------------------------------------------------ manifest view

/// One file of a model, as the downloader needs it.
#[derive(Debug, Clone)]
pub struct FileSpec {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
    pub url: String,
}

/// One model of the manifest.
#[derive(Debug, Clone)]
pub struct ModelSpec {
    pub name: String,
    pub version: String,
    pub summary: String,
    pub licence: String,
    pub files: Vec<FileSpec>,
}

impl ModelSpec {
    fn bytes(&self) -> u64 {
        self.files
            .iter()
            .fold(0u64, |a, f| a.saturating_add(f.bytes))
    }
}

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
            files: m
                .files
                .iter()
                .map(|f| FileSpec {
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

// ------------------------------------------------------------ licences

/// Weight licences that need no explicit acceptance: the permissive list in
/// CLAUDE.md. Anything else needs `--accept-licence` or a yes at the prompt.
pub const ALLOWED_LICENCES: &[&str] = &[
    "MIT",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "Zlib",
    "Unicode-3.0",
    "CC0-1.0",
    "MPL-2.0",
];

/// Whether `licence` (an SPDX id, or `A OR B`) is on the permissive list.
pub fn licence_allowed(licence: &str) -> bool {
    licence
        .split(" OR ")
        .map(str::trim)
        .any(|part| ALLOWED_LICENCES.contains(&part))
}

// ------------------------------------------------------------ model directory

/// The platform rules for the default directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Mac,
    Windows,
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

/// The model directory for this process.
pub fn model_dir() -> Option<(PathBuf, &'static str)> {
    model_dir_with(current_os(), &|name| std::env::var_os(name))
}

fn require_model_dir() -> Result<(PathBuf, &'static str)> {
    model_dir().ok_or_else(|| {
        OxiError::usage(
            "E-MODELS-DIR",
            "cannot tell where to keep models: no home directory is set",
        )
        .with_hint("set OXI_MODEL_DIR to a directory")
    })
}

// ------------------------------------------------------------ model_dir injection

fn has_model_dir(tool: &dyn Tool) -> bool {
    tool.options().find("model_dir").is_some()
}

/// Whether `opts` already names the tool's `model_dir` (any spelling).
fn names_model_dir(tool: &dyn Tool, opts: &Map<String, Json>) -> bool {
    opts.keys().any(|k| {
        tool.options()
            .find(k)
            .is_some_and(|spec| spec.name == "model_dir")
    })
}

/// Give `opts` the default `model_dir` when the tool takes one and none is set.
pub fn add_model_dir(tool: &dyn Tool, opts: &mut Map<String, Json>, dir: &Path) {
    if has_model_dir(tool) && !names_model_dir(tool, opts) {
        opts.insert(
            "model_dir".into(),
            Json::String(dir.to_string_lossy().into_owned()),
        );
    }
}

/// Every step of `pipeline` whose tool takes `model_dir` and has none gets the
/// default directory. A bare verb (`ocr`) counts only when every tool with
/// that verb takes `model_dir`, so no step gains an option its tool rejects.
pub fn add_model_dir_to_pipeline(reg: &Registry, pipeline: &mut Pipeline) {
    let Some((dir, _)) = model_dir() else {
        return;
    };
    add_model_dir_with(reg, pipeline, &dir);
}

fn add_model_dir_with(reg: &Registry, pipeline: &mut Pipeline, dir: &Path) {
    for step in &mut pipeline.steps {
        let candidates: Vec<&dyn Tool> = match reg.get(&step.tool) {
            Some(tool) => vec![tool],
            None => reg
                .user_tools()
                .filter(|t| t.id().rsplit_once('.').is_some_and(|(_, v)| v == step.tool))
                .collect(),
        };
        if candidates.is_empty() || !candidates.iter().all(|t| has_model_dir(*t)) {
            continue;
        }
        if candidates.iter().any(|t| names_model_dir(*t, &step.opts)) {
            continue;
        }
        step.opts.insert(
            "model_dir".into(),
            Json::String(dir.to_string_lossy().into_owned()),
        );
    }
}

// ------------------------------------------------------------ file checks

/// What is on disk for one manifest file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileState {
    Ok,
    Missing,
    Size(u64),
    Hash,
    Unreadable(String),
}

impl FileState {
    fn word(&self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Missing => "missing",
            Self::Size(_) => "size",
            Self::Hash => "hash",
            Self::Unreadable(_) => "unreadable",
        }
    }
}

/// Refuse a manifest file name that could leave the model directory.
fn check_relative(name: &str) -> Result<()> {
    let bad = || {
        OxiError::usage(
            "E-ML-MODEL-PATH",
            format!("model file `{name}` escapes the model directory"),
        )
        .with_hint("model file names are relative paths with no `..`")
    };
    if name.is_empty() || name.contains(['\0', '\\', ':']) {
        return Err(bad());
    }
    let path = Path::new(name);
    if path.is_absolute() {
        return Err(bad());
    }
    let mut normal = 0usize;
    for c in path.components() {
        match c {
            Component::Normal(_) => normal += 1,
            _ => return Err(bad()),
        }
    }
    if normal == 0 {
        return Err(bad());
    }
    Ok(())
}

/// Stream `path` through SHA-256, checking the size first.
fn hash_state(path: &Path, bytes: u64, sha256: &str, cancel: &CancelToken) -> Result<FileState> {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(FileState::Missing),
        Err(e) => return Ok(FileState::Unreadable(e.to_string())),
    };
    if !meta.is_file() {
        return Ok(FileState::Unreadable("not a regular file".into()));
    }
    if meta.len() != bytes {
        return Ok(FileState::Size(meta.len()));
    }
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) => return Ok(FileState::Unreadable(e.to_string())),
    };
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut seen = 0u64;
    loop {
        if cancel.is_cancelled() {
            return Err(OxiError::cancelled());
        }
        let n = match file.read(&mut buf) {
            Ok(n) => n,
            Err(e) => return Ok(FileState::Unreadable(e.to_string())),
        };
        if n == 0 {
            break;
        }
        seen = seen.saturating_add(n as u64);
        if seen > bytes {
            return Ok(FileState::Size(seen));
        }
        hasher.update(buf.get(..n).unwrap_or_default());
    }
    if seen != bytes {
        return Ok(FileState::Size(seen));
    }
    let got: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(if got.eq_ignore_ascii_case(sha256) {
        FileState::Ok
    } else {
        FileState::Hash
    })
}

/// The state of `file` inside `dir`. A symlink that leaves `dir` is reported
/// as unreadable rather than followed.
pub fn file_state(dir: &Path, file: &FileSpec, cancel: &CancelToken) -> Result<FileState> {
    if check_relative(&file.name).is_err() {
        return Ok(FileState::Unreadable("unsafe file name".into()));
    }
    let path = dir.join(&file.name);
    if let (Ok(canon_dir), Ok(canon)) = (fs::canonicalize(dir), fs::canonicalize(&path))
        && !canon.starts_with(&canon_dir)
    {
        return Ok(FileState::Unreadable("leaves the model directory".into()));
    }
    hash_state(&path, file.bytes, &file.sha256, cancel)
}

/// `installed`, `missing`, `partial` or `invalid`, from the file states.
fn model_status(states: &[FileState]) -> &'static str {
    if states.iter().all(|s| *s == FileState::Ok) {
        "installed"
    } else if states.iter().all(|s| *s == FileState::Missing) {
        "missing"
    } else if states
        .iter()
        .all(|s| matches!(s, FileState::Ok | FileState::Missing))
    {
        "partial"
    } else {
        "invalid"
    }
}

// ------------------------------------------------------------ downloading

/// How to run curl.
pub struct Fetcher<'a> {
    /// Program to run: `curl` (found on PATH), or a path in tests.
    pub program: &'a OsStr,
    /// Let curl draw its progress bar on stderr.
    pub progress: bool,
    pub cancel: &'a CancelToken,
}

/// What [`install_file`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Installed {
    /// A file with the right size and hash was already there.
    Present,
    Downloaded,
}

/// Deletes the temporary download unless it was renamed into place.
struct TempGuard(Option<PathBuf>);

impl Drop for TempGuard {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_file(p);
        }
    }
}

fn curl_missing(program: &OsStr) -> OxiError {
    OxiError::unsupported(
        "E-MODELS-CURL",
        format!(
            "`{}` was not found, and oxi uses it to download models",
            program.to_string_lossy()
        ),
    )
    .with_hint(
        "install curl (macOS and Windows 10+ include it; on Linux: `apt install curl` or `dnf install curl`), \
or download the files listed by `oxi models list --json` yourself into `oxi models path`",
    )
}

/// Run curl for `url` into `out`. Returns an error that names curl's exit code.
fn run_curl(f: &Fetcher<'_>, url: &str, out: &Path, max_bytes: u64) -> Result<()> {
    let mut cmd = Command::new(f.program);
    cmd.arg("--fail")
        .arg("--location")
        .arg("--proto")
        .arg("=https")
        .arg("--proto-redir")
        .arg("=https")
        .arg("--max-redirs")
        .arg("10")
        .arg("--connect-timeout")
        .arg("30")
        .arg("--retry")
        .arg("2")
        .arg("--max-filesize")
        .arg(max_bytes.to_string())
        .arg("--show-error")
        .arg(if f.progress {
            "--progress-bar"
        } else {
            "--silent"
        })
        .arg("--output")
        .arg(out)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(if f.progress {
            Stdio::inherit()
        } else {
            Stdio::piped()
        });
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(curl_missing(f.program)),
        Err(e) => {
            return Err(OxiError::io(
                format!("cannot run `{}`", f.program.to_string_lossy()),
                e,
            ));
        }
    };
    // Drain stderr on a thread so a chatty curl cannot block on a full pipe.
    let stderr = child.stderr.take().map(|mut s| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = s.read_to_string(&mut text);
            text
        })
    });
    let status = loop {
        if f.cancel.is_cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(OxiError::cancelled());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(OxiError::io("waiting for curl", e)),
        }
    };
    if f.cancel.is_cancelled() {
        return Err(OxiError::cancelled());
    }
    let said = stderr
        .and_then(|h| h.join().ok())
        .map(|t| t.trim().to_string())
        .unwrap_or_default();
    if status.success() {
        return Ok(());
    }
    let code = status
        .code()
        .map_or_else(|| "a signal".to_string(), |c| format!("exit code {c}"));
    let detail = if said.is_empty() {
        String::new()
    } else {
        format!(": {said}")
    };
    Err(OxiError::unsupported(
        "E-MODELS-DOWNLOAD",
        format!("downloading {url} failed (curl {code}){detail}"),
    )
    .with_hint("check the network connection and retry; nothing was written"))
}

/// Make sure `file` is in `dir` with the right size and hash, downloading it
/// with curl when it is not. On any failure no partial file is left behind.
pub fn install_file(f: &Fetcher<'_>, dir: &Path, file: &FileSpec) -> Result<Installed> {
    check_relative(&file.name)?;
    if !file.url.starts_with("https://") {
        return Err(OxiError::internal(format!(
            "model file `{}` has a non-https source",
            file.name
        )));
    }
    fs::create_dir_all(dir)
        .map_err(|e| OxiError::io(format!("cannot create {}", dir.display()), e))?;
    let canon_dir = fs::canonicalize(dir)
        .map_err(|e| OxiError::io(format!("model directory {}", dir.display()), e))?;
    let target = canon_dir.join(&file.name);
    let parent = target
        .parent()
        .ok_or_else(|| OxiError::internal("model file has no parent directory"))?;
    fs::create_dir_all(parent)
        .map_err(|e| OxiError::io(format!("cannot create {}", parent.display()), e))?;
    // A symlinked sub-directory must not carry the write outside.
    let canon_parent = fs::canonicalize(parent)
        .map_err(|e| OxiError::io(format!("model directory {}", parent.display()), e))?;
    if !canon_parent.starts_with(&canon_dir) {
        return Err(OxiError::usage(
            "E-ML-MODEL-PATH",
            format!("`{}` leaves the model directory", parent.display()),
        )
        .with_hint("remove the symbolic link from the model directory"));
    }
    let leaf = target
        .file_name()
        .ok_or_else(|| OxiError::internal("model file has no name"))?;
    let target = canon_parent.join(leaf);
    if let Ok(meta) = fs::symlink_metadata(&target)
        && meta.is_file()
        && hash_state(&target, file.bytes, &file.sha256, f.cancel)? == FileState::Ok
    {
        return Ok(Installed::Present);
    }

    let mut tmp_name = OsString::from(".");
    tmp_name.push(leaf);
    tmp_name.push(format!(".{}.part", std::process::id()));
    let tmp = canon_parent.join(tmp_name);
    let _ = fs::remove_file(&tmp);
    let mut guard = TempGuard(Some(tmp.clone()));

    run_curl(f, &file.url, &tmp, file.bytes)?;
    match hash_state(&tmp, file.bytes, &file.sha256, f.cancel)? {
        FileState::Ok => {}
        FileState::Missing => {
            return Err(OxiError::unsupported(
                "E-MODELS-DOWNLOAD",
                format!(
                    "curl reported success but wrote no file for `{}`",
                    file.name
                ),
            ));
        }
        FileState::Size(got) => {
            return Err(OxiError::corrupt(
                "E-ML-MODEL-SIZE",
                format!(
                    "the server sent {got} bytes for `{}`; the manifest says {}",
                    file.name, file.bytes
                ),
            )
            .with_hint(format!(
                "the download was deleted; the source ({}) may have changed",
                file.url
            )));
        }
        FileState::Hash => {
            return Err(OxiError::corrupt(
                "E-ML-MODEL-HASH",
                format!(
                    "the bytes downloaded for `{}` do not match the manifest SHA-256",
                    file.name
                ),
            )
            .with_hint(format!(
                "the download was deleted; the source ({}) may have changed or been tampered with",
                file.url
            )));
        }
        FileState::Unreadable(why) => {
            return Err(OxiError::internal(format!(
                "cannot read the download of `{}`: {why}",
                file.name
            )));
        }
    }
    if f.cancel.is_cancelled() {
        return Err(OxiError::cancelled());
    }
    fs::rename(&tmp, &target).map_err(|e| {
        OxiError::io(
            format!("cannot move the download to {}", target.display()),
            e,
        )
    })?;
    guard.0 = None;
    Ok(Installed::Downloaded)
}

// ------------------------------------------------------------ licence gate

/// How a restricted licence may be accepted.
pub struct Consent {
    /// `--accept-licence` was given.
    pub flag: bool,
    /// A terminal is attached, so the user can be asked.
    pub interactive: bool,
}

fn licence_notice(m: &ModelSpec) -> String {
    let sources: Vec<&str> = m.files.iter().map(|f| f.url.as_str()).collect();
    format!(
        "{}: the weights are licensed {}, which Oxibench does not bundle or redistribute.\n  source: {}\n  Using them means accepting that licence's terms.",
        m.name,
        m.licence,
        sources.join(", ")
    )
}

/// Decide, before any download, whether every restricted model is accepted.
/// `ask` shows the notice and returns the user's answer.
pub fn gate(
    models: &[&ModelSpec],
    consent: &Consent,
    ask: &mut dyn FnMut(&str) -> Result<bool>,
) -> Result<()> {
    for m in models.iter().filter(|m| !licence_allowed(&m.licence)) {
        if consent.flag {
            continue;
        }
        if consent.interactive {
            if ask(&licence_notice(m))? {
                continue;
            }
            return Err(OxiError::usage(
                "E-MODELS-LICENCE",
                format!("the {} licence of `{}` was not accepted", m.licence, m.name),
            )
            .with_hint("nothing was downloaded"));
        }
        return Err(OxiError::usage(
            "E-MODELS-LICENCE",
            format!(
                "`{}` is licensed {}, which needs explicit acceptance",
                m.name, m.licence
            ),
        )
        .with_hint(format!(
            "read the licence, then add --accept-licence; source: {}",
            m.files
                .iter()
                .map(|f| f.url.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )));
    }
    Ok(())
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

// ------------------------------------------------------------ selection

/// Pick models by name. Unknown names (including anything with a path in it)
/// are a usage error that lists the known names.
pub fn select<'m>(
    all: &'m [ModelSpec],
    names: &[String],
    every: bool,
) -> Result<Vec<&'m ModelSpec>> {
    if every {
        return Ok(all.iter().collect());
    }
    if names.is_empty() {
        return Err(
            OxiError::usage("E-USAGE", "name at least one model, or pass --all")
                .with_hint("run `oxi models list` to see the models"),
        );
    }
    let mut out: Vec<&ModelSpec> = Vec::new();
    for name in names {
        let m = all.iter().find(|m| m.name == *name).ok_or_else(|| {
            OxiError::usage("E-MODELS-UNKNOWN", format!("no model named `{name}`")).with_hint(
                format!(
                    "known models: {}",
                    all.iter()
                        .map(|m| m.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            )
        })?;
        if !out.iter().any(|o| o.name == m.name) {
            out.push(m);
        }
    }
    Ok(out)
}

// ------------------------------------------------------------ output

fn human_size(n: u64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    let n = n as f64;
    if n >= MB {
        format!("{:.1} MB", n / MB)
    } else {
        format!("{:.0} KB", (n / 1024.0).max(1.0))
    }
}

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
    body.insert("files".into(), Json::Array(files));
    body
}

fn states_of(m: &ModelSpec, dir: &Path, cancel: &CancelToken) -> Result<Vec<FileState>> {
    m.files.iter().map(|f| file_state(dir, f, cancel)).collect()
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
        let status = model_status(&states);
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
            text.push_str(&format!(
                "{:<20} {:>9}  {:<14} {}\n",
                m.name,
                human_size(m.bytes()),
                format!("{}{mark}", m.licence),
                status
            ));
        }
    }
    if !out.json {
        if all.iter().any(|m| !licence_allowed(&m.licence)) {
            text.push_str(
                "\n* not a permissive licence: download needs --accept-licence (see MODELS.md)\n",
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
            let mut body = model_json(m, dir, &states, model_status(&states));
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
        let status = model_status(&states);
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

// ------------------------------------------------------------ tests

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi::io::TempDir;

    const ABC_SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<OsString> {
        move |name| {
            pairs
                .iter()
                .find(|(k, _)| *k == name)
                .map(|(_, v)| OsString::from(v))
        }
    }

    fn spec(name: &str, licence: &str, files: Vec<FileSpec>) -> ModelSpec {
        ModelSpec {
            name: name.into(),
            version: "1".into(),
            summary: "test".into(),
            licence: licence.into(),
            files,
        }
    }

    fn abc_file(name: &str) -> FileSpec {
        FileSpec {
            name: name.into(),
            bytes: 3,
            sha256: ABC_SHA.into(),
            url: "https://example.invalid/abc.bin".into(),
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

    #[test]
    fn licence_list_matches_claude_md() {
        for ok in ["MIT", "Apache-2.0", "BSD-3-Clause", "MIT OR Apache-2.0"] {
            assert!(licence_allowed(ok), "{ok}");
        }
        for bad in ["CC-BY-SA-4.0", "GPL-3.0", "OpenRAIL", "", "MITX"] {
            assert!(!licence_allowed(bad), "{bad}");
        }
    }

    #[test]
    fn restricted_licence_needs_the_flag_or_a_yes() {
        let free = spec("free", "MIT", vec![abc_file("a.bin")]);
        let sa = spec("sa", "CC-BY-SA-4.0", vec![abc_file("b.bin")]);
        let mut never = |_: &str| -> Result<bool> { panic!("must not ask") };

        // Permissive models never ask.
        gate(
            &[&free],
            &Consent {
                flag: false,
                interactive: false,
            },
            &mut never,
        )
        .unwrap();
        // Restricted, no terminal, no flag: refused with the licence and source.
        let err = gate(
            &[&free, &sa],
            &Consent {
                flag: false,
                interactive: false,
            },
            &mut never,
        )
        .unwrap_err();
        assert_eq!(err.code, "E-MODELS-LICENCE");
        assert_eq!(err.exit_code(), 2);
        assert!(err.message.contains("CC-BY-SA-4.0"), "{}", err.message);
        assert!(err.hint.as_deref().unwrap().contains("--accept-licence"));
        assert!(err.hint.as_deref().unwrap().contains("example.invalid"));
        // The flag accepts without asking.
        gate(
            &[&sa],
            &Consent {
                flag: true,
                interactive: true,
            },
            &mut never,
        )
        .unwrap();
        // A terminal asks; yes accepts, no refuses.
        let mut asked = Vec::new();
        gate(
            &[&sa],
            &Consent {
                flag: false,
                interactive: true,
            },
            &mut |n: &str| {
                asked.push(n.to_string());
                Ok(true)
            },
        )
        .unwrap();
        assert!(asked[0].contains("CC-BY-SA-4.0") && asked[0].contains("source:"));
        let err = gate(
            &[&sa],
            &Consent {
                flag: false,
                interactive: true,
            },
            &mut |_: &str| Ok(false),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-MODELS-LICENCE");
    }

    #[test]
    fn names_with_paths_are_unknown_models() {
        let all = vec![spec("u2netp", "Apache-2.0", vec![abc_file("a.bin")])];
        for bad in ["../u2netp", "u2netp/../../etc", "/etc/passwd", "U2NETP", ""] {
            let err = select(&all, &[bad.to_string()], false).unwrap_err();
            assert_eq!(err.code, "E-MODELS-UNKNOWN", "{bad}");
            assert!(err.hint.as_deref().unwrap().contains("u2netp"));
        }
        assert_eq!(select(&all, &[], true).unwrap().len(), 1);
        assert_eq!(select(&all, &[], false).unwrap_err().code, "E-USAGE");
        let twice = select(&all, &["u2netp".into(), "u2netp".into()], false).unwrap();
        assert_eq!(twice.len(), 1);
    }

    #[test]
    fn manifest_names_that_climb_out_are_refused_before_curl_runs() {
        let tmp = TempDir::new(None).unwrap();
        let cancel = CancelToken::new();
        // A program that does not exist: reaching curl would give E-MODELS-CURL.
        let f = Fetcher {
            program: OsStr::new("/nonexistent/curl"),
            progress: false,
            cancel: &cancel,
        };
        for bad in [
            "../escape.bin",
            "a/../../b",
            "/abs.bin",
            "c:/x.bin",
            "a\\..\\b",
            "",
        ] {
            let err = install_file(&f, tmp.path(), &abc_file(bad)).unwrap_err();
            assert_eq!(err.code, "E-ML-MODEL-PATH", "{bad}");
        }
        assert!(!tmp.path().parent().unwrap().join("escape.bin").exists());
    }

    #[test]
    fn a_missing_curl_is_a_clear_error() {
        let tmp = TempDir::new(None).unwrap();
        let cancel = CancelToken::new();
        let f = Fetcher {
            program: OsStr::new("/nonexistent/oxi-test-curl"),
            progress: false,
            cancel: &cancel,
        };
        let err = install_file(&f, tmp.path(), &abc_file("m/abc.bin")).unwrap_err();
        assert_eq!(err.code, "E-MODELS-CURL");
        assert!(err.hint.as_deref().unwrap().contains("install curl"));
        assert_eq!(listing(tmp.path()), vec!["m/"]);
    }

    #[test]
    fn present_file_is_not_downloaded_again() {
        let tmp = TempDir::new(None).unwrap();
        fs::create_dir_all(tmp.path().join("m")).unwrap();
        fs::write(tmp.path().join("m/abc.bin"), b"abc").unwrap();
        let cancel = CancelToken::new();
        let f = Fetcher {
            program: OsStr::new("/nonexistent/curl"),
            progress: false,
            cancel: &cancel,
        };
        assert_eq!(
            install_file(&f, tmp.path(), &abc_file("m/abc.bin")).unwrap(),
            Installed::Present
        );
    }

    #[test]
    fn model_status_words() {
        use FileState::*;
        assert_eq!(model_status(&[Ok, Ok]), "installed");
        assert_eq!(model_status(&[Missing, Missing]), "missing");
        assert_eq!(model_status(&[Ok, Missing]), "partial");
        assert_eq!(model_status(&[Ok, Hash]), "invalid");
        assert_eq!(model_status(&[Size(1), Missing]), "invalid");
    }

    /// Relative paths of everything under `dir`, directories with a `/`.
    fn listing(dir: &Path) -> Vec<String> {
        fn walk(base: &Path, dir: &Path, out: &mut Vec<String>) {
            for e in fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                let rel = p
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if p.is_dir() {
                    out.push(format!("{rel}/"));
                    walk(base, &p, out);
                } else {
                    out.push(rel);
                }
            }
        }
        let mut out = Vec::new();
        walk(dir, dir, &mut out);
        out.sort();
        out
    }

    /// A fake `curl`: a shell script that writes `body` to the `--output` path
    /// and exits with `code`. It records its arguments next to itself.
    #[cfg(unix)]
    fn fake_curl(bin: &Path, body: &str, code: i32) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = bin.join("curl");
        let log = bin.join("args.txt");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\nout=\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output ]; then out=$2; fi\n  shift\ndone\nprintf '{body}' > \"$out\"\nexit {code}\n",
            log.display()
        );
        fs::write(&path, script).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn fake_curl_download_is_verified_then_renamed() {
        let bin = TempDir::new(None).unwrap();
        let models = TempDir::new(None).unwrap();
        let curl = fake_curl(bin.path(), "abc", 0);
        let cancel = CancelToken::new();
        let f = Fetcher {
            program: curl.as_os_str(),
            progress: false,
            cancel: &cancel,
        };
        let got = install_file(&f, models.path(), &abc_file("ocr/abc.bin")).unwrap();
        assert_eq!(got, Installed::Downloaded);
        assert_eq!(listing(models.path()), vec!["ocr/", "ocr/abc.bin"]);
        assert_eq!(fs::read(models.path().join("ocr/abc.bin")).unwrap(), b"abc");
        let args = fs::read_to_string(bin.path().join("args.txt")).unwrap();
        let args: Vec<&str> = args.lines().collect();
        for want in ["--fail", "--location", "--proto", "=https", "--proto-redir"] {
            assert!(args.contains(&want), "{want} in {args:?}");
        }
        assert_eq!(args.last(), Some(&"https://example.invalid/abc.bin"));
        // The second run finds it and does not call curl.
        fs::remove_file(bin.path().join("args.txt")).unwrap();
        let again = install_file(&f, models.path(), &abc_file("ocr/abc.bin")).unwrap();
        assert_eq!(again, Installed::Present);
        assert!(!bin.path().join("args.txt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn wrong_bytes_from_the_server_leave_nothing_behind() {
        let bin = TempDir::new(None).unwrap();
        let models = TempDir::new(None).unwrap();
        let cancel = CancelToken::new();
        // Same length, different bytes: the hash check catches it.
        let curl = fake_curl(bin.path(), "abd", 0);
        let f = Fetcher {
            program: curl.as_os_str(),
            progress: false,
            cancel: &cancel,
        };
        let err = install_file(&f, models.path(), &abc_file("m/abc.bin")).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-HASH");
        assert_eq!(err.exit_code(), 4);
        assert_eq!(listing(models.path()), vec!["m/"]);
        // A longer body: the size check catches it.
        let curl = fake_curl(bin.path(), "abcdef", 0);
        let f = Fetcher {
            program: curl.as_os_str(),
            progress: false,
            cancel: &cancel,
        };
        let err = install_file(&f, models.path(), &abc_file("m/abc.bin")).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-SIZE");
        assert_eq!(listing(models.path()), vec!["m/"]);
        // A bad file already in place is replaced only by a verified download.
        fs::write(models.path().join("m/abc.bin"), b"old").unwrap();
        let err = install_file(&f, models.path(), &abc_file("m/abc.bin")).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-SIZE");
        assert_eq!(fs::read(models.path().join("m/abc.bin")).unwrap(), b"old");
        assert_eq!(listing(models.path()), vec!["m/", "m/abc.bin"]);
    }

    #[cfg(unix)]
    #[test]
    fn curl_failure_reports_its_exit_code_and_leaves_nothing() {
        let bin = TempDir::new(None).unwrap();
        let models = TempDir::new(None).unwrap();
        let cancel = CancelToken::new();
        let curl = fake_curl(bin.path(), "partial", 22);
        let f = Fetcher {
            program: curl.as_os_str(),
            progress: false,
            cancel: &cancel,
        };
        let err = install_file(&f, models.path(), &abc_file("abc.bin")).unwrap_err();
        assert_eq!(err.code, "E-MODELS-DOWNLOAD");
        assert!(err.message.contains("exit code 22"), "{}", err.message);
        assert!(listing(models.path()).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_kills_curl_and_removes_the_partial_file() {
        use std::os::unix::fs::PermissionsExt;
        let bin = TempDir::new(None).unwrap();
        let models = TempDir::new(None).unwrap();
        let curl = bin.path().join("curl");
        fs::write(
            &curl,
            "#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output ]; then out=$2; fi\n  shift\ndone\nprintf 'ab' > \"$out\"\nexec sleep 30\n",
        )
        .unwrap();
        fs::set_permissions(&curl, fs::Permissions::from_mode(0o755)).unwrap();
        let cancel = CancelToken::new();
        let stopper = cancel.clone();
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            stopper.cancel();
        });
        let f = Fetcher {
            program: curl.as_os_str(),
            progress: false,
            cancel: &cancel,
        };
        let started = std::time::Instant::now();
        let err = install_file(&f, models.path(), &abc_file("abc.bin")).unwrap_err();
        t.join().unwrap();
        assert_eq!(err.code, "E-CANCELLED");
        assert!(started.elapsed() < Duration::from_secs(10));
        assert!(listing(models.path()).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_subdirectory_cannot_carry_the_write_outside() {
        let models = TempDir::new(None).unwrap();
        let outside = TempDir::new(None).unwrap();
        std::os::unix::fs::symlink(outside.path(), models.path().join("ocr")).unwrap();
        let cancel = CancelToken::new();
        let f = Fetcher {
            program: OsStr::new("/nonexistent/curl"),
            progress: false,
            cancel: &cancel,
        };
        let err = install_file(&f, models.path(), &abc_file("ocr/abc.bin")).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-PATH");
        assert!(listing(outside.path()).is_empty());
    }

    #[test]
    fn verify_states_of_files() {
        let tmp = TempDir::new(None).unwrap();
        let cancel = CancelToken::new();
        let f = abc_file("abc.bin");
        assert_eq!(
            file_state(tmp.path(), &f, &cancel).unwrap(),
            FileState::Missing
        );
        fs::write(tmp.path().join("abc.bin"), b"abd").unwrap();
        assert_eq!(
            file_state(tmp.path(), &f, &cancel).unwrap(),
            FileState::Hash
        );
        fs::write(tmp.path().join("abc.bin"), b"ab").unwrap();
        assert_eq!(
            file_state(tmp.path(), &f, &cancel).unwrap(),
            FileState::Size(2)
        );
        fs::write(tmp.path().join("abc.bin"), b"abc").unwrap();
        assert_eq!(file_state(tmp.path(), &f, &cancel).unwrap(), FileState::Ok);
        assert!(matches!(
            file_state(tmp.path(), &abc_file("../abc.bin"), &cancel).unwrap(),
            FileState::Unreadable(_)
        ));
    }

    // ------------------------------------------------ model_dir injection

    use oxi::{Cost, Ctx, Options, Signature, ToolOptions, Value};

    #[allow(dead_code)]
    #[derive(ToolOptions)]
    struct WithDir {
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
            struct $ty;
            impl Tool for $ty {
                fn id(&self) -> &'static str {
                    $id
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
    tool!(MlOcr, "ml.ocr", WithDir);
    tool!(AppleOcr, "apple.ocr", NoDir);
    tool!(MlCut, "ml.cut", WithDir);

    fn reg() -> Registry {
        let mut r = Registry::new();
        r.add(MlOcr);
        r.add(AppleOcr);
        r.add(MlCut);
        r
    }

    #[test]
    fn default_dir_goes_only_where_the_tool_takes_it() {
        let r = reg();
        let dir = Path::new("/models");
        let mut p = Pipeline::from_filter("ml.ocr | apple.ocr | cut | ocr").unwrap();
        add_model_dir_with(&r, &mut p, dir);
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
        add_model_dir_with(&r, &mut p, Path::new("/models"));
        let first = p.steps.first().unwrap();
        assert_eq!(first.opts.len(), 1);
        assert_eq!(
            first.opts.get("model_dir"),
            Some(&Json::String("/mine".into()))
        );
        let mut opts = Map::new();
        opts.insert("model_dir".into(), Json::String("/x".into()));
        add_model_dir(&MlOcr, &mut opts, Path::new("/models"));
        assert_eq!(opts.get("model_dir"), Some(&Json::String("/x".into())));
        let mut opts = Map::new();
        add_model_dir(&AppleOcr, &mut opts, Path::new("/models"));
        assert!(opts.is_empty());
    }
}
