//! Reading facts from a font: names, metrics, coverage, features and
//! embedding permissions. Shared by `font.inspect`, `font.coverage` and the prober.

use crate::blocks::{BLOCKS, block_of};
use crate::sfnt::{Rd, Sfnt, i16_at, u16_at, u32_at};
use oxi_core::{OxiError, Result};
use serde_json::{Value as Json, json};
use std::collections::{BTreeMap, BTreeSet};

/// One record of the `name` table.
#[derive(Debug, Clone)]
pub(crate) struct NameRecord {
    pub platform: u16,
    pub encoding: u16,
    pub language: u16,
    pub name_id: u16,
    pub bytes: Vec<u8>,
}

impl NameRecord {
    /// Whether the string is stored as UTF-16BE.
    pub(crate) fn is_utf16(&self) -> bool {
        self.platform == 0 || self.platform == 3
    }
    /// Decode the string; `None` for encodings we do not read.
    pub(crate) fn text(&self) -> Option<String> {
        if self.is_utf16() {
            let units: Vec<u16> = self
                .bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_be_bytes(*c))
                .collect();
            Some(String::from_utf16_lossy(&units))
        } else if self.platform == 1 && self.encoding == 0 {
            // Mac Roman: ASCII is exact; other bytes are shown as replacements.
            Some(
                self.bytes
                    .iter()
                    .map(|b| {
                        if b.is_ascii() {
                            char::from(*b)
                        } else {
                            '\u{FFFD}'
                        }
                    })
                    .collect(),
            )
        } else {
            None
        }
    }
}

/// Parse the `name` table (format 0 or 1; language-tag records are kept as data).
pub(crate) fn parse_names(table: &[u8]) -> Result<Vec<NameRecord>> {
    let mut r = Rd::new(table, "the name table");
    let format = r.u16()?;
    if format > 1 {
        return Err(OxiError::corrupt(
            "E-FONT-NAME",
            format!("unknown name table format {format}"),
        ));
    }
    let count = usize::from(r.u16()?);
    let storage = usize::from(r.u16()?);
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let platform = r.u16()?;
        let encoding = r.u16()?;
        let language = r.u16()?;
        let name_id = r.u16()?;
        let len = usize::from(r.u16()?);
        let off = usize::from(r.u16()?);
        let bytes = storage
            .checked_add(off)
            .and_then(|s| table.get(s..s.checked_add(len)?))
            .ok_or_else(|| {
                OxiError::corrupt(
                    "E-FONT-NAME",
                    format!("name record {name_id} points outside the name table"),
                )
            })?
            .to_vec();
        out.push(NameRecord {
            platform,
            encoding,
            language,
            name_id,
            bytes,
        });
    }
    Ok(out)
}

/// The best string for a name id: Windows English, then any Unicode, then Mac.
pub(crate) fn best_name(records: &[NameRecord], id: u16) -> Option<String> {
    let rank = |r: &NameRecord| match (r.platform, r.language) {
        (3, 0x0409) => 0,
        (3, _) => 1,
        (0, _) => 2,
        (1, 0) => 3,
        _ => 4,
    };
    records
        .iter()
        .filter(|r| r.name_id == id)
        .filter_map(|r| r.text().map(|t| (rank(r), t)))
        .min_by_key(|(k, _)| *k)
        .map(|(_, t)| t)
}

/// Most code-point lookups made while reading one cmap table. Overlapping
/// segments in a hostile table could otherwise ask for billions.
const CMAP_BUDGET: u64 = 1 << 22;

fn cmap_err(msg: &str) -> OxiError {
    OxiError::corrupt("E-FONT-CMAP", msg.to_string())
}

