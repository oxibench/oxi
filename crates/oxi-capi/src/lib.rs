//! C ABI for the Oxibench engine (`liboxi`).
//!
//! Handles are opaque. Structured data is JSON. Return codes are the CLI exit
//! codes. Every exported function catches panics, so a Rust panic does not
//! unwind into C. The header is [`include/oxi.h`](../include/oxi.h).
//!
//! `unsafe` is only used to read or free pointers the caller handed across
//! the boundary. Each block says why that is sound.

#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::ffi::{CStr, CString, c_char, c_void};
use std::panic::AssertUnwindSafe;
use std::sync::Arc;

use oxi::{Arity, CancelToken, Engine, Event, NullReporter, OxiError, Reporter, Role, Stability};

/// ABI version. Matches `OXI_ABI_VERSION` in `include/oxi.h`.
pub const OXI_ABI_VERSION: u32 = 1;

/// Opaque engine handle. C never sees the layout.
#[repr(C, align(8))]
#[allow(non_camel_case_types)]
pub struct oxi_engine {
    _private: [u8; 0],
}

/// Opaque cancel handle. C never sees the layout.
#[repr(C, align(8))]
#[allow(non_camel_case_types)]
pub struct oxi_cancel {
    _private: [u8; 0],
}

/// Event callback. NULL drops events. See `oxi_event_cb` in the header.
#[allow(non_camel_case_types)]
pub type oxi_event_cb = Option<extern "C" fn(event_json: *const c_char, user_data: *mut c_void)>;

struct EngineInner {
    engine: Arc<Engine>,
}

struct CancelInner {
    token: CancelToken,
}

struct Status {
    code: i32,
    body: Option<String>,
}

struct CallbackReporter {
    callback: extern "C" fn(*const c_char, *mut c_void),
    user_data: usize,
}

impl Reporter for CallbackReporter {
    fn emit(&self, event: Event) {
        let json = event.to_ndjson().replace('\0', "");
        let Ok(c_json) = CString::new(json) else {
            return;
        };
        (self.callback)(
            c_json.as_ptr(),
            std::ptr::with_exposed_provenance_mut(self.user_data),
        );
    }
}

fn version_ptr() -> *const c_char {
    concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr().cast()
}

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(message) = payload.downcast_ref::<&str>() {
        return (*message).to_string();
    }
    if let Some(message) = payload.downcast_ref::<String>() {
        return message.clone();
    }
    "the native binding panicked".to_string()
}

fn json_string(value: &serde_json::Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| {
        "{\"code\":\"E-INTERNAL\",\"message\":\"could not serialize JSON\",\"exit_code\":1}"
            .to_string()
    })
}

fn error_json(err: &OxiError) -> String {
    let mut body = serde_json::json!({
        "code": err.code,
        "message": err.message,
        "exit_code": err.exit_code(),
    });
    if let Some(hint) = &err.hint {
        body["hint"] = serde_json::Value::String(hint.clone());
    }
    if let Some(location) = &err.location
        && let Ok(value) = serde_json::to_value(location)
    {
        body["location"] = value;
    }
    json_string(&body)
}

fn internal_json(message: &str) -> String {
    json_string(&serde_json::json!({
        "code": "E-INTERNAL",
        "message": message,
        "exit_code": 1,
    }))
}

fn usage(message: &str) -> OxiError {
    OxiError::usage("E-USAGE", message)
}

