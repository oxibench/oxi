//! User tool tests: format, minify, validate, query, diff, merge, sort-keys, and the prober.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{JSON, NDJSON, TOML, TXT, XML, YAML};
use oxi_core::ir::Data;
use oxi_core::probe::{Detection, ProbeReport};
use oxi_core::{Blob, Value};
use serde_json::json;

fn text_of(v: &Value) -> String {
    String::from_utf8(v.as_blob().unwrap().data.to_vec()).unwrap()
}

fn data(text: &str) -> Value {
    Value::from(j(serde_json::from_str(text).unwrap()))
}

// ---------------------------------------------------------------- format / minify

#[test]
fn format_pretty_prints_in_the_same_format() {
    let c = ctx();
    let input = Value::Bytes(Blob::new(&br#"{"b":1,"a":[1,2.0]}"#[..], JSON).named("x.json"));
    let out = run(&c, "data.format", vec![input], json!({"indent": 4})).unwrap();
    let blob = out[0].as_blob().unwrap();
    assert_eq!(blob.format, Some(JSON));
    assert_eq!(blob.name.as_deref(), Some("x.json"));
    assert_eq!(
        text_of(&out[0]),
        "{\n    \"b\": 1,\n    \"a\": [\n        1,\n        2.0\n    ]\n}\n"
    );

    let out = run(
        &c,
        "data.format",
        vec![blob_v("b: 1\na: {x: [1, 2]}\n", YAML)],
        json!({"sort_keys": true}),
    )
    .unwrap();
    assert_eq!(text_of(&out[0]), "a:\n  x:\n  - 1\n  - 2\nb: 1\n");

    let out = run(
        &c,
        "data.format",
        vec![blob_v("<r><a x='1'>t</a></r>", XML)],
        json!({}),
    )
    .unwrap();
    assert!(
        text_of(&out[0]).contains("<r>\n  <a x=\"1\">t</a>\n</r>"),
        "{}",
        text_of(&out[0])
    );
}

fn blob_v(text: &str, fmt: oxi_core::FormatId) -> Value {
    blob(text, fmt)
}

#[test]
fn format_rejects_malformed_and_foreign_input() {
    let c = ctx();
    assert_eq!(
        code(run(
            &c,
            "data.format",
            vec![blob_v("{\"a\":", JSON)],
            json!({})
        )),
        "E-DATA-JSON-PARSE"
    );
    assert_eq!(
        code(run(
            &c,
            "data.format",
            vec![blob_v("hello", TXT)],
            json!({})
        )),
        "E-DATA-FORMAT"
    );
    assert_eq!(
        code(run(
            &c,
            "data.format",
            vec![blob_v("{}", JSON)],
            json!({"indent": 0})
        )),
        "E-OPT-RANGE"
    );
}

#[test]
fn minify_removes_whitespace() {
    let c = ctx();
    let out = run(
        &c,
        "data.minify",
        vec![blob_v("{\n  \"a\" : [ 1 , 2 ]\n}\n", JSON)],
        json!({}),
    )
    .unwrap();
    assert_eq!(text_of(&out[0]), "{\"a\":[1,2]}");
    let out = run(
        &c,
        "data.minify",
        vec![blob_v("a:\n  - 1\n  - x\n", YAML)],
        json!({}),
    )
    .unwrap();
    assert_eq!(text_of(&out[0]), "{\"a\":[1,\"x\"]}\n");
    assert_eq!(
        decode(&text_of(&out[0]), YAML).unwrap(),
        j(json!({"a": [1, "x"]}))
    );
    let out = run(
        &c,
        "data.minify",
        vec![blob_v("<r>\n  <a>1</a>\n</r>\n", XML)],
        json!({}),
    )
    .unwrap();
    assert!(text_of(&out[0]).ends_with("<r><a>1</a></r>"));
    let out = run(
        &c,
        "data.minify",
        vec![blob_v("# c\na = 1\n\n[t]\nb = 2\n", TOML)],
        json!({}),
    )
    .unwrap();
    assert!(!text_of(&out[0]).contains('#'));
    assert_eq!(
        code(run(
            &c,
            "data.minify",
            vec![blob_v("a: [", YAML)],
            json!({})
        )),
        "E-DATA-YAML-PARSE"
    );
}

// ---------------------------------------------------------------- validate

const SCHEMA: &str = r#"{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "name": {"type": "string"},
    "age": {"type": "integer", "minimum": 0},
    "tags": {"type": "array", "items": {"type": "string"}, "prefixItems": [{"const": "first"}]}
  },
  "required": ["name", "age"],
  "unevaluatedProperties": false
}"#;

