//! Read a model file from `model_dir` only, after a size and SHA-256 check.
//!
//! This is the one place in the crate that touches the file system.

use crate::error::missing_file;
use crate::manifest::Model;
use oxi_core::{Ctx, OxiError, Result};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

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
    let Some(dir) = dir else {
        let file = model
            .files
            .first()
            .ok_or_else(|| OxiError::internal(format!("model `{}` has no files", model.name)))?;
        return Err(crate::error::missing_dir(
            tool, model.name, file.name, file.bytes, file.url,
        ));
    };
    for spec in model.spec() {
        let _bytes = read_verified(ctx, dir, &spec)?;
    }
    Ok(())
}

/// Read `file` from `dir` if the relative name stays inside `dir` and the
/// bytes match `file.sha256`.
pub(crate) fn read_verified(ctx: &Ctx, dir: &Path, file: &FileSpec<'_>) -> Result<Vec<u8>> {
    ctx.check_cancelled()?;
    check_relative(file.name)?;
    if file.bytes == 0 {
        return Err(OxiError::corrupt(
            "E-ML-MODEL-SIZE",
            format!("model file `{}` declares a size of 0", file.name),
        ));
    }
    ctx.limits.check_input(file.bytes)?;
    let expected = decode_sha256(file.sha256).ok_or_else(|| {
        OxiError::internal(format!(
            "model file `{}` has a SHA-256 that is not 64 hex digits",
            file.name
        ))
    })?;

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
        return Err(OxiError::corrupt(
            "E-ML-MODEL-HASH",
            format!(
                "model file `{}` does not match its manifest SHA-256",
                file.name
            ),
        )
        .with_hint("replace it with the exact file listed in MODELS.md"));
    }
    Ok(got)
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
    let Some(dir) = dir else {
        return Ok(FileState {
            present: false,
            valid: false,
            reason: "missing",
        });
    };
    match read_verified(ctx, dir, file) {
        Ok(_) => Ok(FileState {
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
}