/// `text` becomes a C string. Interior NULs are dropped so `CString` cannot fail
/// on them; JSON produced here does not contain NULs.
fn string_into_raw(text: String) -> *mut c_char {
    let clean: String = text.chars().filter(|c| *c != '\0').collect();
    match CString::new(clean) {
        Ok(value) => value.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

fn set_slot(slot: *mut *mut c_char, value: Option<String>) {
    if slot.is_null() {
        return;
    }
    let ptr = match value {
        Some(text) => string_into_raw(text),
        None => std::ptr::null_mut(),
    };
    // SAFETY: `slot` is non-NULL and points at a `char *` the caller owns.
    // We store a fresh allocation or NULL and do not free the previous value.
    unsafe {
        *slot = ptr;
    }
}

fn settle(result: Result<Status, OxiError>) -> Status {
    match result {
        Ok(status) => status,
        Err(err) => Status {
            code: err.exit_code(),
            body: Some(error_json(&err)),
        },
    }
}

fn guard_status(slot: *mut *mut c_char, op: impl FnOnce() -> Result<Status, OxiError>) -> i32 {
    match std::panic::catch_unwind(AssertUnwindSafe(op)) {
        Ok(result) => {
            let status = settle(result);
            set_slot(slot, status.body);
            status.code
        }
        Err(payload) => {
            set_slot(slot, Some(internal_json(&panic_message(&*payload))));
            1
        }
    }
}

fn c_str<'a>(ptr: *const c_char, what: &str) -> Result<&'a str, OxiError> {
    if ptr.is_null() {
        return Err(
            usage(&format!("{what} is NULL")).with_hint("pass a NUL-terminated UTF-8 string")
        );
    }
    // SAFETY: `ptr` is non-NULL. The caller guarantees a readable NUL-terminated
    // string that stays alive for this call.
    let text = unsafe { CStr::from_ptr(ptr) };
    text.to_str()
        .map_err(|_| usage(&format!("{what} is not valid UTF-8")).with_hint("pass UTF-8 text"))
}

fn config_from(ptr: *const c_char) -> Result<oxi::Config, OxiError> {
    if ptr.is_null() {
        return Ok(oxi::Config::default());
    }
    let text = c_str(ptr, "config_json")?;
    oxi::Config::from_json(text)
}

fn make_engine(config_json: *const c_char) -> Result<*mut oxi_engine, OxiError> {
    let config = config_from(config_json)?;
    let engine = Engine::new(config)?;
    let inner = Box::new(EngineInner {
        engine: Arc::new(engine),
    });
    Ok(Box::into_raw(inner).cast::<oxi_engine>())
}

fn engine_from(engine: *mut oxi_engine) -> Result<Arc<Engine>, OxiError> {
    if engine.is_null() {
        return Err(usage("engine is NULL").with_hint("create an engine with oxi_engine_new"));
    }
    // SAFETY: `engine` is a live handle from `oxi_engine_new`. The allocation is
    // an `EngineInner`. We clone the `Arc` and do not drop the box.
    let inner = unsafe { &*engine.cast::<EngineInner>() };
    Ok(Arc::clone(&inner.engine))
}

fn free_engine(engine: *mut oxi_engine) {
    if engine.is_null() {
        return;
    }
    // SAFETY: `engine` was returned by `oxi_engine_new` and has not been freed.
    // The pointer is the address of the `Box<EngineInner>` we allocated.
    drop(unsafe { Box::from_raw(engine.cast::<EngineInner>()) });
}

fn cancel_from(cancel: *mut oxi_cancel) -> CancelToken {
    if cancel.is_null() {
        return CancelToken::new();
    }
    // SAFETY: `cancel` is a live handle from `oxi_cancel_new`. We only clone the
    // token; the caller still owns the allocation.
    let inner = unsafe { &*cancel.cast::<CancelInner>() };
    inner.token.clone()
}

fn free_cancel(cancel: *mut oxi_cancel) {
    if cancel.is_null() {
        return;
    }
    // SAFETY: `cancel` was returned by `oxi_cancel_new` and has not been freed.
    drop(unsafe { Box::from_raw(cancel.cast::<CancelInner>()) });
}

fn reporter_for(on_event: oxi_event_cb, user_data: *mut c_void) -> Arc<dyn Reporter> {
    match on_event {
        Some(callback) => Arc::new(CallbackReporter {
            callback,
            user_data: user_data.expose_provenance(),
        }),
        None => Arc::new(NullReporter),
    }
}

fn run_job(
    engine: *mut oxi_engine,
    recipe_json: *const c_char,
    on_event: oxi_event_cb,
    user_data: *mut c_void,
    cancel: *mut oxi_cancel,
) -> Result<Status, OxiError> {
    let engine = engine_from(engine)?;
    let recipe = c_str(recipe_json, "recipe_json")?;
    let job = oxi::Job::from_json(recipe)?;
    let summary = engine.run(&job, reporter_for(on_event, user_data), cancel_from(cancel))?;
    Ok(Status {
        code: summary.exit_code(),
        body: Some(summary.to_json()),
    })
}

fn probe_bytes_of(
    engine: &Engine,
    data: *const u8,
    len: usize,
    name_hint: *const c_char,
) -> Result<Status, OxiError> {
    let max = engine.config().limits.max_input_bytes;
    let too_big = match u64::try_from(len) {
        Ok(len) => len > max,
        Err(_) => true,
    };
    if too_big {
        return Err(OxiError::limit(
            "INPUT",
            format!("input is {len} bytes, above the limit of {max}"),
        ));
    }
    let bytes: &[u8] = if len == 0 {
        &[]
    } else if data.is_null() {
        return Err(usage("data is NULL").with_hint("pass a pointer to len bytes, or len 0"));
    } else {
        // SAFETY: `data` is non-NULL, `len` is non-zero and within the engine's
        // input limit. The caller guarantees `len` initialized bytes for this call.
        unsafe { std::slice::from_raw_parts(data, len) }
    };
    let name = if name_hint.is_null() {
        None
    } else {
        Some(c_str(name_hint, "name_hint")?)
    };
    let report = engine.probe_bytes(bytes.to_vec(), name)?;
    let body = serde_json::to_string(&report)
        .map_err(|err| OxiError::internal(format!("probe serialization failed: {err}")))?;
    Ok(Status {
        code: 0,
        body: Some(body),
    })
}

fn role_name(role: Role) -> &'static str {
    match role {
        Role::Decode => "decode",
        Role::Encode => "encode",
        Role::Convert => "convert",
        Role::Transform => "transform",
        Role::Inspect => "inspect",
    }
}

fn arity_name(arity: Arity) -> &'static str {
    match arity {
        Arity::One => "one",
        Arity::Many => "many",
    }
}

