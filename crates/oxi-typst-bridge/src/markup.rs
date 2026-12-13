//! `Doc` to Typst markup.
//!
//! # Escaping: the security boundary
//!
//! Document text never appears as Typst markup. Every piece of text, URL,
//! font name, language tag and alt text is emitted as a Typst *string
//! literal* (see [`lit`]), and text is displayed with `#"...";`. Inside a
//! string literal only `\` and `"` are special, and both are escaped, as are
//! control characters, so no character sequence in a document can leave the
//! literal: `#import`, `#read(..)`, `$`, `*`, `_`, `@`, `<`, `` ` ``, `\` and
//! `//` all stay text. Each embedded expression ends with `;`, so a following
//! `.`, `(` or `[` can never extend it into a field access or call.
//!
//! Everything else in the output (function names, numbers, lengths, colours,
//! paths of images) is produced by this module from typed values, never
//! copied from the document.

use crate::fonts::Resolver;
use oxi_core::Ctx;
use oxi_core::ir::{Align, Block, Cell, Color, Doc, DocTable, Field, Inline, ParaStyle, TextStyle};
use std::collections::BTreeSet;
use std::fmt::Write as _;

/// A Typst string literal holding `s`, quotes included.
pub fn lit(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') => {
                let _ = write!(out, "\\u{{{:x}}}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// A length in points.
fn pt(v: f32) -> String {
    let v = if v.is_finite() { v } else { 0.0 };
    let s = format!("{v:.2}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    let s = if s.is_empty() || s == "-" || s == "-0" {
        "0"
    } else {
        s
    };
    format!("{s}pt")
}

/// A length in em, trailing zeros trimmed.
fn em(v: f32) -> String {
    let v = if v.is_finite() {
        v.clamp(0.0, 10.0)
    } else {
        0.0
    };
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    format!("{}em", if s.is_empty() { "0" } else { s })
}

/// Default inter-line gap (Typst `leading`) of body text.
const LEADING: f32 = 0.65;

/// Extra space between body paragraphs that carry no spacing of their own.
const PARA_GAP: f32 = 6.0;

/// The same inside lists, tables, quotes, notes and page furniture.
const PARA_GAP_TIGHT: f32 = 4.0;

/// Leading for a paragraph with CSS / Word line height `lh` (1.0 = single).
fn leading_for(lh: Option<f32>) -> Option<f32> {
    lh.filter(|l| l.is_finite() && *l > 0.0)
        .map(|lh| (0.55 + (lh - 1.0) * 1.15).clamp(0.0, 10.0))
}

/// Block spacing that keeps a full line gap between adjacent paragraphs.
///
/// Each paragraph is its own block, and a block's box runs from the first
/// line's cap height to the last line's baseline. With no spacing, the
/// descenders of one paragraph touch the ascenders of the next, so every
/// gap carries the leading plus the paragraph's own spacing.
fn gap(leading: f32, extra: f32) -> String {
    format!("{} + {}", em(leading), pt(extra.max(0.0)))
}

fn color(c: &Color) -> String {
    let ch = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    if c.a >= 0.999 {
        format!("rgb(\"#{:02x}{:02x}{:02x}\")", ch(c.r), ch(c.g), ch(c.b))
    } else {
        format!(
            "rgb(\"#{:02x}{:02x}{:02x}{:02x}\")",
            ch(c.r),
            ch(c.g),
            ch(c.b),
            ch(c.a)
        )
    }
}

fn is_light(c: &Color) -> bool {
    let y =
        0.2126 * c.r.clamp(0.0, 1.0) + 0.7152 * c.g.clamp(0.0, 1.0) + 0.0722 * c.b.clamp(0.0, 1.0);
    y > 0.85
}

/// Highlight shared by every text run. Paragraph shading is stored this way
/// because `ParaStyle` has no fill field.
fn shared_highlight(inlines: &[Inline]) -> Option<Color> {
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

/// The shading of a paragraph or heading, when all its text shares one.
fn block_fill(b: &Block) -> Option<Color> {
    match b {
        Block::Para { inlines, style } if !inlines.is_empty() && !style.page_break_before => {
            shared_highlight(inlines)
        }
        Block::Heading { inlines, .. } => shared_highlight(inlines),
        _ => None,
    }
}

fn align(a: Align) -> &'static str {
    match a {
        Align::Left | Align::Justify => "left",
        Align::Center => "center",
        Align::Right => "right",
    }
}

/// An image the World serves, with its natural size in points.
#[derive(Debug, Clone)]
pub struct ImageRef {
    /// Virtual path, such as `/res/0.png`.
    pub path: String,
    /// Natural width and height in points.
    pub size: Option<(f32, f32)>,
}

/// Generator state.
pub struct Gen<'a> {
    ctx: &'a Ctx,
    doc: &'a Doc,
    fonts: Resolver<'a>,
    images: &'a [Option<ImageRef>],
    out: String,
    /// Depth inside containers (lists, tables, quotes, notes, page furniture),
    /// where page breaks are not allowed.
    container: u32,
    warned: BTreeSet<&'static str>,
    /// Width of the text area in points.
    text_width: f32,
    /// Dark paragraph fill currently being emitted, so light text stays light.
    behind: Option<Color>,
}

/// Options that change the output.
pub struct Settings {
    /// Leave out title, author, keywords and the date.
    pub strip_metadata: bool,
}

/// URL schemes kept as live links in the PDF.
fn safe_url(url: &str) -> bool {
    let l = url.trim().to_ascii_lowercase();
    ["http://", "https://", "mailto:", "ftp://", "tel:"]
        .iter()
        .any(|p| l.starts_with(p))
}

/// A language tag usable by Typst's `text(lang:)`: two or three ASCII letters.
fn lang_code(tag: &str) -> Option<(String, Option<String>)> {
    let mut parts = tag.split(['-', '_']);
    let lang = parts.next()?.to_ascii_lowercase();
    if !(2..=3).contains(&lang.len()) || !lang.chars().all(|c| c.is_ascii_lowercase()) {
        return None;
    }
    let region = parts
        .next()
        .filter(|r| r.len() == 2 && r.chars().all(|c| c.is_ascii_alphabetic()))
        .map(str::to_ascii_uppercase);
    Some((lang, region))
}

impl<'a> Gen<'a> {
    /// A generator for `doc`. `images[i]` is the served image for resource `i`, if usable.
    pub fn new(
        ctx: &'a Ctx,
        doc: &'a Doc,
        fonts: Resolver<'a>,
        images: &'a [Option<ImageRef>],
    ) -> Self {
        let p = &doc.page;
        let cols = f32::from(p.columns.max(1));
        let text_width =
            ((p.width - p.margin_left - p.margin_right).max(36.0) - 12.0 * (cols - 1.0)) / cols;
        Self {
            ctx,
            doc,
            fonts,
            images,
            out: String::new(),
            container: 0,
            warned: BTreeSet::new(),
            text_width: text_width.max(36.0),
            behind: None,
        }
    }

    fn warn_once(&mut self, code: &'static str, msg: &str) {
        if self.warned.insert(code) {
            self.ctx.warn(code, msg);
        }
    }

    /// The whole document as Typst markup.
    pub fn document(mut self, body_family: &str, mono_family: &str, s: &Settings) -> String {
        let doc = self.doc;
        let mut head = String::new();
        head.push_str("// Generated by Oxibench. All document text is in string literals.\n");
        if s.strip_metadata {
            head.push_str("#set document(date: none)\n");
        } else {
            let m = &doc.meta;
            let mut args = Vec::new();
            if let Some(t) = &m.title {
                args.push(format!("title: {}", lit(t)));
            }
            if let Some(a) = &m.author {
                args.push(format!("author: ({},)", lit(a)));
            }
            if !m.keywords.is_empty() {
                let k: Vec<String> = m.keywords.iter().map(|k| lit(k)).collect();
                args.push(format!("keywords: ({},)", k.join(", ")));
            }
            if !args.is_empty() {
                let _ = writeln!(head, "#set document({})", args.join(", "));
            }
        }
        let body = lit(body_family);
        let mono = lit(mono_family);
        let mut text_args = format!("font: ({body},), size: 11pt");
        if let Some((lang, region)) = doc.meta.language.as_deref().and_then(lang_code) {
            let _ = write!(text_args, ", lang: {}", lit(&lang));
            if let Some(r) = region {
                let _ = write!(text_args, ", region: {}", lit(&r));
            }
        }
        let _ = writeln!(head, "#set text({text_args})");
        // Paragraph blocks set their own spacing; this is the spacing of
        // tables, lists, quotes and code blocks, which default to it.
        let _ = writeln!(
            head,
            "#set par(spacing: {}, leading: {})",
            gap(LEADING, PARA_GAP_TIGHT),
            em(LEADING)
        );
        let _ = writeln!(head, "#set list(spacing: 0.65em, marker: ([•], [◦], [▪]))");
        let _ = writeln!(head, "#set enum(spacing: 0.65em)");
        let _ = writeln!(
            head,
            "#show link: it => underline(text(fill: rgb(\"#0563c1\"), it))"
        );
        let _ = writeln!(head, "#show raw: set text(font: ({mono},), size: 9.5pt)");
        let _ = writeln!(head, "#show heading: set block(above: 14pt, below: 7pt)");
        let _ = writeln!(head, "#set table(stroke: 0.5pt + luma(110), inset: 4pt)");
        let _ = writeln!(
            head,
            "#set footnote.entry(separator: line(length: 30%, stroke: 0.5pt))"
        );

        // Page setup with header and footer.
        let p = &doc.page;
        let mut page = format!(
            "#set page(width: {}, height: {}, margin: (top: {}, right: {}, bottom: {}, left: {}), columns: {}",
            pt(p.width.max(36.0)),
            pt(p.height.max(36.0)),
            pt(p.margin_top.max(0.0)),
            pt(p.margin_right.max(0.0)),
            pt(p.margin_bottom.max(0.0)),
            pt(p.margin_left.max(0.0)),
            p.columns.clamp(1, 16)
        );
        for (name, blocks) in [("header", &doc.header), ("footer", &doc.footer)] {
            if blocks.is_empty() {
                continue;
            }
            self.container += 1;
            self.out.clear();
            self.blocks(blocks);
            self.container -= 1;
            let content = std::mem::take(&mut self.out);
            let _ = write!(page, ", {name}: [{content}]");
        }
        page.push_str(")\n");
        head.push_str(&page);

        self.out.clear();
        self.blocks(&doc.blocks);
        head.push('\n');
        head.push_str(&self.out);
        head.push('\n');
        head
    }

    fn sep(&mut self) {
        if !self.out.is_empty() && !self.out.ends_with("\n\n") {
            self.out.push_str("\n\n");
        }
    }

    fn blocks(&mut self, blocks: &[Block]) {
        let mut i = 0;
        while let Some(b) = blocks.get(i) {
            // Consecutive paragraphs and headings shaded with the same colour
            // (an HTML banner or callout, a shaded Word paragraph run) share
            // one filled box instead of one stripe each.
            let run = block_fill(b).filter(|f| self.behind != Some(*f)).map(|f| {
                let n = blocks
                    .get(i..)
                    .unwrap_or_default()
                    .iter()
                    .take_while(|x| block_fill(x) == Some(f))
                    .count();
                (f, n)
            });
            match run {
                Some((f, n)) if n >= 2 => {
                    let group = blocks.get(i..i + n).unwrap_or_default();
                    self.fill_group(f, group);
                    i += n;
                }
                _ => {
                    self.block(b);
                    i += 1;
                }
            }
        }
    }

    /// One filled box around `group`, every block of which is shaded `fill`.
    fn fill_group(&mut self, fill: Color, group: &[Block]) {
        self.sep();
        let g = gap(
            LEADING,
            if self.container == 0 {
                PARA_GAP
            } else {
                PARA_GAP_TIGHT
            },
        );
        let _ = write!(
            self.out,
            "#block(fill: {}, inset: 8pt, width: 100%, above: {g}, below: {g}",
            color(&fill)
        );
        if matches!(group.last(), Some(Block::Heading { .. })) {
            self.out.push_str(", sticky: true");
        }
        self.out.push_str(")[");
        let saved_behind = self.behind.replace(fill);
        self.container += 1;
        let saved = std::mem::take(&mut self.out);
        for b in group {
            self.block(b);
        }
        let content = std::mem::replace(&mut self.out, saved);
        self.container -= 1;
        self.behind = saved_behind;
        self.out.push_str(&content);
        self.out.push(']');
    }

    fn block(&mut self, b: &Block) {
        self.sep();
        match b {
            Block::Para { style, inlines } => self.para(style, inlines),
            Block::Heading { level, inlines } => {
                // A shaded heading (an HTML banner) is drawn on its fill, and
                // its light text stays light there.
                let fill = shared_highlight(inlines).filter(|f| self.behind != Some(*f));
                let saved = self.behind;
                if let Some(f) = fill {
                    let _ = write!(
                        self.out,
                        "#block(fill: {}, inset: 8pt, width: 100%, above: 14pt, below: 7pt, sticky: true)[",
                        color(&f)
                    );
                    self.behind = Some(f);
                }
                let _ = write!(self.out, "#heading(level: {})[", (*level).clamp(1, 6));
                self.inlines(inlines);
                self.out.push(']');
                if fill.is_some() {
                    self.out.push(']');
                }
                self.behind = saved;
            }
            Block::List {
                ordered,
                start,
                items,
            } => {
                if *ordered {
                    let _ = write!(
                        self.out,
                        "#enum(tight: false, spacing: 0.65em, start: {}",
                        *start
                    );
                } else {
                    self.out.push_str("#list(tight: false, spacing: 0.65em");
                }
                self.container += 1;
                for item in items {
                    self.out
                        .push_str(", [#set par(spacing: 0.65em, leading: 0.65em);");
                    let saved = std::mem::take(&mut self.out);
                    self.blocks(item);
                    let inner = std::mem::replace(&mut self.out, saved);
                    self.out.push_str(&inner);
                    self.out.push(']');
                }
                self.container -= 1;
                self.out.push(')');
            }
            Block::Table(t) => self.table(t),
            Block::Code { lang, text } => {
                self.out
                    .push_str("#block(fill: luma(244), inset: 6pt, radius: 2pt, width: 100%)[#raw(block: true, ");
                if let Some(l) = lang.as_deref().filter(|l| {
                    !l.is_empty()
                        && l.len() <= 32
                        && l.chars()
                            .all(|c| c.is_ascii_alphanumeric() || "+#-_.".contains(c))
                }) {
                    let _ = write!(self.out, "lang: {}, ", lit(l));
                }
                self.out.push_str(&lit(text));
                self.out.push_str(")]");
            }
            Block::Quote(inner) => {
                self.out.push_str("#quote(block: true)[");
                self.container += 1;
                let saved = std::mem::take(&mut self.out);
                self.blocks(inner);
                let content = std::mem::replace(&mut self.out, saved);
                self.container -= 1;
                self.out.push_str(&content);
                self.out.push(']');
            }
            Block::Rule => self.out.push_str(
                "#block(above: 6pt, below: 6pt)[#line(length: 100%, stroke: 0.5pt + luma(128))]",
            ),
            Block::PageBreak => {
                if self.container == 0 {
                    self.out.push_str("#pagebreak()");
                } else {
                    self.warn_once(
                        "W-OFFICE-PAGE-BREAK",
                        "page breaks inside lists, tables, quotes or notes were dropped",
                    );
                }
            }
        }
    }

    fn para(&mut self, style: &ParaStyle, inlines: &[Inline]) {
        if style.page_break_before && self.container == 0 {
            self.out.push_str("#pagebreak(weak: true)\n\n");
        }
        let before = style.space_before.max(0.0);
        let after = style.space_after.max(0.0);
        let leading = leading_for(style.line_height);
        if inlines.is_empty() {
            // An empty paragraph is a spacer: the gaps around it already
            // hold a line's leading, so it only adds a cap height.
            let _ = write!(
                self.out,
                "#block(width: 100%, above: {}, below: {}, height: 0.7em)[]",
                pt(before),
                pt(after)
            );
            return;
        }
        let lead = leading.unwrap_or(LEADING);
        let (above, below) = if before == 0.0 && after == 0.0 {
            let extra = if self.container == 0 {
                PARA_GAP
            } else {
                PARA_GAP_TIGHT
            };
            (gap(lead, extra), gap(lead, extra))
        } else {
            (gap(lead, before), gap(lead, after))
        };
        let _ = write!(
            self.out,
            "#block(width: 100%, above: {above}, below: {below}"
        );
        if style.keep_with_next {
            self.out.push_str(", sticky: true");
        }
        self.out.push_str(")[");
        let mut par = Vec::new();
        if style.align == Align::Justify {
            par.push("justify: true".to_string());
        }
        if style.indent_first > 0.0 {
            par.push(format!(
                "first-line-indent: (amount: {}, all: true)",
                pt(style.indent_first)
            ));
        } else if style.indent_first < 0.0 {
            par.push(format!("hanging-indent: {}", pt(-style.indent_first)));
        }
        if let Some(leading) = leading {
            // Typst leading is the gap between lines; single spacing is about 0.55em here.
            par.push(format!("leading: {leading:.3}em"));
        }
        if !par.is_empty() {
            let _ = writeln!(self.out, "#set par({})", par.join(", "));
        }
        if style.align != Align::Left {
            let _ = writeln!(self.out, "#set align({})", align(style.align));
        }
        // A hanging first line starts left of the paragraph's left indent.
        let left = (style.indent_left + style.indent_first.min(0.0)).max(0.0);
        let right = style.indent_right.max(0.0);
        let padded = left > 0.0 || right > 0.0;
        if padded {
            let _ = write!(self.out, "#pad(left: {}, right: {})[", pt(left), pt(right));
        }
        // Inside a shaded group the fill is already drawn.
        let fill = shared_highlight(inlines).filter(|f| self.behind != Some(*f));
        let saved = self.behind;
        if let Some(f) = fill {
            let _ = write!(
                self.out,
                "#block(fill: {}, inset: 8pt, width: 100%)[",
                color(&f)
            );
            self.behind = Some(f);
        }
        // Typst lays out text alone in a block without making a paragraph,
        // so `first-line-indent` and `hanging-indent` apply only inside an
        // explicit `par`.
        let indented = style.indent_first != 0.0;
        if indented {
            self.out.push_str("#par[");
        }
        self.inlines(inlines);
        if indented {
            self.out.push(']');
        }
        if fill.is_some() {
            self.out.push(']');
        }
        self.behind = saved;
        if padded {
            self.out.push(']');
        }
        self.out.push(']');
    }

    fn inlines(&mut self, list: &[Inline]) {
        for i in list {
            self.inline(i);
        }
    }

    fn inline(&mut self, i: &Inline) {
        match i {
            Inline::Text { text, style } => {
                if !text.is_empty() {
                    self.run(text, style);
                }
            }
            Inline::Link { url, inlines } => {
                if safe_url(url) {
                    let _ = write!(self.out, "#link({})[", lit(url.trim()));
                    self.inlines(inlines);
                    self.out.push(']');
                } else {
                    self.inlines(inlines);
                }
            }
            Inline::Image {
                resource,
                alt,
                width,
                height,
            } => self.image(*resource, alt, *width, *height),
            Inline::Footnote(blocks) if matches!(blocks.as_slice(), [Block::Para { .. }]) => {
                self.out.push_str("#footnote[");
                if let Some(Block::Para { inlines, .. }) = blocks.first() {
                    self.container += 1;
                    self.inlines(inlines);
                    self.container -= 1;
                }
                self.out.push(']');
            }
            Inline::Footnote(blocks) => {
                self.out.push_str("#footnote[");
                self.container += 1;
                let saved = std::mem::take(&mut self.out);
                self.blocks(blocks);
                let content = std::mem::replace(&mut self.out, saved);
                self.container -= 1;
                self.out.push_str(&content);
                self.out.push(']');
            }
            Inline::LineBreak => self.out.push_str("#linebreak();"),
            Inline::Field(Field::PageNumber) => {
                self.out.push_str("#context counter(page).display();")
            }
            Inline::Field(Field::PageCount) => self
                .out
                .push_str("#context str(counter(page).final().first());"),
        }
    }

    /// One text run: the text as a string literal, wrapped in style functions.
    fn run(&mut self, text: &str, s: &TextStyle) {
        // Typst shapes U+0009 to nothing, which glues "Name\tPage" together.
        // The IR has no tab stops; a half-inch gap stands in for one.
        let mut body = text
            .split('\t')
            .map(|part| {
                if part.is_empty() {
                    String::new()
                } else {
                    format!("#{};", lit(part))
                }
            })
            .collect::<Vec<_>>()
            .join("#h(36pt);");
        if s.superscript {
            body = format!("#super[{body}]");
        } else if s.subscript {
            body = format!("#sub[{body}]");
        }
        if s.small_caps {
            body = format!("#smallcaps[{body}]");
        }
        if s.underline {
            body = format!("#underline[{body}]");
        }
        if s.strike {
            body = format!("#strike[{body}]");
        }
        let para_fill = self.behind.is_some() && s.highlight == self.behind;
        if let Some(h) = &s.highlight
            && !para_fill
        {
            body = format!("#highlight(fill: {})[{body}]", color(h));
        }
        let mut args = Vec::new();
        if s.bold {
            args.push("weight: \"bold\"".to_string());
        }
        if s.italic {
            args.push("style: \"italic\"".to_string());
        }
        let family = if s.code {
            Some(self.fonts_mono())
        } else {
            s.font.as_deref().map(|f| self.fonts.resolve(self.ctx, f))
        };
        if let Some(f) = family {
            args.push(format!("font: ({},)", lit(&f)));
        }
        if let Some(sz) = s.size.filter(|v| v.is_finite() && *v > 0.0) {
            args.push(format!("size: {}", pt(sz.min(1000.0))));
        }
        if let Some(c) = &s.color {
            let behind = s.highlight.as_ref().or(self.behind.as_ref());
            let ink = if is_light(c) && !behind.is_some_and(|b| !is_light(b)) {
                self.warn_once(
                    "W-OFFICE-LIGHT-TEXT",
                    "light text with no dark background was darkened so it stays readable",
                );
                Color::rgba8(0x11, 0x11, 0x11, 255)
            } else {
                *c
            };
            args.push(format!("fill: {}", color(&ink)));
        }
        if !args.is_empty() {
            body = format!("#text({})[{body}]", args.join(", "));
        }
        self.out.push_str(&body);
    }

    fn fonts_mono(&mut self) -> String {
        self.fonts.mono()
    }

    fn image(&mut self, resource: usize, alt: &str, width: Option<f32>, height: Option<f32>) {
        let Some(Some(img)) = self.images.get(resource) else {
            return;
        };
        let (nw, nh) = img.size.unwrap_or((150.0, 100.0));
        let ok = |v: Option<f32>| v.filter(|x| x.is_finite() && *x > 0.0);
        let (mut w, mut h) = match (ok(width), ok(height)) {
            (Some(w), Some(h)) => (w, h),
            (Some(w), None) => (w, w * nh / nw.max(0.01)),
            (None, Some(h)) => (h * nw / nh.max(0.01), h),
            (None, None) => (nw, nh),
        };
        if w > self.text_width {
            h *= self.text_width / w;
            w = self.text_width;
        }
        let w = w.clamp(1.0, self.text_width);
        let _ = write!(
            self.out,
            "#box(baseline: 0pt)[#image({}, width: {}, height: {}, fit: \"contain\"",
            lit(&img.path),
            pt(w),
            pt(h.max(1.0))
        );
        if !alt.is_empty() {
            let _ = write!(self.out, ", alt: {}", lit(alt));
        }
        self.out.push_str(")]");
    }

    fn table(&mut self, t: &DocTable) {
        let nrows = t.rows.len();
        if nrows == 0 {
            return;
        }
        // Grid occupancy: covered[col] = rows still covered by a span from above.
        let mut ncols = 0usize;
        {
            let mut covered: Vec<u32> = Vec::new();
            for row in &t.rows {
                let mut col = 0usize;
                for c in row {
                    while covered.get(col).is_some_and(|n| *n > 0) {
                        col += 1;
                    }
                    let span = c.col_span.max(1) as usize;
                    for k in col..col + span {
                        if covered.len() <= k {
                            covered.resize(k + 1, 0);
                        }
                        if let Some(v) = covered.get_mut(k) {
                            *v = c.row_span.max(1);
                        }
                    }
                    col += span;
                }
                ncols = ncols.max(col).max(covered.len());
                for v in &mut covered {
                    *v = v.saturating_sub(1);
                }
            }
        }
        let ncols = ncols.clamp(1, 1000);
        let total: f32 = t.widths.iter().take(ncols).filter(|w| **w > 0.0).sum();
        let cols: Vec<String> = (0..ncols)
            .map(|i| match t.widths.get(i).copied().filter(|w| *w > 0.0) {
                Some(w) if total <= self.text_width + 0.5 => pt(w),
                Some(w) => format!("{:.3}fr", w / total.max(0.01)),
                None => "1fr".to_string(),
            })
            .collect();
        let _ = write!(self.out, "#table(columns: ({},)", cols.join(", "));
        self.container += 1;
        let header = t.header_rows.min(nrows);
        let mut covered: Vec<u32> = vec![0; ncols];
        for (r, row) in t.rows.iter().enumerate() {
            if r == 0 && header > 0 {
                self.out.push_str(", table.header(repeat: true");
            }
            let limit = if r < header { header } else { nrows };
            let mut col = 0usize;
            let mut cells = row.iter();
            loop {
                while covered.get(col).is_some_and(|n| *n > 0) {
                    col += 1;
                }
                if col >= ncols {
                    break;
                }
                match cells.next() {
                    Some(c) => {
                        let span = (c.col_span.max(1) as usize).min(ncols - col);
                        let rows_left = u32::try_from(limit - r).unwrap_or(1).max(1);
                        let rspan = c.row_span.clamp(1, rows_left);
                        self.cell(c, span, rspan);
                        for k in col..col + span {
                            if let Some(v) = covered.get_mut(k) {
                                *v = rspan;
                            }
                        }
                        col += span;
                    }
                    None => {
                        // Pad a short row so later rows keep their columns.
                        self.out.push_str(", []");
                        if let Some(v) = covered.get_mut(col) {
                            *v = 1;
                        }
                        col += 1;
                    }
                }
            }
            if cells.next().is_some() {
                self.warn_once(
                    "W-OFFICE-TABLE-SHAPE",
                    "a table row had more cells than columns; the extra cells were dropped",
                );
            }
            for v in &mut covered {
                *v = v.saturating_sub(1);
            }
            if header > 0 && r + 1 == header {
                self.out.push(')');
            }
        }
        self.container -= 1;
        self.out.push(')');
    }

    fn cell(&mut self, c: &Cell, colspan: usize, rowspan: u32) {
        self.out.push_str(", table.cell(");
        let mut args = Vec::new();
        if colspan > 1 {
            args.push(format!("colspan: {colspan}"));
        }
        if rowspan > 1 {
            args.push(format!("rowspan: {rowspan}"));
        }
        if let Some(f) = &c.fill {
            args.push(format!("fill: {}", color(f)));
        }
        if c.align != Align::Left {
            args.push(format!("align: {}", align(c.align)));
        }
        self.out.push_str(&args.join(", "));
        self.out.push_str(")[");
        let saved = std::mem::take(&mut self.out);
        let saved_behind = self.behind;
        if c.fill.is_some() {
            self.behind = c.fill;
        }
        self.blocks(&c.blocks);
        self.behind = saved_behind;
        let content = std::mem::replace(&mut self.out, saved);
        self.out.push_str(&content);
        self.out.push(']');
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn literals_escape_everything_special() {
        assert_eq!(lit(r#"a"b\c"#), r#""a\"b\\c""#);
        assert_eq!(lit("x\ny\u{0}"), "\"x\\ny\\u{0}\"");
        assert_eq!(lit("#import \"x\""), "\"#import \\\"x\\\"\"");
    }

    #[test]
    fn lengths_and_colours() {
        assert_eq!(pt(12.0), "12pt");
        assert_eq!(pt(0.25), "0.25pt");
        assert_eq!(pt(f32::NAN), "0pt");
        assert_eq!(color(&Color::rgba8(255, 0, 16, 255)), "rgb(\"#ff0010\")");
    }

    #[test]
    fn languages_and_urls() {
        assert_eq!(lang_code("en-GB"), Some(("en".into(), Some("GB".into()))));
        assert_eq!(lang_code("\"); #read(\"x"), None);
        assert!(safe_url("https://example.com"));
        assert!(!safe_url("javascript:alert(1)"));
    }
}
