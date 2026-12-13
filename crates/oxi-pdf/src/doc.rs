//! `pdf.decode.doc`: PDF to the `Doc` IR (planner edge).

use crate::extract::page_layout;
use crate::layout::{self, Item};
use crate::security::info_fields;
use crate::util::{self, load_input, pages};
use oxi_core::format::PDF;
use oxi_core::ir::{Block, Cell, Doc, DocTable, Inline, Meta, PageSetup, ParaStyle, TextStyle};
use oxi_core::{Cost, Ctx, IrKind, Kind, Result, Role, Signature, Value};
use std::sync::Arc;

pdf_tool! {
    /// `pdf.decode.doc`: text, headings and tables as a `Doc`.
    DecodeDoc {
        id: "pdf.decode.doc",
        summary: "Read a PDF into a document: paragraphs, headings by font size, columns, tables",
        signature: Signature::new(Kind::Format(PDF), Kind::Ir(IrKind::Doc), Role::Decode),
        options: (),
        run: decode_doc,
        cost: Cost { lossy: true, time: 20, memory: 0 },
    }
}

/// Heading level for a block of font size `size` given the body size.
pub(crate) fn heading_level(size: f32, body: f32, lines: usize) -> Option<u8> {
    if body <= 0.0 || lines > 3 {
        return None;
    }
    let r = size / body;
    if r >= 1.6 {
        Some(1)
    } else if r >= 1.3 {
        Some(2)
    } else if r >= 1.15 {
        Some(3)
    } else {
        None
    }
}

/// The most common font size, weighted by characters.
fn body_size(layouts: &[layout::Layout]) -> f32 {
    let mut counts: Vec<(i32, usize)> = Vec::new();
    for l in layouts {
        for item in &l.items {
            if let Item::Block(b) = item {
                for line in &b.lines {
                    let key = (line.size * 2.0).round() as i32;
                    let n = line.text.chars().count();
                    match counts.iter_mut().find(|(k, _)| *k == key) {
                        Some(e) => e.1 += n,
                        None => counts.push((key, n)),
                    }
                }
            }
        }
    }
    counts
        .into_iter()
        .max_by_key(|&(k, n)| (n, -k))
        .map_or(12.0, |(k, _)| k as f32 / 2.0)
}

fn text_inline(text: String, bold: bool) -> Inline {
    Inline::Text {
        text,
        style: TextStyle {
            bold,
            ..TextStyle::default()
        },
    }
}

fn decode_doc(ctx: &Ctx, inputs: Vec<Value>, _: ()) -> Result<Vec<Value>> {
    let (doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let mut layouts = Vec::with_capacity(all.len());
    for (k, p) in all.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, all.len() as u64, "page");
        layouts.push(page_layout(ctx, &doc, p).map_err(|e| e.at_page(k as u64 + 1))?);
    }
    let body = body_size(&layouts);
    let mut blocks = Vec::new();
    let mut columns = 1u8;
    for (k, l) in layouts.iter().enumerate() {
        if k > 0 {
            blocks.push(Block::PageBreak);
        }
        for item in &l.items {
            match item {
                Item::Block(b) => {
                    let text = b.paragraph();
                    if text.is_empty() {
                        continue;
                    }
                    match heading_level(b.size, body, b.lines.len()) {
                        Some(level) => blocks.push(Block::Heading {
                            level,
                            inlines: vec![text_inline(text, b.bold)],
                        }),
                        None => blocks.push(Block::Para {
                            style: ParaStyle::default(),
                            inlines: vec![text_inline(text, b.bold)],
                        }),
                    }
                }
                Item::Table(t) => {
                    let rows = t
                        .rows
                        .iter()
                        .map(|r| {
                            r.iter()
                                .map(|c| Cell {
                                    blocks: vec![Block::Para {
                                        style: ParaStyle::default(),
                                        inlines: vec![Inline::plain(c.clone())],
                                    }],
                                    ..Cell::default()
                                })
                                .collect()
                        })
                        .collect();
                    blocks.push(Block::Table(DocTable {
                        widths: Vec::new(),
                        header_rows: 1,
                        rows,
                    }));
                }
            }
        }
        if k == 0 {
            columns = detect_columns(l);
        }
    }
    let info = info_fields(&doc);
    let field = |name: &str| {
        info.iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.clone())
            .filter(|v| !v.is_empty())
    };
    let meta = if ctx.strip_metadata {
        Meta::default()
    } else {
        Meta {
            title: field("title"),
            author: field("author"),
            subject: field("subject"),
            keywords: field("keywords")
                .map(|k| {
                    k.split([',', ';'])
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default(),
            language: doc
                .catalog()
                .ok()
                .and_then(|c| c.get(b"Lang").ok())
                .and_then(|l| util::text_of(&doc, l)),
            created: field("created"),
            modified: field("modified"),
        }
    };
    let mut page = PageSetup::default();
    if let Some(first) = all.first() {
        let (b, rot) = util::page_geometry(&doc, first);
        let (w, h) = (b[2] - b[0], b[3] - b[1]);
        (page.width, page.height) = if rot == 90 || rot == 270 {
            (h, w)
        } else {
            (w, h)
        };
        page.columns = columns;
    }
    Ok(vec![Value::Doc(Arc::new(Doc {
        meta,
        page,
        blocks,
        ..Doc::default()
    }))])
}

/// Two columns when blocks sit side by side on either half of the page.
fn detect_columns(l: &layout::Layout) -> u8 {
    let blocks: Vec<_> = l
        .items
        .iter()
        .filter_map(|i| match i {
            Item::Block(b) => Some(b.bbox),
            Item::Table(_) => None,
        })
        .collect();
    let Some(min) = blocks.iter().map(|b| b[0]).reduce(f32::min) else {
        return 1;
    };
    let Some(max) = blocks.iter().map(|b| b[2]).reduce(f32::max) else {
        return 1;
    };
    let mid = (min + max) / 2.0;
    let left = blocks.iter().filter(|b| b[2] <= mid + 2.0).count();
    let right = blocks.iter().filter(|b| b[0] >= mid - 2.0).count();
    if left >= 2 && right >= 2 { 2 } else { 1 }
}

#[cfg(test)]
mod tests {
    use super::heading_level;

    #[test]
    fn heading_levels_follow_size_ratio() {
        assert_eq!(heading_level(24.0, 12.0, 1), Some(1));
        assert_eq!(heading_level(16.0, 12.0, 1), Some(2));
        assert_eq!(heading_level(14.0, 12.0, 1), Some(3));
        assert_eq!(heading_level(12.0, 12.0, 1), None);
        assert_eq!(heading_level(24.0, 12.0, 5), None);
    }
}
