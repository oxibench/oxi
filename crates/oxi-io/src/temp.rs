//! A scoped temporary directory.

use oxi_core::{OxiError, Result};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A directory that is removed, with everything in it, when dropped.
#[derive(Debug)]
pub struct TempDir {
    path: PathBuf,
    keep: bool,
}

impl TempDir {
    /// Create a fresh directory inside `base`, or the system temp directory when `None`.
    /// The name is unique per process, call and time, and creation never reuses an
    /// existing directory.
    pub fn new(base: Option<&Path>) -> Result<Self> {
        let base = base.map_or_else(std::env::temp_dir, Path::to_path_buf);
        std::fs::create_dir_all(&base)
            .map_err(|e| OxiError::io(format!("cannot create temp base {}", base.display()), e))?;
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.subsec_nanos());
        let mut last_err = None;
        for _ in 0..16 {
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = base.join(format!("oxi-{}-{nanos:x}-{n}", std::process::id()));
            match std::fs::create_dir(&path) {
                Ok(()) => return Ok(Self { path, keep: false }),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last_err = Some(e),
                Err(e) => {
                    return Err(OxiError::io(
                        format!("cannot create temp dir in {}", base.display()),
                        e,
                    ));
                }
            }
        }
        Err(OxiError::io(
            "cannot create a unique temp dir",
            last_err.unwrap_or_else(|| std::io::Error::other("name collision")),
        ))
    }

    /// The directory path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Keep the directory on drop (for debugging) and return its path.
    pub fn keep(mut self) -> PathBuf {
        self.keep = true;
        self.path.clone()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn removed_on_drop() {
        let dir = TempDir::new(None).unwrap();
        let p = dir.path().to_path_buf();
        std::fs::write(p.join("x"), b"1").unwrap();
        std::fs::create_dir(p.join("sub")).unwrap();
        assert!(p.is_dir());
        drop(dir);
        assert!(!p.exists());
    }

    #[test]
    fn nested_and_unique() {
        let outer = TempDir::new(None).unwrap();
        let a = TempDir::new(Some(outer.path())).unwrap();
        let b = TempDir::new(Some(outer.path())).unwrap();
        assert_ne!(a.path(), b.path());
        assert!(a.path().starts_with(outer.path()));
        let kept = a.keep();
        assert!(kept.is_dir());
    }

    #[test]
    fn base_that_is_a_file_fails() {
        let outer = TempDir::new(None).unwrap();
        let file = outer.path().join("f");
        std::fs::write(&file, b"x").unwrap();
        assert!(TempDir::new(Some(&file)).is_err());
    }
}
