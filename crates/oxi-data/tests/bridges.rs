//! Table <-> Data bridges and routing through the planner.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{CSV, JSON, YAML};
use oxi_core::ir::{Column, Data, Sheet, Table};
use oxi_core::{IrKind, Kind, Value};
use serde_json::json;

fn sheet(name: &str, columns: Vec<(&str, Column)>) -> Sheet {
    Sheet {
        name: name.into(),
        columns: columns
            .into_iter()
            .map(|(n, c)| (n.to_string(), c))
            .collect(),
    }
}

#[test]
fn one_sheet_becomes_rows() {
    let t = Table {
        sheets: vec![sheet(
            "S",
            vec![
                ("id", Column::Int(vec![Some(1), Some(2)])),
                ("price", Column::Float(vec![Some(1.5), None])),
                ("ok", Column::Bool(vec![Some(true), Some(false)])),
                ("name", Column::Str(vec![Some("a".into()), None])),
                (
                    "at",
                    Column::DateTime(vec![Some(0), Some(1_706_702_400_123)]),
                ),
            ],
        )],
    };
    let out = run(
        &ctx(),
        "data.convert.table-data",
        vec![Value::from(t)],
        json!({}),
    )
    .unwrap();
    assert_eq!(
        out[0].as_data().unwrap(),
        &j(json!([
            {"id": 1, "price": 1.5, "ok": true, "name": "a", "at": "1970-01-01T00:00:00Z"},
            {"id": 2, "price": null, "ok": false, "name": null, "at": "2024-01-31T12:00:00.123Z"}
        ]))
    );
}

#[test]
fn several_sheets_become_an_object() {
    let t = Table {
        sheets: vec![
            sheet("A", vec![("x", Column::Int(vec![Some(1)]))]),
            sheet("B", vec![("y", Column::Str(vec![Some("v".into())]))]),
            sheet("A", vec![]),
        ],
    };
    let out = run(
        &ctx(),
        "data.convert.table-data",
        vec![Value::from(t.clone())],
        json!({}),
    )
    .unwrap();
    let d = out[0].as_data().unwrap();
    assert_eq!(
        d,
        &j(json!({"A": [{"x": 1}], "B": [{"y": "v"}], "A (2)": []}))
    );
    // And back: an object of row arrays is one sheet per key.
    let back = run(
        &ctx(),
        "data.convert.data-table",
        vec![Value::from(d.clone())],
        json!({}),
    )
    .unwrap();
    let back = back[0].as_table().unwrap();
    assert_eq!(back.sheets.len(), 3);
    assert_eq!(back.sheets[0], t.sheets[0]);
    assert_eq!(back.sheets[1], t.sheets[1]);
}

#[test]
fn rows_become_a_typed_sheet() {
    let d = j(json!([
        {"id": 1, "v": 1, "flag": true, "name": "a", "mixed": 1, "nested": {"k": [1]}},
        {"id": 2, "v": 2.5, "flag": null, "extra": "e", "mixed": "x", "nested": [1, 2]},
        {"id": 3}
    ]));
    let (c, w) = ctx_warn();
    let out = run(
        &c,
        "data.convert.data-table",
        vec![Value::from(d)],
        json!({}),
    )
    .unwrap();
    let t = out[0].as_table().unwrap();
    let s = &t.sheets[0];
    let names: Vec<&str> = s.columns.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(
        names,
        ["id", "v", "flag", "name", "mixed", "nested", "extra"]
    );
    assert_eq!(s.columns[0].1, Column::Int(vec![Some(1), Some(2), Some(3)]));
    assert_eq!(
        s.columns[1].1,
        Column::Float(vec![Some(1.0), Some(2.5), None])
    );
    assert_eq!(s.columns[2].1, Column::Bool(vec![Some(true), None, None]));
    assert_eq!(
        s.columns[4].1,
        Column::Str(vec![Some("1".into()), Some("x".into()), None])
    );
    assert_eq!(
        s.columns[5].1,
        Column::Str(vec![Some("{\"k\":[1]}".into()), Some("[1,2]".into()), None])
    );
    assert!(
        w.0.lock()
            .unwrap()
            .contains(&"W-DATA-NESTED-CELLS".to_string())
    );
    // The step that can lose information says so to the planner.
    let tool = c.registry.get("data.convert.data-table").unwrap();
    assert!(tool.estimate(None).lossy);
}

