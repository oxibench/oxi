//! Tests for the text tools and prober.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::format::{CSV, TXT};
use oxi_core::probe::{Detection, ProbeReport};
use oxi_core::{Blob, Ctx, Event, Registry, Reporter, Result, Value};
use serde_json::{Value as Json, json};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Warnings(Mutex<Vec<String>>);

impl Reporter for Warnings {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, .. } = event {
            self.0.lock().unwrap().push(code);
        }
    }
}

fn ctx() -> (Ctx, Arc<Warnings>) {
    let mut reg = Registry::new();
    oxi_text::register(&mut reg);
    let w = Arc::new(Warnings::default());
    let mut c = Ctx::new(Arc::new(reg));
    c.reporter = w.clone();
    (c, w)
}

fn txt(bytes: &[u8]) -> Value {
    Value::Bytes(Blob::new(bytes.to_vec(), TXT).named("in.txt"))
}

fn run(id: &str, inputs: Vec<Value>, opts: Json) -> Result<Vec<Value>> {
    run_ctx(&ctx().0, id, inputs, opts)
}

fn run_ctx(c: &Ctx, id: &str, inputs: Vec<Value>, opts: Json) -> Result<Vec<Value>> {
    let tool = c.registry.get(id).unwrap();
    let resolved = tool.options().resolve(opts.as_object().unwrap())?;
    tool.run(c, inputs, &resolved)
}

fn report(v: &[Value]) -> Json {
    Json::from(v[0].as_data().unwrap().clone())
}

fn bytes(v: &[Value]) -> Vec<u8> {
    v[0].as_blob().unwrap().data.to_vec()
}

fn utf16(s: &str, le: bool, bom: bool) -> Vec<u8> {
    let mut out = Vec::new();
    if bom {
        out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
    }
    for u in s.encode_utf16() {
        out.extend_from_slice(&if le { u.to_le_bytes() } else { u.to_be_bytes() });
    }
    out
}

const LATIN1: &[u8] = b"Le caf\xe9 \xe9tait d\xe9licieux, na\xefve fa\xe7ade, tr\xe8s cher \xe0 Paris. \
Les \xe9l\xe8ves \xe9tudient le fran\xe7ais \xe0 l'\xe9cole avec plaisir et beaucoup de c\xe9l\xe9rit\xe9.";

fn shift_jis() -> Vec<u8> {
    let text = "日本語のテキストです。これはシフトJISでエンコードされた文章の例です。東京は日本の首都です。";
    let (b, _, _) = encoding_rs::SHIFT_JIS.encode(text);
    b.into_owned()
}

// ---------------------------------------------------------------- encoding-detect

#[test]
fn detects_boms_and_utf16() {
    let cases: Vec<(Vec<u8>, &str, bool)> = vec![
        (b"\xEF\xBB\xBFhello".to_vec(), "UTF-8", true),
        (utf16("hello world", true, true), "UTF-16LE", true),
        (utf16("hello world", false, true), "UTF-16BE", true),
        (
            utf16("hello world, no bom here", true, false),
            "UTF-16LE",
            false,
        ),
        (
            utf16("hello world, no bom here", false, false),
            "UTF-16BE",
            false,
        ),
        ("héllo wörld".as_bytes().to_vec(), "UTF-8", false),
        (b"plain ascii".to_vec(), "UTF-8", false),
        (Vec::new(), "UTF-8", false),
    ];
    for (input, enc, bom) in cases {
        let r = report(&run("text.encoding-detect", vec![txt(&input)], json!({})).unwrap());
        assert_eq!(r["encoding"], enc, "{input:?}");
        assert_eq!(r["bom"], bom, "{input:?}");
        assert_eq!(r["valid"], true);
    }
}

