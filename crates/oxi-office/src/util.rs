//! Small helpers shared by the codecs: IR normalisation, colours, units, base64, MIME.

use oxi_core::Ctx;
use oxi_core::ir::{Align, Block, Cell, Color, Doc, Inline, TextStyle};

/// Merge adjacent text runs with equal style and drop empty ones, recursively.
/// Every decoder runs this so that equal documents compare equal.
/// It also resolves links to headings (`resolve_anchors`).
pub fn normalize_doc(doc: &mut Doc) {
    resolve_anchors(doc);
    normalize_blocks(&mut doc.blocks);
    normalize_blocks(&mut doc.header);
    normalize_blocks(&mut doc.footer);
}

/// Normalise a block list in place.
pub fn normalize_blocks(blocks: &mut [Block]) {
    for b in blocks.iter_mut() {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                normalize_inlines(inlines);
            }
            Block::List { items, .. } => {
                for item in items.iter_mut() {
                    normalize_blocks(item);
                }
            }
            Block::Table(t) => {
                for row in &mut t.rows {
                    for cell in row.iter_mut() {
                        normalize_blocks(&mut cell.blocks);
                    }
                }
            }
            Block::Quote(inner) => normalize_blocks(inner),
            Block::Code { .. } | Block::Rule | Block::PageBreak => {}
        }
    }
}

/// Merge adjacent equal-style text runs and drop empty runs.
pub fn normalize_inlines(inlines: &mut Vec<Inline>) {
    let old = std::mem::take(inlines);
    for mut i in old {
        match &mut i {
            Inline::Text { text, .. } if text.is_empty() => continue,
            Inline::Link { inlines: inner, .. } => normalize_inlines(inner),
            Inline::Footnote(blocks) => normalize_blocks(blocks),
            _ => {}
        }
        if let (
            Some(Inline::Text {
                text: prev,
                style: ps,
            }),
            Inline::Text { text, style },
        ) = (inlines.last_mut(), &i)
            && ps == style
        {
            prev.push_str(text);
            continue;
        }
        inlines.push(i);
    }
}

/// After reading a table cell whose format stores alignment only on paragraphs:
/// if every paragraph shares one non-left alignment, move it to the cell.
pub fn lift_cell_align(cell: &mut Cell) {
    let mut common: Option<Align> = None;
    for b in &cell.blocks {
        match b {
            Block::Para { style, .. } => match common {
                None => common = Some(style.align),
                Some(a) if a == style.align => {}
                Some(_) => return,
            },
            _ => return,
        }
    }
    if let Some(a) = common.filter(|a| *a != Align::Left) {
        cell.align = a;
        for b in &mut cell.blocks {
            if let Block::Para { style, .. } = b {
                style.align = Align::Left;
            }
        }
    }
}

/// The alignment a paragraph inside `cell` should be written with.
pub fn effective_align(para: Align, cell: Align) -> Align {
    if para == Align::Left { cell } else { para }
}

/// `RRGGBB` hex of a colour (alpha dropped).
pub fn color_hex(c: &Color) -> String {
    let ch = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("{:02X}{:02X}{:02X}", ch(c.r), ch(c.g), ch(c.b))
}

/// Parse `RRGGBB` or `#RRGGBB` (or `#RGB`). `auto` and junk give `None`.
pub fn parse_hex_color(s: &str) -> Option<Color> {
    let s = s.trim().trim_start_matches('#');
    let byte = |i: usize| s.get(i..i + 2).and_then(|h| u8::from_str_radix(h, 16).ok());
    match s.len() {
        6 => Some(Color::rgba8(byte(0)?, byte(2)?, byte(4)?, 255)),
        3 => {
            let nib = |i: usize| {
                s.get(i..=i)
                    .and_then(|h| u8::from_str_radix(h, 16).ok())
                    .map(|v| v * 17)
            };
            Some(Color::rgba8(nib(0)?, nib(1)?, nib(2)?, 255))
        }
        _ => None,
    }
}

