//! `sheet.decode.xls`: Excel 97–2003 workbooks (BIFF8 in an OLE2 compound file).
//!
//! Both layers are read here with bounds-checked code, no third-party parser:
//! the compound file (header, FAT, DIFAT, directory, mini stream) only far
//! enough to pull out the `Workbook` stream, then the BIFF8 records of the
//! workbook globals (shared strings, number formats, cell styles, sheet list,
//! 1904 date mode) and of each worksheet (labels, numbers, RK numbers, booleans,
//! errors and cached formula results). Formulas are never evaluated. Every
//! chain walk is bounded by the sector count, every length by the buffer, and
//! the decoded stream by `max_decompressed_bytes`.
//!
//! Excel 5/95 workbooks (BIFF5, `Book` stream) and encrypted ones are refused
//! with a plain message.

use crate::table::{CellVal, serial_to_ms, sheet_from_cells, sheet_rows};
use crate::{check_cells, one_blob};
use oxi_core::ir::Table;
use oxi_core::{
    Ctx, FormatId, IrKind, OptionSchema, OxiError, Result, Signature, Tool, ToolOptions, Value,
};

/// Excel 97–2003 workbook. Not in the frozen format table; `oxi-detect`
/// recognises it under the same id.
pub(crate) const XLS: FormatId = FormatId("xls");

fn corrupt(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-SHEET-XLS-CORRUPT", message)
        .with_hint("the workbook is damaged; open it in a spreadsheet app and save it again")
}

fn rd16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes([
        *b.get(at)?,
        *b.get(at.checked_add(1)?)?,
    ]))
}

fn rd32(b: &[u8], at: usize) -> Option<u32> {
    let s: [u8; 4] = b.get(at..at.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_le_bytes(s))
}

fn rd64(b: &[u8], at: usize) -> Option<u64> {
    let s: [u8; 8] = b.get(at..at.checked_add(8)?)?.try_into().ok()?;
    Some(u64::from_le_bytes(s))
}

// ---------------------------------------------------------------- compound file

const END_OF_CHAIN: u32 = 0xFFFF_FFFE;
const FREE: u32 = 0xFFFF_FFFF;

struct Cfb<'a> {
    data: &'a [u8],
    shift: u32,
    fat: Vec<u32>,
    major: u16,
}

/// One directory entry: name, type (2 stream, 5 root), start sector, size.
struct DirEntry {
    name: String,
    kind: u8,
    start: u32,
    size: u64,
}

/// An opened compound file: the reader, its directory, the mini stream, the
/// mini FAT and the mini-stream cutoff.
type Opened<'a> = (Cfb<'a>, Vec<DirEntry>, Vec<u8>, Vec<u32>, u32);

impl<'a> Cfb<'a> {
    fn open(ctx: &Ctx, data: &'a [u8]) -> Result<Opened<'a>> {
        if data.get(..8) != Some(b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1") || data.len() < 512 {
            return Err(OxiError::corrupt(
                "E-SHEET-XLS-NOT-OLE",
                "this is not an Excel 97-2003 workbook (no compound-file header)",
            )
            .with_hint("if it opens in Excel, save it as .xlsx and convert that"));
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
            fat_sectors.extend(
                (0..per)
                    .filter_map(|i| rd32(sec, i * 4))
                    .filter(|s| *s != FREE)
                    .take(nfat - fat_sectors.len()),
            );
            difat = rd32(sec, per * 4).unwrap_or(END_OF_CHAIN);
        }
        let mut fat = Vec::with_capacity(fat_sectors.len() * ssize / 4);
        for s in fat_sectors {
            let sec = sector(data, ssize, s)
                .ok_or_else(|| corrupt("a FAT sector lies past the end of the file"))?;
            fat.extend((0..ssize / 4).filter_map(|i| rd32(sec, i * 4)));
        }
        let cfb = Cfb {
            data,
            shift,
            fat,
            major,
        };
        // Directory.
        let dir_bytes = cfb.chain(ctx, rd32(data, 0x30).unwrap_or(END_OF_CHAIN), None)?;
        let mut entries = Vec::new();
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
            if cfb.major == 3 {
                size &= 0xFFFF_FFFF;
            }
            entries.push(DirEntry {
                name: String::from_utf16_lossy(&units),
                kind: e.get(66).copied().unwrap_or(0),
                start: rd32(e, 116).unwrap_or(END_OF_CHAIN),
                size,
            });
        }
        let root = entries
            .first()
            .filter(|r| r.kind == 5)
            .ok_or_else(|| corrupt("the compound file has no root entry"))?;
        let mini_stream = cfb.chain(ctx, root.start, Some(root.size))?;
        let minifat_bytes = cfb.chain(ctx, rd32(data, 0x3C).unwrap_or(END_OF_CHAIN), None)?;
        let minifat: Vec<u32> = (0..minifat_bytes.len() / 4)
            .filter_map(|i| rd32(&minifat_bytes, i * 4))
            .collect();
        let cutoff = rd32(data, 0x38).unwrap_or(4096);
        Ok((cfb, entries, mini_stream, minifat, cutoff))
    }

