//! Cross-family end-to-end fidelity tests over the full `oxi::Engine`.
//!
//! Family crates never import each other, so pipelines that cross families
//! (HTML → PDF → DOCX → PDF, PPTX → PDF → PNG, XLSX → CSV → JSON → YAML → TOML,
//! image → OCR → document) can only be tested here, through the engine and the
//! planner. Every fixture comes from `corpus/smoke` or is generated in code.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi::core::event::CollectReporter;
use oxi::{
    CancelToken, Config, Engine, Event, Input, Job, Limits, NullReporter, Output, Pipeline,
    RunSummary,
};
use std::path::{Path, PathBuf};
use std::sync::Arc;

// ------------------------------------------------------------ helpers

fn engine() -> Engine {
    Engine::new(Config {
        jobs: 1,
        deterministic: true,
        limits: Limits {
            timeout_ms: 60_000,
            ..Limits::default()
        },
        ..Config::default()
    })
    .expect("engine")
}

fn corpus(kind: &str, name: &str) -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../corpus/smoke")
        .join(kind)
        .join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn valid(name: &str) -> Vec<u8> {
    corpus("valid", name)
}

/// Run a job; return the summary and every warning code emitted.
fn run_collect(engine: &Engine, job: &Job) -> (RunSummary, Vec<(String, String)>) {
    let reporter = Arc::new(CollectReporter::default());
    let summary = engine
        .run(job, reporter.clone(), CancelToken::new())
        .unwrap_or_else(|e| panic!("job rejected: {e}"));
    for f in &summary.failures {
        assert!(
            !f.message.to_ascii_lowercase().contains("panicked"),
            "caught panic: {f:?}"
        );
    }
    let warnings = reporter
        .take()
        .into_iter()
        .filter_map(|e| match e {
            Event::Warning { code, message, .. } => Some((code, message)),
            _ => None,
        })
        .collect();
    (summary, warnings)
}

fn run(engine: &Engine, job: &Job) -> RunSummary {
    run_collect(engine, job).0
}

fn convert(data: &[u8], name: &str, format: &str) -> Job {
    Job {
        inputs: vec![Input::bytes(data.to_vec(), Some(name))],
        format: Some(format.to_string()),
        output: Output::Memory,
        overwrite: true,
        ..Job::default()
    }
}

fn filtered(data: &[u8], name: &str, filter: &str) -> Job {
    Job {
        inputs: vec![Input::bytes(data.to_vec(), Some(name))],
        pipeline: Pipeline::from_filter(filter).expect("filter"),
        output: Output::Memory,
        overwrite: true,
        ..Job::default()
    }
}

fn ok(summary: &RunSummary, what: &str) {
    assert!(summary.ok(), "{what} failed: {:?}", summary.failures);
    assert!(
        !summary.outputs.is_empty() || !summary.inspect.is_empty(),
        "{what} produced nothing"
    );
}

/// The single in-memory output of a successful run.
fn one_output(summary: &RunSummary, what: &str) -> Vec<u8> {
    ok(summary, what);
    assert_eq!(
        summary.outputs.len(),
        1,
        "{what}: expected one output, got {:?}",
        summary
            .outputs
            .iter()
            .map(|o| (&o.path, &o.format))
            .collect::<Vec<_>>()
    );
    summary.outputs[0]
        .data
        .as_ref()
        .unwrap_or_else(|| panic!("{what}: output not kept in memory"))
        .to_vec()
}

fn convert_ok(engine: &Engine, data: &[u8], name: &str, format: &str) -> Vec<u8> {
    let summary = run(engine, &convert(data, name, format));
    one_output(&summary, &format!("{name} -> {format}"))
}

/// All text the run produced: output bytes (lossy UTF-8) and inspect JSON.
fn payload(summary: &RunSummary) -> String {
    let mut text = String::new();
    for o in &summary.outputs {
        if let Some(d) = &o.data {
            text.push_str(&String::from_utf8_lossy(d));
        }
        text.push('\n');
    }
    for r in &summary.inspect {
        text.push_str(&r.result.to_string());
        text.push('\n');
    }
    text
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}

