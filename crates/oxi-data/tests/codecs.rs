//! Codec tests: round trips and tricky inputs for every format.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::{JSON, NDJSON, TOML, XML, YAML};
use oxi_core::ir::Data;
use serde_json::json;

// ---------------------------------------------------------------- JSON

#[test]
fn json_round_trip_keeps_order_and_number_types() {
    let text = r#"{"z": 1, "a": 1.0, "m": [1, 2.5, -0.0, 1e300, true, null, "s"], "b": {"y": {}, "x": []}}"#;
    let d = decode(text, JSON).unwrap();
    assert_eq!(keys(&d), ["z", "a", "m", "b"]);
    assert_eq!(get(&d, "z"), &Data::Int(1));
    assert_eq!(get(&d, "a"), &Data::Float(1.0));
    let out = encode(&d, JSON).unwrap();
    assert!(out.contains("\"a\": 1.0"), "{out}");
    assert!(out.contains("1e300"), "{out}");
    assert_eq!(decode(&out, JSON).unwrap(), d);
    // Compact and sorted.
    let compact = encode_with(&ctx(), &d, JSON, json!({"indent": 0, "sort_keys": true})).unwrap();
    assert!(
        compact.starts_with(r#"{"a":1.0,"b":{"x":[],"y":{}},"m":"#),
        "{compact}"
    );
}

#[test]
fn json_big_numbers_are_never_silently_rounded() {
    let text = r#"[12345678901234567890, -99999999999999999999999, 1e400, 3.14159265358979323846264338327950288, 0.10000000000000001, 9223372036854775807]"#;
    // Default: exact digits kept as strings, with a warning.
    let (c, w) = ctx_warn();
    let d = decode_with(&c, text.as_bytes(), JSON, json!({})).unwrap();
    let Data::Array(items) = &d else { panic!() };
    assert_eq!(items[0], Data::String("12345678901234567890".into()));
    assert_eq!(items[1], Data::String("-99999999999999999999999".into()));
    assert_eq!(items[2], Data::String("1e400".into()));
    assert_eq!(
        items[3],
        Data::String("3.14159265358979323846264338327950288".into())
    );
    // 17 significant digits fit a double: a float, not a string.
    assert_eq!(items[4], Data::Float(0.1));
    assert_eq!(items[5], Data::Int(i64::MAX));
    assert!(
        w.0.lock()
            .unwrap()
            .contains(&"W-DATA-BIG-NUMBER".to_string())
    );

    let d = decode_with(
        &ctx(),
        text.as_bytes(),
        JSON,
        json!({"big_numbers": "float"}),
    )
    .unwrap();
    let Data::Array(items) = &d else { panic!() };
    assert_eq!(items[0], Data::Float(12345678901234567890.0));

    let err = decode_with(
        &ctx(),
        text.as_bytes(),
        JSON,
        json!({"big_numbers": "error"}),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-DATA-BIG-NUMBER");
    assert_eq!(err.exit_code(), 4);
}

#[test]
fn json_duplicate_keys_follow_the_policy() {
    let text = br#"{"a": 1, "b": 2, "a": 3}"#;
    let (c, w) = ctx_warn();
    let d = decode_with(&c, text, JSON, json!({})).unwrap();
    assert_eq!(d, obj(&[("a", Data::Int(3)), ("b", Data::Int(2))]));
    assert_eq!(w.0.lock().unwrap().as_slice(), ["W-DATA-DUPLICATE-KEY"]);
    let d = decode_with(&ctx(), text, JSON, json!({"duplicate_keys": "first"})).unwrap();
    assert_eq!(get(&d, "a"), &Data::Int(1));
    let r = decode_with(&ctx(), text, JSON, json!({"duplicate_keys": "error"}));
    assert_eq!(code(r), "E-DATA-DUPLICATE-KEY");
}

#[test]
fn json_unusual_unicode() {
    let text = r#"{"emoji": "\ud83d\ude00 😀", "rtl": "שלום", "nul": "a\u0000b", "combining": "e\u0301", "lone": "x\ud800y", "\u2028": "sep"}"#;
    let (c, w) = ctx_warn();
    let d = decode_with(&c, text.as_bytes(), JSON, json!({})).unwrap();
    assert_eq!(get(&d, "emoji"), &Data::String("😀 😀".into()));
    assert_eq!(get(&d, "nul"), &Data::String("a\0b".into()));
    assert_eq!(get(&d, "lone"), &Data::String("x\u{FFFD}y".into()));
    assert!(
        w.0.lock()
            .unwrap()
            .contains(&"W-DATA-LONE-SURROGATE".to_string())
    );
    let out = encode(&d, JSON).unwrap();
    assert_eq!(decode(&out, JSON).unwrap(), d);
    let ascii = encode_with(&ctx(), &d, JSON, json!({"ascii": true})).unwrap();
    assert!(ascii.is_ascii());
    assert!(ascii.contains("\\ud83d\\ude00"));
    assert_eq!(decode(&ascii, JSON).unwrap(), d);
}

#[test]
fn json_malformed_inputs_are_errors() {
    for bad in [
        "",
        "   ",
        "{",
        "[1,]",
        "{\"a\" 1}",
        "{'a': 1}",
        "[1 2]",
        "01",
        "1.",
        "-",
        "\"abc",
        "\"\t\"",
        "[1] x",
        "tru",
        "{\"a\":1,}",
        "\"\\x\"",
        "NaN",
        "\"\\ud83d\\u00\"",
    ] {
        let err = decode(bad, JSON).unwrap_err();
        assert_eq!(err.code, "E-DATA-JSON-PARSE", "{bad:?}");
    }
    let err = decode_with(&ctx(), b"[\"\xff\"]", JSON, json!({})).unwrap_err();
    assert_eq!(err.code, "E-DATA-JSON-ENCODING");
    // A UTF-8 BOM is fine.
    assert_eq!(
        decode("\u{feff}[1]", JSON).unwrap(),
        Data::Array(vec![Data::Int(1)])
    );
}

#[test]
fn nesting_beyond_the_limit_is_rejected_without_overflow() {
    let n = 100_000;
    let cases: Vec<(oxi_core::FormatId, String)> = vec![
        (JSON, "[".repeat(n)),
        (JSON, "{\"a\":".repeat(n)),
        (NDJSON, "[".repeat(n)),
        (YAML, "[".repeat(n)),
        (YAML, "{a: ".repeat(n)),
        (TOML, format!("a = {}", "[".repeat(n))),
        (TOML, format!("a = {}", "{b = ".repeat(n))),
        (XML, "<a>".repeat(n)),
    ];
    for (fmt, text) in cases {
        let err = decode(&text, fmt).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-DEPTH", "{fmt}: {}", err.message);
        assert_eq!(err.exit_code(), 5);
    }
    // Within the limit is fine, and the limit is configurable.
    let ok = format!("{}{}", "[".repeat(64), "]".repeat(64));
    assert!(decode(&ok, JSON).is_ok());
    let deeper = format!("{}{}", "[".repeat(65), "]".repeat(65));
    assert_eq!(code(decode(&deeper, JSON)), "E-LIMIT-DEPTH");
    let mut c = ctx();
    c.limits.max_depth = 100;
    assert!(decode_with(&c, deeper.as_bytes(), JSON, json!({})).is_ok());
    // YAML block nesting too.
    let mut yaml = String::new();
    for i in 0..200 {
        yaml.push_str(&" ".repeat(i));
        yaml.push_str("a:\n");
    }
    assert_eq!(code(decode(&yaml, YAML)), "E-LIMIT-DEPTH");
}

// ---------------------------------------------------------------- NDJSON

#[test]
fn ndjson_round_trip_and_errors() {
    let text = "{\"a\":1}\r\n\n  \n[1,2.0]\n\"x\"\n";
    let d = decode(text, NDJSON).unwrap();
    assert_eq!(d, j(json!([{"a": 1}, [1, 2.0], "x"])));
    let out = encode(&d, NDJSON).unwrap();
    assert_eq!(out, "{\"a\":1}\n[1,2.0]\n\"x\"\n");
    assert_eq!(decode(&out, NDJSON).unwrap(), d);
    assert_eq!(decode("", NDJSON).unwrap(), Data::Array(vec![]));

    let err = decode("{\"a\":1}\n{bad}\n", NDJSON).unwrap_err();
    assert_eq!(err.code, "E-DATA-JSON-PARSE");
    assert!(err.message.starts_with("line 2:"), "{}", err.message);
    // A single value is one line, with a warning.
    let (c, warnings) = ctx_warn();
    let out = encode_with(&c, &j(json!({"a": 1})), NDJSON, json!({})).unwrap();
    assert_eq!(out, "{\"a\":1}\n");
    assert!(
        warnings
            .0
            .lock()
            .unwrap()
            .contains(&"W-DATA-NDJSON-SINGLE".to_string())
    );
    assert_eq!(decode(&out, NDJSON).unwrap(), j(json!([{"a": 1}])));
}

// ---------------------------------------------------------------- YAML

#[test]
fn yaml_anchors_aliases_and_merge_keys() {
    let text = "\
base: &base
  host: localhost
  port: 80
extra: &extra
  tls: true
  port: 1
dev:
  <<: [*base, *extra]
  port: 8080
copy: *base
";
    let d = decode(text, YAML).unwrap();
    let dev = get(&d, "dev");
    // Explicit keys win; earlier merge sources win over later ones.
    assert_eq!(get(dev, "port"), &Data::Int(8080));
    assert_eq!(get(dev, "host"), &Data::String("localhost".into()));
    assert_eq!(get(dev, "tls"), &Data::Bool(true));
    assert_eq!(keys(dev), ["port", "host", "tls"]);
    assert_eq!(get(&d, "copy"), get(&d, "base"));
}

#[test]
fn yaml_alias_bomb_is_rejected() {
    let mut text = String::from(
        "a: &a [\"lol\",\"lol\",\"lol\",\"lol\",\"lol\",\"lol\",\"lol\",\"lol\",\"lol\"]\n",
    );
    let names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    for w in names.windows(2) {
        let (prev, next) = (w[0], w[1]);
        text.push_str(&format!(
            "{next}: &{next} [*{prev},*{prev},*{prev},*{prev},*{prev},*{prev},*{prev},*{prev},*{prev}]\n"
        ));
    }
    let err = decode(&text, YAML).unwrap_err();
    assert_eq!(err.code, "E-LIMIT-RATIO", "{}", err.message);
    assert_eq!(err.exit_code(), 5);
}

#[test]
fn yaml_types_tags_keys_and_documents() {
    let text = "\
int: 42
float: 4.0
exp: 1e3
big: 123456789012345678901234567890
huge_neg: -170141183460469231731687303715884105728
str_num: \"42\"
nul: ~
bools: [true, false]
nan: .nan
date: 2024-01-31
tagged: !custom {x: 1}
1: one
? [a, b]
: complex
";
    let (c, w) = ctx_warn();
    let d = decode_with(&c, text.as_bytes(), YAML, json!({})).unwrap();
    assert_eq!(get(&d, "int"), &Data::Int(42));
    assert_eq!(get(&d, "float"), &Data::Float(4.0));
    assert_eq!(get(&d, "exp"), &Data::Float(1000.0));
    assert_eq!(
        get(&d, "big"),
        &Data::String("123456789012345678901234567890".into())
    );
    assert_eq!(get(&d, "str_num"), &Data::String("42".into()));
    assert_eq!(get(&d, "nul"), &Data::Null);
    assert!(matches!(get(&d, "nan"), Data::Float(f) if f.is_nan()));
    assert_eq!(get(&d, "date"), &Data::String("2024-01-31".into()));
    assert_eq!(get(&d, "tagged"), &j(json!({"x": 1})));
    assert_eq!(get(&d, "1"), &Data::String("one".into()));
    assert_eq!(get(&d, "[\"a\",\"b\"]"), &Data::String("complex".into()));
    let w = w.0.lock().unwrap();
    for code in ["W-DATA-BIG-NUMBER", "W-DATA-YAML-TAG", "W-DATA-YAML-KEY"] {
        assert!(w.contains(&code.to_string()), "{code}: {w:?}");
    }
    drop(w);

    let (c, w) = ctx_warn();
    let docs = decode_with(&c, b"a: 1\n---\nb: 2\n", YAML, json!({})).unwrap();
    assert_eq!(docs, j(json!([{"a": 1}, {"b": 2}])));
    assert!(
        w.0.lock()
            .unwrap()
            .contains(&"W-DATA-YAML-MULTIDOC".to_string())
    );
    assert_eq!(decode("", YAML).unwrap(), Data::Null);
}

#[test]
fn yaml_round_trip_and_malformed() {
    let d = j(
        json!({"z": "true", "a": [1, 2.0, "3", null, {"k": "line\nbreak"}], "e": {}, "s": "yes"}),
    );
    let out = encode(&d, YAML).unwrap();
    assert_eq!(decode(&out, YAML).unwrap(), d, "{out}");
    let nan = obj(&[("n", Data::Float(f64::INFINITY))]);
    let out = encode(&nan, YAML).unwrap();
    assert_eq!(decode(&out, YAML).unwrap(), nan);
    for bad in [
        "a: [1, 2",
        "a: b: c",
        "key: \"unterminated",
        "- a\nb: 1",
        "*unknown",
    ] {
        let err = decode(bad, YAML).unwrap_err();
        assert_eq!(err.code, "E-DATA-YAML-PARSE", "{bad:?}: {}", err.message);
    }
    let r = decode_with(
        &ctx(),
        b"a: 1\na: 2\n",
        YAML,
        json!({"duplicate_keys": "error"}),
    );
    assert_eq!(code(r), "E-DATA-DUPLICATE-KEY");
}

// ---------------------------------------------------------------- TOML

#[test]
fn toml_decode_types_and_datetimes() {
    let text = r#"
title = "x"
n = 1
f = 1.0
inf = inf
when = 1979-05-27T07:32:00Z
day = 1979-05-27
[owner]
name = "Tom"
[[items]]
id = 1
[[items]]
id = 2
"#;
    let d = decode(text, TOML).unwrap();
    assert_eq!(
        keys(&d),
        ["title", "n", "f", "inf", "when", "day", "owner", "items"]
    );
    assert_eq!(get(&d, "f"), &Data::Float(1.0));
    assert_eq!(
        get(&d, "when"),
        &Data::String("1979-05-27T07:32:00Z".into())
    );
    assert_eq!(get(&d, "day"), &Data::String("1979-05-27".into()));
    assert_eq!(get(&d, "items"), &j(json!([{"id": 1}, {"id": 2}])));
}

#[test]
fn toml_encode_keeps_key_order_and_round_trips() {
    // A table before a plain value must be written inline to keep the order.
    let d = j(json!({
        "name": "app",
        "server": {"host": "h", "port": 8080},
        "debug": false,
        "ratio": 0.5,
        "tags": ["a", "b"],
        "db": {"main": {"url": "x", "pool": {"max": 5}}},
        "users": [{"n": 1}, {"n": 2.0}]
    }));
    let out = encode(&d, TOML).unwrap();
    let back = decode(&out, TOML).unwrap();
    assert_eq!(back, d, "{out}");
    assert!(out.contains("[[users]]"), "{out}");
    let sorted = encode_with(&ctx(), &d, TOML, json!({"sort_keys": true})).unwrap();
    assert_eq!(keys(&decode(&sorted, TOML).unwrap())[0], "db");
}

#[test]
fn toml_wraps_a_root_that_is_not_a_table() {
    let (c, warnings) = ctx_warn();
    let rows = j(json!([{"name": "apple", "qty": 3}, {"name": "pear", "qty": 5}]));
    assert_eq!(code(encode(&rows, TOML)), "E-DATA-TOML-ROOT");
    let out = encode_with(&c, &rows, TOML, json!({"wrap_key": "rows"})).unwrap();
    assert!(out.contains("[[rows]]"), "{out}");
    assert_eq!(decode(&out, TOML).unwrap(), j(json!({"rows": rows_json()})));
    assert!(
        warnings
            .0
            .lock()
            .unwrap()
            .contains(&"W-DATA-TOML-WRAPPED".to_string())
    );
    let out = encode_with(&ctx(), &j(json!(42)), TOML, json!({"wrap_key": "rows"})).unwrap();
    assert_eq!(decode(&out, TOML).unwrap(), j(json!({"rows": 42})));
}

fn rows_json() -> serde_json::Value {
    json!([{"name": "apple", "qty": 3}, {"name": "pear", "qty": 5}])
}

#[test]
fn toml_rejects_what_it_cannot_hold() {
    let e = encode(&j(json!([1, 2])), TOML).unwrap_err();
    assert_eq!(e.code, "E-DATA-TOML-ROOT");
    assert!(e.hint.as_deref().unwrap_or("").contains("wrap_key"));
    let e = encode(&j(json!({"a": {"b": [1, null]}})), TOML).unwrap_err();
    assert_eq!(e.code, "E-DATA-TOML-NULL");
    assert!(e.message.contains("/a/b/1"), "{}", e.message);
    for bad in ["a = ", "a = 1\na = 2", "[a\nb=1", "a = \"x", "= 1"] {
        assert_eq!(code(decode(bad, TOML)), "E-DATA-TOML-PARSE", "{bad:?}");
    }
}

// ---------------------------------------------------------------- XML

#[test]
fn xml_mapping_attributes_text_repeats_cdata_namespaces() {
    let text = r#"<?xml version="1.0"?>
<!-- comment -->
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" id="7">
  <soap:Body>
    <item n="1">first</item>
    <item n="2"><![CDATA[<raw> & stuff]]></item>
    <empty/>
    <note>a &amp; b &#x263A; &lt;</note>
  </soap:Body>
</soap:Envelope>"#;
    let d = decode(text, XML).unwrap();
    let env = get(&d, "soap:Envelope");
    assert_eq!(keys(env), ["@xmlns:soap", "@id", "soap:Body"]);
    let body = get(env, "soap:Body");
    assert_eq!(
        get(body, "item"),
        &j(json!([{"@n": "1", "#text": "first"}, {"@n": "2", "#text": "<raw> & stuff"}]))
    );
    assert_eq!(get(body, "empty"), &Data::Null);
    assert_eq!(get(body, "note"), &Data::String("a & b ☺ <".into()));
    // Reversible: XML -> Data -> XML -> Data.
    let out = encode(&d, XML).unwrap();
    assert_eq!(decode(&out, XML).unwrap(), d, "{out}");
}

#[test]
fn xml_external_entity_is_never_read() {
    let text = r#"<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<foo>&xxe;</foo>"#;
    let err = decode(text, XML).unwrap_err();
    assert_eq!(err.code, "E-DATA-XML-ENTITY");
    assert!(!err.message.contains("root:"), "{}", err.message);
    // In an attribute too.
    let text = r#"<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]><foo a="&xxe;"/>"#;
    assert_eq!(code(decode(text, XML)), "E-DATA-XML-ENTITY");
}

#[test]
fn xml_entity_expansion_bomb_is_rejected() {
    let text = r#"<?xml version="1.0"?>
<!DOCTYPE lolz [
 <!ENTITY lol "lol">
 <!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
 <!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">
 <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
 <!ENTITY lol9 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">
]>
<lolz>&lol9;</lolz>"#;
    let err = decode(text, XML).unwrap_err();
    assert_eq!(err.code, "E-DATA-XML-ENTITY");
}

#[test]
fn xml_encode_wraps_and_names() {
    let d =
        j(json!({"a": 1, "b": [true, null], "c d": {"@x": 2.5, "#text": "t"}, "n": [[1, 2], []]}));
    let (c, w) = ctx_warn();
    let out = encode_with(&c, &d, XML, json!({"indent": 0})).unwrap();
    assert_eq!(
        out,
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<root><a>1</a><b>true</b><b/><c_d x=\"2.5\">t</c_d><n><item>1</item><item>2</item></n><n/></root>"
    );
    assert!(w.0.lock().unwrap().contains(&"W-DATA-XML-NAME".to_string()));
    let arr = encode_with(
        &ctx(),
        &j(json!([1, {"k": "v"}])),
        XML,
        json!({"indent": 0, "root": "list"}),
    )
    .unwrap();
    assert!(
        arr.ends_with("<list><item>1</item><item><k>v</k></item></list>"),
        "{arr}"
    );
    let e = encode(&j(json!({"r": {"@a": [1]}})), XML).unwrap_err();
    assert_eq!(e.code, "E-DATA-XML-ATTRIBUTE");
    // Text with markup characters and line breaks survives.
    let tricky = j(json!({"r": {"@a": "x\"y\n<&", "#text": "1 < 2 & \r\n"}}));
    assert_eq!(decode(&encode(&tricky, XML).unwrap(), XML).unwrap(), tricky);
}

#[test]
fn xml_malformed_inputs_are_errors() {
    for bad in [
        "",
        "<a>",
        "<a></b>",
        "</a>",
        "<a/><b/>",
        "text",
        "<a x='1' x='2'/>",
        "<a>&#xD800;</a>",
        "<a b=c/>",
    ] {
        let err = decode(bad, XML).unwrap_err();
        assert!(err.code.starts_with("E-DATA-XML"), "{bad:?}: {}", err.code);
    }
    let r = decode_with(&ctx(), b"<a>\xff</a>", XML, json!({}));
    assert_eq!(code(r), "E-DATA-XML-ENCODING");
}

// ---------------------------------------------------------------- cross-format

#[test]
fn order_and_types_survive_json_yaml_toml_json() {
    let c = ctx();
    let text = r#"{"zeta": 1, "alpha": 2.0, "mid": {"b": true, "a": "1", "list": [3, 4.5, "x"]}, "arr": [{"k": 1}, {"k": 2}], "last": "end"}"#;
    let start = Data::from(serde_json::from_str::<serde_json::Value>(text).unwrap());
    let blob = blob(text, JSON);
    let yaml = c.to_format(blob, YAML).unwrap();
    let toml = c.to_format(Value::Bytes(yaml), TOML).unwrap();
    let json = c.to_format(Value::Bytes(toml), JSON).unwrap();
    let end = decode(std::str::from_utf8(&json.data).unwrap(), JSON).unwrap();
    assert_eq!(end, start);
    assert_eq!(keys(&end), ["zeta", "alpha", "mid", "arr", "last"]);
}

use oxi_core::Value;

#[test]
fn every_format_round_trips_through_data() {
    let d = j(json!({"doc": {"title": "t", "n": 3, "items": ["a", "b"]}}));
    for fmt in [JSON, YAML, TOML] {
        let text = encode(&d, fmt).unwrap();
        assert_eq!(decode(&text, fmt).unwrap(), d, "{fmt}: {text}");
    }
    // XML keeps structure but not types.
    let text = encode(&d, XML).unwrap();
    assert_eq!(
        decode(&text, XML).unwrap(),
        j(json!({"doc": {"title": "t", "n": "3", "items": ["a", "b"]}}))
    );
    let nd = j(json!([{"a": 1}, {"a": 2}]));
    assert_eq!(decode(&encode(&nd, NDJSON).unwrap(), NDJSON).unwrap(), nd);
}

// ---------------------------------------------------------------- registration

#[test]
fn register_codecs_leaves_the_user_tools_out() {
    let mut reg = oxi_core::Registry::new();
    oxi_data::register_codecs(&mut reg);
    let ids: Vec<&str> = reg.tools().map(|t| t.id()).collect();
    assert!(ids.contains(&"data.decode.json"), "{ids:?}");
    assert!(ids.contains(&"data.encode.yaml"), "{ids:?}");
    assert!(
        ids.iter().any(|i| i.starts_with("data.convert.")),
        "bridges missing: {ids:?}"
    );
    assert!(!ids.contains(&"data.validate"), "{ids:?}");
    assert!(!ids.contains(&"data.query"), "{ids:?}");
    let mut full = oxi_core::Registry::new();
    oxi_data::register(&mut full);
    assert!(full.tools().any(|t| t.id() == "data.validate"));
    assert!(full.tools().count() > reg.tools().count());
}
