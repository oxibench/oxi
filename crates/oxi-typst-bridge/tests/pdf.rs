//! `office.encode.pdf`: re-parse the PDF with a pure-Rust parser and check
//! pages, page size and extractable text; prove the escaping boundary; check
//! determinism and page limits.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Field, Inline, Meta, PageSetup, ParaStyle, Resource,
    TextStyle,
};
use oxi_core::{Bytes, Ctx, Event, Options, Registry, Reporter, Value};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Collect(Mutex<Vec<(String, String)>>);

impl Reporter for Collect {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, message, .. } = event {
            self.0.lock().unwrap().push((code, message));
        }
    }
}

fn ctx() -> (Ctx, Arc<Collect>) {
    let mut reg = Registry::new();
    oxi_typst_bridge::register(&mut reg);
    let mut ctx = Ctx::new(Arc::new(reg));
    let c = Arc::new(Collect::default());
    ctx.reporter = c.clone();
    ctx.now_epoch = 1_700_000_000;
    (ctx, c)
}

fn pdf_with(ctx: &Ctx, doc: &Doc) -> oxi_core::Result<Vec<u8>> {
    let tool = ctx.registry.get("office.encode.pdf").unwrap();
    let out = tool.run(ctx, vec![Value::from(doc.clone())], &Options::empty())?;
    Ok(out
        .into_iter()
        .next()
        .unwrap()
        .into_blob()
        .unwrap()
        .data
        .to_vec())
}

fn pdf(doc: &Doc) -> Vec<u8> {
    pdf_with(&ctx().0, doc).unwrap()
}

fn t(s: &str) -> Inline {
    Inline::Text {
        text: s.into(),
        style: TextStyle::default(),
    }
}

fn p(inlines: Vec<Inline>) -> Block {
    Block::Para {
        style: ParaStyle::default(),
        inlines,
    }
}

fn cell(s: &str) -> Cell {
    Cell {
        blocks: vec![p(vec![t(s)])],
        col_span: 1,
        row_span: 1,
        fill: None,
        align: Align::Left,
    }
}

/// Text of every page, whitespace removed (layout splits words into runs).
fn text_of(pdf: &[u8]) -> (lopdf::Document, String) {
    let d = lopdf::Document::load_mem(pdf).unwrap();
    let pages: Vec<u32> = d.get_pages().keys().copied().collect();
    let text = d.extract_text(&pages).unwrap();
    let squeezed: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    (d, squeezed)
}

fn squeeze(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

fn media_box(d: &lopdf::Document) -> (f32, f32) {
    let (_, id) = d.get_pages().into_iter().next().unwrap();
    let page = d.get_dictionary(id).unwrap();
    let mb = page.get(b"MediaBox").unwrap().as_array().unwrap();
    let n = |o: &lopdf::Object| match o {
        lopdf::Object::Integer(i) => *i as f32,
        lopdf::Object::Real(r) => *r as f32,
        _ => panic!("{o:?}"),
    };
    (n(&mb[2]) - n(&mb[0]), n(&mb[3]) - n(&mb[1]))
}

fn png() -> Vec<u8> {
    // A valid 1x1 red PNG.
    vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
        0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ]
}