/// Extract an OOXML/ZIP package through the engine's own `archive.extract`.
fn unzip(engine: &Engine, data: &[u8], name: &str) -> Vec<(String, Vec<u8>)> {
    let summary = run(engine, &filtered(data, name, "archive.extract"));
    ok(&summary, &format!("archive.extract {name}"));
    summary
        .outputs
        .iter()
        .map(|o| {
            (
                o.path.replace('\\', "/"),
                o.data.as_ref().map(|d| d.to_vec()).unwrap_or_default(),
            )
        })
        .collect()
}

fn entry<'a>(entries: &'a [(String, Vec<u8>)], suffix: &str) -> &'a [u8] {
    entries
        .iter()
        .find(|(p, _)| p.ends_with(suffix))
        .map(|(_, d)| d.as_slice())
        .unwrap_or_else(|| {
            panic!(
                "no entry {suffix} in {:?}",
                entries.iter().map(|(p, _)| p).collect::<Vec<_>>()
            )
        })
}

fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(T[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn strip_xml_decl(text: &str) -> &str {
    let body = text.trim_start_matches('\u{feff}').trim_start();
    match body.strip_prefix("<?xml") {
        Some(rest) => rest.split_once("?>").map_or(rest, |(_, r)| r).trim_start(),
        None => body,
    }
}

fn files_under(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                out.push(p);
            }
        }
    }
    out
}

