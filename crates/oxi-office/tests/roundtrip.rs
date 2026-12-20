//! Round trips through the registered codecs: Doc -> format -> Doc must give the
//! same Doc for everything the format can represent.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Field, Inline, Meta, PageSetup, ParaStyle, Resource,
    TextStyle,
};
use oxi_core::{Bytes, Ctx, Options, Registry, Value};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_office::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn encode(ctx: &Ctx, fmt: &str, doc: &Doc) -> Vec<u8> {
    let tool = ctx.registry.get(&format!("office.encode.{fmt}")).unwrap();
    let out = tool
        .run(ctx, vec![Value::from(doc.clone())], &Options::empty())
        .unwrap();
    out.into_iter()
        .next()
        .unwrap()
        .into_blob()
        .unwrap()
        .data
        .to_vec()
}

fn decode(ctx: &Ctx, fmt: &str, data: Vec<u8>) -> Doc {
    let tool = ctx.registry.get(&format!("office.decode.{fmt}")).unwrap();
    let format = tool.signature().input;
    let oxi_core::Kind::Format(f) = format else {
        panic!()
    };
    let out = tool
        .run(
            ctx,
            vec![Value::Bytes(oxi_core::Blob::new(data, f))],
            &Options::empty(),
        )
        .unwrap();
    out.into_iter().next().unwrap().into_doc().unwrap()
}

fn round_trip(fmt: &str, doc: &Doc) -> Doc {
    let ctx = ctx();
    let bytes = encode(&ctx, fmt, doc);
    decode(&ctx, fmt, bytes)
}

fn assert_same(fmt: &str, want: &Doc, got: &Doc) {
    assert_eq!(want.meta, got.meta, "{fmt}: meta");
    assert_eq!(want.page, got.page, "{fmt}: page");
    assert_eq!(want.header, got.header, "{fmt}: header");
    assert_eq!(want.footer, got.footer, "{fmt}: footer");
    assert_eq!(
        want.blocks.len(),
        got.blocks.len(),
        "{fmt}: block count\n{:#?}",
        got.blocks
    );
    for (i, (a, b)) in want.blocks.iter().zip(&got.blocks).enumerate() {
        assert_eq!(a, b, "{fmt}: block {i}");
    }
    assert_eq!(
        want.resources.len(),
        got.resources.len(),
        "{fmt}: resources"
    );
    for (a, b) in want.resources.iter().zip(&got.resources) {
        assert_eq!(a.data, b.data, "{fmt}: resource bytes");
        assert_eq!(a.mime, b.mime, "{fmt}: resource mime");
    }
}

fn t(s: &str) -> Inline {
    Inline::Text {
        text: s.into(),
        style: TextStyle::default(),
    }
}

fn ts(s: &str, style: TextStyle) -> Inline {
    Inline::Text {
        text: s.into(),
        style,
    }
}

fn p(inlines: Vec<Inline>) -> Block {
    Block::Para {
        style: ParaStyle::default(),
        inlines,
    }
}

fn cell(text: &str) -> Cell {
    Cell {
        blocks: vec![p(vec![t(text)])],
        col_span: 1,
        row_span: 1,
        fill: None,
        align: Align::Left,
        borders: oxi_core::ir::CellBorders::default(),
        ..Cell::default()
    }
}

