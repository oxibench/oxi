//! Engine tests against a toy registry, independent of the family crates.

use super::*;
use oxi_core::event::CollectReporter;
use oxi_core::format::{JSON, TXT, YAML};
use oxi_core::ir::Data;
use oxi_core::{IrKind, OptionSchema, Options, Signature, ToolOptions};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

// ------------------------------------------------------------ toy tools

fn text_of(v: &Value) -> String {
    String::from_utf8_lossy(&v.as_blob().unwrap().data).into_owned()
}

macro_rules! toy {
    ($name:ident, $id:literal, $sig:expr, $(options: $options:ty,)? |$ctx:ident, $inputs:ident, $opts:ident| $body:block) => {
        struct $name;
        impl Tool for $name {
            fn id(&self) -> &'static str {
                $id
            }
            fn summary(&self) -> &'static str {
                "toy"
            }
            fn signature(&self) -> Signature {
                $sig
            }
            $(fn options(&self) -> &'static OptionSchema {
                <$options>::schema()
            })?
            #[allow(unused_variables)]
            fn run(&self, $ctx: &Ctx, $inputs: Vec<Value>, $opts: &Options) -> Result<Vec<Value>> {
                $body
            }
        }
    };
}

#[derive(oxi_core::ToolOptions)]
struct JsonOpts {
    /// End with a newline
    newline: bool,
}
#[derive(oxi_core::ToolOptions)]
#[allow(dead_code)]
struct YamlOpts {
    /// Flow style
    flow: bool,
}

toy!(
    DecTxt,
    "text.decode.txt",
    Signature::decode(TXT, IrKind::Data),
    |ctx, inputs, opts| { Ok(vec![Data::String(text_of(&inputs[0])).into()]) }
);
toy!(
    EncJson,
    "data.encode.json",
    Signature::encode(IrKind::Data, JSON),
    options: JsonOpts,
    |ctx, inputs, opts| {
        let j: serde_json::Value = inputs[0].as_data()?.clone().into();
        let mut text = j.to_string();
        if JsonOpts::from_options(opts)?.newline {
            text.push('\n');
        }
        Ok(vec![Blob::new(text.into_bytes(), JSON).into()])
    }
);
toy!(
    DecJson,
    "data.decode.json",
    Signature::decode(JSON, IrKind::Data),
    |ctx, inputs, opts| {
        let j: serde_json::Value = serde_json::from_slice(&inputs[0].as_blob()?.data)
            .map_err(|e| OxiError::corrupt("E-DATA-JSON", e.to_string()))?;
        Ok(vec![Data::from(j).into()])
    }
);
toy!(
    EncYaml,
    "data.encode.yaml",
    Signature::encode(IrKind::Data, YAML),
    options: YamlOpts,
    |ctx, inputs, opts| {
        let j: serde_json::Value = inputs[0].as_data()?.clone().into();
        Ok(vec![
            Blob::new(format!("v: {j}\n").into_bytes(), YAML).into(),
        ])
    }
);
toy!(
    DecYaml,
    "data.decode.yaml",
    Signature::decode(YAML, IrKind::Data),
    |ctx, inputs, opts| {
        let s = text_of(&inputs[0]);
        let v = s.trim().strip_prefix("v: ").unwrap_or(&s).to_string();
        let j: serde_json::Value = serde_json::from_str(&v).unwrap_or(serde_json::Value::String(v));
        Ok(vec![Data::from(j).into()])
    }
);
toy!(
    Upper,
    "text.upper",
    Signature::transform(Kind::Format(TXT)),
    |ctx, inputs, opts| {
        let b = inputs[0].as_blob()?;
        if b.data.starts_with(b"bad") {
            return Err(OxiError::corrupt("E-TEXT-BAD", "this input is bad").with_hint("fix it"));
        }
        Ok(vec![
            Blob::new(text_of(&inputs[0]).to_uppercase().into_bytes(), TXT).into(),
        ])
    }
);
toy!(
    Count,
    "text.count",
    Signature::new(Kind::Format(TXT), Kind::Ir(IrKind::Data), Role::Inspect),
    |ctx, inputs, opts| {
        let n = inputs[0].as_blob()?.data.len() as i64;
        Ok(vec![
            Data::Object(vec![("bytes".into(), Data::Int(n))]).into(),
        ])
    }
);
toy!(
    Merge,
    "text.merge",
    Signature::transform(Kind::Format(TXT)).many_in(),
    |ctx, inputs, opts| {
        let all: String = inputs.iter().map(text_of).collect();
        Ok(vec![Blob::new(all.into_bytes(), TXT).into()])
    }
);
toy!(
    Split,
    "text.split",
    Signature::transform(Kind::Format(TXT)).many_out(),
    |ctx, inputs, opts| {
        Ok(text_of(&inputs[0])
            .lines()
            .enumerate()
            .map(|(i, l)| {
                let name = if l == "evil" {
                    "../evil.txt".to_string()
                } else {
                    format!("line-{}.txt", i + 1)
                };
                Blob::new(l.as_bytes().to_vec(), TXT).named(name).into()
            })
            .collect())
    }
);
toy!(
    Slow,
    "text.slow",
    Signature::transform(Kind::Format(TXT)),
    |ctx, inputs, opts| {
        for _ in 0..500 {
            ctx.check_cancelled()?;
            std::thread::sleep(Duration::from_millis(10));
        }
        Ok(inputs)
    }
);
toy!(
    Boom,
    "text.boom",
    Signature::transform(Kind::Format(TXT)),
    |ctx, inputs, opts| { panic!("toy panic") }
);