/// Unicode code point to glyph id, from every Unicode cmap subtable
/// (formats 0, 4, 6, 12 and 13). Reads the table with bounded work.
pub(crate) fn cmap_of(face: &ttf_parser::Face<'_>) -> Result<BTreeMap<u32, u16>> {
    let mut map = BTreeMap::new();
    let Some(t) = face.raw_face().table(ttf_parser::Tag::from_bytes(b"cmap")) else {
        return Ok(map);
    };
    let mut budget = CMAP_BUDGET;
    let mut spend = |n: u64| -> Result<()> {
        budget = budget
            .checked_sub(n)
            .ok_or_else(|| cmap_err("the cmap table maps an impossible number of characters"))?;
        Ok(())
    };
    let count = usize::from(u16_at(t, 2)?);
    for i in 0..count {
        let rec = 4 + i * 8;
        let (platform, encoding) = (u16_at(t, rec)?, u16_at(t, rec + 2)?);
        let unicode = platform == 0 || (platform == 3 && (encoding == 1 || encoding == 10));
        if !unicode {
            continue;
        }
        let off = u32_at(t, rec + 4)? as usize;
        let sub = t
            .get(off..)
            .ok_or_else(|| cmap_err("a cmap subtable lies outside the table"))?;
        let mut put = |cp: u32, g: u16| {
            if g != 0 && cp <= 0x10FFFF {
                map.entry(cp).or_insert(g);
            }
        };
        match u16_at(sub, 0)? {
            0 => {
                spend(256)?;
                for c in 0..256u32 {
                    put(c, u16::from(crate::sfnt::slice(sub, 6 + c as usize, 1)?[0]));
                }
            }
            4 => {
                let seg2 = usize::from(u16_at(sub, 6)?);
                let segs = seg2 / 2;
                for s in 0..segs {
                    let end = u32::from(u16_at(sub, 14 + 2 * s)?);
                    let start = u32::from(u16_at(sub, 16 + seg2 + 2 * s)?);
                    let delta = u16_at(sub, 16 + 2 * seg2 + 2 * s)?;
                    let ro_pos = 16 + 3 * seg2 + 2 * s;
                    let ro = usize::from(u16_at(sub, ro_pos)?);
                    if start > end {
                        continue;
                    }
                    spend(u64::from(end - start + 1))?;
                    for c in start..=end {
                        if c == 0xFFFF {
                            continue;
                        }
                        let g = if ro == 0 {
                            (c as u16).wrapping_add(delta)
                        } else {
                            let at = ro_pos + ro + 2 * (c - start) as usize;
                            match u16_at(sub, at)? {
                                0 => 0,
                                g => g.wrapping_add(delta),
                            }
                        };
                        put(c, g);
                    }
                }
            }
            6 => {
                let first = u32::from(u16_at(sub, 6)?);
                let n = u32::from(u16_at(sub, 8)?);
                spend(u64::from(n))?;
                for k in 0..n {
                    put(first + k, u16_at(sub, 10 + 2 * k as usize)?);
                }
            }
            12 | 13 => {
                let fmt = u16_at(sub, 0)?;
                let groups = u32_at(sub, 12)? as usize;
                if groups > sub.len() / 12 {
                    return Err(cmap_err("a cmap subtable claims more groups than it holds"));
                }
                for k in 0..groups {
                    let g = 16 + 12 * k;
                    let start = u32_at(sub, g)?;
                    let end = u32_at(sub, g + 4)?.min(0x10FFFF);
                    let gid = u32_at(sub, g + 8)?;
                    if start > end {
                        continue;
                    }
                    spend(u64::from(end - start) + 1)?;
                    for c in start..=end {
                        let id = if fmt == 12 {
                            gid.wrapping_add(c - start)
                        } else {
                            gid
                        };
                        put(c, u16::try_from(id).unwrap_or(0));
                    }
                }
            }
            _ => {}
        }
    }
    Ok(map)
}

/// Parse a font with ttf-parser, mapping failures to a stable error.
pub(crate) fn face(data: &[u8]) -> Result<ttf_parser::Face<'_>> {
    ttf_parser::Face::parse(data, 0).map_err(|e| {
        OxiError::corrupt("E-FONT-PARSE", format!("the font could not be parsed: {e}"))
    })
}

fn tag_text(t: ttf_parser::Tag) -> String {
    t.to_bytes()
        .iter()
        .map(|b| {
            if b.is_ascii_graphic() {
                char::from(*b)
            } else {
                ' '
            }
        })
        .collect::<String>()
        .trim_end()
        .to_string()
}

/// OpenType layout feature tags (GSUB and GPOS), sorted and deduplicated.
pub(crate) fn features(face: &ttf_parser::Face<'_>) -> (Vec<String>, Vec<String>) {
    let mut feats = BTreeSet::new();
    let mut scripts = BTreeSet::new();
    for table in [face.tables().gsub, face.tables().gpos]
        .into_iter()
        .flatten()
    {
        for f in table.features {
            feats.insert(tag_text(f.tag));
        }
        for s in table.scripts {
            scripts.insert(tag_text(s.tag));
        }
    }
    (feats.into_iter().collect(), scripts.into_iter().collect())
}

/// fsType embedding permissions as words.
pub(crate) fn embedding(fs_type: u16) -> Json {
    let level = match fs_type & 0x000F {
        0 => "installable",
        f if f & 0x0002 != 0 && f & 0x000C == 0 => "restricted",
        f if f & 0x0008 != 0 => "editable",
        f if f & 0x0004 != 0 => "preview-and-print",
        _ => "restricted",
    };
    json!({
        "fs_type": fs_type,
        "level": level,
        "no_subsetting": fs_type & 0x0100 != 0,
        "bitmap_only": fs_type & 0x0200 != 0,
    })
}

