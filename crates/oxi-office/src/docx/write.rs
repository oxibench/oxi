//! `Doc` to DOCX.
//!
//! The output is a minimal, schema-ordered WordprocessingML package that Word
//! and LibreOffice open: document, styles, numbering, footnotes, one default
//! header and footer, settings and document properties. Every paragraph carries
//! its formatting directly, so reading the file back gives the same `Doc`.

use crate::container::ZipOut;
use crate::util::{self, color_hex, twips};
use crate::xml::Writer;
use oxi_core::ir::{
    Align, Block, Border, Cell, Color, Doc, DocTable, Field, Inline, ListStyle, NumberFormat,
    PageSetup, ParaStyle, Resource, TabAlign, TabLeader, TextStyle,
};
use oxi_core::{Ctx, Result};
use std::collections::BTreeMap;

const NS_W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_WP: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const NS_A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_PIC: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// Marker in `docProps/app.xml`; the reader then ignores the display-only document defaults.
pub const APP_NAME: &str = "Oxibench";

/// Space before and after (twips) of the writer's built-in heading styles 1 to 6.
const HEADING_SPACING: [(i64, i64); 6] = [
    (360, 120),
    (240, 120),
    (240, 80),
    (200, 80),
    (200, 80),
    (200, 80),
];

/// The paragraph formatting the writer's built-in style for heading `level`
/// gives, as the reader sees it in a package this writer made.
pub fn default_heading_style(level: u8) -> ParaStyle {
    let (before, after) = HEADING_SPACING
        .get(usize::from(level.clamp(1, 6)) - 1)
        .copied()
        .unwrap_or((200, 80));
    ParaStyle {
        space_before: util::from_twips(before),
        space_after: util::from_twips(after),
        keep_with_next: true,
        ..ParaStyle::default()
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Ctxt {
    Body,
    Quote,
    Note,
}

/// One list instance: its own numbering definition.
struct NumDef {
    ordered: bool,
    level: u32,
    start: u32,
    style: ListStyle,
    /// Number formats of the enclosing lists, outermost first.
    parents: Vec<NumberFormat>,
}

struct State<'a> {
    doc: &'a Doc,
    links: BTreeMap<String, String>,
    notes: Vec<String>,
    nums: Vec<NumDef>,
    drawing_id: u32,
    /// Number formats of the lists being written, outermost first.
    list_formats: Vec<NumberFormat>,
    /// Each heading's anchor, written as a bookmark so `#anchor` links jump to it.
    anchors: util::HeadingAnchors,
    bookmark_id: u32,
}

/// Encode a `Doc` as DOCX bytes.
pub fn encode(ctx: &Ctx, doc: &Doc) -> Result<Vec<u8>> {
    util::warn_light_text(ctx, doc);
    let mut st = State {
        doc,
        links: BTreeMap::new(),
        notes: Vec::new(),
        nums: Vec::new(),
        drawing_id: 0,
        list_formats: Vec::new(),
        anchors: util::HeadingAnchors::new(doc),
        bookmark_id: 0,
    };
    let image_names: Vec<String> = unique_names(&doc.resources);

    // Header and footer parts: (part file, relationship id, root tag, body).
    let mut furniture: Vec<(String, String, &'static str, String)> = Vec::new();
    let mut part = |st: &mut State<'_>, blocks: &[Block], tag: &'static str, n: usize| {
        let mut w = Writer::default();
        st.blocks(&mut w, blocks, Ctxt::Body, None)?;
        let kind = if tag == "w:hdr" { "header" } else { "footer" };
        let id = format!("rId{}{n}", if tag == "w:hdr" { "Header" } else { "Footer" });
        furniture.push((format!("{kind}{n}.xml"), id.clone(), tag, w.out));
        Ok::<String, oxi_core::OxiError>(id)
    };
    // References of the first section: (type, relationship id) per kind.
    let mut refs: Vec<(&'static str, &'static str, String)> = Vec::new();
    for (tag, kind, default, first, even) in [
        (
            "w:hdr",
            "w:headerReference",
            &doc.header,
            &doc.header_first,
            &doc.header_even,
        ),
        (
            "w:ftr",
            "w:footerReference",
            &doc.footer,
            &doc.footer_first,
            &doc.footer_even,
        ),
    ] {
        let default_id = if default.is_empty() {
            None
        } else {
            Some(part(&mut st, default, tag, 1)?)
        };
        if let Some(id) = &default_id {
            refs.push((kind, "default", id.clone()));
        }
        for (ty, blocks, n) in [("first", first, 2), ("even", even, 3)] {
            match blocks {
                Some(b) if !b.is_empty() => {
                    let id = part(&mut st, b, tag, n)?;
                    refs.push((kind, ty, id));
                }
                // An empty first or even part: Word leaves that page blank
                // when the section has no reference of that type.
                Some(_) => {}
                // Same as the default, which the other kind's first or even
                // part would otherwise blank.
                None => {
                    if let Some(id) = &default_id {
                        refs.push((kind, ty, id.clone()));
                    }
                }
            }
        }
    }
    let title_page = doc.header_first.is_some() || doc.footer_first.is_some();
    let even_and_odd = doc.header_even.is_some() || doc.footer_even.is_some();
    refs.retain(|(_, ty, _)| match *ty {
        "first" => title_page,
        "even" => even_and_odd,
        _ => true,
    });

    // Body, with one section-ending paragraph per section start.
    let mut body = Writer::default();
    let mut page = doc.page;
    let mut first_section = true;
    for b in &doc.blocks {
        if let Block::Para { style, inlines } = b
            && let Some(next) = style.section_start
        {
            body.open("w:p", &[]);
            body.open("w:pPr", &[]);
            sect_pr(
                &mut body,
                &page,
                if first_section { &refs } else { &[] },
                first_section && title_page,
            );
            body.close("w:pPr");
            body.close("w:p");
            first_section = false;
            page = next;
            if !inlines.is_empty() {
                let mut plain = style.clone();
                plain.section_start = None;
                st.block(
                    &mut body,
                    &Block::Para {
                        style: plain,
                        inlines: inlines.clone(),
                    },
                    Ctxt::Body,
                    None,
                )?;
            }
            continue;
        }
        st.block(&mut body, b, Ctxt::Body, None)?;
    }
    ctx.check_cancelled()?;

    // document.xml
    let mut d = Writer::with_decl();
    d.open(
        "w:document",
        &[
            ("xmlns:w", NS_W),
            ("xmlns:r", NS_R),
            ("xmlns:wp", NS_WP),
            ("xmlns:a", NS_A),
            ("xmlns:pic", NS_PIC),
        ],
    );
    d.open("w:body", &[]);
    d.raw(&body.out);
    // Later sections inherit the first section's headers and footers.
    sect_pr(
        &mut d,
        &page,
        if first_section { &refs } else { &[] },
        first_section && title_page,
    );
    d.close("w:body");
    d.close("w:document");

    // relationships of the main part
    let mut rels = Writer::with_decl();
    rels.open(
        "Relationships",
        &[(
            "xmlns",
            "http://schemas.openxmlformats.org/package/2006/relationships",
        )],
    );
    let rel = |w: &mut Writer, id: &str, kind: &str, target: &str, external: bool| {
        let t = format!("{REL}/{kind}");
        let mut a = vec![("Id", id), ("Type", t.as_str()), ("Target", target)];
        if external {
            a.push(("TargetMode", "External"));
        }
        w.empty("Relationship", &a);
    };
    rel(&mut rels, "rIdStyles", "styles", "styles.xml", false);
    rel(
        &mut rels,
        "rIdNumbering",
        "numbering",
        "numbering.xml",
        false,
    );
    rel(&mut rels, "rIdSettings", "settings", "settings.xml", false);
    rel(
        &mut rels,
        "rIdFootnotes",
        "footnotes",
        "footnotes.xml",
        false,
    );
    for (name, id, tag, _) in &furniture {
        let kind = if *tag == "w:hdr" { "header" } else { "footer" };
        rel(&mut rels, id, kind, name, false);
    }
    for (i, name) in image_names.iter().enumerate() {
        rel(
            &mut rels,
            &format!("rIdImg{i}"),
            "image",
            &format!("media/{name}"),
            false,
        );
    }
    for (url, id) in &st.links {
        rel(&mut rels, id, "hyperlink", url, true);
    }
    rels.close("Relationships");

    // Header and footer parts reference images and links through their own rels.
    let part_rels = |st: &State<'_>| {
        let mut w = Writer::with_decl();
        w.open(
            "Relationships",
            &[(
                "xmlns",
                "http://schemas.openxmlformats.org/package/2006/relationships",
            )],
        );
        for (i, name) in image_names.iter().enumerate() {
            rel(
                &mut w,
                &format!("rIdImg{i}"),
                "image",
                &format!("media/{name}"),
                false,
            );
        }
        for (url, id) in &st.links {
            rel(&mut w, id, "hyperlink", url, true);
        }
        w.close("Relationships");
        w.out
    };

    let mut z = ZipOut::new();
    let part_names: Vec<(String, &'static str)> = furniture
        .iter()
        .map(|(name, _, tag, _)| (name.clone(), *tag))
        .collect();
    z.add(
        "[Content_Types].xml",
        content_types(doc, &part_names).as_bytes(),
    )?;
    z.add("_rels/.rels", root_rels(ctx).as_bytes())?;
    z.add("word/document.xml", d.out.as_bytes())?;
    z.add("word/_rels/document.xml.rels", rels.out.as_bytes())?;
    z.add("word/styles.xml", styles(doc).as_bytes())?;
    z.add("word/settings.xml", settings(even_and_odd).as_bytes())?;
    z.add("word/numbering.xml", numbering(&st.nums).as_bytes())?;
    z.add("word/footnotes.xml", footnotes(&st.notes).as_bytes())?;
    z.add("word/_rels/footnotes.xml.rels", part_rels(&st).as_bytes())?;
    for (name, _, tag, content) in &furniture {
        z.add(&format!("word/{name}"), hdr_ftr(tag, content).as_bytes())?;
        z.add(
            &format!("word/_rels/{name}.rels"),
            part_rels(&st).as_bytes(),
        )?;
    }
    for (res, name) in doc.resources.iter().zip(&image_names) {
        ctx.check_cancelled()?;
        z.add(&format!("word/media/{name}"), &res.data)?;
    }
    if !ctx.strip_metadata {
        z.add("docProps/core.xml", core_props(doc).as_bytes())?;
    }
    z.add("docProps/app.xml", APP.as_bytes())?;
    z.finish()
}

/// A `w:sectPr` for page setup `p` with header and footer references `refs`
/// (`(element, type, relationship id)`).
fn sect_pr(d: &mut Writer, p: &PageSetup, refs: &[(&str, &str, String)], title_page: bool) {
    d.open("w:sectPr", &[]);
    for kind in ["w:headerReference", "w:footerReference"] {
        for (k, ty, id) in refs {
            if *k == kind {
                d.empty(kind, &[("w:type", ty), ("r:id", id)]);
            }
        }
    }
    let (pw, ph) = (twips(p.width).to_string(), twips(p.height).to_string());
    let mut sz: Vec<(&str, &str)> = vec![("w:w", &pw), ("w:h", &ph)];
    if p.width > p.height {
        sz.push(("w:orient", "landscape"));
    }
    d.empty("w:pgSz", &sz);
    let m = |v: f32| twips(v).to_string();
    let (mt, mr, mb, ml) = (
        m(p.margin_top),
        m(p.margin_right),
        m(p.margin_bottom),
        m(p.margin_left),
    );
    d.empty(
        "w:pgMar",
        &[
            ("w:top", &mt),
            ("w:right", &mr),
            ("w:bottom", &mb),
            ("w:left", &ml),
            ("w:header", "708"),
            ("w:footer", "708"),
            ("w:gutter", "0"),
        ],
    );
    let cols = p.columns.max(1).to_string();
    d.empty("w:cols", &[("w:num", &cols), ("w:space", "720")]);
    if title_page {
        d.empty("w:titlePg", &[]);
    }
    d.close("w:sectPr");
}

/// Distinct, container-safe file names for resources, in order.
pub fn unique_names(resources: &[Resource]) -> Vec<String> {
    let mut seen = std::collections::BTreeSet::new();
    resources
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let mut name = util::safe_file_name(&r.name, &r.mime, i);
            if !seen.insert(name.to_ascii_lowercase()) {
                name = format!("{}-{name}", i + 1);
                seen.insert(name.to_ascii_lowercase());
            }
            name
        })
        .collect()
}