/// CSS / Word named colours that commonly appear in documents.
pub fn named_color(name: &str) -> Option<Color> {
    let (r, g, b) = match name.to_ascii_lowercase().as_str() {
        "black" => (0, 0, 0),
        "white" => (255, 255, 255),
        "red" => (255, 0, 0),
        "green" => (0, 255, 0),
        "darkgreen" => (0, 128, 0),
        "blue" => (0, 0, 255),
        "darkblue" | "navy" => (0, 0, 128),
        "yellow" => (255, 255, 0),
        "darkyellow" | "olive" => (128, 128, 0),
        "cyan" | "aqua" => (0, 255, 255),
        "darkcyan" | "teal" => (0, 128, 128),
        "magenta" | "fuchsia" => (255, 0, 255),
        "darkmagenta" | "purple" => (128, 0, 128),
        "darkred" | "maroon" => (128, 0, 0),
        "gray" | "grey" | "darkgray" | "darkgrey" => (128, 128, 128),
        "lightgray" | "lightgrey" | "silver" => (192, 192, 192),
        "orange" => (255, 165, 0),
        "lime" => (0, 255, 0),
        _ => return None,
    };
    Some(Color::rgba8(r, g, b, 255))
}

/// A colour from CSS syntax: `#hex`, `rgb(r,g,b)` or a name.
pub fn parse_css_color(s: &str) -> Option<Color> {
    let s = s.trim();
    if s.starts_with('#') {
        return parse_hex_color(s);
    }
    if let Some(inner) = s
        .strip_prefix("rgb(")
        .or_else(|| s.strip_prefix("rgba("))
        .and_then(|r| r.strip_suffix(')'))
    {
        let parts: Vec<u8> = inner
            .split(',')
            .take(3)
            .filter_map(|p| p.trim().parse::<f32>().ok())
            .map(|v| v.clamp(0.0, 255.0) as u8)
            .collect();
        if let [r, g, b] = parts[..] {
            return Some(Color::rgba8(r, g, b, 255));
        }
        return None;
    }
    named_color(s)
}

/// Relative luminance, 0 for black and 1 for white.
pub fn luminance(c: &Color) -> f32 {
    0.2126 * c.r.clamp(0.0, 1.0) + 0.7152 * c.g.clamp(0.0, 1.0) + 0.0722 * c.b.clamp(0.0, 1.0)
}

/// Light enough to disappear on an unshaded white page.
pub fn is_light(c: &Color) -> bool {
    luminance(c) > 0.85
}

/// Dark ink to substitute when `ink` would be invisible on `behind`.
/// `None` means the original colour stays.
pub fn darken_if_illegible(ink: Option<&Color>, behind: Option<&Color>) -> Option<Color> {
    let ink = ink?;
    if !is_light(ink) || behind.is_some_and(|b| !is_light(b)) {
        return None;
    }
    Some(Color::rgba8(0x11, 0x11, 0x11, 255))
}

/// The highlight shared by every text run, when there is one.
pub fn shared_highlight(inlines: &[Inline]) -> Option<Color> {
    let mut found = None;
    let mut saw = false;
    fn walk(list: &[Inline], found: &mut Option<Color>, saw: &mut bool) -> bool {
        for i in list {
            match i {
                Inline::Text { text, style } if !text.trim().is_empty() => {
                    let Some(h) = style.highlight else {
                        return false;
                    };
                    *saw = true;
                    if let Some(prev) = *found {
                        if prev != h {
                            return false;
                        }
                    } else {
                        *found = Some(h);
                    }
                }
                Inline::Link { inlines, .. } if !walk(inlines, found, saw) => return false,
                _ => {}
            }
        }
        true
    }
    if walk(inlines, &mut found, &mut saw) && saw {
        found
    } else {
        None
    }
}

/// Give every run without its own highlight the paragraph fill.
pub fn paint_highlight(inlines: &mut [Inline], fill: Color) {
    for i in inlines {
        match i {
            Inline::Text { style, .. } => {
                if style.highlight.is_none() {
                    style.highlight = Some(fill);
                }
            }
            Inline::Link { inlines, .. } => paint_highlight(inlines, fill),
            _ => {}
        }
    }
}

fn run_illegible(style: &TextStyle, para_fill: Option<Color>) -> bool {
    let behind = style.highlight.or(para_fill);
    darken_if_illegible(style.color.as_ref(), behind.as_ref()).is_some()
}

