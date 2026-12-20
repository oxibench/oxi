//! `office.decode.doc`: Word 97–2003 documents (the binary `.doc` format).
//!
//! Read with bounds-checked code of our own (no third-party parser): the
//! compound file ([`crate::cfb`]), then the File Information Block, the piece
//! table (which characters live where, 8-bit or UTF-16), the stylesheet, the
//! character and paragraph property pages, the list tables, the font table,
//! the first section's page setup and the summary information (title,
//! author). What comes out: paragraphs, headings (Word's built-in heading
//! styles or an outline level), bold, italic, underline, strike, small caps,
//! super/subscript, size, colour, highlight and font, alignment, indents and
//! spacing, page breaks, tables, numbered and bulleted lists, hyperlinks, and
//! field results (never their codes). Hidden text is left out. Pictures,
//! footnotes, comments, text boxes and headers/footers are not read yet: a
//! warning says so. Word 6/95 files and encrypted ones are refused plainly.
//! Macros are never run.

use crate::cfb::{Compound, rd16, rd32};
use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Inline, ListStyle, Meta, NumberFormat, PageSetup,
    ParaStyle, TextStyle,
};
use oxi_core::{Bytes, Ctx, FormatId, OxiError, Result};

/// Word 97–2003 document. Not in the frozen format table; `oxi-detect`
/// recognises it under the same id.
pub const DOC: FormatId = FormatId("doc");

fn corrupt(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-OFFICE-DOC-CORRUPT", message)
        .with_hint("the document is damaged; open it in a word processor and save it again")
}

fn rd32i(b: &[u8], at: usize) -> Option<i32> {
    rd32(b, at).map(|v| v as i32)
}

// ---------------------------------------------------------------- FIB

/// The parts of the File Information Block this reader uses.
struct Fib {
    flags: u16,
    ccp_text: u32,
    ccp_ftn: u32,
    ccp_hdd: u32,
    ccp_atn: u32,
    ccp_txbx: u32,
    /// `(fc, lcb)` pairs of `FibRgFcLcb`.
    pairs: Vec<(u32, u32)>,
}

impl Fib {
    fn parse(w: &[u8]) -> Result<Fib> {
        if rd16(w, 0) != Some(0xA5EC) {
            return Err(corrupt("the WordDocument stream has no Word signature"));
        }
        let nfib = rd16(w, 2).unwrap_or(0);
        if nfib < 0x00C1 {
            return Err(OxiError::unsupported(
                "E-OFFICE-DOC-OLD",
                "this is a Word 6.0/95 document, which is not supported (only Word 97 and newer)",
            )
            .with_hint("open it in a word processor and save it as .docx"));
        }
        let flags = rd16(w, 0x0A).unwrap_or(0);
        let csw = usize::from(rd16(w, 32).ok_or_else(|| corrupt("the FIB is cut short"))?);
        let mut p = 34 + csw * 2;
        let cslw = usize::from(rd16(w, p).ok_or_else(|| corrupt("the FIB is cut short"))?);
        p += 2;
        let lw = p;
        p += cslw * 4;
        let lw_at = |i: usize| {
            if i < cslw {
                rd32(w, lw + i * 4).unwrap_or(0)
            } else {
                0
            }
        };
        let cb = usize::from(rd16(w, p).ok_or_else(|| corrupt("the FIB is cut short"))?).min(256);
        p += 2;
        let pairs = (0..cb)
            .map(|i| {
                (
                    rd32(w, p + i * 8).unwrap_or(0),
                    rd32(w, p + i * 8 + 4).unwrap_or(0),
                )
            })
            .collect();
        Ok(Fib {
            flags,
            ccp_text: lw_at(3),
            ccp_ftn: lw_at(4),
            ccp_hdd: lw_at(5),
            ccp_atn: lw_at(7),
            ccp_txbx: lw_at(9),
            pairs,
        })
    }

    /// The bytes an `(fc, lcb)` pair points at in the table stream; empty
    /// when the pair is absent or zero.
    fn slice<'t>(&self, table: &'t [u8], index: usize) -> &'t [u8] {
        let Some(&(fc, lcb)) = self.pairs.get(index) else {
            return &[];
        };
        if lcb == 0 {
            return &[];
        }
        let (fc, lcb) = (fc as usize, lcb as usize);
        table.get(fc..fc.saturating_add(lcb)).unwrap_or_default()
    }
}

// FibRgFcLcb97 indexes.
const STSHF: usize = 1;
const PLCF_SED: usize = 6;
const PLCF_BTE_CHPX: usize = 12;
const PLCF_BTE_PAPX: usize = 13;
const STTBF_FFN: usize = 15;
const CLX: usize = 33;
const PLF_LST: usize = 73;
const PLF_LFO: usize = 74;

// ---------------------------------------------------------------- sprms

