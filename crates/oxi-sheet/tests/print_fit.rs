//! Columns fitted to their contents, numbers that are never cut, and
//! conditional formatting on the printed sheet.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;
mod print_book;

use common::*;
use oxi_core::format::XLSX;
use oxi_core::ir::{Block, Color, Doc, DocTable, Inline};
use oxi_core::{Blob, OxiError, Value};
use serde_json::{Value as Json, json};

const NS: &str = r#"xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;

const STYLES: &str = r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="4" applyNumberFormat="1"/></cellXfs>
<dxfs count="2">
<dxf><font><b/><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>
<dxf><fill><patternFill patternType="solid"><bgColor rgb="FF00FF00"/></patternFill></fill></dxf>
</dxfs>
</styleSheet>"#;

/// A one-sheet workbook from the inside of its `<worksheet>`.
fn book(body: &str) -> Vec<u8> {
    let sheet = format!("<worksheet {NS}>{body}</worksheet>");
    let workbook = format!(
        r#"<workbook {NS}><sheets><sheet name="Only" sheetId="1" r:id="rId1"/></sheets></workbook>"#
    );
    let rels = |kinds: &[(&str, &str, &str)]| {
        let items: String = kinds
            .iter()
            .map(|(id, kind, target)| {
                format!(r#"<Relationship Id="{id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="{target}"/>"#)
            })
            .collect();
        format!(r#"<Relationships xmlns="r">{items}</Relationships>"#)
    };
    print_book::zip(&[
        (
            "[Content_Types].xml",
            br#"<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#,
        ),
        ("_rels/.rels", rels(&[("rId1", "officeDocument", "xl/workbook.xml")]).as_bytes()),
        ("xl/workbook.xml", workbook.as_bytes()),
        (
            "xl/_rels/workbook.xml.rels",
            rels(&[
                ("rId1", "worksheet", "worksheets/sheet1.xml"),
                ("rId2", "styles", "styles.xml"),
            ])
            .as_bytes(),
        ),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ])
}

enum V<'a> {
    S(&'a str),
    N(f64),
}

fn data(rows: &[Vec<V<'_>>]) -> String {
    let mut out = String::from("<sheetData>");
    for (r, row) in rows.iter().enumerate() {
        out.push_str(&format!("<row r=\"{}\">", r + 1));
        for (c, v) in row.iter().enumerate() {
            let at = format!("{}{}", print_book::col(c), r + 1);
            match v {
                V::S(s) => out.push_str(&format!(
                    "<c r=\"{at}\" t=\"inlineStr\"><is><t>{s}</t></is></c>"
                )),
                V::N(n) => out.push_str(&format!("<c r=\"{at}\" s=\"1\"><v>{n}</v></c>")),
            }
        }
        out.push_str("</row>");
    }
    out.push_str("</sheetData>");
    out
}

fn print(body: &str, opts: Json) -> Result<(Doc, Vec<String>), OxiError> {
    let (ctx, events) = ctx_with_events();
    let blob = Blob::new(book(body), XLSX).named("t.xlsx");
    let doc = run1(&ctx, "sheet.convert.xlsx-doc", Value::from(blob), opts)?.into_doc()?;
    Ok((doc, warnings(&events)))
}

fn table(doc: &Doc) -> &DocTable {
    doc.blocks
        .iter()
        .find_map(|b| match b {
            Block::Table(t) => Some(t),
            _ => None,
        })
        .unwrap()
}

fn text(t: &DocTable, r: usize, c: usize) -> String {
    t.rows[r][c]
        .blocks
        .iter()
        .flat_map(|b| match b {
            Block::Para { inlines, .. } => inlines.clone(),
            _ => Vec::new(),
        })
        .filter_map(|i| match i {
            Inline::Text { text, .. } => Some(text.replace('\u{a0}', " ")),
            _ => None,
        })
        .collect()
}

fn size(t: &DocTable, r: usize, c: usize) -> f32 {
    let Block::Para { inlines, .. } = &t.rows[r][c].blocks[0] else {
        panic!("no paragraph")
    };
    let Inline::Text { style, .. } = &inlines[0] else {
        panic!("no text")
    };
    style.size.unwrap()
}

fn exported() -> String {
    let note = "a very long remark ".repeat(20);
    data(&[
        vec![
            V::S("Order date"),
            V::S("Tracking number"),
            V::S("Note"),
            V::S("N"),
        ],
        vec![
            V::S("2026-03-02"),
            V::S("TRK000007919"),
            V::S(&note),
            V::N(1.0),
        ],
    ])
}

#[test]
fn columns_the_file_gives_no_width_are_fitted_and_long_text_wraps() {
    let (auto, _) = print(&exported(), json!({})).unwrap();
    let (saved, _) = print(&exported(), json!({"column_widths": "file"})).unwrap();
    let (a, s) = (table(&auto), table(&saved));
    assert_eq!(s.widths[0], s.widths[1], "the default width, as saved");
    assert!(a.widths[1] > a.widths[0] && a.widths[0] > a.widths[3]);
    assert!(a.widths[1] > s.widths[1], "the tracking number fits");
    // The long note is held at a readable width and wraps into a taller row.
    assert!(a.widths[2] <= 261.0 * 1.0);
    assert!(
        a.row_heights[1] > a.row_heights[0] * 2.0,
        "{:?}",
        a.row_heights
    );
    assert!(text(a, 1, 2).starts_with("a very long remark"));
}

#[test]
fn a_saved_width_stays_and_fit_overrides_it() {
    let body = format!(
        r#"<cols><col min="1" max="1" width="5" customWidth="1"/></cols>{}"#,
        data(&[
            vec![V::S("Something long enough"), V::S("x")],
            vec![V::S("another long value"), V::S("y")]
        ])
    );
    let (auto, _) = print(&body, json!({})).unwrap();
    let (fit, _) = print(&body, json!({"column_widths": "fit"})).unwrap();
    assert!(table(&auto).widths[0] < 40.0, "{:?}", table(&auto).widths);
    assert!(table(&fit).widths[0] > 90.0, "{:?}", table(&fit).widths);
}

#[test]
fn a_number_wider_than_its_saved_column_is_shrunk_never_cut() {
    let body = format!(
        r#"<cols><col min="1" max="1" width="7" customWidth="1"/><col min="2" max="2" width="1" customWidth="1"/></cols>{}"#,
        data(&[vec![V::N(1234567.5), V::N(1234567.5)]])
    );
    let (doc, _) = print(&body, json!({})).unwrap();
    let t = table(&doc);
    assert_eq!(text(t, 0, 0), "1,234,567.50");
    assert!(size(t, 0, 0) < 8.0);
    assert!(
        text(t, 0, 1).starts_with('#'),
        "too narrow to hold anything"
    );
}

fn scores() -> String {
    data(&[
        vec![V::S("Ann"), V::N(91.0), V::N(1.0)],
        vec![V::S("Bob"), V::N(40.0), V::N(2.0)],
        vec![V::S("Ann"), V::N(70.0), V::N(3.0)],
    ])
}

fn rule(sqref: &str, attrs: &str, inner: &str) -> String {
    format!(
        r#"<conditionalFormatting sqref="{sqref}"><cfRule priority="1" {attrs}>{inner}</cfRule></conditionalFormatting>"#
    )
}

#[test]
fn conditional_rules_colour_the_cells_they_match() {
    let pink = Some(Color::rgba8(0xFF, 0xC7, 0xCE, 255));
    let green = Some(Color::rgba8(0, 0xFF, 0, 255));
    let body = scores()
        + &rule(
            "B1:B3",
            r#"type="cellIs" operator="greaterThan" dxfId="0""#,
            "<formula>69</formula>",
        )
        + &rule("A1:A3", r#"type="duplicateValues" dxfId="1""#, "");
    let (doc, warned) = print(&body, json!({})).unwrap();
    let t = table(&doc);
    assert_eq!(t.rows[0][1].fill, pink);
    assert_eq!(t.rows[1][1].fill, None);
    assert_eq!(t.rows[2][1].fill, pink);
    assert_eq!(t.rows[0][0].fill, green);
    assert_eq!(t.rows[1][0].fill, None);
    assert!(warned.is_empty(), "{warned:?}");

    for (attrs, inner, hit) in [
        (
            r#"type="top10" rank="1" dxfId="1""#,
            "",
            [true, false, false],
        ),
        (
            r#"type="top10" rank="1" bottom="1" dxfId="1""#,
            "",
            [false, true, false],
        ),
        (r#"type="aboveAverage" dxfId="1""#, "", [true, false, true]),
        (
            r#"type="expression" dxfId="1""#,
            "<formula>$C1=2</formula>",
            [false, true, false],
        ),
        (
            r#"type="cellIs" operator="between" dxfId="1""#,
            "<formula>40</formula><formula>70</formula>",
            [false, true, true],
        ),
    ] {
        let (doc, _) = print(&(scores() + &rule("B1:B3", attrs, inner)), json!({})).unwrap();
        let got: Vec<bool> = (0..3)
            .map(|r| table(&doc).rows[r][1].fill == green)
            .collect();
        assert_eq!(got, hit, "{attrs}");
    }
    let body = scores() + &rule("A1:A3", r#"type="containsText" text="bo" dxfId="1""#, "");
    let (doc, _) = print(&body, json!({})).unwrap();
    assert_eq!(table(&doc).rows[1][0].fill, green);
}

#[test]
fn a_colour_scale_runs_from_the_lowest_to_the_highest() {
    let body = scores()
        + &rule(
            "B1:B3",
            r#"type="colorScale""#,
            r#"<colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FF000000"/><color rgb="FFFF0000"/></colorScale>"#,
        );
    let (doc, _) = print(&body, json!({})).unwrap();
    let t = table(&doc);
    assert_eq!(t.rows[1][1].fill, Some(Color::rgba8(0, 0, 0, 255)));
    assert_eq!(t.rows[0][1].fill, Some(Color::rgba8(255, 0, 0, 255)));
    let mid = t.rows[2][1].fill.unwrap();
    assert!(mid.r > 0.5 && mid.r < 0.7, "{mid:?}");
}

#[test]
fn what_cannot_be_drawn_is_warned_about_and_hostile_rules_do_no_harm() {
    let body = scores()
        + &rule(
            "B1:B3",
            r#"type="dataBar""#,
            r#"<dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar>"#,
        );
    let (_, warned) = print(&body, json!({})).unwrap();
    assert!(
        warned.contains(&"W-SHEET-PRINT-CONDITIONAL".to_string()),
        "{warned:?}"
    );
    let deep = format!("<formula>{}1</formula>", "(".repeat(100_000));
    let body = scores()
        + &rule(
            "B1:B3 nonsense XFD99999999",
            r#"type="expression" dxfId="99""#,
            &deep,
        )
        + &rule(
            "A1:XFD1048576",
            r#"type="top10" rank="4000000000" percent="1" dxfId="0""#,
            "",
        )
        + &rule("A1:B2", r#"type="colorScale""#, "<colorScale/>");
    let (_, warned) = print(&body, json!({})).unwrap();
    assert!(warned.contains(&"W-SHEET-PRINT-CONDITIONAL".to_string()));
    // A part cut off in the middle of a rule is an error, not a panic.
    let cut = scores() + "<conditionalFormatting sqref=\"A1\"><cfRule type=\"cellIs\"><formula>";
    let _ = print(&cut, json!({}));
}
