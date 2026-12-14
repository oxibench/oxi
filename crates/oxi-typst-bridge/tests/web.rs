//! Documents read from Markdown and HTML (`Doc::flavor`) print as a code host
//! renders a README or a browser prints a page; print documents keep the
//! renderer's own defaults. Also: in-document links to headings, long words
//! that must wrap, and hostile shapes.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{Block, Cell, Doc, DocTable, Flavor, Inline, ParaStyle, TextStyle};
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

fn p(inlines: Vec<Inline>) -> Block {
    Block::Para {
        style: ParaStyle::default(),
        inlines,
    }
}

fn h(level: u8, s: &str) -> Block {
    Block::Heading {
        level,
        inlines: vec![t(s)],
    }
}

fn cell(s: &str) -> Cell {
    Cell {
        blocks: vec![p(vec![t(s)])],
        ..Cell::default()
    }
}

fn table(cols: usize, rows: usize) -> Block {
    Block::Table(DocTable {
        header_rows: 1,
        rows: (0..rows)
            .map(|r| (0..cols).map(|c| cell(&format!("r{r}c{c}"))).collect())
            .collect(),
        ..DocTable::default()
    })
}

fn readme(flavor: Flavor) -> Doc {
    Doc {
        flavor,
        blocks: vec![
            h(1, "Project"),
            p(vec![Inline::Text {
                text: "cargo run".into(),
                style: TextStyle {
                    code: true,
                    ..TextStyle::default()
                },
            }]),
            Block::Code {
                lang: Some("rust".into()),
                text: "fn main() {}".into(),
            },
            Block::Quote(vec![p(vec![t("quoted")])]),
            table(3, 3),
            Block::Rule,
        ],
        ..Doc::default()
    }
}

/// Text of every page, whitespace and zero-width spaces removed.
fn text_of(pdf: &[u8]) -> String {
    let d = lopdf::Document::load_mem(pdf).unwrap();
    let pages: Vec<u32> = d.get_pages().keys().copied().collect();
    d.extract_text(&pages)
        .unwrap()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '\u{200B}')
        .collect()
}

#[test]
fn markdown_prints_like_a_readme() {
    let m = markup(&readme(Flavor::Markdown));
    // GitHub heading sizes and rules under h1 and h2.
    assert!(
        m.contains("heading.where(level: 1): set text(size: 22pt)"),
        "{m}"
    );
    assert!(m.contains("stroke: (bottom: 0.75pt"), "{m}");
    // Quote bar, shaded code, light table grid, bold header, content-sized columns.
    assert!(m.contains("#show quote.where(block: true)"), "{m}");
    assert!(m.contains("fill: rgb(\"#f6f8fa\"), inset: 10pt"), "{m}");
    assert!(m.contains("stroke: 0.5pt + rgb(\"#d1d9e0\")"), "{m}");
    assert!(m.contains("#set text(weight: \"bold\");"), "{m}");
    assert!(m.contains("columns: (auto, auto, auto,)"), "{m}");
    // Inline code is shaded.
    assert!(m.contains("#highlight(fill: rgb(\"#eff1f3\")"), "{m}");
    let text = text_of(&pdf(&readme(Flavor::Markdown)));
    for want in ["Project", "cargorun", "fnmain(){}", "quoted", "r2c2"] {
        assert!(text.contains(want), "{want} missing from {text}");
    }
}

#[test]
fn web_pages_use_browser_heading_sizes() {
    let m = markup(&readme(Flavor::Web));
    assert!(m.contains("size: 12pt"), "{m}");
    assert!(
        m.contains("heading.where(level: 1): set text(size: 24pt)"),
        "{m}"
    );
    assert!(m.contains("#set text(weight: \"bold\");"), "{m}");
    assert!(!m.contains("#show quote.where"), "{m}");
}

#[test]
fn print_documents_keep_their_defaults() {
    let m = markup(&readme(Flavor::Print));
    assert!(m.contains("size: 11pt"), "{m}");
    assert!(!m.contains("heading.where(level: 1): set text"), "{m}");
    assert!(!m.contains("#show quote.where"), "{m}");
    assert!(!m.contains("#d1d9e0"), "{m}");
    assert!(!m.contains("#highlight("), "{m}");
    assert!(!m.contains("weight: \"bold\");"), "{m}");
    assert!(m.contains("columns: (1fr, 1fr, 1fr,)"), "{m}");
    assert!(m.contains("fill: luma(244), inset: 6pt"), "{m}");
}

