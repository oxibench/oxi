//! Route tests through the WASM shell: probe, explain and in-memory runs, the
//! calls the browser demo makes. Native builds of the same code the `.wasm`
//! modules carry.
//!
//! `cargo test -p oxi-wasm` runs the `core` module (data, text, crypto).
//! `cargo test -p oxi-wasm --features all` adds the page and image routes
//! (PDF <-> SVG, PNG -> DOCX).

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi::{CancelToken, Config, Engine, Event, RunSummary};
use oxi_wasm::shell::{self, InputFile};
use serde_json::Value as Json;
use std::sync::{Arc, Mutex};

fn engine() -> Engine {
    shell::engine(Config::default()).unwrap()
}

fn file(data: &[u8], name: &str) -> InputFile {
    InputFile {
        data: data.to_vec(),
        name: Some(name.into()),
    }
}

/// Run `{"format": to}` over one in-memory file, collecting the event names.
fn convert(e: &Engine, data: &[u8], name: &str, to: &str) -> (RunSummary, Vec<String>) {
    let job = shell::build_job(&format!(r#"{{"format":"{to}"}}"#), vec![file(data, name)]).unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let reporter = Arc::new(move |ev: Event| {
        let j: Json = serde_json::from_str(&ev.to_ndjson()).unwrap();
        let name = j["event"].as_str().unwrap_or_default().to_string();
        sink.lock().unwrap().push(name);
    });
    let summary = e.run(&job, reporter, CancelToken::new()).unwrap();
    let events = events.lock().unwrap().clone();
    (summary, events)
}

fn probe(e: &Engine, data: &[u8], name: &str) -> Json {
    serde_json::from_str(&shell::probe_json(e, data.to_vec(), Some(name)).unwrap()).unwrap()
}

/// The 8-byte signature and a 1x1 RGBA IHDR: enough for detection.
fn png_header() -> Vec<u8> {
    let mut v = b"\x89PNG\r\n\x1a\n".to_vec();
    v.extend_from_slice(&[0, 0, 0, 13]);
    v.extend_from_slice(b"IHDR");
    v.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    v.extend_from_slice(&[0x1f, 0x15, 0xc4, 0x89]);
    v.extend_from_slice(&[0, 0, 0, 0]);
    v.extend_from_slice(b"IEND");
    v.extend_from_slice(&[0xae, 0x42, 0x60, 0x82]);
    v
}

#[cfg(feature = "all")]
const SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80"><rect x="10" y="10" width="100" height="60" fill="#f27842"/></svg>"##;

// ---------------------------------------------------------------- probe

#[test]
fn probe_json_reports_format_mime_size_and_flags() {
    let e = engine();
    let body = br#"{"a": [1, 2, 3]}"#;
    let j = probe(&e, body, "a.json");
    assert_eq!(j["format"], "json");
    assert_eq!(j["mime"], "application/json");
    assert_eq!(j["size"], body.len() as u64);
    assert!(j["flags"].as_array().unwrap().is_empty(), "{j}");
}

