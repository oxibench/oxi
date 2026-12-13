//! RAR extraction through `rars` (pure Rust, Apache-2.0; RAR 1.3 to RAR 7).
//!
//! `rars` decodes each member into memory, so its own output limits are set to
//! what the budget still allows before every call: nothing larger than the
//! remaining decompression allowance is ever allocated. Legacy DOS times are
//! read as UTC (the crate's local-time conversion would read the system zone).

use crate::model::{RawEntry, RawKind, dir_path};
use crate::util::{self, Budget, Mode};
use oxi_core::{OxiError, Result};
use rars::{ArchiveReadOptions, ArchiveReader, AttrSource, Error, ErrorKind, StoredTimestamp};

const S_IFMT: u64 = 0o170_000;
const S_IFLNK: u64 = 0o120_000;

fn map_error(e: &Error, what: &str) -> OxiError {
    let text = e.to_string();
    match e.kind() {
        ErrorKind::PasswordRequired => util::encrypted(what),
        ErrorKind::BadPassword => util::wrong_password(what),
        ErrorKind::ChecksumMismatch => util::checksum(what),
        ErrorKind::ResourceLimit => OxiError::limit(
            "decompressed",
            format!("{what}: {text}; this looks like a decompression bomb"),
        ),
        ErrorKind::Cancelled => OxiError::cancelled(),
        // No RAR signature at all: the input is not a RAR archive (or is cut short).
        _ if matches!(e.root_cause(), Error::UnsupportedSignature) => {
            util::corrupt(format!("{what}: no RAR signature"))
        }
        ErrorKind::UnsupportedFormat | ErrorKind::UnsupportedFeature => {
            util::unsupported("E-ARCHIVE-UNSUPPORTED", format!("{what}: {text}"))
        }
        _ if matches!(e.root_cause(), Error::TooShort) => util::truncated(what),
        _ if text.to_ascii_lowercase().contains("truncat") || text.contains("cut short") => {
            util::truncated(what)
        }
        _ => util::corrupt(format!("{what}: {text}")),
    }
}

fn options<'a>(budget: &Budget<'_>, password: Option<&'a [u8]>) -> ArchiveReadOptions<'a> {
    let remaining = budget.remaining();
    let max_headers = budget
        .ctx
        .limits
        .max_entries
        .saturating_mul(2)
        .saturating_add(64);
    ArchiveReadOptions::with_optional_password(password)
        .with_threads(1)
        .with_max_header_count(max_headers)
        .with_max_member_output_bytes(remaining)
        .with_max_total_output_bytes(remaining)
}

fn mtime(t: Option<StoredTimestamp>) -> Option<i64> {
    match t? {
        StoredTimestamp::UnixSeconds(s) => Some(i64::from(s)),
        StoredTimestamp::DosLocal(raw) => util::dos_to_epoch((raw >> 16) as u16, raw as u16),
        _ => None,
    }
}

/// Read a RAR archive. Multi-volume sets are not supported (one input, one volume).
pub(crate) fn read(d: &[u8], budget: &Budget<'_>, mode: Mode) -> Result<Vec<RawEntry>> {
    let ctx = budget.ctx;
    let password = ctx.password.as_deref().map(str::as_bytes);
    let archive = ArchiveReader::read_with_options(d, options(budget, password))
        .map_err(|e| map_error(&e, "RAR archive"))?;
    if let Some(cut) = archive.truncation() {
        if !cut.members_complete {
            return Err(util::truncated("RAR archive"));
        }
        ctx.warn(
            "W-ARCHIVE-TRUNCATED",
            "the RAR archive ends early, after its last member",
        );
    }
    let members: Vec<rars::ArchiveMember> = archive.members().collect();
    budget.expect_entries(members.len() as u64)?;
    let total = members.len() as u64;
    let mut out = Vec::with_capacity(members.len());
    let mut payloads = Vec::new();
    for (i, m) in members.iter().enumerate() {
        budget.add_entry()?;
        let meta = &m.meta;
        let name = util::name_string(&meta.name);
        let unix = meta.attr_source() == AttrSource::Unix;
        let kind = if meta.is_directory {
            RawKind::Dir
        } else if let Some(link) = m.readable_redirection() {
            let target = util::name_string(&link.target_name);
            match link.redirection_type {
                1..=3 => RawKind::Symlink(target),
                _ => RawKind::HardLink(target),
            }
        } else if unix && meta.file_attr & S_IFMT == S_IFLNK {
            RawKind::Symlink(String::new())
        } else {
            RawKind::File
        };
        if meta.is_split_before || meta.is_split_after {
            return Err(util::unsupported(
                "E-ARCHIVE-UNSUPPORTED",
                "multi-volume RAR archives are not supported",
            ));
        }
        let mut e = RawEntry::new(
            if kind == RawKind::Dir {
                dir_path(&name)
            } else {
                name
            },
            kind,
        );
        e.mode = unix.then_some((meta.file_attr & 0o7777) as u32);
        e.mtime = mtime(meta.stored_modification_time());
        e.size = meta.unpacked_size;
        e.compressed = Some(meta.packed_size);
        e.encrypted = meta.is_encrypted;
        let wants = match &e.kind {
            RawKind::File => mode != Mode::List,
            RawKind::Symlink(t) => t.is_empty() && mode != Mode::List,
            _ => false,
        };
        if wants && meta.has_payload() {
            if e.encrypted && password.is_none() {
                return Err(util::encrypted("RAR archive"));
            }
            payloads.push(i);
        }
        ctx.progress(i as u64 + 1, total, "entry");
        out.push(e);
    }
    if !payloads.is_empty() {
        ctx.check_cancelled()?;
        let data = archive
            .read_members_at_with_options(&payloads, options(budget, password))
            .map_err(|e| map_error(&e, "RAR archive"))?;
        for (&i, bytes) in payloads.iter().zip(data) {
            let bytes = bytes.unwrap_or_default();
            budget.charge(bytes.len())?;
            let Some(e) = out.get_mut(i) else { continue };
            e.size = bytes.len() as u64;
            match &e.kind {
                RawKind::Symlink(_) => {
                    if bytes.len() > util::MAX_LINK_TARGET {
                        return Err(util::corrupt("a RAR symlink target is too long"));
                    }
                    e.kind = RawKind::Symlink(util::name_string(&bytes));
                }
                _ if mode.keeps() => e.data = bytes.into(),
                _ => {}
            }
        }
    }
    Ok(out)
}
