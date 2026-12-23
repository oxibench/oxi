//! Hardened ZIP container access for DOCX, ODT and EPUB.
//!
//! Every reader goes through [`Container`], which enforces `ctx.limits`:
//! entry count (`check_entries`), total decompressed size and ratio
//! (`check_decompressed`, checked while inflating so lying headers do not help),
//! and rejects entry names that are absolute or contain `..` (zip-slip).

use oxi_core::ir::{Entry, EntryKind};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::io::{Cursor, Read, Write};

/// An opened ZIP container.
pub struct Container {
    archive: zip::ZipArchive<Cursor<Bytes>>,
    names: Vec<String>,
    input_len: u64,
    produced: u64,
}

impl Container {
    /// Open a ZIP and validate its directory. `what` names the format for errors.
    pub fn open(ctx: &Ctx, data: &Bytes, what: &str) -> Result<Self> {
        ctx.limits.check_input(data.len() as u64)?;
        let archive = zip::ZipArchive::new(Cursor::new(data.clone())).map_err(|e| {
            OxiError::corrupt(
                "E-OFFICE-NOT-ZIP",
                format!("this {what} file is not a valid ZIP container: {e}"),
            )
            .with_hint(format!(
                "the file may be truncated, or not really a {what} file"
            ))
        })?;
        ctx.limits.check_entries(archive.len() as u64)?;
        let mut names = Vec::with_capacity(archive.len());
        for name in archive.file_names() {
            let name = name.map_err(|e| {
                OxiError::corrupt(
                    "E-OFFICE-NOT-ZIP",
                    format!("an entry name in this {what} file is unreadable: {e}"),
                )
            })?;
            let probe = Entry {
                path: name.to_string(),
                kind: EntryKind::File,
                mode: None,
                mtime: None,
                data: Bytes::new(),
            };
            if !probe.is_safe_path() {
                return Err(OxiError::corrupt(
                    "E-OFFICE-PATH-TRAVERSAL",
                    format!("container entry `{name}` escapes the archive root"),
                )
                .with_hint("the file looks crafted; it was not processed"));
            }
            names.push(name.to_string());
        }
        names.sort();
        Ok(Self {
            archive,
            names,
            input_len: data.len() as u64,
            produced: 0,
        })
    }

    /// Entry names, sorted.
    pub fn names(&self) -> &[String] {
        &self.names
    }

    /// Whether an entry exists.
    pub fn has(&self, name: &str) -> bool {
        self.names.iter().any(|n| n == name)
    }

    /// Read an entry by exact name, or `None` when absent. Enforces limits.
    pub fn read(&mut self, ctx: &Ctx, name: &str) -> Result<Option<Vec<u8>>> {
        let name = name.trim_start_matches('/');
        let Some(index) = self.archive.index_for_name(name) else {
            // Tolerate producers that differ in case (rare but real).
            let Some(found) = self
                .names
                .iter()
                .find(|n| n.eq_ignore_ascii_case(name))
                .cloned()
            else {
                return Ok(None);
            };
            return self.read(ctx, &found);
        };
        ctx.check_cancelled()?;
        let mut file = self.archive.by_index(index).map_err(|e| {
            OxiError::corrupt("E-OFFICE-ZIP", format!("cannot read entry `{name}`: {e}"))
        })?;
        if file.encrypted() {
            return Err(OxiError::password(
                "E-OFFICE-ENCRYPTED",
                "the document container is encrypted",
            ));
        }
        let declared = file.size();
        let remaining = ctx
            .limits
            .max_decompressed_bytes
            .saturating_sub(self.produced);
        ctx.limits
            .check_decompressed(self.produced.saturating_add(declared), self.input_len)?;
        let cap = usize::try_from(declared.min(remaining).min(64 << 20)).unwrap_or(0);
        let mut out = Vec::with_capacity(cap);
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = file.read(&mut buf).map_err(|e| {
                OxiError::corrupt("E-OFFICE-ZIP", format!("entry `{name}` is damaged: {e}"))
            })?;
            if n == 0 {
                break;
            }
            self.produced = self.produced.saturating_add(n as u64);
            ctx.limits
                .check_decompressed(self.produced, self.input_len)?;
            out.extend_from_slice(buf.get(..n).unwrap_or(&[]));
        }
        Ok(Some(out))
    }

    /// Read an entry that must exist.
    pub fn require(&mut self, ctx: &Ctx, name: &str, what: &str) -> Result<Vec<u8>> {
        self.read(ctx, name)?.ok_or_else(|| {
            OxiError::corrupt(
                "E-OFFICE-MISSING-PART",
                format!("the {what} has no `{name}` part"),
            )
            .with_hint("the file is incomplete or not really this format")
        })
    }
}

