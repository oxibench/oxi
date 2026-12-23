//! The page choices a caller can make when a sheet is printed.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;
mod print_book;

use common::*;
use oxi_core::format::XLSX;
use oxi_core::ir::{Block, Column, Doc, DocTable, Sheet, Table};
use oxi_core::{Blob, OxiError, Value};
use print_book::{one_sheet, worksheet};
use serde_json::{Value as Json, json};

/// 14 columns by 60 rows of text, with no page setup.
fn wide() -> Vec<u8> {
    let mut rows = String::new();
    for r in 1..=60 {
        rows.push_str(&format!("<row r=\"{r}\">"));
        for c in 0..14 {
            let at = print_book::col(c);
            rows.push_str(&format!(
                "<c r=\"{at}{r}\" t=\"inlineStr\"><is><t>column {c} row {r}</t></is></c>"
            ));
        }
        rows.push_str("</row>");
    }
    one_sheet(&worksheet("", &rows, ""), "", &[], false)
}

fn print(bytes: Vec<u8>, opts: Json) -> Result<Doc, OxiError> {
    let blob = Blob::new(bytes, XLSX).named("wide.xlsx");
    run1(&ctx(), "sheet.convert.xlsx-doc", Value::from(blob), opts)?.into_doc()
}

fn tables(doc: &Doc) -> Vec<&DocTable> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            Block::Table(t) => Some(t),
            _ => None,
        })
        .collect()
}

fn table() -> Table {
    let column = |i: usize| {
        (
            format!("A fairly long heading {i}"),
            Column::Str((0..40).map(|r| Some(format!("value {r}"))).collect()),
        )
    };
    Table {
        sheets: vec![
            Sheet {
                name: "First".into(),
                columns: (0..16).map(column).collect(),
            },
            Sheet {
                name: "Second".into(),
                columns: (0..2).map(column).collect(),
            },
        ],
    }
}

fn print_table(t: Table, opts: Json) -> Result<Doc, OxiError> {
    run1(&ctx(), "sheet.convert.table-doc", t.into(), opts)?.into_doc()
}

#[test]
fn a_wide_sheet_without_a_page_setup_is_made_readable_by_default() {
    let auto = print(wide(), json!({})).unwrap();
    assert!(auto.page.width > auto.page.height, "landscape");
    let actual = print(
        wide(),
        json!({"scaling": "actual", "orientation": "portrait"}),
    )
    .unwrap();
    assert!(actual.page.height > actual.page.width);
    assert!(
        tables(&actual).len() > tables(&auto).len(),
        "actual size cuts the columns into more pieces"
    );
}

#[test]
fn scaling_paper_margins_and_headings_change_the_layout() {
    let fit = print(wide(), json!({"scaling": "fit-page"})).unwrap();
    assert_eq!(tables(&fit).len(), 1, "one page");
    let width = print(wide(), json!({"scaling": "fit-width", "paper": "a3"})).unwrap();
    assert!((width.page.width.max(width.page.height) - 1190.55).abs() < 1.0);
    let small = print(
        wide(),
        json!({"scaling": "percent", "scale": 40, "margins": "none"}),
    )
    .unwrap();
    assert_eq!(small.page.margin_left, 0.0);
    let plain = print(wide(), json!({"scaling": "fit-page"})).unwrap();
    let marked = print(
        wide(),
        json!({"scaling": "fit-page", "headings": "on", "page_numbers": true}),
    )
    .unwrap();
    assert_eq!(
        tables(&marked)[0].rows.len(),
        tables(&plain)[0].rows.len() + 1
    );
    assert!(!marked.footer.is_empty());
}

#[test]
fn sheets_are_chosen_by_name_or_number() {
    let both = print_table(table(), json!({})).unwrap().plain_text();
    assert!(both.contains("First") && both.contains("Second"));
    for pick in ["Second", "2", "second"] {
        let t = print_table(table(), json!({"sheets": pick}))
            .unwrap()
            .plain_text();
        assert!(!t.contains("First"), "{pick}: {t}");
    }
}

#[test]
fn table_printing_follows_the_scaling_choice() {
    let fitted = print_table(table(), json!({"sheets": "First"})).unwrap();
    assert!(fitted.page.width > fitted.page.height);
    assert_eq!(tables(&fitted).len(), 1);
    assert!(tables(&fitted)[0].header_rows >= 1);
    let actual = print_table(
        table(),
        json!({"sheets": "First", "scaling": "actual", "orientation": "portrait", "repeat_header": "off"}),
    )
    .unwrap();
    assert!(tables(&actual).len() > 1);
    assert_eq!(tables(&actual)[0].header_rows, 0);
}

#[test]
fn bad_choices_are_usage_errors() {
    for (opts, code) in [
        (json!({"sheets": "Nope"}), "E-SHEET-NO-SHEET"),
        (json!({"sheets": "0"}), "E-SHEET-NO-SHEET"),
        (
            json!({"sheets": "99999999999999999999"}),
            "E-SHEET-NO-SHEET",
        ),
        (json!({"sheets": ",,,"}), "E-SHEET-NO-SHEET"),
    ] {
        assert_eq!(
            print(wide(), opts.clone()).unwrap_err().code,
            code,
            "{opts}"
        );
        assert_eq!(print_table(table(), opts).unwrap_err().code, code);
    }
    assert!(print(wide(), json!({"scale": 0})).is_err());
    assert!(print(wide(), json!({"paper": "napkin"})).is_err());
    assert!(print(b"PK\x03\x04junk".to_vec(), json!({"scaling": "fit-page"})).is_err());
    // A table with nothing in it must still print.
    print_table(Table { sheets: vec![] }, json!({"scaling": "fit-page"})).unwrap();
}
