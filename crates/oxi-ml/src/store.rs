//! Read a model file from `model_dir`, or from the in-memory model store,
//! after a size and SHA-256 check.
//!
//! This is the one place in the crate that touches the file system. The
//! in-memory store ([`install_model`]) is for hosts without one (WebAssembly):
//! the host hands the bytes of each model file over under its relative name,
//! and a tool run without `model_dir` reads from it with the same path rules,
//! size limit and, for manifest files, size and SHA-256 checks.

use crate::error::missing_file;
use crate::manifest::Model;
use oxi_core::{Ctx, OxiError, Result};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

/// A file to load. Tests build these; the manifest converts into them.
pub(crate) struct FileSpec<'a> {
    /// Manifest model the file belongs to, for the missing-file hint.
    pub model: &'a str,
    pub name: &'a str,
    pub bytes: u64,
    pub sha256: &'a str,
    pub url: &'a str,
}

/// Verify every file of `model`. Bytes are hashed and dropped.
pub(crate) fn require_model(
    ctx: &Ctx,
    tool: &str,
    dir: Option<&Path>,
    model: &'static Model,
) -> Result<()> {
    if model.files.is_empty() {
        return Err(OxiError::internal(format!(
            "model `{}` has no files",
            model.name
        )));
    }
    for spec in model.spec() {
        let _bytes = read_manifest(ctx, tool, dir, &spec)?;
    }
    Ok(())
}

/// Read and check manifest file `file`: from `dir` when it is set, else from
/// the in-memory store. Absent from both is `E-ML-MODEL-MISSING`.
pub(crate) fn read_manifest(
    ctx: &Ctx,
    tool: &str,
    dir: Option<&Path>,
    file: &FileSpec<'_>,
) -> Result<Vec<u8>> {
    match dir {
        Some(dir) => read_verified(ctx, dir, file),
        None => read_verified_memory(ctx, file)?.ok_or_else(|| {
            crate::error::missing_dir(tool, file.model, file.name, file.bytes, file.url)
        }),
    }
}

/// Read a user-supplied model `name` with no manifest hash: jailed inside
/// `dir` when it is set, else from the in-memory store. `missing` builds the
/// error for a name absent from the store.
pub(crate) fn read_user(
    ctx: &Ctx,
    dir: Option<&Path>,
    name: &str,
    missing: &dyn Fn() -> OxiError,
) -> Result<Vec<u8>> {
    match dir {
        Some(dir) => read_jailed(ctx, dir, name),
        None => read_memory(ctx, name)?.ok_or_else(missing),
    }
}

/// True when `name` is a usable file in `dir`, or in the in-memory store when
/// `dir` is not set.
pub(crate) fn exists(dir: Option<&Path>, name: &str) -> bool {
    match dir {
        Some(dir) => exists_jailed(dir, name),
        None => normalized(name).is_ok_and(|key| memory().contains_key(&key)),
    }
}

/// Read `file` from `dir` if the relative name stays inside `dir` and the
/// bytes match `file.sha256`.
pub(crate) fn read_verified(ctx: &Ctx, dir: &Path, file: &FileSpec<'_>) -> Result<Vec<u8>> {
    let expected = precheck(ctx, file)?;

    let missing = || missing_file(dir, file.model, file.name, file.bytes, file.url);
    let (mut handle, canon_file, len) = open_jailed(dir, file.name, &missing)?;
    if len != file.bytes {
        return Err(size_mismatch(file.name, len, file.bytes));
    }

    let cap = usize::try_from(file.bytes).map_err(|_| {
        OxiError::limit("input", "model file does not fit in memory")
            .with_hint("raise --limit-input, or use a smaller model")
    })?;
    let mut got = Vec::new();
    got.try_reserve(cap).map_err(|_| {
        OxiError::limit("input", "model file does not fit in memory")
            .with_hint("raise --limit-input, or use a smaller model")
    })?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65_536];
    let mut read_n = 0u64;
    loop {
        ctx.check_cancelled()?;
        let n = handle
            .read(&mut buf)
            .map_err(|err| OxiError::io(format!("model file {}", canon_file.display()), err))?;
        if n == 0 {
            break;
        }
        read_n = read_n.saturating_add(n as u64);
        if read_n > file.bytes {
            return Err(size_mismatch(file.name, read_n, file.bytes));
        }
        hasher.update(&buf[..n]);
        got.extend_from_slice(&buf[..n]);
        ctx.progress(read_n, file.bytes, "byte");
    }
    if read_n != file.bytes {
        return Err(size_mismatch(file.name, read_n, file.bytes));
    }
    let digest = hasher.finalize();
    if !digest_eq(digest.as_slice(), &expected) {
        return Err(hash_mismatch(file.name));
    }
    Ok(got)
}

