//! User tools, the Table to Doc bridge and the prober.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{CSV, ODS, TSV, XLSX};
use oxi_core::ir::{Block, Column, Data, Sheet, Table};
use oxi_core::pipeline::{ExecOptions, Pipeline, execute};
use oxi_core::probe::{Detection, ProbeReport};
use oxi_core::{Blob, ErrorKind, FormatId, Kind, Value};
use serde_json::json;

fn t(v: Value) -> Table {
    v.into_table().unwrap()
}

fn small() -> Table {
    table_of(Sheet {
        name: "S".into(),
        columns: vec![
            (
                "city".into(),
                Column::Str(vec![s("Oslo"), s("Bergen"), s("Oslo"), None, s("Oslo")]),
            ),
            (
                "n".into(),
                Column::Int(vec![Some(3), Some(1), Some(3), Some(2), Some(1)]),
            ),
            (
                "x".into(),
                Column::Float(vec![Some(0.5), None, Some(0.5), Some(1.5), Some(2.5)]),
            ),
        ],
    })
}

fn data(v: Value) -> serde_json::Value {
    serde_json::Value::from(v.into_data().unwrap())
}

// ---------------------------------------------------------------- merge

#[test]
fn merge_appends_by_column_name() {
    let ctx = ctx();
    let a = table_of(Sheet {
        name: "A".into(),
        columns: vec![
            ("id".into(), Column::Int(vec![Some(1)])),
            ("v".into(), Column::Int(vec![Some(10)])),
        ],
    });
    let b = table_of(Sheet {
        name: "B".into(),
        columns: vec![
            ("v".into(), Column::Float(vec![Some(2.5)])),
            ("extra".into(), Column::Str(vec![s("e")])),
        ],
    });
    let out = t(
        run(&ctx, "sheet.merge", vec![a.into(), b.into()], json!({}))
            .unwrap()
            .remove(0),
    );
    assert_eq!(out.sheets.len(), 1);
    assert_eq!(names(&out, 0), vec!["id", "v", "extra"]);
    assert_eq!(
        col(&out, 0, "v"),
        &Column::Float(vec![Some(10.0), Some(2.5)])
    );
    assert_eq!(col(&out, 0, "id"), &Column::Int(vec![Some(1), None]));
    assert_eq!(col(&out, 0, "extra"), &Column::Str(vec![None, s("e")]));
}

#[test]
fn merge_as_separate_sheets() {
    let ctx = ctx();
    let out = t(run(
        &ctx,
        "sheet.merge",
        vec![small().into(), small().into(), workbook().into()],
        json!({"mode": "sheets"}),
    )
    .unwrap()
    .remove(0));
    let names: Vec<&str> = out.sheets.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, vec!["S", "S (2)", "People", "Notes & <More>"]);
    assert!(
        ctx.registry
            .get("sheet.merge")
            .unwrap()
            .signature()
            .input_arity
            == oxi_core::Arity::Many
    );
}

