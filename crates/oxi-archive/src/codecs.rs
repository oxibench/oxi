//! Codecs: `archive.decode.<format>` and `archive.encode.<format>`, between each
//! archive format and `Ir(Archive)`.

use crate::dispatch::{self, WriteOpts};
use crate::model::{Fmt, to_ir};
use crate::util::{Budget, Mode};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, Options, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};

pub(crate) fn one_blob(inputs: Vec<Value>) -> Result<Blob> {
    inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("no input"))?
        .into_blob()
}

/// Decoder for one format.
pub(crate) struct Decode(pub Fmt);

impl Tool for Decode {
    fn id(&self) -> &'static str {
        match self.0 {
            Fmt::Zip => "archive.decode.zip",
            Fmt::Tar => "archive.decode.tar",
            Fmt::Tgz => "archive.decode.tgz",
            Fmt::Tbz2 => "archive.decode.tbz2",
            Fmt::Txz => "archive.decode.txz",
            Fmt::Tzst => "archive.decode.tzst",
            Fmt::SevenZ => "archive.decode.7z",
            Fmt::Rar => "archive.decode.rar",
            Fmt::Gz => "archive.decode.gz",
            Fmt::Bz2 => "archive.decode.bz2",
            Fmt::Xz => "archive.decode.xz",
            Fmt::Zstd => "archive.decode.zstd",
        }
    }
    fn summary(&self) -> &'static str {
        match self.0 {
            Fmt::Zip => "Read a ZIP archive (ZIP64, stored, deflate, AES)",
            Fmt::Tar => "Read a TAR archive (ustar, pax, GNU long names)",
            Fmt::Tgz => "Read a gzip-compressed TAR archive",
            Fmt::Tbz2 => "Read a bzip2-compressed TAR archive",
            Fmt::Txz => "Read an XZ-compressed TAR archive",
            Fmt::Tzst => "Read a Zstandard-compressed TAR archive",
            Fmt::SevenZ => "Read a 7z archive (LZMA, LZMA2, AES)",
            Fmt::Rar => "Read a RAR archive (RAR 1.3 to 7, extract only)",
            Fmt::Gz => "Read a gzip file as a one-entry archive",
            Fmt::Bz2 => "Read a bzip2 file as a one-entry archive",
            Fmt::Xz => "Read an XZ file as a one-entry archive",
            Fmt::Zstd => "Read a Zstandard file as a one-entry archive",
        }
    }
    fn signature(&self) -> Signature {
        Signature::decode(self.0.id(), IrKind::Archive)
    }
    fn estimate(&self, probe: Option<&ProbeReport>) -> Cost {
        Cost {
            memory: probe.map_or(0, |p| p.size.saturating_mul(4)),
            ..Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(inputs)?;
        ctx.limits.check_input(blob.data.len() as u64)?;
        let budget = Budget::new(ctx, blob.data.len() as u64);
        let entries = dispatch::read_entries(self.0, &blob.data, blob.stem(), &budget, Mode::Data)?;
        Ok(vec![to_ir(ctx, entries).into()])
    }
}

/// Options shared by every encoder.
#[derive(ToolOptions, Debug)]
pub(crate) struct EncodeOpts {
    /// Compression level, 0 (store) to 9 (smallest); the format's default when unset
    #[opt(range = 0..=9)]
    pub level: Option<u32>,
    /// Encrypt every entry with AES-256 using the run's password (ZIP only)
    pub encrypt: bool,
    /// Write ZIP64 records for every entry, even small ones (ZIP only)
    pub zip64: bool,
}

impl EncodeOpts {
    pub fn write_opts(&self, ctx: &Ctx) -> Result<WriteOpts> {
        let password = if self.encrypt {
            Some(ctx.password.clone().ok_or_else(|| {
                OxiError::password(
                    "E-ARCHIVE-PASSWORD-REQUIRED",
                    "encryption was requested but no password was given",
                )
            })?)
        } else {
            None
        };
        Ok(WriteOpts {
            level: self.level,
            password,
            zip64: self.zip64,
        })
    }
}

/// Encoder for one format.
pub(crate) struct Encode(pub Fmt);

impl Tool for Encode {
    fn id(&self) -> &'static str {
        match self.0 {
            Fmt::Zip => "archive.encode.zip",
            Fmt::Tar => "archive.encode.tar",
            Fmt::Tgz => "archive.encode.tgz",
            Fmt::Tbz2 => "archive.encode.tbz2",
            Fmt::Txz => "archive.encode.txz",
            Fmt::Tzst => "archive.encode.tzst",
            Fmt::SevenZ => "archive.encode.7z",
            Fmt::Rar => "archive.encode.rar",
            Fmt::Gz => "archive.encode.gz",
            Fmt::Bz2 => "archive.encode.bz2",
            Fmt::Xz => "archive.encode.xz",
            Fmt::Zstd => "archive.encode.zstd",
        }
    }
    fn summary(&self) -> &'static str {
        match self.0 {
            Fmt::Zip => "Write a ZIP archive (deflate, optional AES-256)",
            Fmt::Tar => "Write a TAR archive (ustar with pax extensions)",
            Fmt::Tgz => "Write a gzip-compressed TAR archive",
            Fmt::Tbz2 => "Write a bzip2-compressed TAR archive",
            Fmt::Txz => "Write an XZ-compressed TAR archive",
            Fmt::Tzst => "Write a Zstandard-compressed TAR archive (fastest level only)",
            Fmt::SevenZ => "Write a 7z archive (LZMA2)",
            Fmt::Rar => "Write a RAR archive (not supported)",
            Fmt::Gz => "Compress the single file of an archive with gzip",
            Fmt::Bz2 => "Compress the single file of an archive with bzip2",
            Fmt::Xz => "Compress the single file of an archive with XZ",
            Fmt::Zstd => "Compress the single file of an archive with Zstandard",
        }
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Archive, self.0.id())
    }
    fn options(&self) -> &'static OptionSchema {
        EncodeOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // A single-file stream keeps no path, mode or second entry.
        if self.0.is_single() {
            Cost::LOSSY
        } else {
            Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = EncodeOpts::from_options(opts)?;
        let input = inputs
            .into_iter()
            .next()
            .ok_or_else(|| OxiError::internal("no input"))?;
        let archive = input.as_archive()?;
        let (bytes, name) = dispatch::write_entries(ctx, self.0, archive, &o.write_opts(ctx)?)?;
        let mut blob = Blob::new(bytes, self.0.id());
        blob.name = name;
        Ok(vec![blob.into()])
    }
}