fn family_of(id: &str) -> &str {
    match id.split_once('.') {
        Some((family, _)) => family,
        None => id,
    }
}

fn tools_body(engine: &Engine) -> String {
    let mut tools = Vec::new();
    for tool in engine.registry().tools() {
        let signature = tool.signature();
        tools.push(serde_json::json!({
            "id": tool.id(),
            "family": family_of(tool.id()),
            "summary": tool.summary(),
            "role": role_name(signature.role),
            "stability": match tool.stability() {
                Stability::Stable => "stable",
                Stability::Experimental => "experimental",
            },
            "input": signature.input.to_string(),
            "output": signature.output.to_string(),
            "input_arity": arity_name(signature.input_arity),
            "output_arity": arity_name(signature.output_arity),
            "options": tool.options().json_schema(),
        }));
    }
    json_string(&serde_json::json!({
        "schema_version": oxi::SCHEMA_VERSION,
        "tools": tools,
    }))
}

fn explain_job(engine: *mut oxi_engine, recipe_json: *const c_char) -> Result<Status, OxiError> {
    let engine = engine_from(engine)?;
    let recipe = c_str(recipe_json, "recipe_json")?;
    let job = oxi::Job::from_json(recipe)?;
    let lines = engine.explain(&job)?;
    Ok(Status {
        code: 0,
        body: Some(json_string(&serde_json::json!({
            "schema_version": oxi::SCHEMA_VERSION,
            "lines": lines,
        }))),
    })
}

/// Static NUL-terminated package version. Do not free.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_version() -> *const c_char {
    match std::panic::catch_unwind(version_ptr) {
        Ok(ptr) => ptr,
        Err(_) => c"unknown".as_ptr(),
    }
}

/// ABI version. `OXI_ABI_VERSION` (1) on success.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_abi_version() -> u32 {
    std::panic::catch_unwind(|| OXI_ABI_VERSION).unwrap_or_default()
}

/// Engine from config JSON. NULL or "" uses defaults. Returns NULL if the config is invalid or the
/// worker pool cannot start.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_engine_new(config_json: *const c_char) -> *mut oxi_engine {
    match std::panic::catch_unwind(AssertUnwindSafe(|| {
        oxi_engine_new_ex(config_json, std::ptr::null_mut())
    })) {
        Ok(ptr) => ptr,
        Err(_) => std::ptr::null_mut(),
    }
}

/// Like `oxi_engine_new`. On failure writes error JSON to `*err_json` when `err_json` is non-NULL
/// (free it with `oxi_string_free`). On success stores NULL there.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_engine_new_ex(
    config_json: *const c_char,
    err_json: *mut *mut c_char,
) -> *mut oxi_engine {
    match std::panic::catch_unwind(AssertUnwindSafe(|| make_engine(config_json))) {
        Ok(Ok(engine)) => {
            set_slot(err_json, None);
            engine
        }
        Ok(Err(err)) => {
            set_slot(err_json, Some(error_json(&err)));
            std::ptr::null_mut()
        }
        Err(payload) => {
            set_slot(err_json, Some(internal_json(&panic_message(&*payload))));
            std::ptr::null_mut()
        }
    }
}

/// Free an engine. NULL is a no-op. Do not use `engine` after this returns.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_engine_free(engine: *mut oxi_engine) {
    let _ = std::panic::catch_unwind(AssertUnwindSafe(|| free_engine(engine)));
}

/// A cancel flag that is not yet triggered.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_cancel_new() -> *mut oxi_cancel {
    match std::panic::catch_unwind(|| {
        Box::into_raw(Box::new(CancelInner {
            token: CancelToken::new(),
        }))
        .cast::<oxi_cancel>()
    }) {
        Ok(ptr) => ptr,
        Err(_) => std::ptr::null_mut(),
    }
}

