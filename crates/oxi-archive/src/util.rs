//! Shared helpers: the decompression budget, error mapping, path checks,
//! time conversion and glob matching.

use oxi_core::ir::{Entry, EntryKind};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::cell::Cell;
use std::io::{self, Read};

/// Bytes read from a decoder per loop turn. Limits and cancellation are checked
/// after every chunk, so no more than this is produced past a limit.
pub(crate) const CHUNK: usize = 64 * 1024;

/// Longest entry path accepted by tools that produce files.
pub(crate) const MAX_PATH_BYTES: usize = 4096;
/// Longest single path component accepted by tools that produce files.
pub(crate) const MAX_COMPONENT_BYTES: usize = 255;
/// Longest symbolic-link target read from an archive.
pub(crate) const MAX_LINK_TARGET: usize = 4096;

/// Resource accounting for one run.
///
/// A budget is created once per top-level archive and passed down into nested
/// archives, so the decompression and entry limits apply across the whole run,
/// not per layer.
pub(crate) struct Budget<'c> {
    pub ctx: &'c Ctx,
    produced: Cell<u64>,
    compressed: u64,
    entries: Cell<u64>,
}

impl<'c> Budget<'c> {
    /// A budget whose ratio is measured against `compressed` input bytes.
    pub fn new(ctx: &'c Ctx, compressed: u64) -> Self {
        Self {
            ctx,
            produced: Cell::new(0),
            compressed,
            entries: Cell::new(0),
        }
    }

    /// Account for `n` freshly decompressed bytes. Fails with `E-LIMIT-DECOMPRESSED`,
    /// `E-LIMIT-RATIO`, `E-CANCELLED` or `E-LIMIT-TIME`.
    pub fn charge(&self, n: usize) -> Result<()> {
        let produced = self.produced.get().saturating_add(n as u64);
        self.produced.set(produced);
        self.ctx
            .limits
            .check_decompressed(produced, self.compressed)?;
        self.ctx.check_cancelled()
    }

    /// Bytes decompressed so far in this run.
    pub fn produced(&self) -> u64 {
        self.produced.get()
    }

    /// Bytes that may still be produced before a limit trips: the smaller of the
    /// remaining total and the remaining ratio allowance.
    #[cfg(feature = "rar")]
    pub fn remaining(&self) -> u64 {
        let limits = &self.ctx.limits;
        let produced = self.produced.get();
        let by_total = limits.max_decompressed_bytes.saturating_sub(produced);
        let by_ratio = self
            .compressed
            .max(1)
            .saturating_mul(limits.max_ratio)
            .max(1 << 20)
            .saturating_sub(produced);
        by_total.min(by_ratio)
    }

    /// Fail with `E-LIMIT-ENTRIES` if `more` entries would exceed the limit.
    /// Call with a declared count before reading any entry.
    pub fn expect_entries(&self, more: u64) -> Result<()> {
        self.ctx
            .limits
            .check_entries(self.entries.get().saturating_add(more))
    }

    /// Count one entry. Fails with `E-LIMIT-ENTRIES`, `E-CANCELLED` or `E-LIMIT-TIME`.
    pub fn add_entry(&self) -> Result<()> {
        let entries = self.entries.get().saturating_add(1);
        self.entries.set(entries);
        self.ctx.limits.check_entries(entries)?;
        self.ctx.check_cancelled()
    }
}

/// A reader that charges every byte it yields to a [`Budget`]. Used around
/// stream decompressors (gzip, bzip2, xz, zstd) so a bomb stops at the limit.
pub(crate) struct Charging<'b, 'c, R> {
    pub inner: R,
    pub budget: &'b Budget<'c>,
}

impl<R: Read> Read for Charging<'_, '_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.budget.charge(n).map_err(io::Error::other)?;
        Ok(n)
    }
}

/// What to do with entry data while reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    /// Decompress and keep the bytes.
    Data,
    /// Decompress, verify checksums, discard the bytes.
    Verify,
    /// Read metadata only; avoid decompression where the format has a directory.
    List,
}

impl Mode {
    pub fn keeps(self) -> bool {
        self == Mode::Data
    }
}

/// Read `r` to its end in [`CHUNK`]s. With `charge`, every chunk is charged to the
/// budget; otherwise only cancellation is checked. With `keep`, the bytes are
/// returned; the buffer grows with the data actually read, never from a declared size.
pub(crate) fn drain(
    r: &mut dyn Read,
    budget: &Budget<'_>,
    keep: bool,
    charge: bool,
    what: &str,
) -> Result<(Vec<u8>, u64)> {
    let mut out = Vec::new();
    let mut buf = vec![0u8; CHUNK];
    let mut total: u64 = 0;
    loop {
        let n = match r.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(map_io(e, what)),
        };
        total = total.saturating_add(n as u64);
        if charge {
            budget.charge(n)?;
        } else {
            budget.ctx.check_cancelled()?;
        }
        if keep {
            out.extend_from_slice(buf.get(..n).unwrap_or_default());
        }
    }
    Ok((out, total))
}