fn inlines_illegible(list: &[Inline], para_fill: Option<Color>) -> bool {
    let fill = para_fill.or_else(|| shared_highlight(list));
    list.iter().any(|i| match i {
        Inline::Text { text, style } if !text.is_empty() => run_illegible(style, fill),
        Inline::Link { inlines, .. } => inlines_illegible(inlines, fill),
        Inline::Footnote(blocks) => blocks_illegible(blocks),
        _ => false,
    })
}

fn blocks_illegible(list: &[Block]) -> bool {
    list.iter().any(|b| match b {
        Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
            inlines_illegible(inlines, None)
        }
        Block::List { items, .. } => items.iter().any(|i| blocks_illegible(i)),
        Block::Quote(inner) => blocks_illegible(inner),
        Block::Table(t) => t.rows.iter().any(|row| {
            row.iter().any(|c| {
                let behind = c.fill.filter(|f| !is_light(f));
                c.blocks.iter().any(|b| match b {
                    Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                        inlines_illegible(inlines, behind)
                    }
                    _ => blocks_illegible(std::slice::from_ref(b)),
                })
            })
        }),
        _ => false,
    })
}

/// Warn once when light text would be drawn on a white page.
pub fn warn_light_text(ctx: &Ctx, doc: &Doc) {
    if blocks_illegible(&doc.blocks)
        || blocks_illegible(&doc.header)
        || blocks_illegible(&doc.footer)
    {
        ctx.warn(
            "W-OFFICE-LIGHT-TEXT",
            "light text with no dark background was darkened so it stays readable",
        );
    }
}

/// A length in points from a value with a unit (`12pt`, `1in`, `2.5cm`, `10mm`, `16px`, `1em`).
pub fn parse_length_pt(s: &str) -> Option<f32> {
    let s = s.trim();
    let split = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+'))
        .unwrap_or(s.len());
    let (num, unit) = s.split_at(split);
    let v: f32 = num.parse().ok()?;
    if !v.is_finite() {
        return None;
    }
    let pt = match unit.trim().to_ascii_lowercase().as_str() {
        "pt" | "" => v,
        "in" => v * 72.0,
        "cm" => v * 72.0 / 2.54,
        "mm" => v * 72.0 / 25.4,
        "px" => v * 0.75,
        "pc" => v * 12.0,
        "em" | "rem" => v * 12.0,
        _ => return None,
    };
    Some(pt)
}

/// Shortest `f32` text that parses back to the same value.
pub fn num(v: f32) -> String {
    if v == 0.0 {
        return "0".into();
    }
    format!("{v}")
}

/// Points to twentieths of a point, rounded.
pub fn twips(pt: f32) -> i64 {
    (f64::from(pt) * 20.0).round() as i64
}

/// Twentieths of a point to points.
pub fn from_twips(tw: i64) -> f32 {
    tw as f32 / 20.0
}

/// Snap a page dimension near a standard paper size to its exact value.
pub fn snap_page(v: f32) -> f32 {
    for exact in [595.28_f32, 841.89, 612.0, 792.0, 419.53, 1190.55] {
        if (v - exact).abs() < 0.6 {
            return exact;
        }
    }
    v
}

/// MIME type from a file extension.
pub fn mime_for(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jpe" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "emf" => "image/x-emf",
        "wmf" => "image/x-wmf",
        _ => "application/octet-stream",
    }
}

/// Preferred extension for a MIME type.
pub fn ext_for(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/tiff" => "tiff",
        "image/svg+xml" => "svg",
        "image/webp" => "webp",
        "image/x-emf" => "emf",
        "image/x-wmf" => "wmf",
        _ => "bin",
    }
}

/// Last path component of `name`.
pub fn basename(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name)
}

/// A file name safe to store inside a container: basename, no control or path
/// characters, with an extension matching `mime`.
pub fn safe_file_name(name: &str, mime: &str, index: usize) -> String {
    let base: String = basename(name)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    let base = base.trim_start_matches('.').to_string();
    let base = if base.is_empty() {
        format!("image{}", index + 1)
    } else {
        base
    };
    if base.contains('.') {
        base
    } else {
        format!("{base}.{}", ext_for(mime))
    }
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding.
pub fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk.first().copied().unwrap_or(0),
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        let idx = |shift: u32| char::from(B64[((n >> shift) & 63) as usize]);
        out.push(idx(18));
        out.push(idx(12));
        out.push(if chunk.len() > 1 { idx(6) } else { '=' });
        out.push(if chunk.len() > 2 { idx(0) } else { '=' });
    }
    out
}

