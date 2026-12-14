//! DOCX features ordinary business documents use, read from a corpus built in
//! code (`corpus/mod.rs`). Set `OXI_DOCX_CORPUS=<dir>` to also write the
//! package to disk for visual comparison with other renderers.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod corpus;

use oxi_core::format::DOCX;
use oxi_core::ir::{Block, Doc, Inline};
use oxi_core::{Blob, Ctx, Options, Registry, Value};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_office::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn decode(data: Vec<u8>) -> Doc {
    let ctx = ctx();
    let tool = ctx.registry.get("office.decode.docx").unwrap();
    tool.run(
        &ctx,
        vec![Value::Bytes(Blob::new(data, DOCX))],
        &Options::empty(),
    )
    .unwrap()
    .remove(0)
    .into_doc()
    .unwrap()
}

fn inl(list: &[Inline], out: &mut String) {
    for i in list {
        match i {
            Inline::Text { text, .. } => out.push_str(text),
            Inline::Link { inlines, .. } => inl(inlines, out),
            Inline::Footnote(b) => blocks(b, out),
            Inline::LineBreak => out.push('\n'),
            _ => {}
        }
    }
}

fn blocks(list: &[Block], out: &mut String) {
    for b in list {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => inl(inlines, out),
            Block::List { items, .. } => items.iter().for_each(|i| blocks(i, out)),
            Block::Table(t) => t.rows.iter().flatten().for_each(|c| blocks(&c.blocks, out)),
            Block::Quote(b) => blocks(b, out),
            Block::Code { text, .. } => out.push_str(text),
            _ => {}
        }
        out.push('\n');
    }
}

fn all_text(doc: &Doc) -> String {
    let mut s = String::new();
    blocks(&doc.header, &mut s);
    blocks(&doc.blocks, &mut s);
    blocks(&doc.footer, &mut s);
    s
}

#[test]
fn write_corpus_when_asked() {
    if let Ok(dir) = std::env::var("OXI_DOCX_CORPUS") {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(format!("{dir}/business.docx"), corpus::business_docx()).unwrap();
    }
}

#[test]
fn corpus_keeps_all_text() {
    let doc = decode(corpus::business_docx());
    let text = all_text(&doc);
    for needle in [
        "Quarterly Business Review",
        "Summary",
        "First-line indented",
        "Hanging indent",
        "Bold",
        "Small Caps",
        "ALL CAPS",
        "Grow enterprise accounts",
        "Northern territory",
        "Callout: churn fell to 2.1%.",
        "مرحبا بالعالم",
        "季度业绩报告",
        "North and East (merged)",
        "Line item number 40",
        "First text on the page after a manual break.",
        "Appendix",
        "Revenue figures are unaudited.",
    ] {
        assert!(text.contains(needle), "lost {needle:?}");
    }
}

fn first_text_style(inlines: &[Inline]) -> oxi_core::ir::TextStyle {
    inlines
        .iter()
        .find_map(|i| match i {
            Inline::Text { style, .. } => Some(style.clone()),
            _ => None,
        })
        .unwrap()
}

