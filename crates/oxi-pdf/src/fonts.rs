//! Fonts: reading glyph widths and Unicode from PDF fonts, and the fonts we
//! write ourselves (standard Helvetica with WinAnsi, and a glyph-less Unicode
//! font for invisible OCR text).

use crate::util::{self, get, get_array, get_dict, get_name, num, resolve};
use lopdf::Encoding;
use lopdf::{Dictionary, Document, Object, Stream};

/// Helvetica advance widths (1/1000 em) for codes 32..=126.
const HELVETICA: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // 32-47
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 48-63
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // 64-79
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // 80-95
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // 96-111
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, // 112-126
];

/// Width of a WinAnsi code in Helvetica.
pub(crate) fn helvetica_width(code: u8) -> u16 {
    match code {
        32..=126 => HELVETICA
            .get(usize::from(code - 32))
            .copied()
            .unwrap_or(556),
        160 => 278,
        _ => 556,
    }
}

/// The WinAnsi code of `c`, when it has one.
pub(crate) fn winansi_code(c: char) -> Option<u8> {
    Some(match c {
        ' '..='~' => c as u8,
        '\u{a0}'..='\u{ff}' => c as u32 as u8,
        '€' => 0x80,
        '…' => 0x85,
        '‘' => 0x91,
        '’' => 0x92,
        '“' => 0x93,
        '”' => 0x94,
        '•' => 0x95,
        '–' => 0x96,
        '—' => 0x97,
        '™' => 0x99,
        '\t' => b' ',
        _ => return None,
    })
}

/// Encode text as WinAnsi bytes; characters outside it become `?`.
pub(crate) fn winansi(text: &str) -> Vec<u8> {
    text.chars()
        .map(|c| winansi_code(c).unwrap_or(b'?'))
        .collect()
}

/// Width of `text` in points when set in Helvetica at `size`.
pub(crate) fn text_width(text: &str, size: f32) -> f32 {
    winansi(text)
        .iter()
        .map(|&c| f32::from(helvetica_width(c)))
        .sum::<f32>()
        * size
        / 1000.0
}

/// A Helvetica font dictionary with WinAnsi encoding and explicit widths.
pub(crate) fn helvetica_dict(bold: bool) -> Dictionary {
    let mut d = Dictionary::new();
    d.set("Type", Object::Name(b"Font".to_vec()));
    d.set("Subtype", Object::Name(b"Type1".to_vec()));
    d.set(
        "BaseFont",
        Object::Name(if bold {
            b"Helvetica-Bold".to_vec()
        } else {
            b"Helvetica".to_vec()
        }),
    );
    d.set("Encoding", Object::Name(b"WinAnsiEncoding".to_vec()));
    d.set("FirstChar", 32);
    d.set("LastChar", 255);
    d.set(
        "Widths",
        (32u8..=255)
            .map(|c| Object::Integer(i64::from(helvetica_width(c))))
            .collect::<Vec<_>>(),
    );
    d
}

/// A Type0 font that maps 2-byte codes straight to Unicode (UCS-2) and has no
/// glyphs: for invisible, searchable text such as an OCR layer.
#[cfg_attr(not(feature = "render"), allow(dead_code))]
pub(crate) fn glyphless_font(doc: &mut Document) -> Object {
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n\
         1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    // A CMap block holds at most 100 entries; one range per high byte.
    for chunk in 0..3u32 {
        let (start, end) = (chunk * 100, ((chunk + 1) * 100).min(256));
        cmap.push_str(&format!("{} beginbfrange\n", end - start));
        for hi in start..end {
            cmap.push_str(&format!("<{hi:02X}00> <{hi:02X}FF> <{hi:02X}00>\n"));
        }
        cmap.push_str("endbfrange\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    let to_unicode = doc.add_object(crate::util::compressed_stream(
        Dictionary::new(),
        cmap.into_bytes(),
    ));
    let mut desc = Dictionary::new();
    desc.set("Type", Object::Name(b"FontDescriptor".to_vec()));
    desc.set("FontName", Object::Name(b"GlyphLessFont".to_vec()));
    desc.set("Flags", 5);
    desc.set(
        "FontBBox",
        vec![0.into(), 0.into(), 500.into(), 1000.into()],
    );
    desc.set("ItalicAngle", 0);
    desc.set("Ascent", 1000);
    desc.set("Descent", 0);
    desc.set("CapHeight", 1000);
    desc.set("StemV", 80);
    let desc = doc.add_object(desc);
    let mut cid = Dictionary::new();
    cid.set("Type", Object::Name(b"Font".to_vec()));
    cid.set("Subtype", Object::Name(b"CIDFontType2".to_vec()));
    cid.set("BaseFont", Object::Name(b"GlyphLessFont".to_vec()));
    let mut info = Dictionary::new();
    info.set("Registry", Object::string_literal("Adobe"));
    info.set("Ordering", Object::string_literal("Identity"));
    info.set("Supplement", 0);
    cid.set("CIDSystemInfo", info);
    cid.set("FontDescriptor", Object::Reference(desc));
    cid.set("DW", 500);
    cid.set("CIDToGIDMap", Object::Name(b"Identity".to_vec()));
    let cid = doc.add_object(cid);
    let mut font = Dictionary::new();
    font.set("Type", Object::Name(b"Font".to_vec()));
    font.set("Subtype", Object::Name(b"Type0".to_vec()));
    font.set("BaseFont", Object::Name(b"GlyphLessFont".to_vec()));
    font.set("Encoding", Object::Name(b"Identity-H".to_vec()));
    font.set("DescendantFonts", vec![Object::Reference(cid)]);
    font.set("ToUnicode", Object::Reference(to_unicode));
    Object::Reference(doc.add_object(font))
}