fn rich_html() -> String {
    let png = b64(&valid("tiny.png"));
    format!(
        r#"<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Architecture</title>
<style>
  .hdr {{ background: #1c1f24; color: #f27842; padding: 12px; }}
  .hdr h1 {{ color: #f27842; }}
  .note {{ background: #fff3e0; border-left: 4px solid #f27842; padding: 8px; }}
</style></head>
<body>
<div class="hdr"><h1>Oxibench Architecture</h1><p>Subtitle</p></div>
<div class="note"><p>Key facts</p></div>
<p>First paragraph about the engine core.</p>
<p>Second paragraph about family crates.</p>
<p>Third paragraph about shells.</p>
<p><img src="data:image/png;base64,{png}" alt="tiny" width="64" height="64"></p>
</body></html>"#
    )
}

// ------------------------------------------------------------ 1. HTML → PDF → DOCX → PDF

#[test]
fn rich_html_to_pdf_to_docx_to_pdf_keeps_text_style_and_media() {
    let engine = engine();
    let html = rich_html();

    // HTML → PDF: no light-text warning (dark banner fill is honoured).
    let (summary, warnings) = run_collect(&engine, &convert(html.as_bytes(), "arch.html", "pdf"));
    let pdf = one_output(&summary, "html -> pdf");
    assert!(pdf.starts_with(b"%PDF-"), "html -> pdf is not a PDF");
    assert!(
        !warnings.iter().any(|(c, _)| c == "W-OFFICE-LIGHT-TEXT"),
        "unexpected light-text warning: {warnings:?}"
    );

    // The PDF's text layer carries the heading.
    let text = run(&engine, &filtered(&pdf, "arch.pdf", "pdf.extract-text"));
    ok(&text, "pdf.extract-text");
    assert!(
        payload(&text).contains("Oxibench Architecture"),
        "heading missing from PDF text: {}",
        payload(&text)
    );

    // PDF → DOCX.
    let docx = convert_ok(&engine, &pdf, "arch.pdf", "docx");
    assert!(docx.starts_with(b"PK"), "pdf -> docx is not a ZIP package");
    let entries = unzip(&engine, &docx, "arch.docx");
    let document = String::from_utf8_lossy(entry(&entries, "word/document.xml")).into_owned();
    assert!(
        document.contains("Oxibench Architecture"),
        "heading text lost in DOCX"
    );
    assert!(
        document.contains("Key facts"),
        "note text lost in DOCX: {document}"
    );
    assert!(
        document.contains("<w:color") || document.contains("<w:shd"),
        "no run colour or shading survived into DOCX"
    );
    assert!(
        entries
            .iter()
            .any(|(p, d)| p.contains("word/media/") && !d.is_empty()),
        "no embedded media in DOCX: {:?}",
        entries.iter().map(|(p, _)| p).collect::<Vec<_>>()
    );

    // DOCX → PDF closes the loop.
    let pdf2 = convert_ok(&engine, &docx, "arch.docx", "pdf");
    assert!(pdf2.starts_with(b"%PDF-"), "docx -> pdf is not a PDF");
    let text2 = run(&engine, &filtered(&pdf2, "arch2.pdf", "pdf.extract-text"));
    ok(&text2, "pdf.extract-text (loop)");
    assert!(
        payload(&text2).contains("Oxibench"),
        "heading lost after HTML -> PDF -> DOCX -> PDF: {}",
        payload(&text2)
    );
}

#[test]
fn malformed_html_bytes_do_not_panic() {
    let engine = engine();
    let junk = b"<html><body><div class=\"hdr\"><h1>\xff\xfe broken <p><img src=\"data:image/png;base64,!!!!\"></div>";
    let summary = run(&engine, &convert(junk, "junk.html", "pdf"));
    // Either a clean failure or a valid PDF; never a panic (checked in run_collect).
    if summary.ok() {
        let pdf = one_output(&summary, "junk html -> pdf");
        assert!(pdf.starts_with(b"%PDF-"));
    } else {
        assert!(summary.failures.iter().all(|f| f.code.starts_with("E-")));
    }
}

// ------------------------------------------------------------ 2. PDF ↔ SVG

#[test]
fn pdf_to_single_svg_is_vector() {
    let engine = engine();
    let svg = convert_ok(&engine, &valid("hello.pdf"), "hello.pdf", "svg");
    let text = String::from_utf8_lossy(&svg);
    assert!(strip_xml_decl(&text).starts_with("<svg"), "not SVG: {text}");
    assert!(text.contains("viewBox"), "no viewBox: {text}");
}

#[test]
fn pdf_to_svg_tool_emits_one_svg_per_page() {
    let engine = engine();
    let summary = run(
        &engine,
        &filtered(&valid("hello.pdf"), "hello.pdf", "pdf.to-svg"),
    );
    ok(&summary, "pdf.to-svg");
    let names: Vec<&str> = summary.outputs.iter().map(|o| o.path.as_str()).collect();
    assert_eq!(summary.outputs.len(), 2, "outputs: {names:?}");
    assert!(
        names.iter().any(|n| n.ends_with("page-001.svg")),
        "{names:?}"
    );
    assert!(
        names.iter().any(|n| n.ends_with("page-002.svg")),
        "{names:?}"
    );
    for o in &summary.outputs {
        let d = o.data.as_ref().expect("data");
        assert!(strip_xml_decl(&String::from_utf8_lossy(d)).starts_with("<svg"));
    }
}

#[test]
fn svg_to_pdf_plans_vector_route_and_runs() {
    let engine = engine();
    let job = convert(&valid("tiny.svg"), "tiny.svg", "pdf");
    let plan = engine.explain(&job).expect("explain").join("\n");
    assert!(plan.contains("<vector>"), "route skips vector IR: {plan}");
    assert!(!plan.contains("<raster>"), "route rasterizes: {plan}");
    let pdf = one_output(&run(&engine, &job), "svg -> pdf");
    assert!(pdf.starts_with(b"%PDF-"));
}

#[test]
fn truncated_pdf_to_svg_fails_cleanly() {
    let engine = engine();
    let summary = run(
        &engine,
        &filtered(
            &corpus("hostile", "truncated.pdf"),
            "truncated.pdf",
            "pdf.to-svg",
        ),
    );
    assert!(
        !summary.ok(),
        "truncated PDF converted: {}",
        payload(&summary)
    );
    assert!(summary.failures.iter().all(|f| f.code.starts_with("E-")));
}

// ------------------------------------------------------------ 3. planner security & metadata

fn assert_no_route_with_ocr_hint(engine: &Engine, job: &Job, what: &str) {
    let (code, hint) = match engine.run(job, Arc::new(NullReporter), CancelToken::new()) {
        Err(e) => (e.code.clone(), e.hint.clone().unwrap_or_default()),
        Ok(s) => {
            assert!(!s.ok(), "{what} succeeded: {}", payload(&s));
            let f = s.failures.first().expect("failure");
            (f.code.clone(), f.hint.clone().unwrap_or_default())
        }
    };
    assert_eq!(code, "E-NO-ROUTE", "{what}");
    assert!(hint.contains("OCR"), "{what}: hint lacks OCR: {hint:?}");
}

#[test]
fn raster_to_text_formats_has_no_route_and_hints_ocr() {
    let engine = engine();
    let png = valid("tiny.png");
    assert_no_route_with_ocr_hint(&engine, &convert(&png, "tiny.png", "docx"), "png -> docx");
    assert_no_route_with_ocr_hint(&engine, &convert(&png, "tiny.png", "csv"), "png -> csv");
}

#[test]
fn strip_metadata_removes_title_and_author() {
    let engine = engine();
    let title = "SecretTitleE2E";
    let author = "SecretAuthorE2E";
    let tagged = run(
        &engine,
        &filtered(
            &valid("hello.pdf"),
            "hello.pdf",
            &format!("pdf.set-metadata:title={title},author={author}"),
        ),
    );
    let tagged = one_output(&tagged, "pdf.set-metadata");
    assert!(contains(&tagged, title.as_bytes()), "title not written");
    assert!(contains(&tagged, author.as_bytes()), "author not written");

    let mut job = convert(&tagged, "tagged.pdf", "pdf");
    job.strip_metadata = true;
    let stripped = one_output(&run(&engine, &job), "strip-metadata pdf -> pdf");
    assert!(stripped.starts_with(b"%PDF-"));
    assert!(
        !contains(&stripped, title.as_bytes()),
        "title survived strip"
    );
    assert!(
        !contains(&stripped, author.as_bytes()),
        "author survived strip"
    );
}

#[test]
fn family_strip_tools_succeed() {
    let engine = engine();
    for (file, tool, magic) in [
        ("hello.docx", "office.strip", &b"PK"[..]),
        ("deck.pptx", "slides.strip", &b"PK"[..]),
        ("book.xlsx", "sheet.strip", &b"PK"[..]),
        ("pack.zip", "archive.strip", &b"PK"[..]),
    ] {
        let out = one_output(&run(&engine, &filtered(&valid(file), file, tool)), tool);
        assert!(out.starts_with(magic), "{tool} on {file}: bad magic");
    }
}

#[test]
fn strip_tool_on_corrupt_zip_fails_cleanly() {
    let engine = engine();
    let summary = run(
        &engine,
        &filtered(
            &corpus("hostile", "corrupt.zip"),
            "corrupt.zip",
            "archive.strip",
        ),
    );
    assert!(!summary.ok(), "corrupt zip stripped: {}", payload(&summary));
}

#[test]
fn pdf_protect_unlock_validate_round_trip() {
    let engine = engine();
    let mut protect = filtered(&valid("hello.pdf"), "hello.pdf", "pdf.protect");
    protect.password = Some("e2e-pass".to_string());
    let locked = one_output(&run(&engine, &protect), "pdf.protect");
    assert!(locked.starts_with(b"%PDF-"));
    assert!(contains(&locked, b"/Encrypt"), "no /Encrypt dictionary");

    // Without the password, unlock must fail with a password error.
    let wrong = run(&engine, &filtered(&locked, "locked.pdf", "pdf.unlock"));
    assert!(!wrong.ok(), "unlock without password succeeded");

    let mut unlock = filtered(&locked, "locked.pdf", "pdf.unlock | pdf.validate");
    unlock.password = Some("e2e-pass".to_string());
    let summary = run(&engine, &unlock);
    assert!(
        summary.ok(),
        "unlock+validate failed: {:?}",
        summary.failures
    );

    let mut plain = filtered(&locked, "locked.pdf", "pdf.unlock");
    plain.password = Some("e2e-pass".to_string());
    let unlocked = one_output(&run(&engine, &plain), "pdf.unlock");
    assert!(!contains(&unlocked, b"/Encrypt"), "still encrypted");
    let text = run(&engine, &filtered(&unlocked, "u.pdf", "pdf.extract-text"));
    ok(&text, "extract after unlock");
    assert!(payload(&text).contains("Hello"), "{}", payload(&text));
}

// ------------------------------------------------------------ 4. multi-family parity

#[test]
fn pptx_to_pdf_to_png_pages() {
    let engine = engine();
    let pdf = convert_ok(&engine, &valid("deck.pptx"), "deck.pptx", "pdf");
    assert!(pdf.starts_with(b"%PDF-"));
    let mut job = filtered(&pdf, "deck.pdf", "pdf.render:dpi=36");
    job.format = Some("png".to_string());
    let summary = run(&engine, &job);
    ok(&summary, "pdf.render");
    for o in &summary.outputs {
        let d = o.data.as_ref().expect("data");
        assert!(d.starts_with(b"\x89PNG"), "{} is not PNG", o.path);
        assert!(d.len() > 100, "{} is suspiciously small", o.path);
    }
}

#[test]
fn xlsx_csv_json_yaml_toml_chain() {
    let engine = engine();
    let csv = convert_ok(&engine, &valid("book.xlsx"), "book.xlsx", "csv");
    assert!(String::from_utf8_lossy(&csv).contains("alice"));
    let json = convert_ok(&engine, &csv, "book.csv", "json");
    assert!(String::from_utf8_lossy(&json).contains("alice"));
    let yaml = convert_ok(&engine, &json, "book.json", "yaml");
    assert!(String::from_utf8_lossy(&yaml).contains("alice"));

    // A sheet is an array of rows; TOML documents must be tables, so the
    // direct conversion is refused with a stable code and a hint.
    let refused = run(&engine, &convert(&yaml, "book.yaml", "toml"));
    assert!(!refused.ok(), "array root written as TOML");
    let f = refused.failures.first().expect("failure");
    assert_eq!(f.code, "E-DATA-TOML-ROOT", "{f:?}");
    assert!(f.hint.is_some(), "no hint: {f:?}");

    // Select one row (an object) inside the engine, then TOML works.
    let mut job = filtered(&yaml, "book.yaml", "data.query:$[0],first=true");
    job.format = Some("toml".to_string());
    let toml = one_output(&run(&engine, &job), "yaml | data.query -> toml");
    let toml = String::from_utf8_lossy(&toml);
    assert!(toml.contains("alice"), "{toml}");
}

#[test]
fn zip_slip_extraction_stays_in_jail() {
    let engine = engine();
    let slip = corpus("hostile", "zip-slip.zip");
    let mem = run(&engine, &filtered(&slip, "zip-slip.zip", "archive.extract"));
    assert!(!mem.ok(), "zip-slip extract succeeded in memory");

    let base = std::env::temp_dir().join(format!("oxi-e2e-slip-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let jail = base.join("a").join("jail");
    std::fs::create_dir_all(&jail).expect("jail");
    let mut job = filtered(&slip, "zip-slip.zip", "archive.extract");
    job.output = Output::Dir(jail.clone());
    let _ = run(&engine, &job);
    let jail_canon = jail.canonicalize().expect("canon");
    let escaped: Vec<_> = files_under(&base)
        .into_iter()
        .filter(|p| !p.canonicalize().expect("canon").starts_with(&jail_canon))
        .collect();
    let _ = std::fs::remove_dir_all(&base);
    assert!(
        escaped.is_empty(),
        "zip-slip wrote outside jail: {escaped:?}"
    );
}

#[test]
fn png_to_svg_uses_vtracer_directly_and_round_trips_to_png() {
    let engine = engine();
    let route = oxi::planner::plan(
        engine.registry(),
        oxi::Kind::Format(oxi::format::PNG),
        oxi::Kind::Format(oxi::format::SVG),
    )
    .expect("png -> svg route");
    assert_eq!(route.steps, vec!["image.decode.png", "image.encode.svg"]);
    assert!(route.lossy);

    // Build a clean two-tone geometric PNG via SVG -> PNG first, then trace back to SVG.
    let src_svg =
        br##"<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
      <rect width="96" height="96" fill="#ffffff"/>
      <rect x="16" y="16" width="64" height="64" rx="12" fill="#e86830"/>
    </svg>"##;
    let png = convert_ok(&engine, src_svg, "badge.svg", "png");
    let traced = convert_ok(&engine, &png, "badge.png", "svg");
    let text = String::from_utf8_lossy(&traced);
    assert!(
        text.contains("<svg"),
        "not SVG: {}",
        &text[..text.len().min(200)]
    );
    assert!(text.contains("<path"), "no traced vector paths: {text}");
    assert!(
        !text.contains("<image"),
        "wrapped bitmap instead of tracing: {text}"
    );

    let roundtrip = convert_ok(&engine, &traced, "traced.svg", "png");
    assert!(
        roundtrip.starts_with(b"\x89PNG"),
        "traced SVG failed to re-rasterize"
    );
}

// ------------------------------------------------------------ 5. macOS Apple pipelines

#[cfg(all(target_os = "macos", feature = "apple"))]
mod apple {
    use super::*;
    use std::sync::{Mutex, MutexGuard};

    /// Apple Vision OCR intermittently fails with
    /// `TextRecognition.CRImageReaderError error 1` when several recognitions
    /// run at once in one process, so these tests take turns.
    static VISION: Mutex<()> = Mutex::new(());

    fn vision() -> MutexGuard<'static, ()> {
        VISION
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    const SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="300" viewBox="0 0 1200 300">
<rect width="1200" height="300" fill="#ffffff"/>
<text x="60" y="190" font-family="Helvetica, Arial, sans-serif" font-size="110" font-weight="bold" fill="#000000">OXIBENCH E2E 2026</text>
</svg>"##;

    fn text_png(engine: &Engine) -> Vec<u8> {
        let png = convert_ok(engine, SVG.as_bytes(), "label.svg", "png");
        assert!(png.starts_with(b"\x89PNG"));
        png
    }

    #[test]
    fn svg_png_image_pdf_ocr_pdf_extract_text() {
        let _guard = vision();
        let engine = engine();
        let png = text_png(&engine);
        let image_pdf = one_output(
            &run(&engine, &filtered(&png, "label.png", "pdf.from-images")),
            "pdf.from-images",
        );
        assert!(image_pdf.starts_with(b"%PDF-"));

        let searchable = one_output(
            &run(&engine, &filtered(&image_pdf, "scan.pdf", "apple.ocr-pdf")),
            "apple.ocr-pdf",
        );
        assert!(searchable.starts_with(b"%PDF-"));
        let text = run(
            &engine,
            &filtered(&searchable, "searchable.pdf", "pdf.extract-text"),
        );
        ok(&text, "extract-text after OCR");
        let t = payload(&text).to_uppercase();
        assert!(t.contains("OXIBENCH"), "OCR text: {t}");
        assert!(t.contains("2026"), "OCR text: {t}");
    }

    #[test]
    fn ocr_doc_to_docx_and_markdown() {
        let _guard = vision();
        let engine = engine();
        let png = text_png(&engine);

        let mut job = filtered(&png, "label.png", "apple.ocr-doc");
        job.format = Some("docx".to_string());
        let docx = one_output(&run(&engine, &job), "apple.ocr-doc -> docx");
        let entries = unzip(&engine, &docx, "label.docx");
        let doc = String::from_utf8_lossy(entry(&entries, "word/document.xml")).to_uppercase();
        assert!(doc.contains("OXIBENCH"), "DOCX text: {doc}");

        let mut job = filtered(&png, "label.png", "apple.ocr-doc");
        job.format = Some("md".to_string());
        let md = one_output(&run(&engine, &job), "apple.ocr-doc -> md");
        let md = String::from_utf8_lossy(&md).to_uppercase();
        assert!(md.contains("OXIBENCH"), "Markdown: {md}");
    }

    #[test]
    fn png_heic_jpeg_round_trip() {
        let _guard = vision();
        let engine = engine();
        let heic = convert_ok(&engine, &valid("tiny.png"), "tiny.png", "heic");
        assert!(contains(&heic[..heic.len().min(32)], b"ftyp"), "not HEIF");
        let jpeg = convert_ok(&engine, &heic, "tiny.heic", "jpeg");
        assert!(jpeg.starts_with(&[0xFF, 0xD8]), "not JPEG");
    }

    #[test]
    fn pdf_ocr_dispatches_to_apple_vision_on_macos() {
        let _guard = vision();
        let engine = engine();
        let png = text_png(&engine);
        let image_pdf = one_output(
            &run(&engine, &filtered(&png, "label.png", "pdf.from-images")),
            "pdf.from-images",
        );
        assert!(image_pdf.starts_with(b"%PDF-"));

        let searchable = one_output(
            &run(&engine, &filtered(&image_pdf, "scan.pdf", "pdf.ocr")),
            "pdf.ocr",
        );
        assert!(searchable.starts_with(b"%PDF-"));
        let text = run(
            &engine,
            &filtered(&searchable, "searchable.pdf", "pdf.extract-text"),
        );
        ok(&text, "extract-text after pdf.ocr");
        let t = payload(&text).to_uppercase();
        assert!(t.contains("OXIBENCH"), "pdf.ocr text: {t}");
        assert!(t.contains("2026"), "pdf.ocr text: {t}");
    }

    #[test]
    fn ocr_pdf_on_garbage_fails_cleanly() {
        let _guard = vision();
        let engine = engine();
        let summary = run(
            &engine,
            &filtered(
                &corpus("hostile", "truncated.png"),
                "t.png",
                "apple.ocr-pdf",
            ),
        );
        assert!(!summary.ok(), "OCR of truncated PNG succeeded");
    }
}
