//! `font.subset`: keep only the glyphs needed for some characters.
//!
//! TrueType fonts are subset with glyph ids retained: dropped glyphs become
//! empty, so GSUB, GPOS, GDEF, kern, hmtx and every other table that refers to
//! glyph ids stays valid and is kept. The kept set is closed over GSUB
//! substitutions (ligatures, alternates, small caps and so on) and over
//! composite glyph components, so layout features that still apply keep working.
//!
//! CFF-outline fonts are subset with the `subsetter` crate, which renumbers
//! glyphs; the cmap is rebuilt for the new ids, name and OS/2 are carried over,
//! and tables that refer to old glyph ids (GSUB, GPOS, kern, ...) are dropped
//! with a warning. CFF2 (variable CFF) is refused.

use crate::container;
use crate::facts;
use crate::glyf;
use crate::sfnt::{self, Sfnt, Tag, u16_at};
use oxi_core::{Blob, Ctx, Kind, OptionSchema, Options, OxiError, Result, Role, Signature};
use oxi_core::{Tool, ToolOptions, Value};
use std::collections::BTreeMap;
use ttf_parser::gsub::{SingleSubstitution, SubstitutionSubtable};

/// Code point ranges of the `latin` preset (as used by common web font services).
const LATIN: &[(u32, u32)] = &[
    (0x0000, 0x00FF),
    (0x0131, 0x0131),
    (0x0152, 0x0153),
    (0x02BB, 0x02BC),
    (0x02C6, 0x02C6),
    (0x02DA, 0x02DA),
    (0x02DC, 0x02DC),
    (0x0304, 0x0304),
    (0x0308, 0x0308),
    (0x0329, 0x0329),
    (0x2000, 0x206F),
    (0x2074, 0x2074),
    (0x20AC, 0x20AC),
    (0x2122, 0x2122),
    (0x2191, 0x2191),
    (0x2193, 0x2193),
    (0x2212, 0x2212),
    (0x2215, 0x2215),
    (0xFEFF, 0xFEFF),
    (0xFFFD, 0xFFFD),
];

/// Extra ranges of the `latin-ext` preset, which also includes `latin`.
const LATIN_EXT: &[(u32, u32)] = &[
    (0x0100, 0x02BA),
    (0x02BD, 0x02C5),
    (0x02C7, 0x02CC),
    (0x02CE, 0x02D7),
    (0x02DD, 0x02FF),
    (0x0304, 0x0304),
    (0x0308, 0x0308),
    (0x0329, 0x0329),
    (0x1D00, 0x1DBF),
    (0x1E00, 0x1E9F),
    (0x1EF2, 0x1EFF),
    (0x2020, 0x2020),
    (0x20A0, 0x20C0),
    (0x2113, 0x2113),
    (0x2C60, 0x2C7F),
    (0xA720, 0xA7FF),
];

#[derive(ToolOptions, Debug)]
struct SubsetOpts {
    /// Keep the glyphs needed to show this text
    #[opt(positional)]
    text: Option<String>,
    /// Unicode ranges to keep, such as `U+0020-007E;U+00A0-00FF`
    #[opt(alias = "u")]
    unicodes: Vec<String>,
    /// Named character set to keep
    #[opt(choices = ["latin", "latin-ext"])]
    preset: Option<String>,
    /// Subset even when the font's embedding bits forbid subsetting
    ignore_fstype: bool,
}

fn parse_cp(s: &str) -> Option<u32> {
    let s = s.trim();
    let hex = s
        .strip_prefix("U+")
        .or_else(|| s.strip_prefix("u+"))
        .or_else(|| s.strip_prefix("0x"))
        .unwrap_or(s);
    u32::from_str_radix(hex, 16).ok().filter(|v| *v <= 0x10FFFF)
}

