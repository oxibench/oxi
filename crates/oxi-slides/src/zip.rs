//! A small hardened ZIP reader and a deterministic ZIP writer.
//!
//! OPC (PPTX) and ODF (ODP) packages are ZIP files. The reader parses the
//! central directory only, indexes entries by ASCII-lowercased name (OPC part
//! names are case-insensitive), refuses traversal names, and inflates one entry
//! at a time under `ctx.limits` (entry count, total decompressed bytes and
//! compression ratio).

use oxi_core::{Bytes, Limits, OxiError, Result};
use std::cell::Cell;
use std::collections::BTreeMap;

const EOCD_SIG: u32 = 0x0605_4b50;
const ZIP64_LOCATOR_SIG: u32 = 0x0706_4b50;
const ZIP64_EOCD_SIG: u32 = 0x0606_4b50;
const CENTRAL_SIG: u32 = 0x0201_4b50;
const LOCAL_SIG: u32 = 0x0403_4b50;

fn corrupt(msg: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-SLIDES-ZIP", msg)
}

fn rd16(d: &[u8], pos: usize) -> Result<u16> {
    let end = pos
        .checked_add(2)
        .ok_or_else(|| corrupt("offset overflow"))?;
    let b = d
        .get(pos..end)
        .ok_or_else(|| corrupt("truncated ZIP structure"))?;
    Ok(u16::from_le_bytes([b[0], b[1]]))
}

fn rd32(d: &[u8], pos: usize) -> Result<u32> {
    let end = pos
        .checked_add(4)
        .ok_or_else(|| corrupt("offset overflow"))?;
    let b = d
        .get(pos..end)
        .ok_or_else(|| corrupt("truncated ZIP structure"))?;
    Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn rd64(d: &[u8], pos: usize) -> Result<u64> {
    let lo = u64::from(rd32(d, pos)?);
    let hi = u64::from(rd32(
        d,
        pos.checked_add(4)
            .ok_or_else(|| corrupt("offset overflow"))?,
    )?);
    Ok(lo | (hi << 32))
}

fn to_usize(v: u64) -> Result<usize> {
    usize::try_from(v).map_err(|_| corrupt("ZIP offset does not fit in memory"))
}

/// Whether a stored name is relative and free of `..` components.
pub(crate) fn is_safe_name(name: &str) -> bool {
    let p = name.replace('\\', "/");
    !(p.starts_with('/')
        || p.is_empty()
        || p.split('/').any(|c| c == "..")
        || p.as_bytes().get(1) == Some(&b':')
        || p.contains('\0'))
}

#[derive(Debug, Clone)]
pub(crate) struct ZipEntry {
    pub name: String,
    method: u16,
    flags: u16,
    crc: u32,
    pub compressed: u64,
    pub size: u64,
    offset: u64,
}

/// An opened ZIP package.
#[derive(Debug)]
pub(crate) struct Zip {
    data: Bytes,
    entries: Vec<ZipEntry>,
    index: BTreeMap<String, usize>,
    /// Entry names that were refused because they escape the package root.
    pub unsafe_names: Vec<String>,
    limits: Limits,
    produced: Cell<u64>,
    consumed: Cell<u64>,
}

/// Recognise an OLE compound file (encrypted OOXML or a legacy binary deck).
fn cfb_error(data: &[u8]) -> Option<OxiError> {
    if !data.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        return None;
    }
    let needle: Vec<u8> = "EncryptedPackage"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    if data.windows(needle.len()).any(|w| w == needle.as_slice()) {
        Some(OxiError::password(
            "E-SLIDES-ENCRYPTED",
            "the presentation is password-protected (an encrypted OOXML package)",
        ))
    } else {
        Some(
            OxiError::unsupported(
                "E-SLIDES-LEGACY",
                "this is an OLE compound file (a legacy binary .ppt), not a PPTX or ODP package",
            )
            .with_hint("save the deck as .pptx first"),
        )
    }
}