/// Read exactly `len` bytes in chunks (or skip them when `keep` is false).
/// Fails with `E-ARCHIVE-TRUNCATED` if the source ends first.
pub(crate) fn read_exact_chunked(
    r: &mut dyn Read,
    len: u64,
    budget: &Budget<'_>,
    keep: bool,
    charge: bool,
    what: &str,
) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf = vec![0u8; CHUNK];
    let mut left = len;
    while left > 0 {
        let want = usize::try_from(left.min(CHUNK as u64)).unwrap_or(CHUNK);
        let slot = buf.get_mut(..want).unwrap_or_default();
        let n = match r.read(slot) {
            Ok(0) => return Err(truncated(what)),
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(map_io(e, what)),
        };
        left = left.saturating_sub(n as u64);
        if charge {
            budget.charge(n)?;
        } else {
            budget.ctx.check_cancelled()?;
        }
        if keep {
            out.extend_from_slice(buf.get(..n).unwrap_or_default());
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------ errors

pub(crate) fn corrupt(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-ARCHIVE-CORRUPT", message)
}

pub(crate) fn truncated(what: &str) -> OxiError {
    OxiError::corrupt("E-ARCHIVE-TRUNCATED", format!("{what} ends unexpectedly"))
        .with_hint("the file is incomplete; download or copy it again")
}

pub(crate) fn checksum(what: &str) -> OxiError {
    OxiError::corrupt(
        "E-ARCHIVE-CHECKSUM",
        format!("{what} failed its integrity check"),
    )
    .with_hint("the archive is damaged")
}

pub(crate) fn encrypted(what: &str) -> OxiError {
    OxiError::password(
        "E-ARCHIVE-ENCRYPTED",
        format!("{what} is encrypted and no password was given"),
    )
}

pub(crate) fn wrong_password(what: &str) -> OxiError {
    OxiError::password(
        "E-ARCHIVE-PASSWORD-WRONG",
        format!("the password is wrong for {what}"),
    )
}

pub(crate) fn unsupported(code: &str, message: impl Into<String>) -> OxiError {
    OxiError::unsupported(code, message)
}

/// Turn an I/O error from a decoder into an [`OxiError`]. Errors raised by our own
/// [`Charging`] reader (limits, cancellation) come back out unchanged.
pub(crate) fn map_io(e: io::Error, what: &str) -> OxiError {
    if e.get_ref().is_some_and(|inner| inner.is::<OxiError>()) {
        let kind = e.kind();
        if let Some(inner) = e.into_inner() {
            return match inner.downcast::<OxiError>() {
                Ok(err) => *err,
                Err(other) => corrupt(format!("{what}: {other}")),
            };
        }
        return corrupt(format!("{what}: {kind}"));
    }
    let text = e.to_string();
    let lower = text.to_ascii_lowercase();
    match e.kind() {
        io::ErrorKind::UnexpectedEof => truncated(what),
        _ if lower.contains("checksum") || lower.contains("crc") || lower.contains("hmac") => {
            checksum(what)
        }
        _ => corrupt(format!("{what}: {text}")),
    }
}

// ------------------------------------------------------------------ paths

/// Why an entry may not be turned into a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    Traversal,
    TooLong,
}

/// Same rule as [`Entry::is_safe_path`], the single definition of zip-slip.
pub(crate) fn is_safe_path(path: &str) -> bool {
    Entry {
        path: path.to_string(),
        kind: EntryKind::File,
        mode: None,
        mtime: None,
        data: Bytes::new(),
    }
    .is_safe_path()
}

/// Check a stored path before producing a file from it.
pub(crate) fn check_path(path: &str) -> Option<Refusal> {
    if !is_safe_path(path) {
        return Some(Refusal::Traversal);
    }
    let too_long = path.len() > MAX_PATH_BYTES
        || path
            .split(['/', '\\'])
            .any(|c| c.len() > MAX_COMPONENT_BYTES);
    too_long.then_some(Refusal::TooLong)
}

pub(crate) fn refusal_error(refusal: Refusal, path: &str) -> OxiError {
    let shown: String = path.chars().take(200).collect();
    match refusal {
        Refusal::Traversal => OxiError::corrupt(
            "E-ARCHIVE-PATH-TRAVERSAL",
            format!("entry `{shown}` would be written outside the output directory"),
        )
        .with_hint("the archive may be malicious; pass skip_unsafe to skip such entries"),
        Refusal::TooLong => OxiError::corrupt(
            "E-ARCHIVE-NAME-TOO-LONG",
            format!(
                "entry `{shown}` has a path longer than {MAX_PATH_BYTES} bytes \
                 or a component longer than {MAX_COMPONENT_BYTES} bytes"
            ),
        )
        .with_hint("pass skip_unsafe to skip such entries"),
    }
}

/// A stored path as a relative output name: `\` becomes `/`, empty and `.`
/// components are dropped. Call only on paths that passed [`check_path`].
pub(crate) fn normalize(path: &str) -> String {
    let unified = path.replace('\\', "/");
    unified
        .split('/')
        .filter(|c| !c.is_empty() && *c != ".")
        .collect::<Vec<_>>()
        .join("/")
}

/// Whether a symbolic link stored at `entry` with `target` points outside the
/// archive root (absolute, drive-qualified, or climbing above the root).
pub(crate) fn link_escapes(entry: &str, target: &str) -> bool {
    let t = target.replace('\\', "/");
    if t.starts_with('/') || t.as_bytes().get(1) == Some(&b':') || t.contains('\0') {
        return true;
    }
    let base = entry.replace('\\', "/");
    let mut depth: i64 = base
        .split('/')
        .filter(|c| !c.is_empty() && *c != ".")
        .count() as i64
        - 1;
    for c in t.split('/') {
        match c {
            "" | "." => {}
            ".." => {
                depth -= 1;
                if depth < 0 {
                    return true;
                }
            }
            _ => depth += 1,
        }
    }
    false
}

/// `foo.txt.gz` -> `foo.txt`; `dir/a.zip` -> `dir/a`.
pub(crate) fn strip_ext(path: &str) -> &str {
    let file_start = path.rfind('/').map_or(0, |i| i + 1);
    match path.get(file_start..).and_then(|f| f.rfind('.')) {
        Some(dot) if dot > 0 => path.get(..file_start + dot).unwrap_or(path),
        _ => path,
    }
}

/// Last path component.
pub(crate) fn basename(path: &str) -> &str {
    path.trim_end_matches('/')
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
}

/// Bytes to a `String`, replacing invalid UTF-8 deterministically.
pub(crate) fn name_string(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => String::from_utf8_lossy(bytes).into_owned(),
    }
}