#[test]
fn probe_flags_an_extension_mismatch() {
    let e = engine();
    let j = probe(&e, br#"{"a": 1}"#, "report.pdf");
    assert_eq!(j["format"], "json");
    let flags: Vec<&str> = j["flags"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Json::as_str)
        .collect();
    assert!(flags.contains(&"ext-mismatch"), "{j}");
}

#[test]
fn probe_detects_png_by_signature() {
    let e = engine();
    let j = probe(&e, &png_header(), "x.png");
    assert_eq!(j["format"], "png");
}

#[test]
fn probe_empty_input_is_an_error_not_a_panic() {
    let e = engine();
    let err = shell::probe_json(&e, Vec::new(), None).unwrap_err();
    assert!(err.code.starts_with("E-"), "{err:?}");
    let j = shell::error_json(&err);
    assert!(j["exit_code"].as_i64().unwrap() > 0);
}

// ---------------------------------------------------------------- convert

#[test]
fn json_to_yaml_round_trips_through_memory() {
    let e = engine();
    let (s, events) = convert(
        &e,
        br#"{"name": "oxibench", "tags": ["wasm", "local"]}"#,
        "app.json",
        "yaml",
    );
    assert!(s.ok(), "{}", s.to_json());
    let out = &s.outputs[0];
    assert_eq!(out.format.as_deref(), Some("yaml"));
    assert_eq!(out.path, "app.yaml");
    let text = String::from_utf8(out.data.as_ref().unwrap().to_vec()).unwrap();
    assert!(text.contains("name: oxibench"), "{text}");
    assert!(text.contains("- wasm"), "{text}");
    assert_eq!(out.size, text.len() as u64);
    assert_eq!(events.first().map(String::as_str), Some("started"));
    assert_eq!(events.last().map(String::as_str), Some("finished"));

    // Back to JSON: the YAML output is valid input again.
    let (back, _) = convert(&e, text.as_bytes(), "app.yaml", "json");
    assert!(back.ok(), "{}", back.to_json());
    let j: Json = serde_json::from_slice(back.outputs[0].data.as_ref().unwrap()).unwrap();
    assert_eq!(j["tags"][1], "local");
}

#[test]
fn malformed_json_fails_in_the_summary() {
    let e = engine();
    let (s, events) = convert(&e, b"{\"a\": [1, 2,", "broken.json", "yaml");
    assert!(!s.ok());
    assert!(s.outputs.is_empty());
    assert!(s.failures[0].code.starts_with("E-"), "{}", s.to_json());
    assert!(events.iter().any(|e| e == "error"), "{events:?}");
}

#[test]
fn png_to_docx_has_no_route() {
    let e = engine();
    let (s, _) = convert(&e, &png_header(), "photo.png", "docx");
    assert!(!s.ok());
    assert_eq!(s.failures[0].code, "E-NO-ROUTE", "{}", s.to_json());
    assert!(s.outputs.is_empty());
    let err = shell::explain(
        &e,
        r#"{"format":"docx"}"#,
        vec![file(&png_header(), "p.png")],
    )
    .unwrap_err();
    assert_eq!(err.code, "E-NO-ROUTE");
    assert_eq!(shell::error_json(&err)["code"], "E-NO-ROUTE");
}

// ---------------------------------------------------------------- explain

#[test]
fn explain_names_the_input_and_the_route() {
    let e = engine();
    let lines = shell::explain(
        &e,
        r#"{"format":"yaml"}"#,
        vec![file(b"{\"a\": 1}", "t.json")],
    )
    .unwrap();
    assert!(lines[0].starts_with("t.json: json"), "{lines:?}");
    assert!(
        lines.iter().skip(1).all(|l| l.starts_with("  ")),
        "{lines:?}"
    );
    assert!(lines.iter().any(|l| l.contains("yaml")), "{lines:?}");
}

#[test]
fn explain_rejects_paths() {
    let e = engine();
    let err =
        shell::explain(&e, r#"{"inputs":["/etc/passwd"],"format":"yaml"}"#, vec![]).unwrap_err();
    assert_eq!(err.code, "E-WASM-INPUT");
}

// ------------------------------------------------- page routes (`all` module)

#[cfg(feature = "all")]
mod pages {
    use super::*;

    fn svg_to_pdf(e: &Engine) -> Vec<u8> {
        let (s, _) = convert(e, SVG.as_bytes(), "card.svg", "pdf");
        assert!(s.ok(), "{}", s.to_json());
        let out = &s.outputs[0];
        assert_eq!(out.format.as_deref(), Some("pdf"));
        out.data.as_ref().unwrap().to_vec()
    }

    #[test]
    fn module_is_all() {
        assert_eq!(shell::module_name(), "all");
        let fam = shell::families();
        for want in ["render", "pdf", "image", "office"] {
            assert!(fam.contains(&want), "{fam:?}");
        }
    }

    #[test]
    fn svg_to_pdf_writes_a_pdf() {
        let e = engine();
        let pdf = svg_to_pdf(&e);
        assert!(pdf.starts_with(b"%PDF-"), "{:?}", &pdf[..pdf.len().min(16)]);
        assert_eq!(probe(&e, &pdf, "card.pdf")["format"], "pdf");
    }

    #[test]
    fn pdf_to_svg_writes_svg() {
        let e = engine();
        let pdf = svg_to_pdf(&e);
        let (s, _) = convert(&e, &pdf, "card.pdf", "svg");
        assert!(s.ok(), "{}", s.to_json());
        assert!(!s.outputs.is_empty());
        for out in &s.outputs {
            assert_eq!(out.format.as_deref(), Some("svg"));
            let text = String::from_utf8(out.data.as_ref().unwrap().to_vec()).unwrap();
            assert!(text.contains("<svg"), "{text}");
        }
    }

    #[test]
    fn explain_pdf_to_svg_lists_steps() {
        let e = engine();
        let pdf = svg_to_pdf(&e);
        let lines = shell::explain(&e, r#"{"format":"svg"}"#, vec![file(&pdf, "a.pdf")]).unwrap();
        assert!(lines[0].starts_with("a.pdf: pdf"), "{lines:?}");
        assert!(lines.len() > 1, "{lines:?}");
    }

    #[test]
    fn truncated_pdf_fails_cleanly() {
        let e = engine();
        let pdf = svg_to_pdf(&e);
        let cut = &pdf[..pdf.len() / 3];
        let (s, _) = convert(&e, cut, "cut.pdf", "svg");
        assert!(!s.ok(), "{}", s.to_json());
        assert!(s.failures[0].code.starts_with("E-"));
    }

    #[test]
    fn real_png_to_docx_has_no_route() {
        let e = engine();
        let (s, _) = convert(&e, SVG.as_bytes(), "card.svg", "png");
        assert!(s.ok(), "{}", s.to_json());
        let png = s.outputs[0].data.as_ref().unwrap().to_vec();
        assert!(png.starts_with(b"\x89PNG"));
        let (s, _) = convert(&e, &png, "card.png", "docx");
        assert_eq!(s.failures[0].code, "E-NO-ROUTE", "{}", s.to_json());
    }
}