/// UTF-16 code units of `text` as 2-byte codes for [`glyphless_font`].
#[cfg_attr(not(feature = "render"), allow(dead_code))]
pub(crate) fn ucs2(text: &str) -> Vec<u8> {
    text.encode_utf16().flat_map(u16::to_be_bytes).collect()
}

// ---------------------------------------------------------------- reading fonts

/// What the text interpreter needs to know about a font.
pub(crate) struct FontInfo<'a> {
    encoding: Option<Encoding<'a>>,
    /// Composite (Type0) fonts use 2-byte codes here (Identity-H and friends).
    pub two_byte: bool,
    first_char: i64,
    widths: Vec<f32>,
    /// Composite widths: `(first, last, width)`.
    cid_widths: Vec<(u32, u32, f32)>,
    default_width: f32,
    /// Glyph space to text space (0.001 except for Type3 fonts).
    scale: f32,
    /// Courier-like fixed width or Helvetica fallback for standard fonts.
    standard: Standard,
    /// Whether the font name says bold.
    pub bold: bool,
    /// Whether the font name says italic or oblique.
    pub italic: bool,
    /// Family name with the subset prefix and style suffix removed.
    pub family: String,
    /// Whether the font is embedded.
    pub embedded: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Standard {
    None,
    Helvetica,
    Fixed,
}

/// Family from a BaseFont, dropping a subset tag (`ABCDEF+`) and a style suffix.
fn font_family(raw: &str) -> String {
    let name = match raw.rsplit_once('+') {
        Some((prefix, rest))
            if prefix.len() == 6 && prefix.bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            rest
        }
        _ => raw,
    };
    let head = name.split([',', '-']).next().unwrap_or(name).trim();
    if head.is_empty() {
        "Helvetica".to_string()
    } else {
        head.to_string()
    }
}

impl<'a> FontInfo<'a> {
    /// Read a font dictionary.
    pub(crate) fn new(doc: &'a Document, font: &'a Dictionary, limit: usize) -> Self {
        let subtype = get_name(doc, font, b"Subtype").unwrap_or_default();
        let raw = get_name(doc, font, b"BaseFont")
            .map(|n| String::from_utf8_lossy(n).into_owned())
            .unwrap_or_default();
        let base = raw.to_ascii_lowercase();
        let encoding = font.get_font_encoding_with_limit(doc, limit).ok();
        let two_byte = subtype == b"Type0";
        let mut info = FontInfo {
            encoding,
            two_byte,
            first_char: 0,
            widths: Vec::new(),
            cid_widths: Vec::new(),
            default_width: 0.0,
            scale: 0.001,
            standard: Standard::None,
            bold: base.contains("bold") || base.contains("black") || base.contains("heavy"),
            italic: base.contains("italic") || base.contains("oblique"),
            family: font_family(&raw),
            embedded: false,
        };
        if two_byte {
            let desc = get_array(doc, font, b"DescendantFonts")
                .and_then(|a| a.first())
                .and_then(|o| crate::util::dict_of(doc, o));
            if let Some(cid) = desc {
                info.default_width = crate::util::get_num(doc, cid, b"DW").unwrap_or(1000.0);
                info.cid_widths = parse_w(doc, cid);
                info.embedded = is_embedded(doc, cid);
            } else {
                info.default_width = 1000.0;
            }
            return info;
        }
        info.embedded = is_embedded(doc, font);
        if subtype == b"Type3"
            && let Some(m) = get_array(doc, font, b"FontMatrix")
            && let Some(s) = m.first().and_then(|o| resolve(doc, o)).and_then(num)
        {
            info.scale = s;
        }
        info.first_char = get(doc, font, b"FirstChar")
            .and_then(|o| o.as_i64().ok())
            .unwrap_or(0);
        info.widths = get_array(doc, font, b"Widths")
            .unwrap_or_default()
            .iter()
            .take(65_536)
            .map(|o| resolve(doc, o).and_then(num).unwrap_or(0.0))
            .collect();
        info.default_width = get_dict(doc, font, b"FontDescriptor")
            .and_then(|d| crate::util::get_num(doc, d, b"MissingWidth"))
            .unwrap_or(0.0);
        if info.widths.is_empty() {
            info.standard = if base.contains("courier") || base.contains("mono") {
                Standard::Fixed
            } else {
                Standard::Helvetica
            };
        }
        info
    }