#[test]
fn non_tabular_data_is_an_error() {
    for d in [
        json!(5),
        json!("x"),
        json!([1, 2]),
        json!([{"a": 1}, 2]),
        json!({"a": 1}),
        json!({"a": [{"x": 1}], "b": 2}),
    ] {
        let r = run(
            &ctx(),
            "data.convert.data-table",
            vec![Value::from(j(d.clone()))],
            json!({}),
        );
        let err = r.unwrap_err();
        assert_eq!(err.code, "E-DATA-NOT-TABULAR", "{d}");
        assert!(err.hint.is_some());
    }
}

#[test]
fn rows_inside_one_key_wrappers_make_a_table() {
    // What XML like <fruits><fruit>..</fruit>..</fruits> decodes to.
    let d =
        j(json!({"fruits": {"fruit": [{"name": "apple", "qty": 3}, {"name": "pear", "qty": 5}]}}));
    let out = run(
        &ctx(),
        "data.convert.data-table",
        vec![Value::from(d)],
        json!({}),
    )
    .unwrap();
    let Value::Table(t) = &out[0] else {
        panic!("not a table")
    };
    assert_eq!(t.sheets.len(), 1);
    assert_eq!(t.sheets[0].name, "fruit");
    assert_eq!(t.sheets[0].columns.len(), 2);
    // A wrapper around something that is not rows is still refused.
    for d in [
        json!({"a": {"b": 1}}),
        json!({"a": {"b": []}}),
        json!({"a": {"b": [1, 2]}}),
    ] {
        let r = run(
            &ctx(),
            "data.convert.data-table",
            vec![Value::from(j(d.clone()))],
            json!({}),
        );
        assert_eq!(r.unwrap_err().code, "E-DATA-NOT-TABULAR", "{d}");
    }
}

#[test]
fn planner_routes_json_to_csv_and_csv_to_yaml() {
    let c = ctx_with_csv();
    let json_in = blob(r#"[{"name": "a", "n": 1}, {"name": "b", "n": 2}]"#, JSON);
    let route =
        oxi_core::planner::plan(&c.registry, Kind::Format(JSON), Kind::Format(CSV)).unwrap();
    assert_eq!(
        route.steps,
        [
            "data.decode.json",
            "data.convert.data-table",
            "sheet.encode.csv"
        ]
    );
    let csv = c.to_format(json_in, CSV).unwrap();
    assert_eq!(
        std::str::from_utf8(&csv.data).unwrap(),
        "name,n\na,1\nb,2\n"
    );

    let yaml = c.to_format(Value::Bytes(csv), YAML).unwrap();
    let back = decode(std::str::from_utf8(&yaml.data).unwrap(), YAML).unwrap();
    assert_eq!(
        back,
        j(json!([{"name": "a", "n": 1}, {"name": "b", "n": 2}]))
    );
    let route =
        oxi_core::planner::plan(&c.registry, Kind::Format(CSV), Kind::Format(YAML)).unwrap();
    assert!(!route.lossy, "{route:?}");
    // And the Data IR is reachable from a table.
    assert!(
        c.convert(Value::from(Table::default()), Kind::Ir(IrKind::Data))
            .is_ok()
    );
    assert_eq!(
        c.convert(Value::from(Table::default()), Kind::Ir(IrKind::Data))
            .unwrap()
            .as_data()
            .unwrap(),
        &Data::Object(vec![])
    );
}