fn headings(doc: &Doc) -> Vec<(u8, String, Vec<Inline>)> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            Block::Heading { level, inlines } => {
                let mut s = String::new();
                inl(inlines, &mut s);
                Some((*level, s, inlines.clone()))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn corpus_page_setup_comes_from_the_first_section() {
    let doc = decode(corpus::business_docx());
    // Section 1 is Letter portrait with 1-inch margins.
    assert!((doc.page.width - 612.0).abs() < 0.5, "{:?}", doc.page);
    assert!((doc.page.height - 792.0).abs() < 0.5, "{:?}", doc.page);
    assert!((doc.page.margin_left - 72.0).abs() < 0.5);
    assert!(!doc.header.is_empty() && !doc.footer.is_empty());
}

#[test]
fn headings_keep_their_style_font_colour_and_size() {
    let doc = decode(corpus::business_docx());
    let hs = headings(&doc);
    let (level, text, inlines) = hs.iter().find(|h| h.1 == "Summary").unwrap();
    assert_eq!((*level, text.as_str()), (1, "Summary"));
    let st = first_text_style(inlines);
    assert_eq!(
        st.font.as_deref(),
        Some("Calibri Light"),
        "theme major font"
    );
    assert_eq!(st.size, Some(16.0));
    let c = st.color.unwrap();
    assert_eq!(
        (
            (c.r * 255.0).round() as u8,
            (c.g * 255.0).round() as u8,
            (c.b * 255.0).round() as u8
        ),
        (0x2F, 0x54, 0x96)
    );
    let h3 = hs.iter().find(|h| h.1 == "Market notes").unwrap();
    assert_eq!(first_text_style(&h3.2).size, Some(12.0));
}

const NUMBERED_HEADINGS: &str = r#"<w:style w:type="paragraph" w:styleId="LegalH1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="5"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="LegalH2"><w:name w:val="heading 2"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="5"/></w:numPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="AnnexH"><w:name w:val="heading 3"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="4"/></w:numPr></w:pPr></w:style>"#;

#[test]
fn numbered_headings_show_their_labels() {
    let body = [
        corpus::p("LegalH1", "Definitions"),
        corpus::p("LegalH2", "Scope"),
        corpus::p("LegalH2", "Terms"),
        corpus::p("LegalH1", "Obligations"),
        corpus::p("LegalH2", "Payment"),
        corpus::p("AnnexH", "Annex"),
        corpus::p("AnnexH", "Second annex"),
    ]
    .concat();
    let doc = decode(corpus::package(&body, NUMBERED_HEADINGS));
    let texts: Vec<String> = headings(&doc).into_iter().map(|h| h.1).collect();
    assert_eq!(
        texts,
        [
            "1. Definitions",
            "1.1. Scope",
            "1.2. Terms",
            "2. Obligations",
            "2.1. Payment",
            "A. Annex",
            "B. Second annex"
        ]
    );
    // The label takes the heading's style formatting.
    let h = headings(&doc);
    let st = first_text_style(&h[0].2);
    assert!(st.bold);
    assert_eq!(st.size, Some(14.0));
}

const GRID_STYLE: &str = r#"<w:style w:type="table" w:styleId="GridTable4"><w:name w:val="Grid Table 4 Accent 1"/><w:basedOn w:val="TableGrid"/>
<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="4472C4"/></w:tcPr></w:tblStylePr>
<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/></w:tcPr></w:tblStylePr>
<w:tblStylePr w:type="firstCol"><w:rPr><w:b/></w:rPr></w:tblStylePr></w:style>"#;

fn plain_cell(text: &str) -> String {
    format!("<w:tc><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc>")
}

fn styled_table(look: &str) -> String {
    let mut t = format!(
        r#"<w:tbl><w:tblPr><w:tblStyle w:val="GridTable4"/>{look}</w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>"#
    );
    for r in 0..4 {
        t.push_str("<w:tr>");
        t.push_str(&plain_cell(&format!("r{r}c0")));
        t.push_str(&plain_cell(&format!("r{r}c1")));
        t.push_str("</w:tr>");
    }
    t.push_str("</w:tbl>");
    t
}

fn table_of(doc: &Doc) -> oxi_core::ir::DocTable {
    doc.blocks
        .iter()
        .find_map(|b| match b {
            Block::Table(t) => Some(t.clone()),
            _ => None,
        })
        .unwrap()
}

#[test]
fn table_style_spacing_and_regions_apply_to_cells() {
    let body = styled_table(
        r#"<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>"#,
    );
    let doc = decode(corpus::package(&body, GRID_STYLE));
    let t = table_of(&doc);
    // TableGrid (the base style) sets single spacing and no space after,
    // over the document default of 8 pt after and 1.08 lines.
    let Some(Block::Para { style, inlines }) = t.rows[1][1].blocks.first() else {
        panic!("{:?}", t.rows[1][1]);
    };
    assert_eq!(style.space_after, 0.0);
    assert_eq!(style.line_height, Some(1.0));
    assert!(!first_text_style(inlines).bold);
    // Header row: fill and bold white text.
    let hdr = &t.rows[0][1];
    assert_eq!(hdr.fill.map(|c| (c.r * 255.0).round() as u8), Some(0x44));
    let Some(Block::Para { inlines, .. }) = hdr.blocks.first() else {
        panic!()
    };
    let st = first_text_style(inlines);
    assert!(st.bold);
    assert_eq!(st.color.map(|c| c.r), Some(1.0));
    // Row bands: the first body row is banded, the second is not.
    assert!(t.rows[1][1].fill.is_some());
    assert!(t.rows[2][1].fill.is_none());
    assert!(t.rows[3][1].fill.is_some());
    // First column is bold.
    let Some(Block::Para { inlines, .. }) = t.rows[2][0].blocks.first() else {
        panic!()
    };
    assert!(first_text_style(inlines).bold);
}

#[test]
fn table_look_can_switch_regions_off() {
    let body = styled_table(r#"<w:tblLook w:firstRow="0" w:noHBand="1" w:firstColumn="0"/>"#);
    let doc = decode(corpus::package(&body, GRID_STYLE));
    let t = table_of(&doc);
    assert!(t.rows.iter().flatten().all(|c| c.fill.is_none()));
}

#[test]
fn hostile_table_styles_and_numbering_do_not_panic() {
    // Cyclic basedOn between table styles, a region with no type, a junk look,
    // a nested table, and a heading numbered with an undefined numbering id.
    let styles = r#"<w:style w:type="table" w:styleId="A"><w:basedOn w:val="B"/><w:tblStylePr><w:tcPr><w:shd w:fill="zzzzzz"/></w:tcPr></w:tblStylePr></w:style>
<w:style w:type="table" w:styleId="B"><w:basedOn w:val="A"/><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="FF0000"/></w:tcPr></w:tblStylePr></w:style>
<w:style w:type="paragraph" w:styleId="BadH"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:ilvl w:val="99"/><w:numId w:val="77"/></w:numPr></w:pPr></w:style>"#;
    let inner = r#"<w:tbl><w:tblPr><w:tblStyle w:val="A"/><w:tblLook w:val="zz"/></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#;
    let body = format!(
        r#"{}<w:tbl><w:tblPr><w:tblStyle w:val="B"/><w:tblLook w:val="FFFFFFFFFFFF"/></w:tblPr><w:tr><w:tc>{inner}<w:p/></w:tc></w:tr></w:tbl>"#,
        corpus::p("BadH", "Heading")
    );
    let doc = decode(corpus::package(&body, styles));
    let text = all_text(&doc);
    assert!(text.contains("inner") && text.contains("Heading"));
}

// ------------------------------------------------------------ layout fidelity

use oxi_core::ir::{
    Border, ListStyle, NumberFormat, ParaStyle, TabAlign, TabLeader, TabStop, TextStyle,
};

/// Every list in `blocks`, depth first, with its first item's text.
fn lists(blocks: &[Block], out: &mut Vec<(ListStyle, u32, String)>) {
    for b in blocks {
        if let Block::List {
            items,
            style,
            start,
            ..
        } = b
        {
            let mut first = String::new();
            if let Some(Block::Para { inlines, .. }) = items.first().and_then(|i| i.first()) {
                inl(inlines, &mut first);
            }
            out.push((style.clone(), *start, first));
            for item in items {
                lists(item, out);
            }
        }
    }
}

fn list_named(doc: &Doc, first: &str) -> (ListStyle, u32) {
    let mut all = Vec::new();
    lists(&doc.blocks, &mut all);
    all.into_iter()
        .find(|(_, _, f)| f == first)
        .map(|(s, n, _)| (s, n))
        .unwrap_or_else(|| panic!("no list starting with {first:?}"))
}

fn para_with<'a>(blocks: &'a [Block], needle: &str) -> Option<(&'a ParaStyle, &'a [Inline])> {
    for b in blocks {
        match b {
            Block::Para { style, inlines } => {
                let mut s = String::new();
                inl(inlines, &mut s);
                if s.contains(needle) {
                    return Some((style, inlines));
                }
            }
            Block::List { items, .. } => {
                if let Some(x) = items.iter().find_map(|i| para_with(i, needle)) {
                    return Some(x);
                }
            }
            Block::Table(t) => {
                if let Some(x) = t
                    .rows
                    .iter()
                    .flatten()
                    .find_map(|c| para_with(&c.blocks, needle))
                {
                    return Some(x);
                }
            }
            _ => {}
        }
    }
    None
}

fn run_style(inlines: &[Inline], needle: &str) -> TextStyle {
    inlines
        .iter()
        .find_map(|i| match i {
            Inline::Text { text, style } if text.contains(needle) => Some(style.clone()),
            _ => None,
        })
        .unwrap_or_else(|| panic!("no run {needle:?} in {inlines:?}"))
}

#[test]
fn list_number_formats_labels_and_bullets() {
    let doc = decode(corpus::business_docx());
    // Word's "%1." in decimal is the renderer's default.
    assert_eq!(
        list_named(&doc, "Grow enterprise accounts").0,
        ListStyle::default()
    );
    let (letters, _) = list_named(&doc, "Hire two account managers");
    assert_eq!(letters.format, NumberFormat::LowerLetter);
    assert_eq!(letters.label, "%2)");
    let (roman, _) = list_named(&doc, "Northern territory");
    assert_eq!(roman.format, NumberFormat::LowerRoman);
    assert_eq!(roman.label, "");
    assert_eq!(
        list_named(&doc, "Upper letter A").0.format,
        NumberFormat::UpperLetter
    );
    // A legal outline keeps its multi-level label.
    assert_eq!(list_named(&doc, "Legal sub-item").0.label, "%1.%2.");
    // Symbol and Courier "o" bullets are the default bullets.
    assert_eq!(list_named(&doc, "Bullet one").0, ListStyle::default());
    assert_eq!(list_named(&doc, "Nested bullet").0, ListStyle::default());
    // The appendix: upper roman, "(a)", zero-padded with a roman prefix.
    let (r, _) = list_named(&doc, "Roman one");
    assert_eq!((r.format, r.label.as_str()), (NumberFormat::UpperRoman, ""));
    let (p, _) = list_named(&doc, "Lettered in parentheses");
    assert_eq!(
        (p.format, p.label.as_str()),
        (NumberFormat::LowerLetter, "(%2)")
    );
    let (z, start) = list_named(&doc, "Zero-padded with the roman prefix");
    assert_eq!(
        (z.format, z.label.as_str()),
        (NumberFormat::DecimalZero, "%1-%3")
    );
    assert_eq!(start, 8);
    // Wingdings bullets become the characters they show.
    assert_eq!(
        list_named(&doc, "Wingdings square bullet").0.bullet,
        "\u{25AA}"
    );
    assert_eq!(
        list_named(&doc, "Wingdings arrow bullet").0.bullet,
        "\u{27A2}"
    );
}

#[test]
fn a_landscape_section_starts_mid_document() {
    let doc = decode(corpus::business_docx());
    let starts: Vec<_> = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            Block::Para { style, .. } => style.section_start,
            _ => None,
        })
        .collect();
    assert_eq!(starts.len(), 1, "{starts:?}");
    let p = starts[0];
    assert!(
        (p.width - 792.0).abs() < 0.5 && (p.height - 612.0).abs() < 0.5,
        "{p:?}"
    );
    assert!((p.margin_left - 54.0).abs() < 0.5);
    // The section begins right before the appendix heading; the empty
    // paragraph that carried the break is gone.
    let i = doc
        .blocks
        .iter()
        .position(|b| matches!(b, Block::Para { style, .. } if style.section_start.is_some()))
        .unwrap();
    assert!(matches!(
        &doc.blocks[i + 1],
        Block::Heading { level: 1, .. }
    ));
    assert!(!matches!(&doc.blocks[i - 1], Block::PageBreak));
}