/// The checks that come before any byte is read: a relative name, a declared
/// size within `ctx.limits`, and a well-formed manifest SHA-256 (returned).
fn precheck(ctx: &Ctx, file: &FileSpec<'_>) -> Result<[u8; 32]> {
    ctx.check_cancelled()?;
    check_relative(file.name)?;
    if file.bytes == 0 {
        return Err(OxiError::corrupt(
            "E-ML-MODEL-SIZE",
            format!("model file `{}` declares a size of 0", file.name),
        ));
    }
    ctx.limits.check_input(file.bytes)?;
    decode_sha256(file.sha256).ok_or_else(|| {
        OxiError::internal(format!(
            "model file `{}` has a SHA-256 that is not 64 hex digits",
            file.name
        ))
    })
}

fn hash_mismatch(name: &str) -> OxiError {
    OxiError::corrupt(
        "E-ML-MODEL-HASH",
        format!("model file `{name}` does not match its manifest SHA-256"),
    )
    .with_hint("replace it with the exact file listed in MODELS.md")
}

/// Read a user-supplied model file `name` from `dir` with no manifest hash.
///
/// The same jail applies as for manifest files: a relative name with no `..`,
/// no absolute path, and no symlink whose target leaves `dir`. The size on
/// disk is checked against `ctx.limits` before any byte is read.
pub(crate) fn read_jailed(ctx: &Ctx, dir: &Path, name: &str) -> Result<Vec<u8>> {
    ctx.check_cancelled()?;
    check_relative(name)?;
    let missing = || {
        OxiError::usage(
            "E-ML-MODEL-MISSING",
            format!("model file `{name}` is not in `{}`", dir.display()),
        )
        .with_hint(format!(
            "place `{name}` in `{}`, or pass a path relative to model_dir",
            dir.display()
        ))
    };
    let (mut handle, canon_file, len) = open_jailed(dir, name, &missing)?;
    if len == 0 {
        return Err(OxiError::corrupt(
            "E-ML-MODEL-SIZE",
            format!("model file `{name}` is empty"),
        ));
    }
    ctx.limits.check_input(len)?;
    let cap = usize::try_from(len).map_err(|_| {
        OxiError::limit("input", "model file does not fit in memory")
            .with_hint("raise --limit-input, or use a smaller model")
    })?;
    let mut got = Vec::new();
    got.try_reserve(cap).map_err(|_| {
        OxiError::limit("input", "model file does not fit in memory")
            .with_hint("raise --limit-input, or use a smaller model")
    })?;
    let mut buf = [0u8; 65_536];
    let mut read_n = 0u64;
    loop {
        ctx.check_cancelled()?;
        let n = handle
            .read(&mut buf)
            .map_err(|err| OxiError::io(format!("model file {}", canon_file.display()), err))?;
        if n == 0 {
            break;
        }
        read_n = read_n.saturating_add(n as u64);
        // The file grew after it was measured: refuse rather than read past the limit.
        if read_n > len {
            return Err(OxiError::corrupt(
                "E-ML-MODEL-SIZE",
                format!("model file `{name}` changed size while it was read"),
            ));
        }
        let chunk = buf
            .get(..n)
            .ok_or_else(|| OxiError::internal("read returned more bytes than the buffer holds"))?;
        got.extend_from_slice(chunk);
        ctx.progress(read_n, len, "byte");
    }
    if read_n != len {
        return Err(OxiError::corrupt(
            "E-ML-MODEL-SIZE",
            format!("model file `{name}` changed size while it was read"),
        ));
    }
    Ok(got)
}

