//! `engine.*` and `vision.*`: the calls of the page's wasm client, on the native engine.

use std::path::Path;
use std::sync::{Arc, Mutex};

use oxi::event::Envelope;
use oxi::{Bytes, CancelToken, Event, Input, Job, Output, OxiError};
use serde_json::{Value, json};

use super::{State, Throttle, bad_args, lock, run_id, shared_engine};
use crate::bridge::{Error, Reply, Result};

const MODULE: &str = "native";
/// Most events one answer repeats. A hostile file can warn without end.
const MAX_EVENTS: usize = 10_000;

pub fn tools() -> Result<Value> {
    let mut tools: Vec<_> = shared_engine()?.registry().tools().collect();
    tools.sort_by_key(|t| t.id());
    let tools: Vec<Value> = tools.into_iter().map(oxi::shell::tool_json).collect();
    Ok(json!({ "module": MODULE, "tools": tools }))
}

pub fn probe(state: &State, args: &Value, body: &[u8]) -> Result<Value> {
    let file = args
        .get("file")
        .ok_or_else(|| bad_args("`file` is missing."))?;
    let inputs = inputs(state, std::slice::from_ref(file), body)?;
    let Some(Input::Bytes { data, name }) = inputs.into_iter().next() else {
        return Err(bad_args("`file` is missing."));
    };
    let report = shared_engine()?.probe_bytes(data, name.as_deref())?;
    Ok(json!({ "module": MODULE, "report": to_json(serde_json::to_value(&report))? }))
}

pub fn explain(state: &State, args: &Value, body: &[u8]) -> Result<Value> {
    let job = job_with_files(state, args, body, None)?;
    Ok(json!({ "module": MODULE, "lines": shared_engine()?.explain(&job)? }))
}

/// The one-step job behind `vision.<verb>`.
pub fn vision_job(verb: &str, args: &Value) -> Result<Value> {
    let id = format!("apple.{verb}");
    if shared_engine()?.registry().get(&id).is_none() {
        return Err(Error {
            exit_code: 3,
            ..Error::new(
                "E-DESKTOP-NO-VISION",
                format!("Apple Vision has no `{verb}` on this computer."),
            )
        });
    }
    let opts = args.get("opts").cloned().unwrap_or_else(|| json!({}));
    let mut job = json!({ "pipeline": { "steps": [{ "tool": id, "opts": opts }] } });
    if let (Some(job), Some(format)) = (job.as_object_mut(), args.get("format")) {
        job.insert("format".into(), format.clone());
    }
    Ok(job)
}

/// `engine.run`; `job` replaces the job in `args`.
pub fn run(state: &Arc<State>, args: &Value, body: &[u8], job: Option<Value>) -> Result<Reply> {
    let run = state.begin(run_id(args)?, CancelToken::new())?;
    let job = job_with_files(state, args, body, job)?;

    let events = Arc::new(Mutex::new(Vec::new()));
    let reporter = {
        let (events, throttle) = (Arc::clone(&events), Throttle::default());
        let (host, id) = (Arc::clone(&state.host), args.get("run").cloned());
        move |event: Event| {
            let progress = if let Event::Progress { done, total, unit } = &event {
                if !throttle.ready() {
                    return;
                }
                Some(
                    json!({ "type": "progress", "run": id, "done": done, "total": total, "unit": unit }),
                )
            } else {
                None
            };
            let Ok(event) = serde_json::to_value(Envelope {
                schema_version: oxi::SCHEMA_VERSION,
                event,
            }) else {
                return;
            };
            let live = json!({ "type": "engine", "run": id, "event": event });
            if let Some(progress) = progress {
                host.emit(progress);
                host.emit(live);
                return;
            }
            // Emitted under the lock, so the page gets them in the order of the answer.
            let mut events = lock(&events);
            if events.len() < MAX_EVENTS {
                events.push(event);
                host.emit(live);
            }
        }
    };
    let mut summary = shared_engine()?.run(&job, Arc::new(reporter), run.token.clone())?;

    let data: Vec<Bytes> = summary
        .outputs
        .iter_mut()
        .map(|o| o.data.take().unwrap_or_default())
        .collect();
    let outputs: Vec<Value> = summary
        .outputs
        .iter()
        .zip(&data)
        .map(|(o, d)| json!({ "name": o.path, "input": o.input, "format": o.format, "size": d.len() }))
        .collect();
    let head = json!({
        "module": MODULE,
        "exit_code": summary.exit_code(),
        "summary": to_json(serde_json::to_value(&summary))?,
        "outputs": outputs,
        "events": std::mem::take(&mut *lock(&events)),
    })
    .to_string()
    .into_bytes();
    let json = head.len();
    let mut body = head;
    body.reserve_exact(data.iter().map(Bytes::len).sum());
    for d in &data {
        body.extend_from_slice(d);
    }
    Ok(Reply::Bytes {
        meta: json!({ "json": json }),
        body,
    })
}

