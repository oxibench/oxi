//! Codec round trips, type inference and hostile inputs.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{CSV, ODS, TSV, XLSX};
use oxi_core::ir::{Column, Sheet, Table};
use oxi_core::{Cost, ErrorKind};
use serde_json::json;

// ---------------------------------------------------------------- round trips

#[test]
fn xlsx_round_trip_is_lossless() {
    let ctx = ctx();
    let mut t = workbook();
    // XLSX escapes control characters as _xHHHH_, so they survive too.
    if let Column::Str(v) = &mut t.sheets[1].columns[0].1 {
        v.push(s("ctrl\u{1}char"));
    }
    let bytes = encode(&ctx, XLSX, &t).unwrap();
    assert_eq!(&bytes[..2], b"PK");
    let back = decode(&ctx, XLSX, bytes).unwrap();
    // `&` and `<>` are allowed in sheet names, so the names survive unchanged.
    assert_eq!(back, t);
}

#[test]
fn xlsx_output_is_deterministic() {
    let ctx = ctx();
    let a = encode(&ctx, XLSX, &workbook()).unwrap();
    let b = encode(&ctx, XLSX, &workbook()).unwrap();
    assert_eq!(a, b);
}

#[test]
fn ods_round_trip_is_lossless() {
    let ctx = ctx();
    let t = workbook();
    let bytes = encode(&ctx, ODS, &t).unwrap();
    // ODF requires an uncompressed `mimetype` entry first.
    assert_eq!(&bytes[30..38], b"mimetype");
    let back = decode(&ctx, ODS, bytes).unwrap();
    assert_eq!(back, t);
}

#[test]
fn csv_round_trip_of_strings_and_numbers() {
    let ctx = ctx();
    let t = table_of(Sheet {
        name: "data".into(),
        columns: vec![
            (
                "name".into(),
                Column::Str(vec![
                    s("Ada, Countess"),
                    s("Bob \"B\""),
                    None,
                    s("multi\nline"),
                ]),
            ),
            (
                "code".into(),
                Column::Str(vec![s("007"), s("010"), s("000"), None]),
            ),
            (
                "qty".into(),
                Column::Int(vec![Some(1), Some(-20), None, Some(300)]),
            ),
            (
                "price".into(),
                Column::Float(vec![Some(1.25), Some(2.0), Some(1e-7), None]),
            ),
        ],
    });
    let bytes = encode(&ctx, CSV, &t).unwrap();
    let back = decode_with(&ctx, CSV, bytes, json!({})).unwrap();
    assert_eq!(back.sheets[0].columns, t.sheets[0].columns);
    let tsv = encode(&ctx, TSV, &t).unwrap();
    let back = decode(&ctx, TSV, tsv).unwrap();
    assert_eq!(back.sheets[0].columns, t.sheets[0].columns);
}

#[test]
fn csv_encode_of_many_sheets_writes_the_first_and_warns() {
    let (ctx, events) = ctx_with_events();
    let bytes = encode(&ctx, CSV, &workbook()).unwrap();
    let text = String::from_utf8(bytes).unwrap();
    assert!(text.starts_with("name,age,score,active,joined\n"));
    assert!(warnings(&events).contains(&"W-SHEET-SHEETS-DROPPED".to_string()));
}

#[test]
fn encoders_declare_honest_costs() {
    let ctx = ctx();
    let cost = |id: &str| ctx.registry.get(id).unwrap().estimate(None);
    assert_eq!(cost("sheet.encode.csv"), Cost::LOSSY);
    assert_eq!(cost("sheet.encode.tsv"), Cost::LOSSY);
    assert!(!cost("sheet.encode.xlsx").lossy);
    assert!(!cost("sheet.encode.ods").lossy);
}

#[test]
fn planner_routes_between_sheet_formats() {
    let ctx = ctx();
    let csv = oxi_core::Blob::new(&b"a,b\n1,x\n"[..], CSV);
    let xlsx = ctx.to_format(csv.into(), XLSX).unwrap();
    let back = ctx.to_format(xlsx.into(), ODS).unwrap();
    let t = decode(&ctx, ODS, back.data).unwrap();
    assert_eq!(col(&t, 0, "a"), &Column::Int(vec![Some(1)]));
}

