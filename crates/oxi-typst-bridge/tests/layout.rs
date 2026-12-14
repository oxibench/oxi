//! Layout fields of the `Doc` model reach the PDF: list number formats and
//! labels, page setup per section, tab stops with leaders, table and cell
//! borders, small capitals and tracking, heading styles, and first / even
//! page headers.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{
    Align, Block, Border, Cell, CellBorders, Color, Doc, DocTable, Inline, ListStyle, NumberFormat,
    PageSetup, ParaStyle, TabAlign, TabLeader, TabStop, TableBorders, TextStyle,
};
use oxi_core::{Ctx, Options, Registry, Value};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_typst_bridge::register(&mut reg);
    let mut ctx = Ctx::new(Arc::new(reg));
    ctx.now_epoch = 1_700_000_000;
    ctx.deterministic = true;
    ctx
}

fn pdf(doc: &Doc) -> Vec<u8> {
    let ctx = ctx();
    let tool = ctx.registry.get("office.encode.pdf").unwrap();
    let out = tool
        .run(&ctx, vec![Value::from(doc.clone())], &Options::empty())
        .unwrap();
    out.into_iter()
        .next()
        .unwrap()
        .into_blob()
        .unwrap()
        .data
        .to_vec()
}

fn markup(doc: &Doc) -> String {
    oxi_typst_bridge::to_markup(&ctx(), doc).unwrap().0
}

fn t(s: &str) -> Inline {
    Inline::plain(s)
}

fn p(s: &str) -> Block {
    Block::Para {
        style: ParaStyle::default(),
        inlines: vec![t(s)],
    }
}

fn cell(s: &str) -> Cell {
    Cell {
        blocks: vec![p(s)],
        ..Cell::default()
    }
}

/// Per page: (width, height, text without whitespace).
fn pages(bytes: &[u8]) -> Vec<(f32, f32, String)> {
    let d = lopdf::Document::load_mem(bytes).unwrap();
    let n = |o: &lopdf::Object| match o {
        lopdf::Object::Integer(i) => *i as f32,
        lopdf::Object::Real(r) => *r as f32,
        _ => panic!("{o:?}"),
    };
    d.get_pages()
        .into_iter()
        .map(|(no, id)| {
            let page = d.get_dictionary(id).unwrap();
            let mb = page.get(b"MediaBox").unwrap().as_array().unwrap();
            let text: String = d
                .extract_text(&[no])
                .unwrap()
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect();
            (n(&mb[2]) - n(&mb[0]), n(&mb[3]) - n(&mb[1]), text)
        })
        .collect()
}

/// Number of stroke operators on the first page.
fn strokes(bytes: &[u8]) -> usize {
    let d = lopdf::Document::load_mem(bytes).unwrap();
    let (_, id) = d.get_pages().into_iter().next().unwrap();
    let content = d.get_page_content(id);
    let ops = lopdf::content::Content::decode(&content)
        .unwrap()
        .operations;
    ops.iter()
        .filter(|o| matches!(o.operator.as_str(), "S" | "s" | "B" | "B*" | "b" | "b*"))
        .count()
}

fn list(ordered: bool, start: u32, items: Vec<Vec<Block>>, style: ListStyle) -> Block {
    Block::List {
        ordered,
        start,
        items,
        style,
    }
}