    /// The bytes of a FAT chain, cut to `size` when given. Bounded by the
    /// sector count (a loop is corrupt) and by `max_decompressed_bytes`.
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
            out.truncate(usize::try_from(n).unwrap_or(usize::MAX));
        }
        Ok(out)
    }
}

fn sector(data: &[u8], ssize: usize, n: u32) -> Option<&[u8]> {
    let off = (n as usize).checked_add(1)?.checked_mul(ssize)?;
    data.get(off..off.checked_add(ssize)?)
}

/// A stream read from the mini stream (streams under the cutoff size).
fn mini_chain(ctx: &Ctx, mini: &[u8], minifat: &[u32], start: u32, size: u64) -> Result<Vec<u8>> {
    ctx.limits.check_decompressed(size, mini.len() as u64)?;
    let mut out = Vec::new();
    let mut s = start;
    let mut hops = 0usize;
    while s < END_OF_CHAIN - 3 && (out.len() as u64) < size {
        hops += 1;
        if hops > minifat.len() {
            return Err(corrupt("a mini-stream chain in the compound file loops"));
        }
        let off = (s as usize)
            .checked_mul(64)
            .ok_or_else(|| corrupt("bad mini sector"))?;
        let sec = mini
            .get(off..off.saturating_add(64))
            .ok_or_else(|| corrupt("a mini-stream chain runs past the mini stream"))?;
        out.extend_from_slice(sec);
        s = *minifat
            .get(s as usize)
            .ok_or_else(|| corrupt("a mini-stream chain points outside the mini FAT"))?;
    }
    out.truncate(usize::try_from(size).unwrap_or(usize::MAX));
    Ok(out)
}

/// The `Workbook` stream of an XLS file.
fn workbook_stream(ctx: &Ctx, data: &[u8]) -> Result<Vec<u8>> {
    let (cfb, entries, mini, minifat, cutoff) = Cfb::open(ctx, data)?;
    let find = |name: &str| {
        entries
            .iter()
            .find(|e| e.kind == 2 && e.name.eq_ignore_ascii_case(name))
    };
    if find("EncryptedPackage").is_some() {
        return Err(OxiError::password(
            "E-SHEET-XLS-ENCRYPTED",
            "this workbook is password-protected",
        )
        .with_hint("open it in a spreadsheet app, remove the password and save it again"));
    }
    let Some(wb) = find("Workbook") else {
        if find("Book").is_some() {
            return Err(OxiError::unsupported(
                "E-SHEET-XLS-OLD",
                "this is an Excel 5.0/95 workbook, which is not supported (only Excel 97-2003 and newer)",
            )
            .with_hint("open it in a spreadsheet app and save it as .xlsx"));
        }
        return Err(OxiError::corrupt(
            "E-SHEET-XLS-NOT-WORKBOOK",
            "this compound file has no workbook in it (it may be a Word or PowerPoint file)",
        ));
    };
    if wb.size < u64::from(cutoff) {
        mini_chain(ctx, &mini, &minifat, wb.start, wb.size)
    } else {
        cfb.chain(ctx, wb.start, Some(wb.size))
    }
}

// ---------------------------------------------------------------- BIFF8 records

/// A record type and its payload, with any CONTINUE records that follow.
struct Record<'a> {
    kind: u16,
    /// Payload, then each CONTINUE payload.
    parts: Vec<&'a [u8]>,
}

/// Records from `pos` on, each with its CONTINUE records.
fn records(stream: &[u8], mut pos: usize) -> impl Iterator<Item = Result<(usize, Record<'_>)>> {
    std::iter::from_fn(move || {
        if pos.checked_add(4)? > stream.len() {
            return None;
        }
        let at = pos;
        let kind = rd16(stream, pos)?;
        let len = usize::from(rd16(stream, pos + 2)?);
        let Some(body) = stream.get(pos + 4..pos + 4 + len) else {
            pos = stream.len();
            return Some(Err(corrupt("a workbook record is cut short")));
        };
        pos += 4 + len;
        let mut parts = vec![body];
        while rd16(stream, pos) == Some(0x003C) {
            let clen = usize::from(rd16(stream, pos + 2).unwrap_or(0));
            match stream.get(pos + 4..pos + 4 + clen) {
                Some(c) => parts.push(c),
                None => {
                    pos = stream.len();
                    return Some(Err(corrupt("a CONTINUE record is cut short")));
                }
            }
            pos += 4 + clen;
        }
        Some(Ok((at, Record { kind, parts })))
    })
}

/// Reads across a record's parts. String character data that crosses into a
/// CONTINUE part starts with a fresh option byte there (MS-XLS 2.1.7.2).
struct Reader<'a, 'b> {
    parts: &'b [&'a [u8]],
    part: usize,
    pos: usize,
}

