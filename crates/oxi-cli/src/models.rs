//! `oxi models`: list, download and verify the local ML weights, and the
//! per-user model directory every `ml.*` tool gets as `model_dir`.
//!
//! Family crates never touch the network, so the shell downloads. It does so
//! without a TLS stack of its own: it runs the system `curl` with fixed
//! arguments (no shell), into a temporary file next to the target, checks the
//! size and SHA-256 from the compiled manifest, then renames it into place.

use oxi::{CancelToken, OxiError, Pipeline, Registry, Result};
use serde_json::{Map, Value as Json};
use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{IsTerminal, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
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
    /// A tool in this build runs these weights (not `E-ML-NOT-IMPLEMENTED`).
    pub runnable: bool,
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
            runnable: m.runnable,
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

// The path rules and the `model_dir` injection are shared with the MCP
// server: one source file, `crates/oxi-mcp/src/model_dir.rs`.
#[path = "../../oxi-mcp/src/model_dir.rs"]
mod shared;
pub use shared::{add_model_dir, check_experimental_engines, model_dir};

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

/// Every step of `pipeline` whose tool takes `model_dir` and has none gets the
/// default directory. See [`shared::add_model_dir_to_pipeline`].
pub fn add_model_dir_to_pipeline(reg: &Registry, pipeline: &mut Pipeline) {
    let Some((dir, _)) = model_dir() else {
        return;
    };
    shared::add_model_dir_to_pipeline(reg, pipeline, &dir);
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

/// Temporary downloads in flight, so a second Ctrl-C (which exits at once,
/// without unwinding to [`TempGuard`]) can still delete them.
static IN_FLIGHT: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn in_flight() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
    IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Delete every temporary download still in flight. The Ctrl-C handler calls
/// this before it exits the process.
pub fn remove_partial_downloads() {
    remove_partial_downloads_where(|_| true);
}

fn remove_partial_downloads_where(pick: impl Fn(&Path) -> bool) {
    in_flight().retain(|p| {
        if pick(p) {
            let _ = fs::remove_file(p);
            false
        } else {
            true
        }
    });
}

/// Deletes the temporary download unless it was renamed into place.
struct TempGuard(Option<PathBuf>);

impl TempGuard {
    fn new(path: PathBuf) -> Self {
        in_flight().push(path.clone());
        Self(Some(path))
    }

    /// The download was renamed into place: nothing to delete.
    fn keep(&mut self) {
        if let Some(p) = self.0.take() {
            in_flight().retain(|q| *q != p);
        }
    }
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_file(&p);
            in_flight().retain(|q| *q != p);
        }
    }
}

/// A `.part` file that has not been written to for this long belongs to a
/// download that was killed (curl touches the file as it writes).
const STALE_PART: Duration = Duration::from_secs(10 * 60);