/// The `(sprm, operand)` pairs of a property list.
fn sprms(grpprl: &[u8]) -> Vec<(u16, &[u8])> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while let Some(op) = rd16(grpprl, i) {
        let at = i + 2;
        let (start, len) = match op >> 13 {
            0 | 1 => (at, 1),
            2 | 4 | 5 => (at, 2),
            3 => (at, 4),
            7 => (at, 3),
            _ => {
                if op == 0xD608 || op == 0xD606 {
                    // sprmTDefTable: a 2-byte size (plus one) before the operand.
                    let n = usize::from(rd16(grpprl, at).unwrap_or(0));
                    (at + 2, n.saturating_sub(1))
                } else {
                    let n = usize::from(grpprl.get(at).copied().unwrap_or(0));
                    if op == 0xC615 && n == 255 {
                        // sprmPChgTabs with its long form: stop here (tabs only).
                        break;
                    }
                    (at + 1, n)
                }
            }
        };
        let Some(operand) = grpprl.get(start..start.saturating_add(len)) else {
            break;
        };
        out.push((op, operand));
        i = start + len;
    }
    out
}

/// Character properties as they build up (style chain, then direct).
#[derive(Clone, Default)]
struct Chp {
    style: TextStyle,
    hidden: bool,
    font_index: Option<u16>,
    /// A special character: a picture, footnote or field mark, not text.
    special: bool,
}

const ICO: [(u8, u8, u8); 16] = [
    (0, 0, 0),
    (0, 0, 255),
    (0, 255, 255),
    (0, 255, 0),
    (255, 0, 255),
    (255, 0, 0),
    (255, 255, 0),
    (255, 255, 255),
    (0, 0, 128),
    (0, 128, 128),
    (0, 128, 0),
    (128, 0, 128),
    (128, 0, 0),
    (128, 128, 0),
    (128, 128, 128),
    (192, 192, 192),
];

fn rgb(r: u8, g: u8, b: u8) -> Color {
    Color {
        r: f32::from(r) / 255.0,
        g: f32::from(g) / 255.0,
        b: f32::from(b) / 255.0,
        a: 1.0,
    }
}

fn ico(v: u8) -> Option<Color> {
    let (r, g, b) = *ICO.get(usize::from(v).checked_sub(1)?)?;
    Some(rgb(r, g, b))
}

fn toggle(current: bool, v: u8) -> bool {
    match v {
        0 => false,
        1 => true,
        0x81 => !current,
        _ => current,
    }
}

impl Chp {
    fn apply(&mut self, grpprl: &[u8]) {
        for (op, a) in sprms(grpprl) {
            let b = a.first().copied().unwrap_or(0);
            let s = &mut self.style;
            match op {
                0x0835 => s.bold = toggle(s.bold, b),
                0x0836 => s.italic = toggle(s.italic, b),
                0x0837 | 0x2A53 => s.strike = toggle(s.strike, b),
                0x083A => s.small_caps = toggle(s.small_caps, b),
                0x083C => self.hidden = toggle(self.hidden, b),
                0x0855 => self.special = b != 0,
                0x2A3E => s.underline = b != 0,
                0x4A43 => {
                    let hps = rd16(a, 0).unwrap_or(0);
                    if (2..=3276).contains(&hps) {
                        s.size = Some(f32::from(hps) / 2.0);
                    }
                }
                0x2A48 => {
                    s.superscript = b == 1;
                    s.subscript = b == 2;
                }
                0x4845 => {
                    // A raised or lowered baseline in half-points.
                    let pos = rd16(a, 0).unwrap_or(0) as i16;
                    s.superscript = pos > 0;
                    s.subscript = pos < 0;
                }
                0x2A42 => s.color = ico(b),
                0x6870 => {
                    s.color = match a {
                        [r, g, bl, 0, ..] => Some(rgb(*r, *g, *bl)),
                        _ => None,
                    }
                }
                0x2A0C => s.highlight = ico(b),
                // The ASCII font wins; the East Asian and other fonts only
                // when there is no ASCII one.
                0x4A4F => self.font_index = rd16(a, 0),
                0x4A51 | 0x4A4E if self.font_index.is_none() => self.font_index = rd16(a, 0),
                _ => {}
            }
        }
    }
}

/// Paragraph properties as they build up.
#[derive(Clone, Default)]
struct Pap {
    istd: u16,
    style: ParaStyle,
    in_table: bool,
    ttp: bool,
    depth: i32,
    inner_ttp: bool,
    ilfo: u16,
    ilvl: u8,
    outline: Option<u8>,
}

fn twips(v: i32) -> f32 {
    v as f32 / 20.0
}