// ------------------------------------------------------------------ time

/// Days since 1970-01-01 for a proleptic Gregorian date.
pub(crate) fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = i64::from(m);
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// `(year, month, day, hour, minute, second)` in UTC for Unix seconds.
pub(crate) fn civil_from_epoch(t: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = t.div_euclid(86_400);
    let secs = t.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = if m <= 2 { y + 1 } else { y };
    (
        y,
        m,
        d,
        (secs / 3600) as u32,
        ((secs % 3600) / 60) as u32,
        (secs % 60) as u32,
    )
}

/// Unix seconds for a DOS date and time, read as UTC. `None` when invalid.
pub(crate) fn dos_to_epoch(date: u16, time: u16) -> Option<i64> {
    let year = 1980 + i64::from(date >> 9);
    let month = u32::from((date >> 5) & 0x0f);
    let day = u32::from(date & 0x1f);
    let hour = i64::from(time >> 11);
    let minute = i64::from((time >> 5) & 0x3f);
    let second = i64::from(time & 0x1f) * 2;
    if !(1..=12).contains(&month) || day == 0 || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    Some(days_from_civil(year, month, day) * 86_400 + hour * 3600 + minute * 60 + second)
}

// ------------------------------------------------------------------ glob

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tok {
    Lit(u8),
    One,
    Star,
    DStar,
    DStarSlash,
}

fn tokenize(pat: &[u8]) -> Vec<Tok> {
    let mut toks = Vec::new();
    let mut i = 0;
    while let Some(&c) = pat.get(i) {
        match c {
            b'*' if pat.get(i + 1) == Some(&b'*') => {
                if pat.get(i + 2) == Some(&b'/') {
                    toks.push(Tok::DStarSlash);
                    i += 3;
                } else {
                    toks.push(Tok::DStar);
                    i += 2;
                }
            }
            b'*' => {
                toks.push(Tok::Star);
                i += 1;
            }
            b'?' => {
                toks.push(Tok::One);
                i += 1;
            }
            _ => {
                toks.push(Tok::Lit(c));
                i += 1;
            }
        }
    }
    toks
}

/// Match `path` against a glob. `*` and `?` stay within one component, `**`
/// crosses components, and `**/` also matches nothing. A pattern without `/`
/// is matched against the file name as well as the whole path.
pub(crate) fn glob_match(pattern: &str, path: &str) -> bool {
    if !pattern.contains('/') && glob_full(pattern.as_bytes(), basename(path).as_bytes()) {
        return true;
    }
    glob_full(pattern.as_bytes(), path.as_bytes())
}

