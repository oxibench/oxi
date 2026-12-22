//! OpenDocument text (ODT) codec.
//!
//! Reading resolves paragraph and text styles (default style, parent chains,
//! automatic styles), list styles, tables with spans and covered cells, frames
//! with images, notes, fields and the first master page's layout, header and
//! footer. Tracked deletions are skipped, so changes read as accepted.
//! Writing produces a minimal ODF 1.3 package that LibreOffice and Word open.

use crate::container::{Container, ZipOut, resolve_path};
use crate::docx::{Semantic, semantic_char_style, semantic_para_style};
use crate::util::{self, num};
use crate::xml::{self, Element, Node, Writer};
use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Field, Inline, Meta, PageSetup, ParaStyle, Resource,
    TextStyle,
};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::collections::{BTreeMap, BTreeSet, HashMap};

const GENERATOR: &str = "Oxibench";

// ---------------------------------------------------------------- reader

#[derive(Debug, Clone, Default)]
struct PP {
    align: Option<Align>,
    left: Option<f32>,
    right: Option<f32>,
    first: Option<f32>,
    before: Option<f32>,
    after: Option<f32>,
    line: Option<f32>,
    keep: Option<bool>,
    brk: Option<bool>,
}

#[derive(Debug, Clone, Default)]
struct TP {
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    sup: Option<bool>,
    sub: Option<bool>,
    small_caps: Option<bool>,
    caps: Option<bool>,
    hidden: Option<bool>,
    font: Option<String>,
    size: Option<f32>,
    color: Option<Option<Color>>,
    bg: Option<Option<Color>>,
}

macro_rules! overlay {
    ($self:ident, $o:ident, $($f:ident),*) => { $( if $o.$f.is_some() { $self.$f = $o.$f.clone(); } )* };
}

impl PP {
    fn over(&mut self, o: &PP) {
        overlay!(
            self, o, align, left, right, first, before, after, line, keep, brk
        );
    }
}
impl TP {
    fn over(&mut self, o: &TP) {
        overlay!(
            self, o, bold, italic, underline, strike, sup, sub, small_caps, caps, hidden, font,
            size, color, bg
        );
    }
}

#[derive(Debug, Clone, Default)]
struct OStyle {
    parent: Option<String>,
    display: String,
    pp: PP,
    tp: TP,
    automatic: bool,
    cell_fill: Option<Color>,
    col_width: Option<f32>,
    master: Option<String>,
}

#[derive(Default)]
struct StyleSet {
    common: HashMap<(String, String), OStyle>,
    auto_content: HashMap<(String, String), OStyle>,
    auto_styles: HashMap<(String, String), OStyle>,
    defaults: HashMap<String, OStyle>,
    lists: HashMap<String, BTreeMap<u32, ListLevel>>,
    fonts: HashMap<String, String>,
}

fn parse_style(e: &Element, fonts: &HashMap<String, String>, automatic: bool) -> OStyle {
    let mut s = OStyle {
        parent: e.attr("style:parent-style-name").map(str::to_string),
        display: e
            .attr("style:display-name")
            .or_else(|| e.attr("style:name"))
            .unwrap_or_default()
            .to_string(),
        automatic,
        master: e.attr("style:master-page-name").map(str::to_string),
        ..OStyle::default()
    };
    if let Some(p) = e.child("style:paragraph-properties") {
        let len = |n: &str| p.attr(n).and_then(util::parse_length_pt);
        s.pp.align = p.attr("fo:text-align").map(|a| match a {
            "center" => Align::Center,
            "end" | "right" => Align::Right,
            "justify" => Align::Justify,
            _ => Align::Left,
        });
        s.pp.left = len("fo:margin-left");
        s.pp.right = len("fo:margin-right");
        s.pp.first = len("fo:text-indent");
        s.pp.before = len("fo:margin-top");
        s.pp.after = len("fo:margin-bottom");
        s.pp.line = p.attr("fo:line-height").and_then(|v| {
            if let Some(pc) = v.strip_suffix('%') {
                pc.trim().parse::<f32>().ok().map(|x| x / 100.0)
            } else {
                util::parse_length_pt(v).map(|pt| pt / (12.0 * 1.15))
            }
        });
        s.pp.keep = p.attr("fo:keep-with-next").map(|v| v == "always");
        s.pp.brk = p.attr("fo:break-before").map(|v| v == "page");
    }
    if let Some(t) = e.child("style:text-properties") {
        s.tp.bold = t
            .attr("fo:font-weight")
            .map(|w| w == "bold" || w.parse::<u32>().is_ok_and(|n| n >= 600));
        s.tp.italic = t
            .attr("fo:font-style")
            .map(|v| v == "italic" || v == "oblique");
        s.tp.underline = t.attr("style:text-underline-style").map(|v| v != "none");
        s.tp.strike = t.attr("style:text-line-through-style").map(|v| v != "none");
        if let Some(pos) = t.attr("style:text-position") {
            let first = pos.split_whitespace().next().unwrap_or("0");
            let sup = first == "super"
                || first
                    .trim_end_matches('%')
                    .parse::<f32>()
                    .is_ok_and(|v| v > 0.0);
            let sub = first == "sub"
                || first
                    .trim_end_matches('%')
                    .parse::<f32>()
                    .is_ok_and(|v| v < 0.0);
            s.tp.sup = Some(sup);
            s.tp.sub = Some(sub);
        }
        s.tp.small_caps = t.attr("fo:font-variant").map(|v| v == "small-caps");
        s.tp.caps = t.attr("fo:text-transform").map(|v| v == "uppercase");
        s.tp.hidden = t.attr("text:display").map(|v| v == "none");
        s.tp.font = t
            .attr("style:font-name")
            .map(|n| fonts.get(n).cloned().unwrap_or_else(|| n.to_string()))
            .or_else(|| {
                t.attr("fo:font-family")
                    .map(|f| f.trim_matches(['\'', '"']).to_string())
            });
        s.tp.size = t
            .attr("fo:font-size")
            .filter(|v| !v.ends_with('%'))
            .and_then(util::parse_length_pt);
        s.tp.color = t.attr("fo:color").map(util::parse_hex_color);
        s.tp.bg = t.attr("fo:background-color").map(|v| {
            if v == "transparent" {
                None
            } else {
                util::parse_hex_color(v)
            }
        });
    }
    if let Some(c) = e.child("style:table-cell-properties") {
        s.cell_fill = c
            .attr("fo:background-color")
            .and_then(util::parse_hex_color);
    }
    if let Some(c) = e.child("style:table-column-properties") {
        s.col_width = c.attr("style:column-width").and_then(util::parse_length_pt);
    }
    s
}

/// One level of a `text:list-style`.
#[derive(Debug, Clone, Default)]
struct ListLevel {
    ordered: bool,
    start: u32,
    style: oxi_core::ir::ListStyle,
}

fn parse_list_style(e: &Element) -> BTreeMap<u32, ListLevel> {
    use oxi_core::ir::{ListStyle, NumberFormat};
    let mut levels = BTreeMap::new();
    for l in e.elems() {
        let Some(level) = l
            .attr("text:level")
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|v| (1..=10).contains(v))
        else {
            continue;
        };
        let format = l.attr("style:num-format").unwrap_or_default();
        let ordered = l.local() == "list-level-style-number" && !format.is_empty();
        let start = l
            .attr("text:start-value")
            .and_then(|v| v.parse().ok())
            .unwrap_or(1);
        let mut style = ListStyle::default();
        if ordered {
            style.format = match format {
                "01, 02, 03, ..." | "01" => NumberFormat::DecimalZero,
                "a" => NumberFormat::LowerLetter,
                "A" => NumberFormat::UpperLetter,
                "i" => NumberFormat::LowerRoman,
                "I" => NumberFormat::UpperRoman,
                _ => NumberFormat::Decimal,
            };
            let clean = |k: &str| -> String {
                l.attr(k)
                    .unwrap_or_default()
                    .chars()
                    .filter(|c| *c != '%')
                    .take(16)
                    .collect()
            };
            let prefix = clean("style:num-prefix");
            let suffix = clean("style:num-suffix");
            // `text:display-levels` shows the outer counters too ("1.2.").
            let shown = l
                .attr("text:display-levels")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(1)
                .clamp(1, level.min(9));
            let first = level.min(9) + 1 - shown;
            let counters: Vec<String> = (first..=level.min(9)).map(|k| format!("%{k}")).collect();
            let label = format!("{prefix}{}{suffix}", counters.join("."));
            // A plain "N." label is the renderer's own numbering.
            if label != format!("%{}.", level.min(9)) {
                style.label = label;
            }
        } else if let Some(b) = l.attr("text:bullet-char") {
            // The renderer's own bullets stay default; symbol-font private
            // use characters have no glyph outside that font.
            // The renderer's own bullet for this depth (• ◦ ▪) is the default.
            let private = b.chars().any(|c| ('\u{E000}'..='\u{F8FF}').contains(&c));
            let default = ["\u{2022}", "\u{25E6}", "\u{25AA}"]
                .get(((level - 1) % 3) as usize)
                .copied()
                .unwrap_or("\u{2022}");
            let b = if b == "\u{25CF}" { "\u{2022}" } else { b };
            if !private && !b.is_empty() && b != default {
                style.bullet = b.chars().take(4).collect();
            }
        }
        levels.insert(
            level,
            ListLevel {
                ordered,
                start,
                style,
            },
        );
    }
    levels
}

