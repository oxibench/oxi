//! wasm-bindgen glue: moves bytes, JSON and events across the JS boundary.
//! All logic lives in [`crate::shell`].

use crate::shell::{self, InputFile};
use js_sys::{Array, Atomics, Function, Int32Array, JSON, Object, Reflect, Uint8Array};
use oxi::{CancelToken, Config, Engine, Event, OxiError};
use std::cell::RefCell;
use std::sync::Arc;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

/// Install the panic hook, so a Rust panic prints its message to the console
/// before the instance traps (the `wasm` profile aborts on panic).
#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

/// Version of the worker message protocol this module speaks.
#[wasm_bindgen(js_name = protocolVersion)]
pub fn protocol_version() -> u32 {
    shell::PROTOCOL_VERSION
}

/// Install the bundled fonts from the font pack (`fonts-<hash>.pack` in
/// `dist/fonts/`, listed in `manifest.json`). Needed once per module instance
/// before a job that renders text; such a job throws `E-RENDER-FONTS-MISSING`
/// until then. Throws `E-RENDER-FONTS-CORRUPT` for bytes that are not a
/// complete pack, and leaves the module usable.
#[wasm_bindgen(js_name = installFonts)]
pub fn install_fonts(pack: &[u8]) -> Result<(), JsValue> {
    shell::install_fonts(pack).map_err(|e| js_err(&e))
}

/// Whether the bundled fonts are available in this module instance (always,
/// for a module built with the fonts compiled in).
#[wasm_bindgen(js_name = fontsInstalled)]
pub fn fonts_installed() -> bool {
    shell::fonts_installed()
}

/// Install a model file in this module's in-memory model store, under its
/// relative name from `MODELS.md` (`matting/u2netp.onnx`, `ocr/text-detection.onnx`,
/// ...) or any relative name of a model of your own. ML tools run without
/// `model_dir` read from this store, with the same checks as model files on
/// disk (manifest files must match their size and SHA-256). Returns
/// `{path, bytes, sha256, model, valid}`; throws `E-ML-MODEL-PATH` for an
/// absolute name or one with `..`, and `E-WASM-NO-ML` in a module without ML.
#[wasm_bindgen(js_name = installModel)]
pub fn install_model(path: &str, bytes: Vec<u8>) -> Result<JsValue, JsValue> {
    shell::install_model(path, bytes)
        .map(|j| js_json(&j.to_string()))
        .map_err(|e| js_err(&e))
}

/// Remove a model file from the in-memory store. True when it was installed.
#[wasm_bindgen(js_name = removeModel)]
pub fn remove_model(path: &str) -> bool {
    shell::remove_model(path)
}

/// Names in the in-memory model store, sorted.
#[wasm_bindgen(js_name = modelsInstalled)]
pub fn models_installed() -> Vec<String> {
    shell::models_installed()
}

fn js_json(text: &str) -> JsValue {
    JSON::parse(text).unwrap_or_else(|_| JsValue::from_str(text))
}

fn js_err(e: &OxiError) -> JsValue {
    js_json(&shell::error_json(e).to_string())
}

fn usage(code: &str, message: &str) -> JsValue {
    js_err(&OxiError::usage(code, message))
}

/// Where events of the run in progress go. The engine's reporter must be
/// `Send + Sync`, which a JS function is not, so the reporter is a plain
/// function that looks the sink up here. There is one thread.
struct Sink {
    on_event: Option<Function>,
    cancel_flag: Option<Int32Array>,
    token: CancelToken,
}

thread_local! {
    static SINK: RefCell<Option<Sink>> = const { RefCell::new(None) };
}

/// Clears the sink when a run ends, however it ends.
struct SinkGuard;

impl Drop for SinkGuard {
    fn drop(&mut self) {
        SINK.with(|s| {
            if let Ok(mut s) = s.try_borrow_mut() {
                *s = None;
            }
        });
    }
}

fn deliver(event: Event) {
    SINK.with(|s| {
        let Ok(s) = s.try_borrow() else { return };
        let Some(sink) = s.as_ref() else { return };
        // A page that is cross-origin isolated cancels by setting a shared flag:
        // it is read here, on every event, since this thread cannot receive
        // messages while a run is in progress.
        if let Some(flag) = &sink.cancel_flag
            && Atomics::load(flag, 0).unwrap_or(0) != 0
        {
            sink.token.cancel();
        }
        // The run asked for fonts that are not installed: its result will be
        // discarded (`E-RENDER-FONTS-MISSING`), so stop it at the next check.
        if shell::fonts_missing() {
            sink.token.cancel();
        }
        if let Some(f) = &sink.on_event {
            // An exception thrown by the callback is dropped: events never abort a run.
            let _ = f.call1(&JsValue::NULL, &js_json(&event.to_ndjson()));
        }
    });
}