impl State<'_> {
    fn blocks(
        &mut self,
        w: &mut Writer,
        blocks: &[Block],
        cx: Ctxt,
        cell_align: Option<Align>,
    ) -> Result<()> {
        for b in blocks {
            self.block(w, b, cx, cell_align)?;
        }
        Ok(())
    }

    fn block(
        &mut self,
        w: &mut Writer,
        b: &Block,
        cx: Ctxt,
        cell_align: Option<Align>,
    ) -> Result<()> {
        match b {
            Block::Para { style, inlines } => {
                let pstyle = match cx {
                    Ctxt::Body => None,
                    Ctxt::Quote => Some("Quote"),
                    Ctxt::Note => Some("FootnoteText"),
                };
                let mut style = style.clone();
                if let Some(a) = cell_align {
                    style.align = util::effective_align(style.align, a);
                }
                w.open("w:p", &[]);
                let fill = util::shared_highlight(inlines);
                self.ppr(w, pstyle, Some(&style), None, false, fill.as_ref());
                if cx == Ctxt::Note {
                    note_ref_mark(w);
                }
                self.inlines(w, inlines, fill.as_ref())?;
                w.close("w:p");
            }
            Block::Heading { level, inlines } => {
                let st = format!("Heading{}", level.clamp(&1, &6));
                w.open("w:p", &[]);
                let fill = util::shared_highlight(inlines);
                self.ppr(w, Some(&st), None, None, false, fill.as_ref());
                let mark = self.anchors.get(b).map(util::docx_bookmark);
                if let Some(name) = &mark {
                    let id = self.bookmark_id.to_string();
                    w.empty("w:bookmarkStart", &[("w:id", &id), ("w:name", name)]);
                }
                self.inlines(w, inlines, fill.as_ref())?;
                if mark.is_some() {
                    let id = self.bookmark_id.to_string();
                    w.empty("w:bookmarkEnd", &[("w:id", &id)]);
                    self.bookmark_id = self.bookmark_id.saturating_add(1);
                }
                w.close("w:p");
            }
            Block::List { .. } => self.list(w, b, 0, cell_align)?,
            Block::Table(t) => self.table(w, t)?,
            Block::Code { text, .. } => {
                w.open("w:p", &[]);
                self.ppr(w, Some("SourceCode"), None, None, false, None);
                w.open("w:r", &[]);
                run_text(w, text);
                w.close("w:r");
                w.close("w:p");
            }
            Block::Quote(inner) => {
                let inner_cx = if cx == Ctxt::Note {
                    Ctxt::Note
                } else {
                    Ctxt::Quote
                };
                self.blocks(w, inner, inner_cx, cell_align)?;
            }
            Block::Rule => {
                w.open("w:p", &[]);
                self.ppr(w, None, None, None, true, None);
                w.close("w:p");
            }
            Block::PageBreak => {
                w.raw("<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>");
            }
        }
        Ok(())
    }

    fn list(
        &mut self,
        w: &mut Writer,
        list: &Block,
        level: u32,
        cell_align: Option<Align>,
    ) -> Result<()> {
        let Block::List {
            ordered,
            start,
            items,
            style,
        } = list
        else {
            return Ok(());
        };
        let (ordered, start) = (*ordered, *start);
        self.nums.push(NumDef {
            ordered,
            level: level.min(8),
            start,
            style: style.clone(),
            parents: self.list_formats.clone(),
        });
        let num_id = self.nums.len();
        self.list_formats.push(if ordered {
            style.format
        } else {
            NumberFormat::None
        });
        let r = self.list_items(w, items, num_id, level, cell_align);
        self.list_formats.pop();
        r
    }

    fn list_items(
        &mut self,
        w: &mut Writer,
        items: &[Vec<Block>],
        num_id: usize,
        level: u32,
        cell_align: Option<Align>,
    ) -> Result<()> {
        for item in items {
            let mut rest = item.as_slice();
            match item.first() {
                Some(Block::Para { style, inlines }) => {
                    w.open("w:p", &[]);
                    let fill = util::shared_highlight(inlines);
                    self.ppr(
                        w,
                        Some("ListParagraph"),
                        Some(style),
                        Some((num_id, level.min(8))),
                        false,
                        fill.as_ref(),
                    );
                    self.inlines(w, inlines, fill.as_ref())?;
                    w.close("w:p");
                    rest = item.get(1..).unwrap_or(&[]);
                }
                _ => {
                    w.open("w:p", &[]);
                    self.ppr(
                        w,
                        Some("ListParagraph"),
                        None,
                        Some((num_id, level.min(8))),
                        false,
                        None,
                    );
                    w.close("w:p");
                }
            }
            for b in rest {
                match b {
                    Block::List { .. } => self.list(w, b, level + 1, cell_align)?,
                    other => self.block(w, other, Ctxt::Body, cell_align)?,
                }
            }
        }
        Ok(())
    }

    fn ppr(
        &self,
        w: &mut Writer,
        pstyle: Option<&str>,
        style: Option<&ParaStyle>,
        numbering: Option<(usize, u32)>,
        rule: bool,
        fill: Option<&Color>,
    ) {
        w.open("w:pPr", &[]);
        if let Some(s) = pstyle {
            w.empty("w:pStyle", &[("w:val", s)]);
        }
        if let Some(s) = style {
            if s.keep_with_next {
                w.empty("w:keepNext", &[]);
            }
            if s.page_break_before {
                w.empty("w:pageBreakBefore", &[]);
            }
        }
        if let Some((id, lvl)) = numbering {
            w.open("w:numPr", &[]);
            w.empty("w:ilvl", &[("w:val", &lvl.to_string())]);
            w.empty("w:numId", &[("w:val", &id.to_string())]);
            w.close("w:numPr");
        }
        if rule {
            w.raw("<w:pBdr><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"1\" w:color=\"auto\"/></w:pBdr>");
        }
        if let Some(s) = style.filter(|s| !s.tabs.is_empty()) {
            w.open("w:tabs", &[]);
            for t in &s.tabs {
                let val = match t.align {
                    TabAlign::Left => "left",
                    TabAlign::Center => "center",
                    TabAlign::Right => "right",
                    TabAlign::Decimal => "decimal",
                };
                let leader = match t.leader {
                    TabLeader::None => "none",
                    TabLeader::Dot => "dot",
                    TabLeader::Hyphen => "hyphen",
                    TabLeader::Underscore => "underscore",
                    TabLeader::MiddleDot => "middleDot",
                };
                let pos = twips(t.pos.max(0.0)).to_string();
                w.empty(
                    "w:tab",
                    &[("w:val", val), ("w:leader", leader), ("w:pos", &pos)],
                );
            }
            w.close("w:tabs");
        }
        if let Some(s) = style {
            let before = twips(s.space_before).to_string();
            let after = twips(s.space_after).to_string();
            let line = s
                .line_height
                .map(|l| ((f64::from(l) * 240.0).round() as i64).to_string());
            let mut a: Vec<(&str, &str)> = vec![("w:before", &before), ("w:after", &after)];
            if let Some(l) = &line {
                a.push(("w:line", l));
                a.push(("w:lineRule", "auto"));
            }
            w.empty("w:spacing", &a);
            let left = twips(s.indent_left).to_string();
            let right = twips(s.indent_right).to_string();
            let first = twips(s.indent_first.abs()).to_string();
            let mut ind: Vec<(&str, &str)> = vec![("w:left", &left), ("w:right", &right)];
            if s.indent_first < 0.0 {
                ind.push(("w:hanging", &first));
            } else {
                ind.push(("w:firstLine", &first));
            }
            w.empty("w:ind", &ind);
            let jc = match s.align {
                Align::Left => "left",
                Align::Center => "center",
                Align::Right => "right",
                Align::Justify => "both",
            };
            w.empty("w:jc", &[("w:val", jc)]);
        }
        if let Some(c) = fill {
            let hex = color_hex(c);
            w.empty(
                "w:shd",
                &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &hex)],
            );
        }
        w.close("w:pPr");
    }

    fn inlines(&mut self, w: &mut Writer, inlines: &[Inline], fill: Option<&Color>) -> Result<()> {
        for i in inlines {
            self.inline(w, i, None, fill)?;
        }
        Ok(())
    }

    fn inline(
        &mut self,
        w: &mut Writer,
        i: &Inline,
        char_style: Option<&str>,
        fill: Option<&Color>,
    ) -> Result<()> {
        match i {
            Inline::Text { text, style } => {
                let mut style = style.clone();
                let behind = style.highlight.as_ref().or(fill);
                if let Some(ink) = util::darken_if_illegible(style.color.as_ref(), behind) {
                    style.color = Some(ink);
                }
                w.open("w:r", &[]);
                rpr(w, &style, char_style);
                run_text(w, text);
                w.close("w:r");
            }
            Inline::LineBreak => w.raw("<w:r><w:br/></w:r>"),
            Inline::Field(f) => {
                let (instr, shown) = match f {
                    Field::PageNumber => (" PAGE ", "1"),
                    Field::PageCount => (" NUMPAGES ", "1"),
                };
                w.open("w:fldSimple", &[("w:instr", instr)]);
                w.raw("<w:r><w:t>");
                w.text(shown);
                w.raw("</w:t></w:r>");
                w.close("w:fldSimple");
            }
            Inline::Link { url, inlines } => {
                if let Some(anchor) = url.strip_prefix('#') {
                    // A heading's slug names its bookmark; other anchors stay as written.
                    let name = if self.anchors.is_heading(anchor) {
                        util::docx_bookmark(anchor)
                    } else {
                        anchor.to_string()
                    };
                    w.open("w:hyperlink", &[("w:anchor", &name), ("w:history", "1")]);
                } else {
                    let next = format!("rIdLink{}", self.links.len() + 1);
                    let id = self.links.entry(url.clone()).or_insert(next).clone();
                    w.open("w:hyperlink", &[("r:id", &id)]);
                }
                for inner in inlines {
                    self.inline(w, inner, Some("Hyperlink"), fill)?;
                }
                w.close("w:hyperlink");
            }
            Inline::Image {
                resource,
                alt,
                width,
                height,
            } => {
                let Some(res) = self.doc.resources.get(*resource) else {
                    return Ok(());
                };
                let (iw, ih) = util::image_size_pt(&res.data);
                let (wpt, hpt) = match (width, height) {
                    (Some(w), Some(h)) => (*w, *h),
                    (Some(w), None) => (*w, *w * ih / iw.max(1.0)),
                    (None, Some(h)) => (*h * iw / ih.max(1.0), *h),
                    (None, None) => (iw, ih),
                };
                let emu = |pt: f32| {
                    ((f64::from(pt) * 12700.0).round() as i64)
                        .max(1)
                        .to_string()
                };
                let (cx, cy) = (emu(wpt), emu(hpt));
                self.drawing_id += 1;
                let id = self.drawing_id.to_string();
                let name = format!("Picture {id}");
                let rid = format!("rIdImg{resource}");
                w.raw("<w:r><w:drawing>");
                w.open(
                    "wp:inline",
                    &[
                        ("distT", "0"),
                        ("distB", "0"),
                        ("distL", "0"),
                        ("distR", "0"),
                    ],
                );
                w.empty("wp:extent", &[("cx", &cx), ("cy", &cy)]);
                w.empty("wp:docPr", &[("id", &id), ("name", &name), ("descr", alt)]);
                w.open("a:graphic", &[]);
                w.open(
                    "a:graphicData",
                    &[(
                        "uri",
                        "http://schemas.openxmlformats.org/drawingml/2006/picture",
                    )],
                );
                w.open("pic:pic", &[]);
                w.raw("<pic:nvPicPr>");
                w.empty("pic:cNvPr", &[("id", &id), ("name", &name)]);
                w.raw("<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>");
                w.empty("a:blip", &[("r:embed", &rid)]);
                w.raw("<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/>");
                w.empty("a:ext", &[("cx", &cx), ("cy", &cy)]);
                w.raw("</a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr>");
                w.close("pic:pic");
                w.close("a:graphicData");
                w.close("a:graphic");
                w.close("wp:inline");
                w.raw("</w:drawing></w:r>");
            }
            Inline::Footnote(blocks) => {
                let mut fw = Writer::default();
                // Reserve the id first so nested notes number after this one.
                self.notes.push(String::new());
                let idx = self.notes.len();
                let mut content = blocks.clone();
                if !matches!(content.first(), Some(Block::Para { .. })) {
                    content.insert(
                        0,
                        Block::Para {
                            style: ParaStyle::default(),
                            inlines: Vec::new(),
                        },
                    );
                }
                let mut first = true;
                for b in &content {
                    if first {
                        if let Block::Para { style, inlines } = b {
                            fw.open("w:p", &[]);
                            let fill = util::shared_highlight(inlines);
                            self.ppr(
                                &mut fw,
                                Some("FootnoteText"),
                                Some(style),
                                None,
                                false,
                                fill.as_ref(),
                            );
                            note_ref_mark(&mut fw);
                            self.inlines(&mut fw, inlines, fill.as_ref())?;
                            fw.close("w:p");
                        }
                        first = false;
                        continue;
                    }
                    self.block(&mut fw, b, Ctxt::Note, None)?;
                }
                if let Some(slot) = self.notes.get_mut(idx - 1) {
                    *slot = fw.out;
                }
                w.raw("<w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr>");
                w.empty("w:footnoteReference", &[("w:id", &idx.to_string())]);
                w.raw("</w:r>");
            }
        }
        Ok(())
    }

    fn table(&mut self, w: &mut Writer, t: &DocTable) -> Result<()> {
        let ncols = util::grid_width(&t.rows).max(t.widths.len()).max(1);
        w.open("w:tbl", &[]);
        w.raw("<w:tblPr><w:tblStyle w:val=\"TableGrid\"/><w:tblW w:w=\"0\" w:type=\"auto\"/>");
        if let Some(b) = &t.borders {
            w.open("w:tblBorders", &[]);
            for (name, side) in [
                ("w:top", &b.top),
                ("w:left", &b.left),
                ("w:bottom", &b.bottom),
                ("w:right", &b.right),
                ("w:insideH", &b.inside_h),
                ("w:insideV", &b.inside_v),
            ] {
                border(w, name, side);
            }
            w.close("w:tblBorders");
        }
        w.raw("<w:tblLook w:val=\"04A0\" w:firstRow=\"1\" w:lastRow=\"0\" w:firstColumn=\"1\" w:lastColumn=\"0\" w:noHBand=\"0\" w:noVBand=\"1\"/></w:tblPr>");
        w.open("w:tblGrid", &[]);
        for c in 0..ncols {
            match t.widths.get(c) {
                Some(width) => w.empty("w:gridCol", &[("w:w", &twips(*width).to_string())]),
                None => w.empty("w:gridCol", &[]),
            }
        }
        w.close("w:tblGrid");
        let pos = util::grid_positions(&t.rows);
        // (row, col) -> col span of a vertical-merge continuation
        let mut cont: BTreeMap<(usize, usize), u32> = BTreeMap::new();
        for (r, (row, cols)) in t.rows.iter().zip(&pos).enumerate() {
            for (cell, col) in row.iter().zip(cols) {
                for dr in 1..cell.row_span.max(1) as usize {
                    cont.insert((r + dr, *col), cell.col_span.max(1));
                }
            }
        }
        for (r, (row, cols)) in t.rows.iter().zip(&pos).enumerate() {
            w.open("w:tr", &[]);
            if r < t.header_rows {
                w.raw("<w:trPr><w:tblHeader/></w:trPr>");
            }
            // Merge real cells and continuation placeholders in column order.
            let mut entries: Vec<(usize, Option<&Cell>, u32)> = row
                .iter()
                .zip(cols)
                .map(|(c, col)| (*col, Some(c), c.col_span.max(1)))
                .collect();
            for ((_, col), span) in cont.range((r, 0)..(r + 1, 0)) {
                entries.push((*col, None, *span));
            }
            entries.sort_by_key(|e| e.0);
            for (col, cell, span) in entries {
                w.open("w:tc", &[]);
                w.open("w:tcPr", &[]);
                let width: f32 = (col..col + span as usize)
                    .filter_map(|c| t.widths.get(c))
                    .sum();
                if width > 0.0 {
                    w.empty(
                        "w:tcW",
                        &[("w:w", &twips(width).to_string()), ("w:type", "dxa")],
                    );
                } else {
                    w.empty("w:tcW", &[("w:w", "0"), ("w:type", "auto")]);
                }
                if span > 1 {
                    w.empty("w:gridSpan", &[("w:val", &span.to_string())]);
                }
                match cell {
                    Some(c) if c.row_span > 1 => w.empty("w:vMerge", &[("w:val", "restart")]),
                    None => w.empty("w:vMerge", &[]),
                    _ => {}
                }
                if let Some(c) = cell.filter(|c| c.borders != oxi_core::ir::CellBorders::default())
                {
                    w.open("w:tcBorders", &[]);
                    for (name, side) in [
                        ("w:top", &c.borders.top),
                        ("w:left", &c.borders.left),
                        ("w:bottom", &c.borders.bottom),
                        ("w:right", &c.borders.right),
                    ] {
                        if let Some(b) = side {
                            border(w, name, b);
                        }
                    }
                    w.close("w:tcBorders");
                }
                if let Some(fill) = cell.and_then(|c| c.fill.as_ref()) {
                    w.empty(
                        "w:shd",
                        &[
                            ("w:val", "clear"),
                            ("w:color", "auto"),
                            ("w:fill", &color_hex(fill)),
                        ],
                    );
                }
                w.close("w:tcPr");
                match cell {
                    Some(c) if !c.blocks.is_empty() => {
                        self.blocks(w, &c.blocks, Ctxt::Body, Some(c.align))?;
                        if matches!(c.blocks.last(), Some(Block::Table(_))) {
                            // A cell must end with a paragraph.
                            w.raw("<w:p/>");
                        }
                    }
                    _ => w.raw("<w:p/>"),
                }
                w.close("w:tc");
            }
            w.close("w:tr");
        }
        w.close("w:tbl");
        Ok(())
    }
}

