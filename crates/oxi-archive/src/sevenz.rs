//! 7z reading and writing through `sevenz-rust2` (pure Rust; LZMA, LZMA2, copy,
//! BCJ filters and AES-256 headers). BZip2, Deflate, PPMd and Zstandard coders are
//! not compiled in, because their implementations need C code or a disallowed licence.

use crate::model::{RawEntry, RawKind, default_mode, dir_path};
use crate::util::{self, Budget, Mode};
use oxi_core::ir::{Entry, EntryKind};
use oxi_core::{Ctx, OxiError, Result};
use sevenz_rust2::encoder_options::{EncoderOptions, Lzma2Options};
use sevenz_rust2::{
    Archive, ArchiveEntry, ArchiveReader, ArchiveWriter, EncoderConfiguration, EncoderMethod,
    Error, NtTime, Password,
};
use std::collections::{HashMap, VecDeque};
use std::io::Cursor;

/// Windows attribute flag that says the high 16 bits hold a Unix mode (p7zip).
const UNIX_EXTENSION: u32 = 0x8000;
const ATTR_DIRECTORY: u32 = 0x10;
const ATTR_ARCHIVE: u32 = 0x20;
const S_IFMT: u32 = 0o170_000;
const S_IFLNK: u32 = 0o120_000;
const S_IFDIR: u32 = 0o040_000;
const S_IFREG: u32 = 0o100_000;
/// 100-ns ticks between 1601-01-01 and 1970-01-01.
const NT_UNIX_OFFSET: i64 = 116_444_736_000_000_000;

fn password(ctx: &Ctx) -> Password {
    ctx.password
        .as_deref()
        .map_or_else(Password::empty, Password::new)
}

fn map_error(e: Error, what: &str, has_password: bool) -> OxiError {
    match e {
        Error::PasswordRequired => util::encrypted(what),
        Error::MaybeBadPassword(_) => util::wrong_password(what),
        Error::ChecksumVerificationFailed if has_password => {
            util::checksum(what).with_hint("the archive is damaged, or the password is wrong")
        }
        Error::ChecksumVerificationFailed | Error::NextHeaderCrcMismatch => util::checksum(what),
        Error::Io(io, _) => util::map_io(io, what),
        Error::UnsupportedCompressionMethod(m) => util::unsupported(
            "E-ARCHIVE-UNSUPPORTED-METHOD",
            format!("{what} uses the 7z coder {m}, which this build cannot decompress"),
        )
        .with_hint("supported coders are LZMA, LZMA2, copy, BCJ filters and AES-256"),
        Error::Unsupported(m) => util::unsupported("E-ARCHIVE-UNSUPPORTED", format!("{what}: {m}")),
        Error::EntryLimitExceeded { actual, max } => OxiError::limit(
            "entries",
            format!("archive has {actual} entries; the limit is {max}"),
        ),
        Error::MaxMemLimited { .. } => OxiError::limit(
            "memory",
            format!("{what} needs more decoder memory than allowed"),
        ),
        other => util::corrupt(format!("{what}: {other}")),
    }
}

fn mode_of(e: &ArchiveEntry) -> Option<u32> {
    let a = e.windows_attributes;
    (e.has_windows_attributes && a & UNIX_EXTENSION != 0 && a >> 16 != 0).then_some(a >> 16)
}

fn mtime_of(e: &ArchiveEntry) -> Option<i64> {
    if !e.has_last_modified_date {
        return None;
    }
    let ticks = i64::try_from(u64::from(e.last_modified_date)).ok()?;
    Some((ticks - NT_UNIX_OFFSET).div_euclid(10_000_000))
}

fn kind_of(e: &ArchiveEntry) -> RawKind {
    let unix = mode_of(e).map(|m| m & S_IFMT);
    if e.is_directory || unix == Some(S_IFDIR) {
        RawKind::Dir
    } else if unix == Some(S_IFLNK) {
        RawKind::Symlink(String::new())
    } else {
        RawKind::File
    }
}

fn open_archive(d: &[u8], budget: &Budget<'_>) -> Result<Archive> {
    let has_password = budget.ctx.password.is_some();
    let archive = Archive::read(&mut Cursor::new(d), &password(budget.ctx))
        .map_err(|e| map_error(e, "7z archive", has_password))?;
    budget.expect_entries(archive.files.len() as u64)?;
    Ok(archive)
}

fn raw_entry(f: &ArchiveEntry) -> RawEntry {
    let kind = kind_of(f);
    let mut e = RawEntry::new(
        if kind == RawKind::Dir {
            dir_path(&f.name)
        } else {
            f.name.clone()
        },
        kind,
    );
    e.mode = mode_of(f).map(|m| m & 0o7777);
    e.mtime = mtime_of(f);
    e.size = f.size;
    e.compressed = Some(f.compressed_size);
    e
}

/// List from the header only (the header itself may be compressed; it is
/// decoded under the crate's memory limit).
pub(crate) fn list(d: &[u8], budget: &Budget<'_>) -> Result<Vec<RawEntry>> {
    let archive = open_archive(d, budget)?;
    let mut out = Vec::with_capacity(archive.files.len());
    for (i, f) in archive.files.iter().enumerate() {
        budget.add_entry()?;
        let mut e = raw_entry(f);
        e.encrypted = archive.is_file_encrypted(i);
        out.push(e);
    }
    Ok(out)
}

