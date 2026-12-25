//! Every native command against a fake host, compared with the plain engine.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use oxi::io::models::{FileSpec, ModelSpec};
use oxi::{CancelToken, Engine, Input, Job, NullReporter};
use serde_json::{Value, json};

use super::{handle, lock, models::Store, start, state_with, stop, tool_ids};
use crate::bridge::{Error, Host, Reply, Request, Result, SharedHost};

/// A temporary folder that goes away with the test.
struct Tmp(PathBuf);

impl Tmp {
    fn new() -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("oxi-desktop-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(std::fs::canonicalize(dir).unwrap())
    }
    fn dir(&self, name: &str) -> PathBuf {
        let dir = self.0.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn file(&self, name: &str, data: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        std::fs::write(&path, data).unwrap();
        path
    }
}

impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Fake {
    data: PathBuf,
    grants: Mutex<HashMap<String, PathBuf>>,
    events: Mutex<Vec<Value>>,
}

impl Host for Fake {
    fn path(&self, id: &str) -> Result<PathBuf> {
        lock(&self.grants)
            .get(id)
            .cloned()
            .ok_or_else(|| Error::new("E-DESKTOP-NO-GRANT", "no grant"))
    }
    fn grant(&self, path: PathBuf) -> Result<Value> {
        let id = format!("g:{}", path.display());
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        lock(&self.grants).insert(id.clone(), path);
        Ok(json!({ "id": id, "name": name }))
    }
    fn emit(&self, event: Value) {
        lock(&self.events).push(event);
    }
    fn data_dir(&self) -> PathBuf {
        self.data.clone()
    }
}

/// An app: the fake host, and its folder.
struct App {
    fake: Arc<Fake>,
    host: SharedHost,
    tmp: Tmp,
}

impl App {
    fn new() -> Self {
        Self::with_store(Store {
            dir: None,
            specs: Vec::new(),
            curl: "false".into(),
        })
    }
    fn with_store(store: Store) -> Self {
        let tmp = Tmp::new();
        let fake = Arc::new(Fake {
            data: tmp.dir("data"),
            grants: Mutex::default(),
            events: Mutex::default(),
        });
        let host: SharedHost = fake.clone();
        state_with(&host, || store);
        Self { fake, host, tmp }
    }
    fn id(&self, path: &Path) -> String {
        let grant = self.fake.grant(path.to_path_buf()).unwrap();
        grant["id"].as_str().unwrap().to_string()
    }
    fn call(&self, cmd: &str, args: Value, body: &[u8]) -> Result<Reply> {
        let req = Request {
            cmd: cmd.into(),
            args,
            body: body.to_vec(),
        };
        handle(&self.host, &req).expect("a native command")
    }
    fn json(&self, cmd: &str, args: Value) -> Value {
        match self.call(cmd, args, &[]).unwrap() {
            Reply::Json(v) => v,
            Reply::Bytes { .. } => panic!("{cmd} answered bytes"),
        }
    }
    fn code(&self, cmd: &str, args: Value) -> String {
        self.call(cmd, args, &[]).unwrap_err().code
    }
    fn run(&self, args: Value, body: &[u8]) -> (Value, Vec<Vec<u8>>) {
        unpack(self.call("engine.run", args, body).unwrap())
    }
    fn events(&self, kind: &str) -> Vec<Value> {
        let all = lock(&self.fake.events);
        all.iter().filter(|e| e["type"] == kind).cloned().collect()
    }
    /// Waits for an event of `kind` in `state`.
    fn wait(&self, kind: &str, state: &str) -> Value {
        let start = Instant::now();
        loop {
            if let Some(e) = self.events(kind).into_iter().find(|e| e["state"] == state) {
                return e;
            }
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "no {kind} {state}: {:?}",
                self.events(kind)
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for App {
    fn drop(&mut self) {
        stop(&self.host);
    }
}

/// Reads an `engine.run` answer the way the page does.
fn unpack(reply: Reply) -> (Value, Vec<Vec<u8>>) {
    let Reply::Bytes { meta, body } = reply else {
        panic!("not bytes")
    };
    let (head, mut rest) = body.split_at(meta["json"].as_u64().unwrap() as usize);
    let head: Value = serde_json::from_slice(head).unwrap();
    let mut outputs = Vec::new();
    for o in head["outputs"].as_array().unwrap() {
        let (one, more) = rest.split_at(o["size"].as_u64().unwrap() as usize);
        outputs.push(one.to_vec());
        rest = more;
    }
    assert!(rest.is_empty());
    (head, outputs)
}

/// The same job on an engine of its own.
fn plain(job: &Value, name: &str, data: &[u8]) -> oxi::RunSummary {
    let engine = Engine::new(oxi::Config::default()).unwrap();
    let mut job = Job::from_json(&job.to_string()).unwrap();
    job.inputs = vec![Input::bytes(data.to_vec(), Some(name))];
    engine
        .run(&job, Arc::new(NullReporter), CancelToken::new())
        .unwrap()
}

fn made(job: Value, name: &str, data: &[u8]) -> Vec<u8> {
    let summary = plain(&job, name, data);
    assert!(summary.ok(), "{:?}", summary.failures);
    summary.outputs[0].data.clone().unwrap().to_vec()
}

fn svg() -> &'static [u8] {
    br##"<svg xmlns="http://www.w3.org/2000/svg" width="640" height="200"><rect width="640" height="200" fill="#fff"/><text x="30" y="120" font-size="80" fill="#000">Hello World</text></svg>"##
}

fn png() -> Vec<u8> {
    made(json!({ "format": "png" }), "a.svg", svg())
}

fn pdf(lines: usize) -> Vec<u8> {
    let text: String = (0..lines)
        .map(|n| format!("Line {n} of the document.\n\n"))
        .collect();
    made(json!({ "format": "pdf" }), "a.md", text.as_bytes())
}

fn wav(seconds: u32) -> Vec<u8> {
    let data: Vec<u8> = (0..44_100 * seconds)
        .flat_map(|n| (((f64::from(n) * 0.06).sin() * 9000.0) as i16).to_le_bytes())
        .collect();
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + data.len() as u32).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(44_100u32.to_le_bytes());
    wav.extend(88_200u32.to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend((data.len() as u32).to_le_bytes());
    wav.extend(data);
    wav
}

fn mp4() -> Vec<u8> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../oxi-video/tests/fixtures");
    std::fs::read(dir.join("h264_bt709.mp4")).unwrap()
}

#[test]
fn jobs_give_what_the_plain_engine_gives() {
    let app = App::new();
    let step = |tool: &str, opts: Value| json!({ "pipeline": { "steps": [{ "tool": tool, "opts": opts }] } });
    let cases = [
        ("page.pdf", pdf(80), step("pdf.render", json!({}))),
        ("a.png", png(), json!({ "format": "webp" })),
        (
            "a.md",
            b"# Title\n\nSome *text*.\n".to_vec(),
            json!({ "format": "html" }),
        ),
        ("a.wav", wav(1), json!({ "format": "flac" })),
        ("a.mp4", mp4(), step("video.to-gif", json!({}))),
    ];
    for (n, (name, data, job)) in cases.iter().enumerate() {
        let want = plain(job, name, data);
        assert!(want.ok() && !want.outputs.is_empty(), "{name}: {want:?}");
        let by_bytes = json!({ "run": format!("b{n}"), "job": job, "files": [{ "name": name, "bytes": data.len() }] });
        let path = app.tmp.file(name, data);
        let by_id =
            json!({ "run": format!("i{n}"), "job": job, "files": [{ "id": app.id(&path) }] });
        for (args, body) in [(by_bytes, data.as_slice()), (by_id, &[])] {
            let (head, got) = app.run(args, body);
            assert_eq!(head["exit_code"], 0, "{name}: {head}");
            assert_eq!(head["module"], "native");
            assert_eq!(got.len(), want.outputs.len(), "{name}");
            for ((got, want), shown) in got
                .iter()
                .zip(&want.outputs)
                .zip(head["outputs"].as_array().unwrap())
            {
                assert_eq!(Some(got.as_slice()), want.data.as_deref(), "{name}");
                assert_eq!(shown["name"], want.path.as_str());
                assert_eq!(shown["input"], *name);
                assert_eq!(shown["format"], json!(want.format));
            }
            let events = head["events"].as_array().unwrap();
            assert_eq!(events[0]["event"], "started");
            assert_eq!(events.last().unwrap()["event"], "finished");
            assert!(events[0]["schema_version"].is_number());
        }
    }
    // Live events are the answer's events plus progress, in the same order.
    let live: Vec<Value> = app
        .events("engine")
        .into_iter()
        .filter(|e| e["run"] == "b0")
        .collect();
    assert_eq!(live[0]["event"]["event"], "started");
    assert_eq!(live.last().unwrap()["event"]["event"], "finished");
}

#[test]
fn a_document_becomes_a_word_file() {
    let app = App::new();
    let text = b"# Title\n\nSome text here.\n";
    let (head, out) = app.run(
        json!({ "run": "1", "job": { "format": "docx" }, "files": [{ "name": "a.md", "bytes": text.len() }] }),
        text,
    );
    assert_eq!(head["outputs"][0]["name"], "a.docx");
    let back = made(json!({ "format": "txt" }), "a.docx", &out[0]);
    assert!(String::from_utf8(back).unwrap().contains("Some text here."));
}

#[test]
fn a_bad_file_is_a_failure_in_the_answer_not_an_error() {
    let app = App::new();
    let args = json!({ "run": "1", "job": { "pipeline": "pdf.compress" },
        "files": [{ "name": "a.pdf", "bytes": 12 }] });
    let body = b"%PDF-1.7 bad";
    let (head, out) = app.run(args, body);
    let want = plain(&json!({ "pipeline": "pdf.compress" }), "a.pdf", body);
    assert!(out.is_empty());
    assert_eq!(
        head["summary"]["failures"][0]["code"],
        want.failures[0].code.as_str()
    );
    assert_eq!(head["exit_code"], want.exit_code());
}

#[test]
fn a_job_can_travel_in_the_body() {
    let app = App::new();
    let job = br#"{"format":"yaml"}"#;
    let body = [job.as_slice(), br#"{"a":1}"#].concat();
    let (_, out) = app.run(
        json!({ "run": "1", "job_bytes": job.len(), "files": [{ "name": "a.json", "bytes": 7 }] }),
        &body,
    );
    assert_eq!(out[0], b"a: 1\n");
}

#[test]
fn tools_probe_and_explain() {
    let app = App::new();
    let tools = app.json("engine.tools", json!({}));
    let ids: Vec<String> = tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, tool_ids());
    for id in ["pdf.merge", "audio.trim", "video.to-gif", "image.resize"] {
        assert!(ids.iter().any(|i| i == id), "{id}");
    }
    let data = png();
    let path = app.tmp.file("a.png", &data);
    let by_id = app.json("engine.probe", json!({ "file": { "id": app.id(&path) } }));
    assert_eq!(by_id["report"]["format"], "png");
    assert_eq!(by_id["report"]["size"], data.len());
    let args = json!({ "file": { "name": "a.png", "bytes": data.len() } });
    assert_eq!(
        app.call("engine.probe", args, &data).unwrap(),
        Reply::Json(by_id)
    );
    let lines = app.json(
        "engine.explain",
        json!({ "job": { "format": "webp" }, "files": [{ "id": app.id(&path) }] }),
    );
    assert!(lines["lines"].to_string().contains("webp"), "{lines}");
    let err = app
        .call(
            "engine.probe",
            json!({ "file": { "bytes": 3 } }),
            &[255, 0, 19],
        )
        .unwrap_err();
    assert_eq!((err.code.as_str(), err.exit_code), ("E-DETECT-UNKNOWN", 3));
}

#[test]
fn cancel_is_quick_and_other_runs_go_on() {
    let app = App::new();
    let doc = app.id(&app.tmp.file("long.pdf", &pdf(12_000)));
    let render = json!({ "pipeline": { "steps": [{ "tool": "pdf.render", "opts": {} }] } });
    let args = json!({ "run": "long", "job": render, "files": [{ "id": doc }] });
    std::thread::scope(|s| {
        let long = s.spawn(|| app.call("engine.run", args.clone(), &[]));
        let start = Instant::now();
        while app.events("progress").is_empty() {
            assert!(start.elapsed() < Duration::from_secs(60));
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            app.call("engine.run", args.clone(), &[]).unwrap_err().code,
            "E-DESKTOP-RUN-BUSY"
        );
        let small = json!({ "run": "small", "job": { "format": "yaml" }, "files": [{ "name": "a.json", "bytes": 2 }] });
        assert_eq!(app.run(small, b"{}").0["exit_code"], 0);
        std::thread::sleep(Duration::from_millis(300));
        assert!(!long.is_finished(), "the long job must still be running");
        let start = Instant::now();
        assert_eq!(
            app.json("engine.cancel", json!({ "run": "long" }))["cancelled"],
            true
        );
        let err = long.join().unwrap().unwrap_err();
        assert_eq!((err.code.as_str(), err.exit_code), ("E-CANCELLED", 130));
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "{:?}",
            start.elapsed()
        );
    });
    // At most 20 progress events a second.
    let n = app.events("progress").len();
    assert!(n < 200, "{n} progress events");
    // A cancel that overtakes its run.
    assert_eq!(
        app.json("engine.cancel", json!({ "run": "late" }))["cancelled"],
        false
    );
    assert_eq!(
        app.code(
            "engine.run",
            json!({ "run": "late", "job": {}, "files": [] })
        ),
        "E-CANCELLED"
    );
}

#[test]
fn a_batch_goes_on_past_a_broken_file_and_replaces_nothing() {
    let app = App::new();
    let (dir, out) = (app.tmp.dir("in"), app.tmp.dir("out"));
    let good = png();
    for name in ["a.png", "b.png", "d.png", ".hidden.png"] {
        std::fs::write(dir.join(name), &good).unwrap();
    }
    std::fs::write(dir.join("c.png"), &good[..good.len() / 2]).unwrap();
    std::fs::write(out.join("a.webp"), b"mine").unwrap();
    let job = json!({ "format": "webp" });
    let args = json!({ "run": "1", "job": job, "folder": app.id(&dir), "out": app.id(&out) });
    let answer = app.json("batch.start", args);
    assert_eq!(answer["files"], json!(["a.png", "b.png", "c.png", "d.png"]));
    let end = app.wait("batch", "finished");
    assert_eq!(
        (&end["done"], &end["failed"], &end["cancelled"]),
        (&json!(3), &json!(1), &json!(0))
    );
    let failed = app.wait("batch", "failed");
    assert_eq!(failed["file"], 2);
    let want = plain(&job, "c.png", &good[..good.len() / 2]);
    assert_eq!(failed["error"]["code"], want.failures[0].code.as_str());
    let want = made(job, "a.png", &good);
    assert_eq!(std::fs::read(out.join("a.webp")).unwrap(), b"mine");
    assert_eq!(std::fs::read(out.join("a-2.webp")).unwrap(), want);
    assert_eq!(std::fs::read(out.join("d.webp")).unwrap(), want);
    let done = app.events("batch");
    let done = done
        .iter()
        .find(|e| e["state"] == "done" && e["file"] == 0)
        .unwrap();
    assert_eq!(done["out"][0]["name"], "a-2.webp");

    // Into the folder of the inputs: they stay as they are.
    let same = json!({ "run": "2", "job": { "pipeline": "image.rotate:angle=180" },
        "files": [app.id(&dir.join("a.png"))], "out": app.id(&dir) });
    lock(&app.fake.events).clear();
    app.json("batch.start", same);
    app.wait("batch", "finished");
    assert_eq!(std::fs::read(dir.join("a.png")).unwrap(), good);
    assert_ne!(std::fs::read(dir.join("a-2.png")).unwrap(), good);
}

#[test]
fn a_batch_can_be_cancelled() {
    let app = App::new();
    let (dir, out) = (app.tmp.dir("in"), app.tmp.dir("out"));
    let doc = pdf(6_000);
    for n in 0..8 {
        std::fs::write(dir.join(format!("{n}.pdf")), &doc).unwrap();
    }
    let args = json!({ "run": "1", "job": { "pipeline": "pdf.render" }, "folder": app.id(&dir), "out": app.id(&out) });
    app.json("batch.start", args);
    app.wait("batch", "progress");
    assert_eq!(
        app.json("batch.cancel", json!({ "run": "1" }))["cancelled"],
        true
    );
    let start = Instant::now();
    let end = app.wait("batch", "finished");
    assert!(
        start.elapsed() < Duration::from_secs(5),
        "{:?}",
        start.elapsed()
    );
    assert!(end["cancelled"].as_u64().unwrap() >= 4, "{end}");
    assert_eq!(end["failed"], 0);
}

#[test]
fn a_watch_waits_for_half_written_files_and_survives_a_restart() {
    let app = App::new();
    let (dir, good) = (app.tmp.dir("in"), png());
    let out = app.tmp.dir("in/out");
    std::fs::write(dir.join("old.png"), &good).unwrap();
    let args = json!({ "folder": app.id(&dir), "out": app.id(&out), "job": { "format": "webp" } });
    let watch = app.json("watch.start", args);
    let id = watch["id"].clone();

    let (head, tail) = good.split_at(good.len() / 2);
    let mut slow = head.to_vec();
    for chunk in tail.chunks(tail.len() / 8 + 1) {
        std::fs::write(dir.join("new.png"), &slow).unwrap();
        slow.extend(chunk);
        std::thread::sleep(Duration::from_millis(60));
        assert!(
            app.events("watch").is_empty(),
            "taken before it was complete"
        );
    }
    std::fs::write(dir.join("new.png"), &slow).unwrap();
    std::fs::write(dir.join("x.png.crdownload"), &good).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.join("old.png"), dir.join("link.png")).unwrap();
    let done = app.wait("watch", "done");
    assert_eq!((&done["id"], &done["file"]), (&id, &json!("new.png")));
    let want = made(json!({ "format": "webp" }), "new.png", &good);
    assert_eq!(std::fs::read(out.join("new.webp")).unwrap(), want);

