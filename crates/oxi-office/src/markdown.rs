//! Markdown codec (CommonMark with GitHub tables, strikethrough and footnotes,
//! plus `^superscript^` and `~subscript~`).
//!
//! Writing is lossy: paragraph formatting, fonts, sizes, colours, underline,
//! image sizes, cell spans and fields have no Markdown form. Images are
//! embedded as `data:` URIs; reading never fetches remote images.

use crate::util;
use oxi_core::ir::{Align, Block, Cell, Doc, DocTable, Inline, ParaStyle, Resource, TextStyle};
use oxi_core::{Bytes, Ctx, Result};
use pulldown_cmark::{
    Alignment, CodeBlockKind, Event, HeadingLevel, MetadataBlockKind, Options, Parser, Tag, TagEnd,
};
use std::collections::HashMap;

const NOTE_MARK: &str = "\u{0}oxi-footnote";

enum Frame {
    Blocks(Vec<Block>),
    Para(Vec<Inline>),
    Heading(u8, Vec<Inline>),
    Quote(Vec<Block>),
    List {
        ordered: bool,
        start: u32,
        items: Vec<Vec<Block>>,
    },
    Item(Vec<Block>, Vec<Inline>),
    Code(Option<String>, String),
    Table {
        aligns: Vec<Align>,
        rows: Vec<Vec<Cell>>,
        header_rows: usize,
    },
    Row(Vec<Cell>, bool),
    CellF(Vec<Inline>),
    Note(String, Vec<Block>),
    Link(String, Vec<Inline>),
    Image(String, String),
    Meta(String),
    Skip,
}

