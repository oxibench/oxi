//! TAR reading and writing (ustar, POSIX pax and GNU long names).
//!
//! Written in-house so that every header field is bounded: sizes are parsed
//! with overflow checks (negative base-256 sizes are refused), GNU long names
//! and pax headers are capped, sparse files are refused, and data is read in
//! chunks rather than allocated from the declared size.

use crate::model::{RawEntry, RawKind, dir_path};
use crate::util::{self, Budget, Mode};
use oxi_core::ir::{Entry, EntryKind};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::io::Read;

const BLOCK: usize = 512;
/// Largest GNU long-name or long-link record accepted.
const MAX_LONG_NAME: u64 = 64 * 1024;
/// Largest pax extended header accepted.
const MAX_PAX: u64 = 1 << 20;

fn field(h: &[u8; BLOCK], start: usize, len: usize) -> &[u8] {
    h.get(start..start + len).unwrap_or_default()
}

fn cstr(bytes: &[u8]) -> &[u8] {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    bytes.get(..end).unwrap_or_default()
}

/// Parse an octal or base-256 numeric field. Negative base-256 values are
/// returned as negative numbers; the caller decides whether they are allowed.
fn number(bytes: &[u8]) -> Result<i128> {
    if let Some(&first) = bytes.first()
        && first & 0x80 != 0
    {
        // Base-256: two's complement, big-endian, top bit is the marker.
        let negative = first & 0x40 != 0;
        let mut v: i128 = i128::from(first & 0x3f);
        if negative {
            v -= 0x40;
        }
        for &b in bytes.get(1..).unwrap_or_default() {
            v = v
                .checked_mul(256)
                .and_then(|v| v.checked_add(i128::from(b)))
                .ok_or_else(|| util::corrupt("TAR numeric field overflows"))?;
        }
        return Ok(v);
    }
    let text = cstr(bytes);
    let mut v: i128 = 0;
    let mut seen = false;
    for &b in text {
        match b {
            b'0'..=b'7' => {
                seen = true;
                v = v
                    .checked_mul(8)
                    .and_then(|v| v.checked_add(i128::from(b - b'0')))
                    .ok_or_else(|| util::corrupt("TAR numeric field overflows"))?;
            }
            b' ' if !seen => {}
            b' ' => break,
            _ => return Err(util::corrupt("TAR header has a malformed number")),
        }
    }
    Ok(v)
}

fn header_checksum_ok(h: &[u8; BLOCK]) -> bool {
    let Ok(stored) = number(field(h, 148, 8)) else {
        return false;
    };
    let mut unsigned: i128 = 0;
    let mut signed: i128 = 0;
    for (i, &b) in h.iter().enumerate() {
        let b = if (148..156).contains(&i) { b' ' } else { b };
        unsigned += i128::from(b);
        signed += i128::from(b as i8);
    }
    stored == unsigned || stored == signed
}

/// Whether a block looks like a TAR header (used to tell `.tar.gz` from `.gz`).
pub(crate) fn looks_like_tar(block: &[u8]) -> bool {
    let Some(h) = block
        .get(..BLOCK)
        .and_then(|b| <&[u8; BLOCK]>::try_from(b).ok())
    else {
        return false;
    };
    h.iter().any(|&b| b != 0) && header_checksum_ok(h)
}

/// Fill a block. `Ok(false)` on a clean end of input before the first byte.
fn read_block(r: &mut dyn Read, buf: &mut [u8; BLOCK]) -> Result<bool> {
    let mut filled = 0;
    while filled < BLOCK {
        let slot = buf.get_mut(filled..).unwrap_or_default();
        match r.read(slot) {
            Ok(0) if filled == 0 => return Ok(false),
            Ok(0) => return Err(util::truncated("TAR header")),
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(util::map_io(e, "TAR archive")),
        }
    }
    Ok(true)
}

fn padding(size: u64) -> u64 {
    (BLOCK as u64 - size % BLOCK as u64) % BLOCK as u64
}

#[derive(Default)]
struct Pending {
    path: Option<Vec<u8>>,
    link: Option<Vec<u8>>,
    size: Option<u64>,
    mtime: Option<i64>,
}