static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
toy!(
    Peak,
    "text.peak",
    Signature::transform(Kind::Format(TXT)),
    |ctx, inputs, opts| {
        let now = IN_FLIGHT.fetch_add(1, Ordering::SeqCst) + 1;
        PEAK.fetch_max(now, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(15));
        IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        Ok(inputs)
    }
);

#[derive(oxi_core::ToolOptions)]
struct PadOpts {
    /// Characters to add
    #[opt(positional, default = 1, range = 1..=10)]
    width: u32,
}
struct Pad;
impl Tool for Pad {
    fn id(&self) -> &'static str {
        "text.pad"
    }
    fn summary(&self) -> &'static str {
        "pad"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Format(TXT))
    }
    fn options(&self) -> &'static OptionSchema {
        PadOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Experimental
    }
    fn run(&self, _: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = PadOpts::from_options(opts)?;
        let s = format!("{}{}", text_of(&inputs[0]), "_".repeat(o.width as usize));
        Ok(vec![Blob::new(s.into_bytes(), TXT).into()])
    }
}

struct TxtProber;
impl oxi_core::Prober for TxtProber {
    fn formats(&self) -> &'static [FormatId] {
        &[TXT]
    }
    fn probe(&self, _: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        report.set_details(
            "text",
            serde_json::json!({"lines": blob.data.split(|b| *b == b'\n').count()}),
        );
        Ok(())
    }
}

toy!(
    Embed,
    "text.embed",
    Signature::transform(Kind::Format(TXT)),
    |ctx, inputs, opts| {
        let text = text_of(&inputs[0]);
        let out: Vec<String> = text
            .lines()
            .map(|l| match ctx.resource(l) {
                Ok(Some(b)) => format!("ok:{}", String::from_utf8_lossy(&b)),
                Ok(None) => "none".to_string(),
                Err(e) => format!("err:{}", e.code),
            })
            .collect();
        Ok(vec![Blob::new(out.join("\n").into_bytes(), TXT).into()])
    }
);

fn registry() -> Arc<Registry> {
    let mut reg = Registry::new();
    oxi_detect::register(&mut reg);
    reg.add(DecTxt);
    reg.add(Embed);
    reg.add(EncJson);
    reg.add(DecJson);
    reg.add(EncYaml);
    reg.add(DecYaml);
    reg.add(Upper);
    reg.add(Count);
    reg.add(Merge);
    reg.add(Split);
    reg.add(Slow);
    reg.add(Boom);
    reg.add(Peak);
    reg.add(Pad);
    reg.add_prober(TxtProber);
    Arc::new(reg)
}

fn engine() -> Engine {
    Engine::with_registry(
        Config {
            jobs: 4,
            ..Config::default()
        },
        registry(),
    )
    .unwrap()
}

struct Fixture {
    dir: oxi_io::TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            dir: oxi_io::TempDir::new(None).unwrap(),
        }
    }
    fn file(&self, name: &str, content: &str) -> PathBuf {
        let p = self.dir.path().join(name);
        std::fs::write(&p, content).unwrap();
        p
    }
    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }
    fn names(&self) -> Vec<String> {
        let mut v: Vec<String> = walk(self.dir.path())
            .into_iter()
            .map(|p| {
                p.strip_prefix(self.dir.path())
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();
        v.sort();
        v
    }
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            out.extend(walk(&p));
        } else {
            out.push(p);
        }
    }
    out
}

fn run(engine: &Engine, job: &Job) -> (Result<RunSummary>, Vec<Event>) {
    let rep = Arc::new(CollectReporter::default());
    let r = engine.run(job, rep.clone(), CancelToken::new());
    (r, rep.take())
}

fn job(inputs: Vec<Input>, filter: &str, output: Output) -> Job {
    Job {
        inputs,
        pipeline: if filter.is_empty() {
            oxi_core::Pipeline::default()
        } else {
            oxi_core::Pipeline::from_filter(filter).unwrap()
        },
        output,
        ..Job::default()
    }
}

// ------------------------------------------------------------ tests

