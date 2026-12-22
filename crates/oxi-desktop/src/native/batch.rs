//! `batch.*`: one job over many files, each on its own, into a folder. Never replaces a file.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use oxi::{CancelToken, Event, Job, Reporter};
use serde_json::{Value, json};

use super::engine::{load, page_job};
use super::{Run, State, Throttle, bad_args, folder, lock, run_id, shared_engine};
use crate::bridge::{Error, Result};

const MAX_WORKERS: usize = 4;
const MAX_WARNINGS: usize = 100;

pub fn start(state: &Arc<State>, args: &Value) -> Result<Value> {
    let id = run_id(args)?;
    let job = template(state, args.get("job"))?;
    let out = folder(state, args, "out")?;
    let files: Vec<PathBuf> = match (args.get("files"), args.get("folder")) {
        (Some(Value::Array(ids)), None) => ids
            .iter()
            .map(|id| {
                let id = id.as_str().ok_or_else(|| bad_args("`files` holds ids."))?;
                state.host.path(id)
            })
            .collect::<Result<_>>()?,
        (None, Some(_)) => list_files(&folder(state, args, "folder")?)?,
        _ => return Err(bad_args("Give either `files` or `folder`.")),
    };
    if files.is_empty() {
        return Err(bad_args("There are no files to work on."));
    }
    let names: Vec<String> = files.iter().map(|f| name_of(f)).collect();
    let run = state.begin(id, CancelToken::new())?;
    let answer = json!({ "files": names });
    std::thread::spawn(move || work(&run, &job, &files, &names, &out));
    Ok(answer)
}

fn work(run: &Run, job: &Job, files: &[PathBuf], names: &[String], out: &Path) {
    let host = &run.state.host;
    let next = AtomicUsize::new(0);
    let (done, failed, cancelled) = (
        AtomicUsize::new(0),
        AtomicUsize::new(0),
        AtomicUsize::new(0),
    );
    let one = || {
        loop {
            let index = next.fetch_add(1, Ordering::Relaxed);
            let (Some(path), Some(name)) = (files.get(index), names.get(index)) else {
                return;
            };
            let event = {
                let (host, run, name) = (Arc::clone(host), run.id.clone(), name.clone());
                move |state: &str, more: Value| {
                    let mut event = json!({ "type": "batch", "run": run, "file": index, "name": name, "state": state });
                    if let (Some(event), Value::Object(more)) = (event.as_object_mut(), more) {
                        event.extend(more);
                    }
                    host.emit(event);
                }
            };
            if run.token.is_cancelled() {
                cancelled.fetch_add(1, Ordering::Relaxed);
                event("cancelled", Value::Null);
                continue;
            }
            event("running", Value::Null);
            let warnings = Arc::new(Mutex::new(Vec::new()));
            let reporter = {
                let (event, warnings) = (event.clone(), Arc::clone(&warnings));
                let throttle = Throttle::default();
                move |e: Event| match e {
                    Event::Progress { done, total, unit } if throttle.ready() => event(
                        "progress",
                        json!({ "done": done, "total": total, "unit": unit }),
                    ),
                    Event::Warning { code, message, .. } => {
                        let mut warnings = lock(&warnings);
                        if warnings.len() < MAX_WARNINGS {
                            warnings.push(json!({ "code": code, "message": message }));
                        }
                    }
                    _ => {}
                }
            };
            match one_file(&run.state, job, path, out, Arc::new(reporter), &run.token) {
                Ok(grants) => {
                    done.fetch_add(1, Ordering::Relaxed);
                    let warnings = std::mem::take(&mut *lock(&warnings));
                    event("done", json!({ "out": grants, "warnings": warnings }));
                }
                Err(e) if e.code == "E-CANCELLED" => {
                    cancelled.fetch_add(1, Ordering::Relaxed);
                    event("cancelled", Value::Null);
                }
                Err(e) => {
                    failed.fetch_add(1, Ordering::Relaxed);
                    event("failed", json!({ "error": e.to_json() }));
                }
            }
        }
    };
    std::thread::scope(|s| {
        for _ in 0..workers(job, files) {
            s.spawn(one);
        }
    });
    host.emit(json!({
        "type": "batch", "run": run.id, "state": "finished",
        "done": done.into_inner(), "failed": failed.into_inner(), "cancelled": cancelled.into_inner(),
    }));
}

