//! ZIP reading and writing.
//!
//! The central directory is scanned in-house first: the declared entry count is
//! checked against `max_entries` before the `zip` crate allocates anything, and
//! `list` and `probe` read only the directory. Entry data is decompressed by the
//! `zip` crate, read in chunks and charged to the budget; sizes declared in
//! headers are never trusted.

use crate::model::{RawEntry, RawKind, dedup_last_wins, default_mode, dir_path};
use crate::util::{self, Budget, Mode};
use oxi_core::ir::{Entry, EntryKind};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::io::{Cursor, Write};
use zip::result::ZipError;
use zip::write::FullFileOptions;
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter};

const S_IFMT: u32 = 0o170_000;
const S_IFLNK: u32 = 0o120_000;
const S_IFDIR: u32 = 0o040_000;

fn u16_at(d: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(d.get(at..at + 2)?.try_into().ok()?))
}
fn u32_at(d: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(d.get(at..at + 4)?.try_into().ok()?))
}
fn u64_at(d: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(d.get(at..at + 8)?.try_into().ok()?))
}

/// End of central directory, resolved for ZIP64 and leading junk (self-extractors).
pub(crate) struct Eocd {
    pub count: u64,
    pub cd_start: usize,
    pub cd_size: usize,
}

fn bad_zip(what: &str) -> OxiError {
    util::corrupt(format!("ZIP {what}")).with_hint("the archive is damaged or not a ZIP file")
}

/// Locate and parse the end-of-central-directory records.
pub(crate) fn find_eocd(d: &[u8]) -> Result<Eocd> {
    if d.len() < 22 {
        return Err(util::truncated("ZIP archive"));
    }
    let last = d.len() - 22;
    let first = last.saturating_sub(65_535);
    let pos = (first..=last)
        .rev()
        .find(|&p| {
            d.get(p..p + 4) == Some(b"PK\x05\x06")
                && u16_at(d, p + 20).is_some_and(|c| p + 22 + usize::from(c) <= d.len())
        })
        .ok_or_else(|| util::truncated("ZIP archive (no end of central directory)"))?;
    let mut count = u64::from(u16_at(d, pos + 10).unwrap_or(0));
    let mut cd_size = u64::from(u32_at(d, pos + 12).unwrap_or(0));
    let mut cd_offset = u64::from(u32_at(d, pos + 16).unwrap_or(0));
    let mut cd_end_actual = pos as u64;
    let wants64 = count == 0xFFFF || cd_size == 0xFFFF_FFFF || cd_offset == 0xFFFF_FFFF;
    if let Some(loc) = pos.checked_sub(20)
        && d.get(loc..loc + 4) == Some(b"PK\x06\x07")
    {
        let rec = u64_at(d, loc + 8).ok_or_else(|| bad_zip("ZIP64 locator is cut short"))?;
        // The record may sit before its stated offset if junk was prepended.
        let rec = usize::try_from(rec)
            .ok()
            .filter(|&r| d.get(r..r + 4) == Some(b"PK\x06\x06"))
            .or_else(|| {
                loc.checked_sub(56)
                    .filter(|&r| d.get(r..r + 4) == Some(b"PK\x06\x06"))
            });
        match rec {
            Some(r) => {
                count = u64_at(d, r + 32).ok_or_else(|| bad_zip("ZIP64 record is cut short"))?;
                cd_size = u64_at(d, r + 40).ok_or_else(|| bad_zip("ZIP64 record is cut short"))?;
                cd_offset =
                    u64_at(d, r + 48).ok_or_else(|| bad_zip("ZIP64 record is cut short"))?;
                cd_end_actual = r as u64;
            }
            None if wants64 => return Err(bad_zip("ZIP64 record is missing")),
            None => {}
        }
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| bad_zip("central directory size overflows"))?;
    let cd_start = if cd_end == cd_end_actual {
        cd_offset
    } else if cd_end < cd_end_actual {
        cd_end_actual - cd_size
    } else {
        return Err(util::truncated("ZIP central directory"));
    };
    let cd_start =
        usize::try_from(cd_start).map_err(|_| bad_zip("central directory offset overflows"))?;
    let cd_size =
        usize::try_from(cd_size).map_err(|_| bad_zip("central directory size overflows"))?;
    if cd_start.checked_add(cd_size).is_none_or(|e| e > d.len()) {
        return Err(util::truncated("ZIP central directory"));
    }
    Ok(Eocd {
        count,
        cd_start,
        cd_size,
    })
}

/// One central-directory record.
pub(crate) struct CdEntry {
    pub name: Vec<u8>,
    pub utf8: bool,
    pub encrypted: bool,
    pub csize: u64,
    pub usize: u64,
    pub unix_mode: Option<u32>,
    pub dos_dir: bool,
    pub mtime: Option<i64>,
}