/// Ask runs holding this flag to stop. NULL is a no-op. Safe to call twice.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_cancel_trigger(cancel: *mut oxi_cancel) {
    let _ = std::panic::catch_unwind(AssertUnwindSafe(|| {
        if cancel.is_null() {
            return;
        }
        // SAFETY: `cancel` is a live handle from `oxi_cancel_new`. `cancel` only
        // stores an atomic flag; triggering it does not free the handle.
        unsafe { (*cancel.cast::<CancelInner>()).token.cancel() };
    }));
}

/// Free a cancel flag. NULL is a no-op.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_cancel_free(cancel: *mut oxi_cancel) {
    let _ = std::panic::catch_unwind(AssertUnwindSafe(|| free_cancel(cancel)));
}

/// Run a recipe. `on_event` may be NULL to drop events. Returns the CLI exit code. NULL `engine` or
/// `recipe_json` returns `OXI_ERR_USAGE`.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_run(
    engine: *mut oxi_engine,
    recipe_json: *const c_char,
    on_event: oxi_event_cb,
    user_data: *mut c_void,
) -> i32 {
    guard_status(std::ptr::null_mut(), || {
        run_job(
            engine,
            recipe_json,
            on_event,
            user_data,
            std::ptr::null_mut(),
        )
    })
}

/// Like `oxi_run`. `cancel` may be NULL. When `out_summary_json` is non-NULL, stores summary JSON
/// on a finished run (including a partial batch) or error JSON when the job itself is rejected or
/// cancelled. Free that string with `oxi_string_free`.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_run_ex(
    engine: *mut oxi_engine,
    recipe_json: *const c_char,
    on_event: oxi_event_cb,
    user_data: *mut c_void,
    cancel: *mut oxi_cancel,
    out_summary_json: *mut *mut c_char,
) -> i32 {
    guard_status(out_summary_json, || {
        run_job(engine, recipe_json, on_event, user_data, cancel)
    })
}

/// Probe a filesystem path. On success `*out_json` is the probe report. On failure it is error JSON
/// when `out_json` is non-NULL. NULL `engine` or `path` returns `OXI_ERR_USAGE`.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_probe(
    engine: *mut oxi_engine,
    path: *const c_char,
    out_json: *mut *mut c_char,
) -> i32 {
    guard_status(out_json, || {
        let engine = engine_from(engine)?;
        let path = c_str(path, "path")?;
        let report = engine.probe_path(std::path::Path::new(path))?;
        let body = serde_json::to_string(&report)
            .map_err(|err| OxiError::internal(format!("probe serialization failed: {err}")))?;
        Ok(Status {
            code: 0,
            body: Some(body),
        })
    })
}

/// Probe `len` bytes. `name_hint` may be NULL. `data` NULL with `len` 0 probes an empty buffer.
/// `data` NULL with `len` > 0 is `OXI_ERR_USAGE`.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_probe_bytes(
    engine: *mut oxi_engine,
    data: *const u8,
    len: usize,
    name_hint: *const c_char,
    out_json: *mut *mut c_char,
) -> i32 {
    guard_status(out_json, || {
        let engine = engine_from(engine)?;
        probe_bytes_of(&engine, data, len, name_hint)
    })
}

/// Every tool in this build, codecs included, as `{"schema_version":1,"tools":[...]}`. Each tool
/// matches `oxi tools --json`.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_tools(engine: *mut oxi_engine, out_json: *mut *mut c_char) -> i32 {
    guard_status(out_json, || {
        let engine = engine_from(engine)?;
        Ok(Status {
            code: 0,
            body: Some(tools_body(&engine)),
        })
    })
}

/// What a recipe would run: `{"schema_version":1,"lines":[...]}`. Does not write outputs.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_explain(
    engine: *mut oxi_engine,
    recipe_json: *const c_char,
    out_json: *mut *mut c_char,
) -> i32 {
    guard_status(out_json, || explain_job(engine, recipe_json))
}

/// Free a string returned through a `char **` out-parameter. NULL is a no-op.
#[unsafe(no_mangle)]
pub extern "C" fn oxi_string_free(ptr: *mut c_char) {
    let _ = std::panic::catch_unwind(AssertUnwindSafe(|| {
        if ptr.is_null() {
            return;
        }
        // SAFETY: `ptr` was allocated by `string_into_raw` (`CString::into_raw`)
        // and has not been freed. `oxi_version` is not one of these pointers.
        drop(unsafe { CString::from_raw(ptr) });
    }));
}

#[cfg(test)]
mod tests;