impl StyleSet {
    fn load(&mut self, root: &Element, content: bool) {
        if let Some(ffd) = root.child("office:font-face-decls") {
            for f in ffd.elems() {
                if let (Some(n), Some(fam)) = (f.attr("style:name"), f.attr("svg:font-family")) {
                    self.fonts
                        .insert(n.to_string(), fam.trim_matches(['\'', '"']).to_string());
                }
            }
        }
        for (section, automatic) in [("office:styles", false), ("office:automatic-styles", true)] {
            let Some(sec) = root.child(section) else {
                continue;
            };
            for e in sec.elems() {
                match e.name.as_str() {
                    "style:style" => {
                        let Some(name) = e.attr("style:name") else {
                            continue;
                        };
                        let family = e.attr("style:family").unwrap_or("paragraph").to_string();
                        let st = parse_style(e, &self.fonts, automatic);
                        let key = (family, name.to_string());
                        match (automatic, content) {
                            (false, _) => self.common.insert(key, st),
                            (true, true) => self.auto_content.insert(key, st),
                            (true, false) => self.auto_styles.insert(key, st),
                        };
                    }
                    "style:default-style" => {
                        let family = e.attr("style:family").unwrap_or("paragraph").to_string();
                        self.defaults
                            .insert(family, parse_style(e, &self.fonts, false));
                    }
                    "text:list-style" => {
                        if let Some(name) = e.attr("style:name") {
                            self.lists.insert(name.to_string(), parse_list_style(e));
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    fn get(&self, family: &str, name: &str, in_content: bool) -> Option<&OStyle> {
        let key = (family.to_string(), name.to_string());
        let auto = if in_content {
            &self.auto_content
        } else {
            &self.auto_styles
        };
        auto.get(&key).or_else(|| self.common.get(&key))
    }

    /// Chain from root ancestor to `name`, cycle-safe.
    fn chain(&self, family: &str, name: &str, in_content: bool) -> Vec<&OStyle> {
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();
        let mut cur = Some(name.to_string());
        let mut first = true;
        while let Some(c) = cur {
            if !seen.insert(c.clone()) || out.len() > 32 {
                break;
            }
            let st = if first {
                self.get(family, &c, in_content)
            } else {
                self.common.get(&(family.to_string(), c.clone()))
            };
            first = false;
            let Some(st) = st else {
                break;
            };
            out.push(st);
            cur = st.parent.clone();
        }
        out.reverse();
        out
    }

    fn semantic(&self, family: &str, name: &str, in_content: bool) -> Semantic {
        for st in self.chain(family, name, in_content).iter().rev() {
            if st.automatic {
                continue;
            }
            let s = if family == "text" {
                semantic_char_style(&st.display, &st.display)
            } else {
                semantic_para_style(&st.display, &st.display)
            };
            if s != Semantic::None {
                return s;
            }
            if family == "paragraph" {
                let k: String = st
                    .display
                    .chars()
                    .filter(|c| c.is_alphanumeric())
                    .collect::<String>()
                    .to_ascii_lowercase();
                if k == "horizontalline" {
                    return Semantic::Mark;
                }
                if k == "pagebreak" {
                    return Semantic::List;
                }
            }
        }
        Semantic::None
    }
}

struct OdtReader<'a> {
    ctx: &'a Ctx,
    c: &'a mut Container,
    styles: StyleSet,
    in_content: bool,
    ignore_defaults: bool,
    resources: Vec<Resource>,
    by_path: HashMap<String, usize>,
    warned: BTreeSet<&'static str>,
    steps: u64,
    note_depth: u32,
}

enum Item {
    Block(Block),
    Quote(Block),
}

/// ODT to `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let mut c = Container::open(ctx, data, "ODT")?;
    let content = c.require(ctx, "content.xml", "ODT")?;
    let content = xml::parse(ctx, &content, "content.xml")?;
    let styles_root = match c.read(ctx, "styles.xml")? {
        Some(d) => Some(xml::parse(ctx, &d, "styles.xml")?),
        None => None,
    };
    let meta_root = match c.read(ctx, "meta.xml")? {
        Some(d) => Some(xml::parse(ctx, &d, "meta.xml")?),
        None => None,
    };
    let mut set = StyleSet::default();
    if let Some(s) = &styles_root {
        set.load(s, false);
    }
    set.load(&content, true);
    let generator = meta_root
        .as_ref()
        .and_then(|m| m.find("meta:generator"))
        .map(Element::text)
        .unwrap_or_default();
    let mut r = OdtReader {
        ctx,
        c: &mut c,
        styles: set,
        in_content: true,
        ignore_defaults: generator.starts_with(GENERATOR),
        resources: Vec::new(),
        by_path: HashMap::new(),
        warned: BTreeSet::new(),
        steps: 0,
        note_depth: 0,
    };
    let text = content
        .child("office:body")
        .and_then(|b| b.child("office:text"))
        .ok_or_else(|| {
            OxiError::corrupt("E-OFFICE-ODT", "the ODT has no `office:text` body")
                .with_hint("it may be a spreadsheet or presentation saved as .odt")
        })?;
    let mut items = Vec::new();
    r.blocks(text, &mut items, 0)?;
    let mut doc = Doc {
        blocks: fold(items),
        ..Doc::default()
    };

    // Page layout, header and footer from the master page used first (or "Standard").
    if let Some(sroot) = &styles_root {
        let first_master = text
            .descendants()
            .into_iter()
            .filter_map(|e| e.attr("text:style-name"))
            .find_map(|n| {
                r.styles
                    .get("paragraph", n, true)
                    .and_then(|s| s.master.clone())
            });
        let masters = sroot.child("office:master-styles");
        let master = masters.and_then(|m| {
            let pages: Vec<&Element> = m.children_named("style:master-page").collect();
            first_master
                .as_deref()
                .and_then(|name| pages.iter().find(|p| p.attr("style:name") == Some(name)))
                .or_else(|| {
                    pages
                        .iter()
                        .find(|p| p.attr("style:name") == Some("Standard"))
                })
                .or(pages.first())
                .copied()
        });
        if let Some(mp) = master {
            if let Some(layout) = mp.attr("style:page-layout-name")
                && let Some(pl) = sroot.child("office:automatic-styles").and_then(|a| {
                    a.children_named("style:page-layout")
                        .find(|p| p.attr("style:name") == Some(layout))
                })
            {
                doc.page = page_setup(pl);
            }
            r.in_content = false;
            for (tag, slot) in [("style:header", 0), ("style:footer", 1)] {
                if let Some(h) = mp.child(tag)
                    && h.attr("style:display") != Some("false")
                {
                    let mut items = Vec::new();
                    r.blocks(h, &mut items, 0)?;
                    let blocks = fold(items);
                    if slot == 0 {
                        doc.header = blocks;
                    } else {
                        doc.footer = blocks;
                    }
                }
            }
            r.in_content = true;
        }
    }
    doc.resources = std::mem::take(&mut r.resources);
    drop(r);
    if let Some(m) = &meta_root {
        doc.meta = read_meta(m);
    }
    util::normalize_doc(&mut doc);
    Ok(doc)
}

fn read_meta(root: &Element) -> Meta {
    let mut meta = Meta::default();
    let Some(m) = root.child("office:meta") else {
        return meta;
    };
    let text = |n: &str| {
        m.child(n)
            .map(|e| e.text().trim().to_string())
            .filter(|s| !s.is_empty())
    };
    meta.title = text("dc:title");
    meta.author = text("meta:initial-creator").or_else(|| text("dc:creator"));
    meta.subject = text("dc:subject");
    meta.language = text("dc:language");
    meta.created = text("meta:creation-date");
    meta.modified = text("dc:date");
    meta.keywords = m
        .children_named("meta:keyword")
        .map(|k| k.text().trim().to_string())
        .filter(|k| !k.is_empty())
        .collect();
    meta
}

fn page_setup(pl: &Element) -> PageSetup {
    let mut p = PageSetup::default();
    if let Some(props) = pl.child("style:page-layout-properties") {
        let len = |n: &str| props.attr(n).and_then(util::parse_length_pt);
        if let Some(w) = len("fo:page-width").filter(|v| *v > 0.0) {
            p.width = util::snap_page(w);
        }
        if let Some(h) = len("fo:page-height").filter(|v| *v > 0.0) {
            p.height = util::snap_page(h);
        }
        if let Some(v) = len("fo:margin-top") {
            p.margin_top = v;
        }
        if let Some(v) = len("fo:margin-right") {
            p.margin_right = v;
        }
        if let Some(v) = len("fo:margin-bottom") {
            p.margin_bottom = v;
        }
        if let Some(v) = len("fo:margin-left") {
            p.margin_left = v;
        }
        if let Some(cols) = props
            .child("style:columns")
            .and_then(|c| c.attr("fo:column-count"))
            .and_then(|v| v.parse::<u8>().ok())
        {
            p.columns = cols.clamp(1, 16);
        }
    }
    p
}

fn fold(items: Vec<Item>) -> Vec<Block> {
    let mut out = Vec::new();
    let mut quote = Vec::new();
    for i in items {
        match i {
            Item::Quote(b) => quote.push(b),
            Item::Block(b) => {
                if !quote.is_empty() {
                    out.push(Block::Quote(std::mem::take(&mut quote)));
                }
                out.push(b);
            }
        }
    }
    if !quote.is_empty() {
        out.push(Block::Quote(quote));
    }
    out
}

impl OdtReader<'_> {
    fn warn_once(&mut self, code: &'static str, msg: &str) {
        if self.warned.insert(code) {
            self.ctx.warn(code, msg);
        }
    }

    fn blocks(&mut self, parent: &Element, out: &mut Vec<Item>, list_depth: u32) -> Result<()> {
        for e in parent.elems() {
            self.steps += 1;
            if self.steps.is_multiple_of(64) {
                self.ctx.check_cancelled()?;
            }
            match e.name.as_str() {
                "text:p" | "text:h" => self.paragraph(e, out)?,
                "text:list" => {
                    let b = self.list(e, None, list_depth + 1)?;
                    out.push(Item::Block(b));
                }
                "table:table" => {
                    let t = self.table(e)?;
                    out.push(Item::Block(Block::Table(t)));
                }
                "text:section"
                | "text:index-body"
                | "text:table-of-content"
                | "text:alphabetical-index"
                | "text:illustration-index"
                | "text:bibliography"
                | "text:user-index"
                | "text:object-index"
                | "text:table-index" => self.blocks(e, out, list_depth)?,
                "text:soft-page-break"
                | "text:tracked-changes"
                | "office:forms"
                | "text:sequence-decls"
                | "text:variable-decls"
                | "text:user-field-decls"
                | "text:index-title-template"
                | "text:table-of-content-source" => {}
                _ => {}
            }
        }
        Ok(())
    }

    fn list(&mut self, e: &Element, inherited: Option<String>, depth: u32) -> Result<Block> {
        self.ctx.limits.check_depth(depth)?;
        let style = e.attr("text:style-name").map(str::to_string).or(inherited);
        let level = style
            .as_deref()
            .and_then(|s| self.styles.lists.get(s))
            .and_then(|l| l.get(&depth).cloned())
            .unwrap_or(ListLevel {
                ordered: false,
                start: 1,
                ..ListLevel::default()
            });
        let ordered = level.ordered;
        let mut start = level.start;
        let mut items = Vec::new();
        for (n, li) in e
            .elems()
            .filter(|x| x.name == "text:list-item" || x.name == "text:list-header")
            .enumerate()
        {
            if n == 0
                && let Some(s) = li.attr("text:start-value").and_then(|v| v.parse().ok())
            {
                start = s;
            }
            let mut blocks = Vec::new();
            for child in li.elems() {
                match child.name.as_str() {
                    "text:list" => {
                        blocks.push(self.list(child, style.clone(), depth + 1)?);
                    }
                    _ => {
                        let wrapper = Element {
                            name: "x".into(),
                            attrs: Vec::new(),
                            children: vec![Node::Elem(child.clone())],
                        };
                        let mut items = Vec::new();
                        self.blocks(&wrapper, &mut items, depth)?;
                        blocks.extend(fold(items));
                    }
                }
            }
            items.push(blocks);
        }
        Ok(Block::List {
            ordered,
            start,
            items,
            style: level.style,
        })
    }

    fn para_props(&self, style: Option<&str>) -> (Semantic, PP, TP) {
        let mut pp = PP::default();
        let mut tp = TP::default();
        let Some(name) = style else {
            if let Some(d) = self
                .styles
                .defaults
                .get("paragraph")
                .filter(|_| !self.ignore_defaults)
            {
                pp.over(&d.pp);
                tp.over(&d.tp);
            }
            return (Semantic::None, pp, tp);
        };
        let semantic = self.styles.semantic("paragraph", name, self.in_content);
        let chain = self.styles.chain("paragraph", name, self.in_content);
        match semantic {
            Semantic::None => {
                if let Some(d) = self
                    .styles
                    .defaults
                    .get("paragraph")
                    .filter(|_| !self.ignore_defaults)
                {
                    pp.over(&d.pp);
                    tp.over(&d.tp);
                }
                for st in &chain {
                    pp.over(&st.pp);
                    tp.over(&st.tp);
                }
            }
            Semantic::Heading(_) => {
                for st in chain.iter().filter(|s| s.automatic) {
                    tp.over(&st.tp);
                }
            }
            _ => {
                if let Some(d) = self
                    .styles
                    .defaults
                    .get("paragraph")
                    .filter(|_| !self.ignore_defaults)
                {
                    tp.over(&d.tp);
                }
                for st in chain.iter().filter(|s| s.automatic) {
                    pp.over(&st.pp);
                    tp.over(&st.tp);
                }
            }
        }
        (semantic, pp, tp)
    }

    fn paragraph(&mut self, e: &Element, out: &mut Vec<Item>) -> Result<()> {
        let style_name = e.attr("text:style-name");
        let (semantic, pp, tp) = self.para_props(style_name);
        let mut inlines = Vec::new();
        let mut extra = Vec::new();
        let mut prev_space = true;
        self.inlines(e, &tp, &mut inlines, &mut extra, &mut prev_space)?;
        let level = if e.name == "text:h" {
            Some(
                e.attr("text:outline-level")
                    .and_then(|v| v.parse::<u8>().ok())
                    .unwrap_or(1)
                    .clamp(1, 6),
            )
        } else if let Semantic::Heading(l) = semantic {
            Some(l)
        } else {
            None
        };
        let empty = inlines.is_empty();
        // A heading's bookmarks, for links to it (`util::resolve_anchors`).
        if level.is_some() {
            for b in e.descendants() {
                if matches!(b.name.as_str(), "text:bookmark" | "text:bookmark-start")
                    && let Some(name) = b.attr("text:name").filter(|n| !n.is_empty())
                {
                    inlines.push(util::anchor_marker(name));
                }
            }
        }
        let item = match (level, semantic) {
            (Some(level), _) => Item::Block(Block::Heading { level, inlines }),
            (None, Semantic::Code) => Item::Block(Block::Code {
                lang: None,
                text: util::inline_text(&inlines),
            }),
            (None, Semantic::Mark) if empty => Item::Block(Block::Rule),
            (None, Semantic::List) if empty => Item::Block(Block::PageBreak),
            (None, Semantic::Quote) => Item::Quote(Block::Para {
                style: para_style(&pp),
                inlines,
            }),
            _ => Item::Block(Block::Para {
                style: para_style(&pp),
                inlines,
            }),
        };
        out.push(item);
        out.extend(extra);
        Ok(())
    }

    fn inlines(
        &mut self,
        parent: &Element,
        tp: &TP,
        out: &mut Vec<Inline>,
        extra: &mut Vec<Item>,
        prev_space: &mut bool,
    ) -> Result<()> {
        let style = text_style(tp);
        for n in &parent.children {
            match n {
                Node::Text(t) => {
                    if tp.hidden == Some(true) {
                        continue;
                    }
                    let mut s = String::new();
                    for ch in t.chars() {
                        if matches!(ch, ' ' | '\t' | '\n' | '\r') {
                            if !*prev_space {
                                s.push(' ');
                            }
                            *prev_space = true;
                        } else {
                            s.push(ch);
                            *prev_space = false;
                        }
                    }
                    let s = if tp.caps == Some(true) {
                        s.to_uppercase()
                    } else {
                        s
                    };
                    out.push(Inline::Text {
                        text: s,
                        style: style.clone(),
                    });
                }
                Node::Elem(e) => match e.name.as_str() {
                    "text:span" => {
                        let mut inner = tp.clone();
                        let mut code = false;
                        if let Some(n) = e.attr("text:style-name") {
                            if self.styles.semantic("text", n, self.in_content) == Semantic::Code {
                                code = true;
                                for st in self.styles.chain("text", n, self.in_content) {
                                    if st.automatic {
                                        inner.over(&st.tp);
                                    }
                                }
                            } else {
                                for st in self.styles.chain("text", n, self.in_content) {
                                    inner.over(&st.tp);
                                }
                            }
                        }
                        let start = out.len();
                        self.inlines(e, &inner, out, extra, prev_space)?;
                        if code {
                            for i in out.iter_mut().skip(start) {
                                if let Inline::Text { style, .. } = i {
                                    style.code = true;
                                    style.font = None;
                                }
                            }
                        }
                    }
                    "text:a" => {
                        let url = e.attr("xlink:href").unwrap_or_default().to_string();
                        let mut inner = Vec::new();
                        self.inlines(e, tp, &mut inner, extra, prev_space)?;
                        out.push(Inline::Link {
                            url,
                            inlines: inner,
                        });
                    }
                    "text:s" => {
                        let n = e
                            .attr("text:c")
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(1)
                            .min(10_000);
                        out.push(Inline::Text {
                            text: " ".repeat(n),
                            style: style.clone(),
                        });
                        *prev_space = true;
                    }
                    "text:tab" => {
                        out.push(Inline::Text {
                            text: "\t".into(),
                            style: style.clone(),
                        });
                        *prev_space = true;
                    }
                    "text:line-break" => {
                        out.push(Inline::LineBreak);
                        *prev_space = true;
                    }
                    "text:page-number" => {
                        out.push(Inline::Field(Field::PageNumber));
                        *prev_space = false;
                    }
                    "text:page-count" => {
                        out.push(Inline::Field(Field::PageCount));
                        *prev_space = false;
                    }
                    "text:note" => {
                        if e.attr("text:note-class") == Some("endnote") {
                            self.warn_once(
                                "W-OFFICE-ENDNOTES",
                                "endnotes are laid out as footnotes",
                            );
                        }
                        if self.note_depth < 3
                            && let Some(body) = e.child("text:note-body")
                        {
                            self.note_depth += 1;
                            let mut items = Vec::new();
                            let r = self.blocks(body, &mut items, 0);
                            self.note_depth -= 1;
                            r?;
                            out.push(Inline::Footnote(fold(items)));
                            *prev_space = false;
                        }
                    }
                    "draw:frame" => {
                        let before = out.len();
                        self.frame(e, out, extra)?;
                        if out.len() > before {
                            *prev_space = false;
                        }
                    }
                    "draw:a" => {
                        let mut inner = Vec::new();
                        self.inlines(e, tp, &mut inner, extra, prev_space)?;
                        out.extend(inner);
                    }
                    "text:tracked-changes"
                    | "text:change"
                    | "text:change-start"
                    | "text:change-end"
                    | "text:bookmark"
                    | "text:bookmark-start"
                    | "text:bookmark-end"
                    | "text:reference-mark"
                    | "text:soft-page-break"
                    | "office:annotation"
                    | "office:annotation-end"
                    | "text:note-citation" => {}
                    "text:ruby" => {
                        if let Some(base) = e.child("text:ruby-base") {
                            self.inlines(base, tp, out, extra, prev_space)?;
                        }
                    }
                    // Fields and other inline wrappers: keep their cached text.
                    _ => self.inlines(e, tp, out, extra, prev_space)?,
                },
            }
        }
        Ok(())
    }

    fn frame(&mut self, e: &Element, out: &mut Vec<Inline>, extra: &mut Vec<Item>) -> Result<()> {
        let width = e.attr("svg:width").and_then(util::parse_length_pt);
        let height = e.attr("svg:height").and_then(util::parse_length_pt);
        let alt = e
            .child("svg:desc")
            .or_else(|| e.child("svg:title"))
            .map(Element::text)
            .unwrap_or_default();
        if let Some(img) = e.child("draw:image") {
            let href = img.attr("xlink:href").unwrap_or_default();
            if href.contains("://") {
                self.warn_once(
                    "W-OFFICE-LINKED-IMAGE",
                    "the document links to an external image; it was not fetched",
                );
                return Ok(());
            }
            if let Some(path) = resolve_path("content.xml", href)
                && let Some(index) = self.load(&path)?
            {
                if e.child("draw:object").is_some() || e.child("draw:object-ole").is_some() {
                    // The replacement image of an embedded object.
                }
                out.push(Inline::Image {
                    resource: index,
                    alt,
                    width,
                    height,
                });
                return Ok(());
            }
        }
        if let Some(tb) = e.child("draw:text-box") {
            let mut items = Vec::new();
            self.blocks(tb, &mut items, 0)?;
            extra.extend(items);
            return Ok(());
        }
        if e.child("draw:object").is_some() || e.child("draw:object-ole").is_some() {
            self.warn_once(
                "W-OFFICE-NO-FALLBACK",
                "an embedded object (chart, formula or OLE) has no cached image and was dropped",
            );
        }
        Ok(())
    }

    fn load(&mut self, path: &str) -> Result<Option<usize>> {
        if let Some(i) = self.by_path.get(path) {
            return Ok(Some(*i));
        }
        let Some(data) = self.c.read(self.ctx, path)? else {
            return Ok(None);
        };
        let name = util::basename(path).to_string();
        let index = self.resources.len();
        self.resources.push(Resource {
            mime: util::mime_for(&name).to_string(),
            name,
            data: Bytes::from(data),
        });
        self.by_path.insert(path.to_string(), index);
        Ok(Some(index))
    }

    fn table(&mut self, t: &Element) -> Result<DocTable> {
        let mut widths = Vec::new();
        let mut any_width = false;
        let mut rows = Vec::new();
        let mut header_rows = 0usize;
        let mut cells_seen: u64 = 0;
        // Flatten column and row containers in order.
        let mut cols: Vec<&Element> = Vec::new();
        let mut row_els: Vec<(&Element, bool)> = Vec::new();
        fn walk<'e>(
            e: &'e Element,
            header: bool,
            cols: &mut Vec<&'e Element>,
            rows: &mut Vec<(&'e Element, bool)>,
        ) {
            for c in e.elems() {
                match c.name.as_str() {
                    "table:table-column" => cols.push(c),
                    "table:table-columns" | "table:table-column-group" => {
                        walk(c, header, cols, rows)
                    }
                    "table:table-header-columns" => walk(c, header, cols, rows),
                    "table:table-row" => rows.push((c, header)),
                    "table:table-rows" | "table:table-row-group" => walk(c, header, cols, rows),
                    "table:table-header-rows" => walk(c, true, cols, rows),
                    _ => {}
                }
            }
        }
        walk(t, false, &mut cols, &mut row_els);
        for col in cols {
            let rep = col
                .attr("table:number-columns-repeated")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .min(1024);
            let w = col
                .attr("table:style-name")
                .and_then(|n| self.styles.get("table-column", n, self.in_content))
                .and_then(|s| s.col_width);
            for _ in 0..rep {
                if let Some(w) = w {
                    any_width = true;
                    widths.push(w);
                } else {
                    widths.push(0.0);
                }
            }
        }
        if !any_width {
            widths.clear();
        }
        let mut header_open = true;
        for (tr, is_header) in row_els {
            self.ctx.check_cancelled()?;
            let mut row = Vec::new();
            for tc in tr.elems() {
                if tc.name != "table:table-cell" {
                    continue;
                }
                let rep = tc
                    .attr("table:number-columns-repeated")
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(1);
                let has_content = tc.elems().next().is_some();
                let rep = if has_content {
                    rep.min(1024)
                } else {
                    rep.min(64)
                };
                let mut items = Vec::new();
                self.blocks(tc, &mut items, 0)?;
                let blocks = fold(items);
                let span = |n: &str| {
                    tc.attr(n)
                        .and_then(|v| v.parse::<u32>().ok())
                        .unwrap_or(1)
                        .clamp(1, 1000)
                };
                let fill = tc
                    .attr("table:style-name")
                    .and_then(|n| self.styles.get("table-cell", n, self.in_content))
                    .and_then(|s| s.cell_fill);
                for _ in 0..rep {
                    cells_seen += 1;
                    if cells_seen > 1_000_000 {
                        return Err(OxiError::limit("cells", "the table has too many cells"));
                    }
                    let mut cell = Cell {
                        blocks: blocks.clone(),
                        col_span: span("table:number-columns-spanned"),
                        row_span: span("table:number-rows-spanned"),
                        fill,
                        align: Align::Left,
                        borders: oxi_core::ir::CellBorders::default(),
                        ..Cell::default()
                    };
                    util::lift_cell_align(&mut cell);
                    row.push(cell);
                }
            }
            let rep = tr
                .attr("table:number-rows-repeated")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .min(if row.iter().all(|c| c.blocks.is_empty()) {
                    4
                } else {
                    1024
                });
            for _ in 0..rep {
                rows.push(row.clone());
                if is_header && header_open {
                    header_rows += 1;
                } else {
                    header_open = false;
                }
            }
        }
        Ok(DocTable {
            widths,
            header_rows,
            rows,
            borders: None,
            ..DocTable::default()
        })
    }
}

fn para_style(p: &PP) -> ParaStyle {
    ParaStyle {
        align: p.align.unwrap_or_default(),
        indent_left: p.left.unwrap_or(0.0),
        indent_right: p.right.unwrap_or(0.0),
        indent_first: p.first.unwrap_or(0.0),
        space_before: p.before.unwrap_or(0.0),
        space_after: p.after.unwrap_or(0.0),
        line_height: p.line,
        keep_with_next: p.keep.unwrap_or(false),
        page_break_before: p.brk.unwrap_or(false),
        tabs: Vec::new(),
        section_start: None,
    }
}

fn text_style(t: &TP) -> TextStyle {
    TextStyle {
        bold: t.bold == Some(true),
        italic: t.italic == Some(true),
        underline: t.underline == Some(true),
        strike: t.strike == Some(true),
        superscript: t.sup == Some(true),
        subscript: t.sub == Some(true),
        small_caps: t.small_caps == Some(true),
        code: false,
        font: t.font.clone(),
        size: t.size,
        color: t.color.flatten(),
        highlight: t.bg.flatten(),
        letter_spacing: None,
    }
}

// ---------------------------------------------------------------- writer

#[derive(Default)]
struct Autos {
    prefix: &'static str,
    paras: BTreeMap<String, String>, // key -> name
    texts: BTreeMap<String, String>,
    cells: BTreeMap<String, String>,
    xml: String,
    fonts: BTreeSet<String>,
}

impl Autos {
    fn para(&mut self, parent: &str, p: &ParaStyle) -> String {
        let props = para_props_xml(p);
        if props.is_empty() {
            return parent.to_string();
        }
        let key = format!("{parent}|{props}");
        if let Some(n) = self.paras.get(&key) {
            return n.clone();
        }
        let name = format!("{}P{}", self.prefix, self.paras.len() + 1);
        self.xml.push_str(&format!(
            "<style:style style:name=\"{name}\" style:family=\"paragraph\" style:parent-style-name=\"{parent}\"><style:paragraph-properties{props}/></style:style>"
        ));
        self.paras.insert(key, name.clone());
        name
    }

    fn text(&mut self, s: &TextStyle) -> Option<String> {
        let mut plain = s.clone();
        plain.code = false;
        let props = text_props_xml(&plain);
        let parent = if s.code { Some("Source_20_Text") } else { None };
        if props.is_empty() {
            return parent.map(str::to_string);
        }
        if let Some(f) = &s.font {
            self.fonts.insert(f.clone());
        }
        let key = format!("{parent:?}|{props}");
        if let Some(n) = self.texts.get(&key) {
            return Some(n.clone());
        }
        let name = format!("{}T{}", self.prefix, self.texts.len() + 1);
        let parent_attr = parent
            .map(|p| format!(" style:parent-style-name=\"{p}\""))
            .unwrap_or_default();
        self.xml.push_str(&format!(
            "<style:style style:name=\"{name}\" style:family=\"text\"{parent_attr}><style:text-properties{props}/></style:style>"
        ));
        self.texts.insert(key, name.clone());
        Some(name)
    }

    fn cell(&mut self, fill: Option<&Color>) -> String {
        let key = fill.map(util::color_hex).unwrap_or_default();
        if let Some(n) = self.cells.get(&key) {
            return n.clone();
        }
        let name = format!("{}Ce{}", self.prefix, self.cells.len() + 1);
        let bg = fill
            .map(|c| format!(" fo:background-color=\"#{}\"", util::color_hex(c)))
            .unwrap_or_default();
        self.xml.push_str(&format!(
            "<style:style style:name=\"{name}\" style:family=\"table-cell\"><style:table-cell-properties{bg} fo:padding=\"2pt\" fo:border=\"0.5pt solid #000000\"/></style:style>"
        ));
        self.cells.insert(key, name.clone());
        name
    }
}

fn para_props_xml(p: &ParaStyle) -> String {
    let mut s = String::new();
    if p.align != Align::Left {
        let a = match p.align {
            Align::Center => "center",
            Align::Right => "end",
            Align::Justify => "justify",
            Align::Left => "start",
        };
        s.push_str(&format!(" fo:text-align=\"{a}\""));
    }
    for (k, v) in [
        ("fo:margin-left", p.indent_left),
        ("fo:margin-right", p.indent_right),
        ("fo:text-indent", p.indent_first),
        ("fo:margin-top", p.space_before),
        ("fo:margin-bottom", p.space_after),
    ] {
        if v != 0.0 {
            s.push_str(&format!(" {k}=\"{}pt\"", num(v)));
        }
    }
    if let Some(l) = p.line_height {
        s.push_str(&format!(" fo:line-height=\"{}%\"", num(l * 100.0)));
    }
    if p.keep_with_next {
        s.push_str(" fo:keep-with-next=\"always\"");
    }
    if p.page_break_before {
        s.push_str(" fo:break-before=\"page\"");
    }
    s
}

fn text_props_xml(t: &TextStyle) -> String {
    let mut s = String::new();
    if t.bold {
        s.push_str(" fo:font-weight=\"bold\"");
    }
    if t.italic {
        s.push_str(" fo:font-style=\"italic\"");
    }
    if t.underline {
        s.push_str(" style:text-underline-style=\"solid\" style:text-underline-width=\"auto\" style:text-underline-color=\"font-color\"");
    }
    if t.strike {
        s.push_str(" style:text-line-through-style=\"solid\"");
    }
    if t.superscript {
        s.push_str(" style:text-position=\"super 58%\"");
    } else if t.subscript {
        s.push_str(" style:text-position=\"sub 58%\"");
    }
    if t.small_caps {
        s.push_str(" fo:font-variant=\"small-caps\"");
    }
    if let Some(f) = &t.font {
        s.push_str(&format!(" style:font-name=\"{}\"", util::xml_escape(f)));
    }
    if let Some(sz) = t.size {
        s.push_str(&format!(" fo:font-size=\"{}pt\"", num(sz)));
    }
    if let Some(c) = &t.color {
        s.push_str(&format!(" fo:color=\"#{}\"", util::color_hex(c)));
    }
    if let Some(c) = &t.highlight {
        s.push_str(&format!(" fo:background-color=\"#{}\"", util::color_hex(c)));
    }
    s
}

struct OdtWriter<'a> {
    doc: &'a Doc,
    names: &'a [String],
    autos: Autos,
    image_n: u32,
    note_n: u32,
    table_n: u32,
    col_styles: String,
    /// List styles written so far (their XML to name), so equal lists share one.
    list_styles: BTreeMap<String, String>,
    /// Writing headers and footers (styles.xml): lists use the shared LBul and LNum.
    furniture: bool,
    /// Each heading's anchor, written as a `text:bookmark`.
    anchors: util::HeadingAnchors,
}

#[derive(Clone, Copy, PartialEq)]
enum Wcx {
    Body,
    Quote,
    Note,
}

impl OdtWriter<'_> {
    fn blocks(&mut self, w: &mut Writer, blocks: &[Block], cx: Wcx, cell: Option<Align>) {
        for b in blocks {
            self.block(w, b, cx, cell);
        }
    }

    fn block(&mut self, w: &mut Writer, b: &Block, cx: Wcx, cell: Option<Align>) {
        match b {
            Block::Para { style, inlines } => {
                let parent = match cx {
                    Wcx::Body => "Standard",
                    Wcx::Quote => "Quotations",
                    Wcx::Note => "Footnote",
                };
                let mut st = style.clone();
                if let Some(a) = cell {
                    st.align = util::effective_align(st.align, a);
                }
                let name = self.autos.para(parent, &st);
                w.open("text:p", &[("text:style-name", &name)]);
                self.inlines(w, inlines);
                w.close("text:p");
            }
            Block::Heading { level, inlines } => {
                let l = level.clamp(&1, &6).to_string();
                let st = format!("Heading_20_{l}");
                w.open(
                    "text:h",
                    &[("text:style-name", &st), ("text:outline-level", &l)],
                );
                if let Some(id) = self.anchors.get(b) {
                    w.empty("text:bookmark", &[("text:name", id)]);
                }
                self.inlines(w, inlines);
                w.close("text:h");
            }
            Block::List { .. } => self.list(w, b, &[], cell),
            Block::Table(t) => self.table(w, t),
            Block::Code { text, .. } => {
                w.open("text:p", &[("text:style-name", "Preformatted_20_Text")]);
                let mut prev_space = true;
                write_text(w, text, &mut prev_space);
                w.close("text:p");
            }
            Block::Quote(inner) => {
                let c = if cx == Wcx::Note {
                    Wcx::Note
                } else {
                    Wcx::Quote
                };
                self.blocks(w, inner, c, cell);
            }
            Block::Rule => w.empty("text:p", &[("text:style-name", "Horizontal_20_Line")]),
            Block::PageBreak => w.empty("text:p", &[("text:style-name", "Page_20_Break")]),
        }
    }

    /// A list and the lists nested in it. `outer` are the enclosing lists, outermost first.
    fn list(&mut self, w: &mut Writer, list: &Block, outer: &[&Block], cell: Option<Align>) {
        let Block::List {
            ordered,
            start,
            items,
            ..
        } = list
        else {
            return;
        };
        let (ordered, start) = (*ordered, *start);
        let style = if self.furniture {
            (if ordered { "LNum" } else { "LBul" }).to_string()
        } else {
            self.list_style(list, outer)
        };
        let mut chain: Vec<&Block> = outer.to_vec();
        chain.push(list);
        w.open("text:list", &[("text:style-name", &style)]);
        for (n, item) in items.iter().enumerate() {
            if n == 0 && ordered && start != 1 {
                w.open(
                    "text:list-item",
                    &[("text:start-value", &start.to_string())],
                );
            } else {
                w.open("text:list-item", &[]);
            }
            for b in item {
                match b {
                    Block::List { .. } => self.list(w, b, &chain, cell),
                    other => self.block(w, other, Wcx::Body, cell),
                }
            }
            w.close("text:list-item");
        }
        w.close("text:list");
    }

    /// The name of a list style for `list` nested in `outer`: the enclosing lists' levels, this
    /// list's own level, and deeper levels from the first list nested at each depth, so the
    /// list looks right whether a reader takes the outermost list's style or each list's own.
    fn list_style(&mut self, list: &Block, outer: &[&Block]) -> String {
        const MAX: usize = 10;
        let mut levels: Vec<Option<&Block>> = vec![None; MAX];
        for (d, b) in outer.iter().enumerate().take(MAX) {
            levels[d] = Some(b);
        }
        fn deeper<'b>(b: &'b Block, depth: usize, levels: &mut [Option<&'b Block>]) {
            if depth >= levels.len() {
                return;
            }
            if levels[depth].is_none() {
                levels[depth] = Some(b);
            }
            if let Block::List { items, .. } = b {
                for item in items {
                    for inner in item {
                        if matches!(inner, Block::List { .. }) {
                            deeper(inner, depth + 1, levels);
                        }
                    }
                }
            }
        }
        let depth = outer.len().min(MAX - 1);
        levels[depth] = None;
        deeper(list, depth, &mut levels);
        let mut xml = String::new();
        for (d, slot) in levels.iter().enumerate() {
            xml.push_str(&list_level_xml(d + 1, *slot));
        }
        if let Some(name) = self.list_styles.get(&xml) {
            return name.clone();
        }
        let name = format!("L{}", self.list_styles.len() + 1);
        self.col_styles.push_str(&format!(
            "<text:list-style style:name=\"{name}\">{xml}</text:list-style>"
        ));
        self.list_styles.insert(xml, name.clone());
        name
    }

    fn table(&mut self, w: &mut Writer, t: &DocTable) {
        self.table_n += 1;
        let tname = format!("Table{}", self.table_n);
        let ncols = util::grid_width(&t.rows).max(t.widths.len()).max(1);
        let total: f32 = t.widths.iter().sum();
        let table_style = format!("{tname}S");
        let width_attr = if total > 0.0 {
            format!(" style:width=\"{}pt\" table:align=\"left\"", num(total))
        } else {
            " table:align=\"margins\"".to_string()
        };
        self.col_styles.push_str(&format!(
            "<style:style style:name=\"{table_style}\" style:family=\"table\"><style:table-properties{width_attr}/></style:style>"
        ));
        w.open(
            "table:table",
            &[("table:name", &tname), ("table:style-name", &table_style)],
        );
        for c in 0..ncols {
            match t.widths.get(c) {
                Some(width) => {
                    let cs = format!("{tname}.C{}", c + 1);
                    self.col_styles.push_str(&format!(
                        "<style:style style:name=\"{cs}\" style:family=\"table-column\"><style:table-column-properties style:column-width=\"{}pt\"/></style:style>",
                        num(*width)
                    ));
                    w.empty("table:table-column", &[("table:style-name", &cs)]);
                }
                None => w.empty("table:table-column", &[]),
            }
        }
        let pos = util::grid_positions(&t.rows);
        let mut covered: BTreeSet<(usize, usize)> = BTreeSet::new();
        for (r, (row, cols)) in t.rows.iter().zip(&pos).enumerate() {
            for (c, col) in row.iter().zip(cols) {
                for dr in 0..c.row_span.max(1) as usize {
                    for dc in 0..c.col_span.max(1) as usize {
                        if dr > 0 || dc > 0 {
                            covered.insert((r + dr, col + dc));
                        }
                    }
                }
            }
        }
        let header = t.header_rows.min(t.rows.len());
        for (r, (row, cols)) in t.rows.iter().zip(&pos).enumerate() {
            if r == 0 && header > 0 {
                w.open("table:table-header-rows", &[]);
            }
            w.open("table:table-row", &[]);
            let mut by_col: BTreeMap<usize, &Cell> = BTreeMap::new();
            for (c, col) in row.iter().zip(cols) {
                by_col.insert(*col, c);
            }
            for col in 0..ncols {
                if let Some(cell) = by_col.get(&col) {
                    let cs = self.autos.cell(cell.fill.as_ref());
                    let mut attrs: Vec<(String, String)> = vec![
                        ("table:style-name".into(), cs),
                        ("office:value-type".into(), "string".into()),
                    ];
                    if cell.col_span > 1 {
                        attrs.push((
                            "table:number-columns-spanned".into(),
                            cell.col_span.to_string(),
                        ));
                    }
                    if cell.row_span > 1 {
                        attrs.push((
                            "table:number-rows-spanned".into(),
                            cell.row_span.to_string(),
                        ));
                    }
                    let a: Vec<(&str, &str)> = attrs
                        .iter()
                        .map(|(k, v)| (k.as_str(), v.as_str()))
                        .collect();
                    w.open("table:table-cell", &a);
                    self.blocks(w, &cell.blocks, Wcx::Body, Some(cell.align));
                    w.close("table:table-cell");
                } else if covered.contains(&(r, col)) {
                    w.empty("table:covered-table-cell", &[]);
                } else {
                    w.empty("table:table-cell", &[]);
                }
            }
            w.close("table:table-row");
            if header > 0 && r + 1 == header {
                w.close("table:table-header-rows");
            }
        }
        w.close("table:table");
    }

    fn inlines(&mut self, w: &mut Writer, list: &[Inline]) {
        let mut prev_space = true;
        for i in list {
            self.inline(w, i, &mut prev_space);
        }
    }

    fn inline(&mut self, w: &mut Writer, i: &Inline, prev_space: &mut bool) {
        match i {
            Inline::Text { text, style } => match self.autos.text(style) {
                Some(name) => {
                    w.open("text:span", &[("text:style-name", &name)]);
                    write_text(w, text, prev_space);
                    w.close("text:span");
                }
                None => write_text(w, text, prev_space),
            },
            Inline::Link { url, inlines } => {
                w.open("text:a", &[("xlink:type", "simple"), ("xlink:href", url)]);
                for x in inlines {
                    self.inline(w, x, prev_space);
                }
                w.close("text:a");
            }
            Inline::LineBreak => {
                w.empty("text:line-break", &[]);
                *prev_space = true;
            }
            Inline::Field(Field::PageNumber) => {
                w.leaf("text:page-number", &[("text:select-page", "current")], "1");
                *prev_space = false;
            }
            Inline::Field(Field::PageCount) => {
                w.leaf("text:page-count", &[], "1");
                *prev_space = false;
            }
            Inline::Footnote(blocks) => {
                self.note_n += 1;
                let id = format!("ftn{}", self.note_n);
                w.open(
                    "text:note",
                    &[("text:id", &id), ("text:note-class", "footnote")],
                );
                w.leaf("text:note-citation", &[], &self.note_n.to_string());
                w.open("text:note-body", &[]);
                self.blocks(w, blocks, Wcx::Note, None);
                w.close("text:note-body");
                w.close("text:note");
                *prev_space = false;
            }
            Inline::Image {
                resource,
                alt,
                width,
                height,
            } => {
                let Some(res) = self.doc.resources.get(*resource) else {
                    return;
                };
                let name = self.names.get(*resource).cloned().unwrap_or_default();
                let (iw, ih) = util::image_size_pt(&res.data);
                let (wpt, hpt) = match (width, height) {
                    (Some(w), Some(h)) => (*w, *h),
                    (Some(w), None) => (*w, *w * ih / iw.max(1.0)),
                    (None, Some(h)) => (*h * iw / ih.max(1.0), *h),
                    (None, None) => (iw, ih),
                };
                self.image_n += 1;
                let fname = format!("Image{}", self.image_n);
                let (ws, hs) = (format!("{}pt", num(wpt)), format!("{}pt", num(hpt)));
                w.open(
                    "draw:frame",
                    &[
                        ("draw:name", &fname),
                        ("text:anchor-type", "as-char"),
                        ("svg:width", &ws),
                        ("svg:height", &hs),
                        ("draw:z-index", "0"),
                    ],
                );
                let href = format!("Pictures/{name}");
                w.empty(
                    "draw:image",
                    &[
                        ("xlink:href", &href),
                        ("xlink:type", "simple"),
                        ("xlink:show", "embed"),
                        ("xlink:actuate", "onLoad"),
                    ],
                );
                if !alt.is_empty() {
                    w.leaf("svg:desc", &[], alt);
                }
                w.close("draw:frame");
                *prev_space = false;
            }
        }
    }
}

/// Write text with ODF whitespace rules: runs of spaces as `text:s`, tabs and newlines as elements.
fn write_text(w: &mut Writer, text: &str, prev_space: &mut bool) {
    let mut buf = String::new();
    let mut spaces = 0usize;
    let flush_spaces = |w: &mut Writer, buf: &mut String, spaces: &mut usize, prev: &mut bool| {
        if *spaces == 0 {
            return;
        }
        let mut n = *spaces;
        if !*prev {
            buf.push(' ');
            n -= 1;
        }
        if !buf.is_empty() {
            w.text(buf);
            buf.clear();
        }
        if n == 1 {
            w.empty("text:s", &[]);
        } else if n > 1 {
            w.empty("text:s", &[("text:c", &n.to_string())]);
        }
        *spaces = 0;
        *prev = true;
    };
    for ch in text.chars() {
        match ch {
            ' ' => spaces += 1,
            '\t' | '\n' => {
                flush_spaces(w, &mut buf, &mut spaces, prev_space);
                if !buf.is_empty() {
                    w.text(&buf);
                    buf.clear();
                }
                if ch == '\t' {
                    w.empty("text:tab", &[]);
                } else {
                    w.empty("text:line-break", &[]);
                }
                *prev_space = true;
            }
            '\r' => {}
            c => {
                flush_spaces(w, &mut buf, &mut spaces, prev_space);
                buf.push(c);
                *prev_space = false;
            }
        }
    }
    flush_spaces(w, &mut buf, &mut spaces, prev_space);
    if !buf.is_empty() {
        w.text(&buf);
    }
}

const NS: &[(&str, &str)] = &[
    (
        "xmlns:office",
        "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
    ),
    (
        "xmlns:style",
        "urn:oasis:names:tc:opendocument:xmlns:style:1.0",
    ),
    (
        "xmlns:text",
        "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
    ),
    (
        "xmlns:table",
        "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
    ),
    (
        "xmlns:draw",
        "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0",
    ),
    (
        "xmlns:fo",
        "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0",
    ),
    ("xmlns:xlink", "http://www.w3.org/1999/xlink"),
    ("xmlns:dc", "http://purl.org/dc/elements/1.1/"),
    (
        "xmlns:meta",
        "urn:oasis:names:tc:opendocument:xmlns:meta:1.0",
    ),
    (
        "xmlns:svg",
        "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0",
    ),
];

fn root_open(w: &mut Writer, tag: &str) {
    let mut attrs: Vec<(&str, &str)> = NS.to_vec();
    attrs.push(("office:version", "1.3"));
    w.open(tag, &attrs);
}

fn font_decls(fonts: &BTreeSet<String>) -> String {
    let mut s = String::from("<office:font-face-decls>");
    for f in fonts {
        let e = util::xml_escape(f);
        s.push_str(&format!(
            "<style:font-face style:name=\"{e}\" svg:font-family=\"'{e}'\"/>"
        ));
    }
    s.push_str("</office:font-face-decls>");
    s
}

/// `Doc` to ODT.
pub fn encode(ctx: &Ctx, doc: &Doc) -> Result<Vec<u8>> {
    let names = crate::docx::write::unique_names(&doc.resources);
    let mut wr = OdtWriter {
        doc,
        names: &names,
        autos: Autos::default(),
        image_n: 0,
        note_n: 0,
        table_n: 0,
        col_styles: String::new(),
        list_styles: BTreeMap::new(),
        furniture: false,
        anchors: util::HeadingAnchors::new(doc),
    };
    let mut body = Writer::default();
    wr.blocks(&mut body, &doc.blocks, Wcx::Body, None);
    ctx.check_cancelled()?;
    let content_autos = std::mem::replace(
        &mut wr.autos,
        Autos {
            prefix: "M",
            ..Autos::default()
        },
    );
    wr.furniture = true;
    let mut header = Writer::default();
    wr.blocks(&mut header, &doc.header, Wcx::Body, None);
    let mut footer = Writer::default();
    wr.blocks(&mut footer, &doc.footer, Wcx::Body, None);
    let styles_autos = std::mem::take(&mut wr.autos);
    let mut fonts = content_autos.fonts.clone();
    fonts.extend(styles_autos.fonts.iter().cloned());
    fonts.insert("Liberation Serif".into());
    fonts.insert("Liberation Mono".into());

    // content.xml
    let mut c = Writer::with_decl();
    root_open(&mut c, "office:document-content");
    c.raw(&font_decls(&fonts));
    c.raw("<office:automatic-styles>");
    c.raw(&wr.col_styles);
    c.raw(&content_autos.xml);
    c.raw(LIST_STYLES);
    c.raw("</office:automatic-styles><office:body><office:text>");
    c.raw(&body.out);
    c.raw("</office:text></office:body>");
    c.close("office:document-content");

    // styles.xml
    let p = &doc.page;
    let mut s = Writer::with_decl();
    root_open(&mut s, "office:document-styles");
    s.raw(&font_decls(&fonts));
    s.raw(STYLES);
    s.raw("<office:automatic-styles>");
    let columns = if p.columns > 1 {
        format!(
            "<style:columns fo:column-count=\"{}\" fo:column-gap=\"18pt\"/>",
            p.columns
        )
    } else {
        String::new()
    };
    s.raw(&format!(
        "<style:page-layout style:name=\"pm1\"><style:page-layout-properties fo:page-width=\"{}pt\" fo:page-height=\"{}pt\" style:print-orientation=\"{}\" fo:margin-top=\"{}pt\" fo:margin-right=\"{}pt\" fo:margin-bottom=\"{}pt\" fo:margin-left=\"{}pt\">{columns}</style:page-layout-properties></style:page-layout>",
        num(p.width),
        num(p.height),
        if p.width > p.height { "landscape" } else { "portrait" },
        num(p.margin_top),
        num(p.margin_right),
        num(p.margin_bottom),
        num(p.margin_left)
    ));
    s.raw(&styles_autos.xml);
    s.raw("</office:automatic-styles><office:master-styles><style:master-page style:name=\"Standard\" style:page-layout-name=\"pm1\">");
    if !doc.header.is_empty() {
        s.raw("<style:header>");
        s.raw(&header.out);
        s.raw("</style:header>");
    }
    if !doc.footer.is_empty() {
        s.raw("<style:footer>");
        s.raw(&footer.out);
        s.raw("</style:footer>");
    }
    s.raw("</style:master-page></office:master-styles>");
    s.close("office:document-styles");

    // meta.xml
    let mut m = Writer::with_decl();
    root_open(&mut m, "office:document-meta");
    m.open("office:meta", &[]);
    m.leaf("meta:generator", &[], GENERATOR);
    if !ctx.strip_metadata {
        let meta = &doc.meta;
        let leaf = |m: &mut Writer, n: &str, v: &Option<String>| {
            if let Some(v) = v {
                m.leaf(n, &[], v);
            }
        };
        leaf(&mut m, "dc:title", &meta.title);
        leaf(&mut m, "dc:subject", &meta.subject);
        leaf(&mut m, "meta:initial-creator", &meta.author);
        for k in &meta.keywords {
            m.leaf("meta:keyword", &[], k);
        }
        leaf(&mut m, "dc:language", &meta.language);
        leaf(&mut m, "meta:creation-date", &meta.created);
        leaf(&mut m, "dc:date", &meta.modified);
    }
    m.close("office:meta");
    m.close("office:document-meta");

    // manifest
    let mut mf = Writer::with_decl();
    mf.open(
        "manifest:manifest",
        &[
            (
                "xmlns:manifest",
                "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0",
            ),
            ("manifest:version", "1.3"),
        ],
    );
    let entry = |mf: &mut Writer, path: &str, ty: &str| {
        mf.empty(
            "manifest:file-entry",
            &[("manifest:full-path", path), ("manifest:media-type", ty)],
        );
    };
    mf.empty(
        "manifest:file-entry",
        &[
            ("manifest:full-path", "/"),
            ("manifest:version", "1.3"),
            (
                "manifest:media-type",
                "application/vnd.oasis.opendocument.text",
            ),
        ],
    );
    entry(&mut mf, "content.xml", "text/xml");
    entry(&mut mf, "styles.xml", "text/xml");
    entry(&mut mf, "meta.xml", "text/xml");
    for (r, name) in doc.resources.iter().zip(&names) {
        entry(&mut mf, &format!("Pictures/{name}"), &r.mime);
    }
    mf.close("manifest:manifest");

    let mut z = ZipOut::new();
    z.add_stored("mimetype", b"application/vnd.oasis.opendocument.text")?;
    z.add("content.xml", c.out.as_bytes())?;
    z.add("styles.xml", s.out.as_bytes())?;
    z.add("meta.xml", m.out.as_bytes())?;
    for (r, name) in doc.resources.iter().zip(&names) {
        z.add(&format!("Pictures/{name}"), &r.data)?;
    }
    z.add("META-INF/manifest.xml", mf.out.as_bytes())?;
    z.finish()
}

/// One level of a list style: the list at that depth (`None`: the default bullet).
fn list_level_xml(level: usize, list: Option<&Block>) -> String {
    use oxi_core::ir::NumberFormat;
    const BULLETS: [&str; 3] = ["\u{2022}", "\u{25E6}", "\u{25AA}"];
    let props = format!(
        "<style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"{}pt\"/></style:list-level-properties>",
        18 + 18 * level
    );
    match list {
        Some(Block::List {
            ordered: true,
            style,
            ..
        }) => {
            let format = match style.format {
                NumberFormat::Decimal => "1",
                NumberFormat::DecimalZero => "01, 02, 03, ...",
                NumberFormat::LowerRoman => "i",
                NumberFormat::UpperRoman => "I",
                NumberFormat::LowerLetter => "a",
                NumberFormat::UpperLetter => "A",
                NumberFormat::None => "",
            };
            // A label template `(%1)` or `%1.%2.`: text before the first counter, text after
            // the last, and how many levels it shows.
            let (prefix, suffix, shown) = label_parts(&style.label);
            let mut attrs = format!(
                "text:level=\"{level}\" style:num-format=\"{}\"",
                xml_attr(format)
            );
            if !prefix.is_empty() {
                attrs.push_str(&format!(" style:num-prefix=\"{}\"", xml_attr(&prefix)));
            }
            if !suffix.is_empty() {
                attrs.push_str(&format!(" style:num-suffix=\"{}\"", xml_attr(&suffix)));
            }
            if shown > 1 {
                attrs.push_str(&format!(" text:display-levels=\"{shown}\""));
            }
            format!("<text:list-level-style-number {attrs}>{props}</text:list-level-style-number>")
        }
        other => {
            let bullet = match other {
                Some(Block::List { style, .. }) if !style.bullet.is_empty() => {
                    style.bullet.as_str()
                }
                _ => BULLETS[(level - 1) % 3],
            };
            format!(
                "<text:list-level-style-bullet text:level=\"{level}\" text:bullet-char=\"{}\">{props}</text:list-level-style-bullet>",
                xml_attr(bullet)
            )
        }
    }
}

/// Prefix, suffix and number of counters of a label template; `.` and 1 for the default.
fn label_parts(label: &str) -> (String, String, usize) {
    if label.is_empty() {
        return (String::new(), ".".to_string(), 1);
    }
    let chars: Vec<char> = label.chars().collect();
    let is_counter = |i: usize| {
        chars.get(i) == Some(&'%') && chars.get(i + 1).is_some_and(|d| ('1'..='9').contains(d))
    };
    let first = (0..chars.len()).find(|&i| is_counter(i));
    let last = (0..chars.len()).rev().find(|&i| is_counter(i));
    match (first, last) {
        (Some(a), Some(b)) => {
            let shown = (0..chars.len()).filter(|&i| is_counter(i)).count();
            let prefix: String = chars.get(..a).unwrap_or(&[]).iter().collect();
            let suffix: String = chars.get(b + 2..).unwrap_or(&[]).iter().collect();
            (
                prefix.replace("%%", "%"),
                suffix.replace("%%", "%"),
                shown.min(10),
            )
        }
        _ => (label.replace("%%", "%"), String::new(), 1),
    }
}

fn xml_attr(s: &str) -> String {
    util::xml_escape(s)
}

const LIST_STYLES: &str = concat!(
    "<text:list-style style:name=\"LBul\">",
    "<text:list-level-style-bullet text:level=\"1\" text:bullet-char=\"\u{2022}\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"36pt\"/></style:list-level-properties></text:list-level-style-bullet>",
    "<text:list-level-style-bullet text:level=\"2\" text:bullet-char=\"\u{25E6}\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"54pt\"/></style:list-level-properties></text:list-level-style-bullet>",
    "<text:list-level-style-bullet text:level=\"3\" text:bullet-char=\"\u{25AA}\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"72pt\"/></style:list-level-properties></text:list-level-style-bullet>",
    "<text:list-level-style-bullet text:level=\"4\" text:bullet-char=\"\u{2022}\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"90pt\"/></style:list-level-properties></text:list-level-style-bullet>",
    "<text:list-level-style-bullet text:level=\"5\" text:bullet-char=\"\u{25E6}\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"108pt\"/></style:list-level-properties></text:list-level-style-bullet>",
    "</text:list-style>",
    "<text:list-style style:name=\"LNum\">",
    "<text:list-level-style-number text:level=\"1\" style:num-suffix=\".\" style:num-format=\"1\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"36pt\"/></style:list-level-properties></text:list-level-style-number>",
    "<text:list-level-style-number text:level=\"2\" style:num-suffix=\".\" style:num-format=\"a\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"54pt\"/></style:list-level-properties></text:list-level-style-number>",
    "<text:list-level-style-number text:level=\"3\" style:num-suffix=\".\" style:num-format=\"i\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"72pt\"/></style:list-level-properties></text:list-level-style-number>",
    "<text:list-level-style-number text:level=\"4\" style:num-suffix=\".\" style:num-format=\"1\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"90pt\"/></style:list-level-properties></text:list-level-style-number>",
    "<text:list-level-style-number text:level=\"5\" style:num-suffix=\".\" style:num-format=\"a\"><style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" fo:text-indent=\"-18pt\" fo:margin-left=\"108pt\"/></style:list-level-properties></text:list-level-style-number>",
    "</text:list-style>"
);

const STYLES: &str = concat!(
    "<office:styles>",
    "<style:default-style style:family=\"paragraph\"><style:text-properties style:font-name=\"Liberation Serif\" fo:font-size=\"11pt\" fo:language=\"en\" fo:country=\"US\"/></style:default-style>",
    "<style:style style:name=\"Standard\" style:family=\"paragraph\" style:class=\"text\"/>",
    "<style:style style:name=\"Heading\" style:family=\"paragraph\" style:parent-style-name=\"Standard\" style:class=\"text\"><style:paragraph-properties fo:margin-top=\"12pt\" fo:margin-bottom=\"6pt\" fo:keep-with-next=\"always\"/><style:text-properties fo:font-weight=\"bold\"/></style:style>",
    "<style:style style:name=\"Heading_20_1\" style:display-name=\"Heading 1\" style:family=\"paragraph\" style:parent-style-name=\"Heading\" style:default-outline-level=\"1\"><style:text-properties fo:font-size=\"18pt\"/></style:style>",
    "<style:style style:name=\"Heading_20_2\" style:display-name=\"Heading 2\" style:family=\"paragraph\" style:parent-style-name=\"Heading\" style:default-outline-level=\"2\"><style:text-properties fo:font-size=\"15pt\"/></style:style>",
    "<style:style style:name=\"Heading_20_3\" style:display-name=\"Heading 3\" style:family=\"paragraph\" style:parent-style-name=\"Heading\" style:default-outline-level=\"3\"><style:text-properties fo:font-size=\"13pt\"/></style:style>",
    "<style:style style:name=\"Heading_20_4\" style:display-name=\"Heading 4\" style:family=\"paragraph\" style:parent-style-name=\"Heading\" style:default-outline-level=\"4\"><style:text-properties fo:font-size=\"12pt\" fo:font-style=\"italic\"/></style:style>",
    "<style:style style:name=\"Heading_20_5\" style:display-name=\"Heading 5\" style:family=\"paragraph\" style:parent-style-name=\"Heading\" style:default-outline-level=\"5\"><style:text-properties fo:font-size=\"11pt\"/></style:style>",
    "<style:style style:name=\"Heading_20_6\" style:display-name=\"Heading 6\" style:family=\"paragraph\" style:parent-style-name=\"Heading\" style:default-outline-level=\"6\"><style:text-properties fo:font-size=\"11pt\" fo:font-style=\"italic\"/></style:style>",
    "<style:style style:name=\"Quotations\" style:family=\"paragraph\" style:parent-style-name=\"Standard\" style:class=\"html\"><style:paragraph-properties fo:margin-left=\"36pt\" fo:margin-right=\"36pt\"/></style:style>",
    "<style:style style:name=\"Preformatted_20_Text\" style:display-name=\"Preformatted Text\" style:family=\"paragraph\" style:parent-style-name=\"Standard\" style:class=\"html\"><style:paragraph-properties fo:background-color=\"#f4f4f4\"/><style:text-properties style:font-name=\"Liberation Mono\" fo:font-size=\"10pt\"/></style:style>",
    "<style:style style:name=\"Footnote\" style:family=\"paragraph\" style:parent-style-name=\"Standard\" style:class=\"extra\"><style:text-properties fo:font-size=\"10pt\"/></style:style>",
    "<style:style style:name=\"Horizontal_20_Line\" style:display-name=\"Horizontal Line\" style:family=\"paragraph\" style:parent-style-name=\"Standard\" style:class=\"html\"><style:paragraph-properties fo:margin-bottom=\"6pt\" fo:border-bottom=\"0.5pt solid #808080\" fo:padding=\"0pt\"/><style:text-properties fo:font-size=\"6pt\"/></style:style>",
    "<style:style style:name=\"Page_20_Break\" style:display-name=\"Page Break\" style:family=\"paragraph\" style:parent-style-name=\"Standard\"><style:paragraph-properties fo:break-before=\"page\"/></style:style>",
    "<style:style style:name=\"Source_20_Text\" style:display-name=\"Source Text\" style:family=\"text\"><style:text-properties style:font-name=\"Liberation Mono\"/></style:style>",
    "</office:styles>"
);

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use oxi_core::ir::NumberFormat;
    use std::sync::Arc;

