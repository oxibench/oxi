//! The local ML model manager every shell shares: list, verify, download and
//! delete the weights in the per-user model directory ([`crate::model_dir`]).
//!
//! Family crates never touch the network, so the shell downloads. It does so
//! without a TLS stack of its own: it runs the system `curl` with fixed
//! arguments (no shell), into a temporary file next to the target, checks the
//! size and SHA-256 from the manifest, then renames it into place.
//!
//! The manifest itself comes from the caller (`oxi_ml::manifest()` converted
//! into [`ModelSpec`]s), so this crate does not depend on any family crate.

use crate::model_dir::model_dir;
use oxi_core::{CancelToken, OxiError, Result};
use sha2::{Digest, Sha256};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

// ------------------------------------------------------------ manifest view

/// One file of a model, as the downloader needs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileSpec {
    /// Path relative to the model directory, with `/` separators.
    pub name: String,
    /// Exact size in bytes.
    pub bytes: u64,
    /// Lowercase hex SHA-256 of the bytes.
    pub sha256: String,
    /// `https://` source.
    pub url: String,
}

/// One model of the manifest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelSpec {
    /// Stable id, such as `whisper-tiny`.
    pub name: String,
    /// Upstream release or checkpoint.
    pub version: String,
    /// What the weights are for.
    pub summary: String,
    /// SPDX licence id of the weights.
    pub licence: String,
    /// The files, in manifest order.
    pub files: Vec<FileSpec>,
    /// A tool in this build runs these weights (not `E-ML-NOT-IMPLEMENTED`).
    pub runnable: bool,
}

impl ModelSpec {
    /// Total size of every file.
    pub fn bytes(&self) -> u64 {
        self.files
            .iter()
            .fold(0u64, |a, f| a.saturating_add(f.bytes))
    }

    /// The licence is not on [`ALLOWED_LICENCES`], so a download needs an
    /// explicit yes from the user.
    pub fn needs_consent(&self) -> bool {
        !licence_allowed(&self.licence)
    }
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

/// The model directory, or `E-MODELS-DIR` when no home directory is set.
pub fn require_model_dir() -> Result<(PathBuf, &'static str)> {
    model_dir().ok_or_else(|| {
        OxiError::usage(
            "E-MODELS-DIR",
            "cannot tell where to keep models: no home directory is set",
        )
        .with_hint("set OXI_MODEL_DIR to a directory")
    })
}

// ------------------------------------------------------------ file checks

/// What is on disk for one manifest file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileState {
    /// Right size and hash.
    Ok,
    /// Not there.
    Missing,
    /// Wrong size (the size found).
    Size(u64),
    /// Right size, wrong SHA-256.
    Hash,
    /// Could not be read, or is not a plain file inside the directory.
    Unreadable(String),
}

impl FileState {
    /// One word for listings and JSON.
    pub fn word(&self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Missing => "missing",
            Self::Size(_) => "size",
            Self::Hash => "hash",
            Self::Unreadable(_) => "unreadable",
        }
    }
}

/// A model's state, from the states of its files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelStatus {
    /// Every file is present and valid.
    Installed,
    /// No file is present.
    Missing,
    /// Some files are valid, the others missing.
    Partial,
    /// At least one file has the wrong size or hash, or cannot be read.
    Invalid,
}

impl ModelStatus {
    /// `installed`, `missing`, `partial` or `invalid`.
    pub fn word(self) -> &'static str {
        match self {
            Self::Installed => "installed",
            Self::Missing => "missing",
            Self::Partial => "partial",
            Self::Invalid => "invalid",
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

/// The state of every file of `m` in `dir`, in manifest order.
pub fn states_of(m: &ModelSpec, dir: &Path, cancel: &CancelToken) -> Result<Vec<FileState>> {
    m.files.iter().map(|f| file_state(dir, f, cancel)).collect()
}

/// The model's status, from the file states.
pub fn model_status(states: &[FileState]) -> ModelStatus {
    if states.iter().all(|s| *s == FileState::Ok) {
        ModelStatus::Installed
    } else if states.iter().all(|s| *s == FileState::Missing) {
        ModelStatus::Missing
    } else if states
        .iter()
        .all(|s| matches!(s, FileState::Ok | FileState::Missing))
    {
        ModelStatus::Partial
    } else {
        ModelStatus::Invalid
    }
}

/// Hash every file of `m` in `dir` and fold the result into one status.
pub fn status_of(m: &ModelSpec, dir: &Path, cancel: &CancelToken) -> Result<ModelStatus> {
    Ok(model_status(&states_of(m, dir, cancel)?))
}

// ------------------------------------------------------------ downloading

/// How to run curl.
pub struct Fetcher<'a> {
    /// Program to run: `curl` (found on PATH), or a path in tests.
    pub program: &'a OsStr,
    /// Let curl draw its progress bar on stderr (a terminal only).
    pub progress: bool,
    /// Stops the download: curl is killed and the partial file deleted.
    pub cancel: &'a CancelToken,
    /// Called about every 50 ms with the bytes of the current file written
    /// so far. For windowed shells, which cannot show curl's own bar.
    pub on_bytes: Option<&'a (dyn Fn(u64) + Sync)>,
}

impl<'a> Fetcher<'a> {
    /// A quiet fetcher running `program`, with no progress callback.
    pub fn new(program: &'a OsStr, cancel: &'a CancelToken) -> Self {
        Self {
            program,
            progress: false,
            cancel,
            on_bytes: None,
        }
    }
}

/// What [`install_file`] or [`install_model`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Installed {
    /// Files with the right size and hash were already there.
    Present,
    /// At least one file was downloaded and verified.
    Downloaded,
}

