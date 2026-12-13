//! Run the engine over every smoke-corpus file.
//!
//! Valid files must probe and convert. Hostile files must come back as a
//! structured error or a security flag, and must not panic or escape the
//! output directory.

use oxi::probe::flags;
use oxi::{
    CancelToken, Config, Engine, Input, Job, Limits, NullReporter, Output, Pipeline, RunSummary,
};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
fn engine() -> Engine {
    Engine::new(Config {
        jobs: 1,
        deterministic: true,
        limits: Limits {
            timeout_ms: 20_000,
            ..Limits::default()
        },
        ..Config::default()
    })
    .expect("engine")
}

fn corpus(kind: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../corpus/smoke")
        .join(kind)
}

fn read(dir: &Path, name: &str) -> Vec<u8> {
    let path = dir.join(name);
    std::fs::read(&path).unwrap_or_else(|err| panic!("read {}: {err}", path.display()))
}

fn assert_no_panic_summary(summary: &RunSummary) {
    for failure in &summary.failures {
        let msg = failure.message.to_ascii_lowercase();
        assert!(
            !msg.contains("panicked"),
            "{} looks like a caught panic: {failure:?}",
            failure.input
        );
    }
}

fn assert_no_panic_error(err: &oxi::OxiError) {
    assert!(
        !err.message.to_ascii_lowercase().contains("panicked"),
        "probe looks like a caught panic: {err}"
    );
}

fn run(engine: &Engine, job: &Job) -> RunSummary {
    let summary = match engine.run(job, Arc::new(NullReporter), CancelToken::new()) {
        Ok(summary) => summary,
        Err(err) => {
            assert_no_panic_error(&err);
            panic!("job was rejected before any input ran: {err}");
        }
    };
    assert_no_panic_summary(&summary);
    summary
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

fn payload(summary: &RunSummary) -> String {
    let mut text = String::new();
    for output in &summary.outputs {
        if let Some(data) = &output.data {
            text.push_str(&String::from_utf8_lossy(data));
        }
        text.push('\n');
        text.push_str(&output.path);
    }
    for record in &summary.inspect {
        text.push_str(&record.result.to_string());
    }
    text
}

fn expect_ok(summary: &RunSummary, needle: &str) {
    assert!(summary.ok(), "expected success, got {:?}", summary.failures);
    let text = payload(summary);
    assert!(
        text.contains(needle),
        "output did not contain {needle:?}: {text}"
    );
}

fn name_escapes(name: &str) -> bool {
    let name = name.replace('\\', "/");
    name.starts_with('/')
        || name.starts_with("../")
        || name.contains("/../")
        || name == ".."
        || name.contains('\0')
}

fn files_under(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries {
            let path = entry.expect("dirent").path();
            if path.is_dir() {
                stack.push(path);
            } else {
                out.push(path);
            }
        }
    }
    out
}

