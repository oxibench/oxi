//! XLSX printing: the workbook laid out as Excel prints it.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;
mod print_book;

/// Write the generated workbook to `$OXI_PRINT_BOOK` for manual comparison.
#[test]
fn write_book_when_asked() {
    if let Ok(path) = std::env::var("OXI_PRINT_BOOK") {
        std::fs::write(path, print_book::book()).unwrap();
    }
}

use common::*;
use oxi_core::format::XLSX;
use oxi_core::ir::{Block, Doc, DocTable, Inline, Insets, VAlign};
use oxi_core::{Blob, ErrorKind, Kind, Value};
use print_book::{book, one_sheet, worksheet};
use serde_json::json;

fn to_doc(bytes: Vec<u8>) -> Result<Doc, oxi_core::OxiError> {
    let ctx = ctx();
    to_doc_with(&ctx, bytes)
}

fn to_doc_with(ctx: &oxi_core::Ctx, bytes: Vec<u8>) -> Result<Doc, oxi_core::OxiError> {
    let blob = Blob::new(bytes, XLSX).named("book.xlsx");
    run1(ctx, "sheet.convert.xlsx-doc", Value::from(blob), json!({}))?.into_doc()
}

/// Document text with no-break and figure spaces as plain spaces.
fn text(doc: &Doc) -> String {
    doc.plain_text().replace(['\u{a0}', '\u{2007}'], " ")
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

fn cell_text(t: &DocTable, r: usize, c: usize) -> String {
    let doc = Doc {
        blocks: t.rows[r][c].blocks.clone(),
        ..Doc::default()
    };
    text(&doc).trim().to_string()
}

#[test]
fn planner_prints_xlsx_through_the_print_layout() {
    let ctx = ctx();
    let route = oxi_core::planner::plan(
        &ctx.registry,
        Kind::Format(XLSX),
        Kind::Ir(oxi_core::IrKind::Doc),
    )
    .unwrap();
    assert_eq!(route.steps, vec!["sheet.convert.xlsx-doc"]);
}

#[test]
fn values_print_with_their_number_formats() {
    let doc = to_doc(book()).unwrap();
    let t = text(&doc);
    for shown in [
        "$12,345.68",
        "-$987.50",
        "12.3%",
        "-5.0%",
        "1,234,567",
        "2024-01-01",
        "6:00 PM",
        "1:00 AM",
        "00123",
        "€ 1,234.50",
        "-€ 50.25",
        "$1,013,863.85",
        "(1,234.50)",
        "1.23E+08",
        "1 1/4",
        "36:00",
        "1/1/2024 18:00",
        "$ 1,234.50",
        "TRUE",
        "#DIV/0!",
        "2.68",
        "1234567.891",
        "1.23457E+11",
        "5.35",
        "inline text",
        "Bold and plain",
        "Quarterly Sales Report",
    ] {
        assert!(t.contains(shown), "missing {shown:?}");
    }
    // Raw serials and ISO timestamps never leak.
    for raw in ["45292", "1899-12-30", "0.75", "12345.678", "column_"] {
        assert!(!t.contains(raw), "raw value {raw:?} printed");
    }
}

#[test]
fn hidden_rows_columns_sheets_and_cells_outside_the_print_area_do_not_print() {
    let t = text(&to_doc(book()).unwrap());
    for gone in [
        "HIDDEN-COL",
        "HIDDEN-ROW",
        "HIDDEN-SHEET",
        "BEYOND-PRINT-AREA",
        "Sprockets",
    ] {
        assert!(!t.contains(gone), "{gone} printed");
    }
    assert!(t.contains("INV-0120"));
    assert!(!t.contains("INV-0121"));
}

#[test]
fn styles_carry_over() {
    let doc = to_doc(book()).unwrap();
    let first = tables(&doc)[0];
    // A1:F1 is merged, filled and bold white.
    let title = &first.rows[0][0];
    assert_eq!(title.col_span, 6);
    assert!(title.fill.is_some());
    let Block::Para { inlines, style } = &title.blocks[0] else {
        panic!()
    };
    assert_eq!(style.align, oxi_core::ir::Align::Center);
    let Inline::Text { style: ts, .. } = &inlines[0] else {
        panic!()
    };
    assert!(ts.bold);
    assert_eq!(ts.size, Some(16.0));
    // Red negatives keep their colour.
    let red = first
        .rows
        .iter()
        .flatten()
        .flat_map(|c| c.blocks.iter())
        .any(|b| match b {
            Block::Para { inlines, .. } => inlines.iter().any(|i| {
                matches!(i, Inline::Text { text, style } if text.contains("(1,234.50)")
                    && style.color.is_some_and(|c| c.r > 0.9 && c.g < 0.1))
            }),
            _ => false,
        });
    assert!(red, "the [Red] section lost its colour");
    // Gridlines are on for the summary sheet: every edge is drawn.
    let edges = first.rows[5][1].borders;
    assert!(edges.top.unwrap().is_visible());
}

#[test]
fn page_setup_follows_each_sheet() {
    let doc = to_doc(book()).unwrap();
    // Summary: US Letter landscape, centred horizontally.
    assert_eq!((doc.page.width, doc.page.height), (792.0, 612.0));
    assert!(doc.page.margin_left > 0.7 * 72.0);
    let sections: Vec<_> = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            Block::Para { style, .. } => style.section_start,
            _ => None,
        })
        .collect();
    // Ledger (A4 portrait), Wide (Letter portrait), Wide Fit (Letter landscape).
    assert_eq!(sections.len(), 3);
    assert!((sections[0].width - 595.27).abs() < 0.1);
    assert!((sections[0].height - 841.89).abs() < 0.1);
    assert_eq!((sections[1].width, sections[1].height), (612.0, 792.0));
    assert_eq!((sections[2].width, sections[2].height), (792.0, 612.0));
    // Header and footer fields.
    assert!(!doc.header.is_empty() && !doc.footer.is_empty());
    let footer = format!("{:?}", doc.footer);
    assert!(footer.contains("PageNumber") && footer.contains("PageCount"));
    assert!(format!("{:?}", doc.header).contains("book.xlsx"));
}