#[test]
fn links_to_headings_jump_to_them() {
    let doc = Doc {
        flavor: Flavor::Markdown,
        blocks: vec![
            Block::List {
                ordered: false,
                start: 1,
                items: vec![vec![p(vec![Inline::Link {
                    url: "#getting-started".into(),
                    inlines: vec![t("Getting started")],
                }])]],
                style: Default::default(),
            },
            h(2, "Getting Started"),
            h(2, "Getting started"),
            p(vec![Inline::Link {
                url: "#getting-started-1".into(),
                inlines: vec![t("second")],
            }]),
            p(vec![Inline::Link {
                url: "#nowhere".into(),
                inlines: vec![t("dangling")],
            }]),
        ],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(m.contains("]<getting-started>"), "{m}");
    assert!(m.contains("]<getting-started-1>"), "{m}");
    assert!(m.contains("#link(label(\"getting-started\"))"), "{m}");
    assert!(m.contains("#link(label(\"getting-started-1\"))"), "{m}");
    // A link to a heading that does not exist is plain text, not an error.
    assert!(!m.contains("nowhere"), "{m}");
    let text = text_of(&pdf(&doc));
    assert!(text.contains("dangling"), "{text}");
}

#[test]
fn headings_without_links_get_no_labels() {
    let doc = Doc {
        blocks: vec![h(1, "Intro"), p(vec![t("x")])],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(!m.contains("<intro>"), "{m}");
}

#[test]
fn hostile_heading_text_cannot_forge_labels() {
    let doc = Doc {
        blocks: vec![
            h(1, "a> #panic() <b"),
            h(1, "Ünïcode heading"),
            p(vec![
                Inline::Link {
                    url: "#a-panic-b".into(),
                    inlines: vec![t("x")],
                },
                Inline::Link {
                    url: "#ünïcode-heading".into(),
                    inlines: vec![t("y")],
                },
            ]),
        ],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(m.contains("]<a-panic-b>"), "{m}");
    // The heading text stays inside a string literal.
    assert!(m.contains(r#"#"a> #panic() <b";"#), "{m}");
    // Non-ASCII slugs get no label; the link degrades to text.
    let text = text_of(&pdf(&doc));
    assert!(text.contains("xy"), "{text}");
}

#[test]
fn long_words_wrap_inside_the_page() {
    let word = "a".repeat(400);
    let sha = "0123456789abcdef".repeat(4);
    let doc = Doc {
        flavor: Flavor::Markdown,
        blocks: vec![p(vec![t(&word)]), p(vec![t(&sha)])],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(
        m.contains('\u{200B}'),
        "a 400-letter word gets break points"
    );
    // A 64-character hash fits on a line and is left alone.
    assert!(m.contains(&format!("\"{sha}\"")), "{m}");
    let text = text_of(&pdf(&doc));
    assert!(text.contains(&word), "the word survives whole in the text");
}

#[test]
fn long_code_lines_wrap() {
    let line = format!("let s = \"{}\";", "x".repeat(3000));
    let doc = Doc {
        flavor: Flavor::Markdown,
        blocks: vec![Block::Code {
            lang: Some("rust".into()),
            text: line,
        }],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(m.contains('\u{200B}'), "{m}");
    let pdf = pdf(&doc);
    let d = lopdf::Document::load_mem(&pdf).unwrap();
    assert!(!d.get_pages().is_empty());
    assert!(text_of(&pdf).contains(&"x".repeat(3000)));
}

#[test]
fn very_wide_tables_share_the_line() {
    let doc = Doc {
        flavor: Flavor::Markdown,
        blocks: vec![table(40, 2)],
        ..Doc::default()
    };
    let m = markup(&doc);
    assert!(m.contains("columns: (1fr, 1fr"), "{m}");
    assert!(!pdf(&doc).is_empty());
}

#[test]
fn ten_thousand_columns_are_capped() {
    let doc = Doc {
        flavor: Flavor::Markdown,
        blocks: vec![table(10_000, 2)],
        ..Doc::default()
    };
    let m = markup(&doc);
    let start = m.find("#table(columns: (").unwrap();
    let cols = &m[start..];
    let cols = &cols[..cols.find(")").unwrap()];
    assert_eq!(cols.matches("1fr").count(), 1000, "columns are capped");
}

#[test]
fn readme_output_is_deterministic() {
    let doc = readme(Flavor::Markdown);
    assert_eq!(pdf(&doc), pdf(&doc));
}

#[test]
fn many_equal_headings_are_labelled_in_linear_time() {
    // 20,000 headings named "a" used to cost ~1e8 label tries.
    let mut blocks: Vec<Block> = (0..20_000).map(|_| h(1, "a")).collect();
    blocks.push(p(vec![Inline::Link {
        url: "#a-19999".into(),
        inlines: vec![t("last")],
    }]));
    blocks.push(h(1, "a-1"));
    let doc = Doc {
        flavor: Flavor::Markdown,
        blocks,
        ..Doc::default()
    };
    let start = std::time::Instant::now();
    let m = markup(&doc);
    assert!(start.elapsed().as_secs() < 5, "{:?}", start.elapsed());
    assert!(m.contains("]<a-19999>"), "label missing");
    assert!(m.contains("#link(label(\"a-19999\"))"));
}
