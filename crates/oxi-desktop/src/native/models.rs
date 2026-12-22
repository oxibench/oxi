//! `models.*`: the model store of `oxi models`, with its size, hash and licence checks.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use oxi::io::models::{self as mm, FileSpec, FileState, Installed, ModelSpec, licence_notice};
use oxi::{CancelToken, OxiError};
use serde_json::{Value, json};

use super::{State, Throttle, lock, text};
use crate::bridge::{Error, Result};

/// Where the models are, which ones there are and what fetches them.
pub struct Store {
    pub dir: Option<PathBuf>,
    pub specs: Vec<ModelSpec>,
    pub curl: OsString,
}

impl Store {
    pub fn of_this_computer() -> Self {
        Self {
            dir: oxi::io::model_dir::model_dir().map(|(dir, _)| dir),
            specs: oxi::shell::model_specs(),
            curl: "curl".into(),
        }
    }

    fn dir(&self) -> Result<&Path> {
        self.dir
            .as_deref()
            .ok_or_else(|| Error::new("E-MODELS-DIR", "There is no home folder to keep models in."))
    }

    fn spec(&self, args: &Value) -> Result<&ModelSpec> {
        let id = text(args, "id")?;
        self.specs
            .iter()
            .find(|m| m.name == id)
            .ok_or_else(|| Error::new("E-MODELS-UNKNOWN", format!("There is no model `{id}`.")))
    }
}

/// A download's place among the runs, so one table cancels both.
fn run_key(m: &ModelSpec) -> String {
    format!("model:{}", m.name)
}

fn busy(state: &State, m: &ModelSpec) -> bool {
    lock(&state.runs).live.contains_key(&run_key(m))
}

/// The state from the size alone; the tools check the hash before they use a file.
fn quick_state(dir: &Path, file: &FileSpec) -> FileState {
    match std::fs::symlink_metadata(dir.join(&file.name)) {
        Ok(meta) if meta.is_file() && meta.len() == file.bytes => FileState::Ok,
        Ok(meta) => FileState::Size(meta.len()),
        Err(_) => FileState::Missing,
    }
}

pub fn list(state: &State, args: &Value) -> Result<Value> {
    let dir = state.store.dir()?;
    let verify = args.get("verify").and_then(Value::as_bool) == Some(true);
    let mut models = Vec::new();
    for m in &state.store.specs {
        let states: Vec<FileState> = if verify {
            mm::states_of(m, dir, &CancelToken::new())?
        } else {
            m.files.iter().map(|f| quick_state(dir, f)).collect()
        };
        let files: Vec<Value> = m
            .files
            .iter()
            .zip(&states)
            .map(|(f, s)| json!({ "path": f.name, "bytes": f.bytes, "state": s.word() }))
            .collect();
        let status = if busy(state, m) {
            "downloading"
        } else {
            mm::model_status(&states).word()
        };
        models.push(json!({
            "id": m.name, "version": m.version, "summary": m.summary, "licence": m.licence,
            "notice": m.needs_consent().then(|| licence_notice(m)),
            "bytes": m.bytes(), "runnable": m.runnable, "state": status, "files": files,
        }));
    }
    Ok(json!({ "dir": dir, "models": models }))
}

pub fn download(state: &Arc<State>, args: &Value) -> Result<Value> {
    let m = state.store.spec(args)?.clone();
    let dir = state.store.dir()?.to_path_buf();
    if m.needs_consent() && args.get("accept").and_then(Value::as_bool) != Some(true) {
        return Err(Error {
            hint: Some(licence_notice(&m)),
            exit_code: 2,
            ..Error::new(
                "E-MODELS-LICENCE",
                format!("Accept the {} licence of `{}` first.", m.licence, m.name),
            )
        });
    }
    let run = state
        .begin(run_key(&m), CancelToken::new())
        .map_err(|_| is_busy(&m))?;
    let state = Arc::clone(state);
    std::thread::spawn(move || {
        let emit = |word: &str, loaded: u64, error: Option<Value>| {
            state.host.emit(json!({
                "type": "model", "id": m.name, "state": word,
                "loaded": loaded, "total": m.bytes(), "error": error,
            }));
        };
        let throttle = Throttle::default();
        let result = mm::install_model(
            &mm::Fetcher::new(&state.store.curl, &run.token),
            &dir,
            &m,
            &|done, _| {
                if throttle.ready() {
                    emit("downloading", done, None);
                }
            },
        );
        // Freed first: a page that lists the models on this event must not find it busy.
        drop(run);
        match result {
            Ok(Installed::Present | Installed::Downloaded) => emit("installed", m.bytes(), None),
            Err(e) if e.code == "E-CANCELLED" => emit("cancelled", 0, None),
            Err(e) => emit("failed", 0, Some(Error::from(e).to_json())),
        }
    });
    Ok(json!({}))
}

pub fn cancel(state: &State, args: &Value) -> Result<Value> {
    let key = run_key(state.store.spec(args)?);
    let token = lock(&state.runs).live.get(&key).cloned();
    if let Some(token) = &token {
        token.cancel();
    }
    Ok(json!({ "cancelled": token.is_some() }))
}

pub fn remove(state: &Arc<State>, args: &Value) -> Result<Value> {
    let m = state.store.spec(args)?;
    // Holds the model's place, so no download starts while its files go.
    let _run = state
        .begin(run_key(m), CancelToken::new())
        .map_err(|_| is_busy(m))?;
    Ok(json!({ "removed": mm::remove_model(state.store.dir()?, m)? }))
}

fn is_busy(m: &ModelSpec) -> Error {
    OxiError::usage(
        "E-MODELS-BUSY",
        format!("`{}` is downloading; cancel it first.", m.name),
    )
    .into()
}