/// One border element; an invisible border is `nil`.
fn border(w: &mut Writer, name: &str, b: &Border) {
    if !b.is_visible() {
        w.empty(name, &[("w:val", "nil")]);
        return;
    }
    let sz = ((b.width.min(12.0) * 8.0).round() as i64)
        .clamp(2, 96)
        .to_string();
    let color = b
        .color
        .as_ref()
        .map_or_else(|| "auto".to_string(), color_hex);
    w.empty(
        name,
        &[
            ("w:val", "single"),
            ("w:sz", &sz),
            ("w:space", "0"),
            ("w:color", &color),
        ],
    );
}

fn note_ref_mark(w: &mut Writer) {
    w.raw("<w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:footnoteRef/></w:r>");
}

fn rpr(w: &mut Writer, s: &TextStyle, char_style: Option<&str>) {
    let cs = if s.code {
        Some("VerbatimChar")
    } else {
        char_style
    };
    if s == &TextStyle::default() && cs.is_none() {
        return;
    }
    w.open("w:rPr", &[]);
    if let Some(c) = cs {
        w.empty("w:rStyle", &[("w:val", c)]);
    }
    if let Some(f) = s.font.as_deref().filter(|_| !s.code) {
        w.empty(
            "w:rFonts",
            &[
                ("w:ascii", f),
                ("w:hAnsi", f),
                ("w:cs", f),
                ("w:eastAsia", f),
            ],
        );
    }
    if s.bold {
        w.empty("w:b", &[]);
    }
    if s.italic {
        w.empty("w:i", &[]);
    }
    if s.small_caps {
        w.empty("w:smallCaps", &[]);
    }
    if s.strike {
        w.empty("w:strike", &[]);
    }
    if let Some(c) = &s.color {
        w.empty("w:color", &[("w:val", &color_hex(c))]);
    }
    if let Some(sp) = s.letter_spacing.filter(|v| v.is_finite() && *v != 0.0) {
        let tw = (f64::from(sp.clamp(-100.0, 100.0)) * 20.0).round() as i64;
        w.empty("w:spacing", &[("w:val", &tw.to_string())]);
    }
    if let Some(size) = s.size {
        let hp = ((f64::from(size) * 2.0).round() as i64).max(1).to_string();
        w.empty("w:sz", &[("w:val", &hp)]);
        w.empty("w:szCs", &[("w:val", &hp)]);
    }
    if s.underline {
        w.empty("w:u", &[("w:val", "single")]);
    }
    if let Some(h) = &s.highlight {
        w.empty(
            "w:shd",
            &[
                ("w:val", "clear"),
                ("w:color", "auto"),
                ("w:fill", &color_hex(h)),
            ],
        );
    }
    if s.superscript {
        w.empty("w:vertAlign", &[("w:val", "superscript")]);
    } else if s.subscript {
        w.empty("w:vertAlign", &[("w:val", "subscript")]);
    }
    w.close("w:rPr");
}