#[test]
fn valid_files_probe_and_convert() {
    let engine = engine();
    let dir = corpus("valid");
    let expected = [
        "tiny.png",
        "tiny.jpg",
        "tiny.gif",
        "tiny.svg",
        "hello.pdf",
        "people.csv",
        "note.json",
        "note.yaml",
        "note.toml",
        "note.xml",
        "pack.zip",
        "pack.tar.gz",
        "note.md",
        "note.html",
        "note.txt",
        "hello.docx",
        "book.xlsx",
        "deck.pptx",
        "tiny.wav",
    ];
    for name in expected {
        assert!(
            dir.join(name).is_file(),
            "missing corpus/smoke/valid/{name}"
        );
    }

    let probes = [
        ("tiny.png", "png"),
        ("tiny.jpg", "jpeg"),
        ("tiny.gif", "gif"),
        ("tiny.svg", "svg"),
        ("hello.pdf", "pdf"),
        ("people.csv", "csv"),
        ("note.json", "json"),
        ("note.yaml", "yaml"),
        ("note.toml", "toml"),
        ("note.xml", "xml"),
        ("pack.zip", "zip"),
        ("pack.tar.gz", "tgz"),
        ("note.md", "markdown"),
        ("note.html", "html"),
        ("note.txt", "txt"),
        ("hello.docx", "docx"),
        ("book.xlsx", "xlsx"),
        ("deck.pptx", "pptx"),
        ("tiny.wav", "wav"),
    ];
    for (name, format) in probes {
        let data = read(&dir, name);
        match engine.probe_bytes(data, Some(name)) {
            Ok(report) => assert_eq!(report.format, format, "{name}"),
            Err(err) => {
                assert_no_panic_error(&err);
                panic!("probe {name} failed: {err}");
            }
        }
    }

    let png_as_jpeg = run(
        &engine,
        &convert(&read(&dir, "tiny.png"), "tiny.png", "jpeg"),
    );
    assert!(png_as_jpeg.ok());
    assert!(
        png_as_jpeg
            .outputs
            .iter()
            .any(|o| o.format.as_deref() == Some("jpeg"))
    );

    let jpeg_as_png = run(
        &engine,
        &convert(&read(&dir, "tiny.jpg"), "tiny.jpg", "png"),
    );
    assert!(jpeg_as_png.ok(), "{:?}", jpeg_as_png.failures);
    assert!(
        jpeg_as_png
            .outputs
            .iter()
            .any(|o| o.format.as_deref() == Some("png"))
    );

    let gif_as_png = run(
        &engine,
        &convert(&read(&dir, "tiny.gif"), "tiny.gif", "png"),
    );
    assert!(gif_as_png.ok(), "{:?}", gif_as_png.failures);

    let svg_as_png = run(
        &engine,
        &convert(&read(&dir, "tiny.svg"), "tiny.svg", "png"),
    );
    assert!(svg_as_png.ok(), "{:?}", svg_as_png.failures);

    expect_ok(
        &run(
            &engine,
            &filtered(&read(&dir, "hello.pdf"), "hello.pdf", "pdf.extract-text"),
        ),
        "Hello",
    );
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "people.csv"), "people.csv", "json"),
        ),
        "alice",
    );
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "note.json"), "note.json", "yaml"),
        ),
        "smoke",
    );
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "note.yaml"), "note.yaml", "json"),
        ),
        "smoke",
    );
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "note.toml"), "note.toml", "json"),
        ),
        "smoke",
    );
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "note.xml"), "note.xml", "json"),
        ),
        "smoke",
    );
    expect_ok(
        &run(
            &engine,
            &filtered(&read(&dir, "pack.zip"), "pack.zip", "archive.list"),
        ),
        "hello.txt",
    );
    expect_ok(
        &run(
            &engine,
            &filtered(&read(&dir, "pack.tar.gz"), "pack.tar.gz", "archive.list"),
        ),
        "hello.txt",
    );
    expect_ok(
        &run(&engine, &convert(&read(&dir, "note.md"), "note.md", "html")),
        "Smoke",
    );
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "note.html"), "note.html", "markdown"),
        ),
        "Hello",
    );
    let detected = run(
        &engine,
        &filtered(&read(&dir, "note.txt"), "note.txt", "text.encoding-detect"),
    );
    assert!(detected.ok(), "{:?}", detected.failures);
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "hello.docx"), "hello.docx", "html"),
        ),
        "Hello",
    );
    expect_ok(
        &run(
            &engine,
            &convert(&read(&dir, "book.xlsx"), "book.xlsx", "csv"),
        ),
        "alice",
    );
    expect_ok(
        &run(
            &engine,
            &filtered(&read(&dir, "deck.pptx"), "deck.pptx", "slides.extract-text"),
        ),
        "Hello",
    );
}

