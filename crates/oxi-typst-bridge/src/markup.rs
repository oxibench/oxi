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
use oxi_core::ir::{
    Align, Block, Border, BorderStyle, Cell, Color, Doc, DocTable, Field, Flavor, Inline, Insets,
    ListStyle, NumberFormat, PageSetup, ParaStyle, TabAlign, TabLeader, TabStop, TableBorders,
    TextStyle, VAlign,
};
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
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

/// `n` in a list number format.
fn format_number(n: u32, f: NumberFormat) -> String {
    fn letters(n: u32, upper: bool) -> String {
        let n = n.max(1) - 1;
        let base = if upper { b'A' } else { b'a' };
        let ch = char::from(base + (n % 26) as u8);
        // 27 is `aa`, 53 is `aaa`, as Word counts.
        let reps = (n / 26 + 1).min(16) as usize;
        std::iter::repeat_n(ch, reps).collect()
    }
    fn roman(n: u32, upper: bool) -> String {
        if n == 0 || n >= 4000 {
            return n.to_string();
        }
        const TABLE: [(u32, &str); 13] = [
            (1000, "m"),
            (900, "cm"),
            (500, "d"),
            (400, "cd"),
            (100, "c"),
            (90, "xc"),
            (50, "l"),
            (40, "xl"),
            (10, "x"),
            (9, "ix"),
            (5, "v"),
            (4, "iv"),
            (1, "i"),
        ];
        let mut n = n;
        let mut out = String::new();
        for (v, s) in TABLE {
            while n >= v {
                out.push_str(s);
                n -= v;
            }
        }
        if upper { out.to_uppercase() } else { out }
    }
    match f {
        NumberFormat::Decimal => n.to_string(),
        NumberFormat::DecimalZero if n < 10 => format!("0{n}"),
        NumberFormat::DecimalZero => n.to_string(),
        NumberFormat::LowerRoman => roman(n, false),
        NumberFormat::UpperRoman => roman(n, true),
        NumberFormat::LowerLetter => letters(n, false),
        NumberFormat::UpperLetter => letters(n, true),
        NumberFormat::None => String::new(),
    }
}

/// The label of item number `n` of a list at nesting `depth` (1-based)
/// with `style`, inside list items `path` (outermost first).
fn list_label(style: &ListStyle, depth: usize, n: u32, path: &[(NumberFormat, u32)]) -> String {
    let default = format!("%{depth}.");
    let template = if style.label.is_empty() {
        default.as_str()
    } else {
        style.label.as_str()
    };
    let mut out = String::new();
    let mut chars = template.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.peek().copied() {
            Some('%') => {
                chars.next();
                out.push('%');
            }
            Some(d) if d.is_ascii_digit() && d != '0' => {
                chars.next();
                let level = d.to_digit(10).map_or(0, |v| v as usize);
                if level == depth {
                    out.push_str(&format_number(n, style.format));
                } else if let Some((f, v)) = level.checked_sub(1).and_then(|i| path.get(i)) {
                    out.push_str(&format_number(*v, *f));
                }
            }
            _ => out.push('%'),
        }
        if out.len() > 256 {
            break;
        }
    }
    out
}

/// Small capitals drawn from capitals: lowercase letters become capitals at
/// 80% size, so the effect does not depend on the font having small caps.
fn small_caps(text: &str) -> String {
    let mut out = String::new();
    let mut run = String::new();
    let mut lower = false;
    let flush = |out: &mut String, run: &mut String, lower: bool| {
        if run.is_empty() {
            return;
        }
        if lower {
            let _ = write!(out, "#text(size: 0.8em)[#{};]", lit(&run.to_uppercase()));
        } else {
            let _ = write!(out, "#{};", lit(run));
        }
        run.clear();
    };
    for c in text.chars() {
        let l = c.is_lowercase();
        if l != lower {
            flush(&mut out, &mut run, lower);
            lower = l;
        }
        run.push(c);
    }
    flush(&mut out, &mut run, lower);
    out
}

/// A Typst stroke for `b`.
fn stroke(b: &Border) -> String {
    if !b.is_visible() {
        return "none".to_string();
    }
    let paint = b.color.as_ref().map_or_else(|| "black".to_string(), color);
    let width = pt(b.width.min(12.0));
    // Typst has no double line; a double border is drawn as one line of the
    // combined weight.
    let dash = match b.style {
        BorderStyle::Solid | BorderStyle::Double => {
            return format!("{width} + {paint}");
        }
        BorderStyle::Dashed => "dashed",
        BorderStyle::Dotted => "dotted",
        BorderStyle::DashDot => "dash-dotted",
    };
    format!("(paint: {paint}, thickness: {width}, dash: \"{dash}\")")
}