fn files(inputs: Option<Array>) -> Result<Vec<InputFile>, JsValue> {
    let Some(inputs) = inputs else {
        return Ok(Vec::new());
    };
    let mut out = Vec::with_capacity(inputs.length() as usize);
    for item in inputs.iter() {
        let data = Reflect::get(&item, &"data".into())?;
        let data = if let Some(a) = data.dyn_ref::<Uint8Array>() {
            a.to_vec()
        } else if let Some(b) = data.dyn_ref::<js_sys::ArrayBuffer>() {
            Uint8Array::new(b).to_vec()
        } else {
            return Err(usage(
                "E-WASM-INPUT",
                "each input needs `data` as a Uint8Array or ArrayBuffer",
            ));
        };
        let name = Reflect::get(&item, &"name".into())?.as_string();
        out.push(InputFile { data, name });
    }
    Ok(out)
}

/// The Oxibench engine, as JavaScript sees it.
#[wasm_bindgen(js_name = Engine)]
pub struct WasmEngine {
    engine: Engine,
}

#[wasm_bindgen(js_class = Engine)]
impl WasmEngine {
    /// Create an engine. `config` is the engine config JSON
    /// (`docs/engine-api.md`, section 2); empty or absent gives the defaults.
    #[wasm_bindgen(constructor)]
    pub fn new(config: Option<String>) -> Result<WasmEngine, JsValue> {
        let config = Config::from_json(config.as_deref().unwrap_or("")).map_err(|e| js_err(&e))?;
        let engine = shell::engine(config).map_err(|e| js_err(&e))?;
        Ok(Self { engine })
    }

    /// This module's name, families, tool ids and the formats it reads and writes.
    pub fn info(&self) -> JsValue {
        js_json(&shell::module_info(self.engine.registry()).to_string())
    }

    /// Every tool: id, summary, signature and option schema (JSON Schema).
    pub fn tools(&self) -> JsValue {
        js_json(&shell::tools_json(self.engine.registry()).to_string())
    }

    /// Probe a file: format, MIME type, size, BLAKE3 and family details.
    pub fn probe(&self, data: Vec<u8>, name: Option<String>) -> Result<JsValue, JsValue> {
        // `Vec<u8>`: wasm-bindgen copies the bytes into linear memory once.
        shell::probe_json(&self.engine, data, name.as_deref())
            .map(|j| js_json(&j))
            .map_err(|e| js_err(&e))
    }

    /// What `run` would do, as lines of text.
    pub fn explain(&self, job: &str, inputs: Option<Array>) -> Result<Array, JsValue> {
        let lines = shell::explain(&self.engine, job, files(inputs)?).map_err(|e| js_err(&e))?;
        Ok(lines.into_iter().map(JsValue::from).collect())
    }

    /// Run a job over in-memory inputs (`[{name, data}]`). `on_event` receives
    /// each event object as it happens. `cancel_flag`, an `Int32Array` over a
    /// `SharedArrayBuffer`, cancels the run when its first element becomes
    /// non-zero. Returns `{summary, exit_code, outputs: [{name, format, size,
    /// input, data: Uint8Array}]}`; throws `{code, message, hint, exit_code}`.
    pub fn run(
        &self,
        job: &str,
        inputs: Option<Array>,
        on_event: Option<Function>,
        cancel_flag: Option<Int32Array>,
    ) -> Result<Object, JsValue> {
        let job = shell::build_job(job, files(inputs)?).map_err(|e| js_err(&e))?;
        let token = CancelToken::new();
        SINK.with(|s| {
            let mut s = s
                .try_borrow_mut()
                .map_err(|_| usage("E-WASM-BUSY", "a run is already in progress"))?;
            if s.is_some() {
                return Err(usage("E-WASM-BUSY", "a run is already in progress"));
            }
            *s = Some(Sink {
                on_event,
                cancel_flag,
                token: token.clone(),
            });
            Ok(())
        })?;
        let _guard = SinkGuard;
        let summary =
            shell::run(&self.engine, &job, Arc::new(deliver), token).map_err(|e| js_err(&e))?;

        let outputs = Array::new();
        for o in &summary.outputs {
            let item = Object::new();
            Reflect::set(&item, &"name".into(), &o.path.as_str().into())?;
            Reflect::set(&item, &"input".into(), &o.input.as_str().into())?;
            let format = o.format.as_deref().map_or(JsValue::NULL, JsValue::from);
            Reflect::set(&item, &"format".into(), &format)?;
            Reflect::set(&item, &"size".into(), &JsValue::from(o.size as f64))?;
            // Copies out of linear memory into a fresh ArrayBuffer the caller
            // owns and can transfer.
            let data = o
                .data
                .as_deref()
                .map_or_else(|| Uint8Array::new_with_length(0), Uint8Array::from);
            Reflect::set(&item, &"data".into(), &data)?;
            outputs.push(&item);
        }
        let result = Object::new();
        Reflect::set(&result, &"summary".into(), &js_json(&summary.to_json()))?;
        Reflect::set(
            &result,
            &"exit_code".into(),
            &JsValue::from(summary.exit_code()),
        )?;
        Reflect::set(&result, &"outputs".into(), &outputs)?;
        Ok(result)
    }
}