fn run_text(w: &mut Writer, text: &str) {
    let mut buf = String::new();
    let flush = |w: &mut Writer, buf: &mut String| {
        if !buf.is_empty() {
            w.open("w:t", &[("xml:space", "preserve")]);
            w.text(buf);
            w.close("w:t");
            buf.clear();
        }
    };
    for ch in text.chars() {
        match ch {
            '\t' => {
                flush(w, &mut buf);
                w.empty("w:tab", &[]);
            }
            '\n' => {
                flush(w, &mut buf);
                w.empty("w:br", &[]);
            }
            '\r' => {}
            c => buf.push(c),
        }
    }
    flush(w, &mut buf);
}

fn content_types(doc: &Doc, parts: &[(String, &'static str)]) -> String {
    let mut w = Writer::with_decl();
    w.open(
        "Types",
        &[(
            "xmlns",
            "http://schemas.openxmlformats.org/package/2006/content-types",
        )],
    );
    w.empty(
        "Default",
        &[
            ("Extension", "rels"),
            (
                "ContentType",
                "application/vnd.openxmlformats-package.relationships+xml",
            ),
        ],
    );
    w.empty(
        "Default",
        &[("Extension", "xml"), ("ContentType", "application/xml")],
    );
    let mut exts = std::collections::BTreeSet::new();
    for name in unique_names(&doc.resources) {
        if let Some((_, e)) = name.rsplit_once('.') {
            exts.insert(e.to_ascii_lowercase());
        }
    }
    for e in exts {
        if e == "rels" || e == "xml" {
            continue;
        }
        let mime = util::mime_for(&format!("x.{e}"));
        w.empty("Default", &[("Extension", &e), ("ContentType", mime)]);
    }
    let wml = "application/vnd.openxmlformats-officedocument.wordprocessingml";
    let over = |w: &mut Writer, part: &str, ct: String| {
        w.empty("Override", &[("PartName", part), ("ContentType", &ct)]);
    };
    over(
        &mut w,
        "/word/document.xml",
        format!("{wml}.document.main+xml"),
    );
    over(&mut w, "/word/styles.xml", format!("{wml}.styles+xml"));
    over(&mut w, "/word/settings.xml", format!("{wml}.settings+xml"));
    over(
        &mut w,
        "/word/numbering.xml",
        format!("{wml}.numbering+xml"),
    );
    over(
        &mut w,
        "/word/footnotes.xml",
        format!("{wml}.footnotes+xml"),
    );
    for (name, tag) in parts {
        let kind = if *tag == "w:hdr" { "header" } else { "footer" };
        over(
            &mut w,
            &format!("/word/{name}"),
            format!("{wml}.{kind}+xml"),
        );
    }
    over(
        &mut w,
        "/docProps/core.xml",
        "application/vnd.openxmlformats-package.core-properties+xml".into(),
    );
    over(
        &mut w,
        "/docProps/app.xml",
        "application/vnd.openxmlformats-officedocument.extended-properties+xml".into(),
    );
    w.close("Types");
    w.out
}

fn root_rels(ctx: &Ctx) -> String {
    let mut s = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
    );
    s.push_str("<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>");
    if !ctx.strip_metadata {
        s.push_str("<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/>");
    }
    s.push_str("<Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties\" Target=\"docProps/app.xml\"/>");
    s.push_str("</Relationships>");
    s
}

fn hdr_ftr(tag: &str, body: &str) -> String {
    let mut w = Writer::with_decl();
    w.open(
        tag,
        &[
            ("xmlns:w", NS_W),
            ("xmlns:r", NS_R),
            ("xmlns:wp", NS_WP),
            ("xmlns:a", NS_A),
            ("xmlns:pic", NS_PIC),
        ],
    );
    if body.is_empty() {
        w.raw("<w:p/>");
    } else {
        w.raw(body);
    }
    w.close(tag);
    w.out
}

fn footnotes(notes: &[String]) -> String {
    let mut w = Writer::with_decl();
    w.open(
        "w:footnotes",
        &[
            ("xmlns:w", NS_W),
            ("xmlns:r", NS_R),
            ("xmlns:wp", NS_WP),
            ("xmlns:a", NS_A),
            ("xmlns:pic", NS_PIC),
        ],
    );
    w.raw("<w:footnote w:type=\"separator\" w:id=\"-1\"><w:p><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote>");
    w.raw("<w:footnote w:type=\"continuationSeparator\" w:id=\"0\"><w:p><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>");
    for (i, body) in notes.iter().enumerate() {
        w.open("w:footnote", &[("w:id", &(i + 1).to_string())]);
        if body.is_empty() {
            w.raw("<w:p/>");
        } else {
            w.raw(body);
        }
        w.close("w:footnote");
    }
    w.close("w:footnotes");
    w.out
}

/// Word's `w:numFmt` for a number format.
fn num_fmt(f: NumberFormat) -> &'static str {
    match f {
        NumberFormat::Decimal => "decimal",
        NumberFormat::DecimalZero => "decimalZero",
        NumberFormat::LowerRoman => "lowerRoman",
        NumberFormat::UpperRoman => "upperRoman",
        NumberFormat::LowerLetter => "lowerLetter",
        NumberFormat::UpperLetter => "upperLetter",
        NumberFormat::None => "none",
    }
}