// ---------------------------------------------------------------- CSV inference

fn csv(text: &[u8]) -> Table {
    decode(&ctx(), CSV, text.to_vec()).unwrap()
}

#[test]
fn csv_inference_keeps_leading_zeros_and_mixes_numbers() {
    let t = csv(b"zip,n,x,flag,when,mixed\n02134,1,1,true,2024-01-01,1\n10001,2,2.5,FALSE,2024-02-03T04:05:06Z,a\n");
    assert_eq!(
        col(&t, 0, "zip"),
        &Column::Str(vec![s("02134"), s("10001")])
    );
    assert_eq!(col(&t, 0, "n"), &Column::Int(vec![Some(1), Some(2)]));
    assert_eq!(col(&t, 0, "x"), &Column::Float(vec![Some(1.0), Some(2.5)]));
    assert_eq!(
        col(&t, 0, "flag"),
        &Column::Bool(vec![Some(true), Some(false)])
    );
    assert_eq!(
        col(&t, 0, "when"),
        &Column::DateTime(vec![
            Some(ms("2024-01-01")),
            Some(ms("2024-02-03T04:05:06Z"))
        ])
    );
    assert_eq!(col(&t, 0, "mixed"), &Column::Str(vec![s("1"), s("a")]));
}

#[test]
fn csv_empty_cells_quoted_newlines_and_bom() {
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(b"id,note\r\n1,\"two\nlines\"\r\n,\r\n3,\"say \"\"hi\"\"\"\r\n");
    let t = csv(&bytes);
    assert_eq!(names(&t, 0), vec!["id", "note"]);
    assert_eq!(col(&t, 0, "id"), &Column::Int(vec![Some(1), None, Some(3)]));
    assert_eq!(
        col(&t, 0, "note"),
        &Column::Str(vec![s("two\nlines"), None, s("say \"hi\"")])
    );
}

#[test]
fn csv_latin1_bytes_are_decoded_with_a_warning() {
    let (ctx, events) = ctx_with_events();
    let t = decode(
        &ctx,
        CSV,
        b"city;n\nM\xfcnchen;1\nS\xe3o Paulo;2\n".to_vec(),
    )
    .unwrap();
    assert_eq!(
        col(&t, 0, "city"),
        &Column::Str(vec![s("München"), s("São Paulo")])
    );
    assert!(warnings(&events).contains(&"W-SHEET-ENCODING".to_string()));
}

#[test]
fn csv_detects_semicolon_and_tab_delimiters() {
    let t = csv(b"a;b;c\n1;2,5;x\n4;5,5;y\n");
    assert_eq!(names(&t, 0), vec!["a", "b", "c"]);
    // A decimal comma is not a number to us: kept as text, never mangled.
    assert_eq!(col(&t, 0, "b"), &Column::Str(vec![s("2,5"), s("5,5")]));
    let t = csv(b"a\tb\n1\t2\n");
    assert_eq!(col(&t, 0, "b"), &Column::Int(vec![Some(2)]));
    let t = decode_with(
        &ctx(),
        CSV,
        b"a|b\n1|2\n".to_vec(),
        json!({"delimiter": "|"}),
    )
    .unwrap();
    assert_eq!(names(&t, 0), vec!["a", "b"]);
}

#[test]
fn csv_utf16_ragged_rows_and_duplicate_headers() {
    let (ctx, events) = ctx_with_events();
    let mut bytes = vec![0xFF, 0xFE];
    for u in "a,a,\n1,2\n3,4,5,6\n".encode_utf16() {
        bytes.extend_from_slice(&u.to_le_bytes());
    }
    let t = decode(&ctx, CSV, bytes).unwrap();
    assert_eq!(names(&t, 0), vec!["a", "a_2", "column_3", "column_4"]);
    assert_eq!(col(&t, 0, "column_4"), &Column::Int(vec![None, Some(6)]));
    assert!(warnings(&events).contains(&"W-SHEET-RAGGED".to_string()));
}