#[test]
fn implicit_convert_writes_file_and_events() {
    let fx = Fixture::new();
    let input = fx.file("note.txt", "hello");
    let out = fx.path("note.json");
    let (r, events) = run(
        &engine(),
        &job(vec![Input::Path(input)], "", Output::Path(out.clone())),
    );
    let s = r.unwrap();
    assert!(s.ok());
    assert_eq!(s.exit_code(), 0);
    assert_eq!(std::fs::read_to_string(&out).unwrap(), "\"hello\"");
    assert_eq!(s.outputs[0].format.as_deref(), Some("json"));
    let kinds: Vec<&str> = events
        .iter()
        .map(|e| match e {
            Event::Started { .. } => "started",
            Event::Output { .. } => "output",
            Event::Finished { .. } => "finished",
            Event::Error { .. } => "error",
            Event::Warning { .. } => "warning",
            Event::Progress { .. } => "progress",
        })
        .collect();
    assert_eq!(kinds, vec!["started", "output", "finished"]);
    assert!(matches!(
        &events[2],
        Event::Finished {
            ok: true,
            outputs: 1,
            failed: 0,
            ..
        }
    ));
    assert_eq!(fx.names(), vec!["note.json", "note.txt"]);
}

#[test]
fn memory_output_and_explicit_format() {
    let j = Job {
        inputs: vec![Input::bytes(&b"hi"[..], Some("a.txt"))],
        format: Some("json".into()),
        ..Job::default()
    };
    let (r, _) = run(&engine(), &j);
    let s = r.unwrap();
    assert_eq!(s.outputs[0].path, "a.json");
    assert_eq!(&s.outputs[0].data.as_ref().unwrap()[..], b"\"hi\"");
}

#[test]
fn batch_failure_continues_and_maps_to_7() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "good");
    let b = fx.file("b.txt", "bad input");
    let c = fx.file("c.txt", "fine");
    let out = fx.path("out/");
    let (r, events) = run(
        &engine(),
        &job(
            vec![Input::Path(a), Input::Path(b), Input::Path(c)],
            "upper",
            Output::Dir(out.clone()),
        ),
    );
    let s = r.unwrap();
    assert_eq!(s.outputs.len(), 2);
    assert_eq!(s.failures.len(), 1);
    assert_eq!(s.failures[0].code, "E-TEXT-BAD");
    assert!(s.failures[0].input.ends_with("b.txt"));
    assert_eq!(s.exit_code(), 7);
    assert_eq!(std::fs::read_to_string(out.join("a.txt")).unwrap(), "GOOD");
    assert!(!out.join("b.txt").exists());
    let err = events
        .iter()
        .find_map(|e| match e {
            Event::Error {
                code,
                exit_code,
                location,
                hint,
                ..
            } => Some((code.clone(), *exit_code, location.clone(), hint.clone())),
            _ => None,
        })
        .unwrap();
    assert_eq!(err.0, "E-TEXT-BAD");
    assert_eq!(err.1, 4);
    assert!(err.2.unwrap().file.unwrap().ends_with("b.txt"));
    assert_eq!(err.3.as_deref(), Some("fix it"));
    assert!(matches!(
        events.last().unwrap(),
        Event::Finished {
            ok: false,
            outputs: 2,
            failed: 1,
            ..
        }
    ));
}

#[test]
fn all_failed_keeps_the_error_class() {
    let fx = Fixture::new();
    let b = fx.file("b.txt", "bad");
    let (r, _) = run(
        &engine(),
        &job(
            vec![Input::Path(b)],
            "upper",
            Output::Path(fx.path("o.txt")),
        ),
    );
    let s = r.unwrap();
    assert_eq!(s.exit_code(), 4);
    assert!(!fx.path("o.txt").exists());
}

#[test]
fn many_arity_runs_once() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "one,");
    let b = fx.file("b.txt", "two");
    let out = fx.path("all.txt");
    let (r, events) = run(
        &engine(),
        &job(
            vec![Input::Path(a), Input::Path(b)],
            "merge",
            Output::Path(out.clone()),
        ),
    );
    let s = r.unwrap();
    assert_eq!(s.outputs.len(), 1);
    assert_eq!(std::fs::read_to_string(out).unwrap(), "one,two");
    let started = events
        .iter()
        .filter(|e| matches!(e, Event::Started { .. }))
        .count();
    assert_eq!(started, 1);
}

#[test]
fn many_outputs_to_path_template_and_dir() {
    let fx = Fixture::new();
    let a = fx.file("doc.txt", "x\ny\nz");
    let e = engine();
    run(
        &e,
        &job(
            vec![Input::Path(a.clone())],
            "split",
            Output::Path(fx.path("p.txt")),
        ),
    )
    .0
    .unwrap();
    let t = format!("{}/t/{{stem}}-{{page:02}}.txt", fx.dir.path().display());
    run(
        &e,
        &job(vec![Input::Path(a.clone())], "split", Output::Template(t)),
    )
    .0
    .unwrap();
    run(
        &e,
        &job(vec![Input::Path(a)], "split", Output::Dir(fx.path("d"))),
    )
    .0
    .unwrap();
    assert_eq!(
        fx.names(),
        vec![
            "d/line-1.txt",
            "d/line-2.txt",
            "d/line-3.txt",
            "doc.txt",
            "p-001.txt",
            "p-002.txt",
            "p-003.txt",
            "t/doc-01.txt",
            "t/doc-02.txt",
            "t/doc-03.txt"
        ]
    );
    assert_eq!(
        std::fs::read_to_string(fx.path("t/doc-02.txt")).unwrap(),
        "y"
    );
}