/// Word level text for an IR label template; `%%` is a literal percent.
fn lvl_text(label: &str, level: u32) -> String {
    if label.is_empty() {
        return format!("%{}.", level + 1);
    }
    label.replace("%%", "%")
}

/// `word/numbering.xml`: one definition per list, so each keeps its own
/// format, label and start.
fn numbering(nums: &[NumDef]) -> String {
    const BULLETS: [&str; 3] = ["\u{2022}", "\u{25E6}", "\u{25AA}"];
    let mut w = Writer::with_decl();
    w.open("w:numbering", &[("xmlns:w", NS_W)]);
    for (i, n) in nums.iter().enumerate() {
        w.open("w:abstractNum", &[("w:abstractNumId", &i.to_string())]);
        w.empty("w:multiLevelType", &[("w:val", "hybridMultilevel")]);
        for lvl in 0..9u32 {
            w.open("w:lvl", &[("w:ilvl", &lvl.to_string())]);
            let start = if lvl == n.level { n.start } else { 1 };
            w.empty("w:start", &[("w:val", &start.to_string())]);
            if lvl == n.level && !n.ordered {
                w.empty("w:numFmt", &[("w:val", "bullet")]);
                let sym = if n.style.bullet.is_empty() {
                    BULLETS[(lvl % 3) as usize]
                } else {
                    n.style.bullet.as_str()
                };
                w.empty("w:lvlText", &[("w:val", sym)]);
            } else {
                let (fmt, text) = if lvl == n.level {
                    (n.style.format, lvl_text(&n.style.label, lvl))
                } else {
                    // Enclosing levels show as their lists do, for labels
                    // such as `%1.%2.`.
                    let f = n
                        .parents
                        .get(lvl as usize)
                        .copied()
                        .unwrap_or(NumberFormat::Decimal);
                    (f, format!("%{}.", lvl + 1))
                };
                w.empty("w:numFmt", &[("w:val", num_fmt(fmt))]);
                w.empty("w:lvlText", &[("w:val", &text)]);
            }
            w.empty("w:lvlJc", &[("w:val", "left")]);
            w.raw("<w:pPr>");
            w.empty(
                "w:ind",
                &[
                    ("w:left", &(720 * (lvl + 1)).to_string()),
                    ("w:hanging", "360"),
                ],
            );
            w.raw("</w:pPr>");
            w.close("w:lvl");
        }
        w.close("w:abstractNum");
    }
    for i in 0..nums.len() {
        w.open("w:num", &[("w:numId", &(i + 1).to_string())]);
        w.empty("w:abstractNumId", &[("w:val", &i.to_string())]);
        w.close("w:num");
    }
    w.close("w:numbering");
    w.out
}

