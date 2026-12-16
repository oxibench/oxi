//! Markdown codec (CommonMark with GitHub tables, strikethrough and footnotes,
//! plus `^superscript^` and `~subscript~`).
//!
//! Writing is lossy: paragraph formatting, fonts, sizes, colours, underline,
//! image sizes, cell spans and fields have no Markdown form. Images are
//! embedded as `data:` URIs; reading embeds `data:` URIs and images given by a
//! relative path the shell resolves (see `Ctx::resource`), and never fetches
//! remote images.

use crate::util;
use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Flavor, Inline, ParaStyle, Resource, TextStyle,
};
use oxi_core::{Bytes, Ctx, Result};
use pulldown_cmark::{
    Alignment, BlockQuoteKind, CodeBlockKind, Event, HeadingLevel, MetadataBlockKind, Options,
    Parser, Tag, TagEnd,
};
use std::collections::{BTreeSet, HashMap};

const NOTE_MARK: &str = "\u{0}oxi-footnote";

/// Checkbox of an open task-list item (`- [ ]`).
pub(crate) const TASK_OPEN: &str = "\u{2610} ";
/// Checkbox of a done task-list item (`- [x]`).
pub(crate) const TASK_DONE: &str = "\u{2611} ";

enum Frame {
    Blocks(Vec<Block>),
    Para(Vec<Inline>),
    Heading(u8, Vec<Inline>),
    Quote(Vec<Block>),
    List {
        ordered: bool,
        start: u32,
        items: Vec<Vec<Block>>,
        /// Items that start with a task checkbox.
        tasks: usize,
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
    /// Raw HTML of a block, parsed when the block ends.
    Html(String),
    Skip,
}

/// Inline HTML elements opened in the current block: the tag name, the
/// style-stack depth before it and whether it opened a link frame.
struct HtmlOpen {
    name: String,
    depth: usize,
    link: bool,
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
    opts.insert(Options::ENABLE_TASKLISTS);
    opts.insert(Options::ENABLE_GFM);
    let parser = Parser::new_ext(&text, opts);

    let mut doc = Doc {
        flavor: Flavor::Markdown,
        ..Doc::default()
    };
    let mut html_open: Vec<HtmlOpen> = Vec::new();
    let mut warned_local: BTreeSet<&'static str> = BTreeSet::new();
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
                    Tag::BlockQuote(kind) => {
                        Frame::Quote(kind.map(alert_title).into_iter().collect())
                    }
                    Tag::HtmlBlock => Frame::Html(String::new()),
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
                        tasks: 0,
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
                // Inline HTML left open closes with the block around it.
                if !matches!(end, TagEnd::Link | TagEnd::Image) {
                    close_html(&mut html_open, &mut stack, &mut style_stack, None);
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
                        tasks,
                    } => {
                        let mut style = oxi_core::ir::ListStyle::default();
                        // A task list shows its checkboxes instead of bullets.
                        if !ordered && tasks > 0 && tasks == items.len() {
                            style.bullet = "\u{200B}".into();
                        }
                        push_block(
                            &mut stack,
                            Block::List {
                                ordered,
                                start,
                                items,
                                style,
                            },
                        )
                    }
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
                        let mut images = Images {
                            ctx,
                            resources: &mut doc.resources,
                            warned_remote: &mut warned_remote,
                            warned_local: &mut warned_local,
                        };
                        let inline = images.inline(&url, alt, None, None, &style);
                        if let Some(i) = inline {
                            push_inline(&mut stack, i);
                        }
                    }
                    Frame::Meta(text) => read_front_matter(&text, &mut doc),
                    Frame::Html(html) => {
                        let lower = html.to_ascii_lowercase();
                        if lower.contains("page-break") || lower.contains("break-after: page") {
                            push_block(&mut stack, Block::PageBreak);
                        } else {
                            let mut images = Images {
                                ctx,
                                resources: &mut doc.resources,
                                warned_remote: &mut warned_remote,
                                warned_local: &mut warned_local,
                            };
                            for b in html_blocks(&mut images, &html)? {
                                push_block(&mut stack, b);
                            }
                        }
                    }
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
            Event::Html(h) if matches!(stack.last(), Some(Frame::Html(_))) => {
                if let Some(Frame::Html(buf)) = stack.last_mut() {
                    buf.push_str(&h);
                }
            }
            Event::Html(h) | Event::InlineHtml(h) => {
                let lower = h.to_ascii_lowercase();
                if lower.contains("page-break") || lower.contains("break-after: page") {
                    push_block(&mut stack, Block::PageBreak);
                } else {
                    let mut images = Images {
                        ctx,
                        resources: &mut doc.resources,
                        warned_remote: &mut warned_remote,
                        warned_local: &mut warned_local,
                    };
                    inline_html(
                        &h,
                        &mut images,
                        &mut stack,
                        &mut style_stack,
                        &mut html_open,
                    );
                }
            }
            Event::InlineMath(t) | Event::DisplayMath(t) => push_inline(
                &mut stack,
                Inline::Text {
                    text: t.to_string(),
                    style,
                },
            ),
            Event::TaskListMarker(done) => {
                // The checkbox opens the item's text; the list counts it.
                if let Some(Frame::List { tasks, .. }) = stack
                    .iter_mut()
                    .rev()
                    .find(|f| matches!(f, Frame::List { .. }))
                {
                    *tasks += 1;
                }
                push_inline(
                    &mut stack,
                    Inline::plain(if done { TASK_DONE } else { TASK_OPEN }),
                );
            }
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
    // GitHub links bare `https://` and `www.` addresses; text runs are merged
    // by now, so an address split by `_` or `*` reads whole.
    linkify_blocks(&mut doc.blocks, 0);
    Ok(doc)
}