impl Pap {
    fn apply(&mut self, grpprl: &[u8]) {
        for (op, a) in sprms(grpprl) {
            let b = a.first().copied().unwrap_or(0);
            let w = rd16(a, 0).unwrap_or(0);
            let st = &mut self.style;
            match op {
                0x2403 | 0x2461 => {
                    st.align = match b {
                        1 => Align::Center,
                        2 => Align::Right,
                        3..=9 => Align::Justify,
                        _ => Align::Left,
                    }
                }
                0x2407 => st.page_break_before = b != 0,
                0x2406 => st.keep_with_next = b != 0,
                0x840F | 0x845E => st.indent_left = twips(i32::from(w as i16)),
                0x840E | 0x845D => st.indent_right = twips(i32::from(w as i16)),
                0x8411 | 0x8460 => st.indent_first = twips(i32::from(w as i16)),
                0xA413 => st.space_before = twips(i32::from(w)),
                0xA414 => st.space_after = twips(i32::from(w)),
                0x6412 => {
                    let line = rd16(a, 0).unwrap_or(0) as i16;
                    let mult = rd16(a, 2).unwrap_or(0);
                    st.line_height = (mult == 1 && line > 0).then(|| f32::from(line) / 240.0);
                }
                0x2416 => self.in_table = b != 0,
                0x2417 => self.ttp = b != 0,
                0x244C => self.inner_ttp = b != 0,
                0x6649 => self.depth = rd32i(a, 0).unwrap_or(0),
                0x460B => self.ilfo = w,
                0x260A => self.ilvl = b.min(8),
                0x2640 => self.outline = (b < 9).then_some(b),
                _ => {}
            }
        }
    }
}

// ---------------------------------------------------------------- stylesheet

#[derive(Clone, Default)]
struct Style {
    sti: u16,
    name: String,
    base: u16,
    papx: Vec<u8>,
    chpx: Vec<u8>,
}

fn stylesheet(stsh: &[u8]) -> Vec<Style> {
    let mut out = Vec::new();
    let Some(cb_stshi) = rd16(stsh, 0).map(usize::from) else {
        return out;
    };
    let cstd = usize::from(rd16(stsh, 2).unwrap_or(0)).min(4096);
    let cb_base = usize::from(rd16(stsh, 4).unwrap_or(10));
    let mut p = 2 + cb_stshi;
    for _ in 0..cstd {
        let Some(cb) = rd16(stsh, p).map(usize::from) else {
            break;
        };
        let std = stsh.get(p + 2..p + 2 + cb).unwrap_or_default();
        p += 2 + cb;
        if std.is_empty() {
            out.push(Style::default());
            continue;
        }
        let sti = rd16(std, 0).unwrap_or(0) & 0x0FFF;
        let stk_base = rd16(std, 2).unwrap_or(0);
        let stk = stk_base & 0x000F;
        let base = stk_base >> 4;
        let cupx = rd16(std, 4).unwrap_or(0) & 0x000F;
        let mut q = cb_base;
        let cch = usize::from(rd16(std, q).unwrap_or(0)).min(255);
        let name: Vec<u16> = (0..cch).filter_map(|i| rd16(std, q + 2 + i * 2)).collect();
        q += 2 + cch * 2 + 2;
        let mut style = Style {
            sti,
            name: String::from_utf16_lossy(&name),
            base,
            ..Style::default()
        };
        // UPXs, each 2-byte aligned: paragraph styles carry PAPX then CHPX,
        // character styles CHPX only.
        for u in 0..cupx {
            q += q % 2;
            let n = usize::from(rd16(std, q).unwrap_or(0));
            let body = std.get(q + 2..q + 2 + n).unwrap_or_default().to_vec();
            q += 2 + n;
            match (stk, u) {
                (1, 0) => style.papx = body.get(2..).unwrap_or_default().to_vec(),
                (1, 1) | (2, 0) => style.chpx = body,
                _ => {}
            }
        }
        out.push(style);
    }
    out
}

/// A style's paragraph and character properties with its base styles applied.
fn resolve_style(styles: &[Style], istd: u16) -> (Pap, Chp) {
    let mut chain = Vec::new();
    let mut s = istd;
    while let Some(st) = styles.get(usize::from(s)) {
        if chain.len() >= 12 || chain.contains(&s) {
            break;
        }
        chain.push(s);
        if st.base == 0x0FFF {
            break;
        }
        s = st.base;
    }
    let mut pap = Pap::default();
    let mut chp = Chp::default();
    for s in chain.iter().rev() {
        if let Some(st) = styles.get(usize::from(*s)) {
            pap.apply(&st.papx);
            chp.apply(&st.chpx);
        }
    }
    pap.istd = istd;
    (pap, chp)
}

/// The heading level of a style: Word's built-in Heading 1–9 (by style id) or
/// a style named "Title"/"Heading N".
fn heading_level(styles: &[Style], istd: u16) -> Option<u8> {
    let st = styles.get(usize::from(istd))?;
    match st.sti {
        1..=9 => Some(st.sti as u8),
        62 => Some(1),
        _ => {
            let n = st.name.to_ascii_lowercase();
            if n == "title" {
                return Some(1);
            }
            n.strip_prefix("heading ")
                .and_then(|d| d.trim().parse::<u8>().ok())
                .filter(|d| (1..=9).contains(d))
        }
    }
}

// ---------------------------------------------------------------- property pages