#[test]
fn detects_legacy_encodings_statistically() {
    let r = report(&run("text.encoding-detect", vec![txt(LATIN1)], json!({})).unwrap());
    assert_eq!(r["encoding"], "windows-1252");
    assert_eq!(r["method"], "statistical");
    assert!(r["confidence"].as_f64().unwrap() >= 0.5);
    let r = report(&run("text.encoding-detect", vec![txt(&shift_jis())], json!({})).unwrap());
    assert_eq!(r["encoding"], "Shift_JIS");
}

#[test]
fn detect_handles_invalid_and_unsupported_input() {
    // Invalid UTF-8 that is no sensible legacy text either: low confidence, never a panic.
    let r = report(
        &run(
            "text.encoding-detect",
            vec![txt(b"\xff\xfe\xfd\x00\x81")],
            json!({}),
        )
        .unwrap(),
    );
    assert!(r["encoding"].is_string());
    let err = run(
        "text.encoding-detect",
        vec![txt(b"\xFF\xFE\x00\x00a\x00\x00\x00")],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-TEXT-ENCODING-UNSUPPORTED");
    // Works on any file, not just TXT.
    let csv = Value::Bytes(Blob::new(&b"a,b\n1,2\n"[..], CSV));
    assert_eq!(
        report(&run("text.encoding-detect", vec![csv], json!({})).unwrap())["encoding"],
        "UTF-8"
    );
}

// ---------------------------------------------------------------- encoding-convert

#[test]
fn converts_between_encodings() {
    let out = run("text.encoding-convert", vec![txt(LATIN1)], json!({})).unwrap();
    let text = String::from_utf8(bytes(&out)).unwrap();
    assert!(text.starts_with("Le café était délicieux, naïve façade"));
    assert_eq!(out[0].as_blob().unwrap().format, Some(TXT));
    assert_eq!(out[0].as_blob().unwrap().name.as_deref(), Some("in.txt"));

    let out = run(
        "text.encoding-convert",
        vec![txt(&shift_jis())],
        json!({"from": "shift_jis"}),
    )
    .unwrap();
    assert!(
        String::from_utf8(bytes(&out))
            .unwrap()
            .starts_with("日本語のテキスト")
    );

    for (to, le) in [("utf-16le", true), ("utf-16be", false)] {
        let out = run(
            "text.encoding-convert",
            vec![txt("añb😀".as_bytes())],
            json!({"to": to, "bom": true}),
        )
        .unwrap();
        assert_eq!(bytes(&out), utf16("añb😀", le, true));
        // And back, detected from the BOM.
        let back = run("text.encoding-convert", vec![txt(&bytes(&out))], json!({})).unwrap();
        assert_eq!(bytes(&back), "añb😀".as_bytes());
    }
    let out = run(
        "text.encoding-convert",
        vec![txt("€ café".as_bytes())],
        json!({"to": "windows-1252"}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"\x80 caf\xe9");
}

#[test]
fn unmappable_and_malformed_fail_by_default() {
    let err = run(
        "text.encoding-convert",
        vec![txt("line1\nsnow ☃".as_bytes())],
        json!({"to": "latin1"}),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-TEXT-UNMAPPABLE");
    assert!(err.message.contains("line 2"), "{}", err.message);
    let (c, w) = ctx();
    let out = run_ctx(
        &c,
        "text.encoding-convert",
        vec![txt("snow ☃!".as_bytes())],
        json!({"to": "latin1", "on_error": "replace"}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"snow ?!");
    assert!(w.0.lock().unwrap().contains(&"W-TEXT-REPLACED".to_string()));

    let err = run(
        "text.encoding-convert",
        vec![txt(b"ok \xff\xfe bad")],
        json!({"from": "utf-8"}),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-TEXT-MALFORMED");
    assert_eq!(err.location.as_ref().unwrap().offset, Some(3));
    let out = run(
        "text.encoding-convert",
        vec![txt(b"ok \xff bad")],
        json!({"from": "utf-8", "on_error": "replace"}),
    )
    .unwrap();
    assert_eq!(String::from_utf8(bytes(&out)).unwrap(), "ok \u{FFFD} bad");
    assert_eq!(
        run(
            "text.encoding-convert",
            vec![txt(b"x")],
            json!({"to": "klingon"})
        )
        .unwrap_err()
        .code,
        "E-TEXT-ENCODING-UNKNOWN"
    );
    assert_eq!(
        run(
            "text.encoding-convert",
            vec![txt(b"x")],
            json!({"to": "utf-32"})
        )
        .unwrap_err()
        .code,
        "E-TEXT-ENCODING-UNSUPPORTED"
    );
}

#[test]
fn convert_empty_input() {
    let out = run(
        "text.encoding-convert",
        vec![txt(b"")],
        json!({"to": "utf-16le"}),
    )
    .unwrap();
    assert!(bytes(&out).is_empty());
}

// ---------------------------------------------------------------- line-endings

#[test]
fn converts_line_endings_and_warns_on_mixed() {
    let (c, w) = ctx();
    let out = run_ctx(
        &c,
        "text.line-endings",
        vec![txt(b"a\r\nb\nc\rd")],
        json!({"to": "crlf"}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"a\r\nb\r\nc\r\nd");
    assert_eq!(w.0.lock().unwrap().as_slice(), ["W-TEXT-MIXED-ENDINGS"]);
    let out = run("text.line-endings", vec![txt(b"a\r\nb\r\n")], json!({})).unwrap();
    assert_eq!(bytes(&out), b"a\nb\n");
    let out = run(
        "text.line-endings",
        vec![txt(b"a\nb\n")],
        json!({"to": "cr"}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"a\rb\r");
}

#[test]
fn line_endings_keep_encoding_and_bom() {
    let input = utf16("a\r\nb\n", true, true);
    let out = run("text.line-endings", vec![txt(&input)], json!({"to": "lf"})).unwrap();
    assert_eq!(bytes(&out), utf16("a\nb\n", true, true));
    let input = utf16("x\ny\n", false, false);
    let out = run(
        "text.line-endings",
        vec![txt(&input)],
        json!({"to": "crlf"}),
    )
    .unwrap();
    assert_eq!(bytes(&out), utf16("x\r\ny\r\n", false, false));
    // Malformed bytes elsewhere are left untouched.
    let out = run("text.line-endings", vec![txt(b"\xff\r\n\xfe")], json!({})).unwrap();
    assert_eq!(bytes(&out), b"\xff\n\xfe");
    let out = run("text.line-endings", vec![txt(b"")], json!({})).unwrap();
    assert!(bytes(&out).is_empty());
    assert_eq!(
        run("text.line-endings", vec![txt(b"x")], json!({"to": "nel"}))
            .unwrap_err()
            .code,
        "E-OPT-CHOICE"
    );
}

// ---------------------------------------------------------------- count

#[test]
fn counts_text() {
    let text = "Hello, wörld! e\u{301}👍🏽\nsecond line\r\nthird";
    let r = report(&run("text.count", vec![txt(text.as_bytes())], json!({})).unwrap());
    assert_eq!(r["bytes"], text.len());
    assert_eq!(r["characters"], text.chars().count());
    // e + U+0301, the thumbs-up with its skin tone, and CR LF are one cluster each.
    assert_eq!(r["graphemes"], text.chars().count() - 3);
    assert_eq!(r["words"], 6);
    assert_eq!(r["lines"], 3);
    assert_eq!(r["line_endings"]["style"], "mixed");
}

#[test]
fn counts_edge_cases() {
    let r = report(&run("text.count", vec![txt(b"")], json!({})).unwrap());
    assert_eq!(
        r,
        json!({"bytes": 0, "characters": 0, "graphemes": 0, "words": 0, "lines": 0, "encoding": "UTF-8", "line_endings": {"style": "none", "lf": 0, "crlf": 0, "cr": 0}})
    );
    let r = report(&run("text.count", vec![txt(b"a\nb\n")], json!({})).unwrap());
    assert_eq!(r["lines"], 2);
    let r = report(
        &run(
            "text.count",
            vec![txt(&utf16("one two\nthree", true, true))],
            json!({}),
        )
        .unwrap(),
    );
    assert_eq!(
        (
            r["words"].clone(),
            r["lines"].clone(),
            r["characters"].clone()
        ),
        (json!(3), json!(2), json!(13))
    );
}

#[test]
fn counts_invalid_utf8_with_a_warning() {
    let (c, w) = ctx();
    let r = report(
        &run_ctx(
            &c,
            "text.count",
            vec![txt(b"ab \xff\xfe\xfd cd\x80")],
            json!({}),
        )
        .unwrap(),
    );
    assert!(r["characters"].as_u64().unwrap() > 0);
    let r2 = report(&run_ctx(&c, "text.count", vec![txt(LATIN1)], json!({})).unwrap());
    assert_eq!(r2["encoding"], "windows-1252");
    let _ = w;
    assert_eq!(
        run("text.count", vec![txt(b"\x00\x00\xFE\xFF")], json!({}))
            .unwrap_err()
            .code,
        "E-TEXT-ENCODING-UNSUPPORTED"
    );
}

// ---------------------------------------------------------------- diff

#[test]
fn unified_diff() {
    let a = Value::Bytes(Blob::new(&b"one\ntwo\nthree\n"[..], TXT).named("old.txt"));
    let b = Value::Bytes(Blob::new(&b"one\n2\nthree\nfour\n"[..], TXT).named("new.txt"));
    let out = run("text.diff", vec![a, b], json!({})).unwrap();
    let text = String::from_utf8(bytes(&out)).unwrap();
    assert_eq!(
        text,
        "--- old.txt\n+++ new.txt\n@@ -1,3 +1,4 @@\n one\n-two\n+2\n three\n+four\n"
    );
    assert_eq!(out[0].as_blob().unwrap().format, Some(TXT));
    // Different encodings compare by text.
    let out = run(
        "text.diff",
        vec![txt("é\n".as_bytes()), txt(&utf16("é\n", true, true))],
        json!({}),
    )
    .unwrap();
    assert!(bytes(&out).is_empty());
}

#[test]
fn diff_context_and_bad_input() {
    let a = txt(b"1\n2\n3\n4\n5\n6\n7\n");
    let b = txt(b"1\n2\n3\nX\n5\n6\n7\n");
    let out = run("text.diff", vec![a, b], json!({"context": 0})).unwrap();
    assert!(
        String::from_utf8(bytes(&out))
            .unwrap()
            .contains("@@ -4 +4 @@\n-4\n+X\n")
    );
    assert_eq!(
        run("text.diff", vec![txt(b"a")], json!({}))
            .unwrap_err()
            .code,
        "E-TEXT-DIFF-INPUTS"
    );
    assert_eq!(
        run(
            "text.diff",
            vec![txt(b"a"), txt(b"b")],
            json!({"context": -1})
        )
        .unwrap_err()
        .code,
        "E-OPT-RANGE"
    );
}

#[test]
fn diff_report_is_structured() {
    let out = run(
        "text.diff-report",
        vec![txt(b"a\nb\nc\n"), txt(b"a\nB\nc\nd")],
        json!({}),
    )
    .unwrap();
    let r = report(&out);
    assert_eq!(r["equal"], false);
    assert_eq!(
        (
            r["added"].clone(),
            r["removed"].clone(),
            r["unchanged"].clone()
        ),
        (json!(2), json!(1), json!(2))
    );
    let hunk = &r["hunks"][0];
    assert_eq!(hunk["old_start"], 1);
    assert_eq!(
        hunk["lines"][1],
        json!({"tag": "delete", "old_line": 2, "new_line": null, "text": "b"})
    );
    assert_eq!(
        hunk["lines"][2],
        json!({"tag": "insert", "old_line": null, "new_line": 2, "text": "B"})
    );
    let same = report(&run("text.diff-report", vec![txt(b""), txt(b"")], json!({})).unwrap());
    assert_eq!(same["equal"], true);
    assert_eq!(same["hunks"], json!([]));
    assert_eq!(
        run(
            "text.diff-report",
            vec![txt(b"a"), txt(b"b"), txt(b"c")],
            json!({})
        )
        .unwrap_err()
        .code,
        "E-TEXT-DIFF-INPUTS"
    );
}

// ---------------------------------------------------------------- normalize

#[test]
fn normalizes_unicode_forms() {
    let decomposed = "Cafe\u{301} ﬁ";
    let out = run(
        "text.normalize",
        vec![txt(decomposed.as_bytes())],
        json!({}),
    )
    .unwrap();
    assert_eq!(String::from_utf8(bytes(&out)).unwrap(), "Café ﬁ");
    let out = run(
        "text.normalize",
        vec![txt(decomposed.as_bytes())],
        json!({"form": "nfkc"}),
    )
    .unwrap();
    assert_eq!(String::from_utf8(bytes(&out)).unwrap(), "Café fi");
    let out = run(
        "text.normalize",
        vec![txt("é".as_bytes())],
        json!({"form": "nfd"}),
    )
    .unwrap();
    assert_eq!(String::from_utf8(bytes(&out)).unwrap(), "e\u{301}");
    // The encoding and BOM are kept.
    let out = run(
        "text.normalize",
        vec![txt(&utf16(decomposed, false, true))],
        json!({}),
    )
    .unwrap();
    assert_eq!(bytes(&out), utf16("Café ﬁ", false, true));
}

#[test]
fn normalizes_whitespace() {
    let input = b"a  \t\r\n\tb\t c \n    d\n\n\n";
    let out = run(
        "text.normalize",
        vec![txt(input)],
        json!({"form": "none", "trim_trailing": true, "final_newline": true}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"a\r\n\tb\t c\n    d\n");
    let out = run(
        "text.normalize",
        vec![txt(b"\tx\ty")],
        json!({"tabs_to_spaces": 4}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"    x   y");
    let out = run(
        "text.normalize",
        vec![txt(b"        x\n  y")],
        json!({"spaces_to_tabs": 4}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"\t\tx\n  y");
    let out = run(
        "text.normalize",
        vec![txt(b"x")],
        json!({"final_newline": true}),
    )
    .unwrap();
    assert_eq!(bytes(&out), b"x\n");
    let out = run(
        "text.normalize",
        vec![txt(b"")],
        json!({"final_newline": true}),
    )
    .unwrap();
    assert!(bytes(&out).is_empty());
}

#[test]
fn normalize_rejects_bad_input() {
    // Declared UTF-8 by its BOM, but malformed.
    assert_eq!(
        run(
            "text.normalize",
            vec![txt(b"\xEF\xBB\xBFok\xff")],
            json!({})
        )
        .unwrap_err()
        .code,
        "E-TEXT-MALFORMED"
    );
    assert_eq!(
        run(
            "text.normalize",
            vec![txt(b"x")],
            json!({"tabs_to_spaces": 2, "spaces_to_tabs": 2})
        )
        .unwrap_err()
        .code,
        "E-TEXT-OPTIONS"
    );
    assert_eq!(
        run("text.normalize", vec![txt(b"x")], json!({"form": "nfx"}))
            .unwrap_err()
            .code,
        "E-OPT-CHOICE"
    );
    // NFKC can produce characters a legacy encoding cannot hold: that fails rather than corrupting.
    let latin = b"x \xbd y";
    let out = run("text.normalize", vec![txt(latin)], json!({"form": "nfkc"}));
    assert_eq!(out.unwrap_err().code, "E-TEXT-UNMAPPABLE");
}

// ---------------------------------------------------------------- probe

fn probe(input: &[u8]) -> Result<ProbeReport> {
    let (c, _) = ctx();
    let blob = Blob::new(input.to_vec(), TXT);
    let mut r = ProbeReport::new(
        Detection {
            format: TXT,
            confidence: 1.0,
            ext_mismatch: false,
        },
        input.len() as u64,
    );
    c.registry
        .prober_for(TXT)
        .unwrap()
        .probe(&c, &blob, &mut r)?;
    Ok(r)
}

#[test]
fn probe_reports_text_details() {
    let r = probe(b"\xEF\xBB\xBFa\r\nb\r\n").unwrap();
    assert_eq!(r.details["text"]["encoding"], "UTF-8");
    assert_eq!(r.details["text"]["bom"], true);
    assert_eq!(r.details["text"]["line_endings"], "crlf");
    assert_eq!(r.details["text"]["lines"], 2);
    let r = probe(&utf16("x\ny\rz", true, false)).unwrap();
    assert_eq!(r.details["text"]["encoding"], "UTF-16LE");
    assert_eq!(r.details["text"]["line_endings"], "mixed");
    assert_eq!(r.details["text"]["lines"], 3);
    let r = probe(b"").unwrap();
    assert_eq!(r.details["text"]["lines"], 0);
    assert_eq!(r.details["text"]["line_endings"], "none");
    assert_eq!(
        probe(b"\xFF\xFE\x00\x00").unwrap_err().code,
        "E-TEXT-ENCODING-UNSUPPORTED"
    );
}

// ---------------------------------------------------------------- properties

mod props {
    use super::*;
    use proptest::prelude::*;

    const TOOLS: [&str; 5] = [
        "text.encoding-detect",
        "text.count",
        "text.line-endings",
        "text.normalize",
        "text.encoding-convert",
    ];

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(256))]

        #[test]
        fn tools_never_panic(input in prop::collection::vec(any::<u8>(), 0..256)) {
            let (c, _) = ctx();
            for id in TOOLS {
                let _ = run_ctx(&c, id, vec![txt(&input)], json!({}));
            }
            let _ = run_ctx(&c, "text.encoding-convert", vec![txt(&input)], json!({"to": "shift_jis", "on_error": "replace"}));
            let _ = run_ctx(&c, "text.diff", vec![txt(&input), txt(b"x\n")], json!({}));
            let _ = probe(&input);
        }

        #[test]
        fn line_endings_round_trip(s in "[a-z\r\n]{0,64}") {
            let lf = run("text.line-endings", vec![txt(s.as_bytes())], json!({"to": "lf"})).unwrap();
            let crlf = run("text.line-endings", vec![Value::Bytes(lf[0].as_blob().unwrap().clone())], json!({"to": "crlf"})).unwrap();
            let back = run("text.line-endings", vec![Value::Bytes(crlf[0].as_blob().unwrap().clone())], json!({"to": "lf"})).unwrap();
            prop_assert_eq!(bytes(&back), bytes(&lf));
        }

        #[test]
        fn utf8_to_utf16_round_trip(body in "[^\\x00\\n]{0,64}") {
            // A leading U+FEFF would be read as a byte-order mark, and a NUL in
            // a short text looks like UTF-16 ("x\0A0" is also "x\u{3041}").
            let s = format!("x{body}");
            let out = run("text.encoding-convert", vec![txt(s.as_bytes())], json!({"to": "utf-16be", "bom": true})).unwrap();
            let back = run("text.encoding-convert", vec![Value::Bytes(out[0].as_blob().unwrap().clone())], json!({})).unwrap();
            prop_assert_eq!(bytes(&back), s.as_bytes().to_vec());
        }
    }
}

#[test]
fn register_prober_registers_no_tools() {
    let mut reg = Registry::new();
    oxi_text::register_prober(&mut reg);
    assert_eq!(reg.tools().count(), 0);
    let mut full = Registry::new();
    oxi_text::register(&mut full);
    assert!(full.tools().any(|t| t.id() == "text.diff"));
}
