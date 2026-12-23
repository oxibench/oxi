//! Atomic writes and "reveal in the file manager".
//!
//! Desktop saves go through these helpers. The browser build downloads blobs
//! instead, so the process spawn is native-only.

use oxi::OxiError;
use std::path::{Path, PathBuf};

/// Write `bytes` to `path` via a sibling temp file, then rename into place.
#[cfg(not(target_arch = "wasm32"))]
pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> oxi::Result<()> {
    let parent = path.parent().filter(|dir| !dir.as_os_str().is_empty());
    let parent = parent.unwrap_or_else(|| Path::new("."));
    if let Err(err) = std::fs::create_dir_all(parent) {
        return Err(OxiError::io(parent.display(), err));
    }
    let file_name = path.file_name().unwrap_or_default();
    let mut tmp_name = file_name.to_os_string();
    tmp_name.push(".oxi-tmp");
    let tmp = parent.join(tmp_name);
    if let Err(err) = std::fs::write(&tmp, bytes) {
        return Err(OxiError::io(tmp.display(), err));
    }
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(OxiError::io(path.display(), err));
    }
    Ok(())
}

/// Write each `(name, bytes)` under `dir`. Names are the file name only.
/// Duplicate names within a single save batch receive `-2`, `-3`, ... suffixes
/// so later artifacts do not overwrite earlier ones.
#[cfg(not(target_arch = "wasm32"))]
pub fn write_named_files(dir: &Path, files: &[(&str, &[u8])]) -> oxi::Result<Vec<PathBuf>> {
    if let Err(err) = std::fs::create_dir_all(dir) {
        return Err(OxiError::io(dir.display(), err));
    }
    let mut used = std::collections::BTreeSet::new();
    let mut written = Vec::with_capacity(files.len());
    for (name, bytes) in files {
        let safe = Path::new(name)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "output.bin".to_string());
        let unique = if used.insert(safe.clone()) {
            safe
        } else {
            let (stem, ext) = safe
                .rsplit_once('.')
                .filter(|(s, e)| !s.is_empty() && !e.is_empty())
                .map_or((safe.as_str(), ""), |(s, e)| (s, e));
            let mut n = 2usize;
            loop {
                let candidate = if ext.is_empty() {
                    format!("{stem}-{n}")
                } else {
                    format!("{stem}-{n}.{ext}")
                };
                if used.insert(candidate.clone()) {
                    break candidate;
                }
                n = n.saturating_add(1);
            }
        };
        let path = dir.join(unique);
        write_bytes_atomic(&path, bytes)?;
        written.push(path);
    }
    Ok(written)
}

/// Command and arguments that reveal `path` in the system file manager.
pub fn reveal_args(path: &Path) -> (String, Vec<String>) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let shown = path.display().to_string();
    #[cfg(target_os = "macos")]
    {
        ("open".to_string(), vec!["-R".to_string(), shown])
    }
    #[cfg(target_os = "windows")]
    {
        ("explorer".to_string(), vec![format!("/select,{shown}")])
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let dir = path
            .parent()
            .filter(|dir| !dir.as_os_str().is_empty())
            .unwrap_or(path);
        ("xdg-open".to_string(), vec![dir.display().to_string()])
    }
}

/// Spawn the file manager on `path`. The child is detached.
#[cfg(not(target_arch = "wasm32"))]
pub fn reveal_path(path: &Path) -> oxi::Result<()> {
    let (cmd, args) = reveal_args(path);
    std::process::Command::new(&cmd)
        .args(&args)
        .spawn()
        .map(|_| ())
        .map_err(|err| OxiError::io(format!("cannot reveal {path}", path = path.display()), err))
}