/// Runs of `(fc_start, fc_end, grpprl)` from a bin table and its FKP pages.
/// `papx` selects the paragraph page layout (13-byte BX entries, istd first).
fn fkp_runs(word: &[u8], plc: &[u8], papx: bool) -> Vec<(u32, u32, Vec<u8>)> {
    let mut out = Vec::new();
    if plc.len() < 8 {
        return out;
    }
    let n = (plc.len() - 4) / 8;
    for i in 0..n.min(65_536) {
        let Some(pn) = rd32(plc, (n + 1) * 4 + i * 4) else {
            break;
        };
        let at = ((pn & 0x003F_FFFF) as usize).saturating_mul(512);
        let Some(page) = word.get(at..at.saturating_add(512)) else {
            continue;
        };
        let crun = usize::from(page.get(511).copied().unwrap_or(0));
        for r in 0..crun {
            let (Some(f0), Some(f1)) = (rd32(page, r * 4), rd32(page, r * 4 + 4)) else {
                break;
            };
            let base = (crun + 1) * 4;
            let grpprl = if papx {
                let off = usize::from(page.get(base + r * 13).copied().unwrap_or(0)) * 2;
                let cb = usize::from(page.get(off).copied().unwrap_or(0));
                let (start, len) = if cb == 0 {
                    let cb2 = usize::from(page.get(off + 1).copied().unwrap_or(0));
                    (off + 2, cb2 * 2)
                } else {
                    (off + 1, (cb * 2).saturating_sub(1))
                };
                if off == 0 {
                    Vec::new()
                } else {
                    page.get(start..start + len).unwrap_or_default().to_vec()
                }
            } else {
                let off = usize::from(page.get(base + r).copied().unwrap_or(0)) * 2;
                if off == 0 {
                    Vec::new()
                } else {
                    let cb = usize::from(page.get(off).copied().unwrap_or(0));
                    page.get(off + 1..off + 1 + cb).unwrap_or_default().to_vec()
                }
            };
            out.push((f0, f1, grpprl));
        }
    }
    out.sort_by_key(|r| r.0);
    out
}

fn run_at(runs: &[(u32, u32, Vec<u8>)], fc: u32) -> Option<&[u8]> {
    let i = runs.partition_point(|r| r.0 <= fc).checked_sub(1)?;
    let r = runs.get(i)?;
    (fc < r.1).then_some(r.2.as_slice())
}

// ---------------------------------------------------------------- fonts and lists

fn font_names(sttb: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let count = usize::from(rd16(sttb, 0).unwrap_or(0)).min(4096);
    let mut p = 4usize;
    for _ in 0..count {
        let Some(cb) = sttb.get(p).map(|b| usize::from(*b) + 1) else {
            break;
        };
        let ffn = sttb.get(p..p + cb).unwrap_or_default();
        let units: Vec<u16> = (0..)
            .map_while(|i| rd16(ffn, 40 + i * 2))
            .take_while(|u| *u != 0)
            .collect();
        out.push(String::from_utf16_lossy(&units));
        p += cb;
    }
    out
}

/// For each list override (`ilfo`, 1-based), the number format and start of
/// each level: `None` for a bullet level.
type ListLevels = Vec<[(Option<NumberFormat>, u32); 9]>;

fn lists(lst: &[u8], lfo: &[u8]) -> ListLevels {
    // LSTF records, then every list's LVLs in the same order.
    let count = usize::from(rd16(lst, 0).unwrap_or(0)).min(1024);
    let mut by_lsid = Vec::new();
    let mut p = 2 + count * 28;
    for i in 0..count {
        let at = 2 + i * 28;
        let lsid = rd32i(lst, at).unwrap_or(0);
        let simple = lst.get(at + 26).copied().unwrap_or(0) & 1 != 0;
        let mut levels = [(None, 1u32); 9];
        for slot in levels.iter_mut().take(if simple { 1 } else { 9 }) {
            let start = rd32i(lst, p).unwrap_or(1).max(0) as u32;
            let nfc = lst.get(p + 4).copied().unwrap_or(23);
            let cb_chpx = usize::from(lst.get(p + 24).copied().unwrap_or(0));
            let cb_papx = usize::from(lst.get(p + 25).copied().unwrap_or(0));
            p += 28 + cb_papx + cb_chpx;
            let cch = usize::from(rd16(lst, p).unwrap_or(0));
            p += 2 + cch * 2;
            *slot = (
                match nfc {
                    0 => Some(NumberFormat::Decimal),
                    1 => Some(NumberFormat::UpperRoman),
                    2 => Some(NumberFormat::LowerRoman),
                    3 => Some(NumberFormat::UpperLetter),
                    4 => Some(NumberFormat::LowerLetter),
                    22 => Some(NumberFormat::DecimalZero),
                    23 | 255 => None,
                    _ => Some(NumberFormat::Decimal),
                },
                start,
            );
        }
        by_lsid.push((lsid, levels));
    }
    let n = (rd32(lfo, 0).unwrap_or(0) as usize).min(4096);
    (0..n)
        .map(|i| {
            let lsid = rd32i(lfo, 4 + i * 16).unwrap_or(0);
            by_lsid
                .iter()
                .find(|(id, _)| *id == lsid)
                .map(|(_, l)| *l)
                .unwrap_or([(None, 1); 9])
        })
        .collect()
}