fn core_props(doc: &Doc) -> String {
    let m = &doc.meta;
    let mut w = Writer::with_decl();
    w.open(
        "cp:coreProperties",
        &[
            (
                "xmlns:cp",
                "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
            ),
            ("xmlns:dc", "http://purl.org/dc/elements/1.1/"),
            ("xmlns:dcterms", "http://purl.org/dc/terms/"),
            ("xmlns:xsi", "http://www.w3.org/2001/XMLSchema-instance"),
        ],
    );
    let leaf = |w: &mut Writer, n: &str, v: &Option<String>| {
        if let Some(v) = v {
            w.leaf(n, &[], v);
        }
    };
    leaf(&mut w, "dc:title", &m.title);
    leaf(&mut w, "dc:subject", &m.subject);
    leaf(&mut w, "dc:creator", &m.author);
    if !m.keywords.is_empty() {
        w.leaf("cp:keywords", &[], &m.keywords.join(", "));
    }
    leaf(&mut w, "dc:language", &m.language);
    for (n, v) in [
        ("dcterms:created", &m.created),
        ("dcterms:modified", &m.modified),
    ] {
        if let Some(v) = v {
            w.leaf(n, &[("xsi:type", "dcterms:W3CDTF")], v);
        }
    }
    w.close("cp:coreProperties");
    w.out
}