/// The renderer's default table grid as borders.
fn default_grid() -> TableBorders {
    let line = Border {
        width: 0.5,
        color: Some(Color::rgba8(110, 110, 110, 255)),
        style: BorderStyle::Solid,
    };
    TableBorders {
        top: line,
        right: line,
        bottom: line,
        left: line,
        inside_h: line,
        inside_v: line,
    }
}

/// Typst tab-stop tuples `(position in pt, alignment, leader)`.
fn tab_stops(tabs: &[TabStop]) -> String {
    let mut out = String::from("(");
    for t in tabs.iter().take(64) {
        let a = match t.align {
            TabAlign::Left => "l",
            TabAlign::Center => "c",
            TabAlign::Right => "r",
            TabAlign::Decimal => "d",
        };
        let pos = if t.pos.is_finite() {
            t.pos.clamp(0.0, 10_000.0)
        } else {
            0.0
        };
        let _ = write!(out, "({pos:.2}, \"{a}\", \"{}\"), ", leader_key(t.leader));
    }
    out.push(')');
    out
}

fn leader_key(l: TabLeader) -> &'static str {
    match l {
        TabLeader::None => "",
        TabLeader::Dot => ".",
        TabLeader::Hyphen => "-",
        TabLeader::Underscore => "_",
        TabLeader::MiddleDot => "m",
    }
}

/// Helpers the generated markup calls. `oxi-tab` moves to the next tab stop
/// after the current position, measured from the left page margin `ml`
/// within a column `pitch` points wide; stops are tuples from `tab_stops`.
/// Right, centre and decimal stops take the rest of the line, which puts
/// their text against the right margin, as tables of contents need; when
/// nothing follows the tab (`last`), the gap ends at the stop itself.
const HELPERS: &str = r#"#let oxi-leader(k) = if k == "." { repeat(gap: 0.12em)[.] } else if k == "-" { repeat[-] } else if k == "_" { repeat[\_] } else if k == "m" { repeat(gap: 0.12em)[·] } else { none }
#let oxi-tab(stops, ml, pitch, last) = context {
  let rx = (here().position().x - ml) / 1pt
  rx = rx - calc.floor(rx / pitch) * pitch
  let s = none
  for st in stops {
    if s == none and st.at(0) > rx + 0.5 { s = st }
  }
  if s == none {
    h(((calc.floor(rx / 36) + 1) * 36 - rx) * 1pt)
  } else if s.at(1) == "l" or last {
    box(width: (s.at(0) - rx) * 1pt, oxi-leader(s.at(2)))
  } else {
    box(width: 1fr, oxi-leader(s.at(2)))
  }
}
"#;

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
    /// Page setup of the current section.
    page: PageSetup,
    /// Number format and number of each enclosing list item, outermost first.
    list_path: Vec<(NumberFormat, u32)>,
    /// Depth inside table cells, where positions are not page-relative.
    in_cell: u32,
    /// Tab stops of the paragraph being emitted.
    tabs: Vec<TabStop>,
    /// Tabs emitted so far in that paragraph.
    tab_index: usize,
    /// Index of the paragraph's last tab when no text follows it.
    trailing_tab: Option<usize>,
    /// Label of each body heading, keyed by the heading's address.
    anchors: HashMap<usize, String>,
    /// Every label in `anchors`: the targets of `#name` links.
    labels: BTreeSet<String>,
    /// The cell being emitted is in a header row.
    head_cell: bool,
}

/// GitHub's anchor of a heading: lower case, spaces as `-`, punctuation
/// dropped. `None` unless it is a plain ASCII Typst label.
fn slug(inlines: &[Inline]) -> Option<String> {
    fn text(list: &[Inline], out: &mut String) {
        for i in list {
            match i {
                Inline::Text { text: t, .. } => out.push_str(t),
                Inline::Link { inlines, .. } => text(inlines, out),
                _ => {}
            }
            if out.len() > 512 {
                return;
            }
        }
    }
    let mut raw = String::new();
    text(inlines, &mut raw);
    let mut s = String::new();
    for c in raw.trim().chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
            s.push(c);
        } else if c == ' ' {
            s.push('-');
        } else if c.is_alphanumeric() {
            return None;
        }
    }
    (!s.is_empty() && s.len() <= 200).then_some(s)
}

/// Targets of in-document links (`#name`), lower case.
fn link_targets(blocks: &[Block], out: &mut BTreeSet<String>, depth: u32) {
    fn inl(list: &[Inline], out: &mut BTreeSet<String>, depth: u32) {
        for i in list {
            match i {
                Inline::Link { url, inlines } => {
                    if let Some(t) = url.trim().strip_prefix('#') {
                        out.insert(t.to_ascii_lowercase());
                    }
                    inl(inlines, out, depth);
                }
                Inline::Footnote(b) => link_targets(b, out, depth + 1),
                _ => {}
            }
        }
    }
    if depth > 64 {
        return;
    }
    for b in blocks {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                inl(inlines, out, depth);
            }
            Block::List { items, .. } => {
                for item in items {
                    link_targets(item, out, depth + 1);
                }
            }
            Block::Quote(inner) => link_targets(inner, out, depth + 1),
            Block::Table(t) => {
                for c in t.rows.iter().flatten() {
                    link_targets(&c.blocks, out, depth + 1);
                }
            }
            _ => {}
        }
    }
}