    /// Split a string into character codes.
    pub(crate) fn codes(&self, bytes: &[u8]) -> Vec<(u32, Vec<u8>)> {
        if self.two_byte {
            bytes
                .chunks(2)
                .map(|c| {
                    let code = c.iter().fold(0u32, |acc, &b| (acc << 8) | u32::from(b));
                    (code, c.to_vec())
                })
                .collect()
        } else {
            bytes.iter().map(|&b| (u32::from(b), vec![b])).collect()
        }
    }

    /// Advance width of a code in text space units per unit font size.
    pub(crate) fn width(&self, code: u32) -> f32 {
        if self.two_byte {
            let w = self
                .cid_widths
                .iter()
                .find(|(a, b, _)| (*a..=*b).contains(&code))
                .map_or(self.default_width, |(_, _, w)| *w);
            return w * 0.001;
        }
        let idx = i64::from(code) - self.first_char;
        let w = usize::try_from(idx)
            .ok()
            .and_then(|i| self.widths.get(i))
            .copied()
            .filter(|w| *w > 0.0);
        match (w, self.standard) {
            (Some(w), _) => w * self.scale,
            (None, Standard::Fixed) => 0.6,
            (None, Standard::Helvetica) => {
                f32::from(helvetica_width(u8::try_from(code).unwrap_or(b'?'))) * 0.001
            }
            (None, Standard::None) => {
                if self.default_width > 0.0 {
                    self.default_width * self.scale
                } else {
                    0.5
                }
            }
        }
    }

    /// Unicode text of one code.
    pub(crate) fn decode(&self, bytes: &[u8]) -> String {
        let text = self
            .encoding
            .as_ref()
            .and_then(|e| e.bytes_to_string(bytes).ok())
            .unwrap_or_default();
        let text: String = text
            .chars()
            .filter(|c| *c != '\u{fffd}' && *c != '\0')
            .collect();
        if text.is_empty() && !self.two_byte {
            return match bytes.first() {
                Some(&b) if (32..127).contains(&b) => char::from(b).to_string(),
                _ => String::new(),
            };
        }
        text
    }
}

fn is_embedded(doc: &Document, font: &Dictionary) -> bool {
    get_dict(doc, font, b"FontDescriptor")
        .is_some_and(|d| d.has(b"FontFile") || d.has(b"FontFile2") || d.has(b"FontFile3"))
}

/// Parse a CIDFont `/W` array without expanding ranges.
fn parse_w(doc: &Document, cid: &Dictionary) -> Vec<(u32, u32, f32)> {
    let Some(w) = get_array(doc, cid, b"W") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < w.len() && out.len() < 65_536 {
        let first = w.get(i).and_then(|o| resolve(doc, o)).and_then(num);
        let second = w.get(i + 1).and_then(|o| resolve(doc, o));
        match (first, second) {
            (Some(c), Some(Object::Array(list))) => {
                let c = c.max(0.0) as u32;
                for (k, v) in list.iter().take(65_536).enumerate() {
                    if let Some(width) = resolve(doc, v).and_then(num) {
                        let code = c.saturating_add(k as u32);
                        out.push((code, code, width));
                    }
                }
                i += 2;
            }
            (Some(a), Some(b)) => {
                let last = num(b).unwrap_or(a);
                let width = w
                    .get(i + 2)
                    .and_then(|o| resolve(doc, o))
                    .and_then(num)
                    .unwrap_or(1000.0);
                out.push((a.max(0.0) as u32, last.max(0.0) as u32, width));
                i += 3;
            }
            _ => break,
        }
    }
    out
}