/// Decode base64, ignoring whitespace. `None` on invalid input.
pub fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let mut acc: u32 = 0;
    let mut bits = 0u32;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

/// Decode a `data:` URI into `(mime, bytes)`. Only base64 and plain payloads.
pub fn decode_data_uri(uri: &str) -> Option<(String, Vec<u8>)> {
    let rest = uri.trim().strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next().unwrap_or("").trim().to_ascii_lowercase();
    let is_b64 = meta.split(';').any(|p| p.eq_ignore_ascii_case("base64"));
    let data = if is_b64 {
        base64_decode(payload)?
    } else {
        payload.as_bytes().to_vec()
    };
    let mime = if mime.is_empty() {
        "text/plain".to_string()
    } else {
        mime
    };
    Some((mime, data))
}

/// Pixel size of a PNG, JPEG, GIF or BMP image from its header.
pub fn image_pixel_size(data: &[u8]) -> Option<(u32, u32)> {
    let be32 = |i: usize| -> Option<u32> {
        Some(u32::from_be_bytes([
            *data.get(i)?,
            *data.get(i + 1)?,
            *data.get(i + 2)?,
            *data.get(i + 3)?,
        ]))
    };
    let be16 = |i: usize| -> Option<u32> {
        Some(u32::from(u16::from_be_bytes([
            *data.get(i)?,
            *data.get(i + 1)?,
        ])))
    };
    let le16 = |i: usize| -> Option<u32> {
        Some(u32::from(u16::from_le_bytes([
            *data.get(i)?,
            *data.get(i + 1)?,
        ])))
    };
    if data.starts_with(b"\x89PNG") {
        return Some((be32(16)?, be32(20)?));
    }
    if data.starts_with(b"GIF8") {
        return Some((le16(6)?, le16(8)?));
    }
    if data.starts_with(b"BM") {
        let w = i32::from_le_bytes([
            *data.get(18)?,
            *data.get(19)?,
            *data.get(20)?,
            *data.get(21)?,
        ]);
        let h = i32::from_le_bytes([
            *data.get(22)?,
            *data.get(23)?,
            *data.get(24)?,
            *data.get(25)?,
        ]);
        return Some((w.unsigned_abs(), h.unsigned_abs()));
    }
    if data.starts_with(&[0xFF, 0xD8]) {
        let mut i = 2usize;
        while i + 9 < data.len() {
            if *data.get(i)? != 0xFF {
                i += 1;
                continue;
            }
            let marker = *data.get(i + 1)?;
            if matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF) {
                return Some((be16(i + 7)?, be16(i + 5)?));
            }
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                i += 2;
                continue;
            }
            let len = be16(i + 2)? as usize;
            i = i.checked_add(2 + len)?;
        }
    }
    None
}

/// Display size in points of an image at 96 DPI, falling back to 200 x 150.
pub fn image_size_pt(data: &[u8]) -> (f32, f32) {
    match image_pixel_size(data) {
        Some((w, h)) if w > 0 && h > 0 => (w as f32 * 0.75, h as f32 * 0.75),
        _ => (200.0, 150.0),
    }
}

/// Escape text for XML content and attribute values.
pub fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Characters XML 1.0 cannot carry.
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            '\u{FFFE}' | '\u{FFFF}' => {}
            c => out.push(c),
        }
    }
    out
}

/// Visit every inline list in a block tree, mutably.
pub fn walk_inlines_mut(blocks: &mut [Block], f: &mut dyn FnMut(&mut Vec<Inline>)) {
    for b in blocks.iter_mut() {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                for i in inlines.iter_mut() {
                    match i {
                        Inline::Link { inlines: inner, .. } => f(inner),
                        Inline::Footnote(inner) => walk_inlines_mut(inner, f),
                        _ => {}
                    }
                }
                f(inlines);
            }
            Block::List { items, .. } => {
                for item in items.iter_mut() {
                    walk_inlines_mut(item, f);
                }
            }
            Block::Table(t) => {
                for row in &mut t.rows {
                    for cell in row.iter_mut() {
                        walk_inlines_mut(&mut cell.blocks, f);
                    }
                }
            }
            Block::Quote(inner) => walk_inlines_mut(inner, f),
            Block::Code { .. } | Block::Rule | Block::PageBreak => {}
        }
    }
}