#[test]
fn csv_without_inference_or_header() {
    let t = decode_with(
        &ctx(),
        CSV,
        b"1,2\n3,4\n".to_vec(),
        json!({"infer": false, "header": false}),
    )
    .unwrap();
    assert_eq!(names(&t, 0), vec!["column_1", "column_2"]);
    assert_eq!(col(&t, 0, "column_1"), &Column::Str(vec![s("1"), s("3")]));
}

// ---------------------------------------------------------------- XLSX reading

#[test]
fn xlsx_reads_excel_style_parts() {
    let shared = r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Name</t></si><si><r><t>Ri</t></r><r><rPr><b/></rPr><t>ch</t></r><rPh><t>ignored</t></rPh></si><si><t>When</t></si><si><t>Total</t></si></sst>"#;
    let rows = concat!(
        r#"<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>2</v></c><c r="C1" t="s"><v>3</v></c></row>"#,
        r#"<row r="2"><c r="B2" s="1"><v>45292</v></c><c r="A2" t="s"><v>1</v></c><c r="C2"><f>SUM(1,2)</f><v>3</v></c></row>"#,
        r#"<row r="3"><c r="A3" t="inlineStr"><is><t>inline &amp; more</t></is></c><c r="B3" s="2"><v>45293.5</v></c><c r="C3" t="e"><v>#DIV/0!</v></c></row>"#,
        r#"<row r="4"><c r="A4" t="str"><f>"x"</f><v>formula text</v></c><c r="C4"><f>A1+1</f></c></row>"#,
    );
    let (ctx, events) = ctx_with_events();
    let t = decode(&ctx, XLSX, xlsx_with(&sheet_xml(rows), shared, &[])).unwrap();
    assert_eq!(t.sheets[0].name, "Data");
    assert_eq!(names(&t, 0), vec!["Name", "When", "Total"]);
    assert_eq!(
        col(&t, 0, "Name"),
        &Column::Str(vec![s("Rich"), s("inline & more"), s("formula text")])
    );
    assert_eq!(
        col(&t, 0, "When"),
        &Column::DateTime(vec![
            Some(ms("2024-01-01")),
            Some(ms("2024-01-02T12:00:00Z")),
            None
        ])
    );
    // Cached formula value, never evaluated; the error cell and uncached formula are empty.
    assert_eq!(col(&t, 0, "Total"), &Column::Int(vec![Some(3), None, None]));
    let w = warnings(&events);
    assert!(w.contains(&"W-SHEET-CELL-ERROR".to_string()), "{w:?}");
}

#[test]
fn xlsx_keeps_every_sheet() {
    let ctx = ctx();
    let t = Table {
        sheets: (1..=5)
            .map(|i| Sheet {
                name: format!("S{i}"),
                columns: vec![("v".into(), Column::Int(vec![Some(i)]))],
            })
            .collect(),
    };
    let back = decode(&ctx, XLSX, encode(&ctx, XLSX, &t).unwrap()).unwrap();
    assert_eq!(back, t);
    let back = decode(&ctx, ODS, encode(&ctx, ODS, &t).unwrap()).unwrap();
    assert_eq!(back, t);
}

#[test]
fn xlsx_sheet_names_are_made_valid() {
    let (ctx, events) = ctx_with_events();
    let t = Table {
        sheets: vec![
            Sheet {
                name: "a/b:c".into(),
                columns: vec![],
            },
            Sheet {
                name: "A/B:C".into(),
                columns: vec![],
            },
            Sheet {
                name: "x".repeat(40),
                columns: vec![],
            },
        ],
    };
    let back = decode(&ctx, XLSX, encode(&ctx, XLSX, &t).unwrap()).unwrap();
    let names: Vec<&str> = back.sheets.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, vec!["a_b_c", "A_B_C (2)", &"x".repeat(31)]);
    assert!(warnings(&events).contains(&"W-SHEET-NAME".to_string()));
}