#[test]
fn long_sheets_repeat_titles_and_honour_manual_breaks() {
    let doc = to_doc(book()).unwrap();
    let ts = tables(&doc);
    // Summary is one table; the ledger splits at its manual break.
    let ledger: Vec<_> = ts
        .iter()
        .filter(|t| cell_text(t, 0, 1) == "Invoice")
        .collect();
    assert_eq!(ledger.len(), 2);
    for t in &ledger {
        assert_eq!(t.header_rows, 1);
    }
    assert_eq!(cell_text(ledger[0], 1, 1), "INV-0001");
    assert_eq!(cell_text(ledger[1], 1, 1), "INV-0060");
    assert_eq!(ledger[1].rows.len(), 1 + 61);
}

#[test]
fn wide_sheets_split_down_then_over_or_fit_the_width() {
    let doc = to_doc(book()).unwrap();
    let ts = tables(&doc);
    let wide: Vec<_> = ts
        .iter()
        .filter(|t| cell_text(t, 0, 0) == "Region")
        .collect();
    // Four bands for Wide, one fitted table for Wide Fit.
    assert_eq!(wide.len(), 5);
    let usable_portrait = 612.0 - 1.4 * 72.0;
    for t in &wide[..4] {
        // The title column repeats on every band.
        assert_eq!(cell_text(t, 1, 0), "Region 1");
        assert!(t.widths.iter().sum::<f32>() <= usable_portrait + 0.5);
        assert_eq!(t.rows.len(), 60);
    }
    assert_eq!(cell_text(wide[0], 0, 1), "Month 1");
    assert_eq!(cell_text(wide[1], 0, 1), "Month 8");
    let fit = wide[4];
    assert_eq!(fit.widths.len(), 26);
    assert!(fit.widths.iter().sum::<f32>() <= 792.0 - 1.4 * 72.0 + 0.5);
}

#[test]
fn the_1904_date_system_shifts_dates() {
    // Wide enough for the date: in a default column it prints as `####`.
    let ws = worksheet(
        r#"<cols><col min="1" max="1" width="14" customWidth="1"/></cols>"#,
        r#"<sheetData><row r="1"><c r="A1" s="6"><v>43830</v></c></row></sheetData>"#,
        "",
    );
    let t = text(&to_doc(one_sheet(&ws, "", &[], true)).unwrap());
    assert!(t.contains("2024-01-01"), "{t}");
    let t = text(&to_doc(one_sheet(&ws, "", &[], false)).unwrap());
    assert!(t.contains("2019-12-31"), "{t}");
}

#[test]
fn conversion_is_deterministic() {
    let a = to_doc(book()).unwrap();
    let b = to_doc(book()).unwrap();
    assert_eq!(a, b);
}

// ---------------------------------------------------------------- hostile

#[test]
fn huge_declared_dimensions_with_few_cells_stay_small() {
    let ws = worksheet(
        r#"<dimension ref="A1:XFD1048576"/>"#,
        r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="1048576"><c r="XFD1048576"><v>2</v></c></row></sheetData>"#,
        r#"<mergeCells count="1"><mergeCell ref="B2:XFD1048575"/></mergeCells><rowBreaks count="1"><brk id="1048576"/></rowBreaks>"#,
    );
    let (ctx, events) = ctx_with_events();
    let doc = to_doc_with(&ctx, one_sheet(&ws, "", &[], false)).unwrap();
    let cells: usize = tables(&doc)
        .iter()
        .map(|t| t.rows.iter().map(Vec::len).sum::<usize>())
        .sum();
    assert!(cells <= 4, "{cells} cells printed");
    assert!(warnings(&events).contains(&"W-SHEET-PRINT-SPARSE".to_string()));
}

#[test]
fn a_whole_sheet_print_area_is_clipped_to_the_used_range() {
    let ws = worksheet(
        r#"<dimension ref="A1:XFD1048576"/>"#,
        r#"<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row></sheetData>"#,
        "",
    );
    let names = r#"<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Only!$A:$XFD</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">Only!$1:$1048576</definedName></definedNames>"#;
    let doc = to_doc(one_sheet(&ws, names, &[], false)).unwrap();
    let ts = tables(&doc);
    assert_eq!(ts.len(), 1);
    assert_eq!(ts[0].widths.len(), 2);
}