#[test]
fn validate_reports_every_violation_with_paths() {
    let c = ctx();
    let bad = data(r#"{"age": -1, "tags": ["x", 2], "extra": true}"#);
    let out = run(&c, "data.validate", vec![bad], json!({"schema": SCHEMA})).unwrap();
    let report = out[0].as_data().unwrap();
    assert_eq!(get(report, "valid"), &Data::Bool(false));
    let Data::Array(errors) = get(report, "errors") else {
        panic!()
    };
    let paths: Vec<String> = errors
        .iter()
        .map(|e| match get(e, "instance_path") {
            Data::String(s) => s.clone(),
            _ => panic!(),
        })
        .collect();
    for want in ["", "/age", "/tags/0", "/tags/1"] {
        assert!(
            paths.iter().any(|p| p == want),
            "missing {want:?} in {paths:?}"
        );
    }
    assert!(errors.len() >= 5, "{errors:?}");
    assert_eq!(get(report, "error_count"), &Data::Int(errors.len() as i64));
}

#[test]
fn validate_with_schema_as_second_input_and_strict() {
    let c = ctx();
    let good = data(r#"{"name": "a", "age": 3, "tags": ["first", "b"]}"#);
    let schema = data(SCHEMA);
    let out = run(
        &c,
        "data.validate",
        vec![good.clone(), schema.clone()],
        json!({}),
    )
    .unwrap();
    assert_eq!(out.len(), 1);
    assert_eq!(get(out[0].as_data().unwrap(), "valid"), &Data::Bool(true));

    let bad = data(r#"{"name": 1, "age": 3}"#);
    let err = run(
        &c,
        "data.validate",
        vec![bad.clone(), schema.clone()],
        json!({"strict": true}),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-DATA-SCHEMA-INVALID");
    assert_eq!(err.exit_code(), 4);
    assert!(err.message.contains("/name"), "{}", err.message);
    // Without strict the run succeeds and reports.
    assert!(run(&c, "data.validate", vec![bad, schema], json!({})).is_ok());
    // A YAML schema in the option works too.
    let out = run(
        &c,
        "data.validate",
        vec![good],
        json!({"schema": "type: object\nrequired: [zzz]\n"}),
    )
    .unwrap();
    assert_eq!(get(out[0].as_data().unwrap(), "valid"), &Data::Bool(false));
}

#[test]
fn validate_rejects_bad_schemas_and_never_fetches() {
    let c = ctx();
    let doc = data("{}");
    assert_eq!(
        code(run(&c, "data.validate", vec![doc.clone()], json!({}))),
        "E-DATA-SCHEMA-MISSING"
    );
    assert_eq!(
        code(run(
            &c,
            "data.validate",
            vec![doc.clone()],
            json!({"schema": "{\"type\": 12}"})
        )),
        "E-DATA-SCHEMA-BAD"
    );
    assert_eq!(
        code(run(
            &c,
            "data.validate",
            vec![doc.clone()],
            json!({"schema": "{: ["})
        )),
        "E-DATA-SCHEMA-PARSE"
    );
    let remote = r#"{"$ref": "https://example.com/schema.json"}"#;
    assert_eq!(
        code(run(
            &c,
            "data.validate",
            vec![doc.clone()],
            json!({"schema": remote})
        )),
        "E-DATA-SCHEMA-BAD"
    );
    let file = r#"{"$ref": "file:///etc/passwd"}"#;
    assert_eq!(
        code(run(&c, "data.validate", vec![doc], json!({"schema": file}))),
        "E-DATA-SCHEMA-BAD"
    );
}

// ---------------------------------------------------------------- query

const STORE: &str = r#"{"store": {"book": [
  {"title": "A", "price": 8.95, "tags": ["x"]},
  {"title": "B", "price": 12.99},
  {"title": "C", "price": 8, "isbn": "0-553"}
], "bicycle": {"price": 19.95}}}"#;

#[test]
fn query_selects_with_jsonpath() {
    let c = ctx();
    let out = run(
        &c,
        "data.query",
        vec![data(STORE)],
        json!({"path": "$.store.book[?@.price < 10].title"}),
    )
    .unwrap();
    assert_eq!(out[0].as_data().unwrap(), &j(json!(["A", "C"])));
    let out = run(
        &c,
        "data.query",
        vec![data(STORE)],
        json!({"path": "$..price"}),
    )
    .unwrap();
    assert_eq!(
        out[0].as_data().unwrap(),
        &j(json!([8.95, 12.99, 8, 19.95]))
    );
    let out = run(
        &c,
        "data.query",
        vec![data(STORE)],
        json!({"path": "$.store.book[-1:]", "with_paths": true}),
    )
    .unwrap();
    assert_eq!(
        out[0].as_data().unwrap(),
        &j(
            json!([{"path": "$['store']['book'][2]", "value": {"title": "C", "price": 8, "isbn": "0-553"}}])
        )
    );
    let out = run(
        &c,
        "data.query",
        vec![data(STORE)],
        json!({"path": "$.store.book[?length(@.tags) == 1].title", "first": true}),
    )
    .unwrap();
    assert_eq!(out[0].as_data().unwrap(), &j(json!("A")));
    let out = run(
        &c,
        "data.query",
        vec![data(STORE)],
        json!({"path": "$.nothing", "first": true}),
    )
    .unwrap();
    assert_eq!(out[0].as_data().unwrap(), &Data::Null);
}

#[test]
fn query_rejects_bad_expressions() {
    let c = ctx();
    for bad in ["store.book", "$[", "$.a[?@.b <]", "$..[", "$.a[1:2:0:1]"] {
        assert_eq!(
            code(run(
                &c,
                "data.query",
                vec![data("{}")],
                json!({"path": bad})
            )),
            "E-DATA-QUERY-PARSE",
            "{bad}"
        );
    }
    let deep = format!("$[?{}@.a{}]", "(".repeat(10_000), ")".repeat(10_000));
    assert_eq!(
        code(run(
            &c,
            "data.query",
            vec![data("{}")],
            json!({"path": deep})
        )),
        "E-DATA-QUERY-PARSE"
    );
    let nested = format!("$[?{}@.a{}]", "(".repeat(100), ")".repeat(100));
    assert_eq!(
        code(run(
            &c,
            "data.query",
            vec![data("{}")],
            json!({"path": nested})
        )),
        "E-LIMIT-DEPTH"
    );
    assert_eq!(
        code(run(&c, "data.query", vec![data("{}")], json!({}))),
        "E-OPT-REQUIRED"
    );
}

// ---------------------------------------------------------------- diff

#[test]
fn diff_reports_structural_changes() {
    let c = ctx();
    let a = data(r#"{"a": 1, "b": [1, 2, 3], "c": {"x": true}, "same": "s", "f": 1}"#);
    let b = data(r#"{"a": 2, "b": [1, 5], "c": {"y": null}, "same": "s", "f": 1.0, "new": []}"#);
    let out = run(&c, "data.diff", vec![a, b], json!({})).unwrap();
    let r = out[0].as_data().unwrap();
    assert_eq!(get(r, "equal"), &Data::Bool(false));
    assert_eq!(
        get(r, "summary"),
        &j(json!({"added": 2, "removed": 2, "changed": 3}))
    );
    let Data::Array(changes) = get(r, "changes") else {
        panic!()
    };
    assert_eq!(
        changes[0],
        j(json!({"op": "replace", "path": "/a", "old": 1, "new": 2}))
    );
    // Int and float differ.
    assert!(
        changes
            .iter()
            .any(|ch| get(ch, "path") == &Data::String("/f".into()))
    );
    let same = run(
        &c,
        "data.diff",
        vec![data("[1, {\"k\": 2}]"), data("[1, {\"k\": 2}]")],
        json!({}),
    )
    .unwrap();
    assert_eq!(get(same[0].as_data().unwrap(), "equal"), &Data::Bool(true));
}

#[test]
fn diff_produces_an_applicable_json_patch() {
    let c = ctx();
    let a = data(r#"{"list": [1, 2, 3, 4], "k~/": 1, "gone": 0}"#);
    let b = data(r#"{"list": [9, 2], "k~/": 2, "added": {"z": 1}}"#);
    let out = run(&c, "data.diff", vec![a, b], json!({"output": "patch"})).unwrap();
    assert_eq!(
        out[0].as_data().unwrap(),
        &j(json!([
            {"op": "replace", "path": "/list/0", "value": 9},
            {"op": "remove", "path": "/list/3"},
            {"op": "remove", "path": "/list/2"},
            {"op": "replace", "path": "/k~0~1", "value": 2},
            {"op": "remove", "path": "/gone"},
            {"op": "add", "path": "/added", "value": {"z": 1}}
        ]))
    );
}

#[test]
fn diff_needs_exactly_two_inputs() {
    let c = ctx();
    assert_eq!(
        code(run(&c, "data.diff", vec![data("1")], json!({}))),
        "E-DATA-DIFF-INPUTS"
    );
    assert_eq!(
        code(run(
            &c,
            "data.diff",
            vec![data("1"), data("2"), data("3")],
            json!({})
        )),
        "E-DATA-DIFF-INPUTS"
    );
    assert_eq!(
        code(run(
            &c,
            "data.diff",
            vec![data("1"), data("2")],
            json!({"output": "html"})
        )),
        "E-OPT-CHOICE"
    );
    // Malformed input never reaches the tool.
    assert_eq!(
        code(run(
            &c,
            "data.diff",
            vec![blob_v("{", JSON), data("1")],
            json!({})
        )),
        "E-DATA-JSON-PARSE"
    );
}

// ---------------------------------------------------------------- merge

#[test]
fn merge_deep_merges_left_to_right() {
    let c = ctx();
    let a = data(r#"{"a": 1, "o": {"x": 1, "l": [1, 2]}, "keep": true}"#);
    let b = data(r#"{"o": {"y": 2, "l": [3]}, "a": {"now": "object"}}"#);
    let out = run(&c, "data.merge", vec![a.clone(), b.clone()], json!({})).unwrap();
    assert_eq!(
        out[0].as_data().unwrap(),
        &j(json!({"a": {"now": "object"}, "o": {"x": 1, "l": [3], "y": 2}, "keep": true}))
    );
    let three = run(
        &c,
        "data.merge",
        vec![a, b, data(r#"{"keep": null}"#)],
        json!({}),
    )
    .unwrap();
    assert_eq!(get(three[0].as_data().unwrap(), "keep"), &Data::Null);
}

#[test]
fn merge_array_strategies() {
    let c = ctx();
    let a = data(r#"{"l": [1, {"k": 1}, 3]}"#);
    let b = data(r#"{"l": [1, {"j": 2}]}"#);
    let m = |s: &str| {
        let out = run(
            &c,
            "data.merge",
            vec![a.clone(), b.clone()],
            json!({"arrays": s}),
        )
        .unwrap();
        get(out[0].as_data().unwrap(), "l").clone()
    };
    assert_eq!(m("replace"), j(json!([1, {"j": 2}])));
    assert_eq!(m("concat"), j(json!([1, {"k": 1}, 3, 1, {"j": 2}])));
    assert_eq!(m("union"), j(json!([1, {"k": 1}, 3, {"j": 2}])));
    assert_eq!(m("merge"), j(json!([1, {"k": 1, "j": 2}, 3])));
}

#[test]
fn merge_rejects_bad_input() {
    let c = ctx();
    assert_eq!(
        code(run(
            &c,
            "data.merge",
            vec![data("{}")],
            json!({"arrays": "zip"})
        )),
        "E-OPT-CHOICE"
    );
    assert_eq!(
        code(run(&c, "data.merge", vec![], json!({}))),
        "E-DATA-MERGE-INPUTS"
    );
    assert_eq!(
        code(run(
            &c,
            "data.merge",
            vec![data("{}"), blob_v("a: [", YAML)],
            json!({})
        )),
        "E-DATA-YAML-PARSE"
    );
    // Merging different formats works through the planner.
    let out = run(
        &c,
        "data.merge",
        vec![
            blob_v("a = 1", TOML),
            blob_v("b: 2", YAML),
            blob_v("<c>3</c>", XML),
        ],
        json!({}),
    )
    .unwrap();
    assert_eq!(
        out[0].as_data().unwrap(),
        &j(json!({"a": 1, "b": 2, "c": "3"}))
    );
}

// ---------------------------------------------------------------- sort-keys

#[test]
fn sort_keys_sorts_recursively_or_shallowly() {
    let c = ctx();
    let d = data(r#"{"b": {"z": 1, "a": 2}, "a": [{"y": 1, "x": 2}], "B": 0, "é": 1}"#);
    let out = run(&c, "data.sort-keys", vec![d.clone()], json!({})).unwrap();
    let r = out[0].as_data().unwrap();
    assert_eq!(keys(r), ["B", "a", "b", "é"]);
    assert_eq!(keys(get(r, "b")), ["a", "z"]);
    let out = run(&c, "data.sort-keys", vec![d], json!({"shallow": true})).unwrap();
    assert_eq!(keys(get(out[0].as_data().unwrap(), "b")), ["z", "a"]);
}

#[test]
fn sort_keys_handles_scalars_and_malformed() {
    let c = ctx();
    let out = run(&c, "data.sort-keys", vec![data("[3, 1]")], json!({})).unwrap();
    assert_eq!(out[0].as_data().unwrap(), &j(json!([3, 1])));
    assert_eq!(
        code(run(
            &c,
            "data.sort-keys",
            vec![blob_v("{\"a\" 1}", JSON)],
            json!({})
        )),
        "E-DATA-JSON-PARSE"
    );
    // Depth is checked on values that did not come from a decoder.
    let mut deep = Data::Int(1);
    for _ in 0..100 {
        deep = Data::Array(vec![deep]);
    }
    assert_eq!(
        code(run(
            &c,
            "data.sort-keys",
            vec![Value::from(deep)],
            json!({})
        )),
        "E-LIMIT-DEPTH"
    );
}

// ---------------------------------------------------------------- probe

fn probe(text: &str, fmt: oxi_core::FormatId) -> oxi_core::Result<ProbeReport> {
    let c = ctx();
    let blob = Blob::new(text.as_bytes().to_vec(), fmt);
    let mut report = ProbeReport::new(
        Detection {
            format: fmt,
            confidence: 1.0,
            ext_mismatch: false,
        },
        blob.data.len() as u64,
    );
    c.registry
        .prober_for(fmt)
        .unwrap()
        .probe(&c, &blob, &mut report)?;
    Ok(report)
}

#[test]
fn probe_reports_shape() {
    let r = probe(r#"{"a": [1, {"b": 2}], "c": 3}"#, JSON).unwrap();
    assert_eq!(
        r.details["data"],
        json!({"root_type": "object", "count": 2, "max_depth": 3})
    );
    let r = probe("{}\n[1]\n", NDJSON).unwrap();
    assert_eq!(r.details["data"]["count"], 2);
    let r = probe("- 1\n- 2\n- 3\n", YAML).unwrap();
    assert_eq!(
        r.details["data"],
        json!({"root_type": "array", "count": 3, "max_depth": 1})
    );
    let r = probe("a = 1\n[t]\nb = 2\n", TOML).unwrap();
    assert_eq!(r.details["data"]["count"], 2);
    let r = probe("<r><a/><b><c/></b></r>", XML).unwrap();
    assert_eq!(r.details["data"]["root_element"], "r");
    assert_eq!(r.details["data"]["max_depth"], 3);
    assert!(r.flags.is_empty());
}

#[test]
fn probe_flags_external_references() {
    let xxe = r#"<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]><foo>&xxe;</foo>"#;
    let r = probe(xxe, XML).unwrap();
    assert_eq!(r.flags, ["external-refs"]);
    assert_eq!(r.details["data"]["dtd"], true);
    assert_eq!(r.details["data"]["entity_declarations"], 1);
    let ext = r#"<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><html/>"#;
    assert_eq!(probe(ext, XML).unwrap().flags, ["external-refs"]);
    let xi =
        r#"<doc xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="secret.xml"/></doc>"#;
    assert_eq!(probe(xi, XML).unwrap().flags, ["external-refs"]);
    let internal = r#"<!DOCTYPE a [ <!ENTITY x "y"> ]><a/>"#;
    assert!(probe(internal, XML).unwrap().flags.is_empty());
}

#[test]
fn probe_fails_on_corrupt_files() {
    assert_eq!(code(probe("{", JSON)), "E-DATA-JSON-PARSE");
    assert_eq!(code(probe("<a><b></a>", XML)), "E-DATA-XML-PARSE");
    assert_eq!(code(probe(&"<a>".repeat(1000), XML)), "E-LIMIT-DEPTH");
}
