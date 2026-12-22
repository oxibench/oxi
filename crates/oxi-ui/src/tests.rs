//! Workbench behaviour against the real engine.
//!
//! Fixtures are built in this file. Nothing is downloaded.

use super::*;
use oxi::{Config, Detection, Engine, Pipeline, ProbeReport};
use serde_json::{Map, Value as Json};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};

const DOT_PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
    0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 120, 218, 99, 248, 207, 192, 0, 0, 3, 1,
    1, 0, 247, 3, 65, 67, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

const PAGE_PDF: &[u8] = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << >> >>\nendobj\n4 0 obj\n<< /Length 25 >>\nstream\n0.2 g 20 20 160 160 re f\nendstream\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000015 00000 n \n0000000064 00000 n \n0000000121 00000 n \n0000000225 00000 n \ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n299\n%%EOF\n";

fn engine() -> &'static Engine {
    static ENGINE: LazyLock<Engine> = LazyLock::new(|| {
        Engine::new(Config {
            jobs: 2,
            deterministic: true,
            ..Config::default()
        })
        .expect("engine")
    });
    &ENGINE
}

struct Tmp(PathBuf);

impl Tmp {
    fn new(label: &str) -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("oxi-ui-{label}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn text_of(bytes: &[u8]) -> String {
    String::from_utf8(bytes.to_vec()).unwrap()
}

#[test]
fn probe_json_reports_format_mime_size_and_blake3() {
    let data = br#"{"a":1}"#;
    let view = inspect_bytes(engine(), data, Some("a.json")).unwrap();
    assert_eq!(view.format, "json");
    assert_eq!(view.mime, "application/json");
    assert!(view.confidence > 0.0);
    assert_eq!(view.size, data.len() as u64);
    let hash = view.blake3.expect("blake3");
    assert_eq!(hash.len(), 64);
    assert!(hash.chars().all(|c| c.is_ascii_hexdigit()));
}

#[test]
fn probe_path_matches_bytes() {
    let tmp = Tmp::new("probe");
    let path = tmp.path().join("note.json");
    let data = br#"{"path":true}"#;
    std::fs::write(&path, data).unwrap();
    let from_path = inspect_path(engine(), &path).unwrap();
    let from_bytes = inspect_bytes(engine(), data, Some("note.json")).unwrap();
    assert_eq!(from_path.format, from_bytes.format);
    assert_eq!(from_path.blake3, from_bytes.blake3);
    assert_eq!(from_path.size, from_bytes.size);
}

#[test]
fn probe_empty_input_is_an_error() {
    let err = inspect_bytes(engine(), b"", Some("empty.bin")).unwrap_err();
    assert_eq!(err.code, "E-DETECT-UNKNOWN");
}

#[test]
fn security_flags_are_highlighted() {
    let mut report = ProbeReport::new(
        Detection {
            format: oxi::format::JSON,
            confidence: 1.0,
            ext_mismatch: true,
        },
        4,
    );
    report.flag(oxi::probe::flags::JAVASCRIPT);
    report.flag(oxi::probe::flags::MACROS);
    report.flag(oxi::probe::flags::EXTERNAL_REFS);
    report.flag(oxi::probe::flags::ZIP_BOMB_RATIO);
    report.flag(oxi::probe::flags::PATH_TRAVERSAL);
    report.flag(oxi::probe::flags::GPS_LOCATION);
    report.flag(oxi::probe::flags::ENCRYPTED);
    let view = view_of(&report);
    for name in [
        "ext-mismatch",
        "javascript",
        "macros",
        "external-refs",
        "zip-bomb-ratio",
        "path-traversal",
        "gps-location",
    ] {
        assert!(
            view.flags
                .iter()
                .any(|flag| flag.name == name && flag.security),
            "{name} should be highlighted"
        );
    }
    assert!(
        view.flags
            .iter()
            .any(|flag| flag.name == "encrypted" && !flag.security)
    );
}

#[test]
fn renamed_json_highlights_extension_mismatch() {
    let view = inspect_bytes(engine(), br#"{"a":1}"#, Some("photo.png")).unwrap();
    assert_eq!(view.format, "json");
    assert!(
        view.flags
            .iter()
            .any(|flag| flag.name == "ext-mismatch" && flag.security),
        "flags: {:?}",
        view.flags
    );
}

#[test]
fn json_actions_hide_pdf_and_image_tools() {
    let groups = actions_for(engine().registry(), "json").unwrap();
    assert!(!groups.contains("pdf.compress"));
    assert!(!groups.contains("pdf.merge"));
    assert!(!groups.contains("image.resize"));
    assert!(!groups.contains("sheet.sort"));
    assert!(groups.contains("data.minify"));
    assert!(
        groups
            .secure
            .iter()
            .any(|action| action.id == "crypto.hash")
    );
    assert!(groups.targets.iter().any(|target| target.format == "yaml"));
    assert!(
        groups
            .iter()
            .all(|action| !action.id.contains(".decode.") && !action.id.contains(".encode."))
    );
}

#[test]
fn png_actions_offer_resize_and_a_jpeg_target() {
    let groups = actions_for(engine().registry(), "png").unwrap();
    let resize = groups
        .edit
        .iter()
        .find(|action| action.id == "image.resize")
        .expect("resize");
    assert!(resize.lossy);
    assert!(!groups.contains("pdf.compress"));
    let targets: Vec<&str> = groups
        .targets
        .iter()
        .map(|target| target.format.as_str())
        .collect();
    assert!(targets.contains(&"jpeg"), "{targets:?}");
}

#[test]
fn pdf_actions_group_by_intent() {
    let groups = actions_for(engine().registry(), "pdf").unwrap();
    assert!(groups.edit.iter().any(|action| action.id == "pdf.compress"));
    assert!(
        groups
            .organize
            .iter()
            .any(|action| action.id == "pdf.merge")
    );
    assert!(
        groups
            .extract
            .iter()
            .any(|action| action.id == "pdf.extract-text")
    );
    assert!(
        groups
            .secure
            .iter()
            .any(|action| action.id == "pdf.protect")
    );
    assert!(!groups.contains("sheet.sort"));
    assert!(
        groups
            .iter()
            .all(|action| !action.id.contains(".decode.") && !action.id.contains(".encode."))
    );
}

#[test]
fn unknown_format_is_rejected() {
    let err = actions_for(engine().registry(), "not-a-format").unwrap_err();
    assert_eq!(err.code, "E-FORMAT-UNKNOWN");
}

#[test]
fn resize_form_matches_the_live_schema() {
    let tool = engine().registry().get("image.resize").unwrap();
    let fields = form_from_schema(tool.options());
    let width = fields.iter().find(|field| field.name == "width").unwrap();
    assert_eq!(
        width.kind,
        FieldKind::Int {
            min: Some(1.0),
            max: Some(65535.0),
        }
    );
    let scale = fields.iter().find(|field| field.name == "scale").unwrap();
    match &scale.kind {
        FieldKind::Float { min, max } => {
            assert_eq!(*min, Some(0.001));
            assert_eq!(*max, Some(100.0));
        }
        other => panic!("scale kind {other:?}"),
    }
    let fit = fields.iter().find(|field| field.name == "fit").unwrap();
    match &fit.kind {
        FieldKind::Choice { choices } => {
            assert!(choices.iter().any(|choice| choice == "contain"));
            assert!(choices.iter().any(|choice| choice == "cover"));
            assert!(choices.iter().any(|choice| choice == "stretch"));
        }
        other => panic!("fit kind {other:?}"),
    }
    let orient = fields.iter().find(|field| field.name == "orient").unwrap();
    assert_eq!(orient.kind, FieldKind::Bool);
    assert_eq!(orient.default_text.as_deref(), Some("true"));
}

#[test]
fn form_rejects_out_of_range_numbers() {
    let tool = engine().registry().get("image.resize").unwrap();
    let mut values = Map::new();
    values.insert("width".into(), Json::String("0".into()));
    let err = validate_values(tool.options(), &values).unwrap_err();
    assert_eq!(err.code, "E-OPT-RANGE");
    values.clear();
    values.insert("scale".into(), Json::String("0".into()));
    let err = validate_values(tool.options(), &values).unwrap_err();
    assert_eq!(err.code, "E-OPT-RANGE");
}

#[test]
fn form_rejects_bad_choices() {
    let tool = engine().registry().get("image.resize").unwrap();
    let mut values = Map::new();
    values.insert("fit".into(), Json::String("nope".into()));
    let err = validate_values(tool.options(), &values).unwrap_err();
    assert_eq!(err.code, "E-OPT-CHOICE");

    let hash = engine().registry().get("crypto.hash").unwrap();
    let fields = form_from_schema(hash.options());
    let algorithm = fields
        .iter()
        .find(|field| field.name == "algorithm")
        .unwrap();
    assert!(matches!(algorithm.kind, FieldKind::List { .. }));
    let mut values = Map::new();
    values.insert("algorithm".into(), Json::String("nope".into()));
    let err = validate_values(hash.options(), &values).unwrap_err();
    assert_eq!(err.code, "E-OPT-CHOICE");
}

#[test]
fn form_rejects_unknown_options() {
    let tool = engine().registry().get("pdf.compress").unwrap();
    let mut values = Map::new();
    values.insert("nope".into(), Json::String("1".into()));
    let err = validate_values(tool.options(), &values).unwrap_err();
    assert_eq!(err.code, "E-OPT-UNKNOWN");
}

#[test]
fn form_accepts_resize_values_and_hash_lists() {
    let tool = engine().registry().get("image.resize").unwrap();
    let mut values = Map::new();
    values.insert("scale".into(), Json::String("0.5".into()));
    values.insert("fit".into(), Json::String("cover".into()));
    let opts = validate_values(tool.options(), &values).unwrap();
    assert_eq!(opts.get("fit").and_then(Json::as_str), Some("cover"));
    let scale = opts.get("scale").and_then(Json::as_f64).unwrap();
    assert!((scale - 0.5).abs() < 1e-9);
    let json = forms::options_json(&opts);
    assert!(json.contains_key("fit"));
    assert!(json.contains_key("scale"));

    let hash = engine().registry().get("crypto.hash").unwrap();
    let mut values = Map::new();
    values.insert("algorithm".into(), Json::String("blake3;sha256".into()));
    let opts = validate_values(hash.options(), &values).unwrap();
    let list = opts.get("algorithm").and_then(Json::as_array).unwrap();
    assert_eq!(list.len(), 2);
}

#[test]
fn cli_command_matches_the_documented_example() {
    let mut session = Workbench::default();
    session
        .apply_route(engine().registry(), "/compress-pdf")
        .unwrap();
    assert_eq!(session.selected_tool.as_deref(), Some("pdf.compress"));
    session.form_values.insert("quality".into(), "70".into());
    session.push_selected(engine().registry()).unwrap();
    let pipeline = session.pipeline.compile(engine().registry()).unwrap();
    let command = cli_command("input.pdf", "out.pdf", &pipeline).unwrap();
    assert_eq!(command, "oxi input.pdf -f \"compress:quality=70\" out.pdf");
    assert_eq!(
        pipeline.steps[0].opts.get("quality").and_then(Json::as_u64),
        Some(70)
    );
    assert!(!pipeline.steps[0].opts.contains_key("max_dpi"));
}

#[test]
fn alias_compiles_to_the_canonical_option_name() {
    let mut builder = PipelineBuilder::default();
    builder.add_tool("pdf.compress");
    builder.set_value(0, "q", "70").unwrap();
    let pipeline = builder.compile(engine().registry()).unwrap();
    assert!(pipeline.steps[0].opts.contains_key("quality"));
    assert!(!pipeline.steps[0].opts.contains_key("q"));
}

#[test]
fn cli_quotes_paths_and_chains_steps() {
    let mut builder = PipelineBuilder::default();
    builder.add_tool("pdf.compress");
    builder.set_value(0, "quality", "70").unwrap();
    let pipeline = builder.compile(engine().registry()).unwrap();
    let command = cli_command("my file.pdf", "out file.pdf", &pipeline).unwrap();
    assert_eq!(
        command,
        "oxi \"my file.pdf\" -f \"compress:quality=70\" \"out file.pdf\""
    );

    let mut builder = PipelineBuilder::default();
    builder.add_tool("data.minify");
    builder.add_tool("data.sort-keys");
    let pipeline = builder.compile(engine().registry()).unwrap();
    let command = cli_command("in.json", "out.json", &pipeline).unwrap();
    assert_eq!(command, "oxi in.json -f \"minify | sort-keys\" out.json");

    let convert = Pipeline {
        output: Some("yaml".into()),
        ..Pipeline::default()
    };
    assert_eq!(
        cli_command("in.json", "out.yaml", &convert).unwrap(),
        "oxi in.json out.yaml"
    );
}

#[test]
fn recipe_yaml_round_trips_through_the_engine_parser() {
    let mut builder = PipelineBuilder::default();
    builder.add_tool("pdf.compress");
    builder.set_value(0, "quality", "70").unwrap();
    builder.output = Some("pdf".into());
    let pipeline = builder.compile(engine().registry()).unwrap();
    let yaml = recipe_yaml(&pipeline).unwrap();
    assert!(yaml.contains("version:"));
    assert!(yaml.contains("pdf.compress"));
    let parsed = Pipeline::from_recipe(&yaml).unwrap();
    assert_eq!(parsed, pipeline);
}

#[test]
fn filter_string_round_trips() {
    let mut builder = PipelineBuilder::default();
    builder.add_tool("pdf.compress");
    builder.set_value(0, "quality", "70").unwrap();
    let pipeline = builder.compile(engine().registry()).unwrap();
    let filter = pipeline.to_filter().unwrap();
    let again = Pipeline::from_filter(&filter).unwrap().to_filter().unwrap();
    assert_eq!(filter, again);
    assert!(filter.contains("pdf.compress"));
    assert!(filter.contains("quality=70"));
}

#[test]
fn unknown_tool_fails_compile() {
    let mut builder = PipelineBuilder::default();
    builder.add_tool("no.such");
    let err = builder.compile(engine().registry()).unwrap_err();
    assert_eq!(err.code, "E-TOOL-UNKNOWN");
}

#[test]
fn bad_form_value_does_not_stick_on_the_pipeline() {
    let mut session = Workbench::default();
    session
        .select_tool(engine().registry(), "pdf.compress")
        .unwrap();
    session.form_values.insert("quality".into(), "999".into());
    let err = session.push_selected(engine().registry()).unwrap_err();
    assert_eq!(err.code, "E-OPT-RANGE");
    assert!(session.pipeline.steps.is_empty());
}

#[test]
fn json_converts_to_yaml() {
    let pipeline = Pipeline {
        output: Some("yaml".into()),
        ..Pipeline::default()
    };
    let done = run_memory(
        engine(),
        br#"{"hello":"world"}"#,
        "in.json",
        &pipeline,
        Some("yaml"),
    )
    .unwrap();
    let text = text_of(done.bytes.first().unwrap());
    assert!(text.contains("hello"), "{text}");
    assert!(text.contains("world"), "{text}");
}

#[test]
fn minify_and_resize_run() {
    let pipeline = Pipeline::single("data.minify", Map::new());
    let done = run_memory(
        engine(),
        b"{\n  \"hello\": \"world\"\n}\n",
        "in.json",
        &pipeline,
        None,
    )
    .unwrap();
    let text = text_of(done.bytes.first().unwrap());
    assert!(text.contains("hello"));
    assert!(!text.contains("  "));

    let mut builder = PipelineBuilder::default();
    builder.add_tool("image.resize");
    builder.set_value(0, "scale", "1").unwrap();
    builder.output = Some("png".into());
    let pipeline = builder.compile(engine().registry()).unwrap();
    let done = run_memory(engine(), DOT_PNG, "dot.png", &pipeline, Some("png")).unwrap();
    assert!(done.bytes[0].starts_with(b"\x89PNG"));
}

#[test]
fn pdf_compress_runs() {
    let mut builder = PipelineBuilder::default();
    builder.add_tool("pdf.compress");
    builder.set_value(0, "quality", "70").unwrap();
    let pipeline = builder.compile(engine().registry()).unwrap();
    let done = run_memory(engine(), PAGE_PDF, "page.pdf", &pipeline, Some("pdf")).unwrap();
    assert!(done.bytes[0].starts_with(b"%PDF"));
}

#[test]
fn batch_reports_success_failure_and_warnings() {
    let tmp = Tmp::new("batch");
    let good = tmp.path().join("ok.json");
    let bad = tmp.path().join("bad.json");
    let mixed = tmp.path().join("mix.txt");
    std::fs::write(&good, b"{\"a\": 1}\n").unwrap();
    std::fs::write(&bad, b"{").unwrap();
    std::fs::write(&mixed, b"a\nb\r\nc\r").unwrap();

    let minify = Pipeline::single("data.minify", Map::new());
    let rows = run_batch(
        engine(),
        &[good, bad],
        &minify,
        &tmp.path().join("minified"),
    )
    .unwrap();
    assert_eq!(rows[0].status, model::BatchStatus::Ok);
    assert_eq!(rows[0].done, 1);
    assert!(!rows[0].outputs.is_empty());
    assert_eq!(rows[1].status, model::BatchStatus::Failed);
    let err = rows[1].error.as_deref().unwrap();
    assert!(err.contains("E-"), "{err}");

    let endings = Pipeline::single("text.line-endings", Map::new());
    let rows = run_batch(engine(), &[mixed], &endings, &tmp.path().join("endings")).unwrap();
    assert_eq!(rows[0].status, model::BatchStatus::Ok);
    assert!(
        rows[0]
            .warnings
            .iter()
            .any(|code| code == "W-TEXT-MIXED-ENDINGS"),
        "{:?}",
        rows[0].warnings
    );
}

#[test]
fn preview_png_is_a_data_uri() {
    let preview = preview::preview(engine(), DOT_PNG, Some("dot.png")).unwrap();
    match preview {
        Preview::Image { mime, data_uri } => {
            assert_eq!(mime, "image/png");
            assert!(data_uri.starts_with("data:image/png;base64,"));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn preview_text_snippet() {
    let preview = preview::preview(engine(), b"hello oxibench\n", Some("note.txt")).unwrap();
    match preview {
        Preview::Text { body, .. } => assert!(body.contains("hello oxibench"), "{body}"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn preview_csv_table() {
    let csv = b"name,score\nada,10\ngrace,9\n";
    let preview = preview::preview(engine(), csv, Some("scores.csv")).unwrap();
    match preview {
        Preview::Table {
            columns,
            rows,
            row_count,
            ..
        } => {
            assert_eq!(columns, ["name", "score"]);
            assert_eq!(rows[0], ["ada", "10"]);
            assert_eq!(rows[1][0], "grace");
            assert_eq!(row_count, 2);
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn preview_xlsx_round_trip_through_the_engine() {
    let csv = b"name,score\nada,10\n";
    let pipeline = Pipeline {
        output: Some("xlsx".into()),
        ..Pipeline::default()
    };
    let made = run_memory(engine(), csv, "scores.csv", &pipeline, Some("xlsx")).unwrap();
    let bytes = made.bytes.first().unwrap();
    let preview = preview::preview(engine(), bytes, Some("scores.xlsx")).unwrap();
    match preview {
        Preview::Table { columns, rows, .. } => {
            assert!(columns.iter().any(|column| column == "name"), "{columns:?}");
            assert!(
                rows.iter().any(|row| row.iter().any(|cell| cell == "ada")),
                "{rows:?}"
            );
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn preview_pdf_page_is_png() {
    let preview = preview::preview(engine(), PAGE_PDF, Some("page.pdf")).unwrap();
    match preview {
        Preview::Pages { pages, index } => {
            assert_eq!(index, 0);
            assert!(!pages.is_empty());
            assert!(
                pages[0].data_uri.starts_with("data:image/png;base64,"),
                "{:.40}",
                pages[0].data_uri
            );
            assert_eq!(preview::PREVIEW_DPI, 144);
            assert_eq!(
                preview::preview_page_options(1)
                    .get("dpi")
                    .and_then(serde_json::Value::as_u64),
                Some(144)
            );
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn preview_of_empty_input_errors() {
    let err = preview::preview(engine(), b"", Some("empty.bin")).unwrap_err();
    assert!(!err.code.is_empty());
}

#[test]
fn truncated_png_does_not_panic() {
    let mut bad = DOT_PNG[..8].to_vec();
    bad.extend_from_slice(&[0, 1, 2, 3, 4, 5]);
    let result = preview::preview(engine(), &bad, Some("bad.png"));
    assert!(
        result.is_err(),
        "a truncated PNG must not preview as success"
    );
}

#[test]
fn routes_preselect_tools_and_targets() {
    assert_eq!(
        parse_route("/transcribe").unwrap().tool_id,
        Some("ml.transcribe")
    );
    assert_eq!(parse_route("/").unwrap().path, "/");
    assert_eq!(parse_route("/probe/").unwrap().focus, Focus::Probe);
    assert_eq!(parse_route("/batch?x=1").unwrap().focus, Focus::Batch);
    assert_eq!(
        parse_route("compress-pdf").unwrap().tool_id,
        Some("pdf.compress")
    );
    assert_eq!(
        parse_route("/merge-pdf").unwrap().tool_id,
        Some("pdf.merge")
    );
    assert_eq!(
        parse_route("/docx-to-pdf").unwrap().target_format,
        Some("pdf")
    );
    assert_eq!(parse_route("/docx-to-pdf").unwrap().focus, Focus::Convert);
    assert_eq!(parse_route("/convert-image").unwrap().focus, Focus::Convert);
    assert!(parse_route("/convert-image").unwrap().tool_id.is_none());
    assert_eq!(
        parse_route("/resize-image").unwrap().tool_id,
        Some("image.resize")
    );
    assert_eq!(
        parse_route("/xlsx-to-csv").unwrap().target_format,
        Some("csv")
    );
    assert_eq!(
        parse_route("/json-to-yaml").unwrap().target_format,
        Some("yaml")
    );
    assert!(parse_route("/no-such").is_none());

    let mut builder = PipelineBuilder::default();
    builder.add_tool("data.minify");
    apply_landing(&mut builder, parse_route("/probe").unwrap());
    assert_eq!(builder.steps.len(), 1, "probe must not wipe the pipeline");

    let mut builder = PipelineBuilder::default();
    apply_landing(&mut builder, parse_route("/json-to-yaml").unwrap());
    assert!(builder.steps.is_empty());
    assert_eq!(builder.output.as_deref(), Some("yaml"));

    let mut session = Workbench::default();
    session
        .apply_route(engine().registry(), "/resize-image")
        .unwrap();
    assert_eq!(session.selected_tool.as_deref(), Some("image.resize"));
    assert!(engine().registry().get("image.resize").is_some());
}

#[test]
fn watch_folder_processes_only_new_files() {
    let tmp = Tmp::new("watch");
    let incoming = tmp.path().join("in");
    let outgoing = tmp.path().join("out");
    std::fs::create_dir(&incoming).unwrap();
    let pipeline = Pipeline::single("text.line-endings", Map::new());
    let mut watch = WatchFolder::new(&incoming, &outgoing, pipeline);
    assert_eq!(watch.prime().unwrap(), 0);

    std::fs::write(incoming.join("a.txt"), b"hello\r\n").unwrap();
    let rows = watch.poll(engine()).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].status, model::BatchStatus::Ok);
    let output = std::fs::read_to_string(rows[0].outputs.first().unwrap()).unwrap();
    assert_eq!(output, "hello\n");

    assert!(watch.poll(engine()).unwrap().is_empty());

    std::fs::write(incoming.join("b.txt"), b"next\r\n").unwrap();
    let rows = watch.poll(engine()).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "b.txt");
}

#[test]
fn watch_prime_skips_existing_files_and_missing_dirs_error() {
    let tmp = Tmp::new("watch-prime");
    let incoming = tmp.path().join("in");
    std::fs::create_dir(&incoming).unwrap();
    std::fs::write(incoming.join("old.txt"), b"old\r\n").unwrap();
    let pipeline = Pipeline::single("text.line-endings", Map::new());
    let mut watch = WatchFolder::new(&incoming, tmp.path().join("out"), pipeline);
    assert_eq!(watch.prime().unwrap(), 1);
    assert!(watch.poll(engine()).unwrap().is_empty());

    let missing = WatchFolder::new(
        tmp.path().join("nope"),
        tmp.path().join("out2"),
        Pipeline::default(),
    );
    let mut missing = missing;
    let err = missing.prime().unwrap_err();
    assert!(err.code.starts_with("E-IO"), "{}", err.code);
}

#[test]
fn multi_file_open_reorders_and_removes() {
    let mut session = Workbench::default();
    session
        .add_files(
            engine(),
            vec![
                ("a.json".into(), br#"{"a":1}"#.to_vec(), None),
                ("b.json".into(), br#"{"b":2}"#.to_vec(), None),
            ],
        )
        .unwrap();
    assert_eq!(session.files.len(), 2);
    assert_eq!(session.active_index, 0);
    assert_eq!(session.name, "a.json");
    assert!(session.move_file(1, -1));
    assert_eq!(session.files[0].name, "b.json");
    assert_eq!(session.files[1].name, "a.json");
    assert_eq!(session.active_index, 1);
    assert!(session.remove_file(engine(), 1).unwrap());
    assert_eq!(session.files.len(), 1);
    assert_eq!(session.name, "b.json");
    session
        .add_files(
            engine(),
            vec![("c.json".into(), br#"{"c":3}"#.to_vec(), None)],
        )
        .unwrap();
    assert_eq!(session.files.len(), 2);
    assert_eq!(session.active_index, 1);
    assert_eq!(session.name, "c.json");
    assert!(!session.move_file(0, -1));
    assert!(!session.remove_file(engine(), 9).unwrap());
}

#[test]
fn memory_run_keeps_named_artifacts_for_save() {
    let pipeline = Pipeline {
        output: Some("yaml".into()),
        ..Pipeline::default()
    };
    let done = run_memory(
        engine(),
        br#"{"hello":"world"}"#,
        "in.json",
        &pipeline,
        Some("yaml"),
    )
    .unwrap();
    assert_eq!(done.artifacts.len(), 1);
    assert_eq!(done.artifacts[0].bytes, done.bytes[0]);
    assert_eq!(done.artifacts[0].size, done.artifacts[0].bytes.len() as u64);
    assert!(
        done.artifacts[0].format == "yaml" || done.artifacts[0].name.ends_with(".yaml"),
        "{:?}",
        done.artifacts[0].name
    );
    let before = br#"{"hello":"world"}"#.len() as u64;
    let mut session = Workbench::default();
    session.store_run(done, before);
    assert_eq!(session.outputs.len(), 1);
    assert_eq!(session.notice_level, NoticeLevel::Success);
    assert_eq!(session.notice_level.class(), "ob-status ob-status--clean");
    assert!(session.notice.as_deref().unwrap().contains("→"));
    let tmp = Tmp::new("save");
    let path = tmp.path().join(&session.outputs[0].name);
    write_bytes_atomic(&path, &session.outputs[0].bytes).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), session.outputs[0].bytes);
    let (cmd, args) = reveal_args(&path);
    if cfg!(target_os = "macos") {
        assert_eq!(cmd, "open");
        assert_eq!(args.first().map(String::as_str), Some("-R"));
    } else if cfg!(target_os = "windows") {
        assert_eq!(cmd, "explorer");
    } else {
        assert_eq!(cmd, "xdg-open");
    }
}

#[test]
fn human_sizes_use_binary_units() {
    assert_eq!(format_bytes(0), "0 B");
    assert_eq!(format_bytes(1024), "1.0 KB");
    assert_eq!(format_bytes(2_621_440), "2.5 MB");
    assert_eq!(format_bytes(626_688), "612.0 KB");
    let change = size_change(2_621_440, 626_688);
    assert!(change.contains("2.5 MB"), "{change}");
    assert!(change.contains("612.0 KB"), "{change}");
    assert!(change.contains('→'), "{change}");
    assert!(change.contains('%'), "{change}");
    assert_eq!(
        default_batch_dir(Path::new("/tmp/docs/a.pdf")),
        PathBuf::from("/tmp/docs/oxibench-out")
    );
}

#[test]
fn convert_targets_are_only_planner_reachable() {
    let registry = engine().registry();
    let groups = actions_for(registry, "json").unwrap();
    let from = oxi::Kind::Format(oxi::FormatId::from_id("json").unwrap());
    let reachable: Vec<String> = oxi::planner::reachable(registry, from)
        .into_iter()
        .filter_map(|(kind, _)| match kind {
            oxi::Kind::Format(id) => Some(id.as_str().to_string()),
            _ => None,
        })
        .collect();
    let shown: Vec<String> = groups
        .targets
        .iter()
        .map(|target| target.format.clone())
        .collect();
    assert_eq!(shown, reachable);
    assert!(shown.iter().any(|format| format == "yaml"));
}

#[test]
fn landing_route_auto_arms_one_tool() {
    let mut session = Workbench::default();
    session
        .apply_route(engine().registry(), "/compress-pdf")
        .unwrap();
    assert!(session.armed);
    session.form_values.insert("quality".into(), "70".into());
    let pipeline = session.armed_pipeline(engine().registry()).unwrap();
    assert_eq!(pipeline.steps.len(), 1);
    assert_eq!(pipeline.steps[0].tool, "pdf.compress");
    assert_eq!(
        pipeline.steps[0]
            .opts
            .get("quality")
            .and_then(serde_json::Value::as_u64),
        Some(70)
    );
    session
        .open_bytes(engine(), "page.pdf", PAGE_PDF.to_vec())
        .unwrap();
    let done = run_memory(
        engine(),
        &session.bytes,
        &session.name,
        &pipeline,
        Some("pdf"),
    )
    .unwrap();
    assert!(done.artifacts[0].bytes.starts_with(b"%PDF"));
    assert_eq!(tool_label("pdf.compress"), "Compress PDF");
    assert_eq!(option_label("quality"), "Quality");
}

#[test]
fn merge_uses_every_open_file_in_order() {
    let mut session = Workbench::default();
    session
        .add_files(
            engine(),
            vec![
                ("a.pdf".into(), PAGE_PDF.to_vec(), None),
                ("b.pdf".into(), PAGE_PDF.to_vec(), None),
            ],
        )
        .unwrap();
    session.arm_tool(engine().registry(), "pdf.merge").unwrap();
    let pipeline = session.armed_pipeline(engine().registry()).unwrap();
    assert!(pipeline_uses_every_file(engine().registry(), &pipeline));
    let inputs = session.conversion_inputs(engine().registry(), &pipeline);
    assert_eq!(inputs.len(), 2);
    assert_eq!(inputs[0].1, "a.pdf");
    assert_eq!(inputs[1].1, "b.pdf");
    let done = run_memory_live(
        engine(),
        &inputs,
        &pipeline,
        Some("pdf"),
        &oxi::CancelToken::new(),
        progress_ignore(),
    )
    .unwrap();
    assert!(done.artifacts[0].bytes.starts_with(b"%PDF"));
}

#[test]
fn background_run_reports_progress_and_cancel_stops_it() {
    let pipeline = Pipeline::single("data.minify", serde_json::Map::new());
    let (cancel, rx) = spawn_memory_run(
        engine(),
        vec![(b"{\n  \"a\": 1\n}\n".to_vec(), "in.json".into())],
        pipeline,
        None,
    );
    assert!(!cancel.is_cancelled());
    let mut saw_progress = false;
    let mut finished = None;
    while let Ok(update) = rx.recv_timeout(std::time::Duration::from_secs(30)) {
        match update {
            RunUpdate::Progress { .. } => saw_progress = true,
            RunUpdate::Finished(result) => {
                finished = Some(result);
                break;
            }
        }
    }
    assert!(saw_progress);
    let done = finished.expect("finished").expect("ok");
    assert!(!done.artifacts.is_empty());

    let token = oxi::CancelToken::new();
    token.cancel();
    let err = run_memory_live(
        engine(),
        &[(b"{}".to_vec(), "a.json".into())],
        &Pipeline::default(),
        Some("yaml"),
        &token,
        progress_ignore(),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-CANCELLED");
}

#[test]
fn office_and_large_image_previews_are_not_dumps() {
    let md = b"# Hello\n\nA short note for the preview.\n";
    let to_docx = Pipeline {
        output: Some("docx".into()),
        ..Pipeline::default()
    };
    let docx = run_memory(engine(), md, "note.md", &to_docx, Some("docx")).unwrap();
    let docx_bytes = docx.bytes.first().unwrap();
    assert!(
        docx_bytes.starts_with(b"PK"),
        "the fixture should be a real docx package"
    );
    let preview = preview::preview(engine(), docx_bytes, Some("note.docx")).unwrap();
    assert_not_zip_dump(&preview);

    let to_pptx = Pipeline {
        output: Some("pptx".into()),
        ..Pipeline::default()
    };
    if let Ok(pptx) = run_memory(engine(), md, "note.md", &to_pptx, Some("pptx"))
        && let Some(bytes) = pptx.bytes.first()
    {
        let preview = preview::preview(engine(), bytes, Some("note.pptx")).unwrap();
        assert_not_zip_dump(&preview);
    }

    let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#f27842"/></svg>"##;
    let preview = preview::preview(engine(), svg, Some("mark.svg")).unwrap();
    match preview {
        Preview::Image { mime, data_uri } => {
            assert_eq!(mime, "image/png");
            assert!(data_uri.starts_with("data:image/png;base64,"));
        }
        other => panic!("svg preview {other:?}"),
    }

    let bmp = solid_bmp(1200, 700);
    assert!(bmp.len() > preview::MAX_INLINE);
    let preview = preview::preview(engine(), &bmp, Some("wide.bmp")).unwrap();
    match preview {
        Preview::Image { data_uri, .. } => {
            assert!(data_uri.starts_with("data:image/"));
        }
        other => panic!("large image preview {other:?}"),
    }
}

fn assert_not_zip_dump(preview: &Preview) {
    match preview {
        Preview::Pages { pages, .. } => assert!(!pages.is_empty()),
        Preview::Text { body, .. } => {
            assert!(!body.starts_with("PK"), "raw zip dumped: {body:.20}");
            assert!(body.to_ascii_lowercase().contains("hello") || !body.is_empty());
        }
        other => panic!("document preview {other:?}"),
    }
}

fn solid_bmp(width: u32, height: u32) -> Vec<u8> {
    let row = (width.saturating_mul(3)) as usize;
    let pad = (4 - (row % 4)) % 4;
    let stride = row + pad;
    let pixels = stride.saturating_mul(height as usize);
    let file_size = 54usize.saturating_add(pixels);
    let mut out = Vec::with_capacity(file_size);
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&(file_size as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&54u32.to_le_bytes());
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&24u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(pixels as u32).to_le_bytes());
    out.extend_from_slice(&[0u8; 16]);
    let blank = vec![0u8; stride];
    for _ in 0..height {
        out.extend_from_slice(&blank);
    }
    out
}

#[test]
fn archive_preview_is_a_file_list() {
    let pipeline = Pipeline::single("archive.create", serde_json::Map::new());
    let made = run_memory(
        engine(),
        b"hello archive\n",
        "note.txt",
        &pipeline,
        Some("zip"),
    )
    .unwrap();
    let bytes = made.bytes.first().unwrap();
    let preview = preview::preview(engine(), bytes, Some("notes.zip")).unwrap();
    match preview {
        Preview::Archive { entries } => {
            assert!(
                entries.iter().any(|entry| entry.path.contains("note")),
                "{entries:?}"
            );
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn batch_writes_stem_names_under_the_output_dir() {
    let tmp = Tmp::new("batch-names");
    let good = tmp.path().join("ok.json");
    std::fs::write(&good, b"{\"a\": 1}\n").unwrap();
    let minify = Pipeline::single("data.minify", serde_json::Map::new());
    let dir = default_batch_dir(&good);
    let rows = run_batch(engine(), &[good], &minify, &dir).unwrap();
    assert_eq!(rows[0].status, model::BatchStatus::Ok);
    let output = rows[0].outputs.first().unwrap();
    assert!(output.ends_with("ok.json"), "{output}");
    assert!(!output.contains("/000"), "{output}");
    assert!(dir.ends_with("oxibench-out"));
}

#[test]
fn watch_session_pauses_and_resumes() {
    assert_eq!(POLL_EVERY, std::time::Duration::from_secs(2));
    let tmp = Tmp::new("watch-session");
    let incoming = tmp.path().join("in");
    let outgoing = tmp.path().join("out");
    std::fs::create_dir(&incoming).unwrap();
    let pipeline = Pipeline::single("text.line-endings", serde_json::Map::new());
    let mut session = WatchSession::default();
    session.configure(incoming.to_string_lossy(), outgoing.to_string_lossy());
    session.start(pipeline).unwrap();
    assert!(session.is_active());
    std::fs::write(incoming.join("a.txt"), b"hello\r\n").unwrap();
    let rows = session.tick(engine()).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(!session.log.is_empty());
    session.stop();
    std::fs::write(incoming.join("b.txt"), b"next\r\n").unwrap();
    assert!(session.tick(engine()).unwrap().is_empty());
    session.resume().unwrap();
    let rows = session.tick(engine()).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "b.txt");
}

#[test]
fn service_worker_does_not_precache_a_missing_index() {
    let worker = include_str!("../public/sw.js");
    assert!(!worker.contains("index.html"));
    assert!(worker.contains("favicon.svg"));
    let manifest = include_str!("../public/manifest.webmanifest");
    assert!(manifest.contains("icon-pwa-512.svg"));
    assert!(manifest.contains("icon-pwa-maskable-512.svg"));
}

#[test]
fn apple_and_new_tools_have_human_labels() {
    assert_eq!(tool_label("apple.ocr"), "Apple Vision OCR");
    assert_eq!(tool_label("apple.ocr-pdf"), "OCR to Searchable PDF");
    assert_eq!(tool_label("apple.ocr-doc"), "OCR to Word / Markdown");
    assert_eq!(tool_label("apple.remove-bg"), "Remove Background");
    assert_eq!(tool_label("apple.barcode"), "Scan QR / Barcodes");
    assert_eq!(tool_label("pdf.to-svg"), "PDF to SVG Pages");
    for id in [
        "office.strip",
        "slides.strip",
        "sheet.strip",
        "archive.strip",
    ] {
        assert_eq!(tool_label(id), "Strip Metadata", "{id}");
    }
    // Unlisted ids still fall back to the generic rule.
    assert_eq!(tool_label("pdf.compress"), "Compress PDF");
    assert_eq!(tool_label("image.resize"), "Resize Image");
    assert_eq!(tool_label("apple.unknown-verb"), "Unknown Verb");
}

#[test]
fn vision_option_labels_are_human() {
    assert_eq!(option_label("correction"), "Language correction");
    assert_eq!(option_label("languages"), "Languages");
    assert_eq!(option_label("threshold"), "Edge threshold");
    assert_eq!(option_label("background"), "Background color");
    assert_eq!(option_label("level"), "Compression");
    assert_eq!(
        option_label_for(Some("pdf.compress"), "level"),
        "Compression"
    );
    assert_eq!(option_label_for(None, "level"), "Compression");
    assert_eq!(option_label_for(Some("apple.ocr"), "level"), "Accuracy");
    assert_eq!(option_label_for(Some("apple.ocr-pdf"), "level"), "Accuracy");
    assert_eq!(option_label_for(Some("apple.ocr"), "dpi"), "Resolution");
    assert_eq!(
        option_label_for(Some("apple.ocr"), "x_unknown"),
        "X Unknown"
    );
}

#[test]
fn ocr_and_remove_bg_routes_arm_a_registered_tool_or_fall_back() {
    let registry = engine().registry();
    for (path, primary, alternate) in [
        ("/ocr", "apple.ocr-pdf", "ml.ocr"),
        ("/remove-bg/", "apple.remove-bg", "ml.remove-background"),
    ] {
        let landing = parse_route(path).unwrap();
        assert_eq!(landing.tool_id, Some(primary));
        assert_eq!(landing.alternates, &[alternate]);
        let expected = [primary, alternate]
            .into_iter()
            .find(|id| registry.get(id).is_some());
        assert_eq!(resolve_tool(registry, landing), expected);

        let mut session = Workbench::default();
        session.apply_route(registry, path).unwrap();
        assert_eq!(session.landing_path, landing.path);
        assert_eq!(session.selected_tool.as_deref(), expected, "{path}");
        match expected {
            Some(_) => {
                assert!(session.armed);
                assert!(session.notice.is_none());
            }
            None => {
                assert!(!session.armed, "a missing tool must not arm export");
                assert!(session.form.is_empty());
                assert_eq!(session.notice_level, NoticeLevel::Warning);
                assert!(session.notice.as_deref().unwrap().contains("not available"));
            }
        }
    }
    let vision: Vec<&str> = vision_landings(registry)
        .iter()
        .map(|landing| landing.path)
        .collect();
    let has_vision = registry.get("apple.ocr-pdf").is_some() || registry.get("ml.ocr").is_some();
    assert_eq!(vision.is_empty(), !has_vision, "{vision:?}");
    let vec_landing = parse_route("/vectorize").expect("/vectorize route");
    assert_eq!(vec_landing.tool_id, Some("image.trace"));
    assert_eq!(vec_landing.target_format, Some("svg"));
}

#[test]
fn json_never_offers_apple_tools() {
    let groups = actions_for(engine().registry(), "json").unwrap();
    assert!(
        groups.iter().all(|action| !action.id.starts_with("apple.")),
        "{:?}",
        groups.iter().map(|a| a.id.as_str()).collect::<Vec<_>>()
    );
}

#[cfg(target_os = "macos")]
#[test]
fn apple_actions_scope_to_images_and_pdfs_on_macos() {
    let registry = engine().registry();
    for id in [
        "apple.ocr",
        "apple.ocr-pdf",
        "apple.ocr-doc",
        "apple.remove-bg",
        "apple.barcode",
    ] {
        assert!(registry.get(id).is_some(), "{id} not registered");
    }
    let png = actions_for(registry, "png").unwrap();
    for id in [
        "apple.ocr",
        "apple.ocr-pdf",
        "apple.remove-bg",
        "apple.barcode",
    ] {
        assert!(png.contains(id), "png lacks {id}");
    }
    assert!(png.extract.iter().any(|a| a.id == "apple.ocr"));
    assert!(png.edit.iter().any(|a| a.id == "apple.remove-bg"));

    let pdf = actions_for(registry, "pdf").unwrap();
    for id in ["apple.ocr", "apple.ocr-pdf", "apple.ocr-doc"] {
        assert!(pdf.contains(id), "pdf lacks {id}");
    }
    assert!(!pdf.contains("apple.remove-bg"));
    assert!(!pdf.contains("apple.barcode"));

    let csv = actions_for(registry, "csv").unwrap();
    assert!(csv.iter().all(|action| !action.id.starts_with("apple.")));

    let paths: Vec<&str> = vision_landings(registry)
        .iter()
        .map(|landing| landing.path)
        .collect();
    if registry.get("ml.transcribe").is_some() {
        assert_eq!(paths, ["/ocr", "/remove-bg", "/transcribe"]);
    } else {
        assert_eq!(paths, ["/ocr", "/remove-bg"]);
    }
}

fn artifact(name: &str, format: &str, bytes: &[u8]) -> OutputArtifact {
    OutputArtifact {
        name: name.into(),
        format: format.into(),
        bytes: bytes.to_vec(),
        size: bytes.len() as u64,
        from_inspect: false,
    }
}

/// The JSON report of an inspect tool (OCR, barcode scan), as `run_memory` builds it.
fn inspect_artifact(name: &str, bytes: &[u8]) -> OutputArtifact {
    OutputArtifact {
        from_inspect: true,
        ..artifact(name, "json", bytes)
    }
}

#[test]
fn ocr_and_barcode_results_read_as_text() {
    let ocr = inspect_artifact(
        "scan.json",
        br#"{"engine":"apple-vision","page_count":1,"text":"  Hello\nWorld  ","pages":[]}"#,
    );
    let found = readable_result(std::slice::from_ref(&ocr)).unwrap();
    assert_eq!(found.title, "Extracted text");
    assert_eq!(found.text, "Hello\nWorld");

    let blank = inspect_artifact("scan.json", br#"{"text":"   ","pages":[]}"#);
    assert_eq!(readable_result(&[blank]).unwrap().text, "No text found.");

    let codes = inspect_artifact(
        "codes.json",
        br#"{"count":2,"barcodes":[{"symbology":"qr","payload":"https://example.com"},{"symbology":"ean13","payload":"4006381333931"}]}"#,
    );
    let found = readable_result(&[codes]).unwrap();
    assert_eq!(found.title, "Scanned codes");
    assert_eq!(found.text, "QR: https://example.com\nEAN13: 4006381333931");

    let none = inspect_artifact("codes.json", br#"{"count":0,"barcodes":[]}"#);
    assert_eq!(
        readable_result(&[none]).unwrap().text,
        "No QR codes or barcodes found."
    );

    let txt = artifact("page.txt", "txt", b"plain words\n");
    assert_eq!(readable_result(&[txt]).unwrap().text, "plain words");
    let md = artifact("notes.md", "md", b"# Title\n\nBody\n");
    let found = readable_result(&[md]).unwrap();
    assert_eq!(found.title, "Markdown");
    assert_eq!(found.text, "# Title\n\nBody");
}

#[test]
fn json_conversion_with_text_key_is_not_an_ocr_card() {
    // A converted JSON document that happens to carry `text` or `barcodes`.
    let converted = artifact("doc.json", "json", br#"{"text":"hello"}"#);
    assert!(!converted.from_inspect);
    assert!(readable_result(std::slice::from_ref(&converted)).is_none());
    let codes = artifact("doc.json", "json", br#"{"barcodes":[{"payload":"x"}]}"#);
    assert!(readable_result(&[codes]).is_none());

    // The same bytes from an inspect tool are OCR text.
    let scanned = inspect_artifact("scan.json", br#"{"text":"hello"}"#);
    let found = readable_result(&[scanned]).unwrap();
    assert_eq!(found.title, "Extracted text");
    assert_eq!(found.text, "hello");

    // store_run keeps the file preview for the conversion.
    let mut session = Workbench::default();
    session.store_run(
        MemoryRun {
            bytes: vec![converted.bytes.clone()],
            warnings: Vec::new(),
            artifacts: vec![converted],
        },
        1,
    );
    assert!(session.output_text.is_none());
}

#[test]
fn ordinary_and_hostile_outputs_are_not_readable_results() {
    // A JSON conversion keeps its file preview.
    let plain = artifact("out.json", "json", br#"{"hello":"world"}"#);
    assert!(readable_result(&[plain]).is_none());
    // Several outputs are files to save, not one text.
    let a = artifact("a.json", "json", br#"{"text":"a"}"#);
    let b = artifact("b.json", "json", br#"{"text":"b"}"#);
    assert!(readable_result(&[a, b]).is_none());
    // Truncated JSON, invalid UTF-8, a wrong-typed field and binary bytes never panic.
    let plain = inspect_artifact("out.json", br#"{"hello":"world"}"#);
    assert!(readable_result(&[plain]).is_none());
    for bytes in [
        &br#"{"text":"unterminated"#[..],
        &[0xFF, 0xFE, b'{', 0x00][..],
        &br#"{"text":42}"#[..],
        &br#"{"barcodes":"nope"}"#[..],
        DOT_PNG,
        &b""[..],
    ] {
        let item = inspect_artifact("x.json", bytes);
        assert!(readable_result(&[item]).is_none(), "{bytes:?}");
    }
    assert!(readable_result(&[]).is_none());
}

#[test]
fn store_run_keeps_readable_text_and_reopen_clears_it() {
    let run = MemoryRun {
        bytes: vec![br#"{"text":"Invoice 42"}"#.to_vec()],
        warnings: Vec::new(),
        artifacts: vec![inspect_artifact("scan.json", br#"{"text":"Invoice 42"}"#)],
    };
    let mut session = Workbench::default();
    session
        .open_bytes(engine(), "dot.png", DOT_PNG.to_vec())
        .unwrap();
    session.store_run(run, DOT_PNG.len() as u64);
    assert_eq!(
        session.output_text.as_ref().map(|r| r.text.as_str()),
        Some("Invoice 42")
    );
    session
        .open_bytes(engine(), "dot.png", DOT_PNG.to_vec())
        .unwrap();
    assert!(session.output_text.is_none());
}

fn paged(count: u32, index: usize) -> Workbench {
    let pages = (1..=count)
        .map(|number| preview::PageShot {
            number,
            data_uri: String::new(),
        })
        .collect();
    Workbench {
        preview: Some(Preview::Pages { pages, index }),
        ..Workbench::default()
    }
}

#[test]
fn keyboard_shortcuts_follow_session_state() {
    let mut session = paged(3, 0);
    assert_eq!(shortcut_for("ArrowLeft", false, false, &session), None);
    assert_eq!(
        shortcut_for("ArrowRight", false, false, &session),
        Some(Shortcut::NextPage)
    );
    assert_eq!(shortcut_for("ArrowRight", false, true, &session), None);
    assert_eq!(shortcut_for("ArrowRight", true, false, &session), None);
    assert!(session.step_page(1));
    assert!(session.step_page(1));
    assert!(!session.step_page(1), "past the last page");
    assert_eq!(shortcut_for("ArrowRight", false, false, &session), None);
    assert_eq!(
        shortcut_for("ArrowLeft", false, false, &session),
        Some(Shortcut::PrevPage)
    );
    assert!(!session.step_page(isize::MIN), "underflow is ignored");

    // Export needs a file and an idle session.
    assert_eq!(shortcut_for("Enter", true, false, &session), None);
    session
        .open_bytes(engine(), "dot.png", DOT_PNG.to_vec())
        .unwrap();
    assert_eq!(shortcut_for("Enter", false, false, &session), None);
    assert_eq!(
        shortcut_for("Enter", true, false, &session),
        Some(Shortcut::Export)
    );
    assert_eq!(
        shortcut_for("Enter", true, true, &session),
        Some(Shortcut::Export)
    );
    assert_eq!(shortcut_for("Escape", false, false, &session), None);
    session.running = true;
    assert_eq!(shortcut_for("Enter", true, false, &session), None);
    assert_eq!(
        shortcut_for("Escape", false, false, &session),
        Some(Shortcut::Cancel)
    );
    assert_eq!(shortcut_for("q", true, false, &session), None);

    // No paged preview: arrows do nothing.
    let mut plain = Workbench::default();
    assert_eq!(shortcut_for("ArrowRight", false, false, &plain), None);
    assert!(!plain.step_page(1));
}

#[cfg(target_os = "macos")]
#[test]
fn real_apple_ocr_and_barcode_runs_show_readable_text() {
    let image = solid_bmp(64, 64);
    for id in ["apple.ocr", "apple.barcode"] {
        let mut session = Workbench::default();
        session
            .open_bytes(engine(), "plain.bmp", image.clone())
            .unwrap();
        session.arm_tool(engine().registry(), id).unwrap();
        let pipeline = session.armed_pipeline(engine().registry()).unwrap();
        let run = run_memory(engine(), &image, "plain.bmp", &pipeline, None).unwrap();
        session.store_run(run, image.len() as u64);
        let found = session.output_text.as_ref().expect(id);
        assert!(!found.text.is_empty(), "{id}");
    }
}

#[test]
fn inspect_results_become_a_named_json_artifact() {
    let data = br#"{"a":1}"#;
    let mut builder = PipelineBuilder::default();
    builder.add_tool("crypto.hash");
    let pipeline = builder.compile(engine().registry()).unwrap();
    let run = run_memory(engine(), data, "notes/in.json", &pipeline, None).unwrap();
    assert_eq!(run.artifacts.len(), 1, "{:?}", run.artifacts);
    let artifact = &run.artifacts[0];
    assert_eq!(artifact.name, "in-hash.json");
    assert_eq!(artifact.format, "json");
    assert_eq!(artifact.size, artifact.bytes.len() as u64);
    assert!(artifact.from_inspect, "inspect reports are flagged");
    let parsed: Json = serde_json::from_slice(&artifact.bytes).unwrap();
    assert!(parsed.is_object(), "{parsed}");
    // A hash report is JSON to save, not OCR text.
    assert!(readable_result(&run.artifacts).is_none());
}

#[test]
fn sound_snippets_are_guarded_js_and_respect_mute() {
    for cue in Sound::ALL {
        assert!(
            sound_js(cue, false).is_none(),
            "{} plays while muted",
            cue.name()
        );
        let js = sound_js(cue, true).unwrap();
        // Wrapped so a webview without audio never throws.
        assert!(js.starts_with("try{"), "{js}");
        assert!(js.ends_with("}catch(e){}"), "{js}");
        assert!(js.contains("AudioContext"), "{js}");
        assert!(js.contains("if(!A)return;"), "{js}");
        // Balanced brackets and no Rust formatting leftovers.
        for (open, close) in [('(', ')'), ('{', '}'), ('[', ']')] {
            assert_eq!(
                js.matches(open).count(),
                js.matches(close).count(),
                "{open}{close} in {js}"
            );
        }
        assert!(!js.contains("NaN") && !js.contains("inf"), "{js}");
        // One parameter tuple per note.
        let notes = cue.notes();
        assert!(!notes.is_empty());
        assert_eq!(
            js.matches("\"sine\"").count() + js.matches("\"triangle\"").count(),
            notes.len()
        );
        for note in notes {
            assert!(
                note.gain > 0.0 && note.gain <= 0.05,
                "{} is too loud",
                cue.name()
            );
            assert!(note.length_ms > 0 && note.length_ms <= 160);
        }
        assert!(
            cue.length_ms() <= 160,
            "{} lasts {}ms",
            cue.name(),
            cue.length_ms()
        );
    }
    // The spec'd pitches.
    let click = sound_js(Sound::Click, true).unwrap();
    assert!(
        click.contains("[880.00,620.00,0.000,0.018,0.0300,"),
        "{click}"
    );
    let success = sound_js(Sound::Success, true).unwrap();
    assert!(
        success.contains("[523.25,") && success.contains("[783.99,"),
        "{success}"
    );
    assert_eq!(Sound::Success.length_ms(), 160);
    let error = sound_js(Sound::Error, true).unwrap();
    assert!(
        error.contains("[190.00,140.00,0.000,0.090,0.0450,"),
        "{error}"
    );
}

#[test]
fn sound_preference_round_trips_and_defaults_on() {
    assert!(sound::store_pref_js(false).contains(r#"setItem("oxibench.sound","off")"#));
    assert!(sound::store_pref_js(true).contains(r#"setItem("oxibench.sound","on")"#));
    assert!(sound::load_pref_js().starts_with("try{return localStorage.getItem("));
    assert!(sound::parse_pref(&Json::Null));
    assert!(sound::parse_pref(&Json::String("on".into())));
    assert!(!sound::parse_pref(&Json::String("off".into())));
    assert!(!sound::parse_pref(&Json::String(" false ".into())));
    // Garbage in storage never mutes the app.
    assert!(sound::parse_pref(&Json::from(42)));
    assert!(sound::parse_pref(&Json::String("\u{0}<script>".into())));
}

#[test]
fn session_cues_success_error_once_each() {
    let mut session = Workbench::default();
    assert_eq!((session.sound, session.sound_seq), (None, 0));
    session.store_run(
        MemoryRun {
            bytes: Vec::new(),
            warnings: Vec::new(),
            artifacts: vec![artifact("a.png", "png", DOT_PNG)],
        },
        1,
    );
    assert_eq!(
        (session.sound, session.sound_seq),
        (Some(Sound::Success), 1)
    );
    session.fail(&oxi::OxiError::corrupt("E-UI-TEST", "bad"));
    assert_eq!((session.sound, session.sound_seq), (Some(Sound::Error), 2));
    // A cancel already played its own cue from the button.
    session.fail(&oxi::OxiError::cancelled());
    assert_eq!(session.sound_seq, 2);
}

#[test]
fn every_input_keeps_its_arrow_keys() {
    // Fields own the arrow keys: the root shortcut handler never sees them.
    for key in ["ArrowLeft", "ArrowRight"] {
        assert!(field_owns_key(key));
    }
    assert!(!field_owns_key("Enter") && !field_owns_key("Escape"));
    let session = paged(3, 1);
    for key in ["ArrowLeft", "ArrowRight"] {
        assert!(shortcut_for(key, false, false, &session).is_some());
        assert_eq!(shortcut_for(key, false, true, &session), None, "{key}");
    }

    // Every input, textarea and select in the view stops the keys it owns.
    let view = include_str!("components/workbench.rs");
    let mut seen = 0;
    for tag in ["input {", "textarea {", "select {"] {
        for (at, _) in view.match_indices(tag) {
            // The element's own block: from its `{` to the matching `}`.
            let body = &view[at..];
            let mut depth = 0usize;
            let mut end = body.len();
            for (i, ch) in body.char_indices() {
                match ch {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            end = i;
                            break;
                        }
                    }
                    _ => {}
                }
            }
            assert!(
                body[..end].contains("onkeydown: keep_arrows"),
                "{tag} at byte {at} lets arrows turn the page"
            );
            seen += 1;
        }
    }
    assert!(seen >= 4, "found {seen} fields");
}

#[test]
fn convert_buttons_and_tool_names_read_as_words() {
    for (format, label) in [
        ("json", "JSON"),
        ("yaml", "YAML"),
        ("jpeg", "JPEG"),
        ("webp", "WebP"),
        ("docx", "DOCX"),
        ("markdown", "Markdown"),
    ] {
        assert_eq!(crate::present::format_label(format), label);
    }
    assert_eq!(tool_label("pdf.to-pdfa"), "Convert to PDF/A");
    assert_eq!(tool_label("pdf.from-images"), "Images to PDF");
    assert_eq!(tool_label("text.encoding-convert"), "Convert text encoding");
}

#[test]
fn a_file_is_only_offered_tools_that_read_it() {
    let ids = |format: &str| -> Vec<String> {
        let g = actions_for(engine().registry(), format).unwrap();
        [g.convert, g.edit, g.organize, g.secure, g.extract]
            .into_iter()
            .flatten()
            .map(|action| action.id)
            .collect()
    };
    let pdf = ids("pdf");
    for wrong in [
        "font.split",
        "data.format",
        "archive.test",
        "image.compress",
        "text.diff",
        "office.strip",
    ] {
        assert!(
            !pdf.iter().any(|id| id == wrong),
            "{wrong} offered for a PDF"
        );
    }
    for right in ["pdf.compress", "archive.create", "crypto.encrypt"] {
        assert!(
            pdf.iter().any(|id| id == right),
            "{right} missing for a PDF"
        );
    }
    assert!(!pdf.iter().any(|id| id == "pdf.from-images"));
    assert!(ids("png").iter().any(|id| id == "pdf.from-images"));
    assert!(ids("ttf").iter().any(|id| id == "font.split"));
    assert!(ids("json").iter().any(|id| id == "data.format"));
    assert!(ids("markdown").iter().any(|id| id == "text.normalize"));
}

#[test]
fn a_suggested_output_never_overwrites_the_input() {
    let same = oxi::Pipeline::default();
    assert_eq!(
        crate::cli_gen::output_beside("report.pdf", &same),
        "report-out.pdf"
    );
}
