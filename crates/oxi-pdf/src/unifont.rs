//! Unicode text in content we write (`pdf.watermark`, `pdf.page-numbers`).
//!
//! Text that WinAnsi cannot encode is shaped with the bundled Liberation Sans
//! (Latin, Greek, Cyrillic) and, for other scripts, with fallback faces from
//! `ctx.font_dirs`. Each face is subset and embedded as a Type0 font
//! (CIDFontType2, or CIDFontType0 for CFF outlines; Identity-H) with a `/W` array and a ToUnicode CMap, so the
//! text both renders and extracts. Characters no face covers are left out and
//! reported once with `W-PDF-GLYPHS-MISSING`.

use crate::util::{compressed_stream, fmt_num};
use lopdf::{Dictionary, Document, Object};
use oxi_core::{Ctx, OxiError, Result};
use oxi_render::fonts::{Face, Fallback, FontDb};
use oxi_render::text::shape_pieces;
use std::collections::BTreeMap;
use std::sync::Arc;
use subsetter::GlyphRemapper;

/// Whether `text` has a character WinAnsi cannot encode (it would print as `?`).
pub(crate) fn needs_unicode(text: &str) -> bool {
    text.chars()
        .any(|c| !c.is_control() && crate::fonts::winansi_code(c).is_none())
}

/// One face used by the text, with the glyphs it draws.
struct Used {
    face: Arc<Face>,
    remap: GlyphRemapper,
    /// New glyph id to the text it stands for.
    unicode: BTreeMap<u16, String>,
    /// New glyph id to its advance in 1/1000 em, as written to `/W`.
    widths: BTreeMap<u16, f32>,
}

/// One glyph to draw.
#[derive(Debug, Clone)]
struct Placed {
    /// Index into the used faces.
    face: usize,
    /// Glyph id in the subset.
    gid: u16,
    /// Pen offset from the text origin, in points.
    x: f32,
    /// Baseline shift, in points.
    rise: f32,
}

/// Text laid out for drawing with [`UnicodeText::ops`].
#[derive(Debug, Clone)]
pub(crate) struct Laid {
    glyphs: Vec<Placed>,
    size: f32,
    /// Advance width in points.
    pub(crate) width: f32,
}

/// Lays out Unicode strings and embeds the faces they use.
pub(crate) struct UnicodeText {
    primary: Arc<Face>,
    fallback: Fallback,
    weight: u16,
    used: Vec<Used>,
    missing: Vec<char>,
}

/// Embedded fonts: one resource object per used face, in face order.
pub(crate) struct Embedded {
    pub(crate) fonts: Vec<Object>,
}

impl UnicodeText {
    /// A layout engine for Liberation Sans of `weight` plus fallbacks. Fails
    /// with `E-RENDER-FONTS-MISSING` while the bundled fonts are not installed
    /// (the WebAssembly worker installs them and repeats the job).
    pub(crate) fn new(ctx: &Ctx, weight: u16) -> Result<Self> {
        let db: Arc<FontDb> = FontDb::for_ctx(ctx);
        let primary = db
            .query(oxi_render::fonts::DEFAULT_FAMILY, weight, false)
            .or_else(|| db.faces().first().cloned())
            .ok_or_else(oxi_render::fonts::fonts_missing_error)?;
        Ok(Self {
            primary,
            fallback: Fallback::new(db),
            weight,
            used: Vec::new(),
            missing: Vec::new(),
        })
    }

    fn face_index(&mut self, face: &Arc<Face>) -> usize {
        if let Some(i) = self.used.iter().position(|u| Arc::ptr_eq(&u.face, face)) {
            return i;
        }
        self.used.push(Used {
            face: face.clone(),
            remap: GlyphRemapper::new(),
            unicode: BTreeMap::new(),
            widths: BTreeMap::new(),
        });
        self.used.len() - 1
    }