#[test]
fn hostile_output_names_are_refused() {
    let fx = Fixture::new();
    let a = fx.file("doc.txt", "ok\nevil");
    let (r, _) = run(
        &engine(),
        &job(vec![Input::Path(a)], "split", Output::Dir(fx.path("d"))),
    );
    let s = r.unwrap();
    assert_eq!(s.failures[0].code, "E-OUTPUT-ESCAPE");
    assert!(!fx.dir.path().join("evil.txt").exists());
}

#[test]
fn inspect_results_go_to_the_summary() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "12345");
    let (r, events) = run(
        &engine(),
        &job(
            vec![Input::Path(a)],
            "count",
            Output::Path(fx.path("never.json")),
        ),
    );
    let s = r.unwrap();
    assert_eq!(s.inspect.len(), 1);
    assert_eq!(s.inspect[0].tool, "text.count");
    assert_eq!(s.inspect[0].result, serde_json::json!({"bytes": 5}));
    assert!(s.outputs.is_empty());
    assert!(!fx.path("never.json").exists());
    assert!(!events.iter().any(|e| matches!(e, Event::Output { .. })));
}

#[test]
fn dry_run_writes_nothing() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "x");
    let mut j = job(
        vec![Input::Path(a)],
        "upper",
        Output::Template(format!("{}/out/{{stem}}.json", fx.dir.path().display())),
    );
    j.dry_run = true;
    let (r, events) = run(&engine(), &j);
    let s = r.unwrap();
    assert!(s.ok());
    assert_eq!(s.planned.len(), 1);
    assert_eq!(s.planned[0].format, "txt");
    assert!(s.planned[0].steps.iter().any(|l| l.contains("text.upper")));
    assert!(s.planned[0].steps.iter().any(|l| l.contains("json")));
    assert!(s.planned[0].outputs[0].ends_with("out/a.json"));
    assert_eq!(fx.names(), vec!["a.txt"]);
    assert!(!events.iter().any(|e| matches!(e, Event::Output { .. })));

    // A dry run still reports that the output exists.
    fx.file("b.json", "old");
    let mut j = job(
        vec![Input::Path(fx.path("a.txt"))],
        "",
        Output::Path(fx.path("b.json")),
    );
    j.dry_run = true;
    let s = run(&engine(), &j).0.unwrap();
    assert_eq!(s.failures[0].code, "E-IO-EXISTS");
    assert_eq!(std::fs::read_to_string(fx.path("b.json")).unwrap(), "old");
}

#[test]
fn overwrite_and_in_place_rules() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "abc");
    let out = fx.file("o.txt", "old");
    let e = engine();
    let mut j = job(
        vec![Input::Path(a.clone())],
        "upper",
        Output::Path(out.clone()),
    );
    let s = run(&e, &j).0.unwrap();
    assert_eq!(s.failures[0].code, "E-IO-EXISTS");
    assert_eq!(std::fs::read_to_string(&out).unwrap(), "old");
    j.overwrite = true;
    assert!(run(&e, &j).0.unwrap().ok());
    assert_eq!(std::fs::read_to_string(&out).unwrap(), "ABC");

    // Writing over the input needs in_place, even with overwrite.
    let mut j = job(
        vec![Input::Path(a.clone())],
        "upper",
        Output::Path(a.clone()),
    );
    j.overwrite = true;
    assert_eq!(
        run(&e, &j).0.unwrap().failures[0].code,
        "E-IO-INPUT-OVERWRITE"
    );
    let mut j = job(vec![Input::Path(a.clone())], "upper", Output::Memory);
    j.in_place = true;
    assert!(run(&e, &j).0.unwrap().ok());
    assert_eq!(std::fs::read_to_string(&a).unwrap(), "ABC");
}

#[test]
fn via_forces_an_intermediate() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "v");
    let mut j = job(vec![Input::Path(a)], "", Output::Path(fx.path("a.json")));
    j.via = Some("yaml".into());
    let e = engine();
    let lines = e.explain(&j).unwrap();
    let joined = lines.join("\n");
    assert!(joined.contains("yaml"), "{joined}");
    assert!(run(&e, &j).0.unwrap().ok());
    assert_eq!(std::fs::read_to_string(fx.path("a.json")).unwrap(), "\"v\"");
    j.output = Output::Memory;
    assert_eq!(
        e.run(&j, Arc::new(oxi_core::NullReporter), CancelToken::new())
            .unwrap_err()
            .code,
        "E-VIA-TARGET"
    );
}

