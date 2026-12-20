//! A bounds-checked reader for OLE2 compound files (the container of Word,
//! Excel and PowerPoint 97–2003): header, FAT, DIFAT, directory and mini
//! stream, enough to pull named streams out. Every chain walk is bounded by the
//! sector count (a loop is corrupt), every length by the buffer, and every
//! stream by `max_decompressed_bytes`. No third-party parser: one that panics
//! would abort the WebAssembly module.

use oxi_core::{Ctx, OxiError, Result};

const SIGNATURE: &[u8] = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1";
const END_OF_CHAIN: u32 = 0xFFFF_FFFE;
const FREE: u32 = 0xFFFF_FFFF;

fn corrupt(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-OFFICE-OLE-CORRUPT", message)
        .with_hint("the file is damaged; open it in the app that made it and save it again")
}

pub(crate) fn rd16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes([
        *b.get(at)?,
        *b.get(at.checked_add(1)?)?,
    ]))
}

pub(crate) fn rd32(b: &[u8], at: usize) -> Option<u32> {
    let s: [u8; 4] = b.get(at..at.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_le_bytes(s))
}

fn rd64(b: &[u8], at: usize) -> Option<u64> {
    let s: [u8; 8] = b.get(at..at.checked_add(8)?)?.try_into().ok()?;
    Some(u64::from_le_bytes(s))
}

/// Whether the bytes start with the compound-file signature.
pub(crate) fn is_ole(data: &[u8]) -> bool {
    data.get(..8) == Some(SIGNATURE)
}

/// One directory entry.
struct DirEntry {
    name: String,
    /// 1 storage, 2 stream, 5 root.
    kind: u8,
    start: u32,
    size: u64,
}

/// An opened compound file.
pub(crate) struct Compound<'a> {
    data: &'a [u8],
    shift: u32,
    fat: Vec<u32>,
    entries: Vec<DirEntry>,
    mini: Vec<u8>,
    minifat: Vec<u32>,
    cutoff: u64,
}