/// True when `name` is a regular file inside `dir` (after the same jail as
/// [`read_jailed`]). Errors and escapes count as absent.
pub(crate) fn exists_jailed(dir: &Path, name: &str) -> bool {
    if check_relative(name).is_err() {
        return false;
    }
    let missing = || OxiError::usage("E-ML-MODEL-MISSING", "absent");
    open_jailed(dir, name, &missing).is_ok()
}

/// Open flags for model files. `O_NOFOLLOW` refuses a symlink swapped in
/// after the jail check; `O_NONBLOCK` keeps a FIFO swapped in from blocking
/// the open. The handle's own metadata then has to say "regular file".
#[cfg(unix)]
fn open_options() -> fs::OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    let mut opts = fs::OpenOptions::new();
    opts.read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    opts
}

#[cfg(not(unix))]
fn open_options() -> fs::OpenOptions {
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    opts
}

/// Jail-check `dir/name`, open it, then check the opened handle (not the
/// path) is a regular file. Returns the handle, its canonical path and length.
fn open_jailed(
    dir: &Path,
    name: &str,
    missing: &dyn Fn() -> OxiError,
) -> Result<(File, PathBuf, u64)> {
    let canon_file = resolve_jailed(dir, name, missing)?;
    let handle = open_options().open(&canon_file).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            missing()
        } else {
            // ELOOP from O_NOFOLLOW lands here: the file became a symlink.
            OxiError::io(format!("model file {}", canon_file.display()), err)
        }
    })?;
    let meta = handle
        .metadata()
        .map_err(|err| OxiError::io(format!("model file {}", canon_file.display()), err))?;
    if !meta.is_file() {
        return Err(not_regular(name));
    }
    Ok((handle, canon_file, meta.len()))
}

fn not_regular(name: &str) -> OxiError {
    OxiError::usage(
        "E-ML-MODEL-PATH",
        format!("model file `{name}` is not a regular file"),
    )
    .with_hint("model files are regular files inside model_dir")
}

/// Canonicalise `dir/name` and refuse it when it leaves `dir`. Whether it is
/// a regular file is checked on the opened handle by [`open_jailed`].
fn resolve_jailed(dir: &Path, name: &str, missing: &dyn Fn() -> OxiError) -> Result<PathBuf> {
    match fs::metadata(dir) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => {
            return Err(OxiError::usage(
                "E-ML-MODEL-PATH",
                format!("model directory `{}` is not a directory", dir.display()),
            )
            .with_hint("pass a directory as model_dir"));
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(missing());
        }
        Err(err) => {
            return Err(OxiError::io(
                format!("model directory {}", dir.display()),
                err,
            ));
        }
    }

    let canon_dir = fs::canonicalize(dir).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            missing()
        } else {
            OxiError::io(format!("model directory {}", dir.display()), err)
        }
    })?;
    let candidate = dir.join(name);
    let canon_file = match fs::canonicalize(&candidate) {
        Ok(path) => path,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(missing());
        }
        Err(err) => {
            return Err(OxiError::io(
                format!("model file {}", candidate.display()),
                err,
            ));
        }
    };
    if !canon_file.starts_with(&canon_dir) {
        return Err(escaped(name));
    }
    Ok(canon_file)
}

fn check_relative(name: &str) -> Result<()> {
    if name.is_empty() || name.contains('\0') || name.contains('\\') || name.contains(':') {
        return Err(escaped(name));
    }
    let path = Path::new(name);
    if path.is_absolute() {
        return Err(escaped(name));
    }
    for component in path.components() {
        match component {
            Component::Normal(part) if !part.is_empty() && part != ".." => {}
            Component::CurDir => {}
            _ => return Err(escaped(name)),
        }
    }
    Ok(())
}