#[test]
fn via_takes_the_options_of_either_leg() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "v");
    let e = engine();
    let mut j = job(vec![Input::Path(a)], "", Output::Path(fx.path("a.json")));
    j.via = Some("yaml".into());
    j.overwrite = true;
    // Only the second leg has `newline`, only the first has `flow`.
    for (keys, newline) in [
        (&["newline"][..], true),
        (&["flow"][..], false),
        (&["flow", "newline"][..], true),
    ] {
        j.convert_opts = keys.iter().map(|k| (k.to_string(), true.into())).collect();
        e.explain(&j).unwrap();
        assert!(run(&e, &j).0.unwrap().ok(), "{keys:?}");
        let out = std::fs::read_to_string(fx.path("a.json")).unwrap();
        assert_eq!(out.ends_with('\n'), newline, "{keys:?}: {out:?}");
    }
    j.convert_opts.insert("nonsense".into(), 1.into());
    assert_eq!(e.explain(&j).unwrap_err().code, "E-OPT-UNKNOWN");
    let failed = run(&e, &j).0.map(|s| s.ok());
    assert!(!matches!(failed, Ok(true)), "{failed:?}");
}

#[test]
fn job_json_round_trip_and_run_json() {
    let json = r#"{
        "inputs": [{"type": "bytes", "data": "aGVsbG8=", "name": "x.txt"}, "-"],
        "pipeline": "upper",
        "output": "out/{stem}.txt",
        "overwrite": true,
        "convert_opts": {"quality": 80},
        "timeout": 1000
    }"#;
    let j = Job::from_json(json).unwrap();
    assert_eq!(j.inputs[0], Input::bytes(&b"hello"[..], Some("x.txt")));
    assert_eq!(j.inputs[1], Input::Stdin);
    assert_eq!(j.pipeline.steps[0].tool, "upper");
    assert_eq!(j.output, Output::Template("out/{stem}.txt".into()));
    assert!(j.allow_experimental);
    let back = Job::from_json(&j.to_json().unwrap()).unwrap();
    assert_eq!(back, j);
    assert_eq!(
        Job::from_json("{\"bogus\": 1}").unwrap_err().code,
        "E-JOB-PARSE"
    );

    let run_me = r#"{"inputs": [{"type": "bytes", "data": "aGk=", "name": "a.txt"}],
        "pipeline": {"steps": [{"tool": "text.upper"}]}}"#;
    let s = engine()
        .run_json(run_me, Arc::new(oxi_core::NullReporter), CancelToken::new())
        .unwrap();
    assert_eq!(&s.outputs[0].data.as_ref().unwrap()[..], b"HI");
    let summary: serde_json::Value = serde_json::from_str(&s.to_json()).unwrap();
    assert_eq!(summary["outputs"][0]["path"], "a.txt");
}

#[test]
fn config_from_json() {
    let c = Config::from_json(r#"{"jobs": 2, "limits": {"max_pages": 5}, "deterministic": true}"#)
        .unwrap();
    assert_eq!(c.jobs, 2);
    assert_eq!(c.limits.max_pages, 5);
    assert_eq!(c.limits.max_pixels, Limits::default().max_pixels);
    assert_eq!(c.mem_limit, DEFAULT_MEM_LIMIT);
    // Every shell gets the system-font fallback unless it opts out.
    assert!(c.system_fonts);
    assert!(
        !Config::from_json(r#"{"system_fonts": false}"#)
            .unwrap()
            .system_fonts
    );
    assert_eq!(Config::from_json("").unwrap(), Config::default());
    assert_eq!(
        Config::from_json(r#"{"nope": 1}"#).unwrap_err().code,
        "E-CONFIG-PARSE"
    );
    let e = Engine::with_registry(c, registry()).unwrap();
    let want = std::env::var("SOURCE_DATE_EPOCH")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    assert_eq!(e.now_epoch(), want);
}

#[test]
fn timeout_and_cancellation() {
    let mut j = job(
        vec![Input::bytes(&b"x"[..], Some("a.txt"))],
        "slow",
        Output::Memory,
    );
    j.timeout = Some(30);
    let s = run(&engine(), &j).0.unwrap();
    assert_eq!(s.failures[0].code, "E-LIMIT-TIME");
    assert_eq!(s.exit_code(), 5);

    let cancel = CancelToken::new();
    let c2 = cancel.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(30));
        c2.cancel();
    });
    j.timeout = None;
    let err = engine()
        .run(&j, Arc::new(oxi_core::NullReporter), cancel)
        .unwrap_err();
    assert_eq!(err.exit_code(), 130);
}