fn page_setup(word: &[u8], sed: &[u8], ccp: u32) -> Option<PageSetup> {
    // PlcfSed: CPs then 12-byte SEDs; the first section's SEPX.
    let n = sed.len().checked_sub(4)? / 16;
    if n == 0 || rd32(sed, 0)? > ccp {
        return None;
    }
    let fc = rd32i(sed, (n + 1) * 4 + 2)?;
    if fc < 0 {
        return None;
    }
    let fc = fc as usize;
    let cb = usize::from(rd16(word, fc)?);
    let start = fc.checked_add(2)?;
    let grpprl = word.get(start..start.checked_add(cb)?)?;
    let mut p = PageSetup {
        width: 612.0,
        height: 792.0,
        ..PageSetup::default()
    };
    let mut seen = false;
    for (op, a) in sprms(grpprl) {
        let v = f32::from(rd16(a, 0).unwrap_or(0)) / 20.0;
        let iv = twips(i32::from(rd16(a, 0).unwrap_or(0) as i16)).abs();
        match op {
            0xB01F => (p.width, seen) = (v, true),
            0xB020 => (p.height, seen) = (v, true),
            0xB021 => p.margin_left = v,
            0xB022 => p.margin_right = v,
            0x9023 => p.margin_top = iv,
            0x9024 => p.margin_bottom = iv,
            0x500B => p.columns = rd16(a, 0).unwrap_or(0).saturating_add(1).clamp(1, 12) as u8,
            _ => {}
        }
    }
    (seen && p.width >= 72.0 && p.height >= 72.0 && p.width <= 14400.0 && p.height <= 14400.0)
        .then_some(p)
}

// ---------------------------------------------------------------- text

/// One character of the main text with its file position (for properties).
struct Ch {
    c: char,
    fc: u32,
}

