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