/// Parse `U+0020-007E`, `U+00A0`, `U+4??` style ranges.
pub(crate) fn parse_ranges(items: &[String]) -> Result<Vec<(u32, u32)>> {
    let mut out = Vec::new();
    for item in items {
        for part in item
            .split([',', ';', ' '])
            .map(str::trim)
            .filter(|p| !p.is_empty())
        {
            let bad = || {
                OxiError::usage(
                    "E-FONT-UNICODES",
                    format!("`{part}` is not a Unicode range such as U+0020-007E"),
                )
            };
            let range = if let Some((a, b)) = part.split_once('-') {
                let (a, b) = (parse_cp(a).ok_or_else(bad)?, parse_cp(b).ok_or_else(bad)?);
                if a > b {
                    return Err(bad());
                }
                (a, b)
            } else if part.contains('?') {
                let body = part.trim_start_matches("U+").trim_start_matches("u+");
                let lo = parse_cp(&body.replace('?', "0")).ok_or_else(bad)?;
                let hi = parse_cp(&body.replace('?', "F")).ok_or_else(bad)?;
                (lo, hi)
            } else {
                let v = parse_cp(part).ok_or_else(bad)?;
                (v, v)
            };
            out.push(range);
        }
    }
    Ok(out)
}

/// Close `keep` over GSUB substitutions.
fn gsub_closure(ctx: &Ctx, face: &ttf_parser::Face<'_>, keep: &mut [bool]) -> Result<()> {
    let Some(gsub) = face.tables().gsub else {
        return Ok(());
    };
    // Bound the work a hostile GSUB table can cause.
    let mut budget: u64 = 50_000_000;
    let n = keep.len();
    let add = |g: u16, keep: &mut [bool], changed: &mut bool| {
        if let Some(k) = keep.get_mut(usize::from(g))
            && !*k
        {
            *k = true;
            *changed = true;
        }
    };
    // Each pass can only add glyphs, so this terminates; the bound is a safety net.
    for _ in 0..64 {
        let mut changed = false;
        let kept: Vec<u16> = (0..n).filter(|i| keep[*i]).map(|i| i as u16).collect();
        for lookup in gsub.lookups {
            ctx.check_cancelled()?;
            for sub in lookup.subtables.into_iter::<SubstitutionSubtable>() {
                budget = budget.checked_sub(kept.len() as u64 + 1).ok_or_else(|| {
                    OxiError::corrupt(
                        "E-FONT-GSUB",
                        "the GSUB table is too large to follow for subsetting",
                    )
                })?;
                for &g in &kept {
                    let gid = ttf_parser::GlyphId(g);
                    let Some(idx) = sub.coverage().get(gid) else {
                        continue;
                    };
                    match sub {
                        SubstitutionSubtable::Single(SingleSubstitution::Format1 {
                            delta, ..
                        }) => {
                            add(g.wrapping_add(delta as u16), keep, &mut changed);
                        }
                        SubstitutionSubtable::Single(SingleSubstitution::Format2 {
                            substitutes,
                            ..
                        }) => {
                            if let Some(s) = substitutes.get(idx) {
                                add(s.0, keep, &mut changed);
                            }
                        }
                        SubstitutionSubtable::Multiple(m) => {
                            if let Some(seq) = m.sequences.get(idx) {
                                for s in seq.substitutes {
                                    add(s.0, keep, &mut changed);
                                }
                            }
                        }
                        SubstitutionSubtable::Alternate(a) => {
                            if let Some(set) = a.alternate_sets.get(idx) {
                                for s in set.alternates {
                                    add(s.0, keep, &mut changed);
                                }
                            }
                        }
                        SubstitutionSubtable::Ligature(l) => {
                            if let Some(set) = l.ligature_sets.get(idx) {
                                for lig in set {
                                    let all = lig.components.into_iter().all(|c| {
                                        keep.get(usize::from(c.0)).copied().unwrap_or(false)
                                    });
                                    if all {
                                        add(lig.glyph.0, keep, &mut changed);
                                    }
                                }
                            }
                        }
                        SubstitutionSubtable::ReverseChainSingle(r) => {
                            if let Some(s) = r.substitutes.get(idx) {
                                add(s.0, keep, &mut changed);
                            }
                        }
                        // Contextual lookups only call other lookups, which this
                        // loop visits anyway.
                        SubstitutionSubtable::Context(_)
                        | SubstitutionSubtable::ChainContext(_) => {}
                    }
                }
            }
        }
        if !changed {
            break;
        }
    }
    Ok(())
}