fn parse_pax(data: &[u8], p: &mut Pending) -> Result<()> {
    let bad = || util::corrupt("TAR pax header is malformed");
    let mut rest = data;
    while !rest.is_empty() {
        if rest.iter().all(|&b| b == 0) {
            break;
        }
        let space = rest.iter().position(|&b| b == b' ').ok_or_else(bad)?;
        let len_text =
            std::str::from_utf8(rest.get(..space).unwrap_or_default()).map_err(|_| bad())?;
        let len: usize = len_text.parse().map_err(|_| bad())?;
        if len <= space + 1 || len > rest.len() {
            return Err(bad());
        }
        let record = rest.get(space + 1..len).ok_or_else(bad)?;
        let record = record.strip_suffix(b"\n").ok_or_else(bad)?;
        let eq = record.iter().position(|&b| b == b'=').ok_or_else(bad)?;
        let key = record.get(..eq).unwrap_or_default();
        let value = record.get(eq + 1..).unwrap_or_default();
        match key {
            b"path" => p.path = Some(value.to_vec()),
            b"linkpath" => p.link = Some(value.to_vec()),
            b"size" => {
                let s = std::str::from_utf8(value).map_err(|_| bad())?;
                p.size = Some(s.parse().map_err(|_| bad())?);
            }
            b"mtime" => {
                let s = std::str::from_utf8(value).map_err(|_| bad())?;
                let whole = s.split('.').next().unwrap_or(s);
                p.mtime = whole.parse().ok();
            }
            _ => {}
        }
        rest = rest.get(len..).unwrap_or_default();
    }
    Ok(())
}

/// Read a TAR stream.
///
/// `charge` says whether entry data counts against the decompression budget:
/// true for a plain TAR, false when the stream is already counted by a
/// [`Charging`](crate::util::Charging) decompressor underneath.
pub(crate) fn read(
    r: &mut dyn Read,
    budget: &Budget<'_>,
    mode: Mode,
    charge: bool,
) -> Result<Vec<RawEntry>> {
    let ctx = budget.ctx;
    let mut entries = Vec::new();
    let mut pending = Pending::default();
    let mut header = [0u8; BLOCK];
    let mut warned_names = false;
    loop {
        ctx.check_cancelled()?;
        if !read_block(r, &mut header)? {
            // Missing end-of-archive blocks: accept, as GNU tar does.
            break;
        }
        if header.iter().all(|&b| b == 0) {
            // One zero block, then a second (or end of input), ends the archive.
            break;
        }
        if !header_checksum_ok(&header) {
            return Err(util::corrupt("TAR header checksum does not match")
                .with_hint("the archive is damaged or not a TAR file"));
        }
        let raw_size = number(field(&header, 124, 12))?;
        if raw_size < 0 {
            return Err(util::corrupt("TAR header has a negative size"));
        }
        let header_size =
            u64::try_from(raw_size).map_err(|_| util::corrupt("TAR header size is too large"))?;
        let typeflag = header[156];

        match typeflag {
            b'L' | b'K' => {
                if header_size > MAX_LONG_NAME {
                    return Err(util::corrupt("TAR long name is too long"));
                }
                let data = util::read_exact_chunked(
                    r,
                    header_size,
                    budget,
                    true,
                    charge,
                    "TAR long name",
                )?;
                util::read_exact_chunked(
                    r,
                    padding(header_size),
                    budget,
                    false,
                    false,
                    "TAR archive",
                )?;
                let name = cstr(&data).to_vec();
                if typeflag == b'L' {
                    pending.path = Some(name);
                } else {
                    pending.link = Some(name);
                }
                continue;
            }
            b'x' | b'g' => {
                if header_size > MAX_PAX {
                    return Err(util::corrupt("TAR pax header is too large"));
                }
                let data = util::read_exact_chunked(
                    r,
                    header_size,
                    budget,
                    true,
                    charge,
                    "TAR pax header",
                )?;
                util::read_exact_chunked(
                    r,
                    padding(header_size),
                    budget,
                    false,
                    false,
                    "TAR archive",
                )?;
                if typeflag == b'x' {
                    parse_pax(&data, &mut pending)?;
                }
                continue;
            }
            b'S' => {
                return Err(util::unsupported(
                    "E-ARCHIVE-UNSUPPORTED",
                    "GNU sparse TAR entries are not supported",
                ));
            }
            _ => {}
        }

        budget.add_entry()?;
        let size = pending.size.take().unwrap_or(header_size);
        let ustar = field(&header, 257, 6) == b"ustar\0";
        let name_bytes = match pending.path.take() {
            Some(p) => p,
            None => {
                let name = cstr(field(&header, 0, 100));
                let prefix = cstr(field(&header, 345, 155));
                if ustar && !prefix.is_empty() {
                    let mut full = prefix.to_vec();
                    full.push(b'/');
                    full.extend_from_slice(name);
                    full
                } else {
                    name.to_vec()
                }
            }
        };
        let link_bytes = pending
            .link
            .take()
            .unwrap_or_else(|| cstr(field(&header, 157, 100)).to_vec());
        if !warned_names
            && (std::str::from_utf8(&name_bytes).is_err()
                || std::str::from_utf8(&link_bytes).is_err())
        {
            warned_names = true;
            ctx.warn(
                "W-ARCHIVE-NAME-ENCODING",
                "some TAR names are not UTF-8; invalid bytes were replaced",
            );
        }
        let path = util::name_string(&name_bytes);
        let link = util::name_string(&link_bytes);
        let mode_bits = number(field(&header, 100, 8))
            .ok()
            .and_then(|m| u32::try_from(m & 0o7777).ok());
        let mtime = match pending.mtime.take() {
            Some(m) => Some(m),
            None => number(field(&header, 136, 12))
                .ok()
                .and_then(|m| i64::try_from(m).ok()),
        };

        let kind = match typeflag {
            b'0' | b'\0' | b'7' => {
                if path.ends_with('/') {
                    RawKind::Dir
                } else {
                    RawKind::File
                }
            }
            b'1' => RawKind::HardLink(link),
            b'2' => RawKind::Symlink(link),
            b'3' => RawKind::Special("char-device"),
            b'4' => RawKind::Special("block-device"),
            b'5' => RawKind::Dir,
            b'6' => RawKind::Special("fifo"),
            b'V' => {
                // Volume label: not an entry.
                util::read_exact_chunked(
                    r,
                    size.saturating_add(padding(size)),
                    budget,
                    false,
                    false,
                    "TAR archive",
                )?;
                continue;
            }
            _ => RawKind::File,
        };

        let mut entry = RawEntry::new(
            if kind == RawKind::Dir {
                dir_path(&path)
            } else {
                path
            },
            kind,
        );
        entry.mode = mode_bits;
        entry.mtime = mtime;
        entry.size = size;
        // Inside a compressed TAR the per-entry compressed size is unknown.
        entry.compressed = charge.then_some(size);
        let is_file = entry.kind == RawKind::File;
        // Read (or skip) the data area; only regular files keep it.
        let keep = is_file && mode.keeps();
        let data =
            util::read_exact_chunked(r, size, budget, keep, charge && is_file, "TAR entry data")?;
        util::read_exact_chunked(r, padding(size), budget, false, false, "TAR archive")?;
        if keep {
            entry.data = Bytes::from(data);
        }
        ctx.progress(entries.len() as u64 + 1, 0, "entry");
        entries.push(entry);
    }
    Ok(entries)
}