fn main_text(ctx: &Ctx, word: &[u8], clx: &[u8], ccp: u32) -> Result<Vec<Ch>> {
    let mut i = 0usize;
    let plc = loop {
        match clx.get(i) {
            Some(1) => {
                let cb = usize::from(rd16(clx, i + 1).unwrap_or(0));
                i += 3 + cb;
            }
            Some(2) => {
                let lcb = rd32(clx, i + 1).unwrap_or(0) as usize;
                break clx
                    .get(i + 5..(i + 5).saturating_add(lcb))
                    .ok_or_else(|| corrupt("the piece table is cut short"))?;
            }
            _ => return Err(corrupt("the document has no piece table")),
        }
    };
    let n = plc.len().saturating_sub(4) / 12;
    ctx.limits
        .check_decompressed(u64::from(ccp).saturating_mul(4), word.len() as u64)?;
    let mut out = Vec::with_capacity((ccp as usize).min(word.len()));
    let mut pending_high: Option<(u16, u32)> = None;
    for k in 0..n {
        ctx.check_cancelled()?;
        let (Some(cp0), Some(cp1), Some(raw)) = (
            rd32(plc, k * 4),
            rd32(plc, k * 4 + 4),
            rd32(plc, (n + 1) * 4 + k * 8 + 2),
        ) else {
            break;
        };
        if cp0 >= ccp {
            break;
        }
        let cp1 = cp1.min(ccp);
        let compressed = raw & 0x4000_0000 != 0;
        let fc = raw & 0x3FFF_FFFF;
        for j in 0..cp1.saturating_sub(cp0) {
            if compressed {
                let at = (fc / 2).saturating_add(j);
                let b = *word
                    .get(at as usize)
                    .ok_or_else(|| corrupt("a text piece points past the end of the document"))?;
                out.push(Ch {
                    c: crate::txt::cp1252(b),
                    fc: at,
                });
            } else {
                let at = fc.saturating_add(j.saturating_mul(2));
                let u = rd16(word, at as usize)
                    .ok_or_else(|| corrupt("a text piece points past the end of the document"))?;
                if (0xD800..0xDC00).contains(&u) {
                    pending_high = Some((u, at));
                    continue;
                }
                let c = match pending_high.take() {
                    Some((hi, at0)) if (0xDC00..0xE000).contains(&u) => {
                        let v =
                            0x10000 + ((u32::from(hi) - 0xD800) << 10) + (u32::from(u) - 0xDC00);
                        out.push(Ch {
                            c: char::from_u32(v).unwrap_or('\u{FFFD}'),
                            fc: at0,
                        });
                        continue;
                    }
                    _ => char::from_u32(u32::from(u)).unwrap_or('\u{FFFD}'),
                };
                out.push(Ch { c, fc: at });
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- building

/// A finished paragraph waiting to be placed (body, table cell, list).
struct Para {
    pap: Pap,
    heading: Option<u8>,
    inlines: Vec<Inline>,
}

/// A table being read: finished rows, the row being built, the cell being built.
type OpenTable = (Vec<Vec<Cell>>, Vec<Cell>, Vec<Block>);

struct Builder<'a> {
    styles: &'a [Style],
    fonts: &'a [String],
    lists: &'a ListLevels,
    blocks: Vec<Block>,
    /// Open table: finished rows, the row being built, the cell being built.
    table: Option<OpenTable>,
    /// Open lists by level: `(ilfo, level, items)`.
    list: Vec<(u16, u8, Vec<Vec<Block>>)>,
}

impl Builder<'_> {
    fn para_block(&self, p: Para) -> Block {
        match p.heading {
            Some(level) => Block::Heading {
                level: level.min(6),
                inlines: p.inlines,
            },
            None => Block::Para {
                style: p.pap.style,
                inlines: p.inlines,
            },
        }
    }

    /// Close every open list into one block.
    fn close_lists(&mut self) -> Option<Block> {
        let mut done: Option<Block> = None;
        while let Some((ilfo, lvl, mut items)) = self.list.pop() {
            if let Some(inner) = done.take() {
                match items.last_mut() {
                    Some(last) => last.push(inner),
                    None => items.push(vec![inner]),
                }
            }
            let (format, start) = self
                .lists
                .get(usize::from(ilfo).saturating_sub(1))
                .and_then(|l| l.get(usize::from(lvl)))
                .copied()
                .unwrap_or((None, 1));
            done = Some(Block::List {
                ordered: format.is_some(),
                start,
                items,
                style: ListStyle {
                    format: format.unwrap_or_default(),
                    ..ListStyle::default()
                },
            });
        }
        done
    }

    fn push_block(&mut self, b: Block) {
        if let Some((_, _, cell)) = self.table.as_mut() {
            cell.push(b);
        } else {
            if let Some(l) = self.close_lists() {
                self.blocks.push(l);
            }
            self.blocks.push(b);
        }
    }

    fn close_table(&mut self) {
        if let Some((mut rows, row, cell)) = self.table.take() {
            if !cell.is_empty() || !row.is_empty() {
                let mut row = row;
                if !cell.is_empty() {
                    row.push(Cell {
                        blocks: cell,
                        ..Cell::default()
                    });
                }
                rows.push(row);
            }
            if !rows.is_empty() {
                self.blocks.push(Block::Table(DocTable {
                    rows,
                    ..DocTable::default()
                }));
            }
        }
    }

    /// Place a paragraph ended by `end` (`\r`, cell mark `\u{7}` or a break).
    fn paragraph(&mut self, p: Para, cell_mark: bool) {
        let in_table = p.pap.in_table || p.pap.depth > 0;
        if in_table && self.table.is_none() {
            if let Some(l) = self.close_lists() {
                self.blocks.push(l);
            }
            self.table = Some((Vec::new(), Vec::new(), Vec::new()));
        }
        if !in_table {
            self.close_table();
        }
        if in_table && p.pap.ttp && cell_mark {
            // The row-end mark: the row is complete.
            if let Some((rows, row, cell)) = self.table.as_mut() {
                if !cell.is_empty() {
                    row.push(Cell {
                        blocks: std::mem::take(cell),
                        ..Cell::default()
                    });
                }
                rows.push(std::mem::take(row));
            }
            return;
        }
        let list_item = p.pap.ilfo > 0 && p.heading.is_none() && !in_table;
        if list_item {
            let (ilfo, lvl) = (p.pap.ilfo, p.pap.ilvl);
            // The list places its items; the paragraph's own hanging indent
            // would indent them twice.
            let mut p = p;
            p.pap.style.indent_left = 0.0;
            p.pap.style.indent_first = 0.0;
            let block = self.para_block(p);
            // Close deeper levels into their parent item; open this level.
            while self
                .list
                .last()
                .is_some_and(|l| l.1 > lvl || (l.1 == lvl && l.0 != ilfo))
            {
                let (lf, lv, items) = self.list.pop().unwrap_or((0, 0, Vec::new()));
                let inner = {
                    let mut b = Builder {
                        styles: self.styles,
                        fonts: self.fonts,
                        lists: self.lists,
                        blocks: Vec::new(),
                        table: None,
                        list: vec![(lf, lv, items)],
                    };
                    b.close_lists()
                };
                match (self.list.last_mut(), inner) {
                    (Some(parent), Some(inner)) => match parent.2.last_mut() {
                        Some(item) => item.push(inner),
                        None => parent.2.push(vec![inner]),
                    },
                    (None, Some(inner)) => self.blocks.push(inner),
                    _ => {}
                }
            }
            match self.list.last_mut() {
                Some(l) if l.1 == lvl => l.2.push(vec![block]),
                _ => self.list.push((ilfo, lvl, vec![vec![block]])),
            }
            return;
        }
        let block = self.para_block(p);
        self.push_block(block);
        if cell_mark && let Some((_, row, cell)) = self.table.as_mut() {
            row.push(Cell {
                blocks: std::mem::take(cell),
                ..Cell::default()
            });
        }
    }

    fn finish(mut self) -> Vec<Block> {
        self.close_table();
        if let Some(l) = self.close_lists() {
            self.blocks.push(l);
        }
        self.blocks
    }
}

fn styled(chp: &Chp, fonts: &[String]) -> TextStyle {
    let mut s = chp.style.clone();
    s.font = chp
        .font_index
        .and_then(|i| fonts.get(usize::from(i)))
        .filter(|n| !n.is_empty())
        .cloned();
    s
}

/// A field being read: its code text, whether its result has started, and
/// where its result's inlines start in the paragraph.
struct FieldState {
    code: String,
    in_result: bool,
    start: usize,
}

/// Word 97–2003 bytes to `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let ole = Compound::open(ctx, data, "Word 97-2003").map_err(|e| {
        if e.code == "E-OFFICE-OLE-NOT-OLE" {
            OxiError::corrupt(
                "E-OFFICE-DOC-NOT-OLE",
                "this is not a Word 97-2003 document (no compound-file header)",
            )
            .with_hint("if it opens in Word, save it as .docx and convert that")
        } else {
            e
        }
    })?;
    if ole.has_stream("EncryptedPackage") {
        return Err(encrypted());
    }
    let word = ole.stream(ctx, "WordDocument")?.ok_or_else(|| {
        OxiError::corrupt(
            "E-OFFICE-DOC-NOT-WORD",
            "this compound file has no Word document in it (it may be an Excel or PowerPoint file)",
        )
    })?;
    let fib = Fib::parse(&word)?;
    if fib.flags & 0x0100 != 0 {
        return Err(encrypted());
    }
    let table_name = if fib.flags & 0x0200 != 0 {
        "1Table"
    } else {
        "0Table"
    };
    let table = ole
        .stream(ctx, table_name)?
        .ok_or_else(|| corrupt(format!("the {table_name} stream is missing")))?;

    let text = main_text(ctx, &word, fib.slice(&table, CLX), fib.ccp_text)?;
    let styles = stylesheet(fib.slice(&table, STSHF));
    let fonts = font_names(fib.slice(&table, STTBF_FFN));
    // The levels of every list follow the PlfLst record, outside its length.
    let lst = fib
        .pairs
        .get(PLF_LST)
        .filter(|p| p.1 > 0)
        .and_then(|p| table.get(p.0 as usize..))
        .unwrap_or_default();
    let list_levels = lists(lst, fib.slice(&table, PLF_LFO));
    let chpx = fkp_runs(&word, fib.slice(&table, PLCF_BTE_CHPX), false);
    let papx = fkp_runs(&word, fib.slice(&table, PLCF_BTE_PAPX), true);

    let mut b = Builder {
        styles: &styles,
        fonts: &fonts,
        lists: &list_levels,
        blocks: Vec::new(),
        table: None,
        list: Vec::new(),
    };
    let mut inlines: Vec<Inline> = Vec::new();
    let mut fields: Vec<FieldState> = Vec::new();
    let mut pictures = 0usize;
    let total = text.len();
    // Each paragraph style's character formatting, resolved once.
    let mut style_chp: std::collections::BTreeMap<u16, Chp> = std::collections::BTreeMap::new();
    for (i, ch) in text.iter().enumerate() {
        if i % 4096 == 0 {
            ctx.check_cancelled()?;
        }
        let end = matches!(ch.c, '\r' | '\u{7}' | '\u{c}');
        if !end && !matches!(ch.c, '\u{13}' | '\u{14}' | '\u{15}') {
            // Field codes are not text.
            if let Some(f) = fields.last_mut()
                && !f.in_result
            {
                f.code.push(ch.c);
                continue;
            }
        }
        match ch.c {
            '\u{13}' => {
                fields.push(FieldState {
                    code: String::new(),
                    in_result: false,
                    start: inlines.len(),
                });
                continue;
            }
            '\u{14}' => {
                if let Some(f) = fields.last_mut() {
                    f.in_result = true;
                    f.start = inlines.len();
                }
                continue;
            }
            '\u{15}' => {
                if let Some(f) = fields.pop() {
                    let code = f.code.trim();
                    if let Some(url) = hyperlink(code)
                        && f.start <= inlines.len()
                    {
                        let inner = inlines.split_off(f.start);
                        if !inner.is_empty() {
                            inlines.push(Inline::Link {
                                url,
                                inlines: inner,
                            });
                        }
                    }
                }
                continue;
            }
            _ => {}
        }
        if end {
            let papx_grpprl = run_at(&papx, ch.fc).unwrap_or_default();
            let istd = rd16(papx_grpprl, 0).unwrap_or(0);
            let (mut pap, _) = resolve_style(&styles, istd);
            pap.apply(papx_grpprl.get(2..).unwrap_or_default());
            let heading = heading_level(&styles, istd)
                .or_else(|| pap.outline.map(|o| o + 1))
                .filter(|_| !(pap.in_table || pap.depth > 0));
            crate::util::normalize_inlines(&mut inlines);
            let para = Para {
                pap,
                heading,
                inlines: std::mem::take(&mut inlines),
            };
            let page_break = ch.c == '\u{c}';
            let empty_break = page_break && para.inlines.is_empty();
            if !empty_break {
                b.paragraph(para, ch.c == '\u{7}');
            }
            if page_break {
                b.close_table();
                b.push_block(Block::PageBreak);
            }
            ctx.progress(i as u64 + 1, total as u64, "char");
            continue;
        }
        // Character properties: the paragraph style's (not for headings, which
        // the renderer styles), then direct ones. A paragraph's PAPX run spans
        // the whole paragraph, so any character finds its style.
        let istd = run_at(&papx, ch.fc).and_then(|g| rd16(g, 0)).unwrap_or(0);
        let mut chp = style_chp
            .entry(istd)
            .or_insert_with(|| {
                if heading_level(&styles, istd).is_some() {
                    Chp::default()
                } else {
                    resolve_style(&styles, istd).1
                }
            })
            .clone();
        chp.apply(run_at(&chpx, ch.fc).unwrap_or_default());
        if chp.hidden {
            continue;
        }
        let c = match ch.c {
            '\u{b}' => {
                inlines.push(Inline::LineBreak);
                continue;
            }
            '\u{1e}' => '\u{2011}',
            '\u{1f}' => continue,
            '\u{1}' | '\u{8}' => {
                pictures += 1;
                continue;
            }
            '\u{e}' => {
                inlines.push(Inline::LineBreak);
                continue;
            }
            '\t' => '\t',
            c if (c as u32) < 0x20 => continue,
            c => c,
        };
        let style = styled(&chp, &fonts);
        let inlines_len = inlines.len();
        // A field's result starts a run of its own, so a link wraps only it.
        let barrier = fields
            .iter()
            .filter(|f| f.in_result)
            .map(|f| f.start)
            .max()
            .unwrap_or(0);
        match inlines.last_mut() {
            Some(Inline::Text { text, style: s }) if *s == style && inlines_len > barrier => {
                text.push(c)
            }
            _ => inlines.push(Inline::Text {
                text: c.to_string(),
                style,
            }),
        }
    }
    if !inlines.is_empty() {
        crate::util::normalize_inlines(&mut inlines);
        b.paragraph(
            Para {
                pap: Pap::default(),
                heading: None,
                inlines,
            },
            false,
        );
    }
    let blocks = b.finish();

    if pictures > 0 {
        ctx.warn(
            "W-OFFICE-DOC-PICTURES",
            format!("{pictures} picture(s) in the Word 97-2003 document were left out"),
        );
    }
    let skipped: Vec<&str> = [
        (fib.ccp_ftn, "footnotes"),
        (fib.ccp_hdd, "headers and footers"),
        (fib.ccp_atn, "comments"),
        (fib.ccp_txbx, "text boxes"),
    ]
    .iter()
    .filter(|(n, _)| *n > 0)
    .map(|(_, w)| *w)
    .collect();
    if !skipped.is_empty() {
        ctx.warn(
            "W-OFFICE-DOC-PARTS",
            format!(
                "the document's {} were left out (only the main text of Word 97-2003 files is read)",
                skipped.join(", ")
            ),
        );
    }

    let mut meta = Meta::default();
    if !ctx.strip_metadata
        && let Some(si) = ole.stream(ctx, "\u{5}SummaryInformation").ok().flatten()
    {
        let [title, subject, author, keywords] = crate::cfb::summary_info(&si);
        meta.title = title;
        meta.subject = subject;
        meta.author = author;
        meta.keywords = keywords
            .map(|k| {
                k.split([',', ';'])
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
    }
    let mut doc = Doc {
        meta,
        blocks,
        ..Doc::default()
    };
    if let Some(p) = page_setup(&word, fib.slice(&table, PLCF_SED), fib.ccp_text) {
        doc.page = p;
    }
    crate::util::normalize_doc(&mut doc);
    Ok(doc)
}

fn encrypted() -> OxiError {
    OxiError::password(
        "E-OFFICE-DOC-ENCRYPTED",
        "this Word document is password-protected",
    )
    .with_hint("open it in a word processor, remove the password and save it again")
}

/// The target of a `HYPERLINK "url"` field code (local `\l` anchors are not links).
fn hyperlink(code: &str) -> Option<String> {
    let rest = code.strip_prefix("HYPERLINK")?.trim_start();
    if rest.starts_with("\\l") {
        return None;
    }
    let url = rest.strip_prefix('"')?.split('"').next()?.trim();
    (!url.is_empty()).then(|| url.to_string())
}

/// Facts for the prober: title, author, whether it carries macros and whether
/// it is encrypted. Never fails on a damaged summary.
pub fn probe_info(ctx: &Ctx, data: &[u8]) -> Result<(Meta, bool, bool)> {
    let ole = Compound::open(ctx, data, "Word 97-2003")?;
    let macros = ole.has_storage("Macros") || ole.has_storage("_VBA_PROJECT_CUR");
    let mut encrypted = ole.has_stream("EncryptedPackage");
    if let Some(w) = ole.stream(ctx, "WordDocument")? {
        encrypted |= rd16(&w, 0x0A).is_some_and(|f| f & 0x0100 != 0);
    }
    let mut meta = Meta::default();
    if let Some(si) = ole.stream(ctx, "\u{5}SummaryInformation").ok().flatten() {
        let [title, subject, author, _] = crate::cfb::summary_info(&si);
        meta.title = title;
        meta.subject = subject;
        meta.author = author;
    }
    Ok((meta, macros, encrypted))
}