    /// Shape `text` at `size` points.
    pub(crate) fn layout(&mut self, ctx: &Ctx, text: &str, size: f32) -> Laid {
        let segments = self
            .fallback
            .segments(ctx, &self.primary, text, self.weight, false)
            .unwrap_or_else(|| vec![(0..text.len(), self.primary.clone())]);
        let pieces = shape_pieces(text, &segments, size);
        let mut glyphs = Vec::new();
        let mut width = 0.0f32;
        for piece in &pieces {
            let fi = self.face_index(&piece.face);
            let mut pen = piece.x;
            let mut last_cluster: Option<std::ops::Range<usize>> = None;
            for g in &piece.run.glyphs {
                let start = piece.range.start.saturating_add(g.text_range.start);
                let end = piece.range.start.saturating_add(g.text_range.end);
                let cluster = text.get(start..end).unwrap_or("");
                if g.id == 0 {
                    for c in cluster.chars() {
                        if !c.is_whitespace() && !c.is_control() && !self.missing.contains(&c) {
                            self.missing.push(c);
                        }
                    }
                } else if let Some(used) = self.used.get_mut(fi) {
                    let gid = used.remap.remap(g.id);
                    if !used.widths.contains_key(&gid) {
                        let w = glyph_advance(&used.face, g.id).unwrap_or(0.0);
                        used.widths.insert(gid, w);
                    }
                    // The first glyph of a cluster carries its text.
                    let first = last_cluster.as_ref() != Some(&(start..end));
                    if first && !cluster.is_empty() {
                        used.unicode
                            .entry(gid)
                            .or_insert_with(|| cluster.to_string());
                    }
                    glyphs.push(Placed {
                        face: fi,
                        gid,
                        x: pen + g.x_offset,
                        rise: g.y_offset,
                    });
                }
                last_cluster = Some(start..end);
                pen += g.x_advance;
            }
            width = width.max(pen);
        }
        Laid {
            glyphs,
            size,
            width,
        }
    }

    /// Text operators drawing `laid` with origin `(x, y)` rotated `angle`
    /// degrees. `names[i]` is the page resource name of used face `i`.
    pub(crate) fn ops(&self, laid: &Laid, names: &[Vec<u8>], x: f32, y: f32, angle: f32) -> String {
        let (s, c) = angle.to_radians().sin_cos();
        let size = laid.size.max(0.001);
        let mut out = format!(
            "BT {} {} {} {} {} {} Tm\n",
            fmt_num(c),
            fmt_num(s),
            fmt_num(-s),
            fmt_num(c),
            fmt_num(x),
            fmt_num(y)
        );
        let mut face: Option<usize> = None;
        let mut rise = 0.0f32;
        let mut pen = 0.0f32;
        let mut open = false;
        for g in &laid.glyphs {
            let new_face = face != Some(g.face);
            let new_rise = (g.rise - rise).abs() > 0.001;
            if (new_face || new_rise) && open {
                out.push_str("] TJ\n");
                open = false;
            }
            if new_face {
                let name = names
                    .get(g.face)
                    .map(|n| String::from_utf8_lossy(n).into_owned())
                    .unwrap_or_default();
                out.push_str(&format!("/{name} {} Tf\n", fmt_num(size)));
                face = Some(g.face);
            }
            if new_rise {
                out.push_str(&format!("{} Ts\n", fmt_num(g.rise)));
                rise = g.rise;
            }
            if !open {
                out.push('[');
                open = true;
            }
            let adjust = (pen - g.x) * 1000.0 / size;
            if adjust.abs() > 0.01 {
                out.push_str(&fmt_num(adjust));
                out.push(' ');
            }
            out.push_str(&format!("<{:04X}> ", g.gid));
            pen = g.x + self.advance(g.face, g.gid) * size / 1000.0;
        }
        if open {
            out.push_str("] TJ\n");
        }
        out.push_str("ET\n");
        out
    }

    /// Advance of a subset glyph in 1/1000 em, as written to `/W`.
    fn advance(&self, face: usize, gid: u16) -> f32 {
        self.used
            .get(face)
            .and_then(|u| u.widths.get(&gid).copied())
            .unwrap_or(0.0)
    }