#[test]
fn experimental_gate_and_option_validation() {
    let mut j = job(
        vec![Input::bytes(&b"x"[..], Some("a.txt"))],
        "pad:3",
        Output::Memory,
    );
    let s = run(&engine(), &j).0.unwrap();
    assert_eq!(&s.outputs[0].data.as_ref().unwrap()[..], b"x___");
    j.allow_experimental = false;
    assert_eq!(
        run(&engine(), &j).0.unwrap().failures[0].code,
        "E-TOOL-EXPERIMENTAL"
    );
    let j = job(
        vec![Input::bytes(&b"x"[..], Some("a.txt"))],
        "pad:99",
        Output::Memory,
    );
    assert_eq!(
        run(&engine(), &j).0.unwrap().failures[0].code,
        "E-OPT-RANGE"
    );
    let j = job(
        vec![Input::bytes(&b"x"[..], Some("a.txt"))],
        "frobnicate",
        Output::Memory,
    );
    assert_eq!(run(&engine(), &j).0.unwrap_err().code, "E-TOOL-UNKNOWN");
}

#[test]
fn job_level_errors() {
    let e = engine();
    assert_eq!(run(&e, &Job::default()).0.unwrap_err().code, "E-INPUT-NONE");
    let j = job(
        vec![
            Input::bytes(&b"a"[..], Some("a.txt")),
            Input::bytes(&b"b"[..], Some("b.txt")),
        ],
        "upper",
        Output::Path("one.txt".into()),
    );
    assert_eq!(run(&e, &j).0.unwrap_err().code, "E-OUTPUT-AMBIGUOUS");
    let j = job(
        vec![Input::bytes(&b"a"[..], Some("a.txt"))],
        "",
        Output::Memory,
    );
    assert_eq!(run(&e, &j).0.unwrap_err().code, "E-OUTPUT-FORMAT");
    let mut j = job(
        vec![Input::bytes(&b"a"[..], Some("a.txt"))],
        "",
        Output::Memory,
    );
    j.format = Some("nope".into());
    assert_eq!(run(&e, &j).0.unwrap_err().code, "E-FORMAT-UNKNOWN");
    let j = job(
        vec![Input::bytes(&b"a"[..], Some("a.txt"))],
        "upper",
        Output::Template("o/{bad}".into()),
    );
    assert_eq!(run(&e, &j).0.unwrap_err().code, "E-TEMPLATE-PARSE");
    let mut j = job(vec![Input::Stdin], "upper", Output::Memory);
    j.in_place = true;
    assert_eq!(run(&e, &j).0.unwrap_err().code, "E-INPLACE-INPUT");
}

#[test]
fn template_collisions_are_caught() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "1");
    let b = fx.file("b.txt", "2");
    let template = format!("{}/o/{{ext}}.txt", fx.dir.path().display());
    let s = run(
        &engine(),
        &job(
            vec![Input::Path(a), Input::Path(b)],
            "upper",
            Output::Template(template),
        ),
    )
    .0
    .unwrap();
    assert_eq!(s.outputs.len(), 1);
    assert_eq!(s.failures[0].code, "E-OUTPUT-COLLISION");
}

#[test]
fn memory_budget_limits_inputs_in_flight() {
    let fx = Fixture::new();
    let inputs: Vec<Input> = (0..8)
        .map(|i| Input::Path(fx.file(&format!("{i}.txt"), "x")))
        .collect();
    let e = Engine::with_registry(
        Config {
            jobs: 4,
            mem_limit: 1 << 20,
            ..Config::default()
        },
        registry(),
    )
    .unwrap();
    PEAK.store(0, Ordering::SeqCst);
    let s = run(&e, &job(inputs, "peak", Output::Dir(fx.path("out"))))
        .0
        .unwrap();
    assert!(s.ok());
    assert_eq!(s.outputs.len(), 8);
    assert_eq!(PEAK.load(Ordering::SeqCst), 1);
}

#[test]
fn panics_become_internal_errors() {
    let j = job(
        vec![Input::bytes(&b"x"[..], Some("a.txt"))],
        "boom",
        Output::Memory,
    );
    let s = run(&engine(), &j).0.unwrap();
    assert_eq!(s.failures[0].code, "E-INTERNAL");
    assert_eq!(s.exit_code(), 1);
}