impl<'a, 'b> Reader<'a, 'b> {
    fn new(parts: &'b [&'a [u8]]) -> Self {
        Self {
            parts,
            part: 0,
            pos: 0,
        }
    }
    fn cur(&self) -> &'a [u8] {
        self.parts.get(self.part).copied().unwrap_or_default()
    }
    /// Move to the next part when this one is used up; false at the end.
    fn ensure(&mut self) -> bool {
        while self.pos >= self.cur().len() {
            if self.part + 1 >= self.parts.len() {
                return false;
            }
            self.part += 1;
            self.pos = 0;
        }
        true
    }
    fn u8(&mut self) -> Option<u8> {
        if !self.ensure() {
            return None;
        }
        let b = *self.cur().get(self.pos)?;
        self.pos += 1;
        Some(b)
    }
    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes([self.u8()?, self.u8()?]))
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes([
            self.u8()?,
            self.u8()?,
            self.u8()?,
            self.u8()?,
        ]))
    }
    fn skip(&mut self, mut n: usize) -> Option<()> {
        while n > 0 {
            if !self.ensure() {
                return None;
            }
            let take = n.min(self.cur().len() - self.pos);
            self.pos += take;
            n -= take;
        }
        Some(())
    }
    /// `cch` characters, compressed (Latin-1) or UTF-16LE per `high`; a new
    /// option byte starts each CONTINUE part the characters run into.
    fn chars(&mut self, cch: usize, mut high: bool) -> Option<String> {
        let mut units: Vec<u16> = Vec::with_capacity(cch.min(32_768));
        while units.len() < cch {
            if self.pos >= self.cur().len() {
                if self.part + 1 >= self.parts.len() {
                    return None;
                }
                self.part += 1;
                self.pos = 0;
                high = self.cur().first()? & 1 == 1;
                self.pos = 1;
            }
            let b = self.cur();
            if high {
                let lo = *b.get(self.pos)?;
                let hi = *b.get(self.pos + 1)?;
                units.push(u16::from_le_bytes([lo, hi]));
                self.pos += 2;
            } else {
                units.push(u16::from(*b.get(self.pos)?));
                self.pos += 1;
            }
        }
        Some(String::from_utf16_lossy(&units))
    }
    /// An XLUnicodeRichExtendedString (SST entries): count, flags, optional
    /// run and extension sizes, characters, then the runs and extension.
    fn rich_string(&mut self) -> Option<String> {
        let cch = usize::from(self.u16()?);
        let flags = self.u8()?;
        let runs = if flags & 0x08 != 0 {
            usize::from(self.u16()?)
        } else {
            0
        };
        let ext = if flags & 0x04 != 0 {
            self.u32()? as usize
        } else {
            0
        };
        let s = self.chars(cch, flags & 1 == 1)?;
        self.skip(runs.checked_mul(4)?)?;
        self.skip(ext)?;
        Some(s)
    }
}

/// An XLUnicodeString in one buffer: u16 count, option byte, characters.
fn unicode_string(b: &[u8], at: usize) -> Option<String> {
    let cch = usize::from(rd16(b, at)?);
    let flags = *b.get(at + 2)?;
    let parts = [b.get(at + 3..)?];
    Reader::new(&parts).chars(cch, flags & 1 == 1)
}

/// The number an RK value holds (MS-XLS 2.5.217).
fn rk_number(rk: u32) -> f64 {
    let v = if rk & 2 != 0 {
        f64::from((rk as i32) >> 2)
    } else {
        f64::from_bits(u64::from(rk & 0xFFFF_FFFC) << 32)
    };
    if rk & 1 != 0 { v / 100.0 } else { v }
}

/// Built-in number formats that show dates or times.
fn builtin_is_date(id: u16) -> bool {
    matches!(id, 14..=22 | 27..=36 | 45..=47 | 50..=58)
}

/// Whether a custom format code shows a date or time: a `d`, `m`, `y`, `h` or
/// `s` outside quotes, escapes and colour or condition brackets.
fn code_is_date(code: &str) -> bool {
    let mut quoted = false;
    let mut bracket = false;
    let mut chars = code.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => quoted = !quoted,
            _ if quoted => {}
            '\\' | '_' | '*' => {
                chars.next();
            }
            '[' => bracket = true,
            ']' => bracket = false,
            _ if bracket => {}
            'd' | 'D' | 'm' | 'M' | 'y' | 'Y' | 'h' | 'H' | 's' | 'S' => return true,
            _ => {}
        }
    }
    false
}

struct Globals {
    sst: Vec<String>,
    /// Per XF index: whether its number format is a date.
    date_xf: Vec<bool>,
    date1904: bool,
    /// (name, stream offset of the sheet's BOF) for worksheets.
    sheets: Vec<(String, usize)>,
}