fn linkify_blocks(blocks: &mut [Block], depth: u32) {
    if depth > 256 {
        return;
    }
    for b in blocks {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                let old = std::mem::take(inlines);
                for i in old {
                    match i {
                        Inline::Text { text, style } if !style.code => {
                            inlines.extend(linkify(&text, &style));
                        }
                        Inline::Footnote(mut inner) => {
                            linkify_blocks(&mut inner, depth + 1);
                            inlines.push(Inline::Footnote(inner));
                        }
                        other => inlines.push(other),
                    }
                }
            }
            Block::List { items, .. } => {
                for item in items {
                    linkify_blocks(item, depth + 1);
                }
            }
            Block::Table(t) => {
                for c in t.rows.iter_mut().flatten() {
                    linkify_blocks(&mut c.blocks, depth + 1);
                }
            }
            Block::Quote(inner) => linkify_blocks(inner, depth + 1),
            Block::Code { .. } | Block::Rule | Block::PageBreak => {}
        }
    }
}

/// Image sources of one document: `data:` URIs and local relative paths read
/// through [`Ctx::resource`] become resources; remote URLs are never fetched,
/// and the image's alt text stands in for anything not embedded.
struct Images<'a, 'b> {
    ctx: &'a Ctx,
    resources: &'b mut Vec<Resource>,
    warned_remote: &'b mut bool,
    warned_local: &'b mut BTreeSet<&'static str>,
}

impl Images<'_, '_> {
    fn resource(&mut self, src: &str) -> Option<usize> {
        if let Some((mime, data)) = util::decode_data_uri(src)
            && mime.starts_with("image/")
        {
            let index = self.resources.len();
            self.resources.push(Resource {
                name: format!("image{}.{}", index + 1, util::ext_for(&mime)),
                mime,
                data: Bytes::from(data),
            });
            return Some(index);
        }
        let l = src.trim().to_ascii_lowercase();
        if crate::html::is_remote_src(src) {
            if !*self.warned_remote {
                *self.warned_remote = true;
                self.ctx.warn(
                    "W-OFFICE-REMOTE-RESOURCE",
                    "the document references images by URL; they were not fetched and their alt text is shown",
                );
            }
            return None;
        }
        if l.is_empty() || l.starts_with("data:") {
            return None;
        }
        match crate::html::local_image(self.ctx, src) {
            Ok((mime, data)) => {
                let index = self.resources.len();
                self.resources.push(Resource {
                    name: format!("image{}.{}", index + 1, util::ext_for(&mime)),
                    mime,
                    data,
                });
                return Some(index);
            }
            Err((code, message)) => {
                if self.warned_local.insert(code) {
                    self.ctx.warn(code, message);
                }
            }
        }
        None
    }

