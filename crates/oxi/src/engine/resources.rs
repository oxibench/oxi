//! The engine's [`ResourceResolver`]: reads files a document names by a
//! relative path (`![logo](img/logo.png)`) from the input file's directory.
//!
//! The base directory is the canonical parent of the canonical input path, so
//! a resolved file must canonicalize to a path under it: `..`, absolute paths
//! and symlinks that point elsewhere are refused. Each document may read at
//! most [`MAX_COUNT`] files and [`MAX_TOTAL`] bytes in total (or
//! `limits.max_input_bytes`, if smaller); each file is held to
//! `limits.max_input_bytes`. Only regular files are read.

use oxi_core::{Bytes, Limits, OxiError, ResourceResolver, Result, normalize_resource_path};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Most local resources one document may read.
pub(crate) const MAX_COUNT: u64 = 1000;
/// Most bytes of local resources one document may read: 512 MiB.
pub(crate) const MAX_TOTAL: u64 = 512 << 20;

/// Resolves relative references against one directory.
pub(crate) struct DirResolver {
    base: PathBuf,
    limits: Limits,
    /// Files read and bytes read so far.
    used: Mutex<(u64, u64)>,
}

impl DirResolver {
    /// A resolver for the directory holding `input`, or `None` when the
    /// input's path cannot be resolved.
    pub(crate) fn for_input(input: &Path, limits: &Limits) -> Option<Self> {
        let canon = std::fs::canonicalize(input).ok()?;
        let base = canon.parent()?.to_path_buf();
        Some(Self::new(base, limits.clone()))
    }

    /// A resolver for `base`, which must already be canonical.
    pub(crate) fn new(base: PathBuf, limits: Limits) -> Self {
        Self {
            base,
            limits,
            used: Mutex::new((0, 0)),
        }
    }

    /// The canonical directory references resolve against.
    pub(crate) fn base(&self) -> &Path {
        &self.base
    }

    fn total_cap(&self) -> u64 {
        MAX_TOTAL.min(self.limits.max_input_bytes)
    }
}

fn refused(relative: &str, why: &str) -> OxiError {
    let shown: String = relative.chars().take(256).collect();
    OxiError::usage("E-RESOURCE-OUTSIDE", format!("refusing `{shown}`: {why}"))
        .with_hint("local images must sit in the input file's directory or below it")
}

impl ResourceResolver for DirResolver {
    fn resolve(&self, relative: &str) -> Result<Option<Bytes>> {
        // `Ctx::resource` normalises already; check again so the resolver is
        // safe on its own.
        let Some(clean) = normalize_resource_path(relative) else {
            return Err(refused(relative, "not a relative path"));
        };
        let joined = self.base.join(&clean);
        let Ok(canon) = std::fs::canonicalize(&joined) else {
            return Ok(None);
        };
        if !canon.starts_with(&self.base) {
            return Err(refused(
                relative,
                "it resolves outside the input's directory",
            ));
        }
        // Open once and check the open handle, so a file swapped for a named
        // pipe or a symlink after the checks above is never read by name.
        let Some(file) = open_regular(&canon)? else {
            return Ok(None);
        };
        let meta = file
            .metadata()
            .map_err(|e| OxiError::io(format!("cannot stat {}", canon.display()), e))?;
        if !meta.is_file() {
            return Ok(None);
        }
        // The handle must still be the file that sits under the base: a
        // folder swapped for a symlink between the checks and the open points
        // the handle at another inode.
        let again = std::fs::canonicalize(&joined).ok();
        let same = again.as_ref().is_some_and(|p| p.starts_with(&self.base))
            && again
                .and_then(|p| std::fs::symlink_metadata(p).ok())
                .is_some_and(|m| same_file(&m, &meta));
        if !same {
            return Err(refused(relative, "it changed while being read"));
        }
        let len = meta.len();
        self.limits.check_input(len)?;
        {
            let mut used = self.used.lock().unwrap_or_else(|e| e.into_inner());
            if used.0 >= MAX_COUNT {
                return Err(OxiError::limit(
                    "resources",
                    format!("the document reads more than {MAX_COUNT} local files"),
                )
                .with_hint("pass --no-local-resources, or split the document"));
            }
            let total = used.1.saturating_add(len);
            if total > self.total_cap() {
                return Err(OxiError::limit(
                    "resources",
                    format!(
                        "local files the document reads exceed {} bytes in total",
                        self.total_cap()
                    ),
                )
                .with_hint("pass --no-local-resources, or use smaller images"));
            }
            *used = (used.0 + 1, total);
        }
        // Read at most the size checked above, even if the file grows.
        use std::io::Read;
        oxi_io::read_reader(file.take(len), &self.limits).map(Some)
    }
}

/// Opens `path` without following a final symlink and without blocking on a
/// named pipe. `None` when it is gone or is a symlink now.
fn open_regular(path: &Path) -> Result<Option<std::fs::File>> {
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    match opts.open(path) {
        Ok(f) => Ok(Some(f)),
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound) => Ok(None),
        #[cfg(unix)]
        Err(e) if e.raw_os_error() == Some(libc::ELOOP) => Ok(None),
        // Windows refuses to open a folder; Unix opens it and the caller skips it.
        #[cfg(windows)]
        Err(_) if path.is_dir() => Ok(None),
        Err(e) => Err(OxiError::io(format!("cannot open {}", path.display()), e)),
    }
}

#[cfg(unix)]
fn same_file(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
fn same_file(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
    a.is_file() && b.is_file() && a.len() == b.len()
}
