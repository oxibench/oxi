//! The engine object Python calls: run a job, probe, list tools, explain.

use crate::error::{self, internal};
use oxi::{Arity, CancelToken, Event, NullReporter, Reporter, Role, Stability, Tool};
use pyo3::prelude::*;
use pyo3::types::PyBytes;
use std::panic::AssertUnwindSafe;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Cooperative cancel flag. Clones passed into a run share the flag.
#[pyclass(frozen, module = "oxi", name = "CancelHandle")]
pub struct CancelHandle {
    token: CancelToken,
}

#[pymethods]
impl CancelHandle {
    #[new]
    fn new() -> Self {
        Self {
            token: CancelToken::new(),
        }
    }

    /// Ask the run to stop. Tools notice at the next page, frame or chunk.
    fn cancel(&self) {
        self.token.cancel();
    }

    /// Whether [`cancel`](Self::cancel) has been called.
    fn is_cancelled(&self) -> bool {
        self.token.is_cancelled()
    }
}

/// One process-wide engine. Create it with a config JSON object (`{}` is the default).
#[pyclass(frozen, module = "oxi", name = "_Engine")]
pub struct Engine {
    inner: Arc<oxi::Engine>,
}

#[pymethods]
impl Engine {
    #[new]
    fn new(py: Python<'_>, config_json: &str) -> PyResult<Self> {
        let config = oxi::Config::from_json(config_json).map_err(|e| error::to_py(py, &e))?;
        let engine = oxi::Engine::new(config).map_err(|e| error::to_py(py, &e))?;
        Ok(Self {
            inner: Arc::new(engine),
        })
    }

    /// Run recipe JSON. Returns `(summary_json, output_bytes)`.
    ///
    /// `output_bytes` lines up with `outputs` in the summary. `None` means that
    /// output was written to a path rather than kept in memory. Per-input
    /// failures stay in the summary; an invalid job or a cancel raises.
    ///
    /// The calling thread detaches from the interpreter while the engine runs
    /// and reattaches to deliver `on_event` (one NDJSON line) and to notice Ctrl-C.
    #[pyo3(signature = (job_json, on_event=None, cancel=None))]
    fn run(
        &self,
        py: Python<'_>,
        job_json: &str,
        on_event: Option<Py<PyAny>>,
        cancel: Option<&Bound<'_, CancelHandle>>,
    ) -> PyResult<(String, Vec<Option<Py<PyBytes>>>)> {
        let token = match cancel {
            Some(handle) => handle.borrow().token.clone(),
            None => CancelToken::new(),
        };
        let callback = on_event.map(|cb| {
            Arc::new(CallbackReporter {
                cb,
                cancel: token.clone(),
                error: Mutex::new(None),
            })
        });
        let reporter: Arc<dyn Reporter> = match &callback {
            Some(cb) => Arc::clone(cb) as Arc<dyn Reporter>,
            None => Arc::new(NullReporter),
        };
        let engine = Arc::clone(&self.inner);
        let job_json = job_json.to_string();
        let worker_token = token.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let worker = std::thread::Builder::new()
            .name("oxi-run".to_string())
            .spawn(move || {
                let result = std::panic::catch_unwind(AssertUnwindSafe(|| {
                    engine.run_json(&job_json, reporter, worker_token)
                }));
                let _ = tx.send(result);
            })
            .map_err(|e| internal(py, format!("could not start the engine thread: {e}")))?;

        // `Receiver` is not `Sync`. A mutex makes the detach closure `Send`,
        // which PyO3 requires while the GIL is released.
        let inbox = Mutex::new(rx);
        // Join before dropping `callback`, so the worker's reporter clone is
        // gone and the last `Py` reference is released on this thread.
        let waited = wait(py, &inbox, &token);
        let joined = worker.join();
        let payload = waited?;
        if let Err(panic) = joined
            && payload.is_err()
        {
            return Err(internal(py, panic_text(panic.as_ref())));
        }
        if let Some(cb) = &callback
            && let Some(err) = cb.take_error()
        {
            return Err(err);
        }
        finish(py, payload)
    }

    /// Probe a file path. Returns the probe report as a JSON string.
    fn probe_path(&self, py: Python<'_>, path: &str) -> PyResult<String> {
        let engine = Arc::clone(&self.inner);
        let path = path.to_string();
        let report = py
            .detach(move || engine.probe_path(Path::new(&path)))
            .map_err(|e| error::to_py(py, &e))?;
        serde_json::to_string(&report)
            .map_err(|e| internal(py, format!("probe report could not be encoded: {e}")))
    }