/// Builds a ZIP with fixed timestamps, so output is byte-identical for identical input.
pub struct ZipOut {
    writer: zip::ZipWriter<Cursor<Vec<u8>>>,
}

impl Default for ZipOut {
    fn default() -> Self {
        Self::new()
    }
}

impl ZipOut {
    /// An empty archive.
    pub fn new() -> Self {
        Self {
            writer: zip::ZipWriter::new(Cursor::new(Vec::new())),
        }
    }
    fn options(stored: bool) -> zip::write::SimpleFileOptions {
        zip::write::SimpleFileOptions::default()
            .compression_method(if stored {
                zip::CompressionMethod::Stored
            } else {
                zip::CompressionMethod::Deflated
            })
            .last_modified_time(zip::DateTime::DEFAULT)
            .unix_permissions(0o644)
            // Always Unix, so modes are kept and the bytes are the same when run on Windows.
            .system(zip::System::Unix)
    }
    /// Add a compressed entry.
    pub fn add(&mut self, name: &str, data: &[u8]) -> Result<()> {
        self.add_with(name, data, false)
    }
    /// Add an uncompressed entry (the ODF/EPUB `mimetype`).
    pub fn add_stored(&mut self, name: &str, data: &[u8]) -> Result<()> {
        self.add_with(name, data, true)
    }
    fn add_with(&mut self, name: &str, data: &[u8], stored: bool) -> Result<()> {
        self.writer
            .start_file(name, Self::options(stored))
            .map_err(|e| OxiError::internal(format!("zip write failed: {e}")))?;
        self.writer
            .write_all(data)
            .map_err(|e| OxiError::internal(format!("zip write failed: {e}")))
    }
    /// Finish and return the bytes.
    pub fn finish(self) -> Result<Vec<u8>> {
        self.writer
            .finish()
            .map(Cursor::into_inner)
            .map_err(|e| OxiError::internal(format!("zip write failed: {e}")))
    }
}

/// Resolve `target` relative to the directory of `base` (`word/document.xml`
/// + `media/a.png` gives `word/media/a.png`). `None` if it climbs above the root.
pub fn resolve_path(base: &str, target: &str) -> Option<String> {
    let target = target.split(['#', '?']).next().unwrap_or("");
    let mut parts: Vec<&str> = if let Some(abs) = target.strip_prefix('/') {
        return normalize(abs.split('/').collect());
    } else {
        base.rsplit_once('/')
            .map(|(dir, _)| dir.split('/').collect())
            .unwrap_or_default()
    };
    parts.extend(target.split('/'));
    normalize(parts)
}

fn normalize(parts: Vec<&str>) -> Option<String> {
    let mut out: Vec<&str> = Vec::new();
    for p in parts {
        match p {
            "" | "." => {}
            ".." => {
                out.pop()?;
            }
            p => out.push(p),
        }
    }
    Some(percent_decode(&out.join("/")))
}

/// Decode `%XX` escapes in a relative URI path.
pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while let Some(&b) = bytes.get(i) {
        if b == b'%'
            && let Some(hex) = s.get(i + 1..i + 3)
            && let Ok(v) = u8::from_str_radix(hex, 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        assert_eq!(
            resolve_path("word/document.xml", "media/a.png").as_deref(),
            Some("word/media/a.png")
        );
        assert_eq!(
            resolve_path("OEBPS/text/c.xhtml", "../img/a%20b.png").as_deref(),
            Some("OEBPS/img/a b.png")
        );
        assert_eq!(resolve_path("a.xml", "../../x"), None);
    }
}