/// Close `keep` over composite glyph components.
fn composite_closure(glyf: &[u8], ranges: &[(usize, usize)], keep: &mut [bool]) -> Result<()> {
    let mut stack: Vec<usize> = (0..keep.len()).filter(|i| keep[*i]).collect();
    while let Some(gid) = stack.pop() {
        let Some(&(a, b)) = ranges.get(gid) else {
            continue;
        };
        let g = glyf.get(a..b).unwrap_or_default();
        if glyf::contours(g)? < 0 {
            let (ids, _, _) = glyf::composite(g)?;
            for id in ids {
                if let Some(k) = keep.get_mut(usize::from(id))
                    && !*k
                {
                    *k = true;
                    stack.push(usize::from(id));
                }
            }
        }
    }
    Ok(())
}

fn be16(v: u16, out: &mut Vec<u8>) {
    out.extend_from_slice(&v.to_be_bytes());
}
fn be32(v: u32, out: &mut Vec<u8>) {
    out.extend_from_slice(&v.to_be_bytes());
}

/// A `cmap` table with a format 4 subtable (BMP) and, when needed, format 12.
pub(crate) fn build_cmap(map: &BTreeMap<u32, u16>) -> Result<Vec<u8>> {
    // Format 4 segments with a constant delta.
    let bmp: Vec<(u32, u16)> = map
        .iter()
        .filter(|(cp, _)| **cp < 0xFFFF)
        .map(|(c, g)| (*c, *g))
        .collect();
    let mut segs: Vec<(u16, u16, u16)> = Vec::new(); // start, end, delta
    for (cp, gid) in &bmp {
        let cp = *cp as u16;
        let delta = gid.wrapping_sub(cp);
        match segs.last_mut() {
            Some(last) if last.1.wrapping_add(1) == cp && last.2 == delta => last.1 = cp,
            _ => segs.push((cp, cp, delta)),
        }
    }
    segs.push((0xFFFF, 0xFFFF, 1));
    let seg_count = segs.len();
    let mut f4 = Vec::new();
    let len4 = 16 + seg_count * 8;
    let len4 = u16::try_from(len4).map_err(|_| {
        OxiError::unsupported(
            "E-FONT-CMAP",
            "the subset's character map is too fragmented for cmap format 4",
        )
    })?;
    let mut es = 0u16;
    while (2usize << es) <= seg_count {
        es += 1;
    }
    let sr = (1u16 << es) * 2;
    be16(4, &mut f4);
    be16(len4, &mut f4);
    be16(0, &mut f4);
    be16((seg_count * 2) as u16, &mut f4);
    be16(sr, &mut f4);
    be16(es, &mut f4);
    be16((seg_count * 2) as u16 - sr, &mut f4);
    for s in &segs {
        be16(s.1, &mut f4);
    }
    be16(0, &mut f4);
    for s in &segs {
        be16(s.0, &mut f4);
    }
    for s in &segs {
        be16(s.2, &mut f4);
    }
    for _ in &segs {
        be16(0, &mut f4);
    }

    let need12 = map.keys().any(|cp| *cp > 0xFFFF);
    let mut f12 = Vec::new();
    if need12 {
        let mut groups: Vec<(u32, u32, u32)> = Vec::new();
        for (cp, gid) in map {
            let g = u32::from(*gid);
            match groups.last_mut() {
                Some(last) if last.1 + 1 == *cp && last.2 + (cp - last.0) == g => last.1 = *cp,
                _ => groups.push((*cp, *cp, g)),
            }
        }
        be16(12, &mut f12);
        be16(0, &mut f12);
        be32((16 + groups.len() * 12) as u32, &mut f12);
        be32(0, &mut f12);
        be32(groups.len() as u32, &mut f12);
        for (a, b, g) in groups {
            be32(a, &mut f12);
            be32(b, &mut f12);
            be32(g, &mut f12);
        }
    }

    let records: Vec<(u16, u16, bool)> = if need12 {
        vec![(0, 3, false), (0, 4, true), (3, 1, false), (3, 10, true)]
    } else {
        vec![(0, 3, false), (3, 1, false)]
    };
    let mut out = Vec::new();
    be16(0, &mut out);
    be16(records.len() as u16, &mut out);
    let off4 = 4 + 8 * records.len();
    let off12 = off4 + f4.len();
    for (p, e, is12) in &records {
        be16(*p, &mut out);
        be16(*e, &mut out);
        be32(if *is12 { off12 } else { off4 } as u32, &mut out);
    }
    out.extend_from_slice(&f4);
    out.extend_from_slice(&f12);
    Ok(out)
}

