//! Table layout: exact row heights, vertical alignment and cell padding (as
//! spreadsheets print), and the markup of document tables that set none of
//! them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{
    Align, Block, Border, Cell, CellBorders, Color, Doc, DocTable, Inline, Insets, PageSetup,
    ParaStyle, TableBorders, TextStyle, VAlign,
};
use oxi_core::{Ctx, Options, Registry, Value};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_typst_bridge::register(&mut reg);
    let mut ctx = Ctx::new(Arc::new(reg));
    ctx.now_epoch = 1_700_000_000;
    ctx
}

fn cell(s: &str) -> Cell {
    Cell {
        blocks: vec![Block::Para {
            style: ParaStyle::default(),
            inlines: vec![Inline::Text {
                text: s.into(),
                style: TextStyle::default(),
            }],
        }],
        ..Cell::default()
    }
}

fn doc(tables: Vec<DocTable>) -> Doc {
    Doc {
        blocks: tables.into_iter().map(Block::Table).collect(),
        ..Doc::default()
    }
}

/// The markup from the first `#table(` to the end.
fn table_markup(d: &Doc) -> String {
    let (markup, _, _) = oxi_typst_bridge::to_markup(&ctx(), d).unwrap();
    let at = markup.find("#table(").expect("a table");
    markup[at..].trim_end().to_string()
}

fn pdf(d: &Doc) -> Vec<u8> {
    let c = ctx();
    let tool = c.registry.get("office.encode.pdf").unwrap();
    let out = tool
        .run(&c, vec![Value::from(d.clone())], &Options::empty())
        .unwrap();
    out.into_iter()
        .next()
        .unwrap()
        .into_blob()
        .unwrap()
        .data
        .to_vec()
}

/// A table as the DOCX reader builds it: widths, a header row, spans,
/// fills, alignment and cell borders, and none of the spreadsheet fields.
fn docx_like() -> DocTable {
    let line = Some(Border {
        style: Default::default(),
        width: 1.0,
        color: Some(Color::rgba8(0x20, 0x40, 0x60, 255)),
    });
    DocTable {
        widths: vec![100.0, 150.0],
        header_rows: 1,
        rows: vec![
            vec![
                Cell {
                    fill: Some(Color::rgba8(0xEE, 0xEE, 0xEE, 255)),
                    ..cell("Head")
                },
                Cell {
                    align: Align::Center,
                    ..cell("Centre")
                },
            ],
            vec![Cell {
                col_span: 2,
                borders: CellBorders {
                    bottom: line,
                    ..CellBorders::default()
                },
                ..cell("Wide")
            }],
        ],
        borders: Some(TableBorders::default()),
        ..DocTable::default()
    }
}

#[test]
fn document_tables_without_the_new_fields_keep_their_markup() {
    // Pinned output of the bridge before row heights, vertical alignment and
    // insets existed: unset fields must not change a byte.
    let got = table_markup(&doc(vec![docx_like()]));
    let expected = concat!(
        "#table(columns: (100pt, 150pt,), stroke: none, table.header(repeat: true, ",
        "table.cell(stroke: (top: none, right: none, bottom: none, left: none), fill: rgb(\"#eeeeee\"))",
        "[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"Head\";]], ",
        "table.cell(stroke: (top: none, right: none, bottom: none, left: none), align: center)",
        "[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"Centre\";]]), ",
        "table.cell(stroke: (top: none, right: none, bottom: 1pt + rgb(\"#204060\"), left: none), colspan: 2)",
        "[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"Wide\";]])",
    );
    assert_eq!(got, expected);
    // The same table with the new fields spelled out at their defaults.
    let explicit = DocTable {
        row_heights: Vec::new(),
        inset: None,
        rows: docx_like()
            .rows
            .into_iter()
            .map(|r| {
                r.into_iter()
                    .map(|c| Cell {
                        valign: VAlign::Top,
                        ..c
                    })
                    .collect()
            })
            .collect(),
        ..docx_like()
    };
    assert_eq!(table_markup(&doc(vec![explicit])), expected);
}

#[test]
fn vertical_alignment_maps_to_typst() {
    let t = DocTable {
        rows: vec![vec![
            Cell {
                valign: VAlign::Middle,
                ..cell("m")
            },
            Cell {
                valign: VAlign::Bottom,
                align: Align::Right,
                ..cell("b")
            },
            cell("t"),
        ]],
        ..DocTable::default()
    };
    let m = table_markup(&doc(vec![t]));
    assert!(m.contains("table.cell(align: horizon)[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"m\";]]"), "{m}");
    assert!(m.contains("table.cell(align: right + bottom)[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"b\";]]"), "{m}");
    assert!(
        m.contains(
            "table.cell()[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"t\";]]"
        ),
        "{m}"
    );
}

