//! The sfnt container (TrueType and OpenType): bounds-checked reading,
//! checksums and writing.

use oxi_core::{OxiError, Result};

/// `true` / 0x00010000: TrueType outlines.
pub(crate) const TRUETYPE: u32 = 0x0001_0000;
/// `true`: old Apple TrueType.
pub(crate) const APPLE_TRUE: u32 = u32::from_be_bytes(*b"true");
/// `OTTO`: CFF outlines.
pub(crate) const OTTO: u32 = u32::from_be_bytes(*b"OTTO");
/// `ttcf`: a collection.
pub(crate) const TTCF: u32 = u32::from_be_bytes(*b"ttcf");

/// A four-byte table tag.
pub(crate) type Tag = [u8; 4];

/// Most tables accepted in one font. The format allows 65,535; real fonts have
/// a few dozen.
pub(crate) const MAX_TABLES: usize = 1024;

pub(crate) fn truncated(what: &str) -> OxiError {
    OxiError::corrupt("E-FONT-TRUNCATED", format!("the font ends inside {what}"))
}

/// Big-endian reads that fail instead of panicking.
pub(crate) fn u16_at(d: &[u8], off: usize) -> Result<u16> {
    let end = off.checked_add(2).ok_or_else(|| truncated("a table"))?;
    let b = d.get(off..end).ok_or_else(|| truncated("a table"))?;
    Ok(u16::from_be_bytes([b[0], b[1]]))
}
pub(crate) fn i16_at(d: &[u8], off: usize) -> Result<i16> {
    u16_at(d, off).map(|v| v as i16)
}
pub(crate) fn u32_at(d: &[u8], off: usize) -> Result<u32> {
    let end = off.checked_add(4).ok_or_else(|| truncated("a table"))?;
    let b = d.get(off..end).ok_or_else(|| truncated("a table"))?;
    Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}
pub(crate) fn slice(d: &[u8], off: usize, len: usize) -> Result<&[u8]> {
    let end = off.checked_add(len).ok_or_else(|| truncated("a table"))?;
    d.get(off..end).ok_or_else(|| truncated("a table"))
}

/// A sequential big-endian reader.
pub(crate) struct Rd<'a> {
    data: &'a [u8],
    pos: usize,
    what: &'static str,
}

impl<'a> Rd<'a> {
    pub(crate) fn new(data: &'a [u8], what: &'static str) -> Self {
        Self { data, pos: 0, what }
    }
    pub(crate) fn pos(&self) -> usize {
        self.pos
    }
    pub(crate) fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }
    pub(crate) fn bytes(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self
            .pos
            .checked_add(n)
            .ok_or_else(|| truncated(self.what))?;
        let b = self
            .data
            .get(self.pos..end)
            .ok_or_else(|| truncated(self.what))?;
        self.pos = end;
        Ok(b)
    }
    pub(crate) fn u8(&mut self) -> Result<u8> {
        Ok(self.bytes(1)?[0])
    }
    pub(crate) fn u16(&mut self) -> Result<u16> {
        let b = self.bytes(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }
    pub(crate) fn i16(&mut self) -> Result<i16> {
        Ok(self.u16()? as i16)
    }
    pub(crate) fn u32(&mut self) -> Result<u32> {
        let b = self.bytes(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    pub(crate) fn tag(&mut self) -> Result<Tag> {
        let b = self.bytes(4)?;
        Ok([b[0], b[1], b[2], b[3]])
    }
}

/// OpenType table checksum: the wrapping sum of big-endian words, zero padded.
pub(crate) fn checksum(data: &[u8]) -> u32 {
    let mut sum = 0u32;
    let (words, rest) = data.as_chunks::<4>();
    for c in words {
        sum = sum.wrapping_add(u32::from_be_bytes(*c));
    }
    if !rest.is_empty() {
        let mut last = [0u8; 4];
        last[..rest.len()].copy_from_slice(rest);
        sum = sum.wrapping_add(u32::from_be_bytes(last));
    }
    sum
}

/// Checksum of a `head` table with `checkSumAdjustment` treated as zero.
pub(crate) fn head_checksum(head: &[u8]) -> u32 {
    let mut copy = head.to_vec();
    if let Some(adj) = copy.get_mut(8..12) {
        adj.fill(0);
    }
    checksum(&copy)
}

/// Printable tag.
pub(crate) fn tag_str(tag: &Tag) -> String {
    tag.iter()
        .map(|b| {
            if b.is_ascii_graphic() || *b == b' ' {
                char::from(*b)
            } else {
                '?'
            }
        })
        .collect()
}

/// One table of a parsed font.
#[derive(Debug, Clone, Copy)]
pub(crate) struct TableRec<'a> {
    pub tag: Tag,
    /// Checksum as recorded in the directory.
    #[cfg_attr(not(test), allow(dead_code))]
    pub checksum: u32,
    /// Offset from the start of the file.
    #[cfg_attr(not(test), allow(dead_code))]
    pub offset: u32,
    pub data: &'a [u8],
}

/// A parsed sfnt: flavor and tables, borrowed from the file.
#[derive(Debug, Clone)]
pub(crate) struct Sfnt<'a> {
    pub flavor: u32,
    pub tables: Vec<TableRec<'a>>,
}