/// Subset sfnt bytes to the given code points. Returns the new font and the
/// number of glyphs kept.
pub(crate) fn subset_sfnt(
    ctx: &Ctx,
    font: &[u8],
    wanted: &dyn Fn(u32) -> bool,
    ignore_fstype: bool,
) -> Result<(Vec<u8>, usize)> {
    let s = Sfnt::parse(font)?;
    if let Some(os2) = s.get(b"OS/2")
        && u16_at(os2, 8)? & 0x0100 != 0
        && !ignore_fstype
    {
        return Err(OxiError::unsupported(
            "E-FONT-SUBSET-FORBIDDEN",
            "the font's embedding permissions (fsType) forbid subsetting",
        )
        .with_hint("pass --ignore-fstype only if the font's licence allows it"));
    }
    if s.has(b"CFF2") {
        return Err(OxiError::unsupported(
            "E-FONT-SUBSET-CFF2",
            "subsetting variable fonts with CFF2 outlines is not supported yet",
        )
        .with_hint("only TrueType (glyf) and CFF outlines can be subset"));
    }
    if s.is_cff() {
        return subset_cff(ctx, font, &s, wanted);
    }
    let need = |tag: &Tag| {
        s.get(tag).ok_or_else(|| {
            OxiError::corrupt(
                "E-FONT-TABLE-MISSING",
                format!("the font has no `{}` table", sfnt::tag_str(tag)),
            )
        })
    };
    let head = need(b"head")?;
    let maxp = need(b"maxp")?;
    let glyf = need(b"glyf")?;
    let loca = need(b"loca")?;
    let num_glyphs = usize::from(u16_at(maxp, 4)?);
    let long = facts::long_loca(head)?;
    let ranges = glyf::glyph_ranges(loca, long, num_glyphs, glyf.len())?;

    let face = facts::face(font)?;
    let cmap = facts::cmap_of(&face)?;
    let kept_map: BTreeMap<u32, u16> = cmap
        .into_iter()
        .filter(|(cp, g)| wanted(*cp) && usize::from(*g) < num_glyphs)
        .collect();
    let mut keep = vec![false; num_glyphs];
    if let Some(k) = keep.first_mut() {
        *k = true; // .notdef
    }
    for g in kept_map.values() {
        keep[usize::from(*g)] = true;
    }
    ctx.check_cancelled()?;
    gsub_closure(ctx, &face, &mut keep)?;
    ctx.check_cancelled()?;
    composite_closure(glyf, &ranges, &mut keep)?;
    if s.has(b"COLR") {
        ctx.warn(
            "W-FONT-SUBSET-COLR",
            "color glyph layers are not followed; color glyphs may lose layers",
        );
    }

    // New glyf and long loca, keeping glyph ids.
    let mut new_glyf = Vec::new();
    let mut new_loca = Vec::with_capacity((num_glyphs + 1) * 4);
    for (gid, (a, b)) in ranges.iter().enumerate() {
        if gid % 1024 == 0 {
            ctx.check_cancelled()?;
            ctx.progress(gid as u64, num_glyphs as u64, "entry");
        }
        new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
        if keep[gid] {
            new_glyf.extend_from_slice(glyf.get(*a..*b).unwrap_or_default());
            sfnt::pad4(&mut new_glyf);
        }
    }
    new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());

    let mut tables: Vec<(Tag, Vec<u8>)> = Vec::new();
    for t in &s.tables {
        let data = match &t.tag {
            b"glyf" => std::mem::take(&mut new_glyf),
            b"loca" => std::mem::take(&mut new_loca),
            b"cmap" => build_cmap(&kept_map)?,
            b"DSIG" => continue, // a signature no longer matches
            b"head" => {
                let mut h = t.data.to_vec();
                if let Some(f) = h.get_mut(50..52) {
                    f.copy_from_slice(&1u16.to_be_bytes());
                }
                h
            }
            b"OS/2" => {
                let mut o = t.data.to_vec();
                let first = kept_map.keys().next().copied().unwrap_or(0).min(0xFFFF) as u16;
                let last = kept_map
                    .keys()
                    .next_back()
                    .copied()
                    .unwrap_or(0)
                    .min(0xFFFF) as u16;
                if let Some(f) = o.get_mut(64..66) {
                    f.copy_from_slice(&first.to_be_bytes());
                }
                if let Some(f) = o.get_mut(66..68) {
                    f.copy_from_slice(&last.to_be_bytes());
                }
                o
            }
            _ => t.data.to_vec(),
        };
        tables.push((t.tag, data));
    }
    let kept = keep.iter().filter(|k| **k).count();
    Ok((sfnt::build(s.flavor, tables)?, kept))
}