/// Makes heading names unique as GitHub does: `name`, `name-1`, ... Each
/// base remembers its next suffix, so many equal headings cost linear time.
#[derive(Default)]
struct Slugger {
    used: HashSet<String>,
    next: HashMap<String, u32>,
}

impl Slugger {
    /// The unique name for `base`, or `None` after too many tries.
    fn unique(&mut self, base: String) -> Option<String> {
        let mut n = self.next.get(&base).copied().unwrap_or(0);
        let mut name = if n == 0 {
            base.clone()
        } else {
            format!("{base}-{n}")
        };
        let mut tries = 0u32;
        while self.used.contains(&name) {
            tries += 1;
            if tries > 10_000 {
                return None;
            }
            n = n.saturating_add(1);
            name = format!("{base}-{n}");
        }
        self.next.insert(base, n.saturating_add(1));
        self.used.insert(name.clone());
        Some(name)
    }
}

/// Names for the headings in `blocks` (lists, quotes and cells included),
/// made unique as GitHub does (`name`, `name-1`, ...). Only headings that a
/// link targets get a label in `anchors`.
fn collect_anchors(
    blocks: &[Block],
    targets: &BTreeSet<String>,
    anchors: &mut HashMap<usize, String>,
    labels: &mut Slugger,
    depth: u32,
) {
    if depth > 64 {
        return;
    }
    for b in blocks {
        match b {
            Block::Heading { inlines, .. } => {
                if let Some(base) = slug(inlines)
                    && let Some(name) = labels.unique(base)
                    && targets.contains(&name)
                {
                    anchors.insert(std::ptr::from_ref(b) as usize, name);
                }
            }
            Block::List { items, .. } => {
                for item in items {
                    collect_anchors(item, targets, anchors, labels, depth + 1);
                }
            }
            Block::Quote(inner) => collect_anchors(inner, targets, anchors, labels, depth + 1),
            Block::Table(t) => {
                for c in t.rows.iter().flatten() {
                    collect_anchors(&c.blocks, targets, anchors, labels, depth + 1);
                }
            }
            _ => {}
        }
    }
}

/// Longest run of characters without a break opportunity before a
/// zero-width space is inserted, so a long word or URL wraps instead of
/// running off the page.
const MAX_UNBROKEN: usize = 64;

/// `text` with zero-width spaces in words longer than [`MAX_UNBROKEN`]
/// characters that have nowhere to break.
fn soft_breaks(text: &str) -> Cow<'_, str> {
    if text.len() <= MAX_UNBROKEN {
        return Cow::Borrowed(text);
    }
    let mut run = 0usize;
    let mut out: Option<String> = None;
    for (i, c) in text.char_indices() {
        if c.is_whitespace() || "/-?&=_.,;:\u{200B}".contains(c) {
            run = 0;
        } else {
            run += 1;
            if run > MAX_UNBROKEN {
                let o = out.get_or_insert_with(|| text.get(..i).unwrap_or_default().to_string());
                o.push('\u{200B}');
                run = 1;
            }
        }
        if let Some(o) = out.as_mut() {
            o.push(c);
        }
    }
    out.map_or(Cow::Borrowed(text), Cow::Owned)
}

/// Number of tab characters in `inlines`, and whether visible text follows
/// the last one.
fn count_tabs(inlines: &[Inline]) -> (usize, bool) {
    fn walk(list: &[Inline], n: &mut usize, after: &mut bool) {
        for i in list {
            match i {
                Inline::Text { text, .. } => {
                    for part in text.split('\t').enumerate() {
                        if part.0 > 0 {
                            *n += 1;
                            *after = false;
                        }
                        if !part.1.trim().is_empty() {
                            *after = true;
                        }
                    }
                }
                Inline::Link { inlines, .. } => walk(inlines, n, after),
                Inline::Image { .. } | Inline::Field(_) => *after = true,
                _ => {}
            }
        }
    }
    let mut n = 0;
    let mut after = false;
    walk(inlines, &mut n, &mut after);
    (n, after)
}

/// Text width of one column of `p`.
fn text_width(p: &PageSetup) -> f32 {
    let cols = f32::from(p.columns.max(1));
    (((p.width - p.margin_left - p.margin_right).max(36.0) - 12.0 * (cols - 1.0)) / cols).max(36.0)
}