    /// Embed every used face in `doc` and report characters no face has.
    /// Lay out every string first: glyphs added later are not embedded.
    pub(crate) fn embed_fonts(&mut self, ctx: &Ctx, doc: &mut Document) -> Result<Embedded> {
        if !self.missing.is_empty() {
            let list: String = self.missing.iter().take(40).collect();
            let more = if self.missing.len() > 40 { "…" } else { "" };
            ctx.warn(
                "W-PDF-GLYPHS-MISSING",
                format!(
                    "no available font has glyphs for \"{list}{more}\"; those characters are left out (pass a font directory that covers them)"
                ),
            );
        }
        let mut fonts = Vec::with_capacity(self.used.len());
        for used in &self.used {
            fonts.push(embed(doc, used)?);
        }
        Ok(Embedded { fonts })
    }
}

/// Advance of glyph `old` (an id in the full face) in 1/1000 em.
fn glyph_advance(face: &Face, old: u16) -> Option<f32> {
    let parsed = ttf_parser::Face::parse(face.bytes(), face.index).ok()?;
    let upem = f32::from(parsed.units_per_em().max(1));
    let adv = parsed.glyph_hor_advance(ttf_parser::GlyphId(old))?;
    Some((f32::from(adv) * 1000.0 / upem).round())
}

/// A deterministic six-letter subset tag from the face and its glyphs.
fn subset_tag(family: &str, gids: &[u16]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |b: u8| {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    };
    family.bytes().for_each(&mut feed);
    for g in gids {
        g.to_be_bytes().into_iter().for_each(&mut feed);
    }
    (0..6)
        .map(|i| char::from(b'A' + ((h >> (i * 5)) % 26) as u8))
        .collect()
}

fn hex_utf16(text: &str) -> String {
    text.encode_utf16().map(|u| format!("{u:04X}")).collect()
}

