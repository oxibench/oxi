//! Atomic writes.
//!
//! Every output is written to a temp file in the destination directory, flushed
//! with `fsync`, then renamed into place. A failure at any point removes the temp
//! file, so a failed run never leaves a half-written output.

use oxi_core::{OxiError, Result};
#[cfg(unix)]
use std::fs::File;
use std::fs::OpenOptions;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// How [`write_atomic`] treats existing files.
#[derive(Debug, Clone, Default)]
pub struct WriteOptions {
    /// Replace an existing file (`-y`). Without it, an existing file is an
    /// `E-IO-EXISTS` error, checked atomically.
    pub overwrite: bool,
    /// Allow replacing one of `inputs` (`--in-place`).
    pub in_place: bool,
    /// Canonical paths of the run's inputs. Writing over one of them without
    /// `in_place` fails with `E-IO-INPUT-OVERWRITE`.
    pub inputs: Vec<PathBuf>,
    /// Create missing parent directories.
    pub create_dirs: bool,
}

impl WriteOptions {
    /// Check `path` against these options without writing anything. Used by dry runs.
    pub fn check(&self, path: &Path) -> Result<()> {
        let exists = std::fs::symlink_metadata(path).is_ok();
        if !exists {
            return Ok(());
        }
        if self.is_input(path) {
            if !self.in_place {
                return Err(OxiError::usage(
                    "E-IO-INPUT-OVERWRITE",
                    format!("refusing to overwrite input {}", path.display()),
                )
                .with_hint("pass --in-place to replace inputs, or choose another output"));
            }
            return Ok(());
        }
        if !self.overwrite {
            return Err(exists_error(path));
        }
        Ok(())
    }

    fn is_input(&self, path: &Path) -> bool {
        match std::fs::canonicalize(path) {
            Ok(c) => self.inputs.contains(&c),
            Err(_) => false,
        }
    }
}

fn exists_error(path: &Path) -> OxiError {
    OxiError::usage("E-IO-EXISTS", format!("{} already exists", path.display()))
        .with_hint("pass -y to overwrite it")
}

/// Removes the temp file unless the write committed.
struct TempGuard {
    path: PathBuf,
    armed: bool,
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Write `data` to `path` atomically. Returns the number of bytes written.
pub fn write_atomic(path: &Path, data: &[u8], opts: &WriteOptions) -> Result<u64> {
    write_atomic_with(path, opts, |w| {
        w.write_all(data)
            .map_err(|e| OxiError::io(format!("cannot write {}", path.display()), e))
    })
}

/// Write to `path` atomically through a callback, for streamed output. If the
/// callback fails, the temp file is removed and the destination is untouched.
pub fn write_atomic_with<F>(path: &Path, opts: &WriteOptions, fill: F) -> Result<u64>
where
    F: FnOnce(&mut dyn Write) -> Result<()>,
{
    opts.check(path)?;
    // In place means the file behind a symlink, not the link: the rename
    // below would replace the link with a plain file.
    let real;
    let path = if opts.in_place && path.is_symlink() && opts.is_input(path) {
        real = std::fs::canonicalize(path)
            .map_err(|e| OxiError::io(format!("cannot resolve {}", path.display()), e))?;
        real.as_path()
    } else {
        path
    };
    let name = path.file_name().ok_or_else(|| {
        OxiError::usage(
            "E-OUTPUT-PATH",
            format!("{} is not a file path", path.display()),
        )
    })?;
    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    if opts.create_dirs {
        std::fs::create_dir_all(&parent)
            .map_err(|e| OxiError::io(format!("cannot create {}", parent.display()), e))?;
    }
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(
        ".{}.{}.{n}.oxi-tmp",
        name.to_string_lossy(),
        std::process::id()
    ));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| OxiError::io(format!("cannot create {}", tmp.display()), e))?;
    let mut guard = TempGuard {
        path: tmp.clone(),
        armed: true,
    };

    // Keep the permissions of the file being replaced, from before the first
    // byte so private content is never readable by more people.
    if (opts.overwrite || opts.in_place)
        && let Ok(meta) = std::fs::metadata(path)
    {
        let _ = file.set_permissions(meta.permissions());
    }

    let mut writer = CountingWriter {
        inner: BufWriter::new(file),
        count: 0,
    };
    fill(&mut writer)?;
    let size = writer.count;
    let file = writer
        .inner
        .into_inner()
        .map_err(|e| OxiError::io(format!("cannot write {}", tmp.display()), e.into_error()))?;
    file.sync_all()
        .map_err(|e| OxiError::io(format!("cannot flush {}", tmp.display()), e))?;
    // Close before the rename. (On wasm32 `File` is a stub without `Drop`.)
    #[cfg_attr(target_arch = "wasm32", allow(clippy::drop_non_drop))]
    drop(file);

    commit(&tmp, path, opts)?;
    guard.armed = false;
    sync_dir(&parent);
    Ok(size)
}