#[test]
fn probe_fills_hash_and_details() {
    let e = engine();
    let r = e.probe_bytes(&b"a\nb\n"[..], Some("x.txt")).unwrap();
    assert_eq!(r.format, "txt");
    assert_eq!(
        r.blake3.as_deref(),
        Some(blake3::hash(b"a\nb\n").to_hex().as_str())
    );
    let j = serde_json::to_value(&r).unwrap();
    assert_eq!(j["text"]["lines"], 3);
    assert_eq!(j["schema_version"], 1);
    let fx = Fixture::new();
    let p = fx.file("y.json", "{\"a\":1}");
    let r = e.probe_path(&p).unwrap();
    assert_eq!(r.format, "json");
    assert_eq!(
        e.probe_bytes(&b"\x00\x01\x02"[..], None).unwrap_err().code,
        "E-DETECT-UNKNOWN"
    );
    assert_eq!(
        e.probe_path(&fx.path("missing")).unwrap_err().code,
        "E-IO-NOT-FOUND"
    );
    let r = e
        .probe_bytes(&b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"[..], Some("x.jpg"))
        .unwrap();
    assert_eq!(r.flags, vec!["ext-mismatch"]);
}

#[test]
fn input_limit_is_a_per_input_failure() {
    let fx = Fixture::new();
    let a = fx.file("a.txt", "0123456789");
    let e = Engine::with_registry(
        Config {
            limits: Limits {
                max_input_bytes: 4,
                ..Limits::default()
            },
            ..Config::default()
        },
        registry(),
    )
    .unwrap();
    let s = run(
        &e,
        &job(
            vec![Input::Path(a)],
            "upper",
            Output::Path(fx.path("o.txt")),
        ),
    )
    .0
    .unwrap();
    assert_eq!(s.failures[0].code, "E-LIMIT-INPUT");
    assert_eq!(s.exit_code(), 5);
    assert_eq!(fx.names(), vec!["a.txt"]);
}

// ------------------------------------------------------------ local resources

fn embed(engine: &Engine, inputs: Vec<Input>) -> Vec<String> {
    let (r, _) = run(engine, &job(inputs, "text.embed", Output::Memory));
    let s = r.unwrap();
    assert!(s.ok(), "{:?}", s.failures);
    s.outputs
        .iter()
        .map(|o| String::from_utf8_lossy(o.data.as_ref().unwrap()).into_owned())
        .collect()
}

#[test]
fn local_resources_resolve_next_to_a_path_input() {
    let fx = Fixture::new();
    std::fs::create_dir(fx.path("img")).unwrap();
    fx.file("img/a.png", "PNGDATA");
    let doc = fx.file("doc.txt", "img/a.png\n./img/a.png\nimg/missing.png\nimg");
    assert_eq!(
        embed(&engine(), vec![Input::Path(doc)]),
        ["ok:PNGDATA\nok:PNGDATA\nnone\nnone"]
    );
}

#[test]
fn local_resources_refuse_escapes() {
    let fx = Fixture::new();
    std::fs::create_dir(fx.path("sub")).unwrap();
    fx.file("secret.txt", "SECRET");
    let abs = fx.path("secret.txt").display().to_string();
    let doc = fx.file(
        "sub/doc.txt",
        &format!("../secret.txt\n%2e%2e/secret.txt\n..%2fsecret.txt\nfile:../secret.txt\n{abs}"),
    );
    let out = embed(&engine(), vec![Input::Path(doc)]);
    assert!(!out[0].contains("SECRET"), "{out:?}");
    assert!(
        out[0].lines().all(|l| l == "err:E-RESOURCE-PATH"),
        "{out:?}"
    );
}

#[cfg(unix)]
#[test]
fn local_resources_refuse_symlinks_leaving_the_directory() {
    let fx = Fixture::new();
    std::fs::create_dir(fx.path("sub")).unwrap();
    fx.file("secret.txt", "SECRET");
    fx.file("sub/real.png", "REAL");
    std::os::unix::fs::symlink(fx.path("secret.txt"), fx.path("sub/out.png")).unwrap();
    std::os::unix::fs::symlink(fx.path("sub/real.png"), fx.path("sub/in.png")).unwrap();
    std::os::unix::fs::symlink(fx.path(""), fx.path("sub/up")).unwrap();
    let doc = fx.file("sub/doc.txt", "out.png\nin.png\nup/secret.txt");
    assert_eq!(
        embed(&engine(), vec![Input::Path(doc)]),
        ["err:E-RESOURCE-OUTSIDE\nok:REAL\nerr:E-RESOURCE-OUTSIDE"]
    );
}

#[test]
fn local_resources_each_batch_input_has_its_own_directory() {
    let fx = Fixture::new();
    for d in ["one", "two"] {
        std::fs::create_dir(fx.path(d)).unwrap();
        fx.file(&format!("{d}/a.png"), d);
    }
    let a = fx.file("one/doc.txt", "a.png");
    let b = fx.file("two/doc.txt", "a.png");
    assert_eq!(
        embed(&engine(), vec![Input::Path(a), Input::Path(b)]),
        ["ok:one", "ok:two"]
    );
}

#[test]
fn local_resources_off_for_memory_inputs_and_by_config() {
    let fx = Fixture::new();
    fx.file("a.png", "PNG");
    let doc = fx.file("doc.txt", "a.png");
    let mem = Input::bytes(Bytes::from_static(b"a.png"), Some("doc.txt"));
    assert_eq!(embed(&engine(), vec![mem]), ["none"]);
    let off = Engine::with_registry(
        Config {
            local_resources: false,
            ..Config::default()
        },
        registry(),
    )
    .unwrap();
    assert_eq!(embed(&off, vec![Input::Path(doc)]), ["none"]);
    assert!(Config::default().local_resources);
    assert!(
        !Config::from_json(r#"{"local_resources": false}"#)
            .unwrap()
            .local_resources
    );
}

#[test]
fn local_resources_limits_size() {
    let fx = Fixture::new();
    fx.file("big.png", &"x".repeat(100));
    let doc = fx.file("doc.txt", "big.png");
    let mut config = Config::default();
    config.limits.max_input_bytes = 50;
    let small = Engine::with_registry(config, registry()).unwrap();
    assert_eq!(embed(&small, vec![Input::Path(doc)]), ["err:E-LIMIT-INPUT"]);
}

#[test]
fn dir_resolver_caps_count_and_total() {
    use oxi_core::ResourceResolver;
    let fx = Fixture::new();
    fx.file("a.png", "0123456789");
    let base = std::fs::canonicalize(fx.dir.path()).unwrap();
    let r = resources::DirResolver::new(base.clone(), Limits::default());
    for _ in 0..resources::MAX_COUNT {
        assert!(r.resolve("a.png").unwrap().is_some());
    }
    assert_eq!(r.resolve("a.png").unwrap_err().code, "E-LIMIT-RESOURCES");
    // Total: the cap is the smaller of MAX_TOTAL and max_input_bytes.
    let limits = Limits {
        max_input_bytes: 25,
        ..Limits::default()
    };
    let r = resources::DirResolver::new(base, limits);
    assert!(r.resolve("a.png").unwrap().is_some());
    assert!(r.resolve("a.png").unwrap().is_some());
    assert_eq!(r.resolve("a.png").unwrap_err().code, "E-LIMIT-RESOURCES");
    // Directories and hostile names are not read, even called directly.
    assert_eq!(
        r.resolve("/etc/passwd").unwrap_err().code,
        "E-RESOURCE-OUTSIDE"
    );
    assert_eq!(r.resolve("../x").unwrap_err().code, "E-RESOURCE-OUTSIDE");
    assert_eq!(r.resolve("a\0.png").unwrap_err().code, "E-RESOURCE-OUTSIDE");
}

#[test]
fn local_resources_base_stays_inside_an_allow_dir() {
    // MCP checks each input path is inside --allow-dir; the resolver's base is
    // the input's canonical parent, so nothing outside it is reachable.
    let fx = Fixture::new();
    std::fs::create_dir(fx.path("allow")).unwrap();
    fx.file("outside.png", "OUT");
    let doc = fx.file("allow/doc.txt", "../outside.png");
    let allow = std::fs::canonicalize(fx.path("allow")).unwrap();
    let r = resources::DirResolver::for_input(&doc, &Limits::default()).unwrap();
    assert!(r.base().starts_with(&allow));
    assert_eq!(
        embed(&engine(), vec![Input::Path(doc)]),
        ["err:E-RESOURCE-PATH"]
    );
}

#[test]
fn local_resources_need_one_shared_directory() {
    let fx = Fixture::new();
    std::fs::create_dir(fx.path("two")).unwrap();
    let a = Input::Path(fx.file("a.txt", ""));
    let b = Input::Path(fx.file("b.txt", ""));
    let c = Input::Path(fx.file("two/c.txt", ""));
    let e = engine();
    let limits = Limits::default();
    assert!(e.resolver_for(&[&a, &b], &limits).is_some());
    assert!(e.resolver_for(&[&a, &c], &limits).is_none());
    assert!(e.resolver_for(&[&a, &Input::Stdin], &limits).is_none());
    assert!(e.resolver_for(&[&Input::Stdin], &limits).is_none());
}

#[cfg(unix)]
#[test]
fn dir_resolver_never_blocks_on_a_named_pipe_or_follows_a_final_link() {
    use oxi_core::ResourceResolver;
    let fx = Fixture::new();
    let base = std::fs::canonicalize(fx.dir.path()).unwrap();
    let fifo = base.join("pipe.png");
    let made = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap();
    assert!(made.success());
    let r = resources::DirResolver::new(base.clone(), Limits::default());
    // Opening a FIFO by name would block forever; it must come back at once.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(r.resolve("pipe.png").map(|b| b.is_some()));
    });
    let got = rx
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("resolver blocked on a FIFO");
    assert!(!got.unwrap());
    // A symlink inside the base that points inside it is canonicalised to
    // its target and read; one that points outside is refused.
    fx.file("real.png", "PNG");
    std::os::unix::fs::symlink(base.join("real.png"), base.join("in.png")).unwrap();
    std::os::unix::fs::symlink("/etc/hosts", base.join("out.png")).unwrap();
    let r = resources::DirResolver::new(base, Limits::default());
    assert_eq!(&r.resolve("in.png").unwrap().unwrap()[..], b"PNG");
    assert_eq!(r.resolve("out.png").unwrap_err().code, "E-RESOURCE-OUTSIDE");
}
