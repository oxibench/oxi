//! `pdf.decode.doc`: PDF to the `Doc` IR (planner edge).

use crate::extract::page_layout;
use crate::image::{self, Stored};
use crate::interp::Placed;
use crate::layout::{self, Item};
use crate::pngbytes;
use crate::security::info_fields;
use crate::util::{self, load_input, pages};
use lopdf::{Document, Object, ObjectId};
use oxi_core::format::PDF;
use oxi_core::ir::{
    Block, Cell, Color, Doc, DocTable, Inline, Meta, PageSetup, ParaStyle, Resource, TextStyle,
};
use oxi_core::{Bytes, Cost, Ctx, IrKind, Kind, Result, Role, Signature, Value};
use std::collections::BTreeMap;
use std::sync::Arc;

/// Options for `pdf.decode.doc`.
#[derive(oxi_core::ToolOptions, Debug)]
pub struct DecodeDocOpts {
    /// Pages to read, such as `1-3,7` (default all)
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.decode.doc`: text, headings and tables as a `Doc`.
    DecodeDoc {
        id: "pdf.decode.doc",
        summary: "Read a PDF into a document: paragraphs, headings by font size, columns, tables",
        signature: Signature::new(Kind::Format(PDF), Kind::Ir(IrKind::Doc), Role::Decode),
        options: DecodeDocOpts,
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

fn rgb_color(c: [f32; 3]) -> Color {
    Color {
        r: c[0].clamp(0.0, 1.0),
        g: c[1].clamp(0.0, 1.0),
        b: c[2].clamp(0.0, 1.0),
        a: 1.0,
    }
}

fn run_style(run: &layout::StyleRun, highlight: Option<Color>) -> TextStyle {
    TextStyle {
        bold: run.bold,
        italic: run.italic,
        font: if run.font.is_empty() {
            None
        } else {
            Some(run.font.clone())
        },
        size: (run.size > 0.0).then_some(run.size),
        color: Some(rgb_color(run.color)),
        highlight,
        ..TextStyle::default()
    }
}

fn trimmed_runs(line: &layout::Segment) -> Vec<layout::StyleRun> {
    let raw = line.text.as_str();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let start = raw.len() - raw.trim_start().len();
    let end = start + trimmed.len();
    if line.runs.is_empty() {
        return vec![layout::StyleRun {
            text: trimmed.to_string(),
            size: line.size,
            bold: line.bold,
            italic: false,
            color: [0.0, 0.0, 0.0],
            font: String::new(),
        }];
    }
    let mut out = Vec::new();
    let mut pos = 0usize;
    for run in &line.runs {
        let run_end = pos + run.text.len();
        let a = start.max(pos);
        let b = end.min(run_end);
        if a < b {
            let from = a - pos;
            let to = b - pos;
            if let Some(slice) = run.text.get(from..to)
                && !slice.is_empty()
            {
                let mut copy = run.clone();
                copy.text = slice.to_string();
                out.push(copy);
            }
        }
        pos = run_end;
    }
    if out.is_empty() {
        let first = line.runs.first();
        out.push(layout::StyleRun {
            text: trimmed.to_string(),
            size: line.size,
            bold: line.bold,
            italic: first.is_some_and(|r| r.italic),
            color: first.map(|r| r.color).unwrap_or([0.0, 0.0, 0.0]),
            font: first.map(|r| r.font.clone()).unwrap_or_default(),
        });
    }
    out
}

fn hyphen_break(text: &str) -> bool {
    let mut chars = text.chars();
    let last = chars.next_back();
    let prev = chars.next_back();
    last == Some('-') && prev.is_some_and(char::is_alphabetic)
}

fn block_inlines(block: &layout::Block, highlight: Option<Color>) -> Vec<Inline> {
    let mut out = Vec::new();
    for line in &block.lines {
        let runs = trimmed_runs(line);
        let Some(first) = runs.first() else {
            continue;
        };
        let dehyphen = out.last().is_some_and(|inl| match inl {
            Inline::Text { text, .. } => hyphen_break(text),
            _ => false,
        }) && first.text.chars().next().is_some_and(char::is_lowercase);
        if !out.is_empty() {
            if dehyphen {
                if let Some(Inline::Text { text, .. }) = out.last_mut() {
                    text.pop();
                }
            } else if let Some(Inline::Text { text, .. }) = out.last_mut() {
                text.push(' ');
            }
        }
        for run in runs {
            let style = run_style(&run, highlight);
            if let Some(Inline::Text { text, style: prev }) = out.last_mut()
                && prev == &style
            {
                text.push_str(&run.text);
            } else {
                out.push(Inline::Text {
                    text: run.text,
                    style,
                });
            }
        }
    }
    out
}

fn image_bytes(ctx: &Ctx, doc: &Document, stream: &lopdf::Stream) -> Result<(String, Vec<u8>)> {
    match image::read_image(ctx, doc, stream)? {
        Stored::Jpeg(bytes) => Ok(("image/jpeg".into(), bytes)),
        Stored::Pixels(raster) => Ok(("image/png".into(), pngbytes::encode(&raster)?)),
    }
}

fn image_block(
    ctx: &Ctx,
    doc: &Document,
    placed: &Placed,
    resources: &mut Vec<Resource>,
    seen: &mut BTreeMap<ObjectId, usize>,
    page_no: u64,
) -> Option<Block> {
    let id = placed.id?;
    let index = if let Some(i) = seen.get(&id) {
        *i
    } else {
        let Object::Stream(stream) = doc.objects.get(&id)? else {
            return None;
        };
        let (mime, data) = match image_bytes(ctx, doc, stream) {
            Ok(pair) => pair,
            Err(e) => {
                ctx.warn(
                    "W-PDF-IMAGE-SKIPPED",
                    format!("page {page_no}: an image was skipped: {}", e.message),
                );
                return None;
            }
        };
        let index = resources.len();
        resources.push(Resource {
            name: format!("page-{page_no}-img-{}", index + 1),
            mime,
            data: Bytes::from(data),
        });
        seen.insert(id, index);
        index
    };
    let w = (placed.bbox[2] - placed.bbox[0]).abs();
    let h = (placed.bbox[3] - placed.bbox[1]).abs();
    let w = if w > 0.5 {
        w
    } else {
        placed.pixels.0.max(1) as f32
    };
    let h = if h > 0.5 {
        h
    } else {
        placed.pixels.1.max(1) as f32
    };
    Some(Block::Para {
        style: ParaStyle::default(),
        inlines: vec![Inline::Image {
            resource: index,
            alt: String::new(),
            width: Some(w),
            height: Some(h),
        }],
    })
}

fn decode_doc(ctx: &Ctx, inputs: Vec<Value>, opts: DecodeDocOpts) -> Result<Vec<Value>> {
    let (doc, _) = load_input(ctx, inputs)?;
    let every = pages(ctx, &doc)?;
    let all: Vec<_> = util::parse_pages(opts.pages.as_deref(), every.len())?
        .into_iter()
        .filter_map(|i| every.get(i).cloned())
        .collect();
    ctx.limits.check_pages(all.len() as u64)?;
    let mut layouts = Vec::with_capacity(all.len());
    for (k, p) in all.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, all.len() as u64, "page");
        layouts.push(page_layout(ctx, &doc, p).map_err(|e| e.at_page(k as u64 + 1))?);
    }
    let body = body_size(&layouts);
    let mut blocks = Vec::new();
    let mut resources = Vec::new();
    let mut seen_images: BTreeMap<ObjectId, usize> = BTreeMap::new();
    let mut lossy = false;
    let mut columns = 1u8;
    for (k, l) in layouts.iter().enumerate() {
        if k > 0 {
            blocks.push(Block::PageBreak);
        }
        let page_area = all.get(k).map_or(1.0, |p| {
            let (b, _) = util::page_geometry(&doc, p);
            ((b[2] - b[0]) * (b[3] - b[1])).abs()
        });
        let mut used_shade = vec![false; l.shades.len()];
        let mut slots: Vec<(f32, u8, usize)> = Vec::new();
        for (i, item) in l.items.iter().enumerate() {
            let top = match item {
                Item::Block(b) => b.bbox[3],
                Item::Table(t) => t.bbox[3],
            };
            slots.push((top, 0, i));
        }
        for (i, image) in l.images.iter().enumerate() {
            if image.pixels.0 >= 2 && image.pixels.1 >= 2 {
                slots.push((image.bbox[3], 1, i));
            }
        }
        slots.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
        for (_, kind, i) in slots {
            if kind == 1 {
                let Some(image) = l.images.get(i) else {
                    continue;
                };
                if let Some(block) = image_block(
                    ctx,
                    &doc,
                    image,
                    &mut resources,
                    &mut seen_images,
                    k as u64 + 1,
                ) {
                    blocks.push(block);
                }
                continue;
            }
            let Some(item) = l.items.get(i) else {
                continue;
            };
            match item {
                Item::Block(b) => {
                    let highlight =
                        layout::shade_for(&l.shades, b.bbox, page_area).map(|(idx, c)| {
                            if let Some(flag) = used_shade.get_mut(idx) {
                                *flag = true;
                            }
                            rgb_color(c)
                        });
                    let inlines = block_inlines(b, highlight);
                    if inlines.is_empty() {
                        continue;
                    }
                    match heading_level(b.size, body, b.lines.len()) {
                        Some(level) => blocks.push(Block::Heading { level, inlines }),
                        None => blocks.push(Block::Para {
                            style: ParaStyle::default(),
                            inlines,
                        }),
                    }
                }
                Item::Table(t) => {
                    let rows = t
                        .rows
                        .iter()
                        .enumerate()
                        .map(|(ri, r)| {
                            r.iter()
                                .enumerate()
                                .map(|(ci, c)| {
                                    let fill = t
                                        .fills
                                        .get(ri)
                                        .and_then(|row| row.get(ci))
                                        .copied()
                                        .flatten()
                                        .map(rgb_color);
                                    Cell {
                                        blocks: vec![Block::Para {
                                            style: ParaStyle::default(),
                                            inlines: vec![Inline::plain(c.clone())],
                                        }],
                                        fill,
                                        ..Cell::default()
                                    }
                                })
                                .collect()
                        })
                        .collect();
                    blocks.push(Block::Table(DocTable {
                        widths: Vec::new(),
                        header_rows: 1,
                        rows,
                        ..DocTable::default()
                    }));
                }
            }
        }
        if l.complex
            || l.shades.iter().enumerate().any(|(i, s)| {
                let area = (s.bbox[2] - s.bbox[0]).abs() * (s.bbox[3] - s.bbox[1]).abs();
                used_shade.get(i) != Some(&true) && area > 20.0 && area < page_area * 0.85
            })
        {
            lossy = true;
        }
        if k == 0 {
            columns = detect_columns(l);
        }
    }
    if lossy {
        ctx.warn(
            "W-PDF-DOC-LOSSY",
            "some vector graphics, shadings or filled shapes could not be represented in the document",
        );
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
        resources,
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