/// Temporary downloads in flight, so a second Ctrl-C (which exits at once,
/// without unwinding to [`TempGuard`]) can still delete them.
static IN_FLIGHT: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn in_flight() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
    IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Delete every temporary download still in flight. A Ctrl-C handler calls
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

/// Run curl for `url`, writing to `out` through curl's stdout so curl never
/// opens a path itself (a link planted at the temp path cannot redirect the
/// write). Returns an error that names curl's exit code.
fn run_curl(f: &Fetcher<'_>, url: &str, out: &fs::File, max_bytes: u64) -> Result<()> {
    let sink = out
        .try_clone()
        .map_err(|e| OxiError::io("cannot hand the download file to curl", e))?;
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
        // Give up on a stalled transfer: under 1 KB/s for two minutes.
        .arg("--speed-limit")
        .arg("1024")
        .arg("--speed-time")
        .arg("120")
        .arg("--show-error")
        .arg(if f.progress {
            "--progress-bar"
        } else {
            "--silent"
        })
        .arg("--output")
        .arg("-")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::from(sink))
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
        let written = out.metadata().map(|m| m.len()).unwrap_or(0);
        if let Some(report) = f.on_bytes {
            report(written);
        }
        // Older curl (before 8.4) skips `--max-filesize` when the server
        // sends no length or a false one: enforce the cap here too.
        if written > max_bytes {
            let _ = child.kill();
            let _ = child.wait();
            return Err(OxiError::corrupt(
                "E-ML-MODEL-SIZE",
                format!("the server sent more than the expected {max_bytes} bytes for {url}"),
            )
            .with_hint("the download was deleted; the source may have changed"));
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
    // Only a file this process creates is written: `create_new` refuses an
    // existing path, a symbolic link included.
    if fs::symlink_metadata(&tmp).is_ok() {
        let _ = fs::remove_file(&tmp);
    }
    let out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| OxiError::io(format!("cannot create {}", tmp.display()), e))?;
    let mut guard = TempGuard::new(tmp.clone());

    run_curl(f, &file.url, &out, file.bytes)?;
    drop(out);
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

/// Install every file of `m` into `dir` ([`install_file`] for each), calling
/// `on_progress(done, total)` in bytes across the whole model. The licence
/// gate is the caller's job ([`gate`] or [`ModelSpec::needs_consent`]).
pub fn install_model(
    f: &Fetcher<'_>,
    dir: &Path,
    m: &ModelSpec,
    on_progress: &(dyn Fn(u64, u64) + Sync),
) -> Result<Installed> {
    let total = m.bytes();
    let mut offset = 0u64;
    let mut any = false;
    on_progress(0, total);
    for file in &m.files {
        let base = offset;
        let cap = file.bytes;
        let report = move |n: u64| on_progress(base.saturating_add(n.min(cap)), total);
        let per_file = Fetcher {
            program: f.program,
            progress: f.progress,
            cancel: f.cancel,
            on_bytes: Some(&report),
        };
        any |= install_file(&per_file, dir, file)? == Installed::Downloaded;
        offset = offset.saturating_add(file.bytes);
        on_progress(offset, total);
    }
    Ok(if any {
        Installed::Downloaded
    } else {
        Installed::Present
    })
}

/// Delete the files of `m` from `dir`, then any sub-directories they leave
/// empty. Links are removed, never followed; names that would leave `dir`
/// are skipped. Returns how many files were deleted.
pub fn remove_model(dir: &Path, m: &ModelSpec) -> Result<usize> {
    let Ok(canon_dir) = fs::canonicalize(dir) else {
        return Ok(0); // no directory, nothing installed
    };
    let mut removed = 0usize;
    for file in &m.files {
        if check_relative(&file.name).is_err() {
            continue;
        }
        let path = canon_dir.join(&file.name);
        let Some(parent) = path.parent() else {
            continue;
        };
        let Ok(canon_parent) = fs::canonicalize(parent) else {
            continue;
        };
        if !canon_parent.starts_with(&canon_dir) {
            continue;
        }
        let Some(leaf) = path.file_name() else {
            continue;
        };
        let target = canon_parent.join(leaf);
        let Ok(meta) = fs::symlink_metadata(&target) else {
            continue;
        };
        if meta.is_dir() {
            continue;
        }
        fs::remove_file(&target)
            .map_err(|e| OxiError::io(format!("cannot delete {}", target.display()), e))?;
        removed = removed.saturating_add(1);
        // Remove now-empty parents up to (not including) the model directory.
        let mut up = canon_parent;
        while up != canon_dir && up.starts_with(&canon_dir) {
            if fs::remove_dir(&up).is_err() {
                break;
            }
            let Some(next) = up.parent() else {
                break;
            };
            up = next.to_path_buf();
        }
    }
    Ok(removed)
}

// ------------------------------------------------------------ licence gate

/// How a restricted licence may be accepted.
pub struct Consent {
    /// `--accept-licence` was given, or the user confirmed in a window.
    pub flag: bool,
    /// A terminal is attached, so the user can be asked.
    pub interactive: bool,
}

/// The notice shown before a restricted-licence download: the licence, the
/// sources and what accepting means.
pub fn licence_notice(m: &ModelSpec) -> String {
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

/// `12.3 MB` or `40 KB`.
pub fn human_size(n: u64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    let n = n as f64;
    if n >= MB {
        format!("{:.1} MB", n / MB)
    } else {
        format!("{:.0} KB", (n / 1024.0).max(1.0))
    }
}

// ------------------------------------------------------------ tests

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests;
