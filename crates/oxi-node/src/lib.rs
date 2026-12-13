//! Node binding for the Oxibench engine.
//!
//! The native surface is small on purpose: build an engine, run one job, probe
//! a path or a buffer, list the tools in this build, and explain a job. Streams,
//! the pipeline builder, and `AbortSignal` live in the JavaScript wrapper.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::Arc;

use napi::bindgen_prelude::{AsyncTask, Buffer, Env, Result, Task};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Error, Status};
use napi_derive::napi;

/// One process-wide engine. It owns the registry and the rayon pool.
#[napi]
pub struct NativeEngine {
    inner: Arc<oxi::Engine>,
}

/// Cooperative cancel flag shared with a running job.
///
/// JavaScript calls [`CancelHandle::cancel`] from an `AbortSignal` listener.
#[napi]
pub struct CancelHandle {
    token: oxi::CancelToken,
}

#[napi]
impl CancelHandle {
    /// A flag that is not yet cancelled.
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            token: oxi::CancelToken::new(),
        }
    }

    /// Ask the running job to stop. Safe to call more than once, from any thread.
    #[napi]
    pub fn cancel(&self) {
        self.token.cancel();
    }
}

impl Default for CancelHandle {
    fn default() -> Self {
        Self::new()
    }
}

#[napi]
impl NativeEngine {
    /// `config_json` is engine config JSON. `"{}"` selects the library defaults.
    #[napi(constructor)]
    pub fn new(config_json: String) -> Result<Self> {
        guard(move || {
            let config = oxi::Config::from_json(&config_json)?;
            let engine = oxi::Engine::new(config)?;
            Ok(Self {
                inner: Arc::new(engine),
            })
        })
    }
}

/// What [`run_job`] resolves to. Memory outputs are `buffers`, aligned by `buffer_index`.
#[napi(object)]
pub struct RunResultJs {
    /// `RunSummary` JSON. Memory bytes are not in this string.
    pub summary_json: String,
    /// [`oxi::RunSummary::exit_code`].
    pub exit_code: i32,
    /// Indexes into the summary's `outputs` array for each entry of `buffers`.
    pub buffer_index: Vec<u32>,
    /// Bytes of the memory outputs. File outputs are absent.
    pub buffers: Vec<Buffer>,
}

/// Bytes collected from a finished run, before they become JavaScript buffers.
pub struct RunPayload {
    summary_json: String,
    exit_code: i32,
    buffers: Vec<Option<Vec<u8>>>,
}

/// Run a recipe JSON string on the libuv pool.
///
/// `buffers` replaces each `{"type":"bytes"}` input, in order. An empty list
/// leaves base64 payloads in the JSON untouched.
#[napi]
pub fn run_job(
    engine: &NativeEngine,
    job_json: String,
    buffers: Vec<Buffer>,
    on_event: Arc<ThreadsafeFunction<String, ()>>,
    cancel: &CancelHandle,
) -> AsyncTask<RunJob> {
    AsyncTask::new(RunJob {
        engine: Arc::clone(&engine.inner),
        job_json,
        buffers: owned_buffers(buffers),
        on_event: Some(on_event),
        cancel: cancel.token.clone(),
    })
}

/// Probe a filesystem path or an in-memory buffer.
#[napi]
pub fn probe_input(
    engine: &NativeEngine,
    path: Option<String>,
    bytes: Option<Buffer>,
    name: Option<String>,
) -> AsyncTask<ProbeTask> {
    AsyncTask::new(ProbeTask {
        engine: Arc::clone(&engine.inner),
        path,
        bytes: bytes.map(|buf| Vec::from(buf.as_ref())),
        name,
    })
}

/// JSON `{ schema_version, tools }` for every tool in this build.
#[napi]
pub fn list_tools(engine: &NativeEngine) -> Result<String> {
    let engine = Arc::clone(&engine.inner);
    guard(move || Ok(tools_json(&engine)))
}

/// Lines from [`oxi::Engine::explain`].
#[napi]
pub fn explain_job(
    engine: &NativeEngine,
    job_json: String,
    buffers: Vec<Buffer>,
) -> AsyncTask<ExplainTask> {
    AsyncTask::new(ExplainTask {
        engine: Arc::clone(&engine.inner),
        job_json,
        buffers: owned_buffers(buffers),
    })
}