fn globals(ctx: &Ctx, stream: &[u8]) -> Result<Globals> {
    let mut g = Globals {
        sst: Vec::new(),
        date_xf: Vec::new(),
        date1904: false,
        sheets: Vec::new(),
    };
    let mut custom: Vec<(u16, bool)> = Vec::new();
    let mut xf_formats: Vec<u16> = Vec::new();
    let mut first = true;
    for r in records(stream, 0) {
        let (_, rec) = r?;
        let body = rec.parts.first().copied().unwrap_or_default();
        if first {
            first = false;
            if rec.kind != 0x0809 {
                return Err(corrupt(
                    "the workbook stream does not start with a BOF record",
                ));
            }
            if rd16(body, 0) != Some(0x0600) {
                return Err(OxiError::unsupported(
                    "E-SHEET-XLS-OLD",
                    "this workbook was saved by Excel 95 or older, which is not supported",
                )
                .with_hint("open it in a spreadsheet app and save it as .xlsx"));
            }
            continue;
        }
        match rec.kind {
            0x000A => break,
            0x002F => {
                return Err(OxiError::password(
                    "E-SHEET-XLS-ENCRYPTED",
                    "this workbook is password-protected",
                )
                .with_hint("open it in a spreadsheet app, remove the password and save it again"));
            }
            0x0022 => g.date1904 = rd16(body, 0) == Some(1),
            0x041E => {
                if let (Some(id), Some(code)) = (rd16(body, 0), unicode_string(body, 2)) {
                    custom.push((id, code_is_date(&code)));
                }
            }
            0x00E0 => xf_formats.push(rd16(body, 2).unwrap_or(0)),
            0x0085 => {
                let pos = rd32(body, 0).ok_or_else(|| corrupt("short BOUNDSHEET record"))? as usize;
                // Sheet type 0 is a worksheet (2 chart, 6 VB module, 1 macro sheet).
                let kind = body.get(5).copied().unwrap_or(0);
                let cch = usize::from(body.get(6).copied().unwrap_or(0));
                let high = body.get(7).copied().unwrap_or(0) & 1 == 1;
                let parts = [body.get(8..).unwrap_or_default()];
                let name = Reader::new(&parts)
                    .chars(cch, high)
                    .ok_or_else(|| corrupt("a sheet name is cut short"))?;
                if kind == 0 {
                    g.sheets.push((name, pos));
                } else {
                    ctx.warn(
                        "W-SHEET-SKIPPED",
                        format!("sheet `{name}` is not a worksheet (a chart or macro sheet) and was skipped"),
                    );
                }
            }
            0x00FC => {
                let mut rd = Reader::new(&rec.parts);
                let _total = rd.u32();
                let unique = rd.u32().unwrap_or(0) as u64;
                check_cells(ctx, unique)?;
                for _ in 0..unique {
                    match rd.rich_string() {
                        Some(s) => g.sst.push(s),
                        None => {
                            ctx.warn(
                                "W-SHEET-XLS-SST",
                                "the shared string table is shorter than it says; missing strings are empty",
                            );
                            break;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    g.date_xf = xf_formats
        .iter()
        .map(|f| {
            custom
                .iter()
                .rev()
                .find(|(id, _)| id == f)
                .map_or_else(|| builtin_is_date(*f), |(_, d)| *d)
        })
        .collect();
    Ok(g)
}

fn number_cell(g: &Globals, xf: u16, f: f64) -> CellVal {
    if !f.is_finite() {
        return CellVal::Null;
    }
    if g.date_xf.get(usize::from(xf)).copied().unwrap_or(false) {
        return serial_to_ms(f, g.date1904).map_or(CellVal::Float(f), CellVal::Date);
    }
    if f.fract() == 0.0 && f.abs() < 9.007_199_254_740_992e15 {
        CellVal::Int(f as i64)
    } else {
        CellVal::Float(f)
    }
}

fn error_text(code: u8) -> &'static str {
    match code {
        0x00 => "#NULL!",
        0x07 => "#DIV/0!",
        0x0F => "#VALUE!",
        0x17 => "#REF!",
        0x1D => "#NAME?",
        0x24 => "#NUM!",
        0x2A => "#N/A",
        _ => "#ERROR!",
    }
}

/// The cells of the worksheet whose BOF is at `pos`.
fn sheet_cells(
    ctx: &Ctx,
    stream: &[u8],
    pos: usize,
    g: &Globals,
) -> Result<Vec<(u32, u32, CellVal)>> {
    let mut cells = Vec::new();
    let mut pending_string: Option<(u32, u32)> = None;
    let mut first = true;
    for r in records(stream, pos) {
        let (_, rec) = r?;
        let b = rec.parts.first().copied().unwrap_or_default();
        if first {
            first = false;
            if rec.kind != 0x0809 {
                return Err(corrupt("a sheet's offset does not point at its BOF record"));
            }
            continue;
        }
        let rc = || -> Option<(u32, u32, u16)> {
            Some((u32::from(rd16(b, 0)?), u32::from(rd16(b, 2)?), rd16(b, 4)?))
        };
        match rec.kind {
            0x000A => break,
            0x00FD => {
                if let (Some((r, c, _)), Some(i)) = (rc(), rd32(b, 6)) {
                    let s = g.sst.get(i as usize).cloned().unwrap_or_default();
                    cells.push((r, c, CellVal::Str(s)));
                }
            }
            0x0204 | 0x00D6 => {
                if let Some((r, c, _)) = rc() {
                    let cch = usize::from(rd16(b, 6).unwrap_or(0));
                    let high = b.get(8).copied().unwrap_or(0) & 1 == 1;
                    let mut parts: Vec<&[u8]> = vec![b.get(9..).unwrap_or_default()];
                    parts.extend(rec.parts.iter().skip(1));
                    if let Some(s) = Reader::new(&parts).chars(cch, high) {
                        cells.push((r, c, CellVal::Str(s)));
                    }
                }
            }
            0x0203 => {
                if let (Some((r, c, xf)), Some(bits)) = (rc(), rd64(b, 6)) {
                    cells.push((r, c, number_cell(g, xf, f64::from_bits(bits))));
                }
            }
            0x027E => {
                if let (Some((r, c, xf)), Some(rk)) = (rc(), rd32(b, 6)) {
                    cells.push((r, c, number_cell(g, xf, rk_number(rk))));
                }
            }
            0x00BD => {
                // Row, first column, then (xf, rk) pairs, then the last column.
                let (Some(r), Some(c0)) = (rd16(b, 0), rd16(b, 2)) else {
                    continue;
                };
                let n = b.len().saturating_sub(6) / 6;
                for i in 0..n {
                    let at = 4 + i * 6;
                    if let (Some(xf), Some(rk)) = (rd16(b, at), rd32(b, at + 2)) {
                        let c = u32::from(c0) + i as u32;
                        cells.push((u32::from(r), c, number_cell(g, xf, rk_number(rk))));
                    }
                }
            }
            0x0205 => {
                if let Some((r, c, _)) = rc() {
                    let v = b.get(6).copied().unwrap_or(0);
                    let v = if b.get(7).copied().unwrap_or(0) == 1 {
                        CellVal::Str(error_text(v).into())
                    } else {
                        CellVal::Bool(v != 0)
                    };
                    cells.push((r, c, v));
                }
            }
            0x0006 => {
                let Some((r, c, xf)) = rc() else { continue };
                let res = b.get(6..14).unwrap_or_default();
                if res.len() == 8 && res.get(6..8) == Some(&[0xFF, 0xFF]) {
                    match res.first().copied().unwrap_or(0) {
                        0 => pending_string = Some((r, c)),
                        1 => {
                            cells.push((r, c, CellVal::Bool(res.get(2).copied().unwrap_or(0) != 0)))
                        }
                        2 => cells.push((
                            r,
                            c,
                            CellVal::Str(error_text(res.get(2).copied().unwrap_or(0)).into()),
                        )),
                        _ => {}
                    }
                } else if let Some(bits) = rd64(b, 6) {
                    cells.push((r, c, number_cell(g, xf, f64::from_bits(bits))));
                }
            }
            0x0207 => {
                if let Some((r, c)) = pending_string.take() {
                    let cch = usize::from(rd16(b, 0).unwrap_or(0));
                    let high = b.get(2).copied().unwrap_or(0) & 1 == 1;
                    let mut parts: Vec<&[u8]> = vec![b.get(3..).unwrap_or_default()];
                    parts.extend(rec.parts.iter().skip(1));
                    if let Some(s) = Reader::new(&parts).chars(cch, high) {
                        cells.push((r, c, CellVal::Str(s)));
                    }
                }
            }
            _ => {}
        }
        if cells.len() % 65_536 == 0 {
            ctx.check_cancelled()?;
            check_cells(ctx, cells.len() as u64)?;
        }
    }
    check_cells(ctx, cells.len() as u64)?;
    Ok(cells)
}

/// Decode an XLS workbook.
pub(crate) fn decode(ctx: &Ctx, data: &[u8], header: bool) -> Result<Table> {
    ctx.limits.check_input(data.len() as u64)?;
    let stream = workbook_stream(ctx, data)?;
    let g = globals(ctx, &stream)?;
    let total = g.sheets.len() as u64;
    let mut sheets = Vec::new();
    let mut cells_total = 0u64;
    for (i, (name, pos)) in g.sheets.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64 + 1, total, "page");
        let cells = sheet_cells(ctx, &stream, *pos, &g).map_err(|e| e.at_page(i as u64 + 1))?;
        let sheet = sheet_from_cells(ctx, name.clone(), cells, header)?;
        cells_total = cells_total.saturating_add((sheet_rows(&sheet) * sheet.columns.len()) as u64);
        check_cells(ctx, cells_total)?;
        sheets.push(sheet);
    }
    Ok(Table { sheets })
}

#[derive(ToolOptions)]
struct XlsOpts {
    /// The first row holds column names
    #[opt(default = true)]
    header: bool,
}

/// `sheet.decode.xls`
pub(crate) struct DecodeXls;
impl Tool for DecodeXls {
    fn id(&self) -> &'static str {
        "sheet.decode.xls"
    }
    fn summary(&self) -> &'static str {
        "Read every sheet of an Excel 97-2003 workbook (.xls; cached formula values, no evaluation)"
    }
    fn signature(&self) -> Signature {
        Signature::decode(XLS, IrKind::Table)
    }
    fn options(&self) -> &'static OptionSchema {
        XlsOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let o = XlsOpts::from_options(opts)?;
        let blob = one_blob(inputs)?;
        Ok(vec![decode(ctx, &blob.data, o.header)?.into()])
    }
}