fn rich() -> Doc {
    let mut merged = cell("MergedCell");
    merged.col_span = 2;
    merged.fill = Some(Color::rgba8(0xDD, 0xEE, 0xFF, 255));
    let mut tall = cell("TallCell");
    tall.row_span = 2;
    Doc {
        meta: Meta {
            title: Some("Bridge test".into()),
            author: Some("Ada".into()),
            ..Meta::default()
        },
        page: PageSetup {
            width: 612.0,
            height: 792.0,
            ..PageSetup::default()
        },
        header: vec![p(vec![t("RunningHeader")])],
        footer: vec![p(vec![
            t("Page "),
            Inline::Field(Field::PageNumber),
            t(" of "),
            Inline::Field(Field::PageCount),
        ])],
        blocks: vec![
            Block::Heading {
                level: 1,
                inlines: vec![t("MainHeading")],
            },
            Block::Para {
                style: ParaStyle {
                    align: Align::Justify,
                    indent_left: 18.0,
                    indent_first: 12.0,
                    space_after: 6.0,
                    line_height: Some(1.5),
                    keep_with_next: true,
                    ..ParaStyle::default()
                },
                inlines: vec![
                    t("BodyText with "),
                    Inline::Text {
                        text: "styled".into(),
                        style: TextStyle {
                            bold: true,
                            italic: true,
                            underline: true,
                            strike: true,
                            small_caps: true,
                            font: Some("Calibri".into()),
                            size: Some(13.0),
                            color: Some(Color::rgba8(200, 0, 0, 255)),
                            highlight: Some(Color::rgba8(255, 255, 0, 255)),
                            ..TextStyle::default()
                        },
                    },
                    Inline::Text {
                        text: "sup".into(),
                        style: TextStyle {
                            superscript: true,
                            ..TextStyle::default()
                        },
                    },
                    Inline::Footnote(vec![p(vec![t("FootnoteText")])]),
                    Inline::Link {
                        url: "https://example.com".into(),
                        inlines: vec![t(" LinkText")],
                    },
                    Inline::LineBreak,
                    Inline::Image {
                        resource: 0,
                        alt: "red".into(),
                        width: Some(20.0),
                        height: None,
                    },
                ],
            },
            Block::List {
                ordered: true,
                start: 3,
                items: vec![
                    vec![p(vec![t("ItemThree")])],
                    vec![
                        p(vec![t("ItemFour")]),
                        Block::List {
                            ordered: false,
                            start: 1,
                            items: vec![vec![p(vec![t("NestedBullet")])]],
                        },
                    ],
                ],
            },
            Block::Table(DocTable {
                widths: vec![120.0, 120.0, 120.0],
                header_rows: 1,
                rows: vec![
                    vec![cell("HeadA"), cell("HeadB"), cell("HeadC")],
                    vec![merged, tall],
                    vec![cell("CellA"), cell("CellB")],
                ],
            }),
            Block::Code {
                lang: Some("rust".into()),
                text: "fn main() {}".into(),
            },
            Block::Quote(vec![p(vec![t("QuotedText")])]),
            Block::Rule,
            Block::PageBreak,
            p(vec![t("SecondPage")]),
        ],
        resources: vec![Resource {
            name: "red.png".into(),
            mime: "image/png".into(),
            data: Bytes::from(png()),
        }],
    }
}

#[test]
fn pdf_reparses_with_pages_size_and_text() {
    let bytes = pdf(&rich());
    assert!(bytes.starts_with(b"%PDF-"));
    let (d, text) = text_of(&bytes);
    assert_eq!(d.get_pages().len(), 2, "{text}");
    let (w, h) = media_box(&d);
    assert!(
        (w - 612.0).abs() < 0.5 && (h - 792.0).abs() < 0.5,
        "{w}x{h}"
    );
    for needle in [
        "MainHeading",
        "BodyTextwith",
        "styled",
        "FootnoteText",
        "RunningHeader",
        "HeadA",
        "MergedCell",
        "TallCell",
        "CellB",
        "ItemThree",
        "NestedBullet",
        "QuotedText",
        "SecondPage",
        "fnmain(){}",
        "Page1of2",
        "Page2of2",
    ] {
        assert!(text.contains(needle), "missing `{needle}` in:\n{text}");
    }
}

#[test]
fn a4_and_columns() {
    let doc = Doc {
        page: PageSetup {
            columns: 2,
            ..PageSetup::default()
        },
        blocks: vec![p(vec![t("A4")])],
        ..Doc::default()
    };
    let (d, _) = text_of(&pdf(&doc));
    let (w, h) = media_box(&d);
    assert!(
        (w - 595.28).abs() < 0.5 && (h - 841.89).abs() < 0.5,
        "{w}x{h}"
    );
}