#[test]
fn insets_and_fixed_rows_clip_their_cells() {
    let pad = Insets {
        top: 2.0,
        right: 2.0,
        bottom: 3.5,
        left: 2.0,
    };
    let t = DocTable {
        rows: vec![
            vec![Cell {
                valign: VAlign::Bottom,
                ..cell("fixed")
            }],
            vec![cell("auto")],
        ],
        row_heights: vec![15.0, 0.0],
        inset: Some(pad),
        ..DocTable::default()
    };
    let m = table_markup(&doc(vec![t]));
    assert!(m.contains(", rows: (15pt, auto,)"), "{m}");
    assert!(
        m.contains(", inset: (top: 2pt, right: 2pt, bottom: 3.5pt, left: 2pt)"),
        "{m}"
    );
    // The fixed row clips, with its vertical padding inside the clip box.
    assert!(
        m.contains(
            "table.cell(align: bottom, inset: (top: 0pt, right: 2pt, bottom: 0pt, left: 2pt))\
             [#block(width: 100%, height: 100%, clip: true, inset: (top: 2pt, bottom: 3.5pt))\
             [#place(bottom)[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"fixed\";]]]]"
        ),
        "{m}"
    );
    // The auto row does not.
    assert!(m.contains("table.cell()[#block(width: 100%, above: 0.65em + 4pt, below: 0.65em + 4pt)[#\"auto\";]]"), "{m}");
    // Hostile values are clamped, and the document still lays out.
    let bad = DocTable {
        rows: vec![vec![cell("x")]; 3],
        row_heights: vec![f32::NAN, -5.0, 1e30],
        inset: Some(Insets {
            top: f32::INFINITY,
            right: -1.0,
            bottom: f32::NAN,
            left: 1e9,
        }),
        ..DocTable::default()
    };
    let m = table_markup(&doc(vec![bad.clone()]));
    assert!(m.contains("rows: (auto, auto, 2000pt,)"), "{m}");
    assert!(
        m.contains("inset: (top: 0pt, right: 0pt, bottom: 0pt, left: 72pt)"),
        "{m}"
    );
    assert!(pdf(&doc(vec![bad])).starts_with(b"%PDF"));
}

/// Rows of text on each page of `pdf`, by the `R<n>` labels.
fn rows_per_page(pdf: &[u8]) -> Vec<usize> {
    let d = lopdf::Document::load_mem(pdf).unwrap();
    d.get_pages()
        .keys()
        .map(|p| {
            let text = d.extract_text(&[*p]).unwrap();
            text.split_whitespace()
                .filter(|w| w.starts_with('R') && w[1..].parse::<u32>().is_ok())
                .count()
        })
        .collect()
}

#[test]
fn default_height_rows_fill_an_a4_page_as_excel_prints_it() {
    // Excel's default: 15 pt rows, 0.75 in top and bottom margins on A4.
    let a4 = PageSetup {
        width: 595.28,
        height: 841.89,
        margin_top: 54.0,
        margin_bottom: 54.0,
        margin_left: 50.4,
        margin_right: 50.4,
        columns: 1,
    };
    let n = 150;
    let mut rows = vec![vec![cell("Head"), cell("Value")]];
    rows.extend((1..=n).map(|i| vec![cell(&format!("R{i}")), cell("1,234.50")]));
    let t = DocTable {
        widths: vec![80.0, 80.0],
        header_rows: 1,
        row_heights: vec![15.0; n + 1],
        inset: Some(Insets {
            top: 2.0,
            right: 2.0,
            bottom: 3.5,
            left: 2.0,
        }),
        rows,
        ..DocTable::default()
    };
    let d = Doc {
        page: a4,
        ..doc(vec![t])
    };
    let per_page = rows_per_page(&pdf(&d));
    // 733.9 pt of page: 48 rows of 15 pt, the repeated header plus 47.
    assert_eq!(per_page, vec![47, 47, 47, 9], "{per_page:?}");
}

#[test]
fn border_styles_reach_the_markup_and_the_pdf() {
    use oxi_core::ir::BorderStyle;
    let side = |style| Border {
        width: 1.0,
        color: None,
        style,
    };
    let mut t = docx_like();
    t.borders = Some(TableBorders {
        top: side(BorderStyle::Dashed),
        bottom: side(BorderStyle::Solid),
        left: side(BorderStyle::DashDot),
        right: side(BorderStyle::Double),
        // The last row's own bottom border wins over the table's.
        inside_h: side(BorderStyle::Dotted),
        inside_v: Border::NONE,
    });
    let d = Doc {
        blocks: vec![Block::Table(t)],
        ..Doc::default()
    };
    let (m, _, _) = oxi_typst_bridge::to_markup(&ctx(), &d).unwrap();
    assert!(m.contains("dash: \"dashed\""), "{m}");
    assert!(m.contains("dash: \"dotted\""), "{m}");
    assert!(m.contains("dash: \"dash-dotted\""), "{m}");
    assert!(pdf(&d).starts_with(b"%PDF"));
}