    // The app closes, a file comes, the app starts again.
    stop(&app.host);
    lock(&app.fake.events).clear();
    std::fs::write(dir.join("later.png"), &good).unwrap();
    std::fs::write(dir.join("bad.png"), b"\x89PNG\r\n\x1a\nnope").unwrap();
    start(&app.host);
    assert_eq!(app.json("watch.list", json!({}))["watches"][0]["id"], id);
    assert_eq!(app.wait("watch", "done")["file"], "later.png");
    assert_eq!(app.wait("watch", "failed")["file"], "bad.png");
    std::thread::sleep(Duration::from_millis(500));
    let mut names: Vec<_> = std::fs::read_dir(&out)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["later.webp", "new.webp"]);

    // The folder goes away and comes back.
    lock(&app.fake.events).clear();
    let away = app.tmp.0.join("away");
    std::fs::rename(&dir, &away).unwrap();
    assert_eq!(app.wait("watch", "failed")["file"], Value::Null);
    assert!(app.json("watch.list", json!({}))["watches"][0]["error"]["code"].is_string());
    std::fs::rename(&away, &dir).unwrap();
    assert_eq!(app.wait("watch", "done")["file"], Value::Null);

    assert_eq!(app.json("watch.stop", json!({ "id": id }))["stopped"], true);
    std::fs::write(dir.join("after.png"), &good).unwrap();
    std::thread::sleep(Duration::from_millis(500));
    assert!(!out.join("after.webp").exists());
    stop(&app.host);
    start(&app.host);
    assert_eq!(app.json("watch.list", json!({}))["watches"], json!([]));
}