fn to_unicode_cmap(map: &BTreeMap<u16, String>) -> Vec<u8> {
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n\
         1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let entries: Vec<(&u16, &String)> = map.iter().collect();
    // A CMap block holds at most 100 entries.
    for chunk in entries.chunks(100) {
        cmap.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for (gid, text) in chunk {
            cmap.push_str(&format!("<{gid:04X}> <{}>\n", hex_utf16(text)));
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    cmap.into_bytes()
}

/// Write the Type0 font for one used face.
fn embed(doc: &mut Document, used: &Used) -> Result<Object> {
    let face = &used.face;
    let parsed = ttf_parser::Face::parse(face.bytes(), face.index)
        .map_err(|_| OxiError::internal(format!("the font {} no longer parses", face.family)))?;
    let upem = f32::from(parsed.units_per_em().max(1));
    let scale = 1000.0 / upem;
    let olds: Vec<u16> = used.remap.remapped_gids().collect();
    let data = subsetter::subset(face.bytes(), face.index, &used.remap).map_err(|e| {
        OxiError::unsupported(
            "E-PDF-FONT-SUBSET",
            format!("the font {} cannot be subset: {e}", face.family),
        )
    })?;
    let ps = format!(
        "{}{}",
        face.family
            .replace(|c: char| !c.is_ascii_alphanumeric(), ""),
        if face.bold() { "-Bold" } else { "" }
    );
    let name = format!("{}+{ps}", subset_tag(&face.family, &olds));

    // CFF outlines go in FontFile3 (OpenType) under a CIDFontType0;
    // TrueType outlines in FontFile2 under a CIDFontType2.
    let cff = parsed.tables().cff.is_some();
    let mut file_dict = Dictionary::new();
    if cff {
        file_dict.set("Subtype", Object::Name(b"OpenType".to_vec()));
    } else {
        file_dict.set("Length1", data.len() as i64);
    }
    let file = doc.add_object(compressed_stream(file_dict, data));

    let bbox = parsed.global_bounding_box();
    let mut desc = Dictionary::new();
    desc.set("Type", Object::Name(b"FontDescriptor".to_vec()));
    desc.set("FontName", Object::Name(name.clone().into_bytes()));
    desc.set("Flags", 4);
    desc.set(
        "FontBBox",
        vec![
            Object::Integer((f32::from(bbox.x_min) * scale) as i64),
            Object::Integer((f32::from(bbox.y_min) * scale) as i64),
            Object::Integer((f32::from(bbox.x_max) * scale) as i64),
            Object::Integer((f32::from(bbox.y_max) * scale) as i64),
        ],
    );
    desc.set("ItalicAngle", 0);
    desc.set("Ascent", (f32::from(parsed.ascender()) * scale) as i64);
    desc.set("Descent", (f32::from(parsed.descender()) * scale) as i64);
    desc.set(
        "CapHeight",
        (f32::from(parsed.capital_height().unwrap_or(parsed.ascender())) * scale) as i64,
    );
    desc.set("StemV", if face.bold() { 140 } else { 80 });
    desc.set(
        if cff { "FontFile3" } else { "FontFile2" },
        Object::Reference(file),
    );
    let desc = doc.add_object(desc);

    let widths: Vec<Object> = (0..olds.len())
        .map(|i| {
            let gid = u16::try_from(i).unwrap_or(u16::MAX);
            let w = used.widths.get(&gid).copied().unwrap_or(0.0);
            Object::Integer(w as i64)
        })
        .collect();
    let mut cid = Dictionary::new();
    cid.set("Type", Object::Name(b"Font".to_vec()));
    cid.set(
        "Subtype",
        Object::Name(if cff {
            b"CIDFontType0".to_vec()
        } else {
            b"CIDFontType2".to_vec()
        }),
    );
    cid.set("BaseFont", Object::Name(name.clone().into_bytes()));
    let mut info = Dictionary::new();
    info.set("Registry", Object::string_literal("Adobe"));
    info.set("Ordering", Object::string_literal("Identity"));
    info.set("Supplement", 0);
    cid.set("CIDSystemInfo", info);
    cid.set("FontDescriptor", Object::Reference(desc));
    cid.set("DW", 1000);
    cid.set("W", vec![Object::Integer(0), Object::Array(widths)]);
    if !cff {
        cid.set("CIDToGIDMap", Object::Name(b"Identity".to_vec()));
    }
    let cid = doc.add_object(cid);

    let to_unicode = doc.add_object(compressed_stream(
        Dictionary::new(),
        to_unicode_cmap(&used.unicode),
    ));
    let mut font = Dictionary::new();
    font.set("Type", Object::Name(b"Font".to_vec()));
    font.set("Subtype", Object::Name(b"Type0".to_vec()));
    font.set("BaseFont", Object::Name(name.into_bytes()));
    font.set("Encoding", Object::Name(b"Identity-H".to_vec()));
    font.set("DescendantFonts", vec![Object::Reference(cid)]);
    font.set("ToUnicode", Object::Reference(to_unicode));
    Ok(Object::Reference(doc.add_object(font)))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn winansi_check() {
        assert!(!needs_unicode("CONFIDENTIAL € — “quotes” ©"));
        assert!(needs_unicode("Конфиденциально"));
        assert!(needs_unicode("机密"));
        assert!(!needs_unicode("Page 1\tof 2"));
    }

    #[test]
    fn cmap_entries() {
        let mut m = BTreeMap::new();
        m.insert(1u16, "К".to_string());
        m.insert(2u16, "𝄞".to_string());
        let s = String::from_utf8(to_unicode_cmap(&m)).unwrap();
        assert!(s.contains("<0001> <041A>"));
        assert!(s.contains("<0002> <D834DD1E>"));
    }

    #[test]
    fn tag_is_stable() {
        assert_eq!(subset_tag("A", &[1, 2]), subset_tag("A", &[1, 2]));
        assert_ne!(subset_tag("A", &[1, 2]), subset_tag("A", &[1, 3]));
        assert!(subset_tag("A", &[]).chars().all(|c| c.is_ascii_uppercase()));
    }
}