const APP: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\"><Application>Oxibench</Application></Properties>";

/// `word/settings.xml`; `even_and_odd` turns on separate even-page headers.
fn settings(even_and_odd: bool) -> String {
    SETTINGS.replace(
        "<w:defaultTabStop",
        if even_and_odd {
            "<w:evenAndOddHeaders/><w:defaultTabStop"
        } else {
            "<w:defaultTabStop"
        },
    )
}

const SETTINGS: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:defaultTabStop w:val=\"720\"/><w:characterSpacingControl w:val=\"doNotCompress\"/><w:footnotePr><w:footnote w:id=\"-1\"/><w:footnote w:id=\"0\"/></w:footnotePr><w:compat><w:compatSetting w:name=\"compatibilityMode\" w:uri=\"http://schemas.microsoft.com/office/word\" w:val=\"15\"/></w:compat></w:settings>";

/// Character formatting of the built-in heading styles 1 to 6.
const HEADING_RPR: [&str; 6] = [
    "<w:b/><w:sz w:val=\"36\"/>",
    "<w:b/><w:sz w:val=\"30\"/>",
    "<w:b/><w:sz w:val=\"26\"/>",
    "<w:b/><w:i/><w:sz w:val=\"24\"/>",
    "<w:b/><w:sz w:val=\"22\"/>",
    "<w:i/><w:sz w:val=\"22\"/>",
];