// ------------------------------------------------------------------ writer

fn put(h: &mut [u8; BLOCK], start: usize, bytes: &[u8]) {
    for (i, &b) in bytes.iter().enumerate() {
        if let Some(slot) = h.get_mut(start + i) {
            *slot = b;
        }
    }
}

fn octal(h: &mut [u8; BLOCK], start: usize, len: usize, value: u64) {
    let text = format!("{value:0width$o}", width = len - 1);
    put(h, start, text.as_bytes());
}

fn pax_record(key: &str, value: &[u8]) -> Vec<u8> {
    // "LEN key=value\n", where LEN counts itself.
    let body = key.len() + value.len() + 3; // space, '=', '\n'
    let mut len = body + 1;
    loop {
        let total = body + len.to_string().len();
        if total == len {
            break;
        }
        len = total;
    }
    let mut out = format!("{len} {key}=").into_bytes();
    out.extend_from_slice(value);
    out.push(b'\n');
    out
}

fn finish_header(h: &mut [u8; BLOCK]) {
    put(h, 148, b"        ");
    let sum: u32 = h.iter().map(|&b| u32::from(b)).sum();
    let text = format!("{sum:06o}\0 ");
    put(h, 148, text.as_bytes());
}

fn base_header(name: &[u8], mode: u32, size: u64, mtime: u64, typeflag: u8) -> [u8; BLOCK] {
    let mut h = [0u8; BLOCK];
    put(&mut h, 0, name);
    octal(&mut h, 100, 8, u64::from(mode & 0o7777));
    octal(&mut h, 108, 8, 0);
    octal(&mut h, 116, 8, 0);
    if size < 0o77_777_777_777 {
        octal(&mut h, 124, 12, size);
    } else {
        // Base-256 for sizes of 8 GiB and more.
        let mut field = [0u8; 12];
        field[0] = 0x80;
        for (i, b) in size.to_be_bytes().iter().enumerate() {
            field[4 + i] = *b;
        }
        put(&mut h, 124, &field);
    }
    octal(&mut h, 136, 12, mtime);
    h[156] = typeflag;
    put(&mut h, 257, b"ustar\0");
    put(&mut h, 263, b"00");
    octal(&mut h, 329, 8, 0);
    octal(&mut h, 337, 8, 0);
    h
}