    /// The image, or its alt text when it cannot be embedded.
    fn inline(
        &mut self,
        src: &str,
        alt: String,
        width: Option<f32>,
        height: Option<f32>,
        style: &TextStyle,
    ) -> Option<Inline> {
        match self.resource(src) {
            Some(resource) => Some(Inline::Image {
                resource,
                alt,
                width,
                height,
            }),
            None => (!alt.trim().is_empty()).then(|| Inline::Text {
                text: alt,
                style: style.clone(),
            }),
        }
    }
}

/// Blocks of a raw HTML block (`<details>`, `<p align="center">`, `<div>`
/// around a logo), read by the HTML reader.
fn html_blocks(images: &mut Images, html: &str) -> Result<Vec<Block>> {
    let ctx = images.ctx;
    let root = crate::html::parse_html(ctx, html)?;
    let mut resolve =
        |src: &str, _name: &str| -> Result<Option<usize>> { Ok(images.resource(src)) };
    let mut conv = crate::html::Converter::new(ctx, &mut resolve);
    conv.body_blocks(&root)
}

/// Most inline HTML elements open at once.
const MAX_INLINE_HTML: usize = 32;

/// One inline HTML tag inside Markdown text: formatting tags style the text
/// up to their closing tag, `<a href>` links it, `<br>` and `<img>` insert.
fn inline_html(
    tag: &str,
    images: &mut Images,
    stack: &mut Vec<Frame>,
    style_stack: &mut Vec<TextStyle>,
    open: &mut Vec<HtmlOpen>,
) {
    let t = tag.trim();
    if t.starts_with("<!") || t.starts_with("<?") {
        return;
    }
    if let Some(rest) = t.strip_prefix("</") {
        let name: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        close_html(open, stack, style_stack, Some(&name));
        return;
    }
    // Unclosed formatting tags stop nesting at a small depth.
    if open.len() >= MAX_INLINE_HTML {
        return;
    }
    let Ok(root) = crate::html::parse_html(images.ctx, t) else {
        return;
    };
    let Some(e) = root.elems().next() else {
        return;
    };
    let mut style = style_stack.last().cloned().unwrap_or_default();
    match e.name.as_str() {
        "br" => push_inline(stack, Inline::LineBreak),
        "img" => {
            let src = e.attr("src").unwrap_or_default();
            let alt = e.attr("alt").unwrap_or_default().to_string();
            let px = |k: &str| {
                e.attr(k)
                    .and_then(|v| v.trim().trim_end_matches("px").parse::<f32>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .map(|v| v * 0.75)
            };
            if let Some(i) = images.inline(src, alt, px("width"), px("height"), &style) {
                push_inline(stack, i);
            }
        }
        "a" => {
            if let Some(href) = e.attr("href") {
                // Links do not nest: a new one closes the open one, as in browsers.
                close_html(open, stack, style_stack, Some("a"));
                open.push(HtmlOpen {
                    name: "a".into(),
                    depth: style_stack.len(),
                    link: true,
                });
                stack.push(Frame::Link(href.to_string(), Vec::new()));
            }
        }
        name => {
            match name {
                "b" | "strong" => style.bold = true,
                "i" | "em" | "cite" | "var" => style.italic = true,
                "u" | "ins" => style.underline = true,
                "s" | "del" | "strike" => style.strike = true,
                "sup" => style.superscript = true,
                "sub" => style.subscript = true,
                "code" | "kbd" | "samp" | "tt" => style.code = true,
                "mark" => style.highlight = Some(Color::rgba8(255, 240, 130, 255)),
                _ => return,
            }
            open.push(HtmlOpen {
                name: name.to_string(),
                depth: style_stack.len(),
                link: false,
            });
            style_stack.push(style);
        }
    }
}

/// Close the inline HTML element `name` (with everything opened after it),
/// or all of them.
fn close_html(
    open: &mut Vec<HtmlOpen>,
    stack: &mut Vec<Frame>,
    style_stack: &mut Vec<TextStyle>,
    name: Option<&str>,
) {
    let from = match name {
        Some(n) => match open.iter().rposition(|o| o.name == n) {
            Some(i) => i,
            None => return,
        },
        None => 0,
    };
    let closed: Vec<HtmlOpen> = open.drain(from..).collect();
    for o in closed.iter().rev() {
        if o.link
            && matches!(stack.last(), Some(Frame::Link(..)))
            && let Some(Frame::Link(url, inlines)) = stack.pop()
        {
            push_inline(stack, Inline::Link { url, inlines });
        }
    }
    if let Some(first) = closed.first() {
        style_stack.truncate(first.depth.max(1));
    }
}

/// The bold, coloured title of a GitHub alert (`> [!NOTE]`).
fn alert_title(kind: BlockQuoteKind) -> Block {
    let (label, rgb) = match kind {
        BlockQuoteKind::Note => ("Note", (0x09, 0x69, 0xda)),
        BlockQuoteKind::Tip => ("Tip", (0x1a, 0x7f, 0x37)),
        BlockQuoteKind::Important => ("Important", (0x82, 0x50, 0xdf)),
        BlockQuoteKind::Warning => ("Warning", (0x9a, 0x67, 0x00)),
        BlockQuoteKind::Caution => ("Caution", (0xd1, 0x24, 0x2f)),
    };
    Block::Para {
        style: ParaStyle::default(),
        inlines: vec![Inline::Text {
            text: label.into(),
            style: TextStyle {
                bold: true,
                color: Some(Color::rgba8(rgb.0, rgb.1, rgb.2, 255)),
                ..TextStyle::default()
            },
        }],
    }
}

fn starts_ci(s: &str, prefix: &str) -> bool {
    s.get(..prefix.len())
        .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
}

/// Text with bare `http://`, `https://` and `www.` addresses made links, as
/// GitHub's autolink extension does. Linear in the text length.
fn linkify(text: &str, style: &TextStyle) -> Vec<Inline> {
    let mut out = Vec::new();
    let mut plain = 0usize;
    let mut i = 0usize;
    let mut prev: Option<char> = None;
    while let Some(rest) = text.get(i..) {
        let Some(c) = rest.chars().next() else {
            break;
        };
        let boundary = prev.is_none_or(|p| p.is_whitespace() || "(*_~".contains(p));
        let prefix = if !boundary {
            None
        } else if starts_ci(rest, "https://") {
            Some(8)
        } else if starts_ci(rest, "http://") {
            Some(7)
        } else if starts_ci(rest, "www.") {
            Some(0)
        } else {
            None
        };
        if let Some(skip) = prefix {
            let end = rest
                .find(|c: char| c.is_whitespace() || c == '<')
                .unwrap_or(rest.len());
            let mut url = rest.get(..end).unwrap_or_default();
            let opens = url.matches('(').count();
            let mut closes = url.matches(')').count();
            while let Some(last) = url.chars().last() {
                let cut = if ".,:;!?\"'*_~".contains(last) {
                    true
                } else if last == ')' && closes > opens {
                    closes -= 1;
                    true
                } else {
                    false
                };
                if !cut {
                    break;
                }
                url = url.get(..url.len() - last.len_utf8()).unwrap_or_default();
            }
            let host = url.get(skip..).unwrap_or_default();
            let host_ok = host.contains('.') || (skip > 0 && !host.is_empty());
            if host_ok && url.len() > skip.max(4) {
                if let Some(before) = text.get(plain..i).filter(|b| !b.is_empty()) {
                    out.push(Inline::Text {
                        text: before.to_string(),
                        style: style.clone(),
                    });
                }
                let target = if skip == 0 {
                    format!("http://{url}")
                } else {
                    url.to_string()
                };
                out.push(Inline::Link {
                    url: target,
                    inlines: vec![Inline::Text {
                        text: url.to_string(),
                        style: style.clone(),
                    }],
                });
                i += url.len();
                plain = i;
                prev = url.chars().last();
                continue;
            }
        }
        prev = Some(c);
        i += c.len_utf8();
    }
    if let Some(rest) = text.get(plain..).filter(|r| !r.is_empty()) {
        out.push(Inline::Text {
            text: rest.to_string(),
            style: style.clone(),
        });
    }
    out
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
            Block::Heading { level, inlines } => {
                let plain = plain_heading(inlines);
                format!(
                    "{} {}",
                    "#".repeat(usize::from(*level.clamp(&1, &6))),
                    self.inlines(&plain).replace('\n', " ")
                )
            }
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
                    // A task checkbox reads back as `[ ]` / `[x]`.
                    let body = if let Some(rest) = body.strip_prefix(TASK_OPEN) {
                        format!("[ ] {rest}")
                    } else if let Some(rest) = body.strip_prefix(TASK_DONE) {
                        format!("[x] {rest}")
                    } else {
                        body.to_string()
                    };
                    let body = body.as_str();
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

/// Visit every text run of `list`, including link text.
fn each_text(list: &[Inline], f: &mut impl FnMut(&str, &TextStyle)) {
    for i in list {
        match i {
            Inline::Text { text, style } => f(text, style),
            Inline::Link { inlines, .. } => each_text(inlines, f),
            _ => {}
        }
    }
}

fn clear_emphasis(list: &mut [Inline], bold: bool, italic: bool) {
    for i in list {
        match i {
            Inline::Text { style, .. } => {
                if bold {
                    style.bold = false;
                }
                if italic {
                    style.italic = false;
                }
            }
            Inline::Link { inlines, .. } => clear_emphasis(inlines, bold, italic),
            _ => {}
        }
    }
}

/// A heading is already emphasised: drop bold or italic that covers all of
/// its text (Word headings are often bold runs), keep partial emphasis.
fn plain_heading(inlines: &[Inline]) -> Vec<Inline> {
    let (mut any, mut bold, mut italic) = (false, true, true);
    each_text(inlines, &mut |text, style| {
        if !text.trim().is_empty() {
            any = true;
            bold &= style.bold;
            italic &= style.italic;
        }
    });
    let mut out = inlines.to_vec();
    if any && (bold || italic) {
        clear_emphasis(&mut out, bold, italic);
    }
    out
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

    fn run(text: &str, bold: bool, italic: bool) -> Inline {
        Inline::Text {
            text: text.into(),
            style: TextStyle {
                bold,
                italic,
                ..TextStyle::default()
            },
        }
    }

    fn heading_md(inlines: Vec<Inline>) -> String {
        let doc = Doc {
            blocks: vec![Block::Heading { level: 2, inlines }],
            ..Doc::default()
        };
        String::from_utf8(encode(&ctx(), &doc).unwrap()).unwrap()
    }

    #[test]
    fn whole_heading_emphasis_is_dropped() {
        let out = heading_md(vec![run("Title", true, false)]);
        assert_eq!(out.trim(), "## Title");
        let out = heading_md(vec![run("Big ", true, true), run("idea", true, true)]);
        assert_eq!(out.trim(), "## Big idea");
        // Whitespace-only runs do not count.
        let out = heading_md(vec![run("Title", true, false), run(" ", false, false)]);
        assert_eq!(out.trim(), "## Title");
    }

    #[test]
    fn partial_heading_emphasis_is_kept() {
        let out = heading_md(vec![run("A ", false, false), run("bold", true, false)]);
        assert_eq!(out.trim(), "## A **bold**");
        // All bold, partly italic: bold goes, italic stays.
        let out = heading_md(vec![run("Mostly ", true, false), run("this", true, true)]);
        assert_eq!(out.trim(), "## Mostly *this*");
        // Bold paragraphs are untouched.
        let doc = Doc {
            blocks: vec![Block::Para {
                style: Default::default(),
                inlines: vec![run("Body", true, false)],
            }],
            ..Doc::default()
        };
        let out = String::from_utf8(encode(&ctx(), &doc).unwrap()).unwrap();
        assert_eq!(out.trim(), "**Body**");
    }

    #[test]
    fn docx_bold_heading_converts_without_markers() {
        let doc = Doc {
            blocks: vec![
                Block::Heading {
                    level: 2,
                    inlines: vec![run("Quarterly report", true, false)],
                },
                Block::Heading {
                    level: 3,
                    inlines: vec![run("Plain and ", false, false), run("loud", true, false)],
                },
            ],
            ..Doc::default()
        };
        let c = ctx();
        let docx = crate::docx::write::encode(&c, &doc).unwrap();
        let back = crate::docx::read::decode(&c, &Bytes::from(docx)).unwrap();
        let out = String::from_utf8(encode(&c, &back).unwrap()).unwrap();
        assert!(out.contains("## Quarterly report\n"), "{out}");
        assert!(out.contains("### Plain and **loud**"), "{out}");
        // A heading with no text at all still encodes.
        assert!(heading_md(Vec::new()).starts_with("##"));
    }

    fn md(text: &str) -> Doc {
        decode(&ctx(), &Bytes::from(text.to_string())).unwrap()
    }

    fn texts(list: &[Inline]) -> String {
        let mut s = String::new();
        for i in list {
            match i {
                Inline::Text { text, .. } => s.push_str(text),
                Inline::Link { inlines, .. } => s.push_str(&texts(inlines)),
                _ => {}
            }
        }
        s
    }

    fn para(b: &Block) -> &[Inline] {
        match b {
            Block::Para { inlines, .. } => inlines,
            other => panic!("not a paragraph: {other:?}"),
        }
    }

    #[test]
    fn markdown_is_flagged_for_readme_printing() {
        assert_eq!(md("x").flavor, Flavor::Markdown);
    }

    #[test]
    fn task_lists_show_checkboxes_and_read_back() {
        let d = md("- [x] done\n- [ ] open\n");
        let Block::List { items, style, .. } = &d.blocks[0] else {
            panic!("{:?}", d.blocks)
        };
        assert_eq!(style.bullet, "\u{200B}", "bullets give way to checkboxes");
        assert_eq!(texts(para(&items[0][0])), format!("{TASK_DONE}done"));
        assert_eq!(texts(para(&items[1][0])), format!("{TASK_OPEN}open"));
        let back = String::from_utf8(encode(&ctx(), &d).unwrap()).unwrap();
        assert!(
            back.contains("- [x] done") && back.contains("- [ ] open"),
            "{back}"
        );
        // A list with one task keeps its bullets.
        let d = md("- [x] done\n- plain\n");
        let Block::List { style, .. } = &d.blocks[0] else {
            panic!()
        };
        assert!(style.bullet.is_empty());
    }

    #[test]
    fn ordered_lists_keep_their_start() {
        let d = md("7. seven\n8. eight\n");
        assert!(matches!(
            d.blocks[0],
            Block::List {
                ordered: true,
                start: 7,
                ..
            }
        ));
    }

    #[test]
    fn html_blocks_keep_their_content() {
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let text = format!(
            "<details>\n<summary>Click me</summary>\n\nHidden **text**.\n\n</details>\n\n<p align=\"center\">Centred <b>bold</b></p>\n\n<div align=\"center\">\n  <img src=\"{png}\" alt=\"logo\">\n</div>\n"
        );
        let d = md(&text);
        let all = d.plain_text();
        assert!(all.contains("Click me"), "{all}");
        assert!(all.contains("Hidden text."), "{all}");
        assert!(all.contains("Centred bold"), "{all}");
        let centred = d
            .blocks
            .iter()
            .filter(|b| matches!(b, Block::Para { style, .. } if style.align == Align::Center))
            .count();
        assert_eq!(centred, 2, "{:#?}", d.blocks);
        assert_eq!(d.resources.len(), 1);
    }

    #[test]
    fn inline_html_styles_text() {
        let d = md(
            "a <b>bold</b> <kbd>Ctrl</kbd> <a href=\"https://x.org\">site</a><br>next <sup>2</sup>",
        );
        let inl = para(&d.blocks[0]);
        let styled = |want: &str| {
            inl.iter().find_map(|i| match i {
                Inline::Text { text, style } if text == want => Some(style.clone()),
                _ => None,
            })
        };
        assert!(styled("bold").unwrap().bold);
        assert!(styled("Ctrl").unwrap().code);
        assert!(styled("2").unwrap().superscript);
        assert!(inl.iter().any(|i| matches!(i, Inline::LineBreak)));
        assert!(inl.iter().any(
            |i| matches!(i, Inline::Link { url, inlines } if url == "https://x.org" && texts(inlines) == "site")
        ));
    }

    #[test]
    fn unclosed_inline_html_ends_with_its_paragraph() {
        let d = md("<b>never <a href=\"https://x.org\">closed\n\nplain\n");
        let second = para(&d.blocks[1]);
        assert!(
            matches!(&second[0], Inline::Text { style, .. } if !style.bold),
            "{second:?}"
        );
        assert_eq!(d.plain_text(), "never closed\nplain\n");
    }

    #[test]
    fn bare_addresses_become_links() {
        let d = md("See https://example.com/a_(b). Or www.example.org, not foo.bar.");
        let links: Vec<&str> = para(&d.blocks[0])
            .iter()
            .filter_map(|i| match i {
                Inline::Link { url, .. } => Some(url.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            links,
            ["https://example.com/a_(b)", "http://www.example.org"]
        );
        assert_eq!(
            d.plain_text(),
            "See https://example.com/a_(b). Or www.example.org, not foo.bar.\n"
        );
        // Code spans and existing links are left alone.
        let d = md("`https://x.org` [https://y.org](https://z.org)");
        let n = para(&d.blocks[0])
            .iter()
            .filter(|i| matches!(i, Inline::Link { .. }))
            .count();
        assert_eq!(n, 1);
    }

    #[test]
    fn images_that_cannot_be_read_show_their_alt_text() {
        let d = md("![Project logo](docs/logo.png) [![build](https://ci/badge.svg)](https://ci)");
        assert!(d.resources.is_empty());
        let inl = para(&d.blocks[0]);
        assert_eq!(texts(inl), "Project logo build");
        assert!(
            inl.iter()
                .any(|i| matches!(i, Inline::Link { url, .. } if url == "https://ci"))
        );
    }

    #[test]
    fn alerts_get_a_title() {
        let d = md("> [!WARNING]\n> Mind the gap.\n");
        let Block::Quote(inner) = &d.blocks[0] else {
            panic!("{:?}", d.blocks)
        };
        assert_eq!(texts(para(&inner[0])), "Warning");
        assert_eq!(texts(para(&inner[1])), "Mind the gap.");
    }

    #[test]
    fn front_matter_stays_out_of_the_body() {
        let d = md("---\ntitle: Demo\nauthor: Ann\n---\n\n# Heading\n");
        assert_eq!(d.meta.title.as_deref(), Some("Demo"));
        assert_eq!(d.blocks.len(), 1);
        assert!(matches!(d.blocks[0], Block::Heading { level: 1, .. }));
    }

    #[test]
    fn hostile_shapes_stay_within_limits() {
        // Ten thousand columns.
        let row = "|a".repeat(10_000) + "|\n";
        let sep = "|-".repeat(10_000) + "|\n";
        let d = md(&format!("{row}{sep}{row}"));
        let Block::Table(t) = &d.blocks[0] else {
            panic!()
        };
        assert_eq!(t.rows[0].len(), 10_000);
        // A malformed table: rows longer and shorter than the header.
        let d = md("| a | b |\n|---|\n| 1 | 2 | 3 |\n| x\n");
        assert!(!d.blocks.is_empty());
        // One huge line, and a bare address that is all closing brackets.
        let d = md(&"word ".repeat(200_000));
        assert_eq!(d.blocks.len(), 1);
        let d = md(&format!("https://x.org/{}", ")".repeat(200_000)));
        assert!(matches!(&para(&d.blocks[0])[0], Inline::Link { .. }));
        // An unterminated fence keeps its code.
        let d = md("```rust\nfn main() {\n");
        assert!(
            matches!(&d.blocks[0], Block::Code { lang: Some(l), text } if l == "rust" && text.contains("fn main"))
        );
        // Inline HTML that never closes, nested many times.
        let d = md(&"<b><i><a href=\"https://x\">".repeat(5_000));
        assert!(d.blocks.len() <= 1);
        // Deeply nested lists: refused or read, never a panic.
        let nested: String = (0..5_000)
            .map(|i| format!("{}- x\n", "  ".repeat(i)))
            .collect();
        let _ = decode(&ctx(), &Bytes::from(nested));
    }

    #[test]
    fn deep_quotes_are_limited() {
        let md = ">".repeat(10_000) + " x";
        assert!(decode(&ctx(), &Bytes::from(md)).is_err());
    }
}