impl Zip {
    /// Parse the central directory. Fails on anything that is not a well-formed ZIP.
    pub fn open(data: Bytes, limits: &Limits) -> Result<Zip> {
        limits.check_input(data.len() as u64)?;
        if let Some(e) = cfb_error(&data) {
            return Err(e);
        }
        if data.len() < 22 {
            return Err(OxiError::corrupt(
                "E-SLIDES-NOT-ZIP",
                "the file is not a ZIP package (too short)",
            ));
        }
        let d: &[u8] = &data;
        let lowest = d.len().saturating_sub(22 + 0xFFFF);
        let mut eocd = None;
        let mut pos = d.len() - 22;
        loop {
            if rd32(d, pos)? == EOCD_SIG {
                eocd = Some(pos);
                break;
            }
            if pos == lowest {
                break;
            }
            pos -= 1;
        }
        let eocd = eocd.ok_or_else(|| {
            OxiError::corrupt(
                "E-SLIDES-NOT-ZIP",
                "the file is not a ZIP package (no end-of-central-directory record)",
            )
        })?;
        let mut count = u64::from(rd16(d, eocd + 10)?);
        let mut cd_size = u64::from(rd32(d, eocd + 12)?);
        let mut cd_offset = u64::from(rd32(d, eocd + 16)?);
        if (count == 0xFFFF || cd_size == 0xFFFF_FFFF || cd_offset == 0xFFFF_FFFF)
            && eocd >= 20
            && rd32(d, eocd - 20)? == ZIP64_LOCATOR_SIG
        {
            let z64 = to_usize(rd64(d, eocd - 20 + 8)?)?;
            if rd32(d, z64)? != ZIP64_EOCD_SIG {
                return Err(corrupt("bad ZIP64 end-of-central-directory record"));
            }
            count = rd64(d, z64 + 32)?;
            cd_size = rd64(d, z64 + 40)?;
            cd_offset = rd64(d, z64 + 48)?;
        }
        limits.check_entries(count)?;
        let cd_start = to_usize(cd_offset)?;
        let cd_end = cd_start
            .checked_add(to_usize(cd_size)?)
            .filter(|&e| e <= d.len())
            .ok_or_else(|| corrupt("central directory lies outside the file"))?;

        let mut entries = Vec::new();
        let mut index = BTreeMap::new();
        let mut unsafe_names = Vec::new();
        let mut p = cd_start;
        for _ in 0..count {
            if p >= cd_end || rd32(d, p)? != CENTRAL_SIG {
                return Err(corrupt("central directory entry is damaged"));
            }
            let flags = rd16(d, p + 8)?;
            let method = rd16(d, p + 10)?;
            let crc = rd32(d, p + 16)?;
            let mut compressed = u64::from(rd32(d, p + 20)?);
            let mut size = u64::from(rd32(d, p + 24)?);
            let name_len = usize::from(rd16(d, p + 28)?);
            let extra_len = usize::from(rd16(d, p + 30)?);
            let comment_len = usize::from(rd16(d, p + 32)?);
            let mut offset = u64::from(rd32(d, p + 42)?);
            let name_start = p + 46;
            let name_bytes = d
                .get(name_start..name_start + name_len)
                .ok_or_else(|| corrupt("entry name lies outside the file"))?;
            let extra = d
                .get(name_start + name_len..name_start + name_len + extra_len)
                .ok_or_else(|| corrupt("entry extra field lies outside the file"))?;
            // ZIP64 extended information: fields appear only when the 32-bit value is saturated.
            let mut e = 0usize;
            while e + 4 <= extra.len() {
                let id = rd16(extra, e)?;
                let len = usize::from(rd16(extra, e + 2)?);
                if id == 0x0001 {
                    let mut f = e + 4;
                    if size == 0xFFFF_FFFF {
                        size = rd64(extra, f)?;
                        f += 8;
                    }
                    if compressed == 0xFFFF_FFFF {
                        compressed = rd64(extra, f)?;
                        f += 8;
                    }
                    if offset == 0xFFFF_FFFF {
                        offset = rd64(extra, f)?;
                    }
                }
                e += 4 + len;
            }
            p = name_start + name_len + extra_len + comment_len;
            let name = String::from_utf8_lossy(name_bytes).replace('\\', "/");
            if name.ends_with('/') {
                continue;
            }
            if !is_safe_name(&name) {
                unsafe_names.push(name);
                continue;
            }
            let key = name.to_ascii_lowercase();
            if index.contains_key(&key) {
                return Err(OxiError::corrupt(
                    "E-SLIDES-ZIP-DUPLICATE",
                    format!("the package stores `{name}` twice"),
                ));
            }
            index.insert(key, entries.len());
            entries.push(ZipEntry {
                name,
                method,
                flags,
                crc,
                compressed,
                size,
                offset,
            });
        }
        Ok(Zip {
            data,
            entries,
            index,
            unsafe_names,
            limits: limits.clone(),
            produced: Cell::new(0),
            consumed: Cell::new(0),
        })
    }

    /// Entries in stored order (unsafe names excluded).
    pub fn entries(&self) -> &[ZipEntry] {
        &self.entries
    }

    /// Whether a part exists (case-insensitive).
    pub fn contains(&self, name: &str) -> bool {
        self.index.contains_key(&name.to_ascii_lowercase())
    }

    /// Read and decompress one entry, or `None` if it does not exist.
    pub fn read(&self, name: &str) -> Result<Option<Vec<u8>>> {
        let Some(&i) = self.index.get(&name.to_ascii_lowercase()) else {
            return Ok(None);
        };
        let entry = self
            .entries
            .get(i)
            .ok_or_else(|| OxiError::internal("zip index out of range"))?;
        self.read_entry(entry).map(Some)
    }