/// Markdown to `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let text = crate::txt::decode_bytes(ctx, data);
    let mut opts = Options::empty();
    opts.insert(Options::ENABLE_TABLES);
    opts.insert(Options::ENABLE_FOOTNOTES);
    opts.insert(Options::ENABLE_STRIKETHROUGH);
    opts.insert(Options::ENABLE_SUPERSCRIPT);
    opts.insert(Options::ENABLE_SUBSCRIPT);
    opts.insert(Options::ENABLE_YAML_STYLE_METADATA_BLOCKS);
    let parser = Parser::new_ext(&text, opts);

    let mut doc = Doc::default();
    let mut stack: Vec<Frame> = vec![Frame::Blocks(Vec::new())];
    let mut style_stack: Vec<TextStyle> = vec![TextStyle::default()];
    let mut notes: HashMap<String, Vec<Block>> = HashMap::new();
    let mut warned_remote = false;
    let mut n = 0u64;

    for ev in parser {
        n += 1;
        if n.is_multiple_of(1024) {
            ctx.check_cancelled()?;
        }
        let style = style_stack.last().cloned().unwrap_or_default();
        match ev {
            Event::Start(tag) => {
                ctx.limits
                    .check_depth(u32::try_from(stack.len()).unwrap_or(u32::MAX))?;
                let frame = match tag {
                    Tag::Paragraph => Frame::Para(Vec::new()),
                    Tag::Heading { level, .. } => Frame::Heading(heading_level(level), Vec::new()),
                    Tag::BlockQuote(_) => Frame::Quote(Vec::new()),
                    Tag::CodeBlock(kind) => Frame::Code(
                        match kind {
                            CodeBlockKind::Fenced(l) if !l.trim().is_empty() => {
                                Some(l.split_whitespace().next().unwrap_or_default().to_string())
                            }
                            _ => None,
                        },
                        String::new(),
                    ),
                    Tag::List(start) => Frame::List {
                        ordered: start.is_some(),
                        start: start.and_then(|s| u32::try_from(s).ok()).unwrap_or(1),
                        items: Vec::new(),
                    },
                    Tag::Item => Frame::Item(Vec::new(), Vec::new()),
                    Tag::Table(aligns) => Frame::Table {
                        aligns: aligns
                            .iter()
                            .map(|a| match a {
                                Alignment::Center => Align::Center,
                                Alignment::Right => Align::Right,
                                _ => Align::Left,
                            })
                            .collect(),
                        rows: Vec::new(),
                        header_rows: 0,
                    },
                    Tag::TableHead => Frame::Row(Vec::new(), true),
                    Tag::TableRow => Frame::Row(Vec::new(), false),
                    Tag::TableCell => Frame::CellF(Vec::new()),
                    Tag::FootnoteDefinition(label) => Frame::Note(label.to_string(), Vec::new()),
                    Tag::Link { dest_url, .. } => Frame::Link(dest_url.to_string(), Vec::new()),
                    Tag::Image { dest_url, .. } => {
                        Frame::Image(dest_url.to_string(), String::new())
                    }
                    Tag::MetadataBlock(MetadataBlockKind::YamlStyle) => Frame::Meta(String::new()),
                    Tag::Emphasis => {
                        let mut s = style.clone();
                        s.italic = true;
                        style_stack.push(s);
                        continue;
                    }
                    Tag::Strong => {
                        let mut s = style.clone();
                        s.bold = true;
                        style_stack.push(s);
                        continue;
                    }
                    Tag::Strikethrough => {
                        let mut s = style.clone();
                        s.strike = true;
                        style_stack.push(s);
                        continue;
                    }
                    Tag::Superscript => {
                        let mut s = style.clone();
                        s.superscript = true;
                        style_stack.push(s);
                        continue;
                    }
                    Tag::Subscript => {
                        let mut s = style.clone();
                        s.subscript = true;
                        style_stack.push(s);
                        continue;
                    }
                    _ => Frame::Skip,
                };
                stack.push(frame);
            }
            Event::End(end) => {
                match end {
                    TagEnd::Emphasis
                    | TagEnd::Strong
                    | TagEnd::Strikethrough
                    | TagEnd::Superscript
                    | TagEnd::Subscript => {
                        if style_stack.len() > 1 {
                            style_stack.pop();
                        }
                        continue;
                    }
                    _ => {}
                }
                let Some(frame) = stack.pop() else {
                    continue;
                };
                match frame {
                    Frame::Para(inl) => {
                        let mut inl = inl;
                        trim_ends(&mut inl);
                        push_block(
                            &mut stack,
                            Block::Para {
                                style: ParaStyle::default(),
                                inlines: inl,
                            },
                        );
                    }
                    Frame::Heading(level, mut inl) => {
                        trim_ends(&mut inl);
                        push_block(
                            &mut stack,
                            Block::Heading {
                                level,
                                inlines: inl,
                            },
                        );
                    }
                    Frame::Quote(b) => push_block(&mut stack, Block::Quote(b)),
                    Frame::Code(lang, mut text) => {
                        if text.ends_with('\n') {
                            text.pop();
                        }
                        push_block(&mut stack, Block::Code { lang, text })
                    }
                    Frame::List {
                        ordered,
                        start,
                        items,
                    } => push_block(
                        &mut stack,
                        Block::List {
                            ordered,
                            start,
                            items,
                            style: oxi_core::ir::ListStyle::default(),
                        },
                    ),
                    Frame::Item(mut blocks, mut inl) => {
                        trim_ends(&mut inl);
                        if !inl.is_empty() {
                            blocks.insert(
                                0,
                                Block::Para {
                                    style: ParaStyle::default(),
                                    inlines: inl,
                                },
                            );
                        }
                        if let Some(Frame::List { items, .. }) = stack.last_mut() {
                            items.push(blocks);
                        }
                    }
                    Frame::CellF(mut inl) => {
                        trim_ends(&mut inl);
                        if let Some(Frame::Row(cells, _)) = stack.last_mut() {
                            let blocks = if inl.is_empty() {
                                Vec::new()
                            } else {
                                vec![Block::Para {
                                    style: ParaStyle::default(),
                                    inlines: inl,
                                }]
                            };
                            cells.push(Cell {
                                blocks,
                                ..Cell::default()
                            });
                        }
                    }
                    Frame::Row(mut cells, head) => {
                        if let Some(Frame::Table {
                            aligns,
                            rows,
                            header_rows,
                        }) = stack.last_mut()
                        {
                            for (c, a) in cells.iter_mut().zip(aligns.iter()) {
                                c.align = *a;
                            }
                            rows.push(cells);
                            if head {
                                *header_rows += 1;
                            }
                        }
                    }
                    Frame::Table {
                        rows, header_rows, ..
                    } => push_block(
                        &mut stack,
                        Block::Table(DocTable {
                            widths: Vec::new(),
                            header_rows,
                            rows,
                            borders: None,
                            ..DocTable::default()
                        }),
                    ),
                    Frame::Note(label, blocks) => {
                        notes.insert(label, blocks);
                    }
                    Frame::Link(url, inl) => {
                        push_inline(&mut stack, Inline::Link { url, inlines: inl })
                    }
                    Frame::Image(url, alt) => {
                        if let Some((mime, data)) = util::decode_data_uri(&url)
                            && mime.starts_with("image/")
                        {
                            let index = doc.resources.len();
                            doc.resources.push(Resource {
                                name: format!("image{}.{}", index + 1, util::ext_for(&mime)),
                                mime,
                                data: Bytes::from(data),
                            });
                            push_inline(
                                &mut stack,
                                Inline::Image {
                                    resource: index,
                                    alt,
                                    width: None,
                                    height: None,
                                },
                            );
                        } else if !warned_remote {
                            warned_remote = true;
                            ctx.warn(
                                "W-OFFICE-REMOTE-RESOURCE",
                                "the document references images by URL; they were not fetched",
                            );
                        }
                    }
                    Frame::Meta(text) => read_front_matter(&text, &mut doc),
                    Frame::Blocks(b) => {
                        // Unbalanced input: keep what was read.
                        stack.push(Frame::Blocks(b));
                    }
                    Frame::Skip => {}
                }
            }
            Event::Text(t) => match stack.last_mut() {
                Some(Frame::Code(_, text)) => text.push_str(&t),
                Some(Frame::Image(_, alt)) => alt.push_str(&t),
                Some(Frame::Meta(m)) => m.push_str(&t),
                _ => push_inline(
                    &mut stack,
                    Inline::Text {
                        text: t.to_string(),
                        style,
                    },
                ),
            },
            Event::Code(t) => {
                let mut s = style;
                s.code = true;
                push_inline(
                    &mut stack,
                    Inline::Text {
                        text: t.to_string(),
                        style: s,
                    },
                );
            }
            Event::SoftBreak => push_inline(
                &mut stack,
                Inline::Text {
                    text: " ".into(),
                    style,
                },
            ),
            Event::HardBreak => push_inline(&mut stack, Inline::LineBreak),
            Event::Rule => push_block(&mut stack, Block::Rule),
            Event::FootnoteReference(label) => push_inline(
                &mut stack,
                Inline::Footnote(vec![Block::Code {
                    lang: Some(NOTE_MARK.into()),
                    text: label.to_string(),
                }]),
            ),
            Event::Html(h) | Event::InlineHtml(h) => {
                let lower = h.to_ascii_lowercase();
                if lower.contains("page-break") || lower.contains("break-after: page") {
                    push_block(&mut stack, Block::PageBreak);
                } else if lower.trim_start().starts_with("<br") {
                    push_inline(&mut stack, Inline::LineBreak);
                }
            }
            Event::InlineMath(t) | Event::DisplayMath(t) => push_inline(
                &mut stack,
                Inline::Text {
                    text: t.to_string(),
                    style,
                },
            ),
            Event::TaskListMarker(_) => {}
        }
    }
    let mut blocks = Vec::new();
    for f in stack {
        if let Frame::Blocks(b) = f {
            blocks.extend(b);
        }
    }
    resolve_notes(&mut blocks, &notes, 0);
    doc.blocks = blocks;
    util::normalize_doc(&mut doc);
    Ok(doc)
}