/// Delete `.<leaf>.<pid>.part` files in `dir` left by killed downloads: ones
/// from this process, and others not modified for [`STALE_PART`].
fn remove_stale_parts(dir: &Path, leaf: &OsStr) {
    let Some(leaf) = leaf.to_str() else {
        return;
    };
    let prefix = format!(".{leaf}.");
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let own = format!("{prefix}{}.part", std::process::id());
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let Some(pid) = name
            .strip_prefix(&prefix)
            .and_then(|rest| rest.strip_suffix(".part"))
        else {
            continue;
        };
        if pid.is_empty() || !pid.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        // Never follow a link or touch a directory: plain files only.
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let stale = meta
            .modified()
            .ok()
            .and_then(|m| m.elapsed().ok())
            .is_some_and(|age| age >= STALE_PART);
        if name == own || stale {
            let _ = fs::remove_file(entry.path());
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
    remove_stale_parts(&canon_parent, leaf);
    let mut guard = TempGuard::new(tmp.clone());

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
    guard.keep();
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
/// are a usage error that lists the known names. `every` picks the runnable
/// models; the others (tools that return `E-ML-NOT-IMPLEMENTED`) need a name.
pub fn select<'m>(
    all: &'m [ModelSpec],
    names: &[String],
    every: bool,
) -> Result<Vec<&'m ModelSpec>> {
    if names.is_empty() && !every {
        return Err(
            OxiError::usage("E-USAGE", "name at least one model, or pass --all")
                .with_hint("run `oxi models list` to see the models"),
        );
    }
    // Weights no tool runs yet come with --all only when also named.
    let mut out: Vec<&ModelSpec> = if every {
        all.iter().filter(|m| m.runnable).collect()
    } else {
        Vec::new()
    };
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
    body.insert("runnable".into(), m.runnable.into());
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

    fn spec(name: &str, licence: &str, files: Vec<FileSpec>) -> ModelSpec {
        ModelSpec {
            name: name.into(),
            version: "1".into(),
            summary: "test".into(),
            licence: licence.into(),
            files,
            runnable: true,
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
    fn all_skips_models_no_tool_runs_unless_named() {
        let mut later = spec("realesrgan-x2plus", "BSD-3-Clause", vec![abc_file("w.bin")]);
        later.runnable = false;
        let all = vec![spec("u2netp", "Apache-2.0", vec![abc_file("a.bin")]), later];
        let names = |v: Vec<&ModelSpec>| v.iter().map(|m| m.name.clone()).collect::<Vec<_>>();
        assert_eq!(names(select(&all, &[], true).unwrap()), ["u2netp"]);
        assert_eq!(
            names(select(&all, &["realesrgan-x2plus".into()], true).unwrap()),
            ["u2netp", "realesrgan-x2plus"]
        );
        assert_eq!(
            names(select(&all, &["realesrgan-x2plus".into()], false).unwrap()),
            ["realesrgan-x2plus"]
        );
    }

    #[cfg(any(feature = "ml", feature = "full"))]
    #[test]
    fn the_compiled_manifest_marks_unimplemented_models() {
        let all = manifest().unwrap();
        let skipped: Vec<&str> = all
            .iter()
            .filter(|m| !m.runnable)
            .map(|m| m.name.as_str())
            .collect();
        for name in ["realesrgan-x2plus", "realesrgan-x4plus"] {
            assert!(skipped.contains(&name), "{name}: {skipped:?}");
        }
        let picked = select(&all, &[], true).unwrap();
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

    /// The second Ctrl-C exits without unwinding; the handler's cleanup must
    /// still find and delete the half-written file while curl is running.
    #[cfg(unix)]
    #[test]
    fn second_ctrl_c_cleanup_deletes_the_file_in_flight() {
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
        let dir = fs::canonicalize(models.path()).unwrap();
        let worker = {
            let cancel = cancel.clone();
            let dir = dir.clone();
            std::thread::spawn(move || {
                let f = Fetcher {
                    program: curl.as_os_str(),
                    progress: false,
                    cancel: &cancel,
                };
                install_file(&f, &dir, &abc_file("abc.bin"))
            })
        };
        let started = std::time::Instant::now();
        while listing(&dir).is_empty() {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "no .part file appeared"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        // What the Ctrl-C handler runs (limited to this test's directory).
        remove_partial_downloads_where(|p| p.starts_with(&dir));
        assert!(listing(&dir).is_empty(), "{:?}", listing(&dir));
        cancel.cancel();
        assert_eq!(worker.join().unwrap().unwrap_err().code, "E-CANCELLED");
    }

    #[cfg(unix)]
    #[test]
    fn stale_part_files_from_killed_downloads_are_removed() {
        let bin = TempDir::new(None).unwrap();
        let models = TempDir::new(None).unwrap();
        let dir = fs::canonicalize(models.path()).unwrap();
        let old = dir.join(".abc.bin.4242.part");
        let fresh = dir.join(".abc.bin.4343.part");
        let other = dir.join(".other.bin.4242.part");
        for p in [&old, &fresh, &other] {
            fs::write(p, b"ab").unwrap();
        }
        let long_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
        for p in [&old, &other] {
            fs::File::options()
                .write(true)
                .open(p)
                .unwrap()
                .set_modified(long_ago)
                .unwrap();
        }
        let curl = fake_curl(bin.path(), "abc", 0);
        let cancel = CancelToken::new();
        let f = Fetcher {
            program: curl.as_os_str(),
            progress: false,
            cancel: &cancel,
        };
        assert_eq!(
            install_file(&f, &dir, &abc_file("abc.bin")).unwrap(),
            Installed::Downloaded
        );
        assert!(!old.exists(), "a stale part of the same file is removed");
        assert!(
            fresh.exists(),
            "a part another download may be writing stays"
        );
        assert!(other.exists(), "parts of other files are left alone");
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