fn escaped(name: &str) -> OxiError {
    OxiError::usage(
        "E-ML-MODEL-PATH",
        format!("model file `{name}` escapes the model directory"),
    )
    .with_hint("model paths are relative names inside model_dir, with no `..`")
}

fn size_mismatch(name: &str, got: u64, expected: u64) -> OxiError {
    OxiError::corrupt(
        "E-ML-MODEL-SIZE",
        format!("model file `{name}` is {got} bytes; the manifest says {expected}"),
    )
    .with_hint("replace it with the exact file listed in MODELS.md")
}

fn decode_sha256(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, slot) in out.iter_mut().enumerate() {
        let start = i.saturating_mul(2);
        let end = start.saturating_add(2);
        let digits = hex.get(start..end)?;
        *slot = u8::from_str_radix(digits, 16).ok()?;
    }
    Some(out)
}

fn digest_eq(got: &[u8], expected: &[u8; 32]) -> bool {
    if got.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in got.iter().zip(expected.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// Why a manifest file is or is not usable. `ml.models` reports this.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileState {
    pub present: bool,
    pub valid: bool,
    pub reason: &'static str,
}

pub(crate) fn inspect_file(
    ctx: &Ctx,
    dir: Option<&Path>,
    file: &FileSpec<'_>,
) -> Result<FileState> {
    let read = match dir {
        Some(dir) => read_verified(ctx, dir, file).map(Some),
        None => verify_memory(ctx, file).map(|found| found.map(|_| Vec::new())),
    };
    match read {
        Ok(None) => Ok(FileState {
            present: false,
            valid: false,
            reason: "missing",
        }),
        Ok(Some(_)) => Ok(FileState {
            present: true,
            valid: true,
            reason: "ok",
        }),
        Err(err) if err.code == "E-CANCELLED" => Err(err),
        Err(err) => Ok(state_from_error(&err)),
    }
}

fn state_from_error(err: &OxiError) -> FileState {
    let (present, reason) = match err.code.as_str() {
        "E-ML-MODEL-MISSING" => (false, "missing"),
        "E-ML-MODEL-HASH" => (true, "hash"),
        "E-ML-MODEL-SIZE" => (true, "size"),
        "E-ML-MODEL-PATH" => (false, "path"),
        "E-LIMIT-INPUT" => (true, "limit"),
        _ => (false, "io"),
    };
    FileState {
        present,
        valid: false,
        reason,
    }
}

// ---------------------------------------------------------------------------
// In-memory model store
// ---------------------------------------------------------------------------

/// Largest file [`install_model`] accepts. Each run also applies
/// `ctx.limits` (`check_input`) before it uses a file.
const MAX_INSTALL_BYTES: u64 = 2 << 30;

/// One installed file. The bytes never change after installation, so their
/// SHA-256 is computed once, at install time.
struct MemFile {
    bytes: Arc<Vec<u8>>,
    sha256: [u8; 32],
}

/// Installed files by normalised relative name. A `BTreeMap`, so listings
/// come out sorted (deterministic).
fn memory() -> MutexGuard<'static, BTreeMap<String, MemFile>> {
    static MEMORY: OnceLock<Mutex<BTreeMap<String, MemFile>>> = OnceLock::new();
    let lock = MEMORY.get_or_init(|| Mutex::new(BTreeMap::new()));
    // The map holds no invariant a panic could break halfway.
    lock.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The store key for `name`: path rules of [`check_relative`], `.` segments
/// dropped, `/` separators.
fn normalized(name: &str) -> Result<String> {
    check_relative(name)?;
    let parts: Vec<&str> = name
        .split('/')
        .filter(|p| !p.is_empty() && *p != ".")
        .collect();
    if parts.is_empty() {
        return Err(escaped(name));
    }
    Ok(parts.join("/"))
}

/// What [`install_model`] found out about a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledModel {
    /// Normalised relative name the file is stored under.
    pub path: String,
    /// Size in bytes.
    pub bytes: u64,
    /// SHA-256 of the bytes, lowercase hex.
    pub sha256: String,
    /// Manifest model this name belongs to (`MODELS.md`), if any.
    pub model: Option<&'static str>,
    /// For a manifest file: whether size and SHA-256 match the manifest. A
    /// file that does not match stays installed (it can still serve as a
    /// user-supplied model under its name) but a tool that needs the
    /// manifest file refuses it with `E-ML-MODEL-HASH` or `E-ML-MODEL-SIZE`.
    pub valid: Option<bool>,
}