    /// Probe bytes already in memory. `name` is a file-name hint.
    #[pyo3(signature = (data, name=None))]
    fn probe_bytes(&self, py: Python<'_>, data: &[u8], name: Option<String>) -> PyResult<String> {
        let engine = Arc::clone(&self.inner);
        let data = data.to_vec();
        let report = py
            .detach(move || engine.probe_bytes(data, name.as_deref()))
            .map_err(|e| error::to_py(py, &e))?;
        serde_json::to_string(&report)
            .map_err(|e| internal(py, format!("probe report could not be encoded: {e}")))
    }

    /// Resolved tools and conversion routes for a recipe JSON document.
    fn explain(&self, py: Python<'_>, job_json: &str) -> PyResult<Vec<String>> {
        let job = oxi::Job::from_json(job_json).map_err(|e| error::to_py(py, &e))?;
        let engine = Arc::clone(&self.inner);
        py.detach(move || engine.explain(&job))
            .map_err(|e| error::to_py(py, &e))
    }

    /// Tools and their option schemas, as a JSON array.
    ///
    /// `all` includes codecs. Otherwise only user-facing tools are listed,
    /// matching `oxi tools --json`.
    #[pyo3(signature = (all=false))]
    fn tools(&self, py: Python<'_>, all: bool) -> PyResult<String> {
        let registry = Arc::clone(self.inner.registry());
        let json = py.detach(move || tools_json(&registry, all));
        Ok(json)
    }
}

type RunPayload = std::thread::Result<oxi::Result<oxi::RunSummary>>;

/// Wait until the worker sends a result, polling Ctrl-C on the calling thread.
fn wait(
    py: Python<'_>,
    rx: &Mutex<std::sync::mpsc::Receiver<RunPayload>>,
    cancel: &CancelToken,
) -> PyResult<RunPayload> {
    loop {
        if let Err(err) = py.check_signals() {
            cancel.cancel();
            // Let the engine observe the flag before the exception propagates.
            py.detach(|| {
                if let Ok(guard) = rx.lock() {
                    let _ = guard.recv();
                }
            });
            return Err(err);
        }
        match py.detach(|| match rx.lock() {
            Ok(guard) => guard.recv_timeout(Duration::from_millis(50)),
            Err(_) => Err(std::sync::mpsc::RecvTimeoutError::Disconnected),
        }) {
            Ok(payload) => return Ok(payload),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return Err(internal(py, "the engine thread stopped without a result"));
            }
        }
    }
}

fn finish(py: Python<'_>, payload: RunPayload) -> PyResult<(String, Vec<Option<Py<PyBytes>>>)> {
    let summary = match payload {
        Ok(Ok(summary)) => summary,
        Ok(Err(err)) => return Err(error::to_py(py, &err)),
        Err(panic) => return Err(internal(py, panic_text(panic.as_ref()))),
    };
    let mut blobs = Vec::with_capacity(summary.outputs.len());
    for output in &summary.outputs {
        blobs.push(
            output
                .data
                .as_ref()
                .map(|bytes| PyBytes::new(py, bytes).unbind()),
        );
    }
    Ok((summary.to_json(), blobs))
}

fn panic_text(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() {
        return format!("rust panic: {text}");
    }
    if let Some(text) = payload.downcast_ref::<String>() {
        return format!("rust panic: {text}");
    }
    "rust panic".to_string()
}

struct CallbackReporter {
    cb: Py<PyAny>,
    cancel: CancelToken,
    error: Mutex<Option<PyErr>>,
}

impl CallbackReporter {
    fn take_error(&self) -> Option<PyErr> {
        self.error.lock().ok().and_then(|mut guard| guard.take())
    }
}

impl Reporter for CallbackReporter {
    fn emit(&self, event: Event) {
        if self.error.lock().ok().is_some_and(|guard| guard.is_some()) {
            return;
        }
        let line = event.to_ndjson();
        let failed = Python::attach(|py| self.cb.call1(py, (line,)).err());
        if let Some(err) = failed {
            self.cancel.cancel();
            if let Ok(mut guard) = self.error.lock()
                && guard.is_none()
            {
                *guard = Some(err);
            }
        }
    }
}

fn tools_json(registry: &oxi::Registry, all: bool) -> String {
    let listed: Vec<&dyn Tool> = if all {
        registry.tools().collect()
    } else {
        registry.user_tools().collect()
    };
    let rows: Vec<serde_json::Value> = listed.iter().map(|tool| tool_json(*tool)).collect();
    serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
}

fn tool_json(tool: &dyn Tool) -> serde_json::Value {
    let sig = tool.signature();
    serde_json::json!({
        "id": tool.id(),
        "family": oxi::tool::family_of(tool.id()),
        "summary": tool.summary(),
        "role": role_name(sig.role),
        "stability": match tool.stability() {
            Stability::Stable => "stable",
            Stability::Experimental => "experimental",
        },
        "input": sig.input.to_string(),
        "output": sig.output.to_string(),
        "input_arity": arity_name(sig.input_arity),
        "output_arity": arity_name(sig.output_arity),
        "options": tool.options().json_schema(),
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
