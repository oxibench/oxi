#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::ffi::{CStr, CString, c_char, c_void};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use super::{
    OXI_ABI_VERSION, Status, guard_status, oxi_abi_version, oxi_cancel_free, oxi_cancel_new,
    oxi_cancel_trigger, oxi_engine_free, oxi_engine_new, oxi_engine_new_ex, oxi_explain, oxi_probe,
    oxi_probe_bytes, oxi_run, oxi_run_ex, oxi_string_free, oxi_tools, oxi_version,
};

/// 1×1 RGB PNG (red pixel), built with zlib. No fixture file.
const PNG_1X1: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
    0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 0, 0, 3, 1,
    1, 0, 201, 254, 146, 239, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

const EXPORTS: &[&str] = &[
    "oxi_version",
    "oxi_abi_version",
    "oxi_engine_new",
    "oxi_engine_new_ex",
    "oxi_engine_free",
    "oxi_cancel_new",
    "oxi_cancel_trigger",
    "oxi_cancel_free",
    "oxi_event_cb",
    "oxi_run",
    "oxi_run_ex",
    "oxi_probe",
    "oxi_probe_bytes",
    "oxi_tools",
    "oxi_explain",
    "oxi_string_free",
];

fn owned(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    // SAFETY: `ptr` is a NUL-terminated string returned by this crate, still allocated.
    unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

fn take(ptr: *mut c_char) -> String {
    let text = owned(ptr);
    oxi_string_free(ptr);
    text
}

struct Engine(*mut super::oxi_engine);

impl Engine {
    fn open(config: &str) -> Self {
        let cfg = CString::new(config).unwrap();
        let ptr = oxi_engine_new(cfg.as_ptr());
        assert!(!ptr.is_null(), "oxi_engine_new rejected {config}");
        Self(ptr)
    }

    fn shared() -> *mut super::oxi_engine {
        // The address is `usize` so the `OnceLock` is `Sync`. The engine lives
        // until the process exits; freeing it from a test would race the others.
        static ENGINE: OnceLock<usize> = OnceLock::new();
        let addr = *ENGINE.get_or_init(|| {
            let engine = Engine::open(r#"{"jobs":2,"deterministic":true}"#);
            let addr = engine.0.expose_provenance();
            std::mem::forget(engine);
            addr
        });
        std::ptr::with_exposed_provenance_mut(addr)
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        oxi_engine_free(self.0);
    }
}

struct Tmp(PathBuf);

impl Tmp {
    fn new() -> Self {
        static N: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "oxi-capi-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn write(path: &Path, bytes: &[u8]) {
    std::fs::write(path, bytes).unwrap();
}

fn job(input: &Path, output: &Path, format: &str) -> String {
    serde_json::json!({
        "inputs": [input.to_str().unwrap()],
        "output": output.to_str().unwrap(),
        "format": format,
        "overwrite": true,
    })
    .to_string()
}

fn run_ex(
    engine: *mut super::oxi_engine,
    recipe: &str,
    cancel: *mut super::oxi_cancel,
) -> (i32, String) {
    let recipe = CString::new(recipe).unwrap();
    let mut out = std::ptr::null_mut();
    let code = oxi_run_ex(
        engine,
        recipe.as_ptr(),
        None,
        std::ptr::null_mut(),
        cancel,
        &mut out,
    );
    (code, take(out))
}

struct Bag {
    events: Mutex<Vec<String>>,
}

extern "C" fn collect(json: *const c_char, user: *mut c_void) {
    if json.is_null() || user.is_null() {
        return;
    }
    // SAFETY: `json` is the callback's temporary C string. `user` is the `Bag`
    // that outlives the `oxi_run_ex` call which invokes this callback.
    let text = unsafe { CStr::from_ptr(json) }
        .to_string_lossy()
        .into_owned();
    let bag = unsafe { &*user.cast::<Bag>() };
    bag.events.lock().unwrap().push(text);
}

#[test]
fn version_abi_and_header() {
    // SAFETY: `oxi_version` returns a static NUL-terminated string.
    let version = unsafe { CStr::from_ptr(oxi_version()) };
    assert_eq!(version.to_str().unwrap(), env!("CARGO_PKG_VERSION"));
    assert_eq!(oxi_abi_version(), OXI_ABI_VERSION);
    assert_eq!(OXI_ABI_VERSION, 1);

    let header =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/include/oxi.h")).unwrap();
    assert!(header.contains("#define OXI_ABI_VERSION 1"));
    for name in EXPORTS {
        assert!(header.contains(name), "header missing {name}");
    }
}

#[test]
fn engine_config_null_empty_and_invalid() {
    let defaults = oxi_engine_new(std::ptr::null());
    assert!(!defaults.is_null());
    oxi_engine_free(defaults);

    let empty = CString::new("").unwrap();
    let from_empty = oxi_engine_new(empty.as_ptr());
    assert!(!from_empty.is_null());
    oxi_engine_free(from_empty);

    let mut err = std::ptr::dangling_mut();
    let bad = CString::new(r#"{"nope":1}"#).unwrap();
    let failed = oxi_engine_new_ex(bad.as_ptr(), &mut err);
    assert!(failed.is_null());
    let text = take(err);
    assert!(text.contains("E-CONFIG-PARSE"), "{text}");
    assert!(text.contains("\"exit_code\":2"), "{text}");

    let mut err = std::ptr::dangling_mut();
    let ok_cfg = CString::new("{}").unwrap();
    let ok = oxi_engine_new_ex(ok_cfg.as_ptr(), &mut err);
    assert!(!ok.is_null());
    assert!(err.is_null());
    oxi_engine_free(ok);

    let garbage = b"\xff\x00";
    assert!(oxi_engine_new(garbage.as_ptr().cast()).is_null());
}

#[test]
fn null_pointers_return_usage_and_do_not_crash() {
    oxi_engine_free(std::ptr::null_mut());
    oxi_string_free(std::ptr::null_mut());
    oxi_cancel_trigger(std::ptr::null_mut());
    oxi_cancel_free(std::ptr::null_mut());

    let engine = Engine::shared();
    assert_eq!(
        oxi_run(
            std::ptr::null_mut(),
            std::ptr::null(),
            None,
            std::ptr::null_mut()
        ),
        2
    );
    assert_eq!(
        oxi_run(engine, std::ptr::null(), None, std::ptr::null_mut()),
        2
    );

    let mut out = std::ptr::null_mut();
    let code = oxi_run_ex(
        std::ptr::null_mut(),
        std::ptr::null(),
        None,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        &mut out,
    );
    assert_eq!(code, 2);
    let text = take(out);
    assert!(text.contains("E-USAGE"), "{text}");

    let mut out = std::ptr::null_mut();
    assert_eq!(oxi_probe(engine, std::ptr::null(), &mut out), 2);
    assert!(take(out).contains("path is NULL"));

    assert_eq!(
        oxi_probe(std::ptr::null_mut(), std::ptr::null(), std::ptr::null_mut()),
        2
    );
    assert_eq!(
        oxi_probe_bytes(
            engine,
            std::ptr::null(),
            4,
            std::ptr::null(),
            std::ptr::null_mut()
        ),
        2
    );
    assert_eq!(oxi_tools(std::ptr::null_mut(), std::ptr::null_mut()), 2);
    assert_eq!(
        oxi_explain(engine, std::ptr::null(), std::ptr::null_mut()),
        2
    );

    let mut out = std::ptr::null_mut();
    let broken = CString::new("{").unwrap();
    assert_eq!(oxi_explain(engine, broken.as_ptr(), &mut out), 2);
    assert!(take(out).contains("E-JOB-PARSE"));
}

#[test]
fn tools_lists_this_build() {
    let mut out = std::ptr::null_mut();
    assert_eq!(oxi_tools(Engine::shared(), &mut out), 0);
    let text = take(out);
    let json: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(json["schema_version"], 1);
    let tools = json["tools"].as_array().unwrap();
    assert!(tools.len() > 3, "{text}");
    assert!(
        tools
            .iter()
            .any(|tool| tool["id"].as_str().unwrap().contains('.'))
    );
    assert!(tools.iter().any(|tool| tool["role"].as_str().is_some()));
}

#[test]
fn probe_path_bytes_missing_and_garbage() {
    let tmp = Tmp::new();
    let path = tmp.join("note.json");
    write(&path, br#"{"hello":"world"}"#);
    let path_c = CString::new(path.to_str().unwrap()).unwrap();
    let engine = Engine::shared();

    let mut out = std::ptr::null_mut();
    assert_eq!(oxi_probe(engine, path_c.as_ptr(), &mut out), 0);
    let report: serde_json::Value = serde_json::from_str(&take(out)).unwrap();
    assert_eq!(report["format"], "json");
    assert!(report["blake3"].as_str().unwrap().len() == 64);

    let mut out = std::ptr::null_mut();
    let name = CString::new("note.json").unwrap();
    let bytes = br#"{"hello":"world"}"#;
    assert_eq!(
        oxi_probe_bytes(engine, bytes.as_ptr(), bytes.len(), name.as_ptr(), &mut out),
        0
    );
    let report: serde_json::Value = serde_json::from_str(&take(out)).unwrap();
    assert_eq!(report["format"], "json");

    let mut out = std::ptr::null_mut();
    assert_eq!(
        oxi_probe_bytes(engine, std::ptr::null(), 0, std::ptr::null(), &mut out),
        3
    );
    assert!(take(out).contains("E-DETECT-UNKNOWN"));

    let mut out = std::ptr::null_mut();
    let noise = [0x00_u8, 0x01, 0x02, 0x03, 0xff];
    let code = oxi_probe_bytes(
        engine,
        noise.as_ptr(),
        noise.len(),
        std::ptr::null(),
        &mut out,
    );
    assert_ne!(code, 0, "{}", take(out));

    let missing = CString::new(tmp.join("no-such-file").to_str().unwrap()).unwrap();
    let mut out = std::ptr::null_mut();
    assert_eq!(oxi_probe(engine, missing.as_ptr(), &mut out), 2);
    assert!(take(out).contains("E-IO-NOT-FOUND"));
}

#[test]
fn convert_json_to_yaml_png_to_jpeg_and_csv_to_json() {
    let tmp = Tmp::new();
    let engine = Engine::shared();

    let json_path = tmp.join("hello.json");
    let yaml_path = tmp.join("hello.yaml");
    write(&json_path, br#"{"hello":"world"}"#);
    let (code, body) = run_ex(
        engine,
        &job(&json_path, &yaml_path, "yaml"),
        std::ptr::null_mut(),
    );
    assert_eq!(code, 0, "{body}");
    let yaml = std::fs::read_to_string(&yaml_path).unwrap();
    assert!(yaml.contains("hello"), "{yaml}");
    assert!(yaml.contains("world"), "{yaml}");
    assert!(body.contains("\"outputs\""), "{body}");

    let png_path = tmp.join("pixel.png");
    let jpg_path = tmp.join("pixel.jpg");
    write(&png_path, PNG_1X1);
    let (code, body) = run_ex(
        engine,
        &job(&png_path, &jpg_path, "jpeg"),
        std::ptr::null_mut(),
    );
    assert_eq!(code, 0, "{body}");
    let jpeg = std::fs::read(&jpg_path).unwrap();
    assert!(jpeg.starts_with(&[0xff, 0xd8, 0xff]), "{body}");

    let csv_path = tmp.join("rows.csv");
    let json_out = tmp.join("rows.json");
    write(&csv_path, b"name,n\napple,2\n");
    let (code, body) = run_ex(
        engine,
        &job(&csv_path, &json_out, "json"),
        std::ptr::null_mut(),
    );
    assert_eq!(code, 0, "{body}");
    let produced = std::fs::read_to_string(&json_out).unwrap();
    assert!(produced.contains("apple"), "{produced}");
    let parsed: serde_json::Value = serde_json::from_str(&produced).unwrap();
    assert!(parsed.is_array() || parsed.is_object(), "{produced}");

    let recipe = CString::new(job(&json_path, &tmp.join("again.yaml"), "yaml")).unwrap();
    assert_eq!(
        oxi_run(engine, recipe.as_ptr(), None, std::ptr::null_mut()),
        0
    );
}

#[test]
fn explain_events_cancel_and_bad_jobs() {
    let tmp = Tmp::new();
    let json_path = tmp.join("hello.json");
    write(&json_path, br#"{"hello":"world"}"#);
    let engine = Engine::shared();
    let recipe = job(&json_path, &tmp.join("out.yaml"), "yaml");

    let recipe_c = CString::new(recipe.as_str()).unwrap();
    let mut out = std::ptr::null_mut();
    assert_eq!(oxi_explain(engine, recipe_c.as_ptr(), &mut out), 0);
    let explained: serde_json::Value = serde_json::from_str(&take(out)).unwrap();
    let lines = explained["lines"].as_array().unwrap();
    assert!(!lines.is_empty(), "{explained}");
    let joined = lines
        .iter()
        .filter_map(|line| line.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(joined.contains("json"), "{joined}");

    let mut bag = Bag {
        events: Mutex::new(Vec::new()),
    };
    let mut summary = std::ptr::null_mut();
    let code = oxi_run_ex(
        engine,
        recipe_c.as_ptr(),
        Some(collect),
        std::ptr::from_mut(&mut bag).cast::<c_void>(),
        std::ptr::null_mut(),
        &mut summary,
    );
    assert_eq!(code, 0, "{}", owned(summary));
    oxi_string_free(summary);
    let events = bag.events.lock().unwrap();
    assert!(events.iter().any(|event| event.contains("\"started\"")));
    assert!(events.iter().any(|event| event.contains("\"finished\"")));
    assert!(events.iter().all(|event| event.contains("schema_version")));
    drop(events);

    let cancel = oxi_cancel_new();
    assert!(!cancel.is_null());
    oxi_cancel_trigger(cancel);
    let (code, body) = run_ex(engine, &recipe, cancel);
    assert_eq!(code, 130, "{body}");
    assert!(body.contains("E-CANCELLED"), "{body}");
    oxi_cancel_free(cancel);

    let (code, body) = run_ex(engine, "{", std::ptr::null_mut());
    assert_eq!(code, 2, "{body}");
    assert!(body.contains("E-JOB-PARSE"), "{body}");

    let (code, body) = run_ex(engine, r#"{"inputs":[]}"#, std::ptr::null_mut());
    assert_eq!(code, 2, "{body}");
    assert!(body.contains("E-INPUT-NONE"), "{body}");

    let unknown = serde_json::json!({
        "inputs": [json_path.to_str().unwrap()],
        "format": "not-a-real-format",
    })
    .to_string();
    let (code, body) = run_ex(engine, &unknown, std::ptr::null_mut());
    assert_eq!(code, 3, "{body}");
    assert!(body.contains("E-FORMAT-UNKNOWN"), "{body}");
}

#[test]
fn tiny_input_limit_is_exit_five() {
    let engine = Engine::open(r#"{"jobs":1,"limits":{"max_input_bytes":8}}"#);
    let mut out = std::ptr::null_mut();
    let bytes = b"0123456789abcdef";
    assert_eq!(
        oxi_probe_bytes(
            engine.0,
            bytes.as_ptr(),
            bytes.len(),
            std::ptr::null(),
            &mut out
        ),
        5
    );
    let text = take(out);
    assert!(text.contains("E-LIMIT-INPUT"), "{text}");
}

#[test]
fn guard_turns_a_panic_into_exit_one() {
    let mut slot = std::ptr::null_mut();
    let code = guard_status(&mut slot, || -> Result<Status, oxi::OxiError> {
        panic!("boom from the c boundary");
    });
    assert_eq!(code, 1);
    let text = take(slot);
    assert!(text.contains("E-INTERNAL"), "{text}");
    assert!(text.contains("boom from the c boundary"), "{text}");
}