impl<'a> Sfnt<'a> {
    /// Parse the table directory at `dir` in `file`. Table offsets are relative to
    /// the start of `file` (as in collections).
    pub(crate) fn parse_at(file: &'a [u8], dir: usize) -> Result<Self> {
        let head = file
            .get(dir..)
            .filter(|d| d.len() >= 12)
            .ok_or_else(|| truncated("the sfnt header"))?;
        let mut r = Rd::new(head, "the table directory");
        let flavor = r.u32()?;
        if !matches!(flavor, TRUETYPE | APPLE_TRUE | OTTO) {
            return Err(OxiError::corrupt(
                "E-FONT-NOT-A-FONT",
                "the data is not a TrueType or OpenType font",
            ));
        }
        let num = usize::from(r.u16()?);
        r.bytes(6)?;
        if num == 0 {
            return Err(OxiError::corrupt(
                "E-FONT-TABLE-DIRECTORY",
                "the font has no tables",
            ));
        }
        if num > MAX_TABLES {
            return Err(OxiError::corrupt(
                "E-FONT-TABLE-DIRECTORY",
                format!("the font claims {num} tables"),
            ));
        }
        let mut tables: Vec<TableRec<'a>> = Vec::with_capacity(num);
        for _ in 0..num {
            let tag = r.tag()?;
            let sum = r.u32()?;
            let offset = r.u32()?;
            let length = r.u32()?;
            let start = usize::try_from(offset).map_err(|_| bounds(&tag))?;
            let len = usize::try_from(length).map_err(|_| bounds(&tag))?;
            let data = start
                .checked_add(len)
                .and_then(|end| file.get(start..end))
                .ok_or_else(|| bounds(&tag))?;
            if tables.iter().any(|t| t.tag == tag) {
                return Err(OxiError::corrupt(
                    "E-FONT-TABLE-DIRECTORY",
                    format!("the table `{}` appears twice", tag_str(&tag)),
                ));
            }
            tables.push(TableRec {
                tag,
                checksum: sum,
                offset,
                data,
            });
        }
        Ok(Self { flavor, tables })
    }

    /// Parse a standalone font.
    pub(crate) fn parse(file: &'a [u8]) -> Result<Self> {
        Self::parse_at(file, 0)
    }

    pub(crate) fn get(&self, tag: &Tag) -> Option<&'a [u8]> {
        self.tables.iter().find(|t| &t.tag == tag).map(|t| t.data)
    }

    pub(crate) fn has(&self, tag: &Tag) -> bool {
        self.tables.iter().any(|t| &t.tag == tag)
    }

    /// Whether the font has CFF or CFF2 outlines.
    pub(crate) fn is_cff(&self) -> bool {
        self.flavor == OTTO || self.has(b"CFF ") || self.has(b"CFF2")
    }

    /// Owned copies of every table, in directory order.
    pub(crate) fn owned_tables(&self) -> Vec<(Tag, Vec<u8>)> {
        self.tables
            .iter()
            .map(|t| (t.tag, t.data.to_vec()))
            .collect()
    }
}

fn bounds(tag: &Tag) -> OxiError {
    OxiError::corrupt(
        "E-FONT-TABLE-BOUNDS",
        format!("the table `{}` lies outside the file", tag_str(tag)),
    )
}

/// Offsets of the faces in a TrueType/OpenType collection.
pub(crate) fn collection_offsets(file: &[u8]) -> Result<Vec<usize>> {
    let mut r = Rd::new(file, "the collection header");
    if r.u32()? != TTCF {
        return Err(OxiError::corrupt(
            "E-FONT-NOT-COLLECTION",
            "the font is not a TrueType/OpenType collection",
        ));
    }
    r.u32()?; // version
    let n = usize::try_from(r.u32()?).unwrap_or(usize::MAX);
    if n == 0 || n > MAX_TABLES || n.saturating_mul(4) > r.remaining() {
        return Err(OxiError::corrupt(
            "E-FONT-TABLE-DIRECTORY",
            "the collection header has an impossible face count",
        ));
    }
    (0..n)
        .map(|_| Ok(r.u32()? as usize))
        .collect::<Result<Vec<_>>>()
}