#[test]
fn tab_stops_with_alignment_and_leaders() {
    let doc = decode(corpus::business_docx());
    let (toc, _) = para_with(&doc.blocks, "Summary1")
        .or_else(|| para_with(&doc.blocks, "Summary\t1"))
        .unwrap();
    assert_eq!(
        toc.tabs,
        [TabStop {
            pos: 467.5,
            align: TabAlign::Right,
            leader: TabLeader::Dot
        }]
    );
    let (form, _) = para_with(&doc.blocks, "Signed:").unwrap();
    let kinds: Vec<_> = form
        .tabs
        .iter()
        .map(|t| (t.pos, t.align, t.leader))
        .collect();
    assert_eq!(
        kinds,
        [
            (252.0, TabAlign::Left, TabLeader::Underscore),
            (288.0, TabAlign::Left, TabLeader::None),
            (648.0, TabAlign::Right, TabLeader::Underscore)
        ]
    );
    // Header style stops reach the header paragraph.
    let (hdr, _) = para_with(&doc.header, "Contoso").unwrap();
    assert_eq!(hdr.tabs.len(), 2);
    assert_eq!(hdr.tabs[0].align, TabAlign::Center);
}

fn tables(blocks: &[Block]) -> Vec<oxi_core::ir::DocTable> {
    blocks
        .iter()
        .filter_map(|b| match b {
            Block::Table(t) => Some(t.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn table_and_cell_borders() {
    let doc = decode(corpus::business_docx());
    let ts = tables(&doc.blocks);
    assert_eq!(ts.len(), 3);
    // Table Grid: half-point automatic lines everywhere.
    let grid = ts[0].borders.unwrap();
    let half = Border {
        style: Default::default(),
        width: 0.5,
        color: None,
    };
    assert_eq!((grid.top, grid.inside_h, grid.inside_v), (half, half, half));
    // The layout table has no lines at all.
    let layout = ts[1].borders.unwrap();
    for b in [
        layout.top,
        layout.bottom,
        layout.left,
        layout.right,
        layout.inside_h,
        layout.inside_v,
    ] {
        assert!(!b.is_visible(), "{layout:?}");
    }
    // No style and no borders: none; the header cells draw a red rule.
    let ruled = &ts[2];
    assert!(!ruled.borders.unwrap().top.is_visible());
    let b = ruled.rows[0][0].borders.bottom.unwrap();
    assert_eq!(b.width, 1.5);
    assert_eq!(b.color.map(|c| (c.r * 255.0).round() as u8), Some(0xC0));
    assert_eq!(ruled.rows[1][0].borders, Default::default());
}

#[test]
fn small_caps_and_character_spacing() {
    let doc = decode(corpus::business_docx());
    let (_, inlines) = para_with(&doc.blocks, "expanded").unwrap();
    assert!(run_style(inlines, "Small Caps").small_caps);
    assert!(run_style(inlines, "ALL CAPS").letter_spacing.is_none());
    assert_eq!(run_style(inlines, "expanded").letter_spacing, Some(3.0));
}

#[test]
fn heading_styles_carry_alignment_and_spacing() {
    let doc = decode(corpus::business_docx());
    let style = |l: u8| {
        doc.heading_styles
            .iter()
            .find(|(x, _)| *x == l)
            .map(|(_, s)| s.clone())
            .unwrap_or_else(|| panic!("no heading {l} style: {:?}", doc.heading_styles))
    };
    let h1 = style(1);
    assert_eq!((h1.space_before, h1.space_after), (12.0, 0.0));
    assert!(h1.keep_with_next);
    let h4 = style(4);
    assert_eq!(h4.align, oxi_core::ir::Align::Center);
    assert_eq!((h4.space_before, h4.space_after), (18.0, 6.0));
}

#[test]
fn first_and_even_page_headers() {
    let doc = decode(corpus::business_docx());
    let text = |b: &[Block]| {
        let mut s = String::new();
        blocks(b, &mut s);
        s
    };
    assert!(text(&doc.header).contains("Contoso Ltd"));
    assert!(text(doc.header_first.as_deref().unwrap()).contains("Board copy"));
    assert!(text(doc.header_even.as_deref().unwrap()).contains("Even page header"));
    // The footers name the default part for every page.
    assert_eq!(doc.footer_first, None);
    assert_eq!(doc.footer_even, None);
    // A title page with no first-page part has a blank first page.
    let body = format!(
        "{}<w:sectPr><w:headerReference w:type=\"default\" r:id=\"rId4\"/><w:titlePg/></w:sectPr>",
        corpus::p("", "x")
    );
    let doc = decode(corpus::package(&body, ""));
    assert_eq!(doc.header_first, Some(Vec::new()));
    assert_eq!(doc.footer_first, Some(Vec::new()));
}

#[test]
fn headers_of_a_later_section_when_the_cover_section_has_none() {
    let text = |b: &[Block]| {
        let mut s = String::new();
        blocks(b, &mut s);
        s
    };
    let cover = format!(
        "{}<w:p><w:pPr><w:sectPr><w:titlePg/></w:sectPr></w:pPr></w:p>",
        corpus::p("", "Cover")
    );
    let body_paras: String = (0..5)
        .map(|i| corpus::p("", &format!("body {i}")))
        .collect();
    let last = "<w:sectPr><w:headerReference w:type=\"default\" r:id=\"rId4\"/>\
                <w:headerReference w:type=\"first\" r:id=\"rId10\"/>\
                <w:footerReference w:type=\"default\" r:id=\"rId5\"/><w:titlePg/></w:sectPr>";
    let doc = decode(corpus::package(&format!("{cover}{body_paras}{last}"), ""));
    assert!(
        text(&doc.header).contains("Contoso Ltd"),
        "{:?}",
        doc.header
    );
    assert!(text(&doc.footer).contains("Page"));
    // Page 1 is the cover section's, which has no header or footer; the
    // later section's own first-page header is not used for it.
    assert_eq!(doc.header_first, Some(Vec::new()));
    assert_eq!(doc.footer_first, Some(Vec::new()));

    // When the first section holds most of the body, it keeps its (absent)
    // headers.
    let long_first = format!(
        "{body_paras}<w:p><w:pPr><w:sectPr/></w:pPr></w:p>{}{last}",
        corpus::p("", "tail")
    );
    let doc = decode(corpus::package(&long_first, ""));
    assert!(doc.header.is_empty() && doc.footer.is_empty());
    assert_eq!(doc.header_first, None);
}

#[test]
fn hostile_section_header_references_do_not_panic() {
    // References to missing relationships, wrong relationship kinds, empty
    // ids and a self-referencing section chain.
    let body = format!(
        "{}<w:p><w:pPr><w:sectPr><w:headerReference/><w:titlePg w:val=\"zz\"/></w:sectPr></w:pPr></w:p>\
         <w:p><w:pPr><w:sectPr><w:headerReference w:type=\"first\" r:id=\"rId999\"/>\
         <w:footerReference w:type=\"bogus\" r:id=\"\"/></w:sectPr></w:pPr></w:p>{}\
         <w:sectPr><w:headerReference w:type=\"even\" r:id=\"rId5\"/><w:footerReference r:id=\"rId4\"/></w:sectPr>",
        corpus::p("", "a"),
        corpus::p("", "b")
    );
    let doc = decode(corpus::package(&body, ""));
    assert!(all_text(&doc).contains('b'));
}

#[test]
fn hostile_layout_properties_do_not_panic() {
    let numbering_hostile = r#"<w:style w:type="paragraph" w:styleId="T"><w:name w:val="t"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="abc"/><w:tab w:val="clear" w:pos="-99999999999999999999"/><w:tab w:val="decimal" w:pos="1e300" w:leader="??"/><w:tab w:val="bar" w:pos="100"/></w:tabs></w:pPr><w:rPr><w:spacing w:val="NaN"/></w:rPr></w:style>"#;
    let cell = r#"<w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="-5" w:color="zz"/><w:bottom w:sz="99999999"/></w:tcBorders></w:tcPr><w:p><w:r><w:t>c</w:t></w:r></w:p></w:tc>"#;
    let body = format!(
        r#"<w:p><w:pPr><w:pStyle w:val="T"/><w:tabs><w:tab w:val="left" w:pos="-720"/></w:tabs></w:pPr><w:r><w:rPr><w:spacing w:val="-999999"/></w:rPr><w:t>a&#9;b</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblBorders><w:top w:val="dashed" w:sz="1e9"/><w:insideH/></w:tblBorders></w:tblPr><w:tr>{cell}</w:tr></w:tbl>
<w:p><w:pPr><w:sectPr><w:pgSz w:w="-1" w:h="NaN"/><w:type w:val="evenPage"/></w:sectPr></w:pPr></w:p>
<w:p><w:pPr><w:sectPr><w:titlePg w:val="0"/></w:sectPr></w:pPr></w:p>{}"#,
        corpus::p("", "after")
    );
    let doc = decode(corpus::package(&body, numbering_hostile));
    let text = all_text(&doc);
    assert!(text.contains("after") && text.contains('c'));
    let (p, inlines) = para_with(&doc.blocks, "a").unwrap();
    // Negative and unparsable stops are dropped; spacing is bounded.
    assert!(p.tabs.iter().all(|t| t.pos >= 0.0 && t.pos.is_finite()));
    let sp = run_style(inlines, "a").letter_spacing.unwrap();
    assert!(sp.is_finite() && sp >= -100.0);
    let t = tables(&doc.blocks).remove(0);
    let b = t.borders.unwrap();
    assert!(b.top.width <= 12.0 && b.inside_h.width > 0.0);
    assert!(t.rows[0][0].borders.top.unwrap().width > 0.0);
}