/// Parse the central directory. Call only after the declared count passed the
/// entry limit.
pub(crate) fn parse_cd(d: &[u8], eocd: &Eocd, budget: &Budget<'_>) -> Result<Vec<CdEntry>> {
    let cd = d
        .get(eocd.cd_start..eocd.cd_start + eocd.cd_size)
        .ok_or_else(|| util::truncated("ZIP central directory"))?;
    if eocd.count.saturating_mul(46) > cd.len() as u64 {
        return Err(bad_zip(
            "declares more entries than its central directory holds",
        ));
    }
    let mut out = Vec::new();
    let mut p = 0usize;
    for _ in 0..eocd.count {
        budget.ctx.check_cancelled()?;
        if cd.get(p..p + 4) != Some(b"PK\x01\x02") {
            return Err(bad_zip("central directory record is malformed"));
        }
        let cut = || bad_zip("central directory record is cut short");
        let made_by = u16_at(cd, p + 4).ok_or_else(cut)?;
        let flags = u16_at(cd, p + 8).ok_or_else(cut)?;
        let time = u16_at(cd, p + 12).ok_or_else(cut)?;
        let date = u16_at(cd, p + 14).ok_or_else(cut)?;
        let mut csize = u64::from(u32_at(cd, p + 20).ok_or_else(cut)?);
        let mut usize_ = u64::from(u32_at(cd, p + 24).ok_or_else(cut)?);
        let name_len = usize::from(u16_at(cd, p + 28).ok_or_else(cut)?);
        let extra_len = usize::from(u16_at(cd, p + 30).ok_or_else(cut)?);
        let comment_len = usize::from(u16_at(cd, p + 32).ok_or_else(cut)?);
        let ext_attr = u32_at(cd, p + 38).ok_or_else(cut)?;
        let name = cd.get(p + 46..p + 46 + name_len).ok_or_else(cut)?.to_vec();
        let extra_start = p + 46 + name_len;
        let extra = cd
            .get(extra_start..extra_start + extra_len)
            .ok_or_else(cut)?;
        let mut mtime = util::dos_to_epoch(date, time);
        let mut aes = false;
        let mut q = 0usize;
        while q + 4 <= extra.len() {
            let id = u16_at(extra, q).unwrap_or(0);
            let len = usize::from(u16_at(extra, q + 2).unwrap_or(0));
            let Some(body) = extra.get(q + 4..q + 4 + len) else {
                break;
            };
            match id {
                0x0001 => {
                    let mut r = 0usize;
                    if usize_ == 0xFFFF_FFFF {
                        if let Some(v) = u64_at(body, r) {
                            usize_ = v;
                        }
                        r += 8;
                    }
                    if csize == 0xFFFF_FFFF
                        && let Some(v) = u64_at(body, r)
                    {
                        csize = v;
                    }
                }
                0x5455 => {
                    if body.first().is_some_and(|f| f & 1 != 0)
                        && let Some(t) = u32_at(body, 1)
                    {
                        mtime = Some(i64::from(t));
                    }
                }
                0x9901 => aes = true,
                _ => {}
            }
            q += 4 + len;
        }
        let unix = (made_by >> 8 == 3 && ext_attr >> 16 != 0).then_some(ext_attr >> 16);
        out.push(CdEntry {
            name,
            utf8: flags & 0x0800 != 0,
            encrypted: flags & 1 != 0 || aes,
            csize,
            usize: usize_,
            unix_mode: unix,
            dos_dir: ext_attr & 0x10 != 0,
            mtime,
        });
        p = extra_start + extra_len + comment_len;
    }
    Ok(out)
}

fn kind_of(name: &str, unix_mode: Option<u32>, dos_dir: bool) -> RawKind {
    let ty = unix_mode.map(|m| m & S_IFMT);
    match ty {
        Some(S_IFLNK) => RawKind::Symlink(String::new()),
        Some(S_IFDIR) => RawKind::Dir,
        Some(0o020_000) => RawKind::Special("char-device"),
        Some(0o060_000) => RawKind::Special("block-device"),
        Some(0o010_000) => RawKind::Special("fifo"),
        Some(0o140_000) => RawKind::Special("socket"),
        _ if name.ends_with('/') || name.ends_with('\\') || dos_dir => RawKind::Dir,
        _ => RawKind::File,
    }
}