/// Which outlines the font carries.
pub(crate) fn outline(s: &Sfnt<'_>) -> &'static str {
    if s.has(b"CFF2") {
        "cff2"
    } else if s.has(b"CFF ") {
        "cff"
    } else if s.has(b"glyf") {
        "truetype"
    } else if s.has(b"CBDT") || s.has(b"sbix") || s.has(b"EBDT") {
        "bitmap"
    } else if s.has(b"SVG ") {
        "svg"
    } else {
        "none"
    }
}

/// Coverage of the Unicode blocks listed in [`BLOCKS`].
pub(crate) fn block_coverage(cmap: &BTreeMap<u32, u16>) -> Vec<Json> {
    let mut counts: BTreeMap<usize, u32> = BTreeMap::new();
    let mut other = 0u32;
    for cp in cmap.keys() {
        match block_of(*cp) {
            Some(i) => *counts.entry(i).or_insert(0) += 1,
            None => other += 1,
        }
    }
    let mut out: Vec<Json> = counts
        .into_iter()
        .filter_map(|(i, n)| {
            let (lo, hi, name) = BLOCKS.get(i)?;
            Some(json!({
                "block": name,
                "range": format!("U+{lo:04X}-{hi:04X}"),
                "covered": n,
                "size": hi - lo + 1,
            }))
        })
        .collect();
    if other > 0 {
        out.push(json!({ "block": "Other", "covered": other }));
    }
    out
}

/// Everything `font.inspect` reports.
pub(crate) fn inspect(font: &[u8]) -> Result<Json> {
    let s = Sfnt::parse(font)?;
    let f = face(font)?;
    let names = match s.get(b"name") {
        Some(t) => parse_names(t)?,
        None => Vec::new(),
    };
    let name = |id| best_name(&names, id);
    let head = s.get(b"head");
    let os2 = s.get(b"OS/2");
    let units_per_em = head.map(|h| u16_at(h, 18)).transpose()?;
    let font_revision = head
        .map(|h| u32_at(h, 4))
        .transpose()?
        .map(|v| f64::from(v as i32) / 65536.0);
    let fs_type = os2.map(|t| u16_at(t, 8)).transpose()?;
    let weight = os2.map(|t| u16_at(t, 4)).transpose()?;
    let width = os2.map(|t| u16_at(t, 6)).transpose()?;
    let italic = f.is_italic();
    let cmap = cmap_of(&f)?;
    let (features, scripts) = features(&f);
    let axes: Vec<Json> = f
        .variation_axes()
        .into_iter()
        .map(|a| {
            json!({
                "tag": tag_text(a.tag),
                "name": best_name(&names, a.name_id),
                "min": a.min_value,
                "default": a.def_value,
                "max": a.max_value,
                "hidden": a.hidden,
            })
        })
        .collect();
    let mut tables: Vec<String> = s
        .tables
        .iter()
        .map(|t| crate::sfnt::tag_str(&t.tag))
        .collect();
    tables.sort();
    Ok(json!({
        "family": name(16).or_else(|| name(1)),
        "style": name(17).or_else(|| name(2)),
        "full_name": name(4),
        "postscript_name": name(6),
        "version": name(5),
        "font_revision": font_revision,
        "copyright": name(0),
        "trademark": name(7),
        "manufacturer": name(8),
        "designer": name(9),
        "license": name(13),
        "license_url": name(14),
        "units_per_em": units_per_em,
        "glyph_count": f.number_of_glyphs(),
        "outline": outline(&s),
        "weight": weight,
        "width": width,
        "italic": italic,
        "bold": f.is_bold(),
        "monospace": f.is_monospaced(),
        "variable": !axes.is_empty(),
        "axes": axes,
        "codepoints": cmap.len(),
        "unicode_blocks": block_coverage(&cmap),
        "features": features,
        "scripts": scripts,
        "embedding": fs_type.map(embedding),
        "tables": tables,
    }))
}

/// A short summary for probe reports.
pub(crate) fn summary(font: &[u8]) -> Result<Json> {
    let s = Sfnt::parse(font)?;
    let f = face(font)?;
    let names = match s.get(b"name") {
        Some(t) => parse_names(t)?,
        None => Vec::new(),
    };
    let fs_type = s.get(b"OS/2").map(|t| u16_at(t, 8)).transpose()?;
    Ok(json!({
        "family": best_name(&names, 16).or_else(|| best_name(&names, 1)),
        "style": best_name(&names, 17).or_else(|| best_name(&names, 2)),
        "glyph_count": f.number_of_glyphs(),
        "outline": outline(&s),
        "variable": f.is_variable(),
        "embedding": fs_type.map(embedding),
    }))
}

/// Read `head.indexToLocFormat`; true for long offsets.
pub(crate) fn long_loca(head: &[u8]) -> Result<bool> {
    Ok(i16_at(head, 50)? != 0)
}