/// `#set page(...)` arguments for size, margins and columns.
fn page_args(p: &PageSetup) -> String {
    format!(
        "width: {}, height: {}, margin: (top: {}, right: {}, bottom: {}, left: {}), columns: {}",
        pt(p.width.max(36.0)),
        pt(p.height.max(36.0)),
        pt(p.margin_top.max(0.0)),
        pt(p.margin_right.max(0.0)),
        pt(p.margin_bottom.max(0.0)),
        pt(p.margin_left.max(0.0)),
        p.columns.clamp(1, 16)
    )
}

fn is_section_start(b: &Block) -> bool {
    matches!(b, Block::Para { style, .. } if style.section_start.is_some())
}

/// Show rules for the document's flavor: a README as a code host renders
/// it, a web page as a browser prints it. Print documents get none.
fn flavor_rules(flavor: Flavor) -> &'static str {
    match flavor {
        Flavor::Print => "",
        Flavor::Markdown => concat!(
            "#show heading.where(level: 1): set text(size: 22pt)\n",
            "#show heading.where(level: 2): set text(size: 16.5pt)\n",
            "#show heading.where(level: 3): set text(size: 13.75pt)\n",
            "#show heading.where(level: 4): set text(size: 11pt)\n",
            "#show heading.where(level: 5): set text(size: 9.6pt)\n",
            "#show heading.where(level: 6): set text(size: 9.4pt, fill: luma(89))\n",
            "#show heading: set block(above: 18pt, below: 9pt)\n",
            "#show heading.where(level: 1): set block(width: 100%, stroke: (bottom: 0.75pt + luma(216)), inset: (bottom: 5pt))\n",
            "#show heading.where(level: 2): set block(width: 100%, stroke: (bottom: 0.75pt + luma(216)), inset: (bottom: 4pt))\n",
            "#show quote.where(block: true): it => block(width: 100%, stroke: (left: 3pt + luma(208)), inset: (left: 11pt, top: 2pt, bottom: 2pt), text(fill: luma(89), it.body))\n",
        ),
        Flavor::Web => concat!(
            "#show heading.where(level: 1): set text(size: 24pt)\n",
            "#show heading.where(level: 2): set text(size: 18pt)\n",
            "#show heading.where(level: 3): set text(size: 14pt)\n",
            "#show heading.where(level: 4): set text(size: 12pt)\n",
            "#show heading.where(level: 5): set text(size: 10pt)\n",
            "#show heading.where(level: 6): set text(size: 8pt)\n",
        ),
    }
}

/// Options that change the output.
pub struct Settings {
    /// Leave out title, author, keywords and the date.
    pub strip_metadata: bool,
    /// Size in points of text with no size of its own; `None` for the usual.
    pub text_size: Option<f32>,
}