/// A 2x1 PNG.
fn png() -> Vec<u8> {
    let mut v = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    v.extend_from_slice(&[0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
    v.extend_from_slice(b"\0\0\0\0IEND\xaeB`\x82");
    v
}

/// Everything the IR can hold.
fn rich() -> Doc {
    let bold = TextStyle {
        bold: true,
        ..TextStyle::default()
    };
    let fancy = TextStyle {
        italic: true,
        underline: true,
        strike: true,
        small_caps: true,
        font: Some("Georgia".into()),
        size: Some(14.0),
        color: Some(Color::rgba8(0x12, 0x34, 0x56, 255)),
        highlight: Some(Color::rgba8(0xFF, 0xFF, 0x00, 255)),
        ..TextStyle::default()
    };
    let sup = TextStyle {
        superscript: true,
        ..TextStyle::default()
    };
    let sub = TextStyle {
        subscript: true,
        ..TextStyle::default()
    };
    let styled_para = ParaStyle {
        align: Align::Justify,
        indent_left: 36.0,
        indent_right: 18.0,
        indent_first: 12.0,
        space_before: 6.0,
        space_after: 12.0,
        line_height: Some(1.5),
        keep_with_next: true,
        page_break_before: false,
        tabs: Vec::new(),
        section_start: None,
    };
    let mut merged = cell("merged across");
    merged.col_span = 2;
    merged.fill = Some(Color::rgba8(0xDD, 0xEE, 0xFF, 255));
    let mut tall = cell("tall");
    tall.row_span = 2;
    tall.align = Align::Center;
    Doc {
        meta: Meta {
            title: Some("Round trip".into()),
            author: Some("Ada Lovelace".into()),
            subject: Some("Testing".into()),
            keywords: vec!["one".into(), "two".into()],
            language: Some("en-GB".into()),
            created: Some("2024-01-02T03:04:05Z".into()),
            modified: Some("2024-02-03T04:05:06Z".into()),
        },
        page: PageSetup {
            width: 612.0,
            height: 792.0,
            margin_top: 54.0,
            margin_right: 54.0,
            margin_bottom: 54.0,
            margin_left: 54.0,
            columns: 2,
        },
        header: vec![p(vec![t("Header text")])],
        footer: vec![p(vec![
            t("Page "),
            Inline::Field(Field::PageNumber),
            t(" of "),
            Inline::Field(Field::PageCount),
        ])],
        blocks: vec![
            Block::Heading {
                level: 1,
                inlines: vec![t("Title")],
            },
            p(vec![
                t("Plain, "),
                ts("bold", bold.clone()),
                t(", "),
                ts("fancy", fancy),
                t(", E=mc"),
                ts("2", sup),
                t(", H"),
                ts("2", sub),
                t("O."),
            ]),
            Block::Para {
                style: styled_para,
                inlines: vec![t("Styled paragraph.")],
            },
            Block::Para {
                style: ParaStyle {
                    align: Align::Center,
                    page_break_before: true,
                    ..ParaStyle::default()
                },
                inlines: vec![t("Centred, new page.")],
            },
            Block::Heading {
                level: 2,
                inlines: vec![t("Lists")],
            },
            Block::List {
                ordered: true,
                start: 3,
                items: vec![
                    vec![p(vec![t("three")])],
                    vec![
                        p(vec![t("four")]),
                        Block::List {
                            ordered: false,
                            start: 1,
                            items: vec![vec![p(vec![t("bullet a")])], vec![p(vec![t("bullet b")])]],
                            style: oxi_core::ir::ListStyle::default(),
                        },
                    ],
                ],
                style: oxi_core::ir::ListStyle::default(),
            },
            Block::Table(DocTable {
                widths: vec![100.0, 150.0, 120.0],
                header_rows: 1,
                rows: vec![
                    vec![cell("H1"), cell("H2"), cell("H3")],
                    vec![merged, tall],
                    vec![cell("a"), cell("b")],
                ],
                borders: None,
                ..DocTable::default()
            }),
            p(vec![
                t("A "),
                Inline::Link {
                    url: "https://example.com/x?a=1&b=2".into(),
                    inlines: vec![t("link")],
                },
                t(" and a note"),
                Inline::Footnote(vec![p(vec![t("The footnote.")])]),
                t(" and an image "),
                Inline::Image {
                    resource: 0,
                    alt: "A picture".into(),
                    width: Some(30.0),
                    height: Some(15.0),
                },
                Inline::LineBreak,
                t("after break."),
            ]),
            Block::Code {
                lang: None,
                text: "fn main() {\n    println!(\"hi\");\n}".into(),
            },
            Block::Quote(vec![p(vec![t("Quoted text.")])]),
            Block::Rule,
            Block::PageBreak,
            p(vec![t("Last.")]),
        ],
        resources: vec![Resource {
            name: "image1.png".into(),
            mime: "image/png".into(),
            data: Bytes::from(png()),
        }],
        ..Doc::default()
    }
}

#[test]
fn docx_round_trip() {
    let doc = rich();
    assert_same("docx", &doc, &round_trip("docx", &doc));
}

#[test]
fn odt_round_trip() {
    let doc = rich();
    assert_same("odt", &doc, &round_trip("odt", &doc));
}

#[test]
fn html_round_trip() {
    let doc = rich();
    assert_same("html", &doc, &round_trip("html", &doc));
}

/// What Markdown holds: structure, emphasis, links, images, notes, GFM tables
/// without spans or fills, code with a language. No page setup, paragraph or
/// font formatting, headers or footers.
fn markdown_doc() -> Doc {
    let bold = TextStyle {
        bold: true,
        ..TextStyle::default()
    };
    let italic = TextStyle {
        italic: true,
        ..TextStyle::default()
    };
    let strike = TextStyle {
        strike: true,
        ..TextStyle::default()
    };
    let code = TextStyle {
        code: true,
        ..TextStyle::default()
    };
    let mut right = cell("2");
    right.align = Align::Right;
    let mut right2 = cell("10");
    right2.align = Align::Right;
    let mut h2 = cell("Qty");
    h2.align = Align::Right;
    Doc {
        meta: Meta {
            title: Some("Markdown".into()),
            author: Some("Grace Hopper".into()),
            ..Meta::default()
        },
        blocks: vec![
            Block::Heading {
                level: 1,
                inlines: vec![t("Title")],
            },
            p(vec![
                t("Some "),
                ts("bold", bold),
                t(", "),
                ts("italic", italic),
                t(", "),
                ts("gone", strike),
                t(" and "),
                ts("code()", code),
                t(" with *stars* and _under_ [brackets] # hash."),
            ]),
            Block::List {
                ordered: true,
                start: 5,
                items: vec![
                    vec![p(vec![t("five")])],
                    vec![
                        p(vec![t("six")]),
                        Block::List {
                            ordered: false,
                            start: 1,
                            items: vec![vec![p(vec![t("nested")])]],
                            style: oxi_core::ir::ListStyle::default(),
                        },
                    ],
                ],
                style: oxi_core::ir::ListStyle::default(),
            },
            Block::Table(DocTable {
                widths: vec![],
                header_rows: 1,
                rows: vec![
                    vec![cell("Item"), h2],
                    vec![cell("apple"), right],
                    vec![cell("pear"), right2],
                ],
                borders: None,
                ..DocTable::default()
            }),
            p(vec![
                Inline::Link {
                    url: "https://example.com/".into(),
                    inlines: vec![t("link")],
                },
                t(" and note"),
                Inline::Footnote(vec![p(vec![t("A note.")])]),
                t(" and image "),
                Inline::Image {
                    resource: 0,
                    alt: "pic".into(),
                    width: None,
                    height: None,
                },
                Inline::LineBreak,
                t("next line"),
            ]),
            Block::Code {
                lang: Some("rust".into()),
                text: "let x = 1;\nlet y = 2;".into(),
            },
            Block::Quote(vec![p(vec![t("Quoted.")])]),
            Block::Rule,
            Block::PageBreak,
            p(vec![t("End.")]),
        ],
        resources: vec![Resource {
            name: "image1.png".into(),
            mime: "image/png".into(),
            data: Bytes::from(png()),
        }],
        ..Doc::default()
    }
}

#[test]
fn markdown_round_trip() {
    let doc = markdown_doc();
    assert_same("markdown", &doc, &round_trip("markdown", &doc));
}

#[test]
fn markdown_doc_also_survives_docx_odt_html() {
    // Code-block languages are lost by DOCX and ODT; everything else stays.
    let mut doc = markdown_doc();
    for b in &mut doc.blocks {
        if let Block::Code { lang, .. } = b {
            *lang = None;
        }
        if let Block::Para { inlines, .. } = b {
            for i in inlines {
                if let Inline::Image { width, height, .. } = i {
                    // DOCX and ODT store explicit sizes: 2x1 px at 96 dpi.
                    *width = Some(1.5);
                    *height = Some(0.75);
                }
            }
        }
    }
    for fmt in ["docx", "odt", "html"] {
        assert_same(fmt, &doc, &round_trip(fmt, &doc));
    }
}

#[test]
fn lossy_encoders_keep_the_text() {
    let doc = rich();
    for fmt in ["rtf", "txt", "epub", "markdown"] {
        let back = round_trip(fmt, &doc);
        let ctx = ctx();
        let text = String::from_utf8(encode(&ctx, "txt", &back)).unwrap();
        for needle in [
            "Title",
            "Styled paragraph.",
            "bullet b",
            "merged across",
            "Quoted text.",
            "Last.",
        ] {
            assert!(text.contains(needle), "{fmt}: lost `{needle}`:\n{text}");
        }
    }
}

#[test]
fn encoders_declare_honest_costs() {
    let ctx = ctx();
    for (fmt, lossy) in [
        ("docx", false),
        ("odt", false),
        ("html", false),
        ("rtf", true),
        ("markdown", true),
        ("epub", true),
        ("txt", true),
    ] {
        let tool = ctx.registry.get(&format!("office.encode.{fmt}")).unwrap();
        assert_eq!(tool.estimate(None).lossy, lossy, "{fmt}");
    }
}

#[test]
fn deterministic_output() {
    let doc = rich();
    for fmt in ["docx", "odt", "epub", "rtf", "html", "markdown"] {
        let ctx = ctx();
        assert_eq!(encode(&ctx, fmt, &doc), encode(&ctx, fmt, &doc), "{fmt}");
    }
}

/// Lists with formats and labels, a section change, tab stops, borders,
/// character spacing, heading styles and first / even page headers.
fn layout_doc() -> Doc {
    use oxi_core::ir::{
        Border, CellBorders, ListStyle, NumberFormat, TabAlign, TabLeader, TabStop, TableBorders,
    };
    let red = Border {
        style: Default::default(),
        width: 1.5,
        color: Some(Color::rgba8(0xC0, 0, 0, 255)),
    };
    let mut ruled = cell("Metric");
    ruled.borders = CellBorders {
        bottom: Some(red),
        ..CellBorders::default()
    };
    let landscape = PageSetup {
        width: 792.0,
        height: 612.0,
        margin_top: 54.0,
        margin_right: 54.0,
        margin_bottom: 54.0,
        margin_left: 54.0,
        columns: 1,
    };
    Doc {
        page: PageSetup {
            width: 612.0,
            height: 792.0,
            ..PageSetup::default()
        },
        header: vec![p(vec![t("Running header")])],
        footer: vec![p(vec![t("Footer")])],
        header_first: Some(Vec::new()),
        header_even: Some(vec![p(vec![t("Even header")])]),
        heading_styles: vec![(
            1,
            ParaStyle {
                align: Align::Center,
                space_before: 12.0,
                space_after: 6.0,
                keep_with_next: true,
                ..ParaStyle::default()
            },
        )],
        blocks: vec![
            Block::Heading {
                level: 1,
                inlines: vec![t("Title")],
            },
            Block::Para {
                style: ParaStyle {
                    tabs: vec![
                        TabStop {
                            pos: 72.0,
                            align: TabAlign::Left,
                            leader: TabLeader::None,
                        },
                        TabStop {
                            pos: 468.0,
                            align: TabAlign::Right,
                            leader: TabLeader::Dot,
                        },
                    ],
                    ..ParaStyle::default()
                },
                inlines: vec![t("Summary\t\t3")],
            },
            Block::Para {
                style: ParaStyle::default(),
                inlines: vec![ts(
                    "spaced",
                    TextStyle {
                        letter_spacing: Some(1.5),
                        small_caps: true,
                        ..TextStyle::default()
                    },
                )],
            },
            Block::List {
                ordered: true,
                start: 2,
                items: vec![
                    vec![
                        p(vec![t("roman")]),
                        Block::List {
                            ordered: true,
                            start: 1,
                            items: vec![vec![p(vec![t("legal")])]],
                            style: ListStyle {
                                format: NumberFormat::Decimal,
                                label: "%1.%2.".into(),
                                bullet: String::new(),
                            },
                        },
                    ],
                    vec![p(vec![t("roman 3")])],
                ],
                style: ListStyle {
                    format: NumberFormat::UpperRoman,
                    label: "(%1)".into(),
                    bullet: String::new(),
                },
            },
            Block::List {
                ordered: false,
                start: 1,
                items: vec![vec![p(vec![t("arrow")])]],
                style: ListStyle {
                    bullet: "\u{27A2}".into(),
                    ..ListStyle::default()
                },
            },
            Block::Para {
                style: ParaStyle {
                    section_start: Some(landscape),
                    ..ParaStyle::default()
                },
                inlines: Vec::new(),
            },
            Block::Table(DocTable {
                widths: vec![100.0, 100.0],
                header_rows: 0,
                rows: vec![vec![ruled, cell("Value")], vec![cell("a"), cell("b")]],
                borders: Some(TableBorders::default()),
                ..DocTable::default()
            }),
            Block::Table(DocTable {
                widths: vec![100.0],
                header_rows: 0,
                rows: vec![vec![cell("grid")]],
                borders: Some(TableBorders {
                    top: red,
                    inside_h: Border {
                        style: Default::default(),
                        width: 0.25,
                        color: None,
                    },
                    ..TableBorders::default()
                }),
                ..DocTable::default()
            }),
        ],
        ..Doc::default()
    }
}

#[test]
fn docx_round_trip_keeps_layout_fields() {
    let doc = layout_doc();
    let got = round_trip("docx", &doc);
    assert_same("docx", &doc, &got);
    assert_eq!(doc.header_first, got.header_first, "first header");
    assert_eq!(doc.header_even, got.header_even, "even header");
    assert_eq!(doc.footer_first, got.footer_first, "first footer");
    assert_eq!(doc.footer_even, got.footer_even, "even footer");
    assert_eq!(doc.heading_styles, got.heading_styles, "heading styles");
}

#[test]
fn html_list_types_small_caps_and_letter_spacing() {
    use oxi_core::ir::NumberFormat;
    let ctx = ctx();
    let html = br#"<html><body><ol type="i" start="2"><li>two</li><li>three</li></ol>
<ul style="list-style-type: square"><li>sq</li></ul>
<ol style="list-style: upper-alpha inside"><li>A</li></ol>
<p><span style="font-variant: small-caps; letter-spacing: 2pt">caps</span> <span style="letter-spacing: x">bad</span></p></body></html>"#;
    let doc = decode(&ctx, "html", html.to_vec());
    let styles: Vec<_> = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            Block::List { style, .. } => Some(style.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(styles.len(), 3, "{:#?}", doc.blocks);
    assert_eq!(styles[0].format, NumberFormat::LowerRoman);
    assert_eq!(styles[1].bullet, "\u{25AA}");
    assert_eq!(styles[2].format, NumberFormat::UpperLetter);
    let Some(Block::Para { inlines, .. }) = doc.blocks.last() else {
        panic!("{:#?}", doc.blocks)
    };
    let Inline::Text { style, .. } = &inlines[0] else {
        panic!()
    };
    assert!(style.small_caps);
    assert_eq!(style.letter_spacing, Some(2.0));
    // The HTML writer keeps the format.
    let again = round_trip("html", &doc);
    assert_eq!(again.blocks.len(), doc.blocks.len());
    assert!(
        matches!(&again.blocks[0], Block::List { style, .. } if style.format == NumberFormat::LowerRoman)
    );
}

#[test]
fn web_encoders_alone_write_the_same_html_and_markdown() {
    let mut reg = Registry::new();
    oxi_office::codecs::register_web_encoders(&mut reg);
    let mut ids: Vec<&str> = reg.tools().map(|t| t.id()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["office.encode.html", "office.encode.markdown"]);
    let web = Ctx::new(Arc::new(reg));
    let full = ctx();
    let doc = rich();
    for fmt in ["html", "markdown"] {
        assert_eq!(encode(&web, fmt, &doc), encode(&full, fmt, &doc), "{fmt}");
    }
    // No decoders, so a hostile input has nothing to reach.
    assert!(web.registry.get("office.decode.docx").is_none());
}