    fn read_entry(&self, entry: &ZipEntry) -> Result<Vec<u8>> {
        let d: &[u8] = &self.data;
        if entry.flags & 1 != 0 {
            return Err(OxiError::password(
                "E-SLIDES-ENCRYPTED",
                format!("package entry `{}` is encrypted", entry.name),
            ));
        }
        let off = to_usize(entry.offset)?;
        if rd32(d, off)? != LOCAL_SIG {
            return Err(corrupt(format!(
                "local header of `{}` is damaged",
                entry.name
            )));
        }
        let start = off
            .checked_add(30)
            .and_then(|s| s.checked_add(usize::from(rd16(d, off + 26).ok()?)))
            .and_then(|s| s.checked_add(usize::from(rd16(d, off + 28).ok()?)))
            .ok_or_else(|| corrupt("bad local header"))?;
        let end = start
            .checked_add(to_usize(entry.compressed)?)
            .filter(|&e| e <= d.len())
            .ok_or_else(|| corrupt(format!("data of `{}` lies outside the file", entry.name)))?;
        let raw = &d[start..end];

        let produced = self.produced.get();
        let remaining = self.limits.max_decompressed_bytes.saturating_sub(produced);
        let ratio_cap = entry
            .compressed
            .saturating_mul(self.limits.max_ratio)
            .max(1 << 20);
        let cap = remaining.min(ratio_cap);
        let over = |by_ratio: bool| {
            if by_ratio {
                OxiError::limit(
                    "ratio",
                    format!(
                        "entry `{}` expands more than {}:1; this looks like a decompression bomb",
                        entry.name, self.limits.max_ratio
                    ),
                )
            } else {
                OxiError::limit(
                    "decompressed",
                    format!(
                        "decompressed size exceeds the limit of {} bytes",
                        self.limits.max_decompressed_bytes
                    ),
                )
            }
        };
        if entry.size > cap {
            return Err(over(ratio_cap < remaining));
        }
        let out = match entry.method {
            0 => raw.to_vec(),
            8 => {
                let cap_usize = usize::try_from(cap).unwrap_or(usize::MAX);
                match miniz_oxide::inflate::decompress_to_vec_with_limit(raw, cap_usize) {
                    Ok(v) => v,
                    Err(e) if e.status == miniz_oxide::inflate::TINFLStatus::HasMoreOutput => {
                        return Err(over(ratio_cap < remaining));
                    }
                    Err(e) => {
                        return Err(corrupt(format!(
                            "entry `{}` cannot be inflated: {e}",
                            entry.name
                        )));
                    }
                }
            }
            m => {
                return Err(OxiError::unsupported(
                    "E-SLIDES-ZIP-METHOD",
                    format!(
                        "entry `{}` uses unsupported compression method {m}",
                        entry.name
                    ),
                ));
            }
        };
        if out.len() as u64 != entry.size {
            return Err(corrupt(format!(
                "entry `{}` has the wrong size after decompression",
                entry.name
            )));
        }
        if crc32(&out) != entry.crc {
            return Err(OxiError::corrupt(
                "E-SLIDES-ZIP-CRC",
                format!("entry `{}` fails its CRC check", entry.name),
            ));
        }
        let produced = produced.saturating_add(out.len() as u64);
        let consumed = self.consumed.get().saturating_add(entry.compressed);
        self.produced.set(produced);
        self.consumed.set(consumed);
        self.limits.check_decompressed(produced, consumed)?;
        Ok(out)
    }
}

const fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

static CRC_TABLE: [u32; 256] = crc_table();

/// CRC-32 (IEEE) as used by ZIP.
pub(crate) fn crc32(data: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in data {
        c = CRC_TABLE[((c ^ u32::from(b)) & 0xFF) as usize] ^ (c >> 8);
    }
    c ^ 0xFFFF_FFFF
}

/// Writes a ZIP with fixed timestamps, so output is byte-identical for identical input.
#[derive(Debug, Default)]
pub(crate) struct ZipWriter {
    out: Vec<u8>,
    central: Vec<u8>,
    count: u16,
}