/// Files at once: one for AI jobs (each fills the memory and every core by itself),
/// else up to four, fewer when the largest ones would not fit the engine's memory budget.
fn workers(job: &Job, files: &[PathBuf]) -> usize {
    let Ok(engine) = shared_engine() else {
        return 1;
    };
    let reg = engine.registry();
    let ai = job.pipeline.steps.iter().any(|s| {
        reg.get(&s.tool)
            .is_some_and(|t| oxi::io::model_dir::runs_ml(reg, t, &s.opts))
    });
    if ai {
        return 1;
    }
    let mut sizes: Vec<u64> = files
        .iter()
        .map(|f| std::fs::metadata(f).map_or(0, |m| m.len()))
        .collect();
    sizes.sort_unstable_by(|a, b| b.cmp(a));
    let cores = std::thread::available_parallelism().map_or(1, usize::from);
    let mut used = 0u64;
    sizes
        .iter()
        .take(MAX_WORKERS.min(cores))
        .take_while(|size| {
            used = used.saturating_add(size.saturating_mul(3));
            used <= engine.config().mem_limit
        })
        .count()
        .max(1)
}

/// A job that gets its files later.
pub fn template(state: &State, job: Option<&Value>) -> Result<Job> {
    let job = job.ok_or_else(|| bad_args("`job` is missing."))?;
    let job = page_job(state, &job.to_string())?;
    if !job.inputs.is_empty() || job.dry_run {
        return Err(bad_args(
            "This job cannot bring its own files or be a dry run.",
        ));
    }
    Ok(job)
}

/// Runs `job` on one file and writes what it makes into `out`. Returns the grants.
pub fn one_file(
    state: &State,
    job: &Job,
    path: &Path,
    out: &Path,
    reporter: Arc<dyn Reporter>,
    token: &CancelToken,
) -> Result<Vec<Value>> {
    let mut job = job.clone();
    job.inputs = vec![load(path)?];
    let summary = shared_engine()?.run(&job, reporter, token.clone())?;
    if let Some(failure) = summary.failures.first() {
        return Err(failure.to_error().into());
    }
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let name = name_of(path);
    let stem = split_name(&name).0;
    for report in &summary.inspect {
        let verb = oxi::tool::verb_of(&report.tool);
        let json = serde_json::to_vec_pretty(&report.result).unwrap_or_default();
        files.push((format!("{stem}-{verb}.json"), json));
        // `ml.transcribe` puts the subtitles it was asked for into its report.
        if let Some(subtitle) = report.result.get("subtitle").and_then(Value::as_str)
            && !subtitle.trim().is_empty()
        {
            let vtt = subtitle.trim_start().starts_with("WEBVTT");
            let ext = if vtt { "vtt" } else { "srt" };
            files.push((format!("{stem}.{ext}"), subtitle.into()));
        }
    }
    let mut paths = Vec::new();
    for output in &summary.outputs {
        let data = output.data.as_deref().unwrap_or_default();
        paths.push(write_new(out, &output.path, data)?);
    }
    for (name, data) in &files {
        paths.push(write_new(out, name, data)?);
    }
    paths.into_iter().map(|p| state.host.grant(p)).collect()
}

/// Writes `data` as `name` in `dir`, or as `name-2`, `name-3`, … when that is taken.
fn write_new(dir: &Path, name: &str, data: &[u8]) -> Result<PathBuf> {
    // On a disk without hard links the writer checks and then renames: one at a time.
    static WRITING: Mutex<()> = Mutex::new(());
    let _one = lock(&WRITING);
    let name = match name.rsplit(['/', '\\']).next().unwrap_or_default() {
        "" | "." | ".." => "output",
        name => name,
    };
    let (stem, ext) = split_name(name);
    for n in 1..10_000 {
        let path = match n {
            1 => dir.join(name),
            _ => dir.join(format!("{stem}-{n}{ext}")),
        };
        match oxi::io::write_atomic(&path, data, &oxi::io::WriteOptions::default()) {
            Ok(_) => return Ok(path),
            Err(e) if e.code == "E-IO-EXISTS" => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(Error::new(
        "E-DESKTOP-NAMES",
        format!("There are too many files called {name} in that folder."),
    ))
}

/// `a.tar.gz` is `a` and `.tar.gz`; `.env` has no extension.
fn split_name(name: &str) -> (&str, &str) {
    let dot = name.rfind('.').filter(|at| *at > 0);
    let tar = name.rfind(".tar.").filter(|at| *at > 0);
    name.split_at(tar.or(dot).unwrap_or(name.len()))
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// The files right inside `dir`, sorted: no links, no hidden files.
pub fn list_files(dir: &Path) -> Result<Vec<PathBuf>> {
    let io = |e| Error::from(oxi::OxiError::io(dir.display(), e));
    let mut files = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(io)? {
        let entry = entry.map_err(io)?;
        let hidden = entry.file_name().to_string_lossy().starts_with('.');
        if !hidden && entry.file_type().is_ok_and(|t| t.is_file()) {
            files.push(entry.path());
        }
    }
    files.sort();
    Ok(files)
}