/// A FontFile2 stream and descriptor for a bundled TrueType face, plus the
/// WinAnsi widths it implies. Used by `pdf.to-pdfa` to embed fonts that the
/// file only names. Returns `None` when no bundled face fits.
pub(crate) fn bundled_truetype(
    doc: &mut Document,
    base_font: &str,
) -> Option<(Object, Vec<Object>, String)> {
    let lower = base_font.to_ascii_lowercase();
    let bold = lower.contains("bold");
    let italic = lower.contains("italic") || lower.contains("oblique");
    let family = if lower.contains("courier") || lower.contains("mono") {
        "Liberation Mono"
    } else if lower.contains("times") || (lower.contains("serif") && !lower.contains("sans")) {
        "Liberation Serif"
    } else {
        let requested = base_font.split('+').next_back().unwrap_or(base_font);
        oxi_render::fonts::substitute(requested).unwrap_or("Liberation Sans")
    };
    let faces = oxi_render::fonts::bundled();
    let face = faces
        .iter()
        .find(|f| f.family == family && f.bold == bold && f.italic == italic)
        .or_else(|| faces.iter().find(|f| f.family == family))?;
    let parsed = ttf_parser::Face::parse(face.data, 0).ok()?;
    let upem = f32::from(parsed.units_per_em().max(1));
    let scale = 1000.0 / upem;
    let widths: Vec<Object> = (32u8..=255)
        .map(|code| {
            let c = decode_winansi(code);
            let w = parsed
                .glyph_index(c)
                .and_then(|g| parsed.glyph_hor_advance(g))
                .map_or(500.0, |a| f32::from(a) * scale);
            Object::Integer(w.round() as i64)
        })
        .collect();
    let bbox = parsed.global_bounding_box();
    let name: String = format!(
        "{}{}{}",
        family.replace(' ', ""),
        if bold { "-Bold" } else { "" },
        if italic { "Italic" } else { "" }
    );
    let mut file_dict = Dictionary::new();
    file_dict.set("Length1", face.data.len() as i64);
    let file = doc.add_object(crate::util::compressed_stream(
        file_dict,
        face.data.to_vec(),
    ));
    let mut desc = Dictionary::new();
    desc.set("Type", Object::Name(b"FontDescriptor".to_vec()));
    desc.set("FontName", Object::Name(name.clone().into_bytes()));
    desc.set(
        "Flags",
        if family.contains("Mono") { 33 } else { 32 } + if italic { 64 } else { 0 },
    );
    desc.set(
        "FontBBox",
        vec![
            Object::Integer((f32::from(bbox.x_min) * scale) as i64),
            Object::Integer((f32::from(bbox.y_min) * scale) as i64),
            Object::Integer((f32::from(bbox.x_max) * scale) as i64),
            Object::Integer((f32::from(bbox.y_max) * scale) as i64),
        ],
    );
    desc.set("ItalicAngle", if italic { -12 } else { 0 });
    desc.set("Ascent", (f32::from(parsed.ascender()) * scale) as i64);
    desc.set("Descent", (f32::from(parsed.descender()) * scale) as i64);
    desc.set(
        "CapHeight",
        (f32::from(parsed.capital_height().unwrap_or(parsed.ascender())) * scale) as i64,
    );
    desc.set("StemV", if bold { 140 } else { 80 });
    desc.set("FontFile2", Object::Reference(file));
    Some((Object::Reference(doc.add_object(desc)), widths, name))
}

/// The Unicode character of a WinAnsi code.
pub(crate) fn decode_winansi(code: u8) -> char {
    match code {
        0x80 => '€',
        0x85 => '…',
        0x91 => '‘',
        0x92 => '’',
        0x93 => '“',
        0x94 => '”',
        0x95 => '•',
        0x96 => '–',
        0x97 => '—',
        0x99 => '™',
        c => char::from(c),
    }
}

/// A font dictionary for a content stream we write, plus a ready resource.
pub(crate) fn add_helvetica(doc: &mut Document, bold: bool) -> Object {
    Object::Reference(doc.add_object(helvetica_dict(bold)))
}

/// A Form XObject stream.
pub(crate) fn form_xobject(bbox: [f32; 4], resources: Dictionary, content: Vec<u8>) -> Stream {
    let mut d = Dictionary::new();
    d.set("Type", Object::Name(b"XObject".to_vec()));
    d.set("Subtype", Object::Name(b"Form".to_vec()));
    d.set(
        "BBox",
        bbox.iter().map(|v| util::real(*v)).collect::<Vec<_>>(),
    );
    d.set("Resources", resources);
    crate::util::compressed_stream(d, content)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn helvetica_metrics() {
        assert_eq!(helvetica_width(b'A'), 667);
        assert_eq!(helvetica_width(b'~'), 584);
        assert!((text_width("Hello", 10.0) - 22.78).abs() < 0.01);
        assert_eq!(winansi("a€ж"), vec![b'a', 0x80, b'?']);
    }

    #[test]
    fn glyphless_cmap_is_well_formed() {
        let mut doc = Document::with_version("1.7");
        let f = glyphless_font(&mut doc);
        let id = f.as_reference().unwrap();
        let font = doc.get_dictionary(id).unwrap();
        let enc = font.get_font_encoding(&doc).unwrap();
        assert_eq!(enc.bytes_to_string(&ucs2("Hé€")).unwrap(), "Hé€");
    }
}
