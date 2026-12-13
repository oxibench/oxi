//! Route a format to its reader and writer.

use crate::model::{Fmt, RawEntry};
#[cfg(feature = "rar")]
use crate::rar;
use crate::streams::{self, GzMeta};
use crate::util::{self, Budget, Mode};
use crate::{sevenz, tarf, zipf};
use oxi_core::ir::{Archive, EntryKind};
use oxi_core::{Blob, Ctx, OxiError, Result};

/// Read every entry of an archive. `stem` names the entry of a single-file
/// stream (`report.txt` for `report.txt.gz`).
pub(crate) fn read_entries(
    fmt: Fmt,
    data: &[u8],
    stem: Option<&str>,
    budget: &Budget<'_>,
    mode: Mode,
) -> Result<Vec<RawEntry>> {
    match fmt {
        Fmt::Zip => zipf::read(data, budget, mode),
        Fmt::Tar => {
            let mut r: &[u8] = data;
            tarf::read(&mut r, budget, mode, true)
        }
        Fmt::SevenZ => sevenz::read(data, budget, mode),
        #[cfg(feature = "rar")]
        Fmt::Rar => rar::read(data, budget, mode),
        #[cfg(not(feature = "rar"))]
        Fmt::Rar => Err(OxiError::unsupported(
            "E-ARCHIVE-RAR-DISABLED",
            "RAR extraction is disabled in the default build",
        )
        .with_hint("rebuild with `--features rar` to enable RAR extraction")),
        Fmt::Tgz | Fmt::Tbz2 | Fmt::Txz | Fmt::Tzst => match fmt.codec() {
            Some(codec) => streams::read_tar(codec, data, budget, mode),
            None => Err(OxiError::internal("compressed TAR without a codec")),
        },
        Fmt::Gz | Fmt::Bz2 | Fmt::Xz | Fmt::Zstd => match fmt.codec() {
            Some(codec) => streams::read_single(codec, data, stem, budget, mode),
            None => Err(OxiError::internal("single-file format without a codec")),
        },
    }
}

/// What a file-producing tool reads a blob as. A stream compressor whose
/// payload starts with a TAR header is read as a compressed TAR. Formats from
/// other families that are ZIP containers (DOCX, EPUB...) are read as ZIP.
pub(crate) fn input_format(ctx: &Ctx, blob: &Blob) -> Result<Fmt> {
    let declared = blob.format.or_else(|| ctx.format_of(blob).ok());
    let fmt = declared
        .and_then(Fmt::from_id)
        .or_else(|| Fmt::sniff(&blob.data))
        .ok_or_else(|| {
            OxiError::unsupported(
                "E-ARCHIVE-FORMAT",
                "the input is not an archive this build can read",
            )
            .with_hint(
                "supported: zip, tar, tar.gz, tar.bz2, tar.xz, tar.zst, 7z, rar, gz, bz2, xz, zst",
            )
        })?;
    Ok(upgrade_to_tar(fmt, &blob.data))
}

/// `.gz` holding a TAR becomes `.tar.gz`, and so on.
pub(crate) fn upgrade_to_tar(fmt: Fmt, data: &[u8]) -> Fmt {
    if fmt.is_single()
        && let Some(codec) = fmt.codec()
        && tarf::looks_like_tar(&streams::peek(codec, data, 512))
    {
        return Fmt::tar_with(codec);
    }
    fmt
}

/// Encoder settings.
#[derive(Debug, Default, Clone)]
pub(crate) struct WriteOpts {
    pub level: Option<u32>,
    /// AES-256 password (ZIP only).
    pub password: Option<String>,
    pub zip64: bool,
}

/// Write an archive. Returns the bytes and, for single-file formats, an output name.
pub(crate) fn write_entries(
    ctx: &Ctx,
    fmt: Fmt,
    archive: &Archive,
    opts: &WriteOpts,
) -> Result<(Vec<u8>, Option<String>)> {
    if opts.password.is_some() && fmt != Fmt::Zip {
        return Err(OxiError::usage(
            "E-ARCHIVE-ENCRYPT-FORMAT",
            format!("encryption is only supported for ZIP, not {}", fmt.id()),
        ));
    }
    let entries = &archive.entries;
    // Never write an archive that would be unsafe to extract, for example when
    // converting a hostile one.
    for e in entries {
        if let Some(refusal @ util::Refusal::Traversal) = util::check_path(&e.path) {
            return Err(util::refusal_error(refusal, &e.path));
        }
    }
    let tar = || tarf::write(ctx, entries);
    Ok(match fmt {
        Fmt::Zip => (
            zipf::write(
                ctx,
                entries,
                &zipf::ZipOptions {
                    level: opts.level,
                    password: opts.password.as_deref(),
                    zip64: opts.zip64,
                },
            )?,
            None,
        ),
        Fmt::Tar => (tar()?, None),
        Fmt::SevenZ => (sevenz::write(ctx, entries, opts.level)?, None),
        Fmt::Tgz | Fmt::Tbz2 | Fmt::Txz | Fmt::Tzst => {
            let codec = fmt
                .codec()
                .ok_or_else(|| OxiError::internal("compressed TAR without a codec"))?;
            let body = tar()?;
            ctx.check_cancelled()?;
            (
                streams::compress(codec, &body, opts.level, GzMeta::default())?,
                None,
            )
        }
        Fmt::Gz | Fmt::Bz2 | Fmt::Xz | Fmt::Zstd => {
            let codec = fmt
                .codec()
                .ok_or_else(|| OxiError::internal("single-file format without a codec"))?;
            let [entry] = entries.as_slice() else {
                return Err(single_file_error(fmt, entries.len()));
            };
            if entry.kind != EntryKind::File {
                return Err(single_file_error(fmt, entries.len()));
            }
            let base = crate::util::basename(&entry.path).to_string();
            let meta = GzMeta {
                name: (!ctx.strip_metadata && !base.is_empty()).then_some(base.as_str()),
                mtime: if ctx.strip_metadata {
                    None
                } else {
                    entry.mtime
                },
            };
            let bytes = streams::compress(codec, &entry.data, opts.level, meta)?;
            let name = (!base.is_empty()).then(|| format!("{base}.{}", fmt.id().extension()));
            (bytes, name)
        }
        Fmt::Rar => {
            return Err(OxiError::unsupported(
                "E-ARCHIVE-RAR-WRITE",
                "writing RAR archives is not supported",
            ));
        }
    })
}

fn single_file_error(fmt: Fmt, count: usize) -> OxiError {
    OxiError::usage(
        "E-ARCHIVE-SINGLE-FILE",
        format!(
            "{} holds exactly one file, but the archive has {count} entries (or a non-file entry)",
            fmt.id()
        ),
    )
    .with_hint("use tar.gz, tar.xz, zip or 7z for several files")
}