#[test]
fn hostile_files_fail_safely() {
    let engine = engine();
    let dir = corpus("hostile");
    for name in [
        "truncated.png",
        "photo.pdf",
        "xxe.xml",
        "nested.json",
        "alias-bomb.yaml",
        "zip-slip.zip",
        "zip-bomb.zip",
        "truncated.pdf",
        "corrupt.zip",
        "bad.txt",
    ] {
        assert!(
            dir.join(name).is_file(),
            "missing corpus/smoke/hostile/{name}"
        );
    }

    for name in ["truncated.png", "truncated.pdf", "corrupt.zip"] {
        match engine.probe_bytes(read(&dir, name), Some(name)) {
            Ok(report) => panic!(
                "{name} probed as {} with flags {:?}",
                report.format, report.flags
            ),
            Err(err) => assert_no_panic_error(&err),
        }
    }

    let mismatch = engine
        .probe_bytes(read(&dir, "photo.pdf"), Some("photo.pdf"))
        .unwrap_or_else(|err| panic!("photo.pdf: {err}"));
    assert_eq!(mismatch.format, "png");
    assert!(
        mismatch.flags.iter().any(|f| f == flags::EXT_MISMATCH),
        "flags: {:?}",
        mismatch.flags
    );

    let xxe = run(&engine, &convert(&read(&dir, "xxe.xml"), "xxe.xml", "json"));
    let xxe_text = payload(&xxe);
    assert!(
        !xxe_text.contains("root:x:") && !xxe_text.contains("/bin/"),
        "XXE resolved a local file: {xxe_text}"
    );
    assert!(!xxe.ok(), "XXE input was accepted: {xxe_text}");

    let nested = run(
        &engine,
        &convert(&read(&dir, "nested.json"), "nested.json", "yaml"),
    );
    assert!(!nested.ok(), "500-deep JSON was accepted");
    assert!(
        nested.failures.iter().any(|f| f.code.contains("LIMIT")),
        "expected a depth limit, got {:?}",
        nested.failures
    );

    let bomb_yaml = run(
        &engine,
        &convert(&read(&dir, "alias-bomb.yaml"), "alias-bomb.yaml", "json"),
    );
    assert!(!bomb_yaml.ok(), "YAML alias bomb was accepted");
    assert!(
        bomb_yaml
            .failures
            .iter()
            .any(|f| f.code.contains("LIMIT") || f.message.to_ascii_lowercase().contains("alias")),
        "expected a ratio limit, got {:?}",
        bomb_yaml.failures
    );

    let slip_report = engine
        .probe_bytes(read(&dir, "zip-slip.zip"), Some("zip-slip.zip"))
        .unwrap_or_else(|err| panic!("zip-slip probe: {err}"));
    assert!(
        slip_report.flags.iter().any(|f| f == flags::PATH_TRAVERSAL),
        "flags: {:?}",
        slip_report.flags
    );
    let slip = run(
        &engine,
        &filtered(
            &read(&dir, "zip-slip.zip"),
            "zip-slip.zip",
            "archive.extract",
        ),
    );
    assert!(!slip.ok(), "zip-slip extract succeeded: {}", payload(&slip));
    for output in &slip.outputs {
        assert!(!name_escapes(&output.path), "escaped name {}", output.path);
    }

    let base = std::env::temp_dir().join(format!("oxibench-slip-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let jail = base.join("a").join("jail");
    std::fs::create_dir_all(&jail).expect("jail");
    let mut job = filtered(
        &read(&dir, "zip-slip.zip"),
        "zip-slip.zip",
        "archive.extract",
    );
    job.output = Output::Dir(jail.clone());
    job.overwrite = true;
    let written = run(&engine, &job);
    assert_no_panic_summary(&written);
    let jail_canon = jail.canonicalize().expect("jail canon");
    for path in files_under(&base) {
        let canon = path.canonicalize().expect("canon");
        assert!(
            canon.starts_with(&jail_canon),
            "zip-slip wrote {} outside {}",
            canon.display(),
            jail_canon.display()
        );
    }
    let _ = std::fs::remove_dir_all(&base);

    let zip_bomb = engine
        .probe_bytes(read(&dir, "zip-bomb.zip"), Some("zip-bomb.zip"))
        .unwrap_or_else(|err| panic!("zip-bomb probe: {err}"));
    assert!(
        zip_bomb.flags.iter().any(|f| f == flags::ZIP_BOMB_RATIO) || zip_bomb.format == "zip",
        "zip bomb probe: format {} flags {:?}",
        zip_bomb.format,
        zip_bomb.flags
    );
    assert!(
        zip_bomb.flags.iter().any(|f| f == flags::ZIP_BOMB_RATIO),
        "expected zip-bomb-ratio, flags {:?}",
        zip_bomb.flags
    );

    let bad = run(
        &engine,
        &filtered(
            &read(&dir, "bad.txt"),
            "bad.txt",
            "text.encoding-convert:from=utf-8",
        ),
    );
    assert!(
        !bad.ok(),
        "invalid UTF-8 converted as UTF-8: {}",
        payload(&bad)
    );
    assert_no_panic_summary(&bad);
}

#[test]
fn pdf_converts_to_vector_svg() {
    let engine = engine();
    let dir = corpus("valid");
    let summary = run(
        &engine,
        &convert(&read(&dir, "hello.pdf"), "hello.pdf", "svg"),
    );
    assert!(summary.ok(), "{:?}", summary.failures);
    let svg = summary
        .outputs
        .iter()
        .find(|o| o.format.as_deref() == Some("svg"))
        .and_then(|o| o.data.as_ref())
        .unwrap_or_else(|| panic!("no svg output: {:?}", summary.outputs));
    let text = String::from_utf8_lossy(svg);
    let body = text.trim_start_matches('\u{feff}').trim_start();
    let body = match body.strip_prefix("<?xml") {
        Some(rest) => rest.split_once("?>").map_or(rest, |(_, r)| r).trim_start(),
        None => body,
    };
    assert!(body.starts_with("<svg"), "not an SVG document: {text}");
    assert!(text.contains("viewBox"), "SVG has no viewBox: {text}");
}

#[test]
fn svg_plans_a_lossless_vector_route_to_pdf() {
    let engine = engine();
    let dir = corpus("valid");
    let job = convert(&read(&dir, "tiny.svg"), "tiny.svg", "pdf");
    let lines = engine
        .explain(&job)
        .unwrap_or_else(|err| panic!("explain svg -> pdf: {err}"));
    let plan = lines.join("\n");
    assert!(
        plan.contains("<vector>"),
        "route skips the vector IR: {plan}"
    );
    assert!(!plan.contains("<raster>"), "route rasterizes: {plan}");
    assert!(plan.contains("lossless"), "route is lossy: {plan}");

    let summary = run(&engine, &job);
    assert!(summary.ok(), "{:?}", summary.failures);
    let pdf = summary
        .outputs
        .iter()
        .find_map(|o| o.data.as_ref())
        .unwrap_or_else(|| panic!("no pdf output"));
    assert!(pdf.starts_with(b"%PDF-"), "output is not a PDF");
}

#[test]
fn image_to_docx_has_no_route_and_hints_ocr() {
    let engine = engine();
    let dir = corpus("valid");
    let job = convert(&read(&dir, "tiny.png"), "tiny.png", "docx");
    let (code, hint) = match engine.run(&job, Arc::new(NullReporter), CancelToken::new()) {
        Err(err) => {
            assert_no_panic_error(&err);
            (err.code.clone(), err.hint.clone().unwrap_or_default())
        }
        Ok(summary) => {
            assert_no_panic_summary(&summary);
            assert!(
                !summary.ok(),
                "png -> docx succeeded: {}",
                payload(&summary)
            );
            let failure = summary.failures.first().expect("one failure");
            (
                failure.code.clone(),
                failure.hint.clone().unwrap_or_default(),
            )
        }
    };
    assert_eq!(code, "E-NO-ROUTE");
    assert!(hint.contains("OCR"), "hint does not mention OCR: {hint:?}");
}

#[test]
fn same_format_strip_metadata_pdf_succeeds() {
    let engine = engine();
    let dir = corpus("valid");
    let mut job = convert(&read(&dir, "hello.pdf"), "hello.pdf", "pdf");
    job.strip_metadata = true;
    let summary = run(&engine, &job);
    assert!(summary.ok(), "{:?}", summary.failures);
    let pdf = summary
        .outputs
        .iter()
        .find_map(|o| o.data.as_ref())
        .unwrap_or_else(|| panic!("no pdf output"));
    assert!(pdf.starts_with(b"%PDF-"), "output is not a PDF");
}