#[test]
fn merge_rejects_bad_mode_and_page_overflow() {
    let mut ctx = ctx();
    assert_eq!(
        run(
            &ctx,
            "sheet.merge",
            vec![small().into()],
            json!({"mode": "zip"})
        )
        .unwrap_err()
        .code,
        "E-OPT-CHOICE"
    );
    ctx.limits.max_pages = 2;
    let e = run(
        &ctx,
        "sheet.merge",
        vec![small().into(), small().into(), small().into()],
        json!({"mode": "sheets"}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-LIMIT-PAGES");
}

// ---------------------------------------------------------------- split

#[test]
fn split_writes_one_named_file_per_sheet() {
    let ctx = ctx();
    let out = run(&ctx, "sheet.split", vec![workbook().into()], json!({})).unwrap();
    assert_eq!(out.len(), 2);
    let a = out[0].as_blob().unwrap();
    assert_eq!(a.name.as_deref(), Some("People.xlsx"));
    assert_eq!(a.format, Some(XLSX));
    assert_eq!(
        out[1].as_blob().unwrap().name.as_deref(),
        Some("Notes _ _More_.xlsx")
    );
    let back = decode(&ctx, XLSX, a.data.clone()).unwrap();
    assert_eq!(back.sheets, vec![people()]);
}

#[test]
fn split_to_csv_and_duplicate_names() {
    let ctx = ctx();
    let tab = Table {
        sheets: vec![
            Sheet {
                name: "a/b".into(),
                columns: vec![("x".into(), Column::Int(vec![Some(1)]))],
            },
            Sheet {
                name: "a?b".into(),
                columns: vec![("x".into(), Column::Int(vec![Some(2)]))],
            },
            Sheet {
                name: "".into(),
                columns: vec![],
            },
        ],
    };
    let out = run(
        &ctx,
        "sheet.split",
        vec![tab.into()],
        json!({"format": "csv"}),
    )
    .unwrap();
    let names: Vec<_> = out
        .iter()
        .map(|v| v.as_blob().unwrap().name.clone().unwrap())
        .collect();
    assert_eq!(names, vec!["a_b.csv", "a_b (2).csv", "sheet-3.csv"]);
    assert_eq!(&out[1].as_blob().unwrap().data[..], b"x\n2\n");
}

#[test]
fn split_of_an_empty_table_is_an_error() {
    let ctx = ctx();
    let e = run(
        &ctx,
        "sheet.split",
        vec![Table::default().into()],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SHEET-NO-SHEET");
    let e = run(
        &ctx,
        "sheet.split",
        vec![small().into()],
        json!({"format": "pdf"}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-OPT-CHOICE");
}

// ---------------------------------------------------------------- dedupe

#[test]
fn dedupe_by_all_columns() {
    let ctx = ctx();
    let out = t(run1(&ctx, "sheet.dedupe", small().into(), json!({})).unwrap());
    assert_eq!(
        col(&out, 0, "n"),
        &Column::Int(vec![Some(3), Some(1), Some(2), Some(1)])
    );
}

#[test]
fn dedupe_by_chosen_columns_keep_last() {
    let ctx = ctx();
    let out = t(run1(
        &ctx,
        "sheet.dedupe",
        small().into(),
        json!({"columns": "city", "keep": "last"}),
    )
    .unwrap());
    assert_eq!(
        col(&out, 0, "city"),
        &Column::Str(vec![s("Bergen"), None, s("Oslo")])
    );
    assert_eq!(
        col(&out, 0, "x"),
        &Column::Float(vec![None, Some(1.5), Some(2.5)])
    );
}

#[test]
fn dedupe_unknown_column_is_an_error() {
    let ctx = ctx();
    let e = run1(
        &ctx,
        "sheet.dedupe",
        small().into(),
        json!({"columns": ["nope"]}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SHEET-COLUMN");
    assert_eq!(e.kind, ErrorKind::Usage);
}

// ---------------------------------------------------------------- filter

#[test]
fn filter_with_comparisons_and_logic() {
    let ctx = ctx();
    let out = t(run1(
        &ctx,
        "sheet.filter",
        small().into(),
        json!({"expr": "city = 'Oslo' and (n > 2 or x >= 2.5)"}),
    )
    .unwrap());
    assert_eq!(
        col(&out, 0, "n"),
        &Column::Int(vec![Some(3), Some(3), Some(1)])
    );
    let out = t(run1(
        &ctx,
        "sheet.filter",
        small().into(),
        json!({"expr": "city is null or not city contains 'sl'"}),
    )
    .unwrap());
    assert_eq!(col(&out, 0, "city"), &Column::Str(vec![s("Bergen"), None]));
}

#[test]
fn filter_dates_and_bools() {
    let ctx = ctx();
    let out = t(run1(
        &ctx,
        "sheet.filter",
        table_of(people()).into(),
        json!({"expr": "joined >= '2000-01-01' and active"}),
    )
    .unwrap());
    assert_eq!(col(&out, 0, "name"), &Column::Str(vec![s("Ada")]));
    let out = t(run1(
        &ctx,
        "sheet.filter",
        table_of(people()).into(),
        json!({"expr": "joined < 1999-12-31T00:00:01Z"}),
    )
    .unwrap());
    assert_eq!(col(&out, 0, "name"), &Column::Str(vec![None, s("Dee")]));
}

#[test]
fn filter_rejects_bad_expressions_and_columns() {
    let ctx = ctx();
    for bad in ["city ==", "city = 'x", "(n > 1", "n >> 2"] {
        let e = run1(&ctx, "sheet.filter", small().into(), json!({"expr": bad})).unwrap_err();
        assert_eq!(e.code, "E-SHEET-FILTER", "{bad}");
    }
    let e = run1(
        &ctx,
        "sheet.filter",
        small().into(),
        json!({"expr": "nope = 1"}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SHEET-COLUMN");
}

#[test]
fn filter_through_a_pipeline_filter_string() {
    let ctx = ctx();
    let input =
        Value::Bytes(Blob::new(&b"name,age\nAda,36\nBob,17\n"[..], CSV).named("people.csv"));
    let p = Pipeline::from_filter("filter:'age >= 18' | head:5").unwrap();
    let exec = ExecOptions {
        target: Some(Kind::Format(CSV)),
        ..Default::default()
    };
    let out = execute(&ctx, &p, vec![input], &exec).unwrap();
    let blob = out[0].as_blob().unwrap();
    assert_eq!(&blob.data[..], b"name,age\nAda,36\n");
    assert_eq!(blob.name.as_deref(), Some("people.csv"));
}

// ---------------------------------------------------------------- sort

#[test]
fn sort_multiple_keys_stable() {
    let ctx = ctx();
    let out = t(run1(
        &ctx,
        "sheet.sort",
        small().into(),
        json!({"by": "city;n:desc"}),
    )
    .unwrap());
    assert_eq!(
        col(&out, 0, "city"),
        &Column::Str(vec![s("Bergen"), s("Oslo"), s("Oslo"), s("Oslo"), None])
    );
    assert_eq!(
        col(&out, 0, "n"),
        &Column::Int(vec![Some(1), Some(3), Some(3), Some(1), Some(2)])
    );
}

#[test]
fn sort_descending_with_nulls_first() {
    let ctx = ctx();
    let out = t(run1(
        &ctx,
        "sheet.sort",
        small().into(),
        json!({"by": ["-x"], "nulls": "first"}),
    )
    .unwrap());
    assert_eq!(
        col(&out, 0, "x"),
        &Column::Float(vec![None, Some(2.5), Some(1.5), Some(0.5), Some(0.5)])
    );
    // Stable: the two 0.5 rows keep their order (n = 3 then 3, city Oslo then Oslo).
    let dates = t(run1(
        &ctx,
        "sheet.sort",
        table_of(people()).into(),
        json!({"by": "joined desc"}),
    )
    .unwrap());
    assert_eq!(
        col(&dates, 0, "name"),
        &Column::Str(vec![s("Ada"), None, s("Dee"), s("Bob")])
    );
}

#[test]
fn sort_requires_known_columns() {
    let ctx = ctx();
    assert_eq!(
        run1(&ctx, "sheet.sort", small().into(), json!({}))
            .unwrap_err()
            .code,
        "E-OPT-REQUIRED"
    );
    assert_eq!(
        run1(&ctx, "sheet.sort", small().into(), json!({"by": "missing"}))
            .unwrap_err()
            .code,
        "E-SHEET-COLUMN"
    );
}

// ---------------------------------------------------------------- select

#[test]
fn select_reorders_and_renames() {
    let ctx = ctx();
    let out = t(run1(
        &ctx,
        "sheet.select",
        small().into(),
        json!({"columns": "x;city:town"}),
    )
    .unwrap());
    assert_eq!(names(&out, 0), vec!["x", "town"]);
    assert_eq!(col(&out, 0, "town"), col(&small(), 0, "city"));
    let out = t(run1(
        &ctx,
        "sheet.select",
        small().into(),
        json!({"columns": ["n as count"]}),
    )
    .unwrap());
    assert_eq!(names(&out, 0), vec!["count"]);
}

#[test]
fn select_skips_sheets_without_the_columns() {
    let (ctx, events) = ctx_with_events();
    let mut tab = small();
    tab.sheets.push(notes());
    let out = t(run1(&ctx, "sheet.select", tab.into(), json!({"columns": "n"})).unwrap());
    assert_eq!(names(&out, 0), vec!["n"]);
    assert_eq!(out.sheets[1], notes());
    assert!(warnings(&events).contains(&"W-SHEET-SKIPPED".to_string()));
}

#[test]
fn select_rejects_duplicates_and_missing() {
    let ctx = ctx();
    assert_eq!(
        run1(
            &ctx,
            "sheet.select",
            small().into(),
            json!({"columns": "n;x:n"})
        )
        .unwrap_err()
        .code,
        "E-SHEET-DUP-COLUMN"
    );
    assert_eq!(
        run1(
            &ctx,
            "sheet.select",
            small().into(),
            json!({"columns": "zzz"})
        )
        .unwrap_err()
        .code,
        "E-SHEET-COLUMN"
    );
}

// ---------------------------------------------------------------- clean

fn dirty() -> Table {
    table_of(Sheet {
        name: "D".into(),
        columns: vec![
            (
                " name ".into(),
                Column::Str(vec![
                    s("  Ada "),
                    s(""),
                    s("cafÃ©"),
                    s("a\r\nb\rc"),
                    s("\u{FEFF}x\0"),
                ]),
            ),
            (
                "num".into(),
                Column::Str(vec![s(" 1 "), s("2"), None, s(" "), s("3")]),
            ),
        ],
    })
}

#[test]
fn clean_trims_nulls_and_fixes_text() {
    let ctx = ctx();
    let out = t(run1(&ctx, "sheet.clean", dirty().into(), json!({})).unwrap());
    assert_eq!(names(&out, 0), vec!["name", "num"]);
    assert_eq!(
        col(&out, 0, "name"),
        &Column::Str(vec![s("Ada"), None, s("café"), s("a\nb\nc"), s("x")])
    );
}

#[test]
fn clean_can_retype_columns() {
    let ctx = ctx();
    let out = t(run1(&ctx, "sheet.clean", dirty().into(), json!({"retype": true})).unwrap());
    assert_eq!(
        col(&out, 0, "num"),
        &Column::Int(vec![Some(1), Some(2), None, None, Some(3)])
    );
}

#[test]
fn clean_options_can_be_turned_off_and_bad_ones_fail() {
    let ctx = ctx();
    let out = t(run1(&ctx, "sheet.clean", dirty().into(), json!({"trim": false, "empty_to_null": false, "fix_encoding": false, "line_endings": false})).unwrap());
    assert_eq!(out, dirty());
    assert_eq!(
        run1(
            &ctx,
            "sheet.clean",
            dirty().into(),
            json!({"trim": "maybe"})
        )
        .unwrap_err()
        .code,
        "E-OPT-TYPE"
    );
}

// ---------------------------------------------------------------- schema and stats

#[test]
fn schema_reports_types_and_nulls() {
    let ctx = ctx();
    let d = data(run1(&ctx, "sheet.schema", table_of(people()).into(), json!({})).unwrap());
    let cols = &d["sheets"][0]["columns"];
    assert_eq!(d["sheets"][0]["rows"], 4);
    assert_eq!(cols[1], json!({"name": "age", "type": "int", "nulls": 1}));
    assert_eq!(cols[0]["inferred"], "string");
    assert_eq!(cols[4]["type"], "datetime");
}

#[test]
fn schema_infers_text_columns() {
    let ctx = ctx();
    let tab = decode_with(
        &ctx,
        CSV,
        b"a,b\n1,x\n2,\n".to_vec(),
        json!({"infer": false}),
    )
    .unwrap();
    let d = data(run1(&ctx, "sheet.schema", tab.into(), json!({})).unwrap());
    assert_eq!(d["sheets"][0]["columns"][0]["type"], "string");
    assert_eq!(d["sheets"][0]["columns"][0]["inferred"], "int");
    assert_eq!(d["sheets"][0]["columns"][1]["nulls"], 1);
}

#[test]
fn schema_and_stats_reject_non_tables() {
    let ctx = ctx();
    let tool = ctx.registry.get("sheet.schema").unwrap();
    let e = tool
        .run(
            &ctx,
            vec![Value::from(Data::Null)],
            &oxi_core::Options::empty(),
        )
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Internal);
    let tool = ctx.registry.get("sheet.stats").unwrap();
    assert!(tool.run(&ctx, vec![], &oxi_core::Options::empty()).is_err());
}

#[test]
fn stats_numbers_and_text() {
    let ctx = ctx();
    let d = data(run1(&ctx, "sheet.stats", small().into(), json!({})).unwrap());
    let c = &d["sheets"][0]["columns"];
    assert_eq!(d["sheets"][0]["rows"], 5);
    assert_eq!(c["n"]["min"], 1);
    assert_eq!(c["n"]["max"], 3);
    assert_eq!(c["n"]["mean"], 2.0);
    assert_eq!(c["n"]["distinct"], 3);
    assert_eq!(c["x"]["nulls"], 1);
    assert_eq!(c["x"]["mean"], 1.25);
    assert_eq!(c["city"]["min"], "Bergen");
    assert_eq!(c["city"]["distinct"], 2);
}

#[test]
fn stats_dates_and_empty_sheets() {
    let ctx = ctx();
    let mut tab = table_of(people());
    tab.sheets.push(Sheet {
        name: "E".into(),
        columns: vec![],
    });
    let d = data(run1(&ctx, "sheet.stats", tab.into(), json!({})).unwrap());
    assert_eq!(d["sheets"][0]["columns"]["joined"]["min"], "1970-01-01");
    assert_eq!(
        d["sheets"][0]["columns"]["joined"]["max"],
        "2024-01-02T03:04:05.006Z"
    );
    assert_eq!(d["sheets"][0]["columns"]["active"]["distinct"], 2);
    assert_eq!(d["sheets"][1]["rows"], 0);
}

// ---------------------------------------------------------------- head

#[test]
fn head_takes_first_rows_of_each_sheet() {
    let ctx = ctx();
    let out = t(run1(&ctx, "sheet.head", workbook().into(), json!({"rows": 2})).unwrap());
    assert_eq!(out.sheets[0].rows(), 2);
    assert_eq!(out.sheets[1].rows(), 2);
    assert_eq!(col(&out, 0, "name"), &Column::Str(vec![s("Ada"), s("Bob")]));
}

#[test]
fn head_default_and_larger_than_table() {
    let ctx = ctx();
    let out = t(run1(&ctx, "sheet.head", small().into(), json!({})).unwrap());
    assert_eq!(out, small());
    let out = t(run1(&ctx, "sheet.head", small().into(), json!({"n": 0})).unwrap());
    assert_eq!(out.sheets[0].rows(), 0);
}

#[test]
fn head_rejects_negative_rows() {
    let ctx = ctx();
    assert_eq!(
        run1(&ctx, "sheet.head", small().into(), json!({"rows": -1}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
    assert_eq!(
        run1(&ctx, "sheet.head", small().into(), json!({"rows": "ten"}))
            .unwrap_err()
            .code,
        "E-OPT-TYPE"
    );
}

// ---------------------------------------------------------------- bridge

fn doc_of(tab: Table) -> oxi_core::ir::Doc {
    let ctx = ctx();
    run1(&ctx, "sheet.convert.table-doc", tab.into(), json!({}))
        .unwrap()
        .into_doc()
        .unwrap()
}

#[test]
fn table_to_doc_has_heading_and_header_row_per_sheet() {
    let doc = doc_of(workbook());
    let headings = doc
        .blocks
        .iter()
        .filter(|b| matches!(b, Block::Heading { .. }))
        .count();
    assert_eq!(headings, 2);
    let Some(Block::Table(dt)) = doc.blocks.iter().find(|b| matches!(b, Block::Table(_))) else {
        panic!("no table");
    };
    assert_eq!(dt.header_rows, 1);
    assert_eq!(dt.rows.len(), 5);
    assert_eq!(dt.widths.len(), 5);
    assert!(dt.widths.iter().all(|w| *w >= 18.0));
    assert!(doc.plain_text().contains("2024-01-02T03:04:05.006Z"));
    assert!(doc.blocks.contains(&Block::PageBreak));
    // Narrow tables stay portrait.
    assert!(doc.page.height > doc.page.width);
}

#[test]
fn wide_tables_turn_landscape_and_fit() {
    let wide = table_of(Sheet {
        name: "W".into(),
        columns: (0..14)
            .map(|i| {
                (
                    format!("a fairly long column name {i}"),
                    Column::Int(vec![Some(i)]),
                )
            })
            .collect(),
    });
    let doc = doc_of(wide);
    assert!(doc.page.width > doc.page.height);
    let Some(Block::Table(dt)) = doc.blocks.iter().find(|b| matches!(b, Block::Table(_))) else {
        panic!("no table");
    };
    let usable = doc.page.width - doc.page.margin_left - doc.page.margin_right;
    let total: f32 = dt.widths.iter().sum();
    assert!(total <= usable + 14.0 * 18.0, "{total} vs {usable}");
}

#[test]
fn table_to_doc_handles_empty_and_is_a_convert_edge() {
    let doc = doc_of(Table {
        sheets: vec![Sheet {
            name: "Empty".into(),
            columns: vec![],
        }],
    });
    assert!(doc.plain_text().contains("Empty"));
    let ctx = ctx();
    let sig = ctx
        .registry
        .get("sheet.convert.table-doc")
        .unwrap()
        .signature();
    assert!(sig.is_edge());
    let route = oxi_core::planner::plan(
        &ctx.registry,
        Kind::Format(XLSX),
        Kind::Ir(oxi_core::IrKind::Doc),
    )
    .unwrap();
    assert_eq!(route.steps, vec!["sheet.convert.xlsx-doc"]);
    let e = ctx
        .registry
        .get("sheet.convert.table-doc")
        .unwrap()
        .run(
            &ctx,
            vec![Value::from(Data::Null)],
            &oxi_core::Options::empty(),
        )
        .unwrap_err();
    assert_eq!(e.kind, ErrorKind::Internal);
}

// ---------------------------------------------------------------- probe

fn probe(format: FormatId, bytes: Vec<u8>) -> Result<ProbeReport, oxi_core::OxiError> {
    let ctx = ctx();
    let blob = Blob::new(bytes, format).named(format!("file.{}", format.extension()));
    let mut report = ProbeReport::new(
        Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        blob.data.len() as u64,
    );
    ctx.registry
        .prober_for(format)
        .unwrap()
        .probe(&ctx, &blob, &mut report)?;
    Ok(report)
}

#[test]
fn probe_plain_xlsx() {
    let ctx = ctx();
    let r = probe(XLSX, encode(&ctx, XLSX, &workbook()).unwrap()).unwrap();
    let d = &r.details["sheet"];
    assert_eq!(d["sheet_count"], 2);
    assert_eq!(d["sheets"][0]["name"], "People");
    assert_eq!(d["sheets"][0]["rows"], 5);
    assert_eq!(d["sheets"][0]["columns"], 5);
    assert_eq!(d["macros"], false);
    assert!(r.flags.is_empty(), "{:?}", r.flags);
}

#[test]
fn probe_flags_macros_links_and_embeddings() {
    let rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>"#;
    let link_rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath" Target="file:///C:/secret/budget.xlsx" TargetMode="External"/></Relationships>"#;
    let core = r#"<cp:coreProperties xmlns:cp="x" xmlns:dc="y"><dc:creator>Mallory</dc:creator><cp:lastModifiedBy>Eve</cp:lastModifiedBy></cp:coreProperties>"#;
    let bytes = zip_parts(&[
        ("[Content_Types].xml", br#"<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>"#),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", WORKBOOK.as_bytes()),
        ("xl/_rels/workbook.xml.rels", rels.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet_xml("").as_bytes()),
        ("xl/vbaProject.bin", b"\xd0\xcf\x11\xe0"),
        ("xl/externalLinks/externalLink1.xml", b"<externalLink/>"),
        ("xl/externalLinks/_rels/externalLink1.xml.rels", link_rels.as_bytes()),
        ("xl/embeddings/oleObject1.bin", b"ole"),
        ("docProps/core.xml", core.as_bytes()),
    ]);
    let r = probe(XLSX, bytes).unwrap();
    assert_eq!(r.flags, vec!["embedded-files", "external-refs", "macros"]);
    let d = &r.details["sheet"];
    assert_eq!(d["author"], "Mallory");
    assert_eq!(d["last_modified_by"], "Eve");
    assert_eq!(d["external_links"][0], "file:///C:/secret/budget.xlsx");
    assert_eq!(d["embedded_objects"][0], "xl/embeddings/oleObject1.bin");
    // Decoding the same file works and never touches the link.
    let ctx = ctx();
    let blob = Blob::new(
        zip_parts(&[
            ("_rels/.rels", ROOT_RELS.as_bytes()),
            ("xl/workbook.xml", WORKBOOK.as_bytes()),
            ("xl/_rels/workbook.xml.rels", rels.as_bytes()),
            (
                "xl/worksheets/sheet1.xml",
                sheet_xml(r#"<row r="1"><c r="A1"><v>1</v></c></row>"#).as_bytes(),
            ),
        ]),
        XLSX,
    );
    assert!(run1(&ctx, "sheet.decode.xlsx", blob.into(), json!({})).is_ok());
}

#[test]
fn probe_ods_csv_and_bad_input() {
    let ctx = ctx();
    let r = probe(ODS, encode(&ctx, ODS, &workbook()).unwrap()).unwrap();
    assert_eq!(r.details["sheet"]["sheet_count"], 2);
    assert_eq!(r.details["sheet"]["sheets"][1]["name"], "Notes & <More>");
    let mut ods = encode(&ctx, ODS, &workbook()).unwrap();
    // Re-package with a macro library.
    let pkg = {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(ods.clone())).unwrap();
        let mut parts = Vec::new();
        for i in 0..z.len() {
            let mut f = z.by_index(i).unwrap();
            let mut buf = Vec::new();
            std::io::Read::read_to_end(&mut f, &mut buf).unwrap();
            parts.push((f.name().unwrap().to_string(), buf));
        }
        parts.push(("Basic/Standard/Module1.xml".to_string(), b"<x/>".to_vec()));
        parts.push(("Object 1/content.xml".to_string(), b"<x/>".to_vec()));
        let refs: Vec<(&str, &[u8])> = parts
            .iter()
            .map(|(n, d)| (n.as_str(), d.as_slice()))
            .collect();
        zip_parts(&refs)
    };
    ods = pkg;
    let r = probe(ODS, ods).unwrap();
    assert_eq!(r.flags, vec!["embedded-files", "macros"]);

    let r = probe(CSV, b"a;b\n1;2\n3;4\n".to_vec()).unwrap();
    assert_eq!(r.details["sheet"]["delimiter"], ";");
    assert_eq!(r.details["sheet"]["sheets"][0]["rows"], 2);
    assert_eq!(r.details["sheet"]["sheets"][0]["columns"], 2);
    let r = probe(TSV, b"a\tb\n".to_vec()).unwrap();
    assert_eq!(r.details["sheet"]["encoding"], "utf-8");

    assert!(probe(XLSX, b"not a zip".to_vec()).is_err());
    let r = probe(XLSX, vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).unwrap();
    assert_eq!(r.flags, vec!["encrypted"]);
}

#[test]
fn strip_xlsx_drops_author_and_keeps_cells() {
    let sheet = sheet_xml(r#"<row r="1"><c r="A1" t="inlineStr"><is><t>Kept</t></is></c></row>"#);
    let core = r#"<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Mallory</dc:creator><dc:title>Secret</dc:title></cp:coreProperties>"#;
    let bytes = xlsx_with(&sheet, "<sst/>", &[("docProps/core.xml", core.as_bytes())]);
    let ctx = ctx();
    let out = run(
        &ctx,
        "sheet.strip",
        vec![Value::Bytes(Blob::new(bytes, XLSX).named("book.xlsx"))],
        json!({}),
    )
    .unwrap();
    let data = out[0].as_blob().unwrap().data.to_vec();
    let back = decode(&ctx, XLSX, data.clone()).unwrap();
    assert_eq!(back.sheets[0].columns[0].0, "Kept");
    let report = probe(XLSX, data).unwrap();
    assert!(report.details["sheet"].get("author").is_none());
}

#[test]
fn strip_ods_keeps_cell_values() {
    let ctx = ctx();
    let original = workbook();
    let bytes = encode(&ctx, ODS, &original).unwrap();
    let out = run(
        &ctx,
        "sheet.strip",
        vec![Value::Bytes(Blob::new(bytes, ODS))],
        json!({}),
    )
    .unwrap();
    let back = decode(&ctx, ODS, out[0].as_blob().unwrap().data.to_vec()).unwrap();
    assert_eq!(back, original);
}

#[test]
fn strip_rejects_garbage() {
    let ctx = ctx();
    let err = run(
        &ctx,
        "sheet.strip",
        vec![Value::Bytes(Blob::new(b"not a workbook".to_vec(), XLSX))],
        json!({}),
    )
    .unwrap_err();
    assert!(err.code.starts_with("E-SHEET-"), "{}", err.code);
}

fn all_parts(data: &[u8]) -> Vec<(String, String)> {
    use std::io::Read;
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(data)).unwrap();
    (0..z.len())
        .map(|i| {
            let mut f = z.by_index(i).unwrap();
            let mut s = String::new();
            f.read_to_string(&mut s).unwrap();
            (f.name().unwrap().into_owned(), s)
        })
        .collect()
}

#[test]
fn strip_removes_thumbnails_and_dates_of_ods_comments() {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, text) in [
        ("Thumbnails/thumbnail.png", "PIXELS"),
        ("docProps/thumbnail.wmf", "PIXELS"),
        (
            "_rels/.rels",
            r#"<Relationships xmlns="r"><Relationship Id="rId1" Type="officeDocument" Target="word/document.xml"/><Relationship Id="rId9" Type="thumbnail" Target="/docProps/thumbnail.jpeg"/></Relationships>"#,
        ),
        (
            "META-INF/manifest.xml",
            r#"<manifest:manifest xmlns:manifest="m"><manifest:file-entry manifest:full-path="content.xml"/><manifest:file-entry manifest:full-path="Thumbnails/thumbnail.png" manifest:media-type="image/png"/><manifest:file-entry manifest:full-path="Thumbnails/"><x/></manifest:file-entry></manifest:manifest>"#,
        ),
        (
            "content.xml",
            r#"<office:document-content xmlns:office="o" xmlns:dc="d" xmlns:text="t"><text:date>Kept date</text:date><office:annotation><dc:creator>Mallory</dc:creator><dc:date>2031-05-06T07:08:09</dc:date><text:p>Note body</text:p></office:annotation><text:author-name>Mallory</text:author-name></office:document-content>"#,
        ),
    ] {
        w.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        std::io::Write::write_all(&mut w, text.as_bytes()).unwrap();
    }
    let bytes = w.finish().unwrap().into_inner();
    let out = run(
        &ctx(),
        "sheet.strip",
        vec![Value::Bytes(Blob::new(bytes, ODS))],
        json!({}),
    )
    .unwrap();
    let parts = all_parts(&out[0].as_blob().unwrap().data);
    for (name, text) in &parts {
        for secret in ["humbnail", "PIXELS", "Mallory", "2031"] {
            assert!(
                !name.contains(secret) && !text.contains(secret),
                "{name}: {text}"
            );
        }
    }
    let all: String = parts.into_iter().map(|p| p.1).collect();
    assert!(all.contains("Note body") && all.contains("Kept date"));
}

#[test]
fn strip_xlsx_blanks_comment_authors_and_keeps_the_comments() {
    let sheet = sheet_xml(r#"<row r="1"><c r="A1" t="inlineStr"><is><t>Kept</t></is></c></row>"#);
    let comments = br#"<comments xmlns="x"><authors><author>Mallory &amp; Co</author></authors><commentList><comment ref="A1" authorId="0"><text><r><t>Mallory &amp; Co:</t></r><r><t xml:space="preserve"> Check this</t></r></text></comment></commentList></comments>"#;
    let persons = br#"<personList xmlns="x"><person displayName="Mallory" id="{P1}" userId="mallory@example.com" providerId="None"/></personList>"#;
    let threaded = br#"<ThreadedComments xmlns="x"><threadedComment ref="A1" dT="2031-05-06T07:08:09.00" personId="{P1}" id="{C1}"><text>Threaded note</text></threadedComment></ThreadedComments>"#;
    let custom =
        br#"<Properties xmlns="x"><property name="Boss"><v>Mallory</v></property></Properties>"#;
    let bytes = xlsx_with(
        &sheet,
        "<sst/>",
        &[
            ("xl/comments1.xml", comments),
            ("xl/persons/person.xml", persons),
            ("xl/threadedComments/threadedComment1.xml", threaded),
            ("docProps/custom.xml", custom),
        ],
    );
    let ctx = ctx();
    let strip = |data: Vec<u8>| {
        run(
            &ctx,
            "sheet.strip",
            vec![Value::Bytes(Blob::new(data, XLSX))],
            json!({}),
        )
    };
    let data = strip(bytes).unwrap()[0].as_blob().unwrap().data.to_vec();
    let parts = all_parts(&data);
    for (name, text) in &parts {
        assert!(!text.contains("Mallory"), "{name}: {text}");
        assert!(!text.contains("mallory@"), "{name}: {text}");
        assert!(!text.contains("2031"), "{name}: {text}");
    }
    let part = |n: &str| &parts.iter().find(|(name, _)| name == n).unwrap().1;
    assert!(part("xl/comments1.xml").contains("Check this"));
    assert!(part("xl/comments1.xml").contains(r#"authorId="0""#));
    assert!(part("xl/persons/person.xml").contains(r#"id="{P1}""#));
    assert!(part("xl/threadedComments/threadedComment1.xml").contains("Threaded note"));
    assert!(part("docProps/custom.xml").contains("custom-properties"));
    let back = decode(&ctx, XLSX, data).unwrap();
    assert_eq!(back.sheets[0].columns[0].0, "Kept");

    // A part that cannot be read is an error, not a silent copy of the names.
    let broken = xlsx_with(
        &sheet,
        "<sst/>",
        &[("xl/comments1.xml", b"<comments><authors></oops>")],
    );
    assert_eq!(strip(broken).unwrap_err().code, "E-SHEET-STRIP-XML");
}