/// Split a long name into ustar `prefix` and `name`, if possible.
fn split_ustar(name: &[u8]) -> Option<(&[u8], &[u8])> {
    if name.len() <= 100 {
        return Some((&[], name));
    }
    for (i, &b) in name.iter().enumerate() {
        if b == b'/' && i <= 155 && name.len() - i - 1 <= 100 && i > 0 && name.len() - i - 1 > 0 {
            return Some((name.get(..i)?, name.get(i + 1..)?));
        }
    }
    None
}

/// Write entries as a ustar archive, using pax headers for long names, long
/// link targets and out-of-range times. Owner is `0:0` with empty names, so
/// the output depends only on the entries.
pub(crate) fn write(ctx: &Ctx, entries: &[Entry]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let total = entries.len() as u64;
    for (i, e) in entries.iter().enumerate() {
        ctx.check_cancelled()?;
        let mut name = e.path.trim_end_matches('/').to_string();
        let (typeflag, link, size) = match &e.kind {
            EntryKind::File => (b'0', String::new(), e.data.len() as u64),
            EntryKind::Dir => {
                name.push('/');
                (b'5', String::new(), 0)
            }
            EntryKind::Symlink(t) => (b'2', t.clone(), 0),
        };
        if name.is_empty() || name == "/" {
            return Err(OxiError::usage(
                "E-ARCHIVE-NAME-EMPTY",
                "an entry has an empty path",
            ));
        }
        let mode = e
            .mode
            .unwrap_or_else(|| crate::model::default_mode(&e.kind));
        let mtime = e.mtime.unwrap_or(ctx.now_epoch);

        let mut pax = Vec::new();
        let (prefix, short) = match split_ustar(name.as_bytes()) {
            Some(parts) => parts,
            None => {
                pax.extend(pax_record("path", name.as_bytes()));
                (&[][..], name.as_bytes().get(..100).unwrap_or_default())
            }
        };
        if link.len() > 100 {
            pax.extend(pax_record("linkpath", link.as_bytes()));
        }
        let header_mtime = match u64::try_from(mtime) {
            Ok(m) if m < 0o77_777_777_777 => m,
            _ => {
                pax.extend(pax_record("mtime", mtime.to_string().as_bytes()));
                0
            }
        };
        if !pax.is_empty() {
            let mut ph = base_header(b"././@PaxHeader", 0o644, pax.len() as u64, 0, b'x');
            finish_header(&mut ph);
            out.extend_from_slice(&ph);
            out.extend_from_slice(&pax);
            out.resize(out.len() + padding(pax.len() as u64) as usize, 0);
        }
        let mut h = base_header(short, mode, size, header_mtime, typeflag);
        put(
            &mut h,
            157,
            link.as_bytes()
                .get(..100.min(link.len()))
                .unwrap_or_default(),
        );
        put(&mut h, 345, prefix);
        finish_header(&mut h);
        out.extend_from_slice(&h);
        if let EntryKind::File = e.kind {
            out.extend_from_slice(&e.data);
            out.resize(out.len() + padding(size) as usize, 0);
        }
        ctx.progress(i as u64 + 1, total, "entry");
    }
    out.resize(out.len() + 2 * BLOCK, 0);
    Ok(out)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn numbers() {
        assert_eq!(number(b"0000644\0").unwrap(), 0o644);
        assert_eq!(number(b"   644 \0").unwrap(), 0o644);
        assert_eq!(
            number(&[0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]).unwrap(),
            256
        );
        assert!(number(&[0xFF; 12]).unwrap() < 0);
        assert!(number(b"12x").is_err());
    }

    #[test]
    fn pax_lengths() {
        let r = pax_record("path", b"abc");
        let text = String::from_utf8(r.clone()).unwrap();
        let len: usize = text.split(' ').next().unwrap().parse().unwrap();
        assert_eq!(len, r.len());
        let mut p = Pending::default();
        parse_pax(&r, &mut p).unwrap();
        assert_eq!(p.path.as_deref(), Some(&b"abc"[..]));
    }
}
