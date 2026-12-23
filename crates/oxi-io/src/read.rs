//! Reading inputs into [`Bytes`].

use oxi_core::{Bytes, Limits, OxiError, Result};
use std::fs::File;
use std::io::Read;
use std::path::Path;

/// Files at least this large are memory-mapped instead of read.
pub const MMAP_THRESHOLD: u64 = 1 << 20;

/// Read a file. Checks `limits.max_input_bytes` against the file size before
/// reading. Regular files of [`MMAP_THRESHOLD`] bytes or more are memory-mapped,
/// so a clone of the returned [`Bytes`] costs nothing and pages load on demand.
///
/// Errors: `E-IO-NOT-FOUND`, `E-IO-PERMISSION`, `E-IO-IS-DIR`, `E-LIMIT-INPUT`.
pub fn read_path(path: &Path, limits: &Limits) -> Result<Bytes> {
    let shown = path.display();
    let is_dir = || {
        OxiError::usage("E-IO-IS-DIR", format!("{shown} is a directory, not a file"))
            .with_hint("pass the files inside it, or a glob such as `dir/*.pdf`")
    };
    let file = File::open(path).map_err(|e| {
        // Windows refuses to open a directory at all.
        if cfg!(windows) && path.is_dir() {
            is_dir()
        } else {
            OxiError::io(format!("cannot open {shown}"), e)
        }
    })?;
    let meta = file
        .metadata()
        .map_err(|e| OxiError::io(format!("cannot stat {shown}"), e))?;
    if meta.is_dir() {
        return Err(is_dir());
    }
    if !meta.is_file() {
        // FIFOs, character devices and the like: their size is meaningless.
        return read_reader(file, limits).map_err(|e| e.in_file(shown.to_string()));
    }
    let len = meta.len();
    limits
        .check_input(len)
        .map_err(|e| e.in_file(shown.to_string()))?;
    #[cfg(not(target_arch = "wasm32"))]
    if len >= MMAP_THRESHOLD {
        return map_file(&file, path);
    }
    read_reader(file, limits).map_err(|e| e.in_file(shown.to_string()))
}

#[cfg(not(target_arch = "wasm32"))]
#[allow(unsafe_code)]
fn map_file(file: &File, path: &Path) -> Result<Bytes> {
    // SAFETY: `Mmap::map` is unsafe because the mapping aliases the file: if another
    // process truncates or rewrites the file while it is mapped, reads may see
    // changed bytes or fault (SIGBUS). Oxibench only reads the mapping, never hands
    // out `&mut` to it, and treats every byte as hostile input, so changed contents
    // are handled like any other corrupt input. Truncation by another process while
    // a run is in progress is accepted as a documented risk, the same trade-off made
    // by ripgrep and other mmap-based readers; callers that cannot accept it can use
    // `read_reader` instead.
    let map = unsafe { memmap2::Mmap::map(file) }
        .map_err(|e| OxiError::io(format!("cannot map {}", path.display()), e))?;
    Ok(Bytes::from_owner(map))
}

/// Read everything from a reader, failing with `E-LIMIT-INPUT` as soon as more
/// than `limits.max_input_bytes` arrive. Never buffers more than the limit plus one byte.
pub fn read_reader(reader: impl Read, limits: &Limits) -> Result<Bytes> {
    let mut buf = Vec::new();
    reader
        .take(limits.max_input_bytes.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| OxiError::io("cannot read input", e))?;
    limits.check_input(buf.len() as u64)?;
    Ok(Bytes::from(buf))
}

/// Read all of standard input, enforcing the input-size limit.
pub fn read_stdin(limits: &Limits) -> Result<Bytes> {
    read_reader(std::io::stdin().lock(), limits).map_err(|e| e.in_file("-"))
}

/// Accept bytes already in memory, enforcing the input-size limit.
pub fn read_memory(data: impl Into<Bytes>, limits: &Limits) -> Result<Bytes> {
    let data = data.into();
    limits.check_input(data.len() as u64)?;
    Ok(data)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use crate::TempDir;

    #[test]
    fn small_and_large_files_read_identically() {
        let dir = TempDir::new(None).unwrap();
        let small = dir.path().join("small.bin");
        let large = dir.path().join("large.bin");
        std::fs::write(&small, b"hello").unwrap();
        let big: Vec<u8> = (0..(MMAP_THRESHOLD as usize + 17))
            .map(|i| (i % 251) as u8)
            .collect();
        std::fs::write(&large, &big).unwrap();
        let limits = Limits::default();
        assert_eq!(&read_path(&small, &limits).unwrap()[..], b"hello");
        assert_eq!(&read_path(&large, &limits).unwrap()[..], &big[..]);
    }

    #[test]
    fn limit_is_checked_before_reading() {
        let dir = TempDir::new(None).unwrap();
        let p = dir.path().join("f.txt");
        std::fs::write(&p, b"0123456789").unwrap();
        let limits = Limits {
            max_input_bytes: 4,
            ..Limits::default()
        };
        let err = read_path(&p, &limits).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-INPUT");
        assert_eq!(err.exit_code(), 5);
        assert_eq!(
            read_reader(&b"0123456789"[..], &limits).unwrap_err().code,
            "E-LIMIT-INPUT"
        );
        assert_eq!(
            read_memory(&b"0123456789"[..], &limits).unwrap_err().code,
            "E-LIMIT-INPUT"
        );
        assert!(read_memory(&b"0123"[..], &limits).is_ok());
    }

    #[test]
    fn missing_file_and_directory_are_usage_errors() {
        let dir = TempDir::new(None).unwrap();
        let limits = Limits::default();
        let err = read_path(&dir.path().join("nope"), &limits).unwrap_err();
        assert_eq!(err.code, "E-IO-NOT-FOUND");
        assert_eq!(err.exit_code(), 2);
        assert_eq!(
            read_path(dir.path(), &limits).unwrap_err().code,
            "E-IO-IS-DIR"
        );
    }
}