/// List from the central directory only. Symlink targets are not read.
pub(crate) fn list(d: &[u8], budget: &Budget<'_>) -> Result<Vec<RawEntry>> {
    let eocd = find_eocd(d)?;
    budget.expect_entries(eocd.count)?;
    let cd = parse_cd(d, &eocd, budget)?;
    let mut out = Vec::with_capacity(cd.len());
    for c in cd {
        budget.add_entry()?;
        let name = if c.utf8 {
            util::name_string(&c.name)
        } else {
            cp437(&c.name)
        };
        let kind = kind_of(&name, c.unix_mode, c.dos_dir);
        let mut e = RawEntry::new(
            if kind == RawKind::Dir {
                dir_path(&name)
            } else {
                name
            },
            kind,
        );
        e.mode = c.unix_mode.map(|m| m & 0o7777);
        e.mtime = c.mtime;
        e.size = c.usize;
        e.compressed = Some(c.csize);
        e.encrypted = c.encrypted;
        out.push(e);
    }
    Ok(out)
}

/// Names without the UTF-8 flag are code page 437; ASCII is the common case.
fn cp437(bytes: &[u8]) -> String {
    if bytes.is_ascii() {
        return util::name_string(bytes);
    }
    const HIGH: &str = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u{a0}";
    let table: Vec<char> = HIGH.chars().collect();
    bytes
        .iter()
        .map(|&b| {
            if b < 0x80 {
                char::from(b)
            } else {
                table.get(usize::from(b - 0x80)).copied().unwrap_or('?')
            }
        })
        .collect()
}

fn zip_error(e: ZipError, what: &str) -> OxiError {
    match e {
        ZipError::Io(io) => util::map_io(io, what),
        ZipError::InvalidPassword => util::wrong_password(what),
        ZipError::UnsupportedArchive(msg) if msg.to_ascii_lowercase().contains("password") => {
            util::encrypted(what)
        }
        ZipError::UnsupportedArchive(msg) => {
            util::unsupported("E-ARCHIVE-UNSUPPORTED", format!("{what}: {msg}"))
        }
        ZipError::CompressionMethodNotSupported(m) => util::unsupported(
            "E-ARCHIVE-UNSUPPORTED-METHOD",
            format!("{what} uses ZIP compression method {m}, which this build cannot decompress"),
        )
        .with_hint("supported methods are stored and deflate"),
        other => util::corrupt(format!("{what}: {other}")),
    }
}

/// Read entries with their data (or verify them).
pub(crate) fn read(d: &[u8], budget: &Budget<'_>, mode: Mode) -> Result<Vec<RawEntry>> {
    if mode == Mode::List {
        return list(d, budget);
    }
    let ctx = budget.ctx;
    let eocd = find_eocd(d)?;
    budget.expect_entries(eocd.count)?;
    // The scan also rejects a count the directory cannot hold.
    parse_cd(d, &eocd, budget)?;
    let mut za = ZipArchive::new(Cursor::new(d)).map_err(|e| zip_error(e, "ZIP archive"))?;
    let total = za.len();
    budget.expect_entries(total as u64)?;
    let mut out = Vec::with_capacity(total.min(4096));
    for i in 0..total {
        budget.add_entry()?;
        let (name, encrypted, unix_mode, dos_dir, mtime, csize) = {
            let f = za.by_index_raw(i).map_err(|e| zip_error(e, "ZIP entry"))?;
            let name = match f.name() {
                Ok(n) => n.into_owned(),
                Err(_) => util::name_string(f.name_raw()),
            };
            let ut = f.extra_data_fields().find_map(|x| match x {
                zip::ExtraField::ExtendedTimestamp(ts) => ts.mod_time(),
                _ => None,
            });
            let dos = f
                .last_modified()
                .and_then(|t| util::dos_to_epoch(t.datepart(), t.timepart()));
            (
                name,
                f.encrypted(),
                f.unix_mode(),
                f.external_attributes() & 0x10 != 0 && f.unix_mode().is_none(),
                ut.map(i64::from).or(dos),
                f.compressed_size(),
            )
        };
        let what = format!("ZIP entry `{}`", name.chars().take(200).collect::<String>());
        let kind = kind_of(&name, unix_mode, dos_dir || name.ends_with('/'));
        let mut e = RawEntry::new(
            if kind == RawKind::Dir {
                dir_path(&name)
            } else {
                name
            },
            kind,
        );
        e.mode = unix_mode.map(|m| m & 0o7777);
        e.mtime = mtime;
        e.compressed = Some(csize);
        e.encrypted = encrypted;
        let needs_data = matches!(e.kind, RawKind::File | RawKind::Symlink(_));
        if needs_data {
            let mut file = if encrypted {
                let pw = ctx
                    .password
                    .as_deref()
                    .ok_or_else(|| util::encrypted(&what))?;
                za.by_index_decrypt(i, pw.as_bytes())
                    .map_err(|e| zip_error(e, &what))?
            } else {
                za.by_index(i).map_err(|e| zip_error(e, &what))?
            };
            let is_link = matches!(e.kind, RawKind::Symlink(_));
            let keep = mode.keeps() || is_link;
            let (data, size) =
                util::drain(&mut file, budget, keep, true, &what).map_err(|err| {
                    if encrypted && err.code == "E-ARCHIVE-CHECKSUM" {
                        err.with_hint("the archive is damaged, or the password is wrong")
                    } else {
                        err
                    }
                })?;
            e.size = size;
            if is_link {
                if data.len() > util::MAX_LINK_TARGET {
                    return Err(util::corrupt(format!(
                        "{what} has a symlink target that is too long"
                    )));
                }
                e.kind = RawKind::Symlink(util::name_string(&data));
            } else {
                e.data = Bytes::from(data);
            }
        }
        ctx.progress(i as u64 + 1, total as u64, "entry");
        out.push(e);
    }
    Ok(out)
}

