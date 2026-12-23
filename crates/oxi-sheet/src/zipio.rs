//! ZIP packages (XLSX, ODS) read through a decompression budget, and a
//! deterministic package writer.

use oxi_core::{Bytes, Ctx, ErrorKind, OxiError, Result};
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter};

/// An opened ZIP package. Entry reads are bounded by `ctx.limits`.
pub(crate) struct Package {
    archive: ZipArchive<Cursor<Bytes>>,
    names: Vec<String>,
    produced: u64,
    compressed: u64,
}

fn zip_err(code: &str, e: impl std::fmt::Display) -> OxiError {
    OxiError::corrupt(code, format!("the file is not a readable ZIP package: {e}"))
}

impl Package {
    /// Open a package. Fails with `E-SHEET-ZIP` for non-ZIP input, or
    /// `E-SHEET-ENCRYPTED` for an OLE container (encrypted OOXML or legacy XLS).
    pub(crate) fn open(ctx: &Ctx, data: &Bytes) -> Result<Self> {
        ctx.limits.check_input(data.len() as u64)?;
        if data.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
            return Err(OxiError::new(
                ErrorKind::Password,
                "E-SHEET-ENCRYPTED",
                "the file is an OLE container: a password-protected workbook or a legacy .xls file",
            )
            .with_hint("save it as an unprotected .xlsx first"));
        }
        let archive = ZipArchive::new(Cursor::new(data.clone())).map_err(|e| {
            zip_err("E-SHEET-ZIP", e).with_hint("the file may be truncated or not a workbook")
        })?;
        ctx.limits.check_entries(archive.len() as u64)?;
        let names = archive
            .file_names()
            .map(|n| n.map(|n| n.into_owned()))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|e| zip_err("E-SHEET-ZIP", e))?;
        Ok(Self {
            archive,
            names,
            produced: 0,
            compressed: 0,
        })
    }

    /// Entry names in stored order.
    pub(crate) fn names(&self) -> &[String] {
        &self.names
    }

    /// Whether an entry exists.
    pub(crate) fn has(&self, name: &str) -> bool {
        self.archive.index_for_name(name).is_some()
    }

    /// Read an entry, or `None` if it does not exist. Decompression stops with
    /// `E-LIMIT-DECOMPRESSED` or `E-LIMIT-RATIO` as soon as a limit is crossed.
    pub(crate) fn read(&mut self, ctx: &Ctx, name: &str) -> Result<Option<Vec<u8>>> {
        let Some(index) = self.archive.index_for_name(name) else {
            return Ok(None);
        };
        ctx.check_cancelled()?;
        let mut file = self.archive.by_index(index).map_err(|e| {
            OxiError::unsupported(
                "E-SHEET-ZIP-ENTRY",
                format!("cannot read package entry `{name}`: {e}"),
            )
        })?;
        if file.encrypted() {
            return Err(OxiError::password(
                "E-SHEET-ENCRYPTED",
                format!("package entry `{name}` is encrypted"),
            ));
        }
        let entry_compressed = file.compressed_size();
        let declared = file.size();
        if declared > ctx.limits.max_decompressed_bytes {
            return Err(OxiError::limit(
                "decompressed",
                format!("package entry `{name}` declares {declared} bytes"),
            ));
        }
        self.compressed = self.compressed.saturating_add(entry_compressed);
        let mut out = Vec::with_capacity(declared.min(1 << 20) as usize);
        let mut chunk = vec![0u8; 64 * 1024];
        let mut entry_produced = 0u64;
        loop {
            let n = file.read(&mut chunk).map_err(|e| {
                OxiError::corrupt(
                    "E-SHEET-ZIP",
                    format!("package entry `{name}` is damaged: {e}"),
                )
            })?;
            if n == 0 {
                break;
            }
            entry_produced = entry_produced.saturating_add(n as u64);
            self.produced = self.produced.saturating_add(n as u64);
            ctx.limits
                .check_decompressed(entry_produced, entry_compressed)?;
            ctx.limits
                .check_decompressed(self.produced, self.compressed)?;
            out.extend_from_slice(chunk.get(..n).unwrap_or_default());
        }
        Ok(Some(out))
    }

    /// Read an entry as UTF-8 text (a leading BOM is dropped).
    pub(crate) fn read_text(&mut self, ctx: &Ctx, name: &str) -> Result<Option<String>> {
        let Some(mut bytes) = self.read(ctx, name)? else {
            return Ok(None);
        };
        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            bytes.drain(..3);
        }
        String::from_utf8(bytes).map(Some).map_err(|_| {
            OxiError::corrupt(
                "E-SHEET-XML",
                format!("package entry `{name}` is not UTF-8 text"),
            )
        })
    }
}

/// Builds a ZIP package with fixed timestamps, so output is reproducible.
pub(crate) struct PackageWriter {
    zip: ZipWriter<Cursor<Vec<u8>>>,
}

impl PackageWriter {
    pub(crate) fn new() -> Self {
        Self {
            zip: ZipWriter::new(Cursor::new(Vec::new())),
        }
    }

    /// Add an entry. `stored` skips compression (ODF requires it for `mimetype`).
    pub(crate) fn add(&mut self, name: &str, data: &[u8], stored: bool) -> Result<()> {
        let method = if stored {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        let options = SimpleFileOptions::default()
            .compression_method(method)
            .last_modified_time(DateTime::default())
            .unix_permissions(0o644)
            // Always Unix, so modes are kept and the bytes are the same when run on Windows.
            .system(zip::System::Unix);
        self.zip
            .start_file(name, options)
            .map_err(|e| OxiError::internal(format!("zip write failed: {e}")))?;
        self.zip
            .write_all(data)
            .map_err(|e| OxiError::internal(format!("zip write failed: {e}")))
    }

    pub(crate) fn finish(self) -> Result<Vec<u8>> {
        self.zip
            .finish()
            .map(Cursor::into_inner)
            .map_err(|e| OxiError::internal(format!("zip write failed: {e}")))
    }
}