    fn levels(xml: &str) -> BTreeMap<u32, ListLevel> {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let root = crate::xml::parse(&ctx, xml.as_bytes(), "styles").unwrap();
        parse_list_style(&root)
    }

    const NS: &str = r#"xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0""#;

    #[test]
    fn list_levels_keep_formats_and_labels() {
        let l = levels(&format!(
            r#"<text:list-style {NS} style:name="L1">
<text:list-level-style-number text:level="1" style:num-format="I" style:num-prefix="(" style:num-suffix=")"/>
<text:list-level-style-number text:level="2" style:num-format="1" style:num-suffix="." text:display-levels="2"/>
<text:list-level-style-number text:level="3" style:num-format="1" style:num-suffix="."/>
<text:list-level-style-bullet text:level="4" text:bullet-char="–"/>
<text:list-level-style-bullet text:level="5" text:bullet-char="&#xE00A;"/>
<text:list-level-style-bullet text:level="6" text:bullet-char="•"/>
</text:list-style>"#
        ));
        assert!(l[&1].ordered);
        assert_eq!(l[&1].style.format, NumberFormat::UpperRoman);
        assert_eq!(l[&1].style.label, "(%1)");
        assert_eq!(l[&2].style.label, "%1.%2.");
        // A plain "3." is the renderer's own numbering.
        assert_eq!(l[&3].style, oxi_core::ir::ListStyle::default());
        assert!(!l[&4].ordered);
        assert_eq!(l[&4].style.bullet, "–");
        // Symbol-font bullets stay default; a bullet is default only at its own depth
        // (• ◦ ▪ by level), so • at level 6 (default ▪) is kept.
        assert!(l[&5].style.bullet.is_empty());
        assert_eq!(l[&6].style.bullet, "•");
        let d = levels(&format!(
            r#"<text:list-style {NS} style:name="L2">
<text:list-level-style-bullet text:level="1" text:bullet-char="●"/>
<text:list-level-style-bullet text:level="2" text:bullet-char="◦"/>
<text:list-level-style-bullet text:level="3" text:bullet-char="•"/>
</text:list-style>"#
        ));
        assert!(d[&1].style.bullet.is_empty());
        assert!(d[&2].style.bullet.is_empty());
        assert_eq!(d[&3].style.bullet, "•");
    }

    #[test]
    fn hostile_list_levels_are_bounded() {
        let l = levels(&format!(
            r#"<text:list-style {NS} style:name="L1">
<text:list-level-style-number text:level="99999999999" style:num-format="1"/>
<text:list-level-style-number text:level="0" style:num-format="1"/>
<text:list-level-style-number text:level="10" style:num-format="a" text:display-levels="500" style:num-prefix="%9%9%9"/>
</text:list-style>"#
        ));
        assert_eq!(l.len(), 1);
        assert_eq!(l[&10].style.label, "999%1.%2.%3.%4.%5.%6.%7.%8.%9");
    }
}