#[test]
fn injection_is_inert() {
    let hostile = "#import \"@preview/evil:1.0.0\": *  #read(\"/etc/passwd\") `code` $x^2$ *bold* _em_ @ref <label> \\ // comment #let x = 1 #x \"quote\" ] [ } { #set page(width: 10pt) #pagebreak()";
    let doc = Doc {
        header: vec![p(vec![t(hostile)])],
        blocks: vec![
            p(vec![t(hostile)]),
            p(vec![Inline::Link {
                url: "https://x\") #read(\"/etc/passwd".into(),
                inlines: vec![t("link")],
            }]),
            Block::Code {
                lang: Some("rust\") #read(\"/etc/passwd".into()),
                text: hostile.into(),
            },
            p(vec![Inline::Text {
                text: "font".into(),
                style: TextStyle {
                    font: Some("X\") #read(\"/etc/passwd\") (\"".into()),
                    ..TextStyle::default()
                },
            }]),
        ],
        meta: Meta {
            title: Some(hostile.into()),
            language: Some("en\") #read(\"/etc/passwd".into()),
            ..Meta::default()
        },
        ..Doc::default()
    };

    // The markup keeps the text inside string literals.
    let (ctx, warnings) = ctx();
    let (markup, _, _) = oxi_typst_bridge::to_markup(&ctx, &doc).unwrap();
    assert!(
        !markup.contains("#read(\"/etc"),
        "unescaped read in:\n{markup}"
    );
    assert!(!markup.contains("\n#import"), "{markup}");

    // It compiles, the text appears literally, and no file was requested.
    let bytes = pdf_with(&ctx, &doc).unwrap();
    let (d, text) = text_of(&bytes);
    assert_eq!(
        d.get_pages().len(),
        1,
        "a `#pagebreak()` or `#set page` in the text took effect"
    );
    let (w, _) = media_box(&d);
    assert!((w - 595.28).abs() < 0.5, "page width changed to {w}");
    let want = squeeze(hostile);
    assert!(
        text.contains(&want),
        "literal text missing.\nwant: {want}\ngot:  {text}"
    );
    let codes: Vec<String> = warnings
        .0
        .lock()
        .unwrap()
        .iter()
        .map(|(c, _)| c.clone())
        .collect();
    assert!(
        !codes.iter().any(|c| c == "W-OFFICE-LAYOUT-ACCESS"),
        "layout tried to read files: {:?}",
        warnings.0.lock().unwrap()
    );
}

#[test]
fn deterministic_bytes() {
    let mut a = ctx().0;
    a.deterministic = true;
    let mut b = ctx().0;
    b.deterministic = true;
    let doc = rich();
    assert_eq!(pdf_with(&a, &doc).unwrap(), pdf_with(&b, &doc).unwrap());
}

fn long_doc(pages: usize) -> Doc {
    let mut blocks = Vec::new();
    for i in 0..pages {
        blocks.push(Block::Heading {
            level: 2,
            inlines: vec![t(&format!("Section {i}"))],
        });
        blocks.push(p(vec![t(&"Lorem ipsum dolor sit amet. ".repeat(20))]));
        blocks.push(Block::PageBreak);
    }
    blocks.pop();
    Doc {
        blocks,
        ..Doc::default()
    }
}

#[test]
fn three_hundred_pages() {
    let bytes = pdf(&long_doc(300));
    let d = lopdf::Document::load_mem(&bytes).unwrap();
    assert_eq!(d.get_pages().len(), 300);
}

#[test]
fn low_page_limit_is_enforced() {
    let (mut ctx, _) = ctx();
    ctx.limits.max_pages = 10;
    let e = pdf_with(&ctx, &long_doc(300)).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-PAGES");
}

#[test]
fn font_substitution_warns_once_per_family() {
    let (ctx, warnings) = ctx();
    let styled = |f: &str| Inline::Text {
        text: "x".into(),
        style: TextStyle {
            font: Some(f.into()),
            ..TextStyle::default()
        },
    };
    let doc = Doc {
        blocks: vec![p(vec![
            styled("Calibri"),
            styled("Calibri"),
            styled("Cambria"),
            styled("Liberation Serif"),
        ])],
        ..Doc::default()
    };
    pdf_with(&ctx, &doc).unwrap();
    let w = warnings.0.lock().unwrap();
    let subs: Vec<&(String, String)> = w
        .iter()
        .filter(|(c, _)| c == "W-FONT-SUBSTITUTED")
        .collect();
    assert_eq!(subs.len(), 2, "{w:?}");
}

#[test]
fn strip_metadata_and_bad_images() {
    let (mut ctx, warnings) = ctx();
    ctx.strip_metadata = true;
    let mut doc = rich();
    doc.resources.push(Resource {
        name: "broken.png".into(),
        mime: "image/png".into(),
        data: Bytes::from_static(b"\x89PNG not really"),
    });
    doc.resources.push(Resource {
        name: "pic.emf".into(),
        mime: "image/emf".into(),
        data: Bytes::from_static(b"emf"),
    });
    doc.blocks.push(p(vec![
        Inline::Image {
            resource: 1,
            alt: String::new(),
            width: None,
            height: None,
        },
        Inline::Image {
            resource: 2,
            alt: String::new(),
            width: None,
            height: None,
        },
        Inline::Image {
            resource: 99,
            alt: String::new(),
            width: None,
            height: None,
        },
    ]));
    let bytes = pdf_with(&ctx, &doc).unwrap();
    let raw = String::from_utf8_lossy(&bytes);
    assert!(
        !raw.contains("Bridge test"),
        "title kept despite strip_metadata"
    );
    assert!(
        !raw.contains("/Author"),
        "author kept despite strip_metadata"
    );
    let codes: Vec<String> = warnings
        .0
        .lock()
        .unwrap()
        .iter()
        .map(|(c, _)| c.clone())
        .collect();
    assert!(
        codes.iter().any(|c| c == "W-OFFICE-IMAGE-CORRUPT"),
        "{codes:?}"
    );
    assert!(
        codes.iter().any(|c| c == "W-OFFICE-IMAGE-FORMAT"),
        "{codes:?}"
    );
}