/// DOS time for Unix seconds, clamped to the DOS range (1980-2107).
fn dos_time(t: i64) -> DateTime {
    let (y, mo, d, h, mi, s) = util::civil_from_epoch(t);
    if y < 1980 {
        return DateTime::DEFAULT;
    }
    let y = y.min(2107);
    u16::try_from(y)
        .ok()
        .and_then(|y| {
            DateTime::from_date_and_time(y, mo as u8, d as u8, h as u8, mi as u8, s as u8).ok()
        })
        .unwrap_or(DateTime::DEFAULT)
}

/// ZIP writing options.
pub(crate) struct ZipOptions<'a> {
    /// Deflate level 0-9 (0 stores).
    pub level: Option<u32>,
    /// Encrypt every entry with AES-256 using this password.
    pub password: Option<&'a str>,
    /// Write ZIP64 records for every entry.
    pub zip64: bool,
}

/// Write entries as a ZIP. Duplicate paths keep the last entry (with a warning).
/// Unix permissions (`& 0o777`) and an extended-timestamp field are stored, so
/// modes and whole-second mtimes survive; no other varying field is written.
/// AES salts are random, so encrypted output is never byte-identical.
pub(crate) fn write(ctx: &Ctx, entries: &[Entry], opts: &ZipOptions<'_>) -> Result<Vec<u8>> {
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let fail = |e: ZipError| OxiError::internal(format!("ZIP writing failed: {e}"));
    let unique = dedup_last_wins(ctx, entries);
    let total = unique.len() as u64;
    for (i, e) in unique.into_iter().enumerate() {
        ctx.check_cancelled()?;
        let name = e.path.trim_end_matches('/');
        if name.is_empty() {
            return Err(OxiError::usage(
                "E-ARCHIVE-NAME-EMPTY",
                "an entry has an empty path",
            ));
        }
        if name.len() > usize::from(u16::MAX) {
            return Err(OxiError::usage(
                "E-ARCHIVE-NAME-TOO-LONG",
                "a ZIP entry name is longer than 65,535 bytes",
            ));
        }
        let mtime = e.mtime.unwrap_or(ctx.now_epoch);
        let mode = e.mode.unwrap_or_else(|| default_mode(&e.kind));
        let method = match opts.level {
            Some(0) => CompressionMethod::Stored,
            _ => CompressionMethod::Deflated,
        };
        let mut o: FullFileOptions<'_, '_> = FullFileOptions::default()
            .last_modified_time(dos_time(mtime))
            .compression_method(method)
            .unix_permissions(mode)
            // Always Unix, so modes are kept and the bytes are the same when run on Windows.
            .system(zip::System::Unix)
            .large_file(opts.zip64 || e.data.len() as u64 >= 0xFFFF_FFFF);
        if method == CompressionMethod::Deflated {
            o = o.compression_level(Some(i64::from(opts.level.unwrap_or(6).clamp(1, 9))));
        }
        if let Ok(t) = u32::try_from(mtime) {
            o = o
                .with_extended_timestamp(Some(t), None, None)
                .map_err(fail)?;
        }
        if let Some(pw) = opts.password {
            o = o.with_aes_encryption(zip::AesMode::Aes256, pw);
        }
        match &e.kind {
            EntryKind::File => {
                w.start_file(name, o).map_err(fail)?;
                w.write_all(&e.data)
                    .map_err(|err| OxiError::internal(format!("ZIP writing failed: {err}")))?;
            }
            EntryKind::Dir => w.add_directory(format!("{name}/"), o).map_err(fail)?,
            EntryKind::Symlink(t) => w.add_symlink(name, t, o).map_err(fail)?,
        }
        ctx.progress(i as u64 + 1, total, "entry");
    }
    Ok(w.finish().map_err(fail)?.into_inner())
}