/// Visit every image reference, mutably (used when merging resource tables).
pub fn walk_images_mut(blocks: &mut [Block], f: &mut dyn FnMut(&mut usize)) {
    fn inl(list: &mut [Inline], f: &mut dyn FnMut(&mut usize)) {
        for i in list.iter_mut() {
            match i {
                Inline::Image { resource, .. } => f(resource),
                Inline::Link { inlines, .. } => inl(inlines, f),
                Inline::Footnote(b) => walk_images_mut(b, f),
                _ => {}
            }
        }
    }
    for b in blocks.iter_mut() {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => inl(inlines, f),
            Block::List { items, .. } => {
                for item in items.iter_mut() {
                    walk_images_mut(item, f);
                }
            }
            Block::Table(t) => {
                for row in &mut t.rows {
                    for cell in row.iter_mut() {
                        walk_images_mut(&mut cell.blocks, f);
                    }
                }
            }
            Block::Quote(inner) => walk_images_mut(inner, f),
            _ => {}
        }
    }
}

/// Text of an inline list, without footnotes.
pub fn inline_text(list: &[Inline]) -> String {
    let mut out = String::new();
    fn go(out: &mut String, list: &[Inline]) {
        for i in list {
            match i {
                Inline::Text { text, .. } => out.push_str(text),
                Inline::Link { inlines, .. } => go(out, inlines),
                Inline::LineBreak => out.push('\n'),
                _ => {}
            }
        }
    }
    go(&mut out, list);
    out
}

/// Grid occupancy of a table: for each row, the starting grid column of each cell.
/// Cells covered by row spans from above are skipped, as in `DocTable`.
pub fn grid_positions(rows: &[Vec<Cell>]) -> Vec<Vec<usize>> {
    let mut out = Vec::with_capacity(rows.len());
    // remaining rows each grid column stays covered for
    let mut covered: Vec<u32> = Vec::new();
    for row in rows {
        let mut cols = Vec::with_capacity(row.len());
        let mut col = 0usize;
        let mut next_cover = covered.clone();
        for cell in row {
            while covered.get(col).copied().unwrap_or(0) > 0 {
                col += 1;
            }
            cols.push(col);
            let span = cell.col_span.max(1) as usize;
            for c in col..col.saturating_add(span) {
                if next_cover.len() <= c {
                    next_cover.resize(c + 1, 0);
                }
                if let Some(slot) = next_cover.get_mut(c) {
                    *slot = cell.row_span.max(1);
                }
            }
            col = col.saturating_add(span);
        }
        for v in next_cover.iter_mut() {
            *v = v.saturating_sub(1);
        }
        covered = next_cover;
        out.push(cols);
    }
    out
}

/// Total grid columns of a table.
pub fn grid_width(rows: &[Vec<Cell>]) -> usize {
    let pos = grid_positions(rows);
    rows.iter()
        .zip(pos.iter())
        .flat_map(|(r, p)| {
            r.iter()
                .zip(p.iter())
                .map(|(c, start)| start + c.col_span.max(1) as usize)
        })
        .max()
        .unwrap_or(0)
}