#[test]
fn typst_encoder_outputs_markup_and_rejects_non_doc() {
    let (ctx, _) = ctx();
    let tool = ctx.registry.get("office.encode.typst").unwrap();
    let out = tool
        .run(&ctx, vec![Value::from(rich())], &Options::empty())
        .unwrap();
    let blob = out[0].as_blob().unwrap();
    assert_eq!(blob.format, Some(oxi_core::format::TYPST));
    let s = String::from_utf8(blob.data.to_vec()).unwrap();
    assert!(s.contains("#set page(") && s.contains("\"MainHeading\""));
    let bad = Value::Bytes(oxi_core::Blob::new(b"x".to_vec(), oxi_core::format::TXT));
    assert!(
        tool.run(&ctx, vec![bad.clone()], &Options::empty())
            .is_err()
    );
    let pdf_tool = ctx.registry.get("office.encode.pdf").unwrap();
    assert!(pdf_tool.run(&ctx, vec![bad], &Options::empty()).is_err());
}

#[test]
fn empty_and_degenerate_documents() {
    // No blocks, an empty table, zero-size page and NaN lengths must not fail.
    let doc = Doc {
        page: PageSetup {
            width: 0.0,
            height: f32::NAN,
            margin_left: -5.0,
            ..PageSetup::default()
        },
        blocks: vec![
            Block::Table(DocTable::default()),
            Block::Table(DocTable {
                widths: vec![f32::NAN],
                header_rows: 9,
                rows: vec![vec![Cell {
                    col_span: 50,
                    row_span: 50,
                    ..cell("x")
                }]],
            }),
            Block::List {
                ordered: true,
                start: 0,
                items: vec![],
            },
            Block::Quote(vec![Block::PageBreak]),
        ],
        ..Doc::default()
    };
    let (ctx, _) = ctx();
    pdf_with(&ctx, &doc).unwrap();
    pdf_with(&ctx, &Doc::default()).unwrap();
}

#[test]
fn shading_lists_and_images_lay_out() {
    let shaded = TextStyle {
        color: Some(Color::WHITE),
        highlight: Some(Color::rgba8(0x1A, 0x1A, 0x2E, 255)),
        ..TextStyle::default()
    };
    let bare = TextStyle {
        color: Some(Color::WHITE),
        ..TextStyle::default()
    };
    let doc = Doc {
        blocks: vec![
            Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::Text {
                    text: "Shaded".into(),
                    style: shaded,
                }],
            },
            Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::Text {
                    text: "BareWhite".into(),
                    style: bare,
                }],
            },
            Block::List {
                ordered: false,
                start: 1,
                items: vec![vec![p(vec![t("Alpha")])], vec![p(vec![t("Beta")])]],
            },
            p(vec![Inline::Image {
                resource: 0,
                alt: "pic".into(),
                width: Some(40.0),
                height: Some(20.0),
            }]),
        ],
        resources: vec![Resource {
            name: "a.png".into(),
            mime: "image/png".into(),
            data: Bytes::from(png()),
        }],
        ..Doc::default()
    };
    let (ctx, warnings) = ctx();
    let (markup, _, _) = oxi_typst_bridge::to_markup(&ctx, &doc).unwrap();
    assert!(
        markup.contains("#block(fill: rgb(\"#1a1a2e\"), inset: 8pt, width: 100%)"),
        "{markup}"
    );
    assert!(markup.contains("#block(above: 0.65em, below: 0.65em)"));
    assert!(markup.contains("spacing: 0.65em"));
    assert!(markup.contains("leading: 0.65em"));
    assert!(markup.contains("rgb(\"#111111\")"), "{markup}");
    let codes: Vec<String> = warnings
        .0
        .lock()
        .unwrap()
        .iter()
        .map(|w| w.0.clone())
        .collect();
    assert!(
        codes.iter().any(|c| c == "W-OFFICE-LIGHT-TEXT"),
        "{codes:?}"
    );
    let pdf = pdf_with(&ctx, &doc).unwrap();
    let (_, text) = text_of(&pdf);
    for needle in ["Shaded", "BareWhite", "Alpha", "Beta"] {
        assert!(text.contains(needle), "missing {needle} in {text}");
    }
}
