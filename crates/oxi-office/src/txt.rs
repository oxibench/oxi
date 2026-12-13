//! Plain text codec.
//!
//! Reading: paragraphs are separated by blank lines; single newlines inside a
//! paragraph become line breaks; a form feed is a page break. UTF-8 (with or
//! without BOM) and UTF-16 with BOM are decoded; other bytes are read as
//! Windows-1252 with a warning.
//!
//! Writing: blocks are separated by blank lines, list items get `- ` or `1. `
//! markers, table cells are tab-separated, footnotes are listed at the end.

use oxi_core::ir::{Block, Doc, Inline, ParaStyle};
use oxi_core::{Bytes, Ctx, Result};

/// Decode text bytes into a string, warning when falling back to Windows-1252.
pub fn decode_bytes(ctx: &Ctx, data: &[u8]) -> String {
    if let Ok(s) = crate::xml::decode_text(data) {
        return s;
    }
    ctx.warn(
        "W-OFFICE-ENCODING",
        "the text is not valid UTF-8; it was read as Windows-1252",
    );
    data.iter().map(|&b| cp1252(b)).collect()
}

/// Map one Windows-1252 byte to a char.
pub fn cp1252(b: u8) -> char {
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž',
        '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}',
        'ž', 'Ÿ',
    ];
    match b {
        0x80..=0x9F => HIGH.get(usize::from(b - 0x80)).copied().unwrap_or('?'),
        _ => char::from(b),
    }
}

/// Plain text to `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let text = decode_bytes(ctx, data)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut doc = Doc::default();
    for (pi, page) in text.split('\u{c}').enumerate() {
        ctx.check_cancelled()?;
        if pi > 0 {
            doc.blocks.push(Block::PageBreak);
        }
        let mut para: Vec<Inline> = Vec::new();
        let flush = |para: &mut Vec<Inline>, blocks: &mut Vec<Block>| {
            if !para.is_empty() {
                blocks.push(Block::Para {
                    style: ParaStyle::default(),
                    inlines: std::mem::take(para),
                });
            }
        };
        for line in page.split('\n') {
            if line.trim().is_empty() {
                flush(&mut para, &mut doc.blocks);
                continue;
            }
            if !para.is_empty() {
                para.push(Inline::LineBreak);
            }
            para.push(Inline::plain(line));
        }
        flush(&mut para, &mut doc.blocks);
    }
    Ok(doc)
}

/// `Doc` to plain text.
pub fn encode(_ctx: &Ctx, doc: &Doc) -> Result<Vec<u8>> {
    let mut out = String::new();
    let mut notes = Vec::new();
    blocks(&mut out, &doc.blocks, "", &mut notes);
    // Footnotes may contain footnotes; render breadth-first with a bound.
    let mut i = 0;
    let mut tail = String::new();
    while i < notes.len() && i < 10_000 {
        let blocks_i: Vec<Block> = notes.get(i).cloned().unwrap_or_default();
        let mut s = String::new();
        blocks_into(&mut s, &blocks_i, "", &mut notes);
        tail.push_str(&format!("[{}] {}\n", i + 1, s.trim()));
        i += 1;
    }
    let mut text = out.trim_end().to_string();
    text.push('\n');
    if !tail.is_empty() {
        text.push_str("\n---\n");
        text.push_str(&tail);
    }
    Ok(text.into_bytes())
}

fn blocks_into(out: &mut String, list: &[Block], indent: &str, notes: &mut Vec<Vec<Block>>) {
    blocks(out, list, indent, notes);
}

fn blocks(out: &mut String, list: &[Block], indent: &str, notes: &mut Vec<Vec<Block>>) {
    for b in list {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                let t = inline_text(inlines, notes);
                for (i, line) in t.split('\n').enumerate() {
                    if i > 0 {
                        out.push('\n');
                    }
                    out.push_str(indent);
                    out.push_str(line);
                }
                out.push_str("\n\n");
            }
            Block::List {
                ordered,
                start,
                items,
                ..
            } => {
                for (n, item) in items.iter().enumerate() {
                    let marker = if *ordered {
                        format!("{}. ", u64::from(*start) + n as u64)
                    } else {
                        "- ".to_string()
                    };
                    let mut inner = String::new();
                    let pad = " ".repeat(marker.chars().count());
                    blocks(&mut inner, item, "", notes);
                    for (i, line) in inner.trim_end().split('\n').enumerate() {
                        out.push_str(indent);
                        if i == 0 {
                            out.push_str(&marker);
                        } else if !line.is_empty() {
                            out.push_str(&pad);
                        }
                        out.push_str(line);
                        out.push('\n');
                    }
                }
                out.push('\n');
            }
            Block::Table(t) => {
                for row in &t.rows {
                    let cells: Vec<String> = row
                        .iter()
                        .map(|c| {
                            let mut s = String::new();
                            blocks(&mut s, &c.blocks, "", notes);
                            s.split_whitespace().collect::<Vec<_>>().join(" ")
                        })
                        .collect();
                    out.push_str(indent);
                    out.push_str(&cells.join("\t"));
                    out.push('\n');
                }
                out.push('\n');
            }
            Block::Code { text, .. } => {
                for line in text.trim_end_matches('\n').split('\n') {
                    out.push_str(indent);
                    out.push_str(line);
                    out.push('\n');
                }
                out.push('\n');
            }
            Block::Quote(inner) => {
                let deeper = format!("{indent}    ");
                blocks(out, inner, &deeper, notes);
            }
            Block::Rule => out.push_str("----------\n\n"),
            Block::PageBreak => out.push_str("\u{c}\n"),
        }
    }
}

fn inline_text(list: &[Inline], notes: &mut Vec<Vec<Block>>) -> String {
    let mut s = String::new();
    for i in list {
        match i {
            Inline::Text { text, .. } => s.push_str(text),
            Inline::Link { inlines, url } => {
                let inner = inline_text(inlines, notes);
                if inner.trim() == url || url.starts_with('#') {
                    s.push_str(&inner);
                } else {
                    s.push_str(&format!("{inner} <{url}>"));
                }
            }
            Inline::LineBreak => s.push('\n'),
            Inline::Footnote(b) => {
                notes.push(b.clone());
                s.push_str(&format!("[{}]", notes.len()));
            }
            Inline::Image { alt, .. } => {
                if !alt.is_empty() {
                    s.push_str(&format!("[{alt}]"));
                }
            }
            Inline::Field(_) => {}
        }
    }
    s
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    #[test]
    fn paragraphs_and_breaks() {
        let d = decode(&ctx(), &Bytes::from_static(b"a\nb\n\nc\x0cd")).unwrap();
        assert_eq!(d.blocks.len(), 4);
        assert!(matches!(d.blocks[2], Block::PageBreak));
        let out = String::from_utf8(encode(&ctx(), &d).unwrap()).unwrap();
        assert!(out.starts_with("a\nb\n\nc\n"));
    }

    #[test]
    fn text_round_trip() {
        let d = decode(&ctx(), &Bytes::from_static(b"one\n\ntwo\nthree\n")).unwrap();
        let back = decode(&ctx(), &Bytes::from(encode(&ctx(), &d).unwrap())).unwrap();
        assert_eq!(d, back);
    }

    #[test]
    fn invalid_utf8_falls_back() {
        let d = decode(&ctx(), &Bytes::from_static(b"caf\xe9 \x93q\x94")).unwrap();
        assert_eq!(d.plain_text(), "café “q”\n");
    }
}