/// Pad to a multiple of four bytes.
pub(crate) fn pad4(v: &mut Vec<u8>) {
    while !v.len().is_multiple_of(4) {
        v.push(0);
    }
}

/// Write an sfnt from tables: sorted directory, 4-byte alignment, fresh
/// checksums and `head.checkSumAdjustment`.
pub(crate) fn build(flavor: u32, mut tables: Vec<(Tag, Vec<u8>)>) -> Result<Vec<u8>> {
    tables.sort_by_key(|t| t.0);
    let num = u16::try_from(tables.len())
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| OxiError::internal("an sfnt needs 1 to 65,535 tables"))?;
    let mut entry_selector = 0u16;
    while (2u32 << entry_selector) <= u32::from(num) {
        entry_selector += 1;
    }
    let search_range = (1u16 << entry_selector).saturating_mul(16);
    let range_shift = num.saturating_mul(16).saturating_sub(search_range);

    let dir_len = 12 + 16 * tables.len();
    let total: usize = dir_len + tables.iter().map(|t| (t.1.len() + 3) & !3).sum::<usize>();
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(&flavor.to_be_bytes());
    out.extend_from_slice(&num.to_be_bytes());
    out.extend_from_slice(&search_range.to_be_bytes());
    out.extend_from_slice(&entry_selector.to_be_bytes());
    out.extend_from_slice(&range_shift.to_be_bytes());

    let mut offset = dir_len;
    let mut head_at = None;
    for (tag, data) in &mut tables {
        if tag == b"head" {
            if let Some(adj) = data.get_mut(8..12) {
                adj.fill(0);
            }
            head_at = Some(offset);
        }
        let len = u32::try_from(data.len()).map_err(|_| OxiError::internal("table over 4 GB"))?;
        let off = u32::try_from(offset).map_err(|_| OxiError::internal("font over 4 GB"))?;
        out.extend_from_slice(tag);
        out.extend_from_slice(&checksum(data).to_be_bytes());
        out.extend_from_slice(&off.to_be_bytes());
        out.extend_from_slice(&len.to_be_bytes());
        offset += (data.len() + 3) & !3;
    }
    for (_, data) in &tables {
        out.extend_from_slice(data);
        pad4(&mut out);
    }
    if let Some(at) = head_at {
        let value = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
        if let Some(adj) = out.get_mut(at + 8..at + 12) {
            adj.copy_from_slice(&value.to_be_bytes());
        }
    }
    Ok(out)
}

/// The output format for an sfnt of this flavor.
pub(crate) fn format_for(sfnt: &Sfnt<'_>) -> oxi_core::FormatId {
    if sfnt.is_cff() {
        oxi_core::format::OTF
    } else {
        oxi_core::format::TTF
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn build_then_parse() {
        let mut head = vec![0u8; 54];
        head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes());
        let font = build(
            TRUETYPE,
            vec![
                (*b"zzzz", vec![1, 2, 3]),
                (*b"head", head),
                (*b"abcd", vec![9; 8]),
            ],
        )
        .unwrap();
        let s = Sfnt::parse(&font).unwrap();
        assert_eq!(s.tables.len(), 3);
        assert_eq!(s.tables[0].tag, *b"abcd");
        assert_eq!(s.get(b"zzzz").unwrap(), &[1, 2, 3]);
        // Whole-font checksum with the adjustment is the magic constant.
        assert_eq!(checksum(&font), 0xB1B0_AFBA);
        for t in &s.tables {
            let want = if &t.tag == b"head" {
                head_checksum(t.data)
            } else {
                checksum(t.data)
            };
            assert_eq!(t.checksum, want);
        }
    }

    #[test]
    fn hostile_directories() {
        assert_eq!(Sfnt::parse(b"").unwrap_err().code, "E-FONT-TRUNCATED");
        assert_eq!(
            Sfnt::parse(b"PK\x03\x04aaaaaaaaaaaa").unwrap_err().code,
            "E-FONT-NOT-A-FONT"
        );
        let mut f = Vec::new();
        f.extend_from_slice(&TRUETYPE.to_be_bytes());
        f.extend_from_slice(&[0, 1, 0, 16, 0, 0, 0, 0]);
        f.extend_from_slice(b"head");
        f.extend_from_slice(&[0, 0, 0, 0]);
        f.extend_from_slice(&0xFFFF_FFF0u32.to_be_bytes());
        f.extend_from_slice(&100u32.to_be_bytes());
        assert_eq!(Sfnt::parse(&f).unwrap_err().code, "E-FONT-TABLE-BOUNDS");
        f[4..6].copy_from_slice(&[0xff, 0xff]);
        assert!(Sfnt::parse(&f).is_err());
        assert!(collection_offsets(b"ttcf\0\x01\0\0\xff\xff\xff\xff").is_err());
    }
}