// ---------------------------------------------------------------- hostile input

fn err_code(r: Result<Table, oxi_core::OxiError>) -> String {
    r.expect_err("expected an error").code.clone()
}

#[test]
fn not_a_zip_fails_cleanly() {
    let ctx = ctx();
    assert_eq!(
        err_code(decode(&ctx, XLSX, b"hello, I am text".to_vec())),
        "E-SHEET-ZIP"
    );
    assert_eq!(err_code(decode(&ctx, ODS, Vec::new())), "E-SHEET-ZIP");
    let ole = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0];
    let e = decode(&ctx, XLSX, ole.to_vec()).unwrap_err();
    assert_eq!(e.code, "E-SHEET-ENCRYPTED");
    assert_eq!(e.kind, ErrorKind::Password);
}

#[test]
fn truncated_xlsx_fails_cleanly() {
    let ctx = ctx();
    let bytes = encode(&ctx, XLSX, &workbook()).unwrap();
    for cut in [10, bytes.len() / 3, bytes.len() / 2, bytes.len() - 10] {
        let e = decode(&ctx, XLSX, bytes[..cut].to_vec()).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Corrupt, "cut at {cut}: {e}");
    }
    // A valid ZIP that is not a workbook.
    let e = decode(&ctx, XLSX, zip_parts(&[("hello.txt", b"hi")])).unwrap_err();
    assert_eq!(e.code, "E-SHEET-XLSX");
}

#[test]
fn sheet_claiming_2_pow_31_rows_is_rejected() {
    let ctx = ctx();
    let rows = r#"<row r="1"><c r="A1"><v>1</v></c></row><row r="2147483648"><c r="A2147483648"><v>2</v></c></row>"#;
    let e = decode(&ctx, XLSX, xlsx_with(&sheet_xml(rows), "<sst/>", &[])).unwrap_err();
    assert_eq!(e.code, "E-SHEET-CELL-REF");
    // A huge declared dimension alone allocates nothing.
    let sheet = r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:XFD1048576"/><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>"#;
    let t = decode_with(
        &ctx,
        XLSX,
        xlsx_with(sheet, "<sst/>", &[]),
        json!({"header": false}),
    )
    .unwrap();
    assert_eq!(t.sheets[0].rows(), 1);
    // Two far-apart cells inside the grid would need 17 billion dense cells.
    let rows = r#"<row r="1"><c r="A1"><v>1</v></c></row><row r="1048576"><c r="XFD1048576"><v>2</v></c></row>"#;
    let e = decode(&ctx, XLSX, xlsx_with(&sheet_xml(rows), "<sst/>", &[])).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-DECOMPRESSED");
}