/// Tables copied from the source font into a CFF subset. Everything else
/// either comes from the subsetter or refers to old glyph ids and is dropped.
const CFF_KEEP: &[&Tag] = &[b"name", b"OS/2", b"gasp", b"meta"];

/// Tables that only add layout or rendering data and refer to glyph ids.
const CFF_DROPPED_LAYOUT: &[&Tag] = &[
    b"GSUB", b"GPOS", b"GDEF", b"BASE", b"JSTF", b"MATH", b"kern", b"vhea", b"vmtx", b"VORG",
    b"COLR", b"CPAL", b"SVG ", b"sbix", b"CBDT", b"CBLC", b"EBDT", b"EBLC", b"EBSC", b"hdmx",
    b"LTSH", b"VDMX",
];

fn cff_corrupt(detail: &str) -> OxiError {
    OxiError::corrupt(
        "E-FONT-SUBSET-CFF",
        format!("the font's CFF outlines could not be subset: {detail}"),
    )
    .with_hint("the CFF table is damaged or uses a feature the subsetter does not handle")
}

/// Subset a font with CFF outlines. Glyph ids are renumbered (CFF cannot hold
/// empty slots cheaply), so the cmap is rebuilt for the new ids and tables
/// that refer to old glyph ids (GSUB, GPOS, kern, ...) are dropped.
fn subset_cff(
    ctx: &Ctx,
    font: &[u8],
    s: &Sfnt<'_>,
    wanted: &dyn Fn(u32) -> bool,
) -> Result<(Vec<u8>, usize)> {
    for tag in [b"CFF ", b"head", b"hhea", b"hmtx", b"maxp"] {
        if !s.has(tag) {
            return Err(OxiError::corrupt(
                "E-FONT-TABLE-MISSING",
                format!("the font has no `{}` table", sfnt::tag_str(tag)),
            ));
        }
    }
    let num_glyphs = usize::from(u16_at(s.get(b"maxp").unwrap_or_default(), 4)?);
    // The subsetter indexes into these; reject what it cannot read safely.
    let hhea = s.get(b"hhea").unwrap_or_default();
    let num_h = usize::from(u16_at(hhea, 34)?);
    let hmtx_len = s.get(b"hmtx").map_or(0, <[u8]>::len);
    let hmtx_need = num_h
        .checked_mul(4)
        .and_then(|a| a.checked_add(num_glyphs.saturating_sub(num_h).checked_mul(2)?));
    if num_h == 0 || num_glyphs == 0 || hmtx_need.is_none_or(|n| n > hmtx_len) {
        return Err(OxiError::corrupt(
            "E-FONT-HMTX",
            "the font's horizontal metrics do not cover its glyphs",
        ));
    }
    let face = facts::face(font)?;
    if face.tables().cff.is_none() {
        return Err(cff_corrupt("the CFF table does not parse"));
    }
    let cmap = facts::cmap_of(&face)?;
    let old_map: BTreeMap<u32, u16> = cmap
        .into_iter()
        .filter(|(cp, g)| wanted(*cp) && usize::from(*g) < num_glyphs)
        .collect();
    let mut old_gids: Vec<u16> = old_map.values().copied().collect();
    old_gids.sort_unstable();
    old_gids.dedup();

    let mut remapper = subsetter::GlyphRemapper::new();
    remapper.remap(0); // .notdef stays glyph 0
    for g in &old_gids {
        remapper.remap(*g);
    }
    ctx.check_cancelled()?;
    // The subsetter is a third-party parser of untrusted bytes: contain any
    // panic it might hit on a damaged table and report it as corrupt input.
    let sub = std::panic::catch_unwind(|| subsetter::subset(font, 0, &remapper))
        .map_err(|_| cff_corrupt("the subsetter stopped on malformed data"))?
        .map_err(|e| cff_corrupt(&e.to_string()))?;
    ctx.progress(1, 1, "entry");

    let new_map: BTreeMap<u32, u16> = old_map
        .iter()
        .filter_map(|(cp, g)| remapper.get(*g).map(|n| (*cp, n)))
        .collect();
    let produced = Sfnt::parse(&sub)?;
    let mut tables: Vec<(Tag, Vec<u8>)> = Vec::new();
    for t in &produced.tables {
        tables.push((t.tag, t.data.to_vec()));
    }
    for t in &s.tables {
        if !CFF_KEEP.contains(&&t.tag) || tables.iter().any(|(tag, _)| *tag == t.tag) {
            continue;
        }
        let data = if &t.tag == b"OS/2" {
            let mut o = t.data.to_vec();
            let first = new_map.keys().next().copied().unwrap_or(0).min(0xFFFF) as u16;
            let last = new_map.keys().next_back().copied().unwrap_or(0).min(0xFFFF) as u16;
            if let Some(f) = o.get_mut(64..66) {
                f.copy_from_slice(&first.to_be_bytes());
            }
            if let Some(f) = o.get_mut(66..68) {
                f.copy_from_slice(&last.to_be_bytes());
            }
            o
        } else {
            t.data.to_vec()
        };
        tables.push((t.tag, data));
    }
    // Prefer the source's full name table over the subsetter's trimmed one.
    if let Some(name) = s.get(b"name") {
        for (tag, data) in &mut tables {
            if tag == b"name" {
                *data = name.to_vec();
            }
        }
    }
    tables.retain(|(tag, _)| tag != b"cmap");
    tables.push((*b"cmap", build_cmap(&new_map)?));

    let dropped: Vec<String> = CFF_DROPPED_LAYOUT
        .iter()
        .filter(|t| s.has(t))
        .map(|t| sfnt::tag_str(t))
        .collect();
    if !dropped.is_empty() {
        ctx.warn(
            "W-FONT-SUBSET-CFF-LAYOUT",
            format!(
                "CFF subsets renumber glyphs, so these tables were dropped: {}",
                dropped.join(", ")
            ),
        );
    }
    let out = sfnt::build(sfnt::OTTO, tables)?;
    // The result must be a font we can read back.
    let check = facts::face(&out).map_err(|_| cff_corrupt("the subset does not parse"))?;
    if check.tables().cff.is_none() {
        return Err(cff_corrupt("the subset's CFF table does not parse"));
    }
    Ok((out, usize::from(remapper.num_gids())))
}

