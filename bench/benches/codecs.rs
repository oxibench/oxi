//! Criterion benchmarks for the jobs the end-to-end comparison also times.
//!
//! Accepts Criterion's `--save-baseline` (the regression script depends on it).
//! Fixtures come from `corpus/smoke/valid/`.

use oxi::{CancelToken, Config, Engine, Input, Job, NullReporter, Output, Pipeline, RunSummary};
use std::hint::black_box;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use criterion::{Criterion, criterion_group, criterion_main};

fn engine() -> Engine {
    Engine::new(Config {
        jobs: 1,
        deterministic: true,
        ..Config::default()
    })
    .unwrap_or_else(|err| panic!("engine: {err}"))
}

fn load(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../corpus/smoke/valid")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|err| panic!("read {}: {err}", path.display()))
}

fn finish(summary: RunSummary) -> RunSummary {
    if !summary.ok() {
        panic!("benchmark input failed: {:?}", summary.failures);
    }
    summary
}

fn execute(engine: &Engine, job: &Job) -> RunSummary {
    let summary = engine
        .run(job, Arc::new(NullReporter), CancelToken::new())
        .unwrap_or_else(|err| panic!("job rejected: {err}"));
    finish(summary)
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

fn filtered(data: &[u8], name: &str, filter: &str, format: Option<&str>) -> Job {
    Job {
        inputs: vec![Input::bytes(data.to_vec(), Some(name))],
        pipeline: Pipeline::from_filter(filter).unwrap_or_else(|err| panic!("filter: {err}")),
        format: format.map(str::to_string),
        output: Output::Memory,
        overwrite: true,
        ..Job::default()
    }
}

fn codecs(c: &mut Criterion) {
    let engine = engine();
    let png = load("tiny.png");
    let jpeg = load("tiny.jpg");
    let pdf = load("hello.pdf");
    let json = load("note.json");
    let yaml = load("note.yaml");
    let toml = load("note.toml");
    let csv = load("people.csv");
    let xlsx = load("book.xlsx");
    let zip = load("pack.zip");
    let markdown = load("note.md");
    let docx = load("hello.docx");
    let text = load("note.txt");

    let mut detect = c.benchmark_group("detect");
    detect.sample_size(10);
    detect.measurement_time(Duration::from_secs(2));
    for (id, bytes, name) in [
        ("png", png.as_slice(), "tiny.png"),
        ("pdf", pdf.as_slice(), "hello.pdf"),
        ("json", json.as_slice(), "note.json"),
        ("csv", csv.as_slice(), "people.csv"),
        ("zip", zip.as_slice(), "pack.zip"),
    ] {
        detect.bench_function(id, |b| {
            b.iter(|| {
                let report = engine
                    .probe_bytes(bytes.to_vec(), Some(name))
                    .unwrap_or_else(|err| panic!("probe {name}: {err}"));
                black_box(report);
            });
        });
    }
    detect.finish();

    let mut image = c.benchmark_group("image");
    image.sample_size(10);
    image.measurement_time(Duration::from_secs(2));
    image.bench_function("resize", |b| {
        b.iter(|| {
            let job = filtered(&png, "tiny.png", "image.resize:4", Some("png"));
            black_box(execute(&engine, &job));
        });
    });
    image.bench_function("png-to-jpeg", |b| {
        b.iter(|| {
            let job = convert(&png, "tiny.png", "jpeg");
            black_box(execute(&engine, &job));
        });
    });
    image.bench_function("jpeg-to-png", |b| {
        b.iter(|| {
            let job = convert(&jpeg, "tiny.jpg", "png");
            black_box(execute(&engine, &job));
        });
    });
    image.finish();

    let mut pdf_group = c.benchmark_group("pdf");
    pdf_group.sample_size(10);
    pdf_group.measurement_time(Duration::from_secs(2));
    pdf_group.bench_function("merge", |b| {
        b.iter(|| {
            let job = Job {
                inputs: vec![
                    Input::bytes(pdf.clone(), Some("a.pdf")),
                    Input::bytes(pdf.clone(), Some("b.pdf")),
                ],
                pipeline: Pipeline::from_filter("pdf.merge")
                    .unwrap_or_else(|err| panic!("filter: {err}")),
                format: Some("pdf".to_string()),
                output: Output::Memory,
                overwrite: true,
                ..Job::default()
            };
            black_box(execute(&engine, &job));
        });
    });
    pdf_group.bench_function("metadata", |b| {
        b.iter(|| {
            let job = filtered(&pdf, "hello.pdf", "pdf.metadata", None);
            black_box(execute(&engine, &job));
        });
    });
    pdf_group.bench_function("extract-text", |b| {
        b.iter(|| {
            let job = filtered(&pdf, "hello.pdf", "pdf.extract-text", None);
            black_box(execute(&engine, &job));
        });
    });
    pdf_group.finish();

    let mut data = c.benchmark_group("data");
    data.sample_size(10);
    data.measurement_time(Duration::from_secs(2));
    data.bench_function("json-to-yaml", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&json, "note.json", "yaml"))));
    });
    data.bench_function("yaml-to-toml", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&yaml, "note.yaml", "toml"))));
    });
    data.bench_function("toml-to-json", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&toml, "note.toml", "json"))));
    });
    data.finish();

    let mut sheet = c.benchmark_group("sheet");
    sheet.sample_size(10);
    sheet.measurement_time(Duration::from_secs(2));
    sheet.bench_function("csv-to-json", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&csv, "people.csv", "json"))));
    });
    sheet.bench_function("xlsx-read", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&xlsx, "book.xlsx", "csv"))));
    });
    sheet.bench_function("xlsx-write", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&csv, "people.csv", "xlsx"))));
    });
    sheet.finish();

    let mut archive = c.benchmark_group("archive");
    archive.sample_size(10);
    archive.measurement_time(Duration::from_secs(2));
    archive.bench_function("zip-create", |b| {
        b.iter(|| {
            let job = filtered(&text, "note.txt", "archive.create", None);
            black_box(execute(&engine, &job));
        });
    });
    archive.bench_function("zip-extract", |b| {
        b.iter(|| {
            let job = filtered(&zip, "pack.zip", "archive.extract", None);
            black_box(execute(&engine, &job));
        });
    });
    archive.finish();

    let mut crypto = c.benchmark_group("crypto");
    crypto.sample_size(10);
    crypto.measurement_time(Duration::from_secs(2));
    crypto.bench_function("blake3", |b| {
        b.iter(|| {
            let job = filtered(&text, "note.txt", "crypto.hash:blake3", None);
            black_box(execute(&engine, &job));
        });
    });
    crypto.finish();

    let mut office = c.benchmark_group("office");
    office.sample_size(10);
    office.measurement_time(Duration::from_secs(2));
    office.bench_function("markdown-to-html", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&markdown, "note.md", "html"))));
    });
    office.bench_function("docx-to-pdf", |b| {
        b.iter(|| black_box(execute(&engine, &convert(&docx, "hello.docx", "pdf"))));
    });
    office.finish();
}

criterion_group!(benches, codecs);
criterion_main!(benches);