#[test]
fn list_number_formats_and_multi_level_labels() {
    let legal = list(
        true,
        1,
        vec![vec![p("Nested one")], vec![p("Nested two")]],
        ListStyle {
            label: "%1.%2.".into(),
            ..ListStyle::default()
        },
    );
    let roman = list(
        true,
        1,
        vec![vec![p("First")], vec![p("Second"), legal], vec![p("Third")]],
        ListStyle {
            format: NumberFormat::LowerRoman,
            ..ListStyle::default()
        },
    );
    let letters = list(
        true,
        1,
        vec![vec![p("Alpha")], vec![p("Bravo")]],
        ListStyle {
            format: NumberFormat::UpperLetter,
            label: "(%1)".into(),
            ..ListStyle::default()
        },
    );
    let zero = list(
        true,
        9,
        vec![vec![p("Nine")], vec![p("Ten")]],
        ListStyle {
            format: NumberFormat::DecimalZero,
            ..ListStyle::default()
        },
    );
    let bullets = list(
        false,
        1,
        vec![vec![p("Dash")]],
        ListStyle {
            bullet: "\u{2013}".into(),
            ..ListStyle::default()
        },
    );
    let doc = Doc {
        blocks: vec![roman, letters, zero, bullets],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(
        m.contains("numbering: n => (\"i.\", \"ii.\", \"iii.\",)"),
        "{m}"
    );
    assert!(m.contains("marker: [#\"\u{2013}\";]"), "{m}");
    let text = &pages(&pdf(&doc))[0].2;
    for needle in [
        "i.First",
        "ii.Second",
        "ii.1.Nestedone",
        "ii.2.Nestedtwo",
        "iii.Third",
        "(A)Alpha",
        "(B)Bravo",
        "09.Nine",
        "10.Ten",
        "\u{2013}Dash",
    ] {
        assert!(text.contains(needle), "missing {needle:?} in {text}");
    }
}

#[test]
fn a_section_changes_the_page_size_mid_document() {
    let landscape = PageSetup {
        width: 792.0,
        height: 612.0,
        margin_top: 54.0,
        margin_right: 54.0,
        margin_bottom: 54.0,
        margin_left: 54.0,
        columns: 1,
    };
    let section = |page: PageSetup| Block::Para {
        style: ParaStyle {
            section_start: Some(page),
            ..ParaStyle::default()
        },
        inlines: Vec::new(),
    };
    let doc = Doc {
        page: PageSetup {
            width: 612.0,
            height: 792.0,
            ..PageSetup::default()
        },
        // A page break right before a section start does not add a page.
        blocks: vec![
            p("Portrait"),
            Block::PageBreak,
            section(landscape),
            p("Landscape"),
            section(PageSetup::default()),
            p("BackToA4"),
        ],
        ..Doc::default()
    };
    let ps = pages(&pdf(&doc));
    assert_eq!(ps.len(), 3, "{ps:?}");
    let size = |i: usize| (ps[i].0.round(), ps[i].1.round());
    assert_eq!(size(0), (612.0, 792.0));
    assert_eq!(size(1), (792.0, 612.0));
    assert_eq!(size(2), (595.0, 842.0));
    assert!(ps[1].2.contains("Landscape") && ps[2].2.contains("BackToA4"));
}

#[test]
fn tab_stops_with_leaders() {
    let toc = |entry: &str, page: &str| Block::Para {
        style: ParaStyle {
            tabs: vec![TabStop {
                pos: 451.0,
                align: TabAlign::Right,
                leader: TabLeader::Dot,
            }],
            ..ParaStyle::default()
        },
        inlines: vec![t(&format!("{entry}\t{page}"))],
    };
    let form = Block::Para {
        style: ParaStyle {
            tabs: vec![TabStop {
                pos: 200.0,
                align: TabAlign::Left,
                leader: TabLeader::Underscore,
            }],
            ..ParaStyle::default()
        },
        inlines: vec![t("Name:\t")],
    };
    let doc = Doc {
        blocks: vec![toc("Summary", "3"), toc("Appendix", "12"), form],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(
        m.contains("#oxi-tab(((451.00, \"r\", \".\"), ), 72pt, 451.28, false);"),
        "{m}"
    );
    // Nothing follows the form's tab, so its leader stops at the stop.
    assert!(
        m.contains("#oxi-tab(((200.00, \"l\", \"_\"), ), 72pt, 451.28, true);"),
        "{m}"
    );
    let text = &pages(&pdf(&doc))[0].2;
    // The dot leader fills the gap between the entry and its page number.
    let i = text.find("Summary").unwrap();
    let tail = &text[i + "Summary".len()..];
    let dots = tail.chars().take_while(|c| *c == '.').count();
    assert!(dots > 20, "{text}");
    assert!(tail[dots..].starts_with('3'), "{text}");
    assert!(text.contains("Name:"), "{text}");
}

#[test]
fn borderless_tables_draw_no_lines() {
    let table = |borders: Option<TableBorders>| Doc {
        blocks: vec![Block::Table(DocTable {
            rows: vec![vec![cell("A"), cell("B")], vec![cell("C"), cell("D")]],
            borders,
            ..DocTable::default()
        })],
        ..Doc::default()
    };
    // No borders in the source: the renderer's grid.
    assert!(strokes(&pdf(&table(None))) > 0);
    // A layout table: nothing at all.
    let none = table(Some(TableBorders::default()));
    assert_eq!(strokes(&pdf(&none)), 0);
    assert!(markup(&none).contains("stroke: (top: none, right: none, bottom: none, left: none)"));
    // One cell border on a borderless table.
    let mut ruled = table(Some(TableBorders::default()));
    if let Some(Block::Table(t)) = ruled.blocks.first_mut() {
        t.rows[0][0].borders = CellBorders {
            bottom: Some(Border {
                style: Default::default(),
                width: 1.5,
                color: Some(Color::rgba8(0xC0, 0, 0, 255)),
            }),
            ..CellBorders::default()
        };
    }
    let m = markup(&ruled);
    assert!(m.contains("bottom: 1.5pt + rgb(\"#c00000\")"), "{m}");
    assert!(strokes(&pdf(&ruled)) > 0);
    // Per-side table borders.
    let outer = Border {
        style: Default::default(),
        width: 1.0,
        color: None,
    };
    let boxed = table(Some(TableBorders {
        top: outer,
        right: outer,
        bottom: outer,
        left: outer,
        ..TableBorders::default()
    }));
    let m = markup(&boxed);
    assert!(
        m.contains("stroke: (top: 1pt + black, right: none, bottom: none, left: 1pt + black)"),
        "{m}"
    );
}

#[test]
fn first_and_even_page_headers() {
    let doc = Doc {
        header: vec![p("DefaultHead")],
        header_first: Some(Vec::new()),
        header_even: Some(vec![p("EvenHead")]),
        footer: vec![p("Foot")],
        blocks: vec![
            p("One"),
            Block::PageBreak,
            p("Two"),
            Block::PageBreak,
            p("Three"),
        ],
        ..Doc::default()
    };
    let ps = pages(&pdf(&doc));
    assert_eq!(ps.len(), 3);
    assert!(!ps[0].2.contains("Head"), "{}", ps[0].2);
    assert!(ps[1].2.contains("EvenHead") && !ps[1].2.contains("DefaultHead"));
    assert!(ps[2].2.contains("DefaultHead"));
    // The footer has no variants and shows on every page.
    assert!(ps.iter().all(|p| p.2.contains("Foot")));
}

#[test]
fn small_caps_tracking_and_heading_styles() {
    let doc = Doc {
        heading_styles: vec![(
            1,
            ParaStyle {
                align: Align::Center,
                space_before: 24.0,
                ..ParaStyle::default()
            },
        )],
        blocks: vec![
            Block::Heading {
                level: 1,
                inlines: vec![t("Centred")],
            },
            Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::Text {
                    text: "Small Caps".into(),
                    style: TextStyle {
                        small_caps: true,
                        letter_spacing: Some(2.0),
                        ..TextStyle::default()
                    },
                }],
            },
        ],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(
        m.contains("#show heading.where(level: 1): set align(center)"),
        "{m}"
    );
    assert!(m.contains("set block(above: 0.65em + 24pt"), "{m}");
    assert!(
        m.contains("#\"S\";#text(size: 0.8em)[#\"MALL\";]#\" C\";#text(size: 0.8em)[#\"APS\";]"),
        "{m}"
    );
    assert!(m.contains("tracking: 2pt"), "{m}");
    let text = &pages(&pdf(&doc))[0].2;
    assert!(
        text.contains("Centred") && text.contains("SMALLCAPS"),
        "{text}"
    );
}

#[test]
fn hostile_layout_values_do_not_break_layout() {
    let bad = PageSetup {
        width: f32::NAN,
        height: -5.0,
        margin_top: f32::INFINITY,
        margin_right: -1.0,
        margin_bottom: 1e30,
        margin_left: f32::NAN,
        columns: 200,
    };
    let doc = Doc {
        heading_styles: vec![(0, ParaStyle::default()), (99, ParaStyle::default())],
        header_first: Some(vec![p("\"); #read(\"/etc/passwd")]),
        blocks: vec![
            list(
                true,
                u32::MAX,
                vec![vec![p("max")], vec![p("overflow")]],
                ListStyle {
                    format: NumberFormat::LowerLetter,
                    label: "%9%%%0%\"]#read(\"x\")".into(),
                    bullet: "\"];#panic()".into(),
                },
            ),
            list(
                false,
                1,
                vec![vec![p("b")]],
                ListStyle {
                    bullet: "\"];#panic()//".into(),
                    ..ListStyle::default()
                },
            ),
            Block::Para {
                style: ParaStyle {
                    tabs: vec![TabStop {
                        pos: f32::NAN,
                        align: TabAlign::Decimal,
                        leader: TabLeader::MiddleDot,
                    }],
                    ..ParaStyle::default()
                },
                inlines: vec![t("a\t\t\tb")],
            },
            Block::Table(DocTable {
                rows: vec![vec![Cell {
                    borders: CellBorders {
                        top: Some(Border {
                            style: Default::default(),
                            width: f32::INFINITY,
                            color: None,
                        }),
                        ..CellBorders::default()
                    },
                    ..cell("x\ty")
                }]],
                borders: Some(TableBorders {
                    left: Border {
                        style: Default::default(),
                        width: f32::NAN,
                        color: None,
                    },
                    ..TableBorders::default()
                }),
                ..DocTable::default()
            }),
            Block::Para {
                style: ParaStyle {
                    section_start: Some(bad),
                    ..ParaStyle::default()
                },
                inlines: vec![t("after")],
            },
        ],
        ..Doc::default()
    };
    let bytes = pdf(&doc);
    let all: String = pages(&bytes).into_iter().map(|p| p.2).collect();
    assert!(all.contains("max") && all.contains("after"), "{all}");
    assert!(all.contains("#read"), "{all}");
}

#[test]
fn layout_features_are_deterministic() {
    let doc = Doc {
        header: vec![p("H")],
        header_even: Some(vec![p("E")]),
        blocks: vec![
            list(
                true,
                1,
                vec![vec![p("x")]],
                ListStyle {
                    format: NumberFormat::UpperRoman,
                    ..ListStyle::default()
                },
            ),
            Block::Para {
                style: ParaStyle {
                    tabs: vec![TabStop {
                        pos: 300.0,
                        align: TabAlign::Right,
                        leader: TabLeader::Dot,
                    }],
                    ..ParaStyle::default()
                },
                inlines: vec![t("a\tb")],
            },
            Block::Table(DocTable {
                rows: vec![vec![cell("c")]],
                borders: Some(TableBorders::default()),
                ..DocTable::default()
            }),
        ],
        ..Doc::default()
    };
    assert_eq!(pdf(&doc), pdf(&doc));
}