/// `font.subset`.
pub struct Subset;

impl Tool for Subset {
    fn id(&self) -> &'static str {
        "font.subset"
    }
    fn summary(&self) -> &'static str {
        "Keep only the glyphs for some text, Unicode ranges or a preset; layout features are kept"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        SubsetOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = SubsetOpts::from_options(opts)?;
        let mut ranges = parse_ranges(&o.unicodes)?;
        match o.preset.as_deref() {
            Some("latin") => ranges.extend_from_slice(LATIN),
            Some("latin-ext") => {
                ranges.extend_from_slice(LATIN);
                ranges.extend_from_slice(LATIN_EXT);
            }
            _ => {}
        }
        let chars: std::collections::BTreeSet<u32> = o
            .text
            .as_deref()
            .unwrap_or_default()
            .chars()
            .map(u32::from)
            .collect();
        if ranges.is_empty() && chars.is_empty() {
            return Err(OxiError::usage(
                "E-FONT-SUBSET-EMPTY",
                "nothing to keep: give --text, --unicodes or --preset",
            ));
        }
        let wanted =
            |cp: u32| chars.contains(&cp) || ranges.iter().any(|(a, b)| (*a..=*b).contains(&cp));
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            let (c, font) = container::to_sfnt(ctx, &blob.data)?;
            let (subset, _kept) = subset_sfnt(ctx, &font, &wanted, o.ignore_fstype)?;
            let (bytes, format) = container::from_sfnt(ctx, c, subset)?;
            let mut b = Blob::new(bytes, format);
            b.name.clone_from(&blob.name);
            out.push(b.into());
        }
        Ok(out)
    }
}