/// `YYYY-MM-DDThh:mm:ssZ` for seconds since the Unix epoch (UTC).
pub fn iso8601(epoch: i64) -> String {
    let days = epoch.div_euclid(86_400);
    let secs = epoch.rem_euclid(86_400);
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

/// 64-bit FNV-1a hash, for deterministic identifiers.
pub fn fnv64(data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in data {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

// ---------------------------------------------------------------- heading anchors
//
// The IR has no anchor field, so a link to a heading (`#intro` from a table of contents) is
// carried as a link to the heading's *slug*: the GitHub and pandoc style id made from its
// text (`2. Getting started` → `2-getting-started`), numbered when it repeats. Readers note
// the ids a heading had in the source with a marker link (`anchor_marker`) and call
// `resolve_anchors` at the end, which removes the markers and rewrites `#id` links to the
// heading's slug. Writers ask `HeadingAnchors` for each heading's slug and write it as the
// format's bookmark, so the links jump in Word, LibreOffice, browsers and on GitHub.

/// Prefix of the marker link a reader puts in a heading for each id it had in the source.
const ANCHOR_MARK: &str = "\u{1}oxi-anchor:";

/// A marker that the enclosing heading had the id `id` in the source.
pub fn anchor_marker(id: &str) -> Inline {
    Inline::Link {
        url: format!("{ANCHOR_MARK}{id}"),
        inlines: Vec::new(),
    }
}

/// Whether an inline is a marker from `anchor_marker`.
pub fn is_anchor_marker(i: &Inline) -> bool {
    matches!(i, Inline::Link { url, .. } if url.starts_with(ANCHOR_MARK))
}

/// The slug of a heading's text: lower case, letters, digits, `_` and `-` kept, runs of
/// white space made one `-`, at most 60 characters; `section` when nothing is left.
pub fn slug(text: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    for c in text.trim().chars() {
        if c.is_whitespace() {
            space = true;
            continue;
        }
        if !(c.is_alphanumeric() || c == '_' || c == '-') {
            continue;
        }
        if space && !out.is_empty() {
            out.push('-');
        }
        space = false;
        out.extend(c.to_lowercase());
    }
    let cut: String = out.chars().take(60).collect();
    let cut = cut.trim_matches(|c| c == '-' || c == '_');
    if cut.is_empty() {
        "section".to_string()
    } else {
        cut.to_string()
    }
}

/// Every heading of a document with its slug, in document order (body, then headers and
/// footers), numbered `-1`, `-2` … when a slug repeats.
pub struct HeadingAnchors {
    by_addr: std::collections::HashMap<usize, String>,
    slugs: std::collections::HashSet<String>,
}

impl HeadingAnchors {
    /// The slugs of every heading in `doc`.
    pub fn new(doc: &Doc) -> Self {
        let mut list: Vec<(usize, String)> = Vec::new();
        each_heading(doc, &mut |b, inlines| {
            list.push((addr(b), inline_text(inlines)));
        });
        let mut taken = std::collections::HashSet::new();
        let mut by_addr = std::collections::HashMap::new();
        for (a, text) in list {
            let base = slug(&text);
            let mut id = base.clone();
            let mut k = 1u32;
            while !taken.insert(id.clone()) {
                id = format!("{base}-{k}");
                k = k.saturating_add(1);
            }
            by_addr.insert(a, id);
        }
        HeadingAnchors {
            by_addr,
            slugs: taken,
        }
    }

    /// Whether `anchor` is one of the headings' slugs.
    pub fn is_heading(&self, anchor: &str) -> bool {
        self.slugs.contains(anchor)
    }

    /// The slug of `heading`, a block of the document these anchors were made from.
    pub fn get(&self, heading: &Block) -> Option<&str> {
        self.by_addr.get(&addr(heading)).map(String::as_str)
    }
}

fn addr(b: &Block) -> usize {
    std::ptr::from_ref(b).addr()
}

/// A Word bookmark name for an anchor: hidden (leading `_`, like Word's own `_Toc`
/// bookmarks), within Word's 40 characters, letters, digits and `_` only.
pub fn docx_bookmark(anchor: &str) -> String {
    format!("_Toc_{:012x}", fnv64(anchor.as_bytes()) & 0xffff_ffff_ffff)
}

fn each_heading(doc: &Doc, f: &mut dyn FnMut(&Block, &[Inline])) {
    fn inl(list: &[Inline], f: &mut dyn FnMut(&Block, &[Inline])) {
        for i in list {
            match i {
                Inline::Link { inlines, .. } => inl(inlines, f),
                Inline::Footnote(b) => blocks(b, f),
                _ => {}
            }
        }
    }
    fn blocks(list: &[Block], f: &mut dyn FnMut(&Block, &[Inline])) {
        for b in list {
            match b {
                Block::Heading { inlines, .. } => {
                    f(b, inlines);
                    inl(inlines, f);
                }
                Block::Para { inlines, .. } => inl(inlines, f),
                Block::List { items, .. } => items.iter().for_each(|i| blocks(i, f)),
                Block::Table(t) => {
                    for row in &t.rows {
                        for cell in row {
                            blocks(&cell.blocks, f);
                        }
                    }
                }
                Block::Quote(inner) => blocks(inner, f),
                Block::Code { .. } | Block::Rule | Block::PageBreak => {}
            }
        }
    }
    blocks(&doc.blocks, f);
    for part in [&doc.header, &doc.footer] {
        blocks(part, f);
    }
    for part in [
        &doc.header_first,
        &doc.footer_first,
        &doc.header_even,
        &doc.footer_even,
    ]
    .into_iter()
    .flatten()
    {
        blocks(part, f);
    }
}

fn doc_parts_mut(doc: &mut Doc) -> Vec<&mut Vec<Block>> {
    let mut parts = vec![&mut doc.blocks, &mut doc.header, &mut doc.footer];
    for p in [
        &mut doc.header_first,
        &mut doc.footer_first,
        &mut doc.header_even,
        &mut doc.footer_even,
    ]
    .into_iter()
    .flatten()
    {
        parts.push(p);
    }
    parts
}

/// Remove the readers' anchor markers and point every `#id` link whose id was a heading's
/// at that heading's slug. LibreOffice's `#Heading text|outline` links are resolved by the
/// heading's text.
pub fn resolve_anchors(doc: &mut Doc) {
    fn markers(list: &[Inline], out: &mut Vec<String>) {
        for i in list {
            if let Inline::Link { url, inlines } = i {
                match url.strip_prefix(ANCHOR_MARK) {
                    Some(id) => out.push(id.to_string()),
                    None => markers(inlines, out),
                }
            }
        }
    }
    let anchors = HeadingAnchors::new(doc);
    let mut map: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut any_marker = false;
    each_heading(doc, &mut |b, inlines| {
        let Some(slug) = anchors.get(b) else { return };
        let mut ids = Vec::new();
        markers(inlines, &mut ids);
        any_marker |= !ids.is_empty();
        for id in ids {
            map.entry(id).or_insert_with(|| slug.to_string());
        }
        map.entry(format!("{}|outline", inline_text(inlines).trim()))
            .or_insert_with(|| slug.to_string());
    });
    for part in doc_parts_mut(doc) {
        walk_inlines_mut(part, &mut |list| {
            if any_marker {
                list.retain(|i| !is_anchor_marker(i));
            }
            for i in list.iter_mut() {
                if let Inline::Link { url, .. } = i
                    && let Some(id) = url.strip_prefix('#')
                    && let Some(slug) = map.get(id).or_else(|| map.get(&percent_decode(id)))
                {
                    *url = format!("#{slug}");
                }
            }
        });
    }
}

/// `%20`-style escapes decoded (an anchor in a URL); invalid escapes are kept as they are.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && let Some(h) = b.get(i + 1..i + 3)
            && let Ok(v) = u8::from_str_radix(std::str::from_utf8(h).unwrap_or("zz"), 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    #[test]
    fn dates() {
        assert_eq!(super::iso8601(0), "1970-01-01T00:00:00Z");
        assert_eq!(super::iso8601(1_700_000_000), "2023-11-14T22:13:20Z");
    }

    use super::*;

    #[test]
    fn base64_round_trip() {
        for data in [&b""[..], b"a", b"ab", b"abc", b"hello world!!"] {
            assert_eq!(base64_decode(&base64_encode(data)).unwrap(), data);
        }
        assert!(base64_decode("@@").is_none());
    }

    #[test]
    fn grid_with_spans() {
        let c = |cs, rs| Cell {
            col_span: cs,
            row_span: rs,
            ..Cell::default()
        };
        let rows = vec![vec![c(1, 2), c(2, 1)], vec![c(1, 1), c(1, 1)]];
        assert_eq!(grid_positions(&rows), vec![vec![0, 1], vec![1, 2]]);
        assert_eq!(grid_width(&rows), 3);
    }

    #[test]
    fn lengths() {
        assert_eq!(parse_length_pt("1in"), Some(72.0));
        assert_eq!(parse_length_pt("12pt"), Some(12.0));
        assert!(parse_length_pt("abc").is_none());
    }
}
