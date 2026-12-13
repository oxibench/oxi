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
                        },
                    ],
                ],
            },
            Block::Table(DocTable {
                widths: vec![100.0, 150.0, 120.0],
                header_rows: 1,
                rows: vec![
                    vec![cell("H1"), cell("H2"), cell("H3")],
                    vec![merged, tall],
                    vec![cell("a"), cell("b")],
                ],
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
                        },
                    ],
                ],
            },
            Block::Table(DocTable {
                widths: vec![],
                header_rows: 1,
                rows: vec![
                    vec![cell("Item"), h2],
                    vec![cell("apple"), right],
                    vec![cell("pear"), right2],
                ],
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