/// Test fixtures: a BIFF8 workbook stream and a compound file around it.
#[cfg(test)]
pub(crate) mod build {
    /// One BIFF record.
    pub fn rec(kind: u16, body: &[u8]) -> Vec<u8> {
        let mut v = kind.to_le_bytes().to_vec();
        v.extend_from_slice(&(body.len() as u16).to_le_bytes());
        v.extend_from_slice(body);
        v
    }

    /// An XLUnicodeString (compressed when every character is Latin-1).
    pub fn ustr(s: &str) -> Vec<u8> {
        let units: Vec<u16> = s.encode_utf16().collect();
        let mut v = (units.len() as u16).to_le_bytes().to_vec();
        if units.iter().all(|u| *u < 256) {
            v.push(0);
            v.extend(units.iter().map(|u| *u as u8));
        } else {
            v.push(1);
            for u in units {
                v.extend_from_slice(&u.to_le_bytes());
            }
        }
        v
    }

    pub fn cell(r: u16, c: u16, xf: u16) -> Vec<u8> {
        let mut v = r.to_le_bytes().to_vec();
        v.extend_from_slice(&c.to_le_bytes());
        v.extend_from_slice(&xf.to_le_bytes());
        v
    }

    pub enum C<'a> {
        Sst(u32),
        Num(f64),
        Rk(u32),
        Bool(bool),
        Label(&'a str),
        FormulaNum(f64),
        FormulaStr(&'a str),
    }

    /// A workbook stream: globals (SST, a date format on XF 1, the sheets),
    /// then each sheet's cells `(row, col, xf, value)`.
    /// One sheet: its name and cells `(row, col, xf, value)`.
    pub type Sheet<'a> = (&'a str, Vec<(u16, u16, u16, C<'a>)>);

    pub fn workbook(sst: &[&str], sheets: &[Sheet<'_>]) -> Vec<u8> {
        let bof = |t: u16| {
            let mut b = 0x0600u16.to_le_bytes().to_vec();
            b.extend_from_slice(&t.to_le_bytes());
            b.extend_from_slice(&[0; 12]);
            rec(0x0809, &b)
        };
        let mut globals = bof(0x0005);
        let mut fmt = 164u16.to_le_bytes().to_vec();
        fmt.extend(ustr("yyyy-mm-dd"));
        globals.extend(rec(0x041E, &fmt));
        // XF 0: General; XF 1: the custom date format.
        for f in [0u16, 164] {
            let mut x = vec![0, 0];
            x.extend_from_slice(&f.to_le_bytes());
            x.extend_from_slice(&[0; 16]);
            globals.extend(rec(0x00E0, &x));
        }
        let mut s = (sst.len() as u32).to_le_bytes().to_vec();
        s.extend_from_slice(&(sst.len() as u32).to_le_bytes());
        for t in sst {
            s.extend(ustr(t));
        }
        globals.extend(rec(0x00FC, &s));
        // BOUNDSHEET offsets are filled in once the globals' length is known.
        let mut bound_at = Vec::new();
        for (name, _) in sheets {
            bound_at.push(globals.len() + 4);
            let mut b = vec![0u8; 4];
            b.extend_from_slice(&[0, 0]);
            let n = ustr(name);
            b.push(n[0]);
            b.extend_from_slice(&n[2..]);
            globals.extend(rec(0x0085, &b));
        }
        globals.extend(rec(0x000A, &[]));
        let mut out = globals;
        for (i, (_, cells)) in sheets.iter().enumerate() {
            let pos = out.len() as u32;
            out[bound_at[i]..bound_at[i] + 4].copy_from_slice(&pos.to_le_bytes());
            out.extend(bof(0x0010));
            for (r, c, xf, v) in cells {
                let mut b = cell(*r, *c, *xf);
                match v {
                    C::Sst(i) => {
                        b.extend_from_slice(&i.to_le_bytes());
                        out.extend(rec(0x00FD, &b));
                    }
                    C::Num(f) => {
                        b.extend_from_slice(&f.to_le_bytes());
                        out.extend(rec(0x0203, &b));
                    }
                    C::Rk(rk) => {
                        b.extend_from_slice(&rk.to_le_bytes());
                        out.extend(rec(0x027E, &b));
                    }
                    C::Bool(v) => {
                        b.extend_from_slice(&[u8::from(*v), 0]);
                        out.extend(rec(0x0205, &b));
                    }
                    C::Label(t) => {
                        b.extend(ustr(t));
                        out.extend(rec(0x0204, &b));
                    }
                    C::FormulaNum(f) => {
                        b.extend_from_slice(&f.to_le_bytes());
                        b.extend_from_slice(&[0; 6]);
                        out.extend(rec(0x0006, &b));
                    }
                    C::FormulaStr(t) => {
                        b.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0xFF, 0xFF]);
                        b.extend_from_slice(&[0; 6]);
                        out.extend(rec(0x0006, &b));
                        out.extend(rec(0x0207, &ustr(t)));
                    }
                }
            }
            out.extend(rec(0x000A, &[]));
        }
        out
    }

    /// A version-3 compound file (512-byte sectors) holding one stream named
    /// `name`. Streams under 4096 bytes go into the mini stream, as Excel does.
    pub fn cfb(name: &str, stream: &[u8]) -> Vec<u8> {
        const END: u32 = 0xFFFF_FFFE;
        const FATSECT: u32 = 0xFFFF_FFFD;
        let ss = 512usize;
        let mini = stream.len() < 4096;
        // Sector plan: 0 FAT, 1 directory, then (mini FAT + mini stream) or the stream.
        let mut sectors: Vec<Vec<u8>> = vec![vec![0; ss], vec![0; ss]];
        let mut fat: Vec<u32> = vec![FATSECT, END];
        let chain = |sectors: &mut Vec<Vec<u8>>, fat: &mut Vec<u32>, data: &[u8]| -> u32 {
            let start = sectors.len() as u32;
            let n = data.len().div_ceil(ss).max(1);
            for i in 0..n {
                let mut s = data
                    .get(i * ss..((i + 1) * ss).min(data.len()))
                    .unwrap_or_default()
                    .to_vec();
                s.resize(ss, 0);
                sectors.push(s);
                fat.push(if i + 1 == n {
                    END
                } else {
                    start + i as u32 + 1
                });
            }
            start
        };
        let (root_start, root_size, minifat_start, stream_start) = if mini {
            let n = stream.len().div_ceil(64).max(1);
            let mut mf = Vec::new();
            for i in 0..n {
                mf.extend_from_slice(&(if i + 1 == n { END } else { i as u32 + 1 }).to_le_bytes());
            }
            let mut padded = stream.to_vec();
            padded.resize(n * 64, 0);
            let mfs = chain(&mut sectors, &mut fat, &mf);
            let rs = chain(&mut sectors, &mut fat, &padded);
            (rs, padded.len() as u64, mfs, 0u32)
        } else {
            let st = chain(&mut sectors, &mut fat, stream);
            (END, 0, END, st)
        };
        let mut fat_bytes: Vec<u8> = fat.iter().flat_map(|v| v.to_le_bytes()).collect();
        fat_bytes.resize(ss, 0xFF);
        sectors[0] = fat_bytes;
        let entry = |n: &str, kind: u8, start: u32, size: u64, child: u32| {
            let mut e = vec![0u8; 128];
            let units: Vec<u16> = n.encode_utf16().collect();
            for (i, u) in units.iter().enumerate() {
                e[i * 2..i * 2 + 2].copy_from_slice(&u.to_le_bytes());
            }
            e[64..66].copy_from_slice(&(((units.len() + 1) * 2) as u16).to_le_bytes());
            e[66] = kind;
            e[68..72].copy_from_slice(&u32::MAX.to_le_bytes());
            e[72..76].copy_from_slice(&u32::MAX.to_le_bytes());
            e[76..80].copy_from_slice(&child.to_le_bytes());
            e[116..120].copy_from_slice(&start.to_le_bytes());
            e[120..128].copy_from_slice(&size.to_le_bytes());
            e
        };
        let mut dir = entry("Root Entry", 5, root_start, root_size, 1);
        dir.extend(entry(name, 2, stream_start, stream.len() as u64, u32::MAX));
        dir.resize(ss, 0);
        sectors[1] = dir;
        let mut h = vec![0u8; 512];
        h[..8].copy_from_slice(b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1");
        h[0x18..0x1A].copy_from_slice(&0x3Eu16.to_le_bytes());
        h[0x1A..0x1C].copy_from_slice(&3u16.to_le_bytes());
        h[0x1C..0x1E].copy_from_slice(&0xFFFEu16.to_le_bytes());
        h[0x1E..0x20].copy_from_slice(&9u16.to_le_bytes());
        h[0x20..0x22].copy_from_slice(&6u16.to_le_bytes());
        h[0x2C..0x30].copy_from_slice(&1u32.to_le_bytes());
        h[0x30..0x34].copy_from_slice(&1u32.to_le_bytes());
        h[0x38..0x3C].copy_from_slice(&4096u32.to_le_bytes());
        h[0x3C..0x40].copy_from_slice(&minifat_start.to_le_bytes());
        h[0x40..0x44].copy_from_slice(&u32::from(mini).to_le_bytes());
        h[0x44..0x48].copy_from_slice(&END.to_le_bytes());
        for i in 0..109 {
            h[0x4C + i * 4..0x50 + i * 4].copy_from_slice(&u32::MAX.to_le_bytes());
        }
        h[0x4C..0x50].copy_from_slice(&0u32.to_le_bytes());
        for s in sectors {
            h.extend(s);
        }
        h
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::build::*;
    use super::*;
    use oxi_core::ir::Column;
    use oxi_core::{ErrorKind, Registry};
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    fn fruit() -> Vec<u8> {
        workbook(
            &["Fruit", "Qty", "Apple", "Pear"],
            &[(
                "Stock",
                vec![
                    (0, 0, 0, C::Sst(0)),
                    (0, 1, 0, C::Sst(1)),
                    (0, 2, 0, C::Label("Picked")),
                    (0, 3, 0, C::Label("Fresh")),
                    (1, 0, 0, C::Sst(2)),
                    (1, 1, 0, C::Rk((12 << 2) | 2)),
                    (1, 2, 1, C::Num(45658.0)),
                    (1, 3, 0, C::Bool(true)),
                    (2, 0, 0, C::Sst(3)),
                    (2, 1, 0, C::Num(3.5)),
                    (2, 2, 1, C::FormulaNum(45659.0)),
                    (2, 3, 0, C::FormulaStr("ja")),
                ],
            )],
        )
    }

    #[test]
    fn reads_strings_numbers_dates_booleans_and_cached_formulas() {
        for data in [cfb("Workbook", &fruit()), {
            // The same workbook padded past the mini-stream cutoff, in regular sectors.
            let mut wb = fruit();
            let eof = wb.len();
            wb.resize(eof + 5000, 0);
            cfb("Workbook", &wb)
        }] {
            let t = decode(&ctx(), &data, true).unwrap();
            assert_eq!(t.sheets.len(), 1);
            let s = &t.sheets[0];
            assert_eq!(s.name, "Stock");
            let names: Vec<&str> = s.columns.iter().map(|(n, _)| n.as_str()).collect();
            assert_eq!(names, ["Fruit", "Qty", "Picked", "Fresh"]);
            assert_eq!(
                s.columns[0].1,
                Column::Str(vec![Some("Apple".into()), Some("Pear".into())])
            );
            assert_eq!(s.columns[1].1, Column::Float(vec![Some(12.0), Some(3.5)]));
            // 45658 is 2025-01-01 in the 1900 date system.
            let Column::DateTime(d) = &s.columns[2].1 else {
                panic!("{:?}", s.columns[2].1)
            };
            assert_eq!(d[0], Some(1_735_689_600_000));
            assert_eq!(d[1], Some(1_735_776_000_000));
            assert_eq!(
                s.columns[3].1,
                Column::Str(vec![Some("TRUE".into()), Some("ja".into())])
            );
        }
    }

    #[test]
    fn rk_numbers_decode_every_form() {
        assert_eq!(rk_number((7 << 2) | 2), 7.0);
        assert_eq!(rk_number(((-3i32 << 2) as u32) | 2), -3.0);
        assert_eq!(rk_number((1234 << 2) | 3), 12.34);
        let bits = (1.5f64.to_bits() >> 32) as u32;
        assert_eq!(rk_number(bits), 1.5);
        assert!(code_is_date("dd/mm/yyyy"));
        assert!(code_is_date("[h]:mm"));
        assert!(!code_is_date("0.00\" days\""));
        assert!(!code_is_date("[Red]#,##0"));
    }

    #[test]
    fn hostile_files_are_errors_not_panics() {
        let c = ctx();
        for bad in [
            Vec::new(),
            b"not a workbook at all".to_vec(),
            b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1".to_vec(),
            {
                let mut v = cfb("Workbook", &fruit());
                v.truncate(700);
                v
            },
            {
                // A FAT that points every sector at itself.
                let mut v = cfb("Workbook", &fruit());
                for i in 0..128 {
                    v[512 + i * 4..516 + i * 4].copy_from_slice(&(i as u32).to_le_bytes());
                }
                v
            },
            {
                // Sector size field nonsense.
                let mut v = cfb("Workbook", &fruit());
                v[0x1E] = 30;
                v
            },
            cfb("Workbook", b"\x09\x08\x10\x00\x00\x06"),
            cfb("Workbook", &[0xFF; 300]),
            cfb("WordDocument", &fruit()),
        ] {
            let e = decode(&c, &bad, true).unwrap_err();
            assert!(
                e.code.starts_with("E-SHEET-XLS") || e.code.starts_with("E-LIMIT"),
                "{}",
                e.code
            );
        }
        // A SST that claims a billion strings stops at the cell limit.
        let mut wb = fruit();
        let at = records(&wb, 0)
            .map(|r| r.unwrap())
            .find(|(_, r)| r.kind == 0x00FC)
            .map(|(at, _)| at)
            .unwrap();
        wb[at + 8..at + 12].copy_from_slice(&1_000_000_000u32.to_le_bytes());
        let e = decode(&c, &cfb("Workbook", &wb), true).unwrap_err();
        assert!(e.code.starts_with("E-LIMIT"), "{}", e.code);
    }

    #[test]
    fn excel_95_and_encrypted_workbooks_get_plain_messages() {
        let c = ctx();
        let e = decode(&c, &cfb("Book", &fruit()), true).unwrap_err();
        assert_eq!(e.code, "E-SHEET-XLS-OLD");
        assert_eq!(e.kind, ErrorKind::Unsupported);
        let mut wb = fruit();
        // FILEPASS right after the BOF.
        let bof_len = 4 + 16;
        let tail = wb.split_off(bof_len);
        wb.extend(rec(0x002F, &[1, 0, 1, 0]));
        wb.extend(tail);
        let e = decode(&c, &cfb("Workbook", &wb), true).unwrap_err();
        assert_eq!(e.code, "E-SHEET-XLS-ENCRYPTED");
        assert_eq!(e.kind, ErrorKind::Password);
    }

    #[test]
    fn strings_split_across_continue_records_are_joined() {
        // A SST whose second string starts in the SST record and ends in a
        // CONTINUE record, switching from compressed to UTF-16 characters.
        let mut sst = 2u32.to_le_bytes().to_vec();
        sst.extend_from_slice(&2u32.to_le_bytes());
        sst.extend(ustr("A"));
        sst.extend_from_slice(&5u16.to_le_bytes());
        sst.push(0);
        sst.extend_from_slice(b"ab");
        let mut cont = vec![1u8];
        for u in "cdé".encode_utf16() {
            cont.extend_from_slice(&u.to_le_bytes());
        }
        let mut stream = rec(0x00FC, &sst);
        stream.extend(rec(0x003C, &cont));
        let recs: Vec<_> = records(&stream, 0).map(|r| r.unwrap().1).collect();
        let mut rd = Reader::new(&recs[0].parts);
        rd.u32();
        rd.u32();
        assert_eq!(rd.rich_string().as_deref(), Some("A"));
        assert_eq!(rd.rich_string().as_deref(), Some("abcdé"));
    }
}