/// Read entries with their data (or verify them).
pub(crate) fn read(d: &[u8], budget: &Budget<'_>, mode: Mode) -> Result<Vec<RawEntry>> {
    if mode == Mode::List {
        return list(d, budget);
    }
    let ctx = budget.ctx;
    let has_password = ctx.password.is_some();
    let archive = open_archive(d, budget)?;
    let total = archive.files.len() as u64;
    let encrypted: Vec<bool> = (0..archive.files.len())
        .map(|i| archive.is_file_encrypted(i))
        .collect();
    // The reader visits entries with data first and empty ones after; remember
    // the stored order so it can be restored.
    let mut order: HashMap<String, VecDeque<usize>> = HashMap::new();
    for (i, f) in archive.files.iter().enumerate() {
        order.entry(f.name.clone()).or_default().push_back(i);
    }
    if encrypted.iter().any(|&e| e) && !has_password {
        return Err(util::encrypted("7z archive"));
    }
    let mut reader = ArchiveReader::from_archive(archive, Cursor::new(d), password(ctx));
    reader.set_thread_count(1);
    let mut out: Vec<(usize, RawEntry)> = Vec::new();
    let mut failure: Option<OxiError> = None;
    let result = reader.for_each_entries(|f, r| {
        let step = (|| -> Result<(usize, RawEntry)> {
            budget.add_entry()?;
            let index = order
                .get_mut(&f.name)
                .and_then(VecDeque::pop_front)
                .unwrap_or(usize::MAX);
            let mut e = raw_entry(f);
            e.encrypted = encrypted.get(index).copied().unwrap_or(false);
            let what = format!(
                "7z entry `{}`",
                f.name.chars().take(200).collect::<String>()
            );
            if matches!(e.kind, RawKind::File | RawKind::Symlink(_)) {
                let is_link = matches!(e.kind, RawKind::Symlink(_));
                let (data, size) = util::drain(r, budget, mode.keeps() || is_link, true, &what)?;
                e.size = size;
                if is_link {
                    if data.len() > util::MAX_LINK_TARGET {
                        return Err(util::corrupt(format!(
                            "{what} has a symlink target that is too long"
                        )));
                    }
                    e.kind = RawKind::Symlink(util::name_string(&data));
                } else {
                    e.data = data.into();
                }
            }
            Ok((index, e))
        })();
        match step {
            Ok(e) => {
                ctx.progress(out.len() as u64 + 1, total, "entry");
                out.push(e);
                Ok(true)
            }
            Err(err) => {
                failure = Some(err);
                Err(Error::Other("stopped".into()))
            }
        }
    });
    if let Some(err) = failure {
        return Err(err);
    }
    result.map_err(|e| map_error(e, "7z archive", has_password))?;
    out.sort_by_key(|(i, _)| *i);
    Ok(out.into_iter().map(|(_, e)| e).collect())
}

/// Write entries as a 7z archive, one LZMA2 block per file. Unix modes are kept
/// in the high bits of the attributes (as p7zip does) and symlinks are stored
/// as files with an `S_IFLNK` mode whose content is the target.
pub(crate) fn write(ctx: &Ctx, entries: &[Entry], level: Option<u32>) -> Result<Vec<u8>> {
    let fail = |e: Error| OxiError::internal(format!("7z writing failed: {e}"));
    let mut w = ArchiveWriter::new(Cursor::new(Vec::new())).map_err(fail)?;
    w.set_content_methods(vec![
        EncoderConfiguration::new(EncoderMethod::LZMA2).with_options(EncoderOptions::Lzma2(
            Lzma2Options::from_level(level.unwrap_or(6).min(9)),
        )),
    ]);
    let total = entries.len() as u64;
    for (i, e) in entries.iter().enumerate() {
        ctx.check_cancelled()?;
        let name = e.path.trim_end_matches('/');
        if name.is_empty() {
            return Err(OxiError::usage(
                "E-ARCHIVE-NAME-EMPTY",
                "an entry has an empty path",
            ));
        }
        let mode = e.mode.unwrap_or_else(|| default_mode(&e.kind)) & 0o7777;
        let (mut entry, data, ty, dos) = match &e.kind {
            EntryKind::File => (
                ArchiveEntry::new_file(name),
                Some(e.data.to_vec()),
                S_IFREG,
                ATTR_ARCHIVE,
            ),
            EntryKind::Dir => (
                ArchiveEntry::new_directory(name),
                None,
                S_IFDIR,
                ATTR_DIRECTORY,
            ),
            EntryKind::Symlink(t) => (
                ArchiveEntry::new_file(name),
                Some(t.as_bytes().to_vec()),
                S_IFLNK,
                ATTR_ARCHIVE,
            ),
        };
        entry.has_windows_attributes = true;
        entry.windows_attributes = dos | UNIX_EXTENSION | ((ty | mode) << 16);
        let mtime = e.mtime.unwrap_or(ctx.now_epoch);
        if let Some(ticks) = mtime
            .checked_mul(10_000_000)
            .and_then(|t| t.checked_add(NT_UNIX_OFFSET))
            .and_then(|t| u64::try_from(t).ok())
        {
            entry.has_last_modified_date = true;
            entry.last_modified_date = NtTime::from(ticks);
        }
        match data {
            Some(bytes) if !bytes.is_empty() => {
                w.push_archive_entry(entry, Some(Cursor::new(bytes)))
                    .map_err(fail)?;
            }
            _ => {
                w.push_archive_entry::<Cursor<Vec<u8>>>(entry, None)
                    .map_err(fail)?;
            }
        }
        ctx.progress(i as u64 + 1, total, "entry");
    }
    w.finish()
        .map(Cursor::into_inner)
        .map_err(|e| OxiError::internal(format!("7z writing failed: {e}")))
}
