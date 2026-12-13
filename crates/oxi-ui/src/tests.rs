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
        Preview::Table { columns, rows } => {
            assert_eq!(columns, ["name", "score"]);
            assert_eq!(rows[0], ["ada", "10"]);
            assert_eq!(rows[1][0], "grace");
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
        Preview::Table { columns, rows } => {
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
        Preview::Page { data_uri } => {
            assert!(
                data_uri.starts_with("data:image/png;base64,"),
                "{data_uri:.40}"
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
    assert_eq!(routes::landings().len(), 10);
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