/// Install model file `path` (relative, such as `matting/u2netp.onnx`, the
/// names of `MODELS.md`) in this process's in-memory model store, replacing
/// any file of that name. Tools run without `model_dir` read model files from
/// this store, with the same path rules, input limit and manifest checks as
/// files in `model_dir`. For hosts without a file system (WebAssembly).
///
/// `E-ML-MODEL-PATH` for an absolute name or one with `..`, `E-ML-MODEL-SIZE`
/// for no bytes, `E-LIMIT-INPUT` above 2 GiB.
pub fn install_model(path: &str, bytes: Vec<u8>) -> Result<InstalledModel> {
    let key = normalized(path)?;
    if bytes.is_empty() {
        return Err(OxiError::corrupt(
            "E-ML-MODEL-SIZE",
            format!("model file `{key}` is empty"),
        ));
    }
    let len = bytes.len() as u64;
    if len > MAX_INSTALL_BYTES {
        return Err(OxiError::limit(
            "input",
            format!(
                "model file `{key}` is {len} bytes; at most {MAX_INSTALL_BYTES} can be installed"
            ),
        ));
    }
    let digest: [u8; 32] = Sha256::digest(&bytes).into();
    let info = describe(&key, len, &digest);
    memory().insert(
        key,
        MemFile {
            bytes: Arc::new(bytes),
            sha256: digest,
        },
    );
    Ok(info)
}

/// What a file of `len` bytes and SHA-256 `digest` is, stored under `key`.
fn describe(key: &str, len: u64, digest: &[u8; 32]) -> InstalledModel {
    let manifest_file = crate::manifest::manifest()
        .iter()
        .find_map(|m| m.files.iter().find(|f| f.name == key).map(|f| (m.name, f)));
    let valid = manifest_file.map(|(_, f)| {
        f.bytes == len && decode_sha256(f.sha256).is_some_and(|want| digest_eq(digest, &want))
    });
    InstalledModel {
        path: key.to_string(),
        bytes: len,
        sha256: digest.iter().map(|b| format!("{b:02x}")).collect(),
        model: manifest_file.map(|(m, _)| m),
        valid,
    }
}

/// Remove `path` from the in-memory store. True when it was installed.
pub fn remove_model(path: &str) -> bool {
    normalized(path).is_ok_and(|key| memory().remove(&key).is_some())
}

/// Names in the in-memory store, sorted.
pub fn installed_models() -> Vec<String> {
    memory().keys().cloned().collect()
}

/// Empty the in-memory store.
pub fn clear_models() {
    memory().clear();
}

/// Installed bytes and their SHA-256.
type Installed = (Arc<Vec<u8>>, [u8; 32]);

/// The installed bytes of `name` and their SHA-256, or `None`.
fn memory_get(name: &str) -> Result<Option<Installed>> {
    let key = normalized(name)?;
    Ok(memory().get(&key).map(|f| (Arc::clone(&f.bytes), f.sha256)))
}

/// Check installed manifest file `file` like [`read_verified`] checks one on
/// disk. `None` when it is not installed.
fn verify_memory(ctx: &Ctx, file: &FileSpec<'_>) -> Result<Option<Arc<Vec<u8>>>> {
    let expected = precheck(ctx, file)?;
    let Some((bytes, sha256)) = memory_get(file.name)? else {
        return Ok(None);
    };
    let len = bytes.len() as u64;
    if len != file.bytes {
        return Err(size_mismatch(file.name, len, file.bytes));
    }
    if !digest_eq(&sha256, &expected) {
        return Err(hash_mismatch(file.name));
    }
    Ok(Some(bytes))
}