/// The `size: Npt` of our own style rules, times `k`.
fn scaled_sizes(rules: &str, k: f32) -> Cow<'_, str> {
    if (k - 1.0).abs() < 1e-3 {
        return Cow::Borrowed(rules);
    }
    let mut out = String::with_capacity(rules.len());
    let mut parts = rules.split("size: ");
    out.push_str(parts.next().unwrap_or_default());
    for part in parts {
        out.push_str("size: ");
        match part
            .split_once("pt")
            .and_then(|(n, rest)| Some((n.parse::<f32>().ok()?, rest)))
        {
            Some((n, rest)) => {
                out.push_str(&pt(n * k));
                out.push_str(rest);
            }
            None => out.push_str(part),
        }
    }
    Cow::Owned(out)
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
        Self {
            ctx,
            doc,
            fonts,
            images,
            out: String::new(),
            container: 0,
            warned: BTreeSet::new(),
            text_width: text_width(&doc.page),
            behind: None,
            page: doc.page,
            list_path: Vec::new(),
            in_cell: 0,
            tabs: Vec::new(),
            tab_index: 0,
            trailing_tab: None,
            anchors: HashMap::new(),
            labels: BTreeSet::new(),
            head_cell: false,
        }
    }

    fn flavor(&self) -> Flavor {
        self.doc.flavor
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
        let usual = if doc.flavor == Flavor::Web {
            12.0
        } else {
            11.0
        };
        let base_size = s.text_size.unwrap_or(usual);
        // Sizes set below in points follow a changed text size.
        let k = base_size / usual;
        let mut text_args = format!("font: ({body},), size: {base_size}pt");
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
        let _ = writeln!(
            head,
            "#show raw: set text(font: ({mono},), size: {})",
            pt(9.5 * k)
        );
        let _ = writeln!(head, "#show heading: set block(above: 14pt, below: 7pt)");
        head.push_str(&scaled_sizes(flavor_rules(doc.flavor), k));
        let mut seen = BTreeSet::new();
        for (level, ps) in &doc.heading_styles {
            let level = (*level).clamp(1, 6);
            if !seen.insert(level) {
                continue;
            }
            let lead = leading_for(ps.line_height).unwrap_or(LEADING);
            let _ = writeln!(
                head,
                "#show heading.where(level: {level}): set block(above: {}, below: {})",
                gap(lead, ps.space_before),
                gap(lead, ps.space_after)
            );
            if ps.align != Align::Left {
                let _ = writeln!(
                    head,
                    "#show heading.where(level: {level}): set align({})",
                    align(ps.align)
                );
            }
        }
        head.push_str(HELPERS);
        let _ = writeln!(head, "#set table(stroke: 0.5pt + luma(110), inset: 4pt)");
        let _ = writeln!(
            head,
            "#set footnote.entry(separator: line(length: 30%, stroke: 0.5pt))"
        );

        // Page setup with header and footer.
        let mut page = format!("#set page({}", page_args(&doc.page));
        for (name, default, first, even) in [
            ("header", &doc.header, &doc.header_first, &doc.header_even),
            ("footer", &doc.footer, &doc.footer_first, &doc.footer_even),
        ] {
            let all_empty = default.is_empty()
                && first.as_ref().is_none_or(Vec::is_empty)
                && even.as_ref().is_none_or(Vec::is_empty);
            if all_empty {
                continue;
            }
            let main = self.furniture(default);
            if first.is_none() && even.is_none() {
                let _ = write!(page, ", {name}: [{main}]");
                continue;
            }
            // Pick the variant by physical page: the first page, then even
            // and odd pages.
            let first = first.as_ref().map(|b| self.furniture(b));
            let even = even.as_ref().map(|b| self.furniture(b));
            let _ = write!(page, ", {name}: context {{ let p = here().page(); ");
            let mut chain = String::new();
            if let Some(f) = &first {
                let _ = write!(chain, "if p == 1 {{ [{f}] }} else ");
            }
            if let Some(e) = &even {
                let _ = write!(chain, "if calc.even(p) {{ [{e}] }} else ");
            }
            let _ = write!(chain, "{{ [{main}] }}");
            page.push_str(&chain);
            page.push_str(" }");
        }
        page.push_str(")\n");
        head.push_str(&page);

        self.out.clear();
        let mut targets = BTreeSet::new();
        link_targets(&doc.blocks, &mut targets, 0);
        if !targets.is_empty() {
            let mut names = Slugger::default();
            collect_anchors(&doc.blocks, &targets, &mut self.anchors, &mut names, 0);
        }
        self.labels = self.anchors.values().cloned().collect();
        self.blocks(&doc.blocks);
        head.push('\n');
        head.push_str(&self.out);
        head.push('\n');
        head
    }

    /// Header or footer content.
    fn furniture(&mut self, blocks: &[Block]) -> String {
        self.container += 1;
        let saved = std::mem::take(&mut self.out);
        let saved_path = std::mem::take(&mut self.list_path);
        self.blocks(blocks);
        self.list_path = saved_path;
        self.container -= 1;
        std::mem::replace(&mut self.out, saved)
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
            // A section start begins a new page itself.
            if matches!(b, Block::PageBreak)
                && self.container == 0
                && blocks.get(i + 1).is_some_and(is_section_start)
            {
                i += 1;
                continue;
            }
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
                if let Some(name) = self.anchors.get(&(std::ptr::from_ref(b) as usize)) {
                    let _ = write!(self.out, "<{name}>");
                }
                if fill.is_some() {
                    self.out.push(']');
                }
                self.behind = saved;
            }
            Block::List {
                ordered,
                start,
                items,
                style,
            } => self.list(*ordered, *start, items, style),
            Block::Table(t) => self.table(t),
            Block::Code { lang, text } => {
                self.out.push_str(if self.flavor() == Flavor::Markdown {
                    "#block(fill: rgb(\"#f6f8fa\"), inset: 10pt, radius: 4pt, width: 100%)[#raw(block: true, "
                } else {
                    "#block(fill: luma(244), inset: 6pt, radius: 2pt, width: 100%)[#raw(block: true, "
                });
                if let Some(l) = lang.as_deref().filter(|l| {
                    !l.is_empty()
                        && l.len() <= 32
                        && l.chars()
                            .all(|c| c.is_ascii_alphanumeric() || "+#-_.".contains(c))
                }) {
                    let _ = write!(self.out, "lang: {}, ", lit(l));
                }
                // A very long token (a minified line, a hash dump) wraps
                // instead of running off the page.
                self.out.push_str(&lit(&soft_breaks(text)));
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
            Block::Rule => self.out.push_str(if self.flavor() == Flavor::Markdown {
                "#block(above: 12pt, below: 12pt)[#line(length: 100%, stroke: 2pt + luma(222))]"
            } else {
                "#block(above: 6pt, below: 6pt)[#line(length: 100%, stroke: 0.5pt + luma(128))]"
            }),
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

    fn list(&mut self, ordered: bool, start: u32, items: &[Vec<Block>], style: &ListStyle) {
        let depth = self.list_path.len() + 1;
        if ordered {
            let _ = write!(
                self.out,
                "#enum(tight: false, spacing: 0.65em, start: {start}"
            );
            if *style != ListStyle::default() {
                // Labels are computed here, so formats Typst lacks and
                // multi-level labels ("2.1.") come out as the source shows.
                let labels: Vec<String> = (0..items.len())
                    .map(|k| {
                        let n = start.saturating_add(u32::try_from(k).unwrap_or(u32::MAX));
                        lit(&list_label(style, depth, n, &self.list_path))
                    })
                    .collect();
                let _ = write!(
                    self.out,
                    ", numbering: n => ({},).at(n - {start}, default: \"\")",
                    labels.join(", ")
                );
            }
        } else {
            self.out.push_str("#list(tight: false, spacing: 0.65em");
            if !style.bullet.is_empty() {
                let _ = write!(self.out, ", marker: [#{};]", lit(&style.bullet));
            }
        }
        self.container += 1;
        for (k, item) in items.iter().enumerate() {
            let n = start.saturating_add(u32::try_from(k).unwrap_or(u32::MAX));
            self.list_path.push(if ordered {
                (style.format, n)
            } else {
                (NumberFormat::None, n)
            });
            self.out
                .push_str(", [#set par(spacing: 0.65em, leading: 0.65em);");
            let saved = std::mem::take(&mut self.out);
            self.blocks(item);
            let inner = std::mem::replace(&mut self.out, saved);
            self.out.push_str(&inner);
            self.out.push(']');
            self.list_path.pop();
        }
        self.container -= 1;
        self.out.push(')');
    }

    /// Start a new section: a new page with `p`'s size and margins.
    fn section(&mut self, p: &PageSetup) {
        if self.container > 0 {
            self.warn_once(
                "W-OFFICE-SECTION",
                "a section break inside a list, table or quote was dropped",
            );
            return;
        }
        let _ = write!(self.out, "#set page({})", page_args(p));
        self.page = *p;
        self.text_width = text_width(p);
    }

    fn para(&mut self, style: &ParaStyle, inlines: &[Inline]) {
        if let Some(p) = &style.section_start {
            self.section(p);
            if inlines.is_empty() {
                return;
            }
            self.out.push_str("\n\n");
        }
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
        // In a web table a paragraph is as wide as its text, so `auto`
        // columns fit their content.
        let width = if self.in_cell > 0 && self.flavor() != Flavor::Print {
            ""
        } else {
            "width: 100%, "
        };
        let _ = write!(self.out, "#block({width}above: {above}, below: {below}");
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
        let saved_tabs = std::mem::replace(&mut self.tabs, style.tabs.clone());
        let saved_index = std::mem::replace(&mut self.tab_index, 0);
        let (ntabs, text_after) = count_tabs(inlines);
        let trailing = (ntabs > 0 && !text_after).then(|| ntabs - 1);
        let saved_trailing = std::mem::replace(&mut self.trailing_tab, trailing);
        self.inlines(inlines);
        self.tabs = saved_tabs;
        self.tab_index = saved_index;
        self.trailing_tab = saved_trailing;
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
                let target = url
                    .trim()
                    .strip_prefix('#')
                    .map(str::to_ascii_lowercase)
                    .filter(|t| self.labels.contains(t));
                if let Some(t) = target {
                    let _ = write!(self.out, "#link(label({}))[", lit(&t));
                    self.inlines(inlines);
                    self.out.push(']');
                } else if safe_url(url) {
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
        // Typst shapes U+0009 to nothing, which glues "Name\tPage" together:
        // each tab moves to the paragraph's next tab stop.
        let mut body = String::new();
        for (i, part) in text.split('\t').enumerate() {
            if i > 0 {
                let tab = self.tab();
                body.push_str(&tab);
            }
            if part.is_empty() {
                continue;
            }
            let part = soft_breaks(part);
            if s.small_caps {
                body.push_str(&small_caps(&part));
            } else {
                let _ = write!(body, "#{};", lit(&part));
            }
        }
        if s.superscript {
            body = format!("#super[{body}]");
        } else if s.subscript {
            body = format!("#sub[{body}]");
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
        if let Some(t) = s
            .letter_spacing
            .filter(|v| v.is_finite() && v.abs() >= 0.01)
        {
            args.push(format!("tracking: {}", pt(t.clamp(-50.0, 50.0))));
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
        if s.code && self.flavor() != Flavor::Print && s.size.is_none() {
            args.push("size: 0.88em".to_string());
        }
        if !args.is_empty() {
            body = format!("#text({})[{body}]", args.join(", "));
        }
        if s.code && self.flavor() == Flavor::Markdown && s.highlight.is_none() {
            body =
                format!("#highlight(fill: rgb(\"#eff1f3\"), radius: 2pt, extent: 1.5pt)[{body}]");
        }
        self.out.push_str(&body);
    }

    /// Markup for one tab character of the current paragraph.
    fn tab(&mut self) -> String {
        let index = self.tab_index;
        self.tab_index = self.tab_index.saturating_add(1);
        if self.in_cell == 0 {
            // Positions are relative to the page's left margin, as Word
            // measures them; columns repeat the stops.
            let p = &self.page;
            let pitch = self.text_width + if p.columns > 1 { 12.0 } else { 0.0 };
            return format!(
                "#oxi-tab({}, {}, {:.2}, {});",
                tab_stops(&self.tabs),
                pt(p.margin_left.max(0.0)),
                pitch.max(1.0),
                self.trailing_tab == Some(index)
            );
        }
        // Inside a table cell the origin is unknown: right-aligned stops take
        // the rest of the line, anything else is a half-inch gap.
        match self.tabs.get(index) {
            Some(t) if t.align != TabAlign::Left => format!(
                "#box(width: 1fr, oxi-leader(\"{}\"));",
                leader_key(t.leader)
            ),
            _ => "#h(36pt);".to_string(),
        }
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
        // A web table is as wide as its content, as browsers draw it; a
        // very wide one shares the line equally.
        let free = if self.flavor() != Flavor::Print && ncols <= 12 {
            "auto"
        } else {
            "1fr"
        };
        let cols: Vec<String> = (0..ncols)
            .map(|i| match t.widths.get(i).copied().filter(|w| *w > 0.0) {
                Some(w) if total <= self.text_width + 0.5 => pt(w),
                Some(w) => format!("{:.3}fr", w / total.max(0.01)),
                None => free.to_string(),
            })
            .collect();
        let _ = write!(self.out, "#table(columns: ({},)", cols.join(", "));
        // Rows with an exact height (spreadsheets, Word's "exactly"): Typst
        // keeps the height and clips nothing, so their cells clip below.
        let fixed: Vec<bool> = (0..nrows)
            .map(|i| {
                t.row_heights
                    .get(i)
                    .is_some_and(|h| h.is_finite() && *h > 0.0)
            })
            .collect();
        if fixed.iter().any(|f| *f) {
            let rows: Vec<String> = (0..nrows)
                .map(|i| match t.row_heights.get(i).copied() {
                    Some(h) if h.is_finite() && h > 0.0 => pt(h.min(2000.0)),
                    _ => "auto".to_string(),
                })
                .collect();
            let _ = write!(self.out, ", rows: ({},)", rows.join(", "));
        }
        let inset = t.inset.map(clean_insets);
        if let Some(i) = inset {
            let _ = write!(self.out, ", inset: {}", insets(&i));
        }
        // Padding of a clipped cell, which moves inside its clip box.
        let pad = inset.unwrap_or(Insets {
            top: DEFAULT_INSET,
            right: DEFAULT_INSET,
            bottom: DEFAULT_INSET,
            left: DEFAULT_INSET,
        });
        // Borders from the source are drawn per cell; with none, the
        // renderer's light grid is used.
        let bordered = t.borders.is_some()
            || t.rows
                .iter()
                .flatten()
                .any(|c| c.borders != oxi_core::ir::CellBorders::default());
        let base = t.borders.unwrap_or_else(default_grid);
        if bordered {
            self.out.push_str(", stroke: none");
        } else if self.flavor() == Flavor::Markdown {
            // GitHub's table: light grid, roomy cells, banded body rows.
            self.out.push_str(", stroke: 0.5pt + rgb(\"#d1d9e0\"), fill: (_, y) => if y > 0 and calc.even(y) { rgb(\"#f6f8fa\") }");
            if inset.is_none() {
                self.out.push_str(", inset: (x: 7pt, y: 4.5pt)");
            }
        }
        let edges = |c: Option<&Cell>, r: usize, rspan: usize, col: usize, span: usize| {
            let cb = c.map(|c| c.borders).unwrap_or_default();
            let top = cb
                .top
                .unwrap_or(if r == 0 { base.top } else { base.inside_h });
            let bottom = cb.bottom.unwrap_or(if r + rspan >= nrows {
                base.bottom
            } else {
                base.inside_h
            });
            let left = cb
                .left
                .unwrap_or(if col == 0 { base.left } else { base.inside_v });
            let right = cb.right.unwrap_or(if col + span >= ncols {
                base.right
            } else {
                base.inside_v
            });
            format!(
                "stroke: (top: {}, right: {}, bottom: {}, left: {})",
                stroke(&top),
                stroke(&right),
                stroke(&bottom),
                stroke(&left)
            )
        };
        self.container += 1;
        self.in_cell += 1;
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
                        let e = bordered.then(|| edges(Some(c), r, rspan as usize, col, span));
                        let clip = fixed
                            .get(r..r + rspan as usize)
                            .is_some_and(|f| f.iter().all(|f| *f))
                            .then_some(pad);
                        self.head_cell = r < header && self.flavor() != Flavor::Print;
                        self.cell(c, span, rspan, e, clip);
                        self.head_cell = false;
                        for k in col..col + span {
                            if let Some(v) = covered.get_mut(k) {
                                *v = rspan;
                            }
                        }
                        col += span;
                    }
                    None => {
                        // Pad a short row so later rows keep their columns.
                        if bordered {
                            let e = edges(None, r, 1, col, 1);
                            let _ = write!(self.out, ", table.cell({e})[]");
                        } else {
                            self.out.push_str(", []");
                        }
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
        self.in_cell -= 1;
        self.container -= 1;
        self.out.push(')');
    }

    /// One cell. With `clip`, the cell sits in a row of exact height: its
    /// vertical padding moves inside a box that clips at the cell's edges,
    /// so descenders still show but taller content is cut.
    fn cell(
        &mut self,
        c: &Cell,
        colspan: usize,
        rowspan: u32,
        edges: Option<String>,
        clip: Option<Insets>,
    ) {
        self.out.push_str(", table.cell(");
        let mut args = Vec::new();
        if let Some(e) = edges {
            args.push(e);
        }
        if colspan > 1 {
            args.push(format!("colspan: {colspan}"));
        }
        if rowspan > 1 {
            args.push(format!("rowspan: {rowspan}"));
        }
        if let Some(f) = &c.fill {
            args.push(format!("fill: {}", color(f)));
        }
        let v = match c.valign {
            VAlign::Top => None,
            VAlign::Middle => Some("horizon"),
            VAlign::Bottom => Some("bottom"),
        };
        match (c.align != Align::Left, v) {
            (true, Some(v)) => args.push(format!("align: {} + {v}", align(c.align))),
            (true, None) => args.push(format!("align: {}", align(c.align))),
            (false, Some(v)) => args.push(format!("align: {v}")),
            (false, None) => {}
        }
        if let Some(p) = clip {
            args.push(format!(
                "inset: {}",
                insets(&Insets {
                    top: 0.0,
                    bottom: 0.0,
                    ..p
                })
            ));
        }
        self.out.push_str(&args.join(", "));
        self.out.push_str(")[");
        if let Some(p) = clip {
            let _ = write!(
                self.out,
                "#block(width: 100%, height: 100%, clip: true, inset: (top: {}, bottom: {}))[",
                pt(p.top),
                pt(p.bottom)
            );
            // Placed content keeps its alignment when it overflows: a
            // bottom-aligned cell loses its top, as Excel prints it.
            if let Some(v) = v {
                let _ = write!(self.out, "#place({v})[");
            }
        }
        if self.head_cell {
            // Web table headers print bold.
            self.out.push_str("#set text(weight: \"bold\");");
        }
        let saved = std::mem::take(&mut self.out);
        let saved_behind = self.behind;
        if c.fill.is_some() {
            self.behind = c.fill;
        }
        // Lists in a cell number on their own.
        let saved_path = std::mem::take(&mut self.list_path);
        self.blocks(&c.blocks);
        self.list_path = saved_path;
        self.behind = saved_behind;
        let content = std::mem::replace(&mut self.out, saved);
        self.out.push_str(&content);
        if clip.is_some() {
            if v.is_some() {
                self.out.push(']');
            }
            self.out.push(']');
        }
        self.out.push(']');
    }
}

/// The renderer's cell padding (`#set table(inset: ..)`), in points.
const DEFAULT_INSET: f32 = 4.0;

/// Padding with every side finite and within 0..=72 pt.
fn clean_insets(i: Insets) -> Insets {
    let c = |v: f32| {
        if v.is_finite() {
            v.clamp(0.0, 72.0)
        } else {
            0.0
        }
    };
    Insets {
        top: c(i.top),
        right: c(i.right),
        bottom: c(i.bottom),
        left: c(i.left),
    }
}

/// A Typst inset dictionary.
fn insets(i: &Insets) -> String {
    format!(
        "(top: {}, right: {}, bottom: {}, left: {})",
        pt(i.top),
        pt(i.right),
        pt(i.bottom),
        pt(i.left)
    )
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn insets_are_clamped() {
        let i = clean_insets(Insets {
            top: f32::NAN,
            right: -3.0,
            bottom: 500.0,
            left: 2.0,
        });
        assert_eq!(
            insets(&i),
            "(top: 0pt, right: 0pt, bottom: 72pt, left: 2pt)"
        );
    }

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