impl<'a> Compound<'a> {
    /// Open a compound file; `what` names the format in the error message.
    pub(crate) fn open(ctx: &Ctx, data: &'a [u8], what: &str) -> Result<Self> {
        if !is_ole(data) || data.len() < 512 {
            return Err(OxiError::corrupt(
                "E-OFFICE-OLE-NOT-OLE",
                format!("this is not a {what} file (no compound-file header)"),
            ));
        }
        let major = rd16(data, 0x1A).unwrap_or(0);
        let shift = u32::from(rd16(data, 0x1E).unwrap_or(0));
        if !matches!(shift, 9 | 12) || rd16(data, 0x20) != Some(6) {
            return Err(corrupt("the compound file has an impossible sector size"));
        }
        let ssize = 1usize << shift;
        let nsect = (data.len() / ssize).saturating_sub(1);
        // FAT sector numbers: 109 in the header, the rest in the DIFAT chain.
        let nfat = rd32(data, 0x2C).unwrap_or(0) as usize;
        if nfat > nsect {
            return Err(corrupt(
                "the compound file lists more FAT sectors than it has",
            ));
        }
        let mut fat_sectors: Vec<u32> = (0..109)
            .filter_map(|i| rd32(data, 0x4C + i * 4))
            .filter(|s| *s != FREE)
            .take(nfat)
            .collect();
        let mut difat = rd32(data, 0x44).unwrap_or(END_OF_CHAIN);
        let mut hops = 0usize;
        while fat_sectors.len() < nfat && difat < END_OF_CHAIN - 2 {
            hops += 1;
            if hops > nsect {
                return Err(corrupt("the compound file's DIFAT chain loops"));
            }
            let sec = sector(data, ssize, difat)
                .ok_or_else(|| corrupt("a DIFAT sector lies past the end of the file"))?;
            let per = ssize / 4 - 1;
            let want = nfat.saturating_sub(fat_sectors.len());
            fat_sectors.extend(
                (0..per)
                    .filter_map(|i| rd32(sec, i * 4))
                    .filter(|s| *s != FREE)
                    .take(want),
            );
            difat = rd32(sec, per * 4).unwrap_or(END_OF_CHAIN);
        }
        let mut fat = Vec::with_capacity(fat_sectors.len().saturating_mul(ssize / 4));
        for s in fat_sectors {
            let sec = sector(data, ssize, s)
                .ok_or_else(|| corrupt("a FAT sector lies past the end of the file"))?;
            fat.extend((0..ssize / 4).filter_map(|i| rd32(sec, i * 4)));
        }
        let mut c = Compound {
            data,
            shift,
            fat,
            entries: Vec::new(),
            mini: Vec::new(),
            minifat: Vec::new(),
            cutoff: u64::from(rd32(data, 0x38).unwrap_or(4096)),
        };
        let dir_bytes = c.chain(ctx, rd32(data, 0x30).unwrap_or(END_OF_CHAIN), None)?;
        for e in dir_bytes.as_chunks::<128>().0 {
            let len = usize::from(rd16(e, 64).unwrap_or(0)).min(64);
            let units: Vec<u16> = e
                .get(..len.saturating_sub(2))
                .unwrap_or_default()
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_le_bytes(*c))
                .collect();
            let mut size = rd64(e, 120).unwrap_or(0);
            if major == 3 {
                size &= 0xFFFF_FFFF;
            }
            c.entries.push(DirEntry {
                name: String::from_utf16_lossy(&units),
                kind: e.get(66).copied().unwrap_or(0),
                start: rd32(e, 116).unwrap_or(END_OF_CHAIN),
                size,
            });
        }
        let (root_start, root_size) = c
            .entries
            .first()
            .filter(|r| r.kind == 5)
            .map(|r| (r.start, r.size))
            .ok_or_else(|| corrupt("the compound file has no root entry"))?;
        c.mini = c.chain(ctx, root_start, Some(root_size))?;
        let minifat_bytes = c.chain(ctx, rd32(data, 0x3C).unwrap_or(END_OF_CHAIN), None)?;
        c.minifat = (0..minifat_bytes.len() / 4)
            .filter_map(|i| rd32(&minifat_bytes, i * 4))
            .collect();
        Ok(c)
    }

    fn find(&self, name: &str, kind: u8) -> Option<&DirEntry> {
        self.entries
            .iter()
            .find(|e| e.kind == kind && e.name.eq_ignore_ascii_case(name))
    }

    /// Whether a stream of this name exists.
    pub(crate) fn has_stream(&self, name: &str) -> bool {
        self.find(name, 2).is_some()
    }

    /// Whether a storage (folder) of this name exists.
    pub(crate) fn has_storage(&self, name: &str) -> bool {
        self.find(name, 1).is_some()
    }

    /// The bytes of a named stream, or `None` when there is none.
    pub(crate) fn stream(&self, ctx: &Ctx, name: &str) -> Result<Option<Vec<u8>>> {
        let Some(e) = self.find(name, 2) else {
            return Ok(None);
        };
        let bytes = if e.size < self.cutoff {
            self.mini_chain(ctx, e.start, e.size)?
        } else {
            self.chain(ctx, e.start, Some(e.size))?
        };
        Ok(Some(bytes))
    }

    /// The bytes of a FAT chain, cut to `size` when given.
    fn chain(&self, ctx: &Ctx, start: u32, size: Option<u64>) -> Result<Vec<u8>> {
        let ssize = 1usize << self.shift;
        if let Some(n) = size {
            ctx.limits.check_decompressed(n, self.data.len() as u64)?;
        }
        let mut out = Vec::new();
        let mut s = start;
        let mut hops = 0usize;
        while s < END_OF_CHAIN - 3 {
            hops += 1;
            if hops > self.fat.len() {
                return Err(corrupt("a sector chain in the compound file loops"));
            }
            let sec = sector(self.data, ssize, s)
                .ok_or_else(|| corrupt("a sector chain runs past the end of the file"))?;
            out.extend_from_slice(sec);
            ctx.limits
                .check_decompressed(out.len() as u64, self.data.len() as u64)?;
            if size.is_some_and(|n| out.len() as u64 >= n) {
                break;
            }
            s = *self
                .fat
                .get(s as usize)
                .ok_or_else(|| corrupt("a sector chain points outside the FAT"))?;
        }
        if let Some(n) = size {
            if (out.len() as u64) < n {
                return Err(corrupt("a stream is shorter than the directory says"));
            }
            out.truncate(usize::try_from(n).unwrap_or(usize::MAX));
        }
        Ok(out)
    }

    /// A stream stored in the mini stream (streams under the cutoff size).
    fn mini_chain(&self, ctx: &Ctx, start: u32, size: u64) -> Result<Vec<u8>> {
        ctx.limits
            .check_decompressed(size, self.mini.len() as u64)?;
        let mut out = Vec::new();
        let mut s = start;
        let mut hops = 0usize;
        while s < END_OF_CHAIN - 3 && (out.len() as u64) < size {
            hops += 1;
            if hops > self.minifat.len() {
                return Err(corrupt("a mini-stream chain in the compound file loops"));
            }
            let off = (s as usize)
                .checked_mul(64)
                .ok_or_else(|| corrupt("bad mini sector"))?;
            let sec = self
                .mini
                .get(off..off.saturating_add(64))
                .ok_or_else(|| corrupt("a mini-stream chain runs past the mini stream"))?;
            out.extend_from_slice(sec);
            s = *self
                .minifat
                .get(s as usize)
                .ok_or_else(|| corrupt("a mini-stream chain points outside the mini FAT"))?;
        }
        if (out.len() as u64) < size {
            return Err(corrupt("a stream is shorter than the directory says"));
        }
        out.truncate(usize::try_from(size).unwrap_or(usize::MAX));
        Ok(out)
    }
}