fn commit(tmp: &Path, path: &Path, opts: &WriteOptions) -> Result<()> {
    let replace = opts.overwrite || (opts.in_place && opts.is_input(path));
    if !replace {
        // A hard link fails atomically if the destination exists, so two runs
        // racing for one output cannot clobber each other.
        match std::fs::hard_link(tmp, path) {
            Ok(()) => {
                let _ = std::fs::remove_file(tmp);
                return Ok(());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err(exists_error(path));
            }
            // File systems without hard links (FAT, some network mounts): check, then rename.
            Err(_) => {
                if std::fs::symlink_metadata(path).is_ok() {
                    return Err(exists_error(path));
                }
            }
        }
    }
    std::fs::rename(tmp, path)
        .map_err(|e| OxiError::io(format!("cannot move output into {}", path.display()), e))
}

#[cfg(unix)]
fn sync_dir(dir: &Path) {
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
}

#[cfg(not(unix))]
fn sync_dir(_: &Path) {}

struct CountingWriter<W: Write> {
    inner: W,
    count: u64,
}

impl<W: Write> Write for CountingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.count = self.count.saturating_add(n as u64);
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use crate::TempDir;

    fn entries(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn writes_and_refuses_to_clobber() {
        let dir = TempDir::new(None).unwrap();
        let p = dir.path().join("out.txt");
        let opts = WriteOptions::default();
        assert_eq!(write_atomic(&p, b"one", &opts).unwrap(), 3);
        assert_eq!(std::fs::read(&p).unwrap(), b"one");
        let err = write_atomic(&p, b"two", &opts).unwrap_err();
        assert_eq!(err.code, "E-IO-EXISTS");
        assert_eq!(err.exit_code(), 2);
        assert_eq!(std::fs::read(&p).unwrap(), b"one");
        let yes = WriteOptions {
            overwrite: true,
            ..WriteOptions::default()
        };
        write_atomic(&p, b"two", &yes).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"two");
        assert_eq!(entries(dir.path()), vec!["out.txt"]);
    }

    #[test]
    fn failed_write_leaves_nothing() {
        let dir = TempDir::new(None).unwrap();
        let p = dir.path().join("out.bin");
        let err = write_atomic_with(&p, &WriteOptions::default(), |w| {
            w.write_all(&[0u8; 100_000]).unwrap();
            Err(OxiError::corrupt("E-TEST-FAIL", "encoder failed halfway"))
        })
        .unwrap_err();
        assert_eq!(err.code, "E-TEST-FAIL");
        assert!(entries(dir.path()).is_empty(), "{:?}", entries(dir.path()));

        // A failed overwrite keeps the old content.
        std::fs::write(&p, b"old").unwrap();
        let yes = WriteOptions {
            overwrite: true,
            ..WriteOptions::default()
        };
        assert!(write_atomic_with(&p, &yes, |_| Err(OxiError::internal("boom"))).is_err());
        assert_eq!(std::fs::read(&p).unwrap(), b"old");
        assert_eq!(entries(dir.path()), vec!["out.bin"]);
    }

    #[test]
    fn inputs_need_in_place() {
        let dir = TempDir::new(None).unwrap();
        let p = dir.path().join("in.txt");
        std::fs::write(&p, b"input").unwrap();
        let canon = std::fs::canonicalize(&p).unwrap();
        let mut opts = WriteOptions {
            overwrite: true,
            inputs: vec![canon],
            ..WriteOptions::default()
        };
        assert_eq!(
            write_atomic(&p, b"x", &opts).unwrap_err().code,
            "E-IO-INPUT-OVERWRITE"
        );
        opts.overwrite = false;
        opts.in_place = true;
        write_atomic(&p, b"replaced", &opts).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"replaced");
    }

    #[cfg(unix)]
    #[test]
    fn in_place_keeps_permissions_and_follows_symlinks() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let dir = TempDir::new(None).unwrap();
        let real = dir.path().join("secret.txt");
        let link = dir.path().join("link.txt");
        std::fs::write(&real, b"input").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600)).unwrap();
        symlink("secret.txt", &link).unwrap();
        let opts = WriteOptions {
            in_place: true,
            inputs: vec![std::fs::canonicalize(&real).unwrap()],
            ..WriteOptions::default()
        };
        for p in [&real, &link] {
            write_atomic(p, b"replaced", &opts).unwrap();
            let mode = std::fs::metadata(&real).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "{}", p.display());
        }
        assert!(link.is_symlink());
        assert_eq!(std::fs::read(&real).unwrap(), b"replaced");
        assert_eq!(entries(dir.path()), vec!["link.txt", "secret.txt"]);

        // A link to a file that is not an input stays refused.
        let other = dir.path().join("other.txt");
        std::fs::write(&other, b"keep").unwrap();
        let stray = dir.path().join("stray.txt");
        symlink("other.txt", &stray).unwrap();
        assert_eq!(
            write_atomic(&stray, b"x", &opts).unwrap_err().code,
            "E-IO-EXISTS"
        );
        assert_eq!(std::fs::read(&other).unwrap(), b"keep");
    }

    #[test]
    fn creates_parent_dirs_when_asked() {
        let dir = TempDir::new(None).unwrap();
        let p = dir.path().join("a/b/c.txt");
        assert!(write_atomic(&p, b"x", &WriteOptions::default()).is_err());
        let opts = WriteOptions {
            create_dirs: true,
            ..WriteOptions::default()
        };
        write_atomic(&p, b"x", &opts).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"x");
    }
}