#[test]
fn an_invalid_print_area_falls_back_to_the_used_range() {
    let ws = worksheet(
        "",
        r#"<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData>"#,
        "",
    );
    for area in [
        "#REF!",
        "Only!$A$1:$ZZZZ$99999999",
        "",
        "Only!A1:B",
        "'Only'!$A$0:$B$2",
    ] {
        let names = format!(
            r#"<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">{area}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">nonsense</definedName></definedNames>"#
        );
        let (ctx, events) = ctx_with_events();
        let doc = to_doc_with(&ctx, one_sheet(&ws, &names, &["kept"], false)).unwrap();
        assert!(text(&doc).contains("kept"), "{area}");
        let w = warnings(&events);
        assert!(
            w.contains(&"W-SHEET-PRINT-AREA".to_string()),
            "{area}: {w:?}"
        );
    }
    // A print area outside the used cells prints nothing rather than failing.
    let names = r#"<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Only!$Z$100:$Z$100</definedName></definedNames>"#;
    assert!(to_doc(one_sheet(&ws, names, &["kept"], false)).is_ok());
}

#[test]
fn a_ten_megabyte_shared_string_table_stays_within_limits() {
    let mut sst = String::from(
        r#"<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#,
    );
    // Varied text, so the package does not look like a decompression bomb.
    let mut seed = 7u64;
    let mut first = String::new();
    while sst.len() < 10 << 20 {
        let s: String = (0..1000)
            .map(|_| {
                seed = seed
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                char::from(b'a' + ((seed >> 33) % 26) as u8)
            })
            .collect();
        if first.is_empty() {
            first.clone_from(&s);
        }
        sst.push_str(&format!("<si><t>{s}</t></si>"));
    }
    sst.push_str("</sst>");
    let ws = worksheet(
        "",
        r#"<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>99999999</v></c></row></sheetData>"#,
        "",
    );
    let mut bytes = one_sheet(&ws, "", &[], false);
    // Swap in the big table.
    bytes = replace_part(bytes, "xl/sharedStrings.xml", sst.as_bytes());
    let doc = to_doc(bytes.clone()).unwrap();
    assert!(text(&doc).contains(&first));
    // With a tight budget the same file is refused, not allocated.
    let mut ctx = ctx();
    ctx.limits.max_decompressed_bytes = 1 << 20;
    let e = to_doc_with(&ctx, bytes).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Limit);
}

#[test]
fn deeply_nested_styles_are_refused() {
    let mut styles = String::from(
        r#"<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs><xf>"#,
    );
    for _ in 0..100_000 {
        styles.push_str("<alignment>");
    }
    let ws = worksheet(
        "",
        r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>"#,
        "",
    );
    let bytes = replace_part(
        one_sheet(&ws, "", &[], false),
        "xl/styles.xml",
        styles.as_bytes(),
    );
    let e = to_doc(bytes).unwrap_err();
    assert_eq!(e.kind, ErrorKind::Limit, "{e}");
}

#[test]
fn malformed_styles_and_cells_never_panic() {
    let styles = r##"<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts><numFmt numFmtId="999999999999" formatCode="0"/><numFmt numFmtId="170" formatCode="[[[;;;;&quot;"/></numFmts>
<fonts><font><sz val="NaN"/><color rgb="zz"/><color theme="99"/><color indexed="9999"/></font><font/></fonts>
<fills><fill><patternFill patternType="solid"><fgColor theme="-1" tint="NaN"/></patternFill></fill><fill/></fills>
<borders><border><left style="weird"><color rgb="FF"/></left></border></borders>
<cellXfs><xf numFmtId="170" fontId="99" fillId="99" borderId="99"><alignment textRotation="9999" indent="-5" horizontal="??"/></xf><xf numFmtId="-1"/></cellXfs>
</styleSheet>"##;
    let ws = worksheet(
        r#"<cols><col min="0" max="99999" width="-5"/><col min="3" max="2" width="NaN" hidden="1"/></cols><sheetFormatPr defaultColWidth="1e308" zeroHeight="1"/>"#,
        r#"<sheetData><row r="1" ht="-1" customHeight="1"><c r="A1" s="0"><v>1e400</v></c><c r="B1" s="99"><v>abc</v></c><c r="C1" t="d"><v>not a date</v></c><c r="D1" t="s"><v>-1</v></c><c r="E1" t="e"><v>#N/A</v></c></row></sheetData>"#,
        r#"<pageSetup paperSize="99999" scale="0" fitToWidth="99999999999"/><pageMargins left="-1" right="NaN" top="1e9" bottom="0"/><headerFooter><oddHeader>&amp;"&amp;K&amp;99999&amp;P+&amp;</oddHeader></headerFooter>"#,
    );
    let bytes = replace_part(
        one_sheet(&ws, "", &[], false),
        "xl/styles.xml",
        styles.as_bytes(),
    );
    // Either a document or a clean error: never a panic.
    let _ = to_doc(bytes);
}

#[test]
fn non_xlsx_input_is_an_error() {
    let e = to_doc(b"not a zip".to_vec()).unwrap_err();
    assert_ne!(e.kind, ErrorKind::Internal);
}