impl ZipWriter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Add an entry. `deflate` compresses it; otherwise it is stored.
    pub fn add(&mut self, name: &str, data: &[u8], deflate: bool) -> Result<()> {
        let too_big = || {
            OxiError::unsupported(
                "E-SLIDES-ZIP64",
                "the merged package is larger than 4 GB, which this writer does not support",
            )
        };
        let crc = crc32(data);
        let (method, body) = if deflate {
            (8u16, miniz_oxide::deflate::compress_to_vec(data, 6))
        } else {
            (0u16, data.to_vec())
        };
        let offset = u32::try_from(self.out.len()).map_err(|_| too_big())?;
        let csize = u32::try_from(body.len()).map_err(|_| too_big())?;
        let usize_ = u32::try_from(data.len()).map_err(|_| too_big())?;
        let name_len = u16::try_from(name.len()).map_err(|_| too_big())?;
        self.count = self.count.checked_add(1).ok_or_else(too_big)?;
        const FLAGS: u16 = 0x0800; // UTF-8 names
        const DATE: u16 = 0x0021; // 1980-01-01
        let mut local = Vec::with_capacity(30 + name.len());
        local.extend_from_slice(&LOCAL_SIG.to_le_bytes());
        local.extend_from_slice(&20u16.to_le_bytes());
        local.extend_from_slice(&FLAGS.to_le_bytes());
        local.extend_from_slice(&method.to_le_bytes());
        local.extend_from_slice(&0u16.to_le_bytes());
        local.extend_from_slice(&DATE.to_le_bytes());
        local.extend_from_slice(&crc.to_le_bytes());
        local.extend_from_slice(&csize.to_le_bytes());
        local.extend_from_slice(&usize_.to_le_bytes());
        local.extend_from_slice(&name_len.to_le_bytes());
        local.extend_from_slice(&0u16.to_le_bytes());
        local.extend_from_slice(name.as_bytes());
        self.out.extend_from_slice(&local);
        self.out.extend_from_slice(&body);

        let c = &mut self.central;
        c.extend_from_slice(&CENTRAL_SIG.to_le_bytes());
        c.extend_from_slice(&20u16.to_le_bytes());
        c.extend_from_slice(&20u16.to_le_bytes());
        c.extend_from_slice(&FLAGS.to_le_bytes());
        c.extend_from_slice(&method.to_le_bytes());
        c.extend_from_slice(&0u16.to_le_bytes());
        c.extend_from_slice(&DATE.to_le_bytes());
        c.extend_from_slice(&crc.to_le_bytes());
        c.extend_from_slice(&csize.to_le_bytes());
        c.extend_from_slice(&usize_.to_le_bytes());
        c.extend_from_slice(&name_len.to_le_bytes());
        c.extend_from_slice(&[0; 12]); // extra, comment, disk, internal attrs, external attrs (4)
        c.extend_from_slice(&offset.to_le_bytes());
        c.extend_from_slice(name.as_bytes());
        Ok(())
    }

    /// Write the central directory and return the archive bytes.
    pub fn finish(mut self) -> Result<Vec<u8>> {
        let too_big = || {
            OxiError::unsupported(
                "E-SLIDES-ZIP64",
                "the merged package is larger than 4 GB, which this writer does not support",
            )
        };
        let cd_offset = u32::try_from(self.out.len()).map_err(|_| too_big())?;
        let cd_size = u32::try_from(self.central.len()).map_err(|_| too_big())?;
        let central = std::mem::take(&mut self.central);
        self.out.extend_from_slice(&central);
        self.out.extend_from_slice(&EOCD_SIG.to_le_bytes());
        self.out.extend_from_slice(&[0; 4]);
        self.out.extend_from_slice(&self.count.to_le_bytes());
        self.out.extend_from_slice(&self.count.to_le_bytes());
        self.out.extend_from_slice(&cd_size.to_le_bytes());
        self.out.extend_from_slice(&cd_offset.to_le_bytes());
        self.out.extend_from_slice(&0u16.to_le_bytes());
        Ok(self.out)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn crc_known_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn round_trip_stored_and_deflated() {
        let mut w = ZipWriter::new();
        w.add("a.txt", b"hello", false).unwrap();
        w.add("Dir/B.xml", &[b'x'; 5000], true).unwrap();
        let bytes = w.finish().unwrap();
        let z = Zip::open(Bytes::from(bytes), &Limits::default()).unwrap();
        assert_eq!(z.read("a.txt").unwrap().unwrap(), b"hello");
        assert_eq!(z.read("dir/b.xml").unwrap().unwrap().len(), 5000);
        assert!(z.read("missing").unwrap().is_none());
    }

    #[test]
    fn rejects_garbage() {
        let err = Zip::open(
            Bytes::from_static(b"not a zip at all, sorry!!"),
            &Limits::default(),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-SLIDES-NOT-ZIP");
    }

    #[test]
    fn refuses_traversal_names() {
        let mut w = ZipWriter::new();
        w.add("../evil.txt", b"x", false).unwrap();
        w.add("ok.txt", b"y", false).unwrap();
        let z = Zip::open(Bytes::from(w.finish().unwrap()), &Limits::default()).unwrap();
        assert_eq!(z.unsafe_names, vec!["../evil.txt".to_string()]);
        assert!(z.read("../evil.txt").unwrap().is_none());
    }
}