/// [`verify_memory`], copied out for the model loader.
fn read_verified_memory(ctx: &Ctx, file: &FileSpec<'_>) -> Result<Option<Vec<u8>>> {
    let Some(bytes) = verify_memory(ctx, file)? else {
        return Ok(None);
    };
    let out = copy_out(&bytes)?;
    ctx.progress(file.bytes, file.bytes, "byte");
    Ok(Some(out))
}

/// User-supplied model `name` from the in-memory store, after the input
/// limit. `None` when it is not installed.
fn read_memory(ctx: &Ctx, name: &str) -> Result<Option<Vec<u8>>> {
    ctx.check_cancelled()?;
    let Some((bytes, _)) = memory_get(name)? else {
        return Ok(None);
    };
    let len = bytes.len() as u64;
    if len == 0 {
        return Err(OxiError::corrupt(
            "E-ML-MODEL-SIZE",
            format!("model file `{name}` is empty"),
        ));
    }
    ctx.limits.check_input(len)?;
    let out = copy_out(&bytes)?;
    ctx.progress(len, len, "byte");
    Ok(Some(out))
}

fn copy_out(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    out.try_reserve(bytes.len()).map_err(|_| {
        OxiError::limit("input", "model file does not fit in memory")
            .with_hint("use a smaller model, or remove installed models that are not needed")
    })?;
    out.extend_from_slice(bytes);
    Ok(out)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    const ABC_SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    struct Tmp {
        path: std::path::PathBuf,
    }

    impl Tmp {
        fn new() -> Self {
            static N: AtomicU64 = AtomicU64::new(0);
            let n = N.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("oxi-ml-{}-{n}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn spec<'a>(name: &'a str, bytes: u64, sha: &'a str) -> FileSpec<'a> {
        FileSpec {
            model: "test",
            name,
            bytes,
            sha256: sha,
            url: "https://example.invalid/model",
        }
    }

    #[test]
    fn valid_dummy_matches_the_nist_sha256_of_abc() {
        let tmp = Tmp::new();
        fs::write(tmp.path.join("abc.bin"), b"abc").unwrap();
        let got = read_verified(&ctx(), &tmp.path, &spec("abc.bin", 3, ABC_SHA)).unwrap();
        assert_eq!(got, b"abc");
    }

    #[test]
    fn missing_file_names_the_path_to_place() {
        let tmp = Tmp::new();
        let err =
            read_verified(&ctx(), &tmp.path, &spec("weights/tiny.bin", 3, ABC_SHA)).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        let hint = err.hint.as_deref().unwrap_or("");
        assert!(hint.contains("weights/tiny.bin"), "{hint}");
        assert!(hint.contains(&tmp.path.display().to_string()), "{hint}");
    }

    #[test]
    fn wrong_hash_is_refused() {
        let tmp = Tmp::new();
        fs::write(tmp.path.join("abc.bin"), b"abd").unwrap();
        let err = read_verified(&ctx(), &tmp.path, &spec("abc.bin", 3, ABC_SHA)).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-HASH");
    }

    #[test]
    fn oversized_file_is_refused_from_its_length() {
        let tmp = Tmp::new();
        fs::write(tmp.path.join("abc.bin"), b"abcd").unwrap();
        let err = read_verified(&ctx(), &tmp.path, &spec("abc.bin", 3, ABC_SHA)).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-SIZE");
    }

    #[test]
    fn declared_size_over_the_input_limit_is_refused() {
        let tmp = Tmp::new();
        fs::write(tmp.path.join("abc.bin"), vec![0u8; 32]).unwrap();
        let mut c = ctx();
        c.limits.max_input_bytes = 8;
        let err = read_verified(&c, &tmp.path, &spec("abc.bin", 32, ABC_SHA)).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-INPUT");
    }

    #[test]
    fn parent_segments_and_absolute_names_are_refused() {
        let tmp = Tmp::new();
        let outside = tmp.path.join("secret");
        fs::write(&outside, b"abc").unwrap();
        let dir = tmp.path.join("models");
        fs::create_dir(&dir).unwrap();
        for name in [
            "../secret",
            "sub/../../secret",
            "/etc/passwd",
            "C:/Windows/a.bin",
        ] {
            let err = read_verified(&ctx(), &dir, &spec(name, 3, ABC_SHA)).unwrap_err();
            assert_eq!(err.code, "E-ML-MODEL-PATH", "{name}: {err}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlink_that_leaves_the_directory_is_refused() {
        use std::os::unix::fs::symlink;
        let tmp = Tmp::new();
        let dir = tmp.path.join("models");
        fs::create_dir(&dir).unwrap();
        let outside = tmp.path.join("secret");
        fs::write(&outside, b"abc").unwrap();
        symlink(&outside, dir.join("link.bin")).unwrap();
        let err = read_verified(&ctx(), &dir, &spec("link.bin", 3, ABC_SHA)).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-PATH");
    }

    /// A FIFO must be refused without blocking: the open is non-blocking and
    /// the type check runs on the opened handle.
    #[cfg(unix)]
    #[test]
    fn a_fifo_is_refused_without_blocking() {
        let tmp = Tmp::new();
        let fifo = tmp.path.join("pipe.onnx");
        let made = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !made {
            eprintln!("skipped: mkfifo is not available");
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        let dir = tmp.path.clone();
        std::thread::spawn(move || {
            let jailed = read_jailed(&ctx(), &dir, "pipe.onnx").map(|_| ());
            let verified = read_verified(&ctx(), &dir, &spec("pipe.onnx", 3, ABC_SHA)).map(|_| ());
            let _ = tx.send((jailed, verified, exists_jailed(&dir, "pipe.onnx")));
        });
        let (jailed, verified, exists) = rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("reading a FIFO blocked");
        assert_eq!(jailed.unwrap_err().code, "E-ML-MODEL-PATH");
        assert_eq!(verified.unwrap_err().code, "E-ML-MODEL-PATH");
        assert!(!exists);
    }

    #[cfg(unix)]
    #[test]
    fn opening_never_follows_a_final_symlink() {
        use std::os::unix::fs::symlink;
        let tmp = Tmp::new();
        fs::write(tmp.path.join("real.bin"), b"abc").unwrap();
        symlink(tmp.path.join("real.bin"), tmp.path.join("link.bin")).unwrap();
        // The jail resolves the link to a canonical path, which is not a link.
        let got = read_jailed(&ctx(), &tmp.path, "link.bin").unwrap();
        assert_eq!(got, b"abc");
        // The open itself refuses a symlink in the final component.
        let err = open_options().open(tmp.path.join("link.bin")).unwrap_err();
        assert!(err.raw_os_error().is_some(), "{err}");
    }

    #[test]
    fn a_file_used_as_model_dir_is_refused() {
        let tmp = Tmp::new();
        let file = tmp.path.join("not-a-dir");
        fs::write(&file, b"abc").unwrap();
        let err = read_verified(&ctx(), &file, &spec("abc.bin", 3, ABC_SHA)).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-PATH");
    }

    // In-memory store. The store is process-wide and tests run in parallel:
    // every test uses its own `memtest-*` names, never a manifest name.

    #[test]
    fn memory_hit_is_verified_and_copied_out() {
        let info = install_model("./memtest-hit//abc.bin", b"abc".to_vec()).unwrap();
        assert_eq!(info.path, "memtest-hit/abc.bin");
        assert_eq!(info.sha256, ABC_SHA);
        assert_eq!((info.model, info.valid), (None, None));
        assert!(installed_models().contains(&"memtest-hit/abc.bin".to_string()));
        let spec = spec("memtest-hit/abc.bin", 3, ABC_SHA);
        let got = read_manifest(&ctx(), "ml.test", None, &spec).unwrap();
        assert_eq!(got, b"abc");
        assert!(exists(None, "memtest-hit/abc.bin"));
        let state = inspect_file(&ctx(), None, &spec).unwrap();
        assert!(state.present && state.valid, "{state:?}");
        // User-supplied models need no hash, only the input limit.
        let got = read_user(&ctx(), None, "memtest-hit/abc.bin", &|| {
            OxiError::internal("absent")
        })
        .unwrap();
        assert_eq!(got, b"abc");
        // model_dir, when set, wins: the store is not consulted.
        let tmp = Tmp::new();
        let err = read_manifest(&ctx(), "ml.test", Some(&tmp.path), &spec).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
    }

    #[test]
    fn memory_miss_is_model_missing() {
        let spec = spec("memtest-miss/none.bin", 3, ABC_SHA);
        let err = read_manifest(&ctx(), "ml.test", None, &spec).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
        assert!(
            err.hint
                .as_deref()
                .unwrap_or("")
                .contains("memtest-miss/none.bin")
        );
        let state = inspect_file(&ctx(), None, &spec).unwrap();
        assert_eq!((state.present, state.reason), (false, "missing"));
        assert!(!exists(None, "memtest-miss/none.bin"));
        let err = read_user(&ctx(), None, "memtest-miss/none.bin", &|| {
            OxiError::usage("E-ML-MODEL-MISSING", "absent")
        })
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-MISSING");
    }

    #[test]
    fn memory_wrong_hash_and_size_are_refused() {
        install_model("memtest-hash/abc.bin", b"abd".to_vec()).unwrap();
        let err = read_manifest(&ctx(), "t", None, &spec("memtest-hash/abc.bin", 3, ABC_SHA))
            .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-HASH");
        let state = inspect_file(&ctx(), None, &spec("memtest-hash/abc.bin", 3, ABC_SHA)).unwrap();
        assert_eq!(
            (state.present, state.valid, state.reason),
            (true, false, "hash")
        );
        install_model("memtest-hash/long.bin", b"abcd".to_vec()).unwrap();
        let err = read_manifest(
            &ctx(),
            "t",
            None,
            &spec("memtest-hash/long.bin", 3, ABC_SHA),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-SIZE");
        // Manifest names are recognised at install, and a mismatch reported.
        let digest: [u8; 32] = Sha256::digest(b"abc").into();
        let info = describe("matting/u2netp.onnx", 3, &digest);
        assert_eq!((info.model, info.valid), (Some("u2netp"), Some(false)));
    }

    #[test]
    fn memory_bad_paths_empty_files_and_limits_are_refused() {
        for name in [
            "../secret",
            "a/../../b",
            "/etc/passwd",
            "C:/x.onnx",
            "",
            ".",
            "a\\b",
        ] {
            let err = install_model(name, b"abc".to_vec()).unwrap_err();
            assert_eq!(err.code, "E-ML-MODEL-PATH", "{name}: {err}");
            let err = read_user(&ctx(), None, name, &|| OxiError::internal("absent")).unwrap_err();
            assert_eq!(err.code, "E-ML-MODEL-PATH", "{name}: {err}");
            let err = read_manifest(&ctx(), "t", None, &spec(name, 3, ABC_SHA)).unwrap_err();
            assert_eq!(err.code, "E-ML-MODEL-PATH", "{name}: {err}");
        }
        let err = install_model("memtest-bad/empty.onnx", Vec::new()).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-SIZE");
        install_model("memtest-bad/big.bin", vec![0u8; 32]).unwrap();
        let mut c = ctx();
        c.limits.max_input_bytes = 8;
        let err = read_user(&c, None, "memtest-bad/big.bin", &|| {
            OxiError::internal("absent")
        })
        .unwrap_err();
        assert_eq!(err.code, "E-LIMIT-INPUT");
    }

    #[test]
    fn memory_remove_forgets_a_file() {
        install_model("memtest-rm/a.bin", b"abc".to_vec()).unwrap();
        assert!(remove_model("memtest-rm/./a.bin"));
        assert!(!remove_model("memtest-rm/a.bin"));
        assert!(!remove_model("../a.bin"));
        assert!(!installed_models().contains(&"memtest-rm/a.bin".to_string()));
    }
}