/// Replace one part of a ZIP package.
fn replace_part(zip_bytes: Vec<u8>, name: &str, data: &[u8]) -> Vec<u8> {
    use std::io::Read;
    let mut ar = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).unwrap();
    let mut parts: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 0..ar.len() {
        let mut f = ar.by_index(i).unwrap();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).unwrap();
        let n = f.name().unwrap().to_string();
        parts.push((n.clone(), if n == name { data.to_vec() } else { buf }));
    }
    let refs: Vec<(&str, &[u8])> = parts
        .iter()
        .map(|(n, d)| (n.as_str(), d.as_slice()))
        .collect();
    print_book::zip(&refs)
}

// Styles in the test book: 0 default (no alignment), 2 centred header
// (vertical centre, wrap), 14 top-aligned wrapping text.
const PLAIN: u32 = 0;
const MIDDLE_WRAP: u32 = 2;
const TOP_WRAP: u32 = 14;

fn height_sheet(format_pr: &str) -> Vec<u8> {
    let long = "a long label that wraps onto several lines in its narrow column";
    let data = format!(
        concat!(
            r#"<sheetData>"#,
            r#"<row r="1"><c r="A1" t="s"><v>0</v></c></row>"#,
            r#"<row r="2" ht="30" customHeight="1"><c r="A2" t="s" s="{mid}"><v>0</v></c></row>"#,
            r#"<row r="3" hidden="1"><c r="A3" t="s"><v>0</v></c></row>"#,
            r#"<row r="4" ht="20"><c r="A4" t="s" s="{top}"><v>0</v></c></row>"#,
            r#"<row r="5"><c r="A5" t="inlineStr" s="{top}"><is><t>{long}</t></is></c></row>"#,
            r#"<row r="6"><c r="A6" s="{plain}"><v>7</v></c></row>"#,
            r#"</sheetData>"#,
        ),
        mid = MIDDLE_WRAP,
        top = TOP_WRAP,
        plain = PLAIN,
        long = long,
    );
    let pre =
        format!(r#"{format_pr}<cols><col min="1" max="1" width="12" customWidth="1"/></cols>"#);
    one_sheet(&worksheet(&pre, &data, ""), "", &["x"], false)
}

#[test]
fn rows_keep_excel_heights() {
    // An older file: 12.75 pt default rows.
    let doc = to_doc(height_sheet(r#"<sheetFormatPr defaultRowHeight="12.75"/>"#)).unwrap();
    let t = tables(&doc)[0];
    // Row 3 is hidden; row 4's stored (auto-fit) height counts like a custom one.
    assert_eq!(t.rows.len(), 5);
    let h = &t.row_heights;
    assert_eq!(h.len(), 5);
    assert_eq!(&h[..3], &[12.75, 30.0, 20.0]);
    // A wrapping cell with no stored height grows as Excel's auto-fit does.
    assert!(h[3] >= 45.0 && h[3] <= 120.0, "{h:?}");
    assert_eq!(h[4], 12.75);
    // Without a stated default, Excel's 15 pt.
    let doc = to_doc(height_sheet("")).unwrap();
    let h = &tables(&doc)[0].row_heights;
    assert_eq!((h[0], h[4]), (15.0, 15.0));
}

#[test]
fn vertical_alignment_defaults_to_bottom() {
    let doc = to_doc(height_sheet("")).unwrap();
    let t = tables(&doc)[0];
    let v: Vec<VAlign> = t.rows.iter().map(|r| r[0].valign).collect();
    assert_eq!(
        v,
        [
            VAlign::Bottom,
            VAlign::Middle,
            VAlign::Top,
            VAlign::Top,
            VAlign::Bottom
        ]
    );
    // The book's title and headers are centred vertically.
    let doc = to_doc(book()).unwrap();
    let summary = tables(&doc)[0];
    assert_eq!(summary.rows[0][0].valign, VAlign::Middle);
    assert_eq!(summary.rows[2][0].valign, VAlign::Middle);
    assert_eq!(summary.rows[3][1].valign, VAlign::Bottom);
}

#[test]
fn cells_use_excel_padding_and_scale_with_the_page() {
    let doc = to_doc(book()).unwrap();
    let ts = tables(&doc);
    let pad = Insets {
        top: 2.0,
        right: 2.0,
        bottom: 3.5,
        left: 2.0,
    };
    let ledger = ts.iter().find(|t| cell_text(t, 0, 1) == "Invoice").unwrap();
    assert_eq!(ledger.inset, Some(pad));
    assert!(ledger.row_heights.iter().all(|h| *h == 15.0));
    // Wide Fit prints 26 columns on one landscape page: everything scales.
    let fit = ts.iter().find(|t| t.widths.len() == 26).unwrap();
    let scale = fit.row_heights[0] / 15.0;
    assert!(scale > 0.2 && scale < 0.6, "{scale}");
    let inset = fit.inset.unwrap();
    assert!((inset.left - 2.0 * scale).abs() < 1e-4, "{inset:?}");
    assert!((inset.bottom - 3.5 * scale).abs() < 1e-4, "{inset:?}");
    assert!(
        fit.row_heights
            .iter()
            .all(|h| (*h - 15.0 * scale).abs() < 1e-4)
    );
}

#[test]
fn hostile_row_heights_are_bounded() {
    let ws = worksheet(
        r#"<sheetFormatPr defaultRowHeight="1e39"/>"#,
        r#"<sheetData><row r="1" ht="NaN"><c r="A1"><v>1</v></c></row><row r="2" ht="-4" customHeight="1"><c r="A2"><v>2</v></c></row><row r="3" ht="99999"><c r="A3"><v>3</v></c></row><row r="4" ht="0"><c r="A4"><v>4</v></c></row></sheetData>"#,
        "",
    );
    let doc = to_doc(one_sheet(&ws, "", &[], false)).unwrap();
    let t = tables(&doc)[0];
    // Row 4 (zero height) is hidden; the rest stay finite and within Excel's 409 pt.
    assert_eq!(t.rows.len(), 3);
    assert!(
        t.row_heights
            .iter()
            .all(|h| h.is_finite() && *h > 0.0 && *h <= 409.0),
        "{:?}",
        t.row_heights
    );
}

// ---------------------------------------------------------------- denial of service

/// Fail a timing assertion only when the build is optimised: debug builds
/// are many times slower, and the point is "seconds, not minutes".
fn fast(t: std::time::Instant, secs: f64) {
    let limit = if cfg!(debug_assertions) {
        secs * 10.0
    } else {
        secs
    };
    assert!(t.elapsed().as_secs_f64() < limit, "took {:?}", t.elapsed());
}

#[test]
fn tiny_default_rows_do_not_hide_tall_rows_from_the_page_limit() {
    // Every row 409 pt tall, default 0.01 pt: one row per page.
    let mut data = String::from("<sheetData>");
    for r in 1..=100_000u32 {
        data.push_str(&format!(
            r#"<row r="{r}" ht="409" customHeight="1"><c r="A{r}"><v>1</v></c></row>"#
        ));
    }
    data.push_str("</sheetData>");
    let ws = worksheet(r#"<sheetFormatPr defaultRowHeight="0.01"/>"#, &data, "");
    let bytes = one_sheet(&ws, "", &[], false);
    let t = std::time::Instant::now();
    let e = to_doc(bytes).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-PAGES", "{e:?}");
    fast(t, 1.0);
}

#[test]
fn the_page_limit_counts_every_print_area_together() {
    // Four areas of 60 rows of 409 pt: about 60 pages each, 240 in all.
    let mut data = String::from("<sheetData>");
    for r in 1..=60u32 {
        data.push_str(&format!(
            r#"<row r="{r}" ht="409" customHeight="1"><c r="A{r}"><v>{r}</v></c></row>"#
        ));
    }
    data.push_str("</sheetData>");
    let ws = worksheet("", &data, "");
    let names = r#"<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Only!$A$1:$A$60,Only!$A$1:$A$60,Only!$A$1:$A$60,Only!$A$1:$A$60</definedName></definedNames>"#;
    let mut ctx = ctx();
    ctx.limits.max_pages = 100;
    let e = to_doc_with(&ctx, one_sheet(&ws, names, &[], false)).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-PAGES", "{e:?}");
    // Each area alone fits.
    let one = r#"<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Only!$A$1:$A$60</definedName></definedNames>"#;
    assert!(to_doc_with(&ctx, one_sheet(&ws, one, &[], false)).is_ok());
}

#[test]
fn empty_sized_rows_around_two_cells_print_small_and_fast() {
    // Two cells at the ends, 100k empty rows with a height between them.
    let mut data = String::from(r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row>"#);
    for r in 2..100_000u32 {
        data.push_str(&format!(r#"<row r="{r}" ht="20" customHeight="1"/>"#));
    }
    data.push_str(r#"<row r="100000"><c r="A100000"><v>2</v></c></row></sheetData>"#);
    let ws = worksheet("", &data, "");
    let t = std::time::Instant::now();
    let (ctx, events) = ctx_with_events();
    let doc = to_doc_with(&ctx, one_sheet(&ws, "", &[], false)).unwrap();
    fast(t, 1.0);
    let rows: usize = tables(&doc).iter().map(|t| t.rows.len()).sum();
    assert_eq!(rows, 2);
    assert!(warnings(&events).contains(&"W-SHEET-PRINT-SPARSE".to_string()));
    // Trailing sized rows after the last cell never print.
    let mut data = String::from(
        r#"<sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row>"#,
    );
    for r in 3..100_000u32 {
        data.push_str(&format!(r#"<row r="{r}" ht="409" customHeight="1"/>"#));
    }
    data.push_str("</sheetData>");
    let t = std::time::Instant::now();
    let doc = to_doc(one_sheet(&worksheet("", &data, ""), "", &[], false)).unwrap();
    fast(t, 1.0);
    let rows: usize = tables(&doc).iter().map(|t| t.rows.len()).sum();
    assert_eq!(rows, 2);
}

#[test]
fn a_flood_of_page_breaks_is_capped_and_fast() {
    let mut data = String::from("<sheetData>");
    for r in 1..=3000u32 {
        data.push_str(&format!(r#"<row r="{r}"><c r="A{r}"><v>{r}</v></c></row>"#));
    }
    data.push_str("</sheetData>");
    let mut post = String::from(r#"<rowBreaks count="200000" manualBreakCount="200000">"#);
    for i in 0..200_000u32 {
        post.push_str(&format!(
            r#"<brk id="{}" max="16383" man="1"/>"#,
            i % 3000 + 1
        ));
    }
    post.push_str(r#"</rowBreaks><colBreaks>"#);
    for i in 0..200_000u32 {
        post.push_str(&format!(r#"<brk id="{}" man="1"/>"#, i % 16_000 + 1));
    }
    post.push_str("</colBreaks>");
    let ws = worksheet("", &data, &post);
    let (ctx, events) = ctx_with_events();
    let t = std::time::Instant::now();
    let doc = to_doc_with(&ctx, one_sheet(&ws, "", &[], false)).unwrap();
    fast(t, 2.0);
    // Only the first 1,026 row breaks count: rows 1..=1026 each start a page.
    let n = tables(&doc).len();
    assert!((1000..=1100).contains(&n), "{n} tables");
    assert!(warnings(&events).contains(&"W-SHEET-PRINT-BREAKS".to_string()));
}

#[test]
fn a_flood_of_column_definitions_is_capped_and_fast() {
    let mut pre = String::from("<cols>");
    for i in 0..200_000u32 {
        let c = i % 16_384 + 1;
        pre.push_str(&format!(
            r#"<col min="{c}" max="16384" width="{}" customWidth="1"/>"#,
            i % 30 + 1
        ));
    }
    // Later definitions win: column B is hidden by the last one read.
    pre.push_str(r#"<col min="2" max="2" hidden="1"/></cols>"#);
    let data = r#"<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1"><v>3</v></c></row></sheetData>"#;
    let ws = worksheet(&pre, data, "");
    let (ctx, events) = ctx_with_events();
    let t = std::time::Instant::now();
    let doc = to_doc_with(&ctx, one_sheet(&ws, "", &[], false)).unwrap();
    fast(t, 1.0);
    assert!(warnings(&events).contains(&"W-SHEET-PRINT-COLS".to_string()));
    // The extra hiding definition was past the cap, so B still prints.
    assert!(text(&doc).contains('2'));
    // Within the cap, the last definition wins.
    let pre = r#"<cols><col min="1" max="5" width="20"/><col min="2" max="2" hidden="1"/></cols>"#;
    let doc = to_doc(one_sheet(&worksheet(pre, data, ""), "", &[], false)).unwrap();
    let t = tables(&doc)[0];
    assert_eq!(t.widths.len(), 2);
    assert!(!text(&doc).contains('2'));
}

// ---------------------------------------------------------------- headers and footers per sheet

/// A workbook of sheets `(name, headerFooter xml)`, one inline-string cell each.
fn hf_book(sheets: &[(&str, &str)]) -> Vec<u8> {
    const MAIN: &str = r#"xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
    const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let mut types = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>"#,
    );
    let mut list = String::new();
    let mut rels = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    );
    let mut parts: Vec<(String, Vec<u8>)> = Vec::new();
    for (i, (name, hf)) in sheets.iter().enumerate() {
        let n = i + 1;
        types.push_str(&format!(r#"<Override PartName="/xl/worksheets/sheet{n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#));
        list.push_str(&format!(
            r#"<sheet name="{name}" sheetId="{n}" r:id="rId{n}"/>"#
        ));
        rels.push_str(&format!(
            r#"<Relationship Id="rId{n}" Type="{REL}/worksheet" Target="worksheets/sheet{n}.xml"/>"#
        ));
        let ws = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet {MAIN}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>cell {name}</t></is></c></row></sheetData>{hf}</worksheet>"#
        );
        parts.push((format!("xl/worksheets/sheet{n}.xml"), ws.into_bytes()));
    }
    types.push_str("</Types>");
    rels.push_str("</Relationships>");
    let wb = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><workbook {MAIN}><sheets>{list}</sheets></workbook>"#
    );
    let root = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
    );
    let mut all: Vec<(&str, &[u8])> = vec![
        ("[Content_Types].xml", types.as_bytes()),
        ("_rels/.rels", root.as_bytes()),
        ("xl/workbook.xml", wb.as_bytes()),
        ("xl/_rels/workbook.xml.rels", rels.as_bytes()),
    ];
    for (n, d) in &parts {
        all.push((n.as_str(), d.as_slice()));
    }
    print_book::zip(&all)
}

fn blocks_text(blocks: &[Block]) -> String {
    text(&Doc {
        blocks: blocks.to_vec(),
        ..Doc::default()
    })
}

#[test]
fn identical_headers_on_every_sheet_print_without_a_warning() {
    let hf = "<headerFooter><oddHeader>&amp;CQuarterly report</oddHeader><oddFooter>&amp;RPage &amp;P of &amp;N</oddFooter></headerFooter>";
    let (ctx, events) = ctx_with_events();
    let doc = to_doc_with(&ctx, hf_book(&[("One", hf), ("Two", hf)])).unwrap();
    assert!(blocks_text(&doc.header).contains("Quarterly report"));
    let footer = format!("{:?}", doc.footer);
    assert!(footer.contains("PageNumber") && footer.contains("PageCount"));
    assert!(doc.header_first.is_none() && doc.header_even.is_none());
    assert!(
        !warnings(&events)
            .iter()
            .any(|w| w == "W-SHEET-PRINT-HEADERS")
    );
}

#[test]
fn sheets_with_their_own_headers_fall_back_to_the_first_and_warn() {
    let (ctx, events) = ctx_with_events();
    let doc = to_doc_with(
        &ctx,
        hf_book(&[
            (
                "Alpha",
                "<headerFooter><oddHeader>&amp;LAlpha head</oddHeader></headerFooter>",
            ),
            (
                "Beta",
                "<headerFooter><oddHeader>&amp;LBeta head</oddHeader></headerFooter>",
            ),
        ]),
    )
    .unwrap();
    // The document model holds one header: the first sheet's.
    let head = blocks_text(&doc.header);
    assert!(head.contains("Alpha head") && !head.contains("Beta"));
    let w = warnings(&events);
    assert_eq!(
        w.iter().filter(|w| *w == "W-SHEET-PRINT-HEADERS").count(),
        1,
        "{w:?}"
    );
}

#[test]
fn the_same_sheet_name_header_on_two_sheets_differs_and_warns() {
    let hf = "<headerFooter><oddHeader>&amp;C&amp;A</oddHeader></headerFooter>";
    let (ctx, events) = ctx_with_events();
    let doc = to_doc_with(&ctx, hf_book(&[("North", hf), ("South", hf)])).unwrap();
    assert!(blocks_text(&doc.header).contains("North"));
    assert!(
        warnings(&events)
            .iter()
            .any(|w| w == "W-SHEET-PRINT-HEADERS")
    );
    // One sheet: its own name, no warning.
    let (ctx, events) = ctx_with_events();
    let doc = to_doc_with(&ctx, hf_book(&[("South", hf)])).unwrap();
    assert!(blocks_text(&doc.header).contains("South"));
    assert!(
        !warnings(&events)
            .iter()
            .any(|w| w == "W-SHEET-PRINT-HEADERS")
    );
}

#[test]
fn different_first_and_odd_even_pages_are_honoured() {
    let hf = r#"<headerFooter differentFirst="1" differentOddEven="1"><oddHeader>&amp;COdd head</oddHeader><oddFooter>&amp;COdd foot</oddFooter><evenHeader>&amp;CEven head</evenHeader><firstHeader>&amp;CCover head</firstHeader></headerFooter>"#;
    let doc = to_doc(hf_book(&[("Only", hf)])).unwrap();
    assert!(blocks_text(&doc.header).contains("Odd head"));
    assert!(blocks_text(doc.header_first.as_deref().unwrap()).contains("Cover head"));
    // No firstFooter with differentFirst: the first page has no footer.
    assert_eq!(doc.footer_first, Some(Vec::new()));
    assert!(blocks_text(doc.header_even.as_deref().unwrap()).contains("Even head"));
    assert_eq!(doc.footer_even, Some(Vec::new()));
    // Without the flags, first and even strings are ignored, as Excel does.
    let hf = "<headerFooter><oddHeader>&amp;COdd head</oddHeader><firstHeader>&amp;CCover</firstHeader><evenHeader>&amp;CEven</evenHeader></headerFooter>";
    let doc = to_doc(hf_book(&[("Only", hf)])).unwrap();
    assert!(doc.header_first.is_none() && doc.header_even.is_none());
}

#[test]
fn the_file_name_field_never_prints_a_path() {
    let ctx = ctx();
    let bytes = hf_book(&[(
        "Only",
        "<headerFooter><oddHeader>&amp;L&amp;F</oddHeader></headerFooter>",
    )]);
    let blob = Blob::new(bytes, XLSX).named("/home/someone/private/q3.xlsx");
    let doc = run1(&ctx, "sheet.convert.xlsx-doc", Value::from(blob), json!({}))
        .unwrap()
        .into_doc()
        .unwrap();
    let head = blocks_text(&doc.header);
    assert!(
        head.contains("q3.xlsx") && !head.contains("private"),
        "{head}"
    );
}

#[test]
fn the_date_field_follows_the_context_clock() {
    let mut ctx = ctx();
    ctx.now_epoch = 86_400 * 365; // 1971-01-01
    let bytes = hf_book(&[(
        "Only",
        "<headerFooter><oddHeader>&amp;D</oddHeader></headerFooter>",
    )]);
    let doc = to_doc_with(&ctx, bytes).unwrap();
    assert!(blocks_text(&doc.header).contains("1/1/1971"));
}

#[test]
fn hostile_header_strings_never_panic_and_stay_bounded() {
    let long = "x".repeat(100_000);
    let colours = "&amp;KFFFFFFFFFFFFFFFFFFFF".repeat(2_000);
    let digits = format!("&amp;{}", "9".repeat(5_000));
    let cases = [
        "<headerFooter><oddHeader>abc&amp;</oddHeader></headerFooter>".to_string(),
        "<headerFooter><oddHeader>&amp;\"Arial,Bold</oddHeader><oddFooter>&amp;K</oddFooter></headerFooter>".to_string(),
        format!("<headerFooter><oddHeader>&amp;C{long}</oddHeader></headerFooter>"),
        format!("<headerFooter><oddHeader>{colours}</oddHeader></headerFooter>"),
        format!("<headerFooter><oddFooter>{digits}&amp;P+99999999999999999999</oddFooter></headerFooter>"),
        format!("<headerFooter differentFirst=\"1\" differentOddEven=\"maybe\"><firstHeader>{}</firstHeader></headerFooter>", "é&amp;".repeat(30_000)),
    ];
    for hf in &cases {
        let t = std::time::Instant::now();
        let doc = to_doc(hf_book(&[("Only", hf)])).unwrap();
        fast(t, 5.0);
        let size: usize = [
            Some(&doc.header),
            Some(&doc.footer),
            doc.header_first.as_ref(),
        ]
        .into_iter()
        .flatten()
        .map(|b| blocks_text(b).len())
        .sum();
        assert!(size <= 3 * 4096 * 2, "header text grew to {size} bytes");
    }
}

#[test]
fn auto_fit_rows_grow_for_wrapped_text_but_custom_rows_keep_their_height() {
    let long = "a long label that wraps onto several lines in its narrow column";
    let data = format!(
        concat!(
            r#"<sheetData>"#,
            r#"<row r="1" ht="15"><c r="A1" t="inlineStr" s="{top}"><is><t>{long}</t></is></c></row>"#,
            r#"<row r="2" ht="15" customHeight="1"><c r="A2" t="inlineStr" s="{top}"><is><t>{long}</t></is></c></row>"#,
            r#"<row r="3" ht="15"><c r="A3" t="inlineStr" s="{top}"><is><t>one&#10;two&#10;three</t></is></c></row>"#,
            r#"<row r="4" ht="15"><c r="A4" t="inlineStr" s="{top}"><is><t>short</t></is></c></row>"#,
            r#"</sheetData>"#,
        ),
        top = TOP_WRAP,
        long = long,
    );
    let pre = r#"<cols><col min="1" max="1" width="12" customWidth="1"/></cols>"#;
    let doc = to_doc(one_sheet(&worksheet(pre, &data, ""), "", &[], false)).unwrap();
    let h = &tables(&doc)[0].row_heights;
    assert!(h[0] >= 45.0, "{h:?}");
    assert_eq!(h[1], 15.0);
    // Explicit line breaks count as lines.
    assert!(h[2] >= 44.0, "{h:?}");
    assert_eq!(h[3], 15.0);
}

#[test]
fn auto_fit_rows_grow_for_a_large_font() {
    // Style 1 uses the book's 16 pt title font.
    let data = concat!(
        r#"<sheetData>"#,
        r#"<row r="1" ht="15"><c r="A1" t="inlineStr" s="1"><is><t>Title</t></is></c></row>"#,
        r#"<row r="2" ht="15" customHeight="1"><c r="A2" t="inlineStr" s="1"><is><t>Title</t></is></c></row>"#,
        r#"</sheetData>"#,
    );
    let doc = to_doc(one_sheet(&worksheet("", data, ""), "", &[], false)).unwrap();
    let h = &tables(&doc)[0].row_heights;
    assert!(h[0] > 15.0, "{h:?}");
    assert_eq!(h[1], 15.0);
}

#[test]
fn numbers_too_wide_for_their_column_print_as_hashes() {
    let data = concat!(
        r#"<sheetData>"#,
        // "$12,345,678.90" in a 4-character column.
        r#"<row r="1"><c r="A1" s="3"><v>12345678.9</v></c></row>"#,
        // A date (yyyy-mm-dd) does not fit either.
        r#"<row r="2"><c r="A2" s="6"><v>45000</v></c></row>"#,
        // Text never turns into hashes.
        r#"<row r="3"><c r="A3" t="inlineStr"><is><t>1234567890 long text</t></is></c></row>"#,
        // A General number drops decimals to fit.
        r#"<row r="4"><c r="A4"><v>3.14159265</v></c></row>"#,
        // A number that fits prints as is.
        r#"<row r="5"><c r="A5"><v>7</v></c></row>"#,
        r#"</sheetData>"#,
    );
    let pre = r#"<cols><col min="1" max="1" width="4" customWidth="1"/></cols>"#;
    let doc = to_doc(one_sheet(&worksheet(pre, data, ""), "", &[], false)).unwrap();
    let t = tables(&doc)[0];
    let hashes = |s: &str| !s.is_empty() && s.chars().all(|c| c == '#');
    assert!(hashes(&cell_text(t, 0, 0)), "{}", cell_text(t, 0, 0));
    assert!(hashes(&cell_text(t, 1, 0)), "{}", cell_text(t, 1, 0));
    assert_eq!(cell_text(t, 2, 0), "1234567890 long text");
    let pi = cell_text(t, 3, 0);
    assert!(pi.starts_with("3.1") && pi.len() < 10, "{pi}");
    assert_eq!(cell_text(t, 4, 0), "7");
    // The same number in a wide column prints in full.
    let pre = r#"<cols><col min="1" max="1" width="20" customWidth="1"/></cols>"#;
    let doc = to_doc(one_sheet(&worksheet(pre, data, ""), "", &[], false)).unwrap();
    let t = text(&doc);
    assert!(t.contains("$12,345,678.90"), "{t}");
    assert!(t.contains("3.14159265"), "{t}");
}

/// Print `$OXI_PRINT_MEASURE` (an XLSX path) to a Doc, for memory and time
/// measurements under `/usr/bin/time -l`.
#[test]
fn measure_when_asked() {
    if let Ok(path) = std::env::var("OXI_PRINT_MEASURE") {
        let start = std::time::Instant::now();
        let doc = to_doc(std::fs::read(path).unwrap()).unwrap();
        let cells: usize = tables(&doc)
            .iter()
            .map(|t| t.rows.iter().map(Vec::len).sum::<usize>())
            .sum();
        eprintln!(
            "tables {} cells {cells} in {:?}",
            tables(&doc).len(),
            start.elapsed()
        );
    }
}