/// Panic on the libuv pool and come back as a rejected promise.
///
/// The JavaScript tests call this to prove a Rust panic does not abort the process.
#[napi]
pub fn panic_on_pool() -> AsyncTask<PanicTask> {
    AsyncTask::new(PanicTask)
}

/// Background job. `compute` runs off the JavaScript thread.
pub struct RunJob {
    engine: Arc<oxi::Engine>,
    job_json: String,
    buffers: Vec<Vec<u8>>,
    on_event: Option<Arc<ThreadsafeFunction<String, ()>>>,
    cancel: oxi::CancelToken,
}

#[napi]
impl Task for RunJob {
    type Output = RunPayload;
    type JsValue = RunResultJs;

    fn compute(&mut self) -> Result<Self::Output> {
        let engine = Arc::clone(&self.engine);
        let job_json = std::mem::take(&mut self.job_json);
        let buffers = std::mem::take(&mut self.buffers);
        let on_event = self.on_event.take();
        let cancel = self.cancel.clone();
        guard(move || {
            let mut job = oxi::Job::from_json(&job_json)?;
            inject_buffers(&mut job, buffers)?;
            let reporter = event_reporter(on_event);
            let summary = engine.run(&job, reporter, cancel)?;
            Ok(payload_from(summary))
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        let mut buffer_index = Vec::new();
        let mut buffers = Vec::new();
        for (index, bytes) in output.buffers.into_iter().enumerate() {
            if let Some(bytes) = bytes {
                buffer_index.push(u32::try_from(index).unwrap_or(u32::MAX));
                buffers.push(Buffer::from(bytes));
            }
        }
        Ok(RunResultJs {
            summary_json: output.summary_json,
            exit_code: output.exit_code,
            buffer_index,
            buffers,
        })
    }
}

/// Background probe.
pub struct ProbeTask {
    engine: Arc<oxi::Engine>,
    path: Option<String>,
    bytes: Option<Vec<u8>>,
    name: Option<String>,
}

#[napi]
impl Task for ProbeTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<Self::Output> {
        let engine = Arc::clone(&self.engine);
        let path = self.path.take();
        let bytes = self.bytes.take();
        let name = self.name.take();
        guard(move || {
            let report = match (path, bytes) {
                (Some(path), None) => engine.probe_path(Path::new(&path))?,
                (None, Some(bytes)) => engine.probe_bytes(bytes, name.as_deref())?,
                _ => {
                    return Err(oxi::OxiError::usage(
                        "E-USAGE",
                        "probe needs either a path or a buffer",
                    ));
                }
            };
            serde_json::to_string(&report).map_err(|err| {
                oxi::OxiError::internal(format!("probe serialization failed: {err}"))
            })
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// Background explain.
pub struct ExplainTask {
    engine: Arc<oxi::Engine>,
    job_json: String,
    buffers: Vec<Vec<u8>>,
}

#[napi]
impl Task for ExplainTask {
    type Output = Vec<String>;
    type JsValue = Vec<String>;

    fn compute(&mut self) -> Result<Self::Output> {
        let engine = Arc::clone(&self.engine);
        let job_json = std::mem::take(&mut self.job_json);
        let buffers = std::mem::take(&mut self.buffers);
        guard(move || {
            let mut job = oxi::Job::from_json(&job_json)?;
            inject_buffers(&mut job, buffers)?;
            engine.explain(&job)
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// Deliberate panic, caught and returned as `E-INTERNAL`.
pub struct PanicTask;

#[napi]
impl Task for PanicTask {
    type Output = bool;
    type JsValue = bool;

    fn compute(&mut self) -> Result<Self::Output> {
        guard(boom)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[allow(clippy::panic)]
fn boom() -> oxi::Result<bool> {
    panic!("oxi-node test panic")
}

struct EventReporter {
    callback: Arc<ThreadsafeFunction<String, ()>>,
}

impl oxi::Reporter for EventReporter {
    fn emit(&self, event: oxi::Event) {
        // Blocking so an `onEvent` that aborts is visible before the worker continues.
        // The caller is a libuv or rayon worker, never the JavaScript thread.
        let _status = self
            .callback
            .call(Ok(event.to_ndjson()), ThreadsafeFunctionCallMode::Blocking);
    }
}

fn event_reporter(on_event: Option<Arc<ThreadsafeFunction<String, ()>>>) -> Arc<dyn oxi::Reporter> {
    match on_event {
        Some(callback) => Arc::new(EventReporter { callback }),
        None => Arc::new(oxi::NullReporter),
    }
}

fn payload_from(summary: oxi::RunSummary) -> RunPayload {
    let buffers = summary
        .outputs
        .iter()
        .map(|output| output.data.as_ref().map(|bytes| Vec::from(bytes.as_ref())))
        .collect();
    RunPayload {
        exit_code: summary.exit_code(),
        summary_json: summary.to_json(),
        buffers,
    }
}

fn owned_buffers(buffers: Vec<Buffer>) -> Vec<Vec<u8>> {
    buffers
        .into_iter()
        .map(|buf| Vec::from(buf.as_ref()))
        .collect()
}

/// Fill `{"type":"bytes","data":""}` inputs from `buffers`, in order.
///
/// An empty `buffers` list means the JSON already carries base64 payloads.
fn inject_buffers(job: &mut oxi::Job, buffers: Vec<Vec<u8>>) -> oxi::Result<()> {
    if buffers.is_empty() {
        return Ok(());
    }
    let mut buffers = buffers.into_iter();
    for input in &mut job.inputs {
        if let oxi::Input::Bytes { data, .. } = input {
            match buffers.next() {
                Some(buf) => *data = oxi::Bytes::from(buf),
                None => {
                    return Err(oxi::OxiError::usage(
                        "E-JOB-PARSE",
                        "a memory input was declared without its bytes",
                    ));
                }
            }
        }
    }
    if buffers.next().is_some() {
        return Err(oxi::OxiError::usage(
            "E-JOB-PARSE",
            "more byte buffers were given than memory inputs",
        ));
    }
    Ok(())
}

fn tools_json(engine: &oxi::Engine) -> String {
    let mut tools = Vec::new();
    for tool in engine.registry().tools() {
        let signature = tool.signature();
        tools.push(serde_json::json!({
            "id": tool.id(),
            "summary": tool.summary(),
            "role": json_of(&signature.role),
            "stability": json_of(&tool.stability()),
            "input": signature.input.to_string(),
            "output": signature.output.to_string(),
            "inputArity": json_of(&signature.input_arity),
            "outputArity": json_of(&signature.output_arity),
            "options": tool.options().json_schema(),
        }));
    }
    serde_json::to_string(&serde_json::json!({
        "schema_version": oxi::SCHEMA_VERSION,
        "tools": tools,
    }))
    .unwrap_or_else(|_| "{\"schema_version\":1,\"tools\":[]}".to_string())
}

fn json_of<T: serde::Serialize>(value: &T) -> serde_json::Value {
    serde_json::to_value(value).unwrap_or(serde_json::Value::Null)
}

fn to_napi(err: &oxi::OxiError) -> Error {
    let mut body = serde_json::json!({
        "code": err.code,
        "message": err.message,
        "exitCode": err.exit_code(),
    });
    if let Some(hint) = &err.hint {
        body["hint"] = serde_json::Value::String(hint.clone());
    }
    if let Some(location) = &err.location
        && let Ok(value) = serde_json::to_value(location)
    {
        body["location"] = value;
    }
    let text = serde_json::to_string(&body).unwrap_or_else(|_| {
        "{\"code\":\"E-INTERNAL\",\"message\":\"error serialization failed\",\"exitCode\":1}"
            .to_string()
    });
    Error::new(Status::GenericFailure, text)
}

fn panic_message(payload: Box<dyn std::any::Any + Send>) -> String {
    if let Some(message) = payload.downcast_ref::<&str>() {
        return (*message).to_string();
    }
    if let Some(message) = payload.downcast_ref::<String>() {
        return message.clone();
    }
    "the native binding panicked".to_string()
}

fn guard<T>(op: impl FnOnce() -> oxi::Result<T>) -> Result<T> {
    match catch_unwind(AssertUnwindSafe(op)) {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(err)) => Err(to_napi(&err)),
        Err(payload) => Err(to_napi(&oxi::OxiError::internal(panic_message(payload)))),
    }
}
