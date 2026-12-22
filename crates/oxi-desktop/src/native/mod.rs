//! The native engine for the page: jobs, batch, watch folders, models, Apple Vision.
//! Arguments, answers and events are written down in `docs/desktop.md`.

mod batch;
mod engine;
mod models;
#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests;
mod watch;

use std::collections::{HashMap, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use oxi::{CancelToken, Engine};
use serde_json::{Value, json};

use crate::bridge::{Error, Reply, Request, Result, SharedHost};

/// Answers the commands this side owns; `None` means the command is not one of them.
pub fn handle(host: &SharedHost, req: &Request) -> Option<Result<Reply>> {
    let (family, verb) = req.cmd.split_once('.')?;
    if !matches!(family, "engine" | "batch" | "watch" | "models" | "vision") {
        return None;
    }
    let answer = catch_unwind(AssertUnwindSafe(|| {
        dispatch(&state(host), family, verb, req)
    }));
    Some(answer.unwrap_or_else(|panic| {
        Err(Error::new(
            "E-INTERNAL",
            oxi::shell::panic_message(panic.as_ref()),
        ))
    }))
}

fn dispatch(state: &Arc<State>, family: &str, verb: &str, req: &Request) -> Result<Reply> {
    let args = &req.args;
    let answer = match (family, verb) {
        ("engine", "run") => return engine::run(state, args, &req.body, None),
        ("vision", verb) => {
            let job = engine::vision_job(verb, args)?;
            return engine::run(state, args, &req.body, Some(job));
        }
        ("engine", "tools") => engine::tools()?,
        ("engine", "probe") => engine::probe(state, args, &req.body)?,
        ("engine", "explain") => engine::explain(state, args, &req.body)?,
        ("engine" | "batch", "cancel") => json!({ "cancelled": state.cancel(&run_id(args)?) }),
        ("batch", "start") => batch::start(state, args)?,
        ("watch", "start") => watch::start(state, args)?,
        ("watch", "list") => watch::list(state),
        ("watch", "stop") => watch::stop(state, args)?,
        ("models", "list") => models::list(state, args)?,
        ("models", "download") => models::download(state, args)?,
        ("models", "cancel") => models::cancel(state, args)?,
        ("models", "remove") => models::remove(state, args)?,
        _ => {
            return Err(Error::new(
                "E-DESKTOP-CMD",
                format!("There is no command `{}`.", req.cmd),
            ));
        }
    };
    Ok(Reply::Json(answer))
}

/// Ids of the engine tools this build has, for `app.info`.
pub fn tool_ids() -> Vec<String> {
    let mut ids: Vec<String> = shared_engine()
        .map(|e| e.registry().tools().map(|t| t.id().to_string()).collect())
        .unwrap_or_default();
    ids.sort_unstable();
    ids
}

/// Saved watch folders go on. The app calls this once when it starts.
pub fn start(host: &SharedHost) {
    state(host);
}

/// Stops everything this side runs. The app calls this before it exits.
pub fn stop(host: &SharedHost) {
    let Some(state) = lock(states()).remove(&host.data_dir()) else {
        return;
    };
    for watch in lock(&state.watches).iter() {
        watch.token.cancel();
    }
    for token in lock(&state.runs).live.values() {
        token.cancel();
    }
    // A cancelled download has to end its curl; a cancelled watch job gives its file back.
    let started = Instant::now();
    while !lock(&state.runs).live.is_empty() {
        if started.elapsed() > Duration::from_secs(1) {
            // Something does not end: leave no half download behind.
            oxi::io::models::remove_partial_downloads();
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// What runs for one app: its jobs, watch folders and model store.
struct State {
    host: SharedHost,
    runs: Mutex<Runs>,
    watches: Mutex<Vec<watch::Watch>>,
    store: models::Store,
}

#[derive(Default)]
struct Runs {
    live: HashMap<String, CancelToken>,
    /// Cancels that came before their run: the two calls travel on different threads.
    early: VecDeque<String>,
}

/// How many cancels without a run are remembered.
const EARLY_CANCELS: usize = 64;

fn states() -> &'static Mutex<HashMap<PathBuf, Arc<State>>> {
    static STATES: OnceLock<Mutex<HashMap<PathBuf, Arc<State>>>> = OnceLock::new();
    STATES.get_or_init(Mutex::default)
}

fn state(host: &SharedHost) -> Arc<State> {
    state_with(host, models::Store::of_this_computer)
}

/// The state of this app, made with `store` (and its watch folders started) on first use.
fn state_with(host: &SharedHost, store: impl FnOnce() -> models::Store) -> Arc<State> {
    let mut all = lock(states());
    if let Some(state) = all.get(&host.data_dir()) {
        return Arc::clone(state);
    }
    let state = Arc::new(State {
        host: Arc::clone(host),
        runs: Mutex::default(),
        watches: Mutex::default(),
        store: store(),
    });
    all.insert(host.data_dir(), Arc::clone(&state));
    drop(all);
    watch::resume(&state);
    state
}

/// A job in progress; dropping it frees its id.
struct Run {
    state: Arc<State>,
    id: String,
    token: CancelToken,
}

impl Drop for Run {
    fn drop(&mut self) {
        lock(&self.state.runs).live.remove(&self.id);
    }
}

impl State {
    fn begin(self: &Arc<Self>, id: String, token: CancelToken) -> Result<Run> {
        let mut runs = lock(&self.runs);
        if let Some(at) = runs.early.iter().position(|e| *e == id) {
            runs.early.remove(at);
            return Err(oxi::OxiError::cancelled().into());
        }
        if runs.live.contains_key(&id) {
            return Err(Error::new(
                "E-DESKTOP-RUN-BUSY",
                "A job with this id is already running.",
            ));
        }
        runs.live.insert(id.clone(), token.clone());
        Ok(Run {
            state: Arc::clone(self),
            id,
            token,
        })
    }

    fn cancel(&self, id: &str) -> bool {
        let mut runs = lock(&self.runs);
        if let Some(token) = runs.live.get(id) {
            token.cancel();
            return true;
        }
        if runs.early.len() >= EARLY_CANCELS {
            runs.early.pop_front();
        }
        runs.early.push_back(id.to_string());
        false
    }
}

/// The one engine of this process, with the limits every shell has but no time
/// limit: a person watches the run and can cancel it.
fn shared_engine() -> Result<&'static Engine> {
    static ENGINE: OnceLock<std::result::Result<Engine, Error>> = OnceLock::new();
    ENGINE
        .get_or_init(|| {
            let mut config = oxi::Config::default();
            config.limits.timeout_ms = 0;
            Engine::new(config).map_err(Error::from)
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Lets one event through every 50 ms.
#[derive(Default)]
struct Throttle(Mutex<Option<Instant>>);

impl Throttle {
    fn ready(&self) -> bool {
        let mut last = lock(&self.0);
        if last.is_some_and(|at| at.elapsed() < Duration::from_millis(50)) {
            return false;
        }
        *last = Some(Instant::now());
        true
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn bad_args(message: impl Into<String>) -> Error {
    Error {
        exit_code: 2,
        ..Error::new("E-DESKTOP-ARGS", message)
    }
}

fn text<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| bad_args(format!("`{key}` is missing.")))
}

fn run_id(args: &Value) -> Result<String> {
    match args.get("run") {
        Some(Value::String(id)) if !id.is_empty() => Ok(id.clone()),
        Some(Value::Number(id)) => Ok(id.to_string()),
        _ => Err(bad_args("`run` is missing.")),
    }
}

/// The folder behind the grant in `args[key]`.
fn folder(state: &State, args: &Value, key: &str) -> Result<PathBuf> {
    let path = state.host.path(text(args, key)?)?;
    if !path.is_dir() {
        return Err(bad_args(format!("`{key}` is not a folder.")));
    }
    Ok(path)
}