fn sector(data: &[u8], ssize: usize, n: u32) -> Option<&[u8]> {
    let off = (n as usize).checked_add(1)?.checked_mul(ssize)?;
    data.get(off..off.checked_add(ssize)?)
}

/// Title, subject, author and keywords from a `\x05SummaryInformation`
/// property-set stream. Strings are in the set's code page (UTF-16 for 1200,
/// Windows-1252 otherwise).
pub(crate) fn summary_info(data: &[u8]) -> [Option<String>; 4] {
    let mut out: [Option<String>; 4] = Default::default();
    let Some(section) = rd32(data, 44).map(|v| v as usize) else {
        return out;
    };
    if rd16(data, 0) != Some(0xFFFE) {
        return out;
    }
    let count = rd32(data, section.saturating_add(4)).unwrap_or(0).min(256) as usize;
    let prop = |id: u32| -> Option<usize> {
        (0..count).find_map(|i| {
            let at = section.checked_add(8)?.checked_add(i.checked_mul(8)?)?;
            (rd32(data, at)? == id).then(|| {
                rd32(data, at.saturating_add(4)).map(|o| section.saturating_add(o as usize))
            })?
        })
    };
    let codepage = prop(1)
        .filter(|at| rd32(data, *at) == Some(2))
        .and_then(|at| rd16(data, at.saturating_add(4)))
        .unwrap_or(1252);
    for (slot, id) in out.iter_mut().zip([2u32, 3, 4, 5]) {
        let Some(at) = prop(id) else { continue };
        let kind = rd32(data, at).unwrap_or(0);
        let n = rd32(data, at.saturating_add(4)).unwrap_or(0).min(4096) as usize;
        let start = at.saturating_add(8);
        let s = match kind {
            0x1E if codepage == 1200 => data
                .get(start..start.saturating_add(n))
                .map(|b| utf16(b.as_chunks::<2>().0)),
            0x1E => data
                .get(start..start.saturating_add(n))
                .map(|b| b.iter().map(|&c| crate::txt::cp1252(c)).collect()),
            0x1F => data
                .get(start..start.saturating_add(n.saturating_mul(2)))
                .map(|b| utf16(b.as_chunks::<2>().0)),
            _ => None,
        };
        *slot = s
            .map(|s: String| s.trim_end_matches('\0').trim().to_string())
            .filter(|s| !s.is_empty());
    }
    out
}

fn utf16(units: &[[u8; 2]]) -> String {
    let u: Vec<u16> = units.iter().map(|c| u16::from_le_bytes(*c)).collect();
    String::from_utf16_lossy(&u)
}