#[test]
fn zip_bomb_entry_is_stopped() {
    let ctx = ctx();
    let mut sheet = sheet_xml(r#"<row r="1"><c r="A1"><v>1</v></c></row>"#);
    sheet.insert_str(sheet.len() - "</worksheet>".len(), &" ".repeat(30 << 20));
    let bytes = xlsx_with(&sheet, "<sst/>", &[]);
    assert!(
        bytes.len() < 200_000,
        "fixture compresses well: {}",
        bytes.len()
    );
    let e = decode(&ctx, XLSX, bytes.clone()).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-RATIO");
    let mut low = ctx.clone();
    low.limits.max_decompressed_bytes = 1 << 20;
    let e = decode(&low, XLSX, bytes).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-DECOMPRESSED");
}

#[test]
fn entity_bomb_in_shared_strings_is_refused() {
    let ctx = ctx();
    let bomb = r#"<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><sst><si><t>&lol3;</t></si></sst>"#;
    let rows = r#"<row r="1"><c r="A1" t="s"><v>0</v></c></row>"#;
    let e = decode(&ctx, XLSX, xlsx_with(&sheet_xml(rows), bomb, &[])).unwrap_err();
    assert_eq!(e.code, "E-SHEET-XML-DTD");
    // An undeclared entity without a DTD is refused too.
    let e = decode(
        &ctx,
        XLSX,
        xlsx_with(&sheet_xml(rows), "<sst><si><t>&lol;</t></si></sst>", &[]),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SHEET-XML-ENTITY");
}

#[test]
fn deep_xml_is_refused() {
    let ctx = ctx();
    let deep = format!("{}{}", "<a>".repeat(200), "</a>".repeat(200));
    let sheet = format!("<worksheet>{deep}<sheetData/></worksheet>");
    let e = decode(&ctx, XLSX, xlsx_with(&sheet, "<sst/>", &[])).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-DEPTH");
}

#[test]
fn bad_cells_are_corrupt_errors() {
    let ctx = ctx();
    for rows in [
        r#"<row r="1"><c r="A1" t="s"><v>99</v></c></row>"#,
        r#"<row r="1"><c r="A1"><v>12abc</v></c></row>"#,
        r#"<row r="1"><c r="1A"><v>1</v></c></row>"#,
        r#"<row r="1"><c r="A1" t="b"><v>2</v></c></row>"#,
        r#"<row r="1"><c r="A1"><v>1</v></row>"#,
    ] {
        let e = decode(&ctx, XLSX, xlsx_with(&sheet_xml(rows), "<sst/>", &[])).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Corrupt, "{rows}: {e}");
    }
}

#[test]
fn csv_with_a_huge_field_hits_the_limit() {
    let mut ctx = ctx();
    ctx.limits.max_decompressed_bytes = 4096;
    let mut data = b"a,b\n1,\"".to_vec();
    data.extend(std::iter::repeat_n(b'x', 10_000));
    data.extend_from_slice(b"\"\n");
    let e = decode(&ctx, CSV, data).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-DECOMPRESSED");
    // Many small cells hit the derived cell cap instead.
    let mut ctx2 = self::ctx();
    ctx2.limits.max_decompressed_bytes = 64 * 100;
    let rows: String = (0..500).map(|i| format!("{i},{i}\n")).collect();
    let e = decode(&ctx2, CSV, rows.into_bytes()).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-DECOMPRESSED");
    // Invalid UTF-8 after a UTF-8 BOM is corrupt, and an unterminated quote does not panic.
    assert_eq!(
        err_code(decode(&self::ctx(), CSV, vec![0xEF, 0xBB, 0xBF, 0xFF])),
        "E-SHEET-ENCODING"
    );
    assert!(decode(&self::ctx(), CSV, b"a\n\"open".to_vec()).is_ok());
}

#[test]
fn ods_repeat_bombs_are_refused() {
    let ctx = ctx();
    let content = r#"<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="T"><table:table-row table:number-rows-repeated="1048576"><table:table-cell table:number-columns-repeated="16384" office:value-type="float" office:value="1"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#;
    let ods = zip_parts(&[
        (
            "mimetype",
            b"application/vnd.oasis.opendocument.spreadsheet",
        ),
        ("content.xml", content.as_bytes()),
    ]);
    let e = decode(&ctx, ODS, ods).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-DECOMPRESSED");
    // Empty repeats are free: LibreOffice pads sheets this way.
    let content = r#"<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="T"><table:table-row><table:table-cell office:value-type="string"><text:p>h</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16383"/></table:table-row><table:table-row table:number-rows-repeated="2"><table:table-cell office:value-type="float" office:value="2"><text:p>2</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="1048573"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#;
    let ods = zip_parts(&[
        (
            "mimetype",
            b"application/vnd.oasis.opendocument.spreadsheet",
        ),
        ("content.xml", content.as_bytes()),
    ]);
    let t = decode(&ctx, ODS, ods).unwrap();
    assert_eq!(col(&t, 0, "h"), &Column::Int(vec![Some(2), Some(2)]));
    // A wrong mimetype is reported.
    let e = decode(&ctx, ODS, zip_parts(&[("mimetype", b"application/zip")])).unwrap_err();
    assert_eq!(e.code, "E-SHEET-ODS");
}

#[test]
fn too_many_sheets_hit_the_page_limit() {
    let mut ctx = ctx();
    let t = Table {
        sheets: (0..5)
            .map(|i| Sheet {
                name: format!("s{i}"),
                columns: vec![],
            })
            .collect(),
    };
    let bytes = encode(&ctx, XLSX, &t).unwrap();
    ctx.limits.max_pages = 3;
    assert_eq!(err_code(decode(&ctx, XLSX, bytes)), "E-LIMIT-PAGES");
}

// ---------------------------------------------------------------- TSV and encoder edge cases

#[test]
fn tsv_decode_keeps_commas_and_quotes() {
    let t = decode(&ctx(), TSV, b"a\tb\n1,5\t\"q\tx\"\n".to_vec()).unwrap();
    assert_eq!(col(&t, 0, "a"), &Column::Str(vec![s("1,5")]));
    assert_eq!(col(&t, 0, "b"), &Column::Str(vec![s("q\tx")]));
}

#[test]
fn tsv_encode_options() {
    let ctx = ctx();
    let blob = run1(
        &ctx,
        "sheet.encode.tsv",
        workbook().into(),
        json!({"bom": true, "line_ending": "crlf", "header": false, "sheet": "2"}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert!(blob.data.starts_with(&[0xEF, 0xBB, 0xBF]));
    assert!(blob.data.windows(2).any(|w| w == b"\r\n"));
    let back = decode_with(&ctx, TSV, blob.data, json!({"header": false})).unwrap();
    assert_eq!(col(&back, 0, "column_1").len(), 11);
}

#[test]
fn tsv_and_csv_reject_bad_input_and_options() {
    let ctx = ctx();
    assert_eq!(
        err_code(decode(&ctx, TSV, vec![0xEF, 0xBB, 0xBF, 0xC3])),
        "E-SHEET-ENCODING"
    );
    let e = run1(
        &ctx,
        "sheet.encode.tsv",
        workbook().into(),
        json!({"sheet": "nope"}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SHEET-NO-SHEET");
    let e = run1(
        &ctx,
        "sheet.encode.csv",
        workbook().into(),
        json!({"delimiter": "ab"}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SHEET-DELIMITER");
    let e = run1(
        &ctx,
        "sheet.encode.csv",
        workbook().into(),
        json!({"line_ending": "cr"}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-OPT-CHOICE");
}

#[test]
fn encoders_refuse_sheets_too_large_for_the_format() {
    let ctx = ctx();
    let wide = table_of(Sheet {
        name: "W".into(),
        columns: (0..16_385)
            .map(|i| (format!("c{i}"), Column::Int(vec![])))
            .collect(),
    });
    assert_eq!(
        encode(&ctx, XLSX, &wide).unwrap_err().code,
        "E-SHEET-TOO-LARGE"
    );
    assert_eq!(
        encode(&ctx, ODS, &wide).unwrap_err().code,
        "E-SHEET-TOO-LARGE"
    );
    // CSV has no such limit.
    assert!(encode(&ctx, CSV, &wide).is_ok());
}

#[test]
fn non_finite_floats_warn_in_xlsx() {
    let (ctx, events) = ctx_with_events();
    let t = table_of(Sheet {
        name: "F".into(),
        columns: vec![("f".into(), Column::Float(vec![Some(f64::NAN), Some(1.0)]))],
    });
    let back = decode(&ctx, XLSX, encode(&ctx, XLSX, &t).unwrap()).unwrap();
    assert_eq!(col(&back, 0, "f"), &Column::Float(vec![None, Some(1.0)]));
    let w = warnings(&events);
    assert!(w.contains(&"W-SHEET-NAN".to_string()), "{w:?}");
}

#[test]
fn empty_tables_encode_to_valid_files() {
    let ctx = ctx();
    for f in [XLSX, ODS] {
        let back = decode(&ctx, f, encode(&ctx, f, &Table::default()).unwrap()).unwrap();
        assert_eq!(back.sheets.len(), 1);
        assert!(back.sheets[0].columns.is_empty());
    }
    assert!(encode(&ctx, CSV, &Table::default()).unwrap().is_empty());
}