fn read_front_matter(text: &str, doc: &mut Doc) {
    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let v = v.trim().trim_matches(['"', '\'']).to_string();
        if v.is_empty() {
            continue;
        }
        match k.trim() {
            "title" => doc.meta.title = Some(v),
            "author" => doc.meta.author = Some(v),
            "subject" | "description" => doc.meta.subject = Some(v),
            "lang" | "language" => doc.meta.language = Some(v),
            "date" => doc.meta.created = Some(v),
            _ => {}
        }
    }
}

fn resolve_notes(blocks: &mut [Block], notes: &HashMap<String, Vec<Block>>, depth: u32) {
    util::walk_inlines_mut(blocks, &mut |list: &mut Vec<Inline>| {
        for i in list.iter_mut() {
            if let Inline::Footnote(b) = i
                && let [
                    Block::Code {
                        lang: Some(l),
                        text,
                    },
                ] = b.as_slice()
                && l == NOTE_MARK
            {
                let mut content = if depth < 4 {
                    notes.get(text).cloned().unwrap_or_default()
                } else {
                    Vec::new()
                };
                resolve_notes(&mut content, notes, depth + 1);
                *b = content;
            }
        }
    });
}

fn heading_level(l: HeadingLevel) -> u8 {
    match l {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn trim_ends(list: &mut Vec<Inline>) {
    util::normalize_inlines(list);
    if let Some(Inline::Text { text, .. }) = list.first_mut() {
        let t = text.trim_start().to_string();
        *text = t;
    }
    if let Some(Inline::Text { text, .. }) = list.last_mut() {
        let t = text.trim_end().to_string();
        *text = t;
    }
    util::normalize_inlines(list);
}

fn push_block(stack: &mut [Frame], b: Block) {
    for f in stack.iter_mut().rev() {
        match f {
            Frame::Blocks(v) | Frame::Quote(v) | Frame::Note(_, v) => {
                v.push(b);
                return;
            }
            Frame::Item(v, inl) => {
                // Tight list item: its loose text becomes the first paragraph.
                if !inl.is_empty() {
                    let mut text = std::mem::take(inl);
                    trim_ends(&mut text);
                    v.push(Block::Para {
                        style: ParaStyle::default(),
                        inlines: text,
                    });
                }
                v.push(b);
                return;
            }
            _ => {}
        }
    }
}

fn push_inline(stack: &mut [Frame], i: Inline) {
    for f in stack.iter_mut().rev() {
        match f {
            Frame::Para(v) | Frame::Heading(_, v) | Frame::CellF(v) | Frame::Link(_, v) => {
                v.push(i);
                return;
            }
            Frame::Item(_, v) => {
                v.push(i);
                return;
            }
            Frame::Image(_, alt) => {
                if let Inline::Text { text, .. } = &i {
                    alt.push_str(text);
                }
                return;
            }
            Frame::Blocks(_) | Frame::Quote(_) | Frame::Note(..) => return,
            _ => {}
        }
    }
}

// ---------------------------------------------------------------- writer

/// `Doc` to Markdown.
pub fn encode(_ctx: &Ctx, doc: &Doc) -> Result<Vec<u8>> {
    let mut w = Md {
        doc,
        notes: Vec::new(),
    };
    let mut out = String::new();
    if let Some(t) = &doc.meta.title {
        out.push_str(&format!("---\ntitle: \"{}\"\n", t.replace('"', "'")));
        if let Some(a) = &doc.meta.author {
            out.push_str(&format!("author: \"{}\"\n", a.replace('"', "'")));
        }
        out.push_str("---\n\n");
    }
    out.push_str(&w.blocks(&doc.blocks));
    let mut i = 0;
    while i < w.notes.len() && i < 10_000 {
        let note = w.notes.get(i).cloned().unwrap_or_default();
        let body = w.blocks(&note);
        let body = body.trim_end();
        out.push_str(&format!("[^{}]: ", i + 1));
        for (li, line) in body.split('\n').enumerate() {
            if li > 0 {
                if line.is_empty() {
                    out.push('\n');
                    continue;
                }
                out.push_str("    ");
            }
            out.push_str(line);
            out.push('\n');
        }
        out.push('\n');
        i += 1;
    }
    let text = format!("{}\n", out.trim_end());
    Ok(text.into_bytes())
}

struct Md<'a> {
    doc: &'a Doc,
    notes: Vec<Vec<Block>>,
}

impl Md<'_> {
    fn blocks(&mut self, blocks: &[Block]) -> String {
        let mut parts = Vec::new();
        for b in blocks {
            parts.push(self.block(b));
        }
        let mut out = String::new();
        for p in parts {
            out.push_str(p.trim_end_matches('\n'));
            out.push_str("\n\n");
        }
        out
    }

    fn block(&mut self, b: &Block) -> String {
        match b {
            Block::Para { inlines, .. } => {
                let t = self.inlines(inlines);
                if t.trim().is_empty() {
                    "&nbsp;".into()
                } else {
                    escape_line_start(&t)
                }
            }
            Block::Heading { level, inlines } => format!(
                "{} {}",
                "#".repeat(usize::from(*level.clamp(&1, &6))),
                self.inlines(inlines).replace('\n', " ")
            ),
            Block::List {
                ordered,
                start,
                items,
                ..
            } => {
                let mut out = String::new();
                for (n, item) in items.iter().enumerate() {
                    let marker = if *ordered {
                        format!("{}. ", u64::from(*start) + n as u64)
                    } else {
                        "- ".to_string()
                    };
                    let pad = " ".repeat(marker.len());
                    let body = self.blocks(item);
                    let body = body.trim_end();
                    let tight = item.len() <= 1;
                    for (li, line) in body.split('\n').enumerate() {
                        if li == 0 {
                            out.push_str(&marker);
                        } else if !line.is_empty() {
                            out.push_str(&pad);
                        }
                        out.push_str(line);
                        out.push('\n');
                    }
                    if body.is_empty() {
                        out.push_str(&marker);
                        out.push('\n');
                    }
                    if !tight {
                        out.push('\n');
                    }
                }
                out
            }
            Block::Table(t) => self.table(t),
            Block::Code { lang, text } => {
                let mut fence = "```".to_string();
                while text.contains(&fence) {
                    fence.push('`');
                }
                let mut body = text.clone();
                if !body.ends_with('\n') {
                    body.push('\n');
                }
                format!("{fence}{}\n{body}{fence}", lang.as_deref().unwrap_or(""))
            }
            Block::Quote(inner) => {
                let body = self.blocks(inner);
                body.trim_end()
                    .split('\n')
                    .map(|l| {
                        if l.is_empty() {
                            ">".to_string()
                        } else {
                            format!("> {l}")
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            }
            Block::Rule => "---".into(),
            Block::PageBreak => {
                "<div class=\"page-break\" style=\"page-break-after: always\"></div>".into()
            }
        }
    }

    fn table(&mut self, t: &DocTable) -> String {
        let ncols = util::grid_width(&t.rows).max(1);
        let pos = util::grid_positions(&t.rows);
        let mut grid: Vec<Vec<String>> = Vec::new();
        let mut aligns = vec![Align::Left; ncols];
        for (r, (row, cols)) in t.rows.iter().zip(&pos).enumerate() {
            let mut line = vec![String::new(); ncols];
            for (cell, col) in row.iter().zip(cols) {
                let text = cell
                    .blocks
                    .iter()
                    .map(|b| match b {
                        Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                            self.inlines(inlines)
                        }
                        other => {
                            let s = self.block(other);
                            s.replace('\n', " ")
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("<br>")
                    .replace('\n', "<br>");
                if let Some(slot) = line.get_mut(*col) {
                    *slot = text;
                }
                if r == 0
                    && let Some(a) = aligns.get_mut(*col)
                {
                    *a = cell.align;
                }
            }
            grid.push(line);
        }
        if grid.is_empty() {
            grid.push(vec![String::new(); ncols]);
        }
        let mut out = String::new();
        for (r, line) in grid.iter().enumerate() {
            out.push('|');
            for c in line {
                out.push(' ');
                out.push_str(if c.is_empty() { " " } else { c });
                out.push_str(" |");
            }
            out.push('\n');
            if r == 0 {
                out.push('|');
                for a in &aligns {
                    out.push_str(match a {
                        Align::Center => " :---: |",
                        Align::Right => " ---: |",
                        _ => " --- |",
                    });
                }
                out.push('\n');
            }
        }
        out
    }

    fn inlines(&mut self, list: &[Inline]) -> String {
        let mut out = String::new();
        for i in list {
            match i {
                Inline::Text { text, style } => out.push_str(&styled(text, style)),
                Inline::Link { url, inlines } => {
                    let inner = self.inlines(inlines);
                    let dest = if url.contains([' ', '(', ')', '<', '>']) {
                        format!("<{}>", url.replace(['<', '>'], ""))
                    } else {
                        url.clone()
                    };
                    out.push_str(&format!("[{inner}]({dest})"));
                }
                Inline::Image { resource, alt, .. } => {
                    if let Some(r) = self.doc.resources.get(*resource) {
                        out.push_str(&format!(
                            "![{}](data:{};base64,{})",
                            escape(alt),
                            r.mime,
                            util::base64_encode(&r.data)
                        ));
                    }
                }
                Inline::Footnote(b) => {
                    self.notes.push(b.clone());
                    out.push_str(&format!("[^{}]", self.notes.len()));
                }
                Inline::LineBreak => out.push_str("\\\n"),
                Inline::Field(_) => {}
            }
        }
        out
    }
}

fn escape(t: &str) -> String {
    let mut out = String::with_capacity(t.len());
    for c in t.chars() {
        if matches!(
            c,
            '\\' | '*' | '_' | '[' | ']' | '<' | '>' | '`' | '~' | '^' | '|' | '&' | '!'
        ) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// Escape characters that would start a block construct at the beginning of a line.
fn escape_line_start(t: &str) -> String {
    t.split('\n')
        .map(|line| {
            let trimmed = line.trim_start();
            let needs = trimmed.starts_with(['#', '-', '+', '=', '>'])
                || trimmed
                    .split_once(['.', ')'])
                    .is_some_and(|(d, _)| !d.is_empty() && d.chars().all(|c| c.is_ascii_digit()));
            if needs {
                let indent = line.len() - trimmed.len();
                let (head, tail) = line.split_at(indent);
                let mut chars = tail.chars();
                match chars.next() {
                    Some(c) if c.is_ascii_digit() => {
                        let digits: String =
                            tail.chars().take_while(char::is_ascii_digit).collect();
                        let rest = tail.get(digits.len()..).unwrap_or("");
                        format!("{head}{digits}\\{rest}")
                    }
                    Some(c) => format!("{head}\\{c}{}", chars.as_str()),
                    None => line.to_string(),
                }
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn styled(text: &str, s: &TextStyle) -> String {
    if s.code {
        let mut fence = "`".to_string();
        while text.contains(&fence) {
            fence.push('`');
        }
        let pad = if text.starts_with('`') || text.ends_with('`') {
            " "
        } else {
            ""
        };
        return wrap_delims(&format!("{fence}{pad}{text}{pad}{fence}"), s, true);
    }
    wrap_delims(&escape(text), s, false)
}

fn wrap_delims(inner: &str, s: &TextStyle, _code: bool) -> String {
    let trimmed = inner.trim();
    if trimmed.is_empty() {
        return inner.to_string();
    }
    let lead = &inner[..inner.len() - inner.trim_start().len()];
    let trail = &inner[inner.trim_end().len()..];
    let mut open = String::new();
    let mut close = String::new();
    let mut add = |d: &str| {
        open.push_str(d);
        close.insert_str(0, d);
    };
    if s.bold {
        add("**");
    }
    if s.italic {
        add("*");
    }
    if s.strike {
        add("~~");
    }
    if s.superscript {
        add("^");
    } else if s.subscript {
        add("~");
    }
    format!("{lead}{open}{trimmed}{close}{trail}")
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    #[test]
    fn reads_gfm() {
        let md = "# T\n\nSome *it* and **bold** text[^a].\n\n| a | b |\n|:-:|---|\n| 1 | 2 |\n\n1. x\n2. y\n   - z\n\n[^a]: Note.\n";
        let d = decode(&ctx(), &Bytes::from(md)).unwrap();
        assert!(matches!(d.blocks[0], Block::Heading { level: 1, .. }));
        let Block::Table(t) = &d.blocks[2] else {
            panic!("{:?}", d.blocks[2])
        };
        assert_eq!(t.header_rows, 1);
        assert_eq!(t.rows[0][0].align, Align::Center);
        let Block::Para { inlines, .. } = &d.blocks[1] else {
            panic!()
        };
        assert!(
            inlines
                .iter()
                .any(|i| matches!(i, Inline::Footnote(b) if !b.is_empty()))
        );
    }

    #[test]
    fn escapes_survive() {
        let text = "1. not a list *and* [not] a link `x` \\ #";
        let doc = Doc {
            blocks: vec![Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::plain(text)],
            }],
            ..Doc::default()
        };
        let md = encode(&ctx(), &doc).unwrap();
        let back = decode(&ctx(), &Bytes::from(md)).unwrap();
        assert_eq!(back.blocks, doc.blocks);
    }

    #[test]
    fn deep_quotes_are_limited() {
        let md = ">".repeat(10_000) + " x";
        assert!(decode(&ctx(), &Bytes::from(md)).is_err());
    }
}