/// `word/styles.xml`, with the document's heading paragraph formatting.
fn styles(doc: &Doc) -> String {
    let mut h = Writer::default();
    for level in 1..=6u8 {
        let ps = doc
            .heading_styles
            .iter()
            .find(|(l, _)| *l == level)
            .map_or_else(|| default_heading_style(level), |(_, p)| p.clone());
        let id = format!("Heading{level}");
        h.open("w:style", &[("w:type", "paragraph"), ("w:styleId", &id)]);
        h.empty("w:name", &[("w:val", &format!("heading {level}"))]);
        h.empty("w:basedOn", &[("w:val", "Normal")]);
        h.empty("w:next", &[("w:val", "Normal")]);
        h.empty("w:qFormat", &[]);
        h.open("w:pPr", &[]);
        if ps.keep_with_next {
            h.empty("w:keepNext", &[]);
        }
        if ps.page_break_before {
            h.empty("w:pageBreakBefore", &[]);
        }
        para_layout(&mut h, &ps);
        h.empty("w:outlineLvl", &[("w:val", &(level - 1).to_string())]);
        h.close("w:pPr");
        let rpr = HEADING_RPR
            .get(usize::from(level) - 1)
            .copied()
            .unwrap_or_default();
        h.raw(&format!("<w:rPr>{rpr}</w:rPr>"));
        h.close("w:style");
    }
    STYLES.replace("<!--HEADINGS-->", &h.out)
}

/// Spacing, indents and alignment of `s`, in `w:pPr` order. Defaults
/// (no indent, left alignment) are left out.
fn para_layout(w: &mut Writer, s: &ParaStyle) {
    let before = twips(s.space_before).to_string();
    let after = twips(s.space_after).to_string();
    let line = s
        .line_height
        .map(|l| ((f64::from(l) * 240.0).round() as i64).to_string());
    let mut a: Vec<(&str, &str)> = vec![("w:before", &before), ("w:after", &after)];
    if let Some(l) = &line {
        a.push(("w:line", l));
        a.push(("w:lineRule", "auto"));
    }
    w.empty("w:spacing", &a);
    if s.indent_left != 0.0 || s.indent_right != 0.0 || s.indent_first != 0.0 {
        let left = twips(s.indent_left).to_string();
        let right = twips(s.indent_right).to_string();
        let first = twips(s.indent_first.abs()).to_string();
        let mut ind: Vec<(&str, &str)> = vec![("w:left", &left), ("w:right", &right)];
        if s.indent_first < 0.0 {
            ind.push(("w:hanging", &first));
        } else {
            ind.push(("w:firstLine", &first));
        }
        w.empty("w:ind", &ind);
    }
    if s.align != Align::Left {
        let jc = match s.align {
            Align::Left => "left",
            Align::Center => "center",
            Align::Right => "right",
            Align::Justify => "both",
        };
        w.empty("w:jc", &[("w:val", jc)]);
    }
}

const STYLES: &str = concat!(
    "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n",
    "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
    "<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Calibri\" w:hAnsi=\"Calibri\" w:eastAsia=\"Calibri\" w:cs=\"Calibri\"/><w:sz w:val=\"22\"/><w:szCs w:val=\"22\"/><w:lang w:val=\"en-US\"/></w:rPr></w:rPrDefault>",
    "<w:pPrDefault><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault></w:docDefaults>",
    "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/></w:style>",
    "<w:style w:type=\"character\" w:default=\"1\" w:styleId=\"DefaultParagraphFont\"><w:name w:val=\"Default Paragraph Font\"/><w:uiPriority w:val=\"1\"/><w:semiHidden/></w:style>",
    "<!--HEADINGS-->",
    "<w:style w:type=\"paragraph\" w:styleId=\"Quote\"><w:name w:val=\"Quote\"/><w:basedOn w:val=\"Normal\"/><w:qFormat/><w:pPr><w:ind w:left=\"720\" w:right=\"720\"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>",
    "<w:style w:type=\"paragraph\" w:styleId=\"SourceCode\"><w:name w:val=\"Source Code\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"F4F4F4\"/><w:spacing w:before=\"60\" w:after=\"60\"/></w:pPr><w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\" w:cs=\"Courier New\"/><w:sz w:val=\"20\"/></w:rPr></w:style>",
    "<w:style w:type=\"paragraph\" w:styleId=\"ListParagraph\"><w:name w:val=\"List Paragraph\"/><w:basedOn w:val=\"Normal\"/><w:qFormat/><w:pPr><w:ind w:left=\"720\"/><w:contextualSpacing/></w:pPr></w:style>",
    "<w:style w:type=\"paragraph\" w:styleId=\"FootnoteText\"><w:name w:val=\"footnote text\"/><w:basedOn w:val=\"Normal\"/><w:rPr><w:sz w:val=\"20\"/></w:rPr></w:style>",
    "<w:style w:type=\"character\" w:styleId=\"FootnoteReference\"><w:name w:val=\"footnote reference\"/><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr></w:style>",
    "<w:style w:type=\"character\" w:styleId=\"Hyperlink\"><w:name w:val=\"Hyperlink\"/><w:rPr><w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/></w:rPr></w:style>",
    "<w:style w:type=\"character\" w:styleId=\"VerbatimChar\"><w:name w:val=\"Verbatim Char\"/><w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\" w:cs=\"Courier New\"/></w:rPr></w:style>",
    "<w:style w:type=\"table\" w:default=\"1\" w:styleId=\"TableNormal\"><w:name w:val=\"Normal Table\"/><w:tblPr><w:tblInd w:w=\"0\" w:type=\"dxa\"/><w:tblCellMar><w:top w:w=\"0\" w:type=\"dxa\"/><w:left w:w=\"108\" w:type=\"dxa\"/><w:bottom w:w=\"0\" w:type=\"dxa\"/><w:right w:w=\"108\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr></w:style>",
    "<w:style w:type=\"table\" w:styleId=\"TableGrid\"><w:name w:val=\"Table Grid\"/><w:basedOn w:val=\"TableNormal\"/><w:tblPr><w:tblBorders><w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/></w:tblBorders></w:tblPr></w:style>",
    "</w:styles>"
);