fn glob_full(pat: &[u8], s: &[u8]) -> bool {
    let toks = tokenize(pat);
    let n = s.len();
    // next[j]: tokens t+1.. match s[j..]; cur[j]: tokens t.. match s[j..].
    let mut next = vec![false; n + 1];
    if let Some(last) = next.get_mut(n) {
        *last = true;
    }
    for tok in toks.iter().rev() {
        let mut cur = vec![false; n + 1];
        let mut acc = false;
        for j in (0..=n).rev() {
            let ch = s.get(j).copied();
            let after = next.get(j + 1).copied().unwrap_or(false);
            let here = next.get(j).copied().unwrap_or(false);
            let further = cur.get(j + 1).copied().unwrap_or(false);
            let v = match *tok {
                Tok::Lit(c) => ch == Some(c) && after,
                Tok::One => ch.is_some_and(|c| c != b'/') && after,
                Tok::Star => here || (ch.is_some_and(|c| c != b'/') && further),
                Tok::DStar => here || (ch.is_some() && further),
                Tok::DStarSlash => {
                    if ch == Some(b'/') && after {
                        acc = true;
                    }
                    here || acc
                }
            };
            if let Some(slot) = cur.get_mut(j) {
                *slot = v;
            }
        }
        next = cur;
    }
    next.first().copied().unwrap_or(false)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn drain_of_an_endless_stream_stops_within_one_chunk_of_the_limit() {
        let mut ctx = Ctx::new(std::sync::Arc::new(oxi_core::Registry::new()));
        ctx.limits.max_decompressed_bytes = 3 << 20;
        ctx.limits.max_ratio = u64::MAX;
        let budget = Budget::new(&ctx, 1);
        let r = drain(&mut io::repeat(0), &budget, true, true, "endless");
        assert!(matches!(r, Err(ref e) if e.code == "E-LIMIT-DECOMPRESSED"));
        assert!(budget.produced() <= (3 << 20) + CHUNK as u64);

        // Through the charging reader, as decompressors are wrapped.
        let budget = Budget::new(&ctx, 1);
        let mut charging = Charging {
            inner: io::repeat(7),
            budget: &budget,
        };
        let r = drain(&mut charging, &budget, false, false, "endless");
        assert!(matches!(r, Err(ref e) if e.code == "E-LIMIT-DECOMPRESSED"));
        assert!(budget.produced() <= (3 << 20) + CHUNK as u64);
    }

    #[test]
    fn globs() {
        assert!(glob_match("*.txt", "a/b/c.txt"));
        assert!(glob_match("a/*.txt", "a/c.txt"));
        assert!(!glob_match("a/*.txt", "a/b/c.txt"));
        assert!(glob_match("a/**", "a/b/c.txt"));
        assert!(glob_match("**/c.txt", "c.txt"));
        assert!(glob_match("**/c.txt", "x/y/c.txt"));
        assert!(glob_match("a/?.txt", "a/c.txt"));
        assert!(!glob_match("a/?.txt", "a/cc.txt"));
        assert!(!glob_match("*.md", "a/b/c.txt"));
    }

    #[test]
    fn time_round_trip() {
        for t in [0i64, 1, 86_399, 951_782_400, 1_700_000_000, -1, -86_401] {
            let (y, mo, d, h, mi, s) = civil_from_epoch(t);
            let back = days_from_civil(y, mo, d) * 86_400
                + i64::from(h) * 3600
                + i64::from(mi) * 60
                + i64::from(s);
            assert_eq!(back, t);
        }
        assert_eq!(dos_to_epoch(0x21, 0), Some(315_532_800));
        assert_eq!(dos_to_epoch(0, 0), None);
    }

    #[test]
    fn link_escape_rules() {
        assert!(link_escapes("a", "/etc"));
        assert!(link_escapes("a", "../x"));
        assert!(link_escapes("d/a", "../../x"));
        assert!(!link_escapes("d/a", "../x"));
        assert!(!link_escapes("d/a", "b/c"));
        assert!(link_escapes("a", "C:\\x"));
    }

    #[test]
    fn path_checks() {
        assert_eq!(check_path("a/b"), None);
        assert_eq!(check_path("../x"), Some(Refusal::Traversal));
        assert_eq!(check_path(&"a".repeat(300)), Some(Refusal::TooLong));
        assert_eq!(normalize("./a//b/./c"), "a/b/c");
        assert_eq!(normalize("a\\b"), "a/b");
        assert_eq!(strip_ext("d/a.tar.gz"), "d/a.tar");
        assert_eq!(strip_ext("d/.hidden"), "d/.hidden");
        assert_eq!(basename("a/b/"), "b");
    }
}