#[test]
fn a_watch_cannot_feed_itself() {
    let app = App::new();
    let (a, b, c) = (app.tmp.dir("a"), app.tmp.dir("b"), app.tmp.dir("c"));
    let args = |from: &Path, to: &Path| json!({ "folder": app.id(from), "out": app.id(to), "job": { "format": "webp" } });
    assert_eq!(app.code("watch.start", args(&a, &a)), "E-DESKTOP-WATCH-OUT");
    assert_eq!(
        app.code("watch.start", args(&a, &app.tmp.0)),
        "E-DESKTOP-WATCH-OUT"
    );
    app.json("watch.start", args(&a, &b));
    app.json("watch.start", args(&b, &c));
    assert_eq!(app.code("watch.start", args(&c, &a)), "E-DESKTOP-WATCH-OUT");
}

#[test]
fn a_password_never_reaches_the_disk() {
    let app = App::new();
    let (a, b) = (app.tmp.dir("a"), app.tmp.dir("b"));
    let start_with = |job: Value| {
        app.json(
            "watch.start",
            json!({ "folder": app.id(&a), "out": app.id(&b), "job": job }),
        )
    };
    let step = json!({ "tool": "pdf.protect", "opts": { "user_password": "hunter2" } });
    let secret = start_with(json!({ "pipeline": { "steps": [step] } }));
    let plain = start_with(json!({ "format": "webp" }));
    assert_eq!(
        (&secret["kept"], &plain["kept"]),
        (&json!(false), &json!(true))
    );
    let saved = std::fs::read_to_string(app.fake.data.join("watch.json")).unwrap();
    assert!(
        !saved.contains("hunter2") && saved.contains("webp"),
        "{saved}"
    );
    stop(&app.host);
    start(&app.host);
    assert_eq!(
        app.json("watch.list", json!({}))["watches"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_damaged_watch_file_is_no_obstacle() {
    let app = App::new();
    for saved in ["{", "[1, {\"id\": 3}, null]", "\u{0}"] {
        stop(&app.host);
        std::fs::write(app.fake.data.join("watch.json"), saved).unwrap();
        start(&app.host);
        assert_eq!(app.json("watch.list", json!({}))["watches"], json!([]));
    }
}

#[cfg(unix)]
#[test]
fn models_are_fetched_checked_cancelled_and_removed() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = Tmp::new();
    // Plays curl: the last argument is the address.
    let curl = tmp.file(
        "curl",
        b"#!/bin/sh\nfor a; do :; done\ncase \"$a\" in\n*slow) exec sleep 30;;\n*bad) printf abd;;\n*) printf abc;;\nesac\n",
    );
    std::fs::set_permissions(&curl, std::fs::Permissions::from_mode(0o755)).unwrap();
    let spec = |name: &str, licence: &str| ModelSpec {
        name: name.into(),
        version: "1".into(),
        summary: "test".into(),
        licence: licence.into(),
        runnable: true,
        files: vec![FileSpec {
            name: format!("{name}/a.onnx"),
            bytes: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
            url: format!("https://example.invalid/{name}"),
        }],
    };
    let store = tmp.dir("models");
    let app = App::with_store(Store {
        dir: Some(store.clone()),
        specs: vec![
            spec("good", "CC-BY-SA-4.0"),
            spec("bad", "MIT"),
            spec("slow", "MIT"),
        ],
        curl: curl.into(),
    });
    let state =
        |n: usize| app.json("models.list", json!({ "verify": true }))["models"][n]["state"].clone();
    assert_eq!(state(0), "missing");
    assert_eq!(
        app.code("models.download", json!({ "id": "good" })),
        "E-MODELS-LICENCE"
    );
    assert_eq!(
        app.code("models.download", json!({ "id": "../x" })),
        "E-MODELS-UNKNOWN"
    );
    app.json("models.download", json!({ "id": "good", "accept": true }));
    assert_eq!(app.wait("model", "installed")["id"], "good");
    assert_eq!(state(0), "installed");
    std::fs::write(store.join("good/a.onnx"), b"xyz").unwrap();
    assert_eq!(state(0), "invalid");

    app.json("models.download", json!({ "id": "bad" }));
    assert_eq!(
        app.wait("model", "failed")["error"]["code"],
        "E-ML-MODEL-HASH"
    );
    assert_eq!(state(1), "missing");

    app.json("models.download", json!({ "id": "slow" }));
    assert_eq!(state(2), "downloading");
    assert_eq!(
        app.code("models.download", json!({ "id": "slow" })),
        "E-MODELS-BUSY"
    );
    assert_eq!(
        app.code("models.remove", json!({ "id": "slow" })),
        "E-MODELS-BUSY"
    );
    assert_eq!(
        app.json("models.cancel", json!({ "id": "slow" }))["cancelled"],
        true
    );
    app.wait("model", "cancelled");
    assert_eq!(state(2), "missing");
    assert!(
        std::fs::read_dir(store.join("slow"))
            .unwrap()
            .next()
            .is_none(),
        "a part was left"
    );

    assert_eq!(
        app.json("models.remove", json!({ "id": "good" }))["removed"],
        1
    );
    assert_eq!(state(0), "missing");
}

#[cfg(feature = "ml")]
#[test]
fn an_ai_job_without_its_model_says_so() {
    let tmp = Tmp::new();
    let app = App::with_store(Store {
        dir: Some(tmp.dir("models")),
        ..Store::of_this_computer()
    });
    let pic = png();
    let sound = wav(1);
    for (n, (tool, data)) in [
        ("ml.ocr", &pic),
        ("ml.remove-background", &pic),
        ("ml.upscale", &pic),
        ("ml.transcribe", &sound),
        ("ml.separate", &sound),
    ]
    .into_iter()
    .enumerate()
    {
        let args =
            json!({ "run": n, "job": { "pipeline": tool }, "files": [{ "bytes": data.len() }] });
        let (head, _) = app.run(args, data);
        assert_eq!(
            head["summary"]["failures"][0]["code"], "E-ML-MODEL-MISSING",
            "{tool}: {head}"
        );
    }
    let listed = app.json("models.list", json!({}));
    let ids = listed["models"].to_string();
    for id in ["ocrs-en", "u2netp", "whisper-tiny", "umxhq"] {
        assert!(ids.contains(id), "{id}");
    }
}

/// With the models of `oxi models` on this computer:
/// `cargo test -p oxi-desktop --features ml -- --ignored with_real_models`.
/// `OXI_TEST_SPEECH` can name a recording for the last one.
#[cfg(feature = "ml")]
mod with_real_models {
    use super::*;

    fn run(tool: &str, data: &[u8]) -> (Value, Vec<Vec<u8>>) {
        let app = App::with_store(Store::of_this_computer());
        let job = json!({ "timeout": 0, "pipeline": tool });
        let args = json!({ "run": tool, "job": job, "files": [{ "bytes": data.len() }] });
        let (head, out) = app.run(args, data);
        assert_eq!(head["exit_code"], 0, "{tool}: {head}");
        (head["summary"]["inspect"][0]["result"].clone(), out)
    }

    #[test]
    #[ignore = "needs downloaded models"]
    fn ocr() {
        let (report, _) = run("ml.ocr", &png());
        assert!(report["text"].to_string().contains("Hello"), "{report}");
    }

    #[test]
    #[ignore = "needs downloaded models"]
    fn remove_background() {
        assert_eq!(run("ml.remove-background", &png()).1.len(), 1);
    }

    #[test]
    #[ignore = "needs downloaded models"]
    fn upscale() {
        let small = made(
            json!({ "pipeline": "image.resize:width=96" }),
            "a.png",
            &png(),
        );
        assert_eq!(run("ml.upscale", &small).1.len(), 1);
    }

    #[test]
    #[ignore = "needs downloaded models"]
    fn transcribe() {
        let speech = std::env::var("OXI_TEST_SPEECH").map(|p| std::fs::read(p).unwrap());
        let (report, _) = run("ml.transcribe", &speech.unwrap_or_else(|_| wav(1)));
        println!("{report}");
        assert!(report["text"].is_string());
    }
}

/// Writes its inputs to `OXI_BENCH_DIR`, so the wasm engine can be timed on the same files.
#[test]
#[ignore = "a measurement: run it with --release --nocapture"]
fn speed() {
    let Ok(dir) = std::env::var("OXI_BENCH_DIR") else {
        return;
    };
    let dir = PathBuf::from(dir);
    let photo = made(
        json!({ "pipeline": "image.resize:width=6000" }),
        "a.png",
        &png(),
    );
    let app = App::with_store(Store::of_this_computer());
    let mut jobs = vec![
        ("doc.pdf", pdf(4_000), json!({ "pipeline": "pdf.render" })),
        ("photo.png", photo, json!({ "format": "webp" })),
        ("song.wav", wav(120), json!({ "format": "mp3" })),
        ("clip.mp4", mp4(), json!({ "pipeline": "video.to-gif" })),
    ];
    if cfg!(feature = "ml") {
        jobs.push((
            "cut.png",
            png(),
            json!({ "pipeline": "ml.remove-background" }),
        ));
    }
    for (name, data, job) in jobs {
        std::fs::write(dir.join(name), &data).unwrap();
        std::fs::write(dir.join(format!("{name}.json")), job.to_string()).unwrap();
        let mut times = Vec::new();
        for n in 0..3 {
            let args = json!({ "run": format!("{name}{n}"), "job": job, "files": [{ "name": name, "bytes": data.len() }] });
            let start = Instant::now();
            let (head, _) = app.run(args, &data);
            times.push(start.elapsed().as_millis());
            assert_eq!(head["exit_code"], 0, "{name}: {head}");
        }
        println!("native {name}: {times:?} ms");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn apple_vision_reads_text() {
    let app = App::new();
    let pic = png();
    let args = json!({ "run": "1", "files": [{ "name": "a.png", "bytes": pic.len() }] });
    let (head, _) = unpack(app.call("vision.ocr", args, &pic).unwrap());
    let want = plain(&json!({ "pipeline": "apple.ocr" }), "a.png", &pic);
    let got = &head["summary"]["inspect"][0];
    assert_eq!(got["tool"], "apple.ocr");
    assert_eq!(got["result"], want.inspect[0].result);
    assert!(got["result"].to_string().contains("Hello"), "{got}");
    assert!(tool_ids().iter().any(|t| t == "apple.remove-bg"));
}

#[test]
fn unknown_grants_and_nonsense_are_errors() {
    let app = App::new();
    let dir = app.id(&app.tmp.dir("in"));
    let job = json!({ "format": "webp" });
    for (cmd, args) in [
        (
            "engine.run",
            json!({ "run": "1", "job": job, "files": [{ "id": "no" }] }),
        ),
        ("engine.probe", json!({ "file": { "id": "no" } })),
        (
            "engine.explain",
            json!({ "job": job, "files": [{ "id": "no" }] }),
        ),
        (
            "batch.start",
            json!({ "run": "1", "job": job, "files": ["no"], "out": dir }),
        ),
        (
            "batch.start",
            json!({ "run": "1", "job": job, "folder": "no", "out": dir }),
        ),
        (
            "batch.start",
            json!({ "run": "1", "job": job, "folder": dir, "out": "no" }),
        ),
        (
            "watch.start",
            json!({ "folder": "no", "out": dir, "job": job }),
        ),
        (
            "watch.start",
            json!({ "folder": dir, "out": "no", "job": job }),
        ),
    ] {
        assert_eq!(
            app.code(cmd, args.clone()),
            "E-DESKTOP-NO-GRANT",
            "{cmd} {args}"
        );
    }
    for job in [
        json!({ "inputs": ["/etc/passwd"] }),
        json!({ "output": "/tmp/x.pdf" }),
        json!({ "in_place": true }),
        json!({ "pipeline": { "steps": [{ "tool": "ml.ocr", "opts": { "model-dir": "/" } }] } }),
    ] {
        assert_eq!(
            app.code("engine.run", json!({ "run": "1", "job": job })),
            "E-DESKTOP-JOB"
        );
    }
    assert_eq!(
        app.code("engine.run", json!({ "run": "1", "job": { "bogus": 1 } })),
        "E-JOB-PARSE"
    );
    for files in [
        json!([{ "bytes": 9 }]),
        json!([{ "bytes": u64::MAX }]),
        json!([{ "bytes": -1 }]),
    ] {
        assert_eq!(
            app.code("engine.run", json!({ "run": "1", "files": files })),
            "E-DESKTOP-BODY"
        );
    }
    let left_over = app.call("engine.run", json!({ "run": "1", "files": [] }), b"x");
    assert_eq!(left_over.unwrap_err().code, "E-DESKTOP-BODY");
    assert_eq!(
        app.code("vision.nothing", json!({ "run": "1" })),
        "E-DESKTOP-NO-VISION"
    );
    assert_eq!(app.code("engine.nothing", json!({})), "E-DESKTOP-CMD");
    // No command panics on arguments of the wrong shape.
    for args in [
        json!(null),
        json!([]),
        json!({ "run": {}, "id": 1, "file": 1, "files": 1, "folder": [], "out": 0, "job": "x" }),
    ] {
        for cmd in [
            "engine.run",
            "engine.probe",
            "engine.cancel",
            "batch.start",
            "batch.cancel",
            "watch.start",
            "watch.stop",
            "models.download",
            "models.cancel",
            "models.remove",
        ] {
            let err = app.call(cmd, args.clone(), &[]).unwrap_err();
            assert_ne!(err.code, "E-INTERNAL", "{cmd} {args}");
        }
    }
    assert!(
        handle(
            &app.host,
            &Request {
                cmd: "file.read".into(),
                ..Request::default()
            }
        )
        .is_none()
    );
}