fn to_json(value: serde_json::Result<Value>) -> Result<Value> {
    value.map_err(|e| OxiError::internal(format!("cannot write the answer: {e}")).into())
}

fn job_with_files(state: &State, args: &Value, body: &[u8], job: Option<Value>) -> Result<Job> {
    let (job, body) = match (job.as_ref().or(args.get("job")), args.get("job_bytes")) {
        (Some(job), _) => (job.to_string(), body),
        (None, Some(n)) => {
            let (job, rest) = take(body, n)?;
            let job = std::str::from_utf8(job).map_err(|_| bad_args("The job is not UTF-8."))?;
            (job.to_string(), rest)
        }
        (None, None) => ("{}".to_string(), body),
    };
    let mut job = page_job(state, &job)?;
    let files = match args.get("files") {
        None => &[],
        Some(Value::Array(files)) => files.as_slice(),
        Some(_) => return Err(bad_args("`files` is not a list.")),
    };
    job.inputs.extend(inputs(state, files, body)?);
    Ok(job)
}

/// Parses a job from the page. It may not name paths; AI steps get the model folder.
pub fn page_job(state: &State, text: &str) -> Result<Job> {
    let mut job = Job::from_json(text)?;
    let names_dir = |opts: &serde_json::Map<String, Value>| {
        opts.keys()
            .any(|k| k.replace('-', "_").eq_ignore_ascii_case("model_dir"))
    };
    if job.inputs.iter().any(|i| !matches!(i, Input::Bytes { .. }))
        || !matches!(job.output, Output::Memory)
        || job.in_place
        || names_dir(&job.convert_opts)
        || job.pipeline.steps.iter().any(|s| names_dir(&s.opts))
    {
        return Err(Error {
            exit_code: 2,
            ..Error::new("E-DESKTOP-JOB", "A job from the page cannot name paths.")
        });
    }
    if let Some(dir) = &state.store.dir {
        let reg = shared_engine()?.registry();
        oxi::io::model_dir::add_model_dir_to_pipeline(reg, &mut job.pipeline, dir);
    }
    Ok(job)
}

/// The job's inputs: grants from disk, the others cut from the body.
fn inputs(state: &State, files: &[Value], mut body: &[u8]) -> Result<Vec<Input>> {
    let mut out = Vec::with_capacity(files.len());
    for file in files {
        if let Some(id) = file.get("id").and_then(Value::as_str) {
            out.push(load(&state.host.path(id)?)?);
            continue;
        }
        let n = file
            .get("bytes")
            .ok_or_else(|| bad_args("A file needs `id` or `bytes`."))?;
        let (data, rest) = take(body, n)?;
        body = rest;
        let name = file.get("name").and_then(Value::as_str);
        out.push(Input::bytes(Bytes::copy_from_slice(data), name));
    }
    if !body.is_empty() {
        return Err(body_error());
    }
    Ok(out)
}

fn take<'b>(body: &'b [u8], n: &Value) -> Result<(&'b [u8], &'b [u8])> {
    n.as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .and_then(|n| body.split_at_checked(n))
        .ok_or_else(body_error)
}

fn body_error() -> Error {
    Error {
        exit_code: 2,
        ..Error::new(
            "E-DESKTOP-BODY",
            "The sizes of the files do not match the bytes that came with them.",
        )
    }
}

/// Reads a file into memory, never mapped: a file that another program cuts short
/// while it is mapped would take the whole app down.
pub fn load(path: &Path) -> Result<Input> {
    let shown = path.display();
    let io = |e| Error::from(OxiError::io(format!("cannot read {shown}"), e));
    let meta = std::fs::metadata(path).map_err(io)?;
    if !meta.is_file() {
        return Err(bad_args(format!("{shown} is not a file.")));
    }
    let limits = &shared_engine()?.config().limits;
    limits.check_input(meta.len())?;
    let data = oxi::io::read_reader(std::fs::File::open(path).map_err(io)?, limits)?;
    let name = path.file_name().map(|n| n.to_string_lossy());
    Ok(Input::bytes(data, name.as_deref()))
}
