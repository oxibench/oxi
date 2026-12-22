//! `watch.*`: a job for every file that lands in a folder. Saved in `watch.json`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use oxi::{CancelToken, Job, NullReporter, OxiError};
use serde_json::{Value, json};

use super::batch::{list_files, one_file, template};
use super::{State, folder, lock, text};
use crate::bridge::{Error, Result};

/// Time between two looks at a folder. A file is taken when two looks find it unchanged.
const LOOK_EVERY: Duration = Duration::from_millis(if cfg!(test) { 100 } else { 2000 });
/// Names that browsers and copy tools use while a file is on its way.
const ON_ITS_WAY: [&str; 6] = [
    "crdownload",
    "part",
    "partial",
    "download",
    "tmp",
    "opdownload",
];

/// Size and modification time (ms): enough to see that a file changed.
type Stamp = (u64, u64);
type Stamps = BTreeMap<String, Stamp>;

/// One watched folder.
#[derive(Clone)]
pub struct Watch {
    id: String,
    folder: PathBuf,
    out: PathBuf,
    job: Value,
    /// Files that were there at the start or are done.
    seen: Stamps,
    error: Option<Error>,
    pub token: CancelToken,
}

pub fn start(state: &Arc<State>, args: &Value) -> Result<Value> {
    let real = |key| {
        let path = folder(state, args, key)?;
        std::fs::canonicalize(&path).map_err(|e| Error::from(OxiError::io(path.display(), e)))
    };
    let (folder, out) = (real("folder")?, real("out")?);
    template(state, args.get("job"))?;
    let seen = stamps(&folder)?;
    let mut watches = lock(&state.watches);
    if folder.starts_with(&out) || feeds(&watches, &out, &folder) {
        return Err(Error {
            hint: Some("Pick another folder for the results.".into()),
            exit_code: 2,
            ..Error::new(
                "E-DESKTOP-WATCH-OUT",
                "The results would land in the watched folder and start the job again.",
            )
        });
    }
    let id = (1u64..)
        .map(|n| format!("watch-{n}"))
        .find(|id| watches.iter().all(|w| w.id != *id))
        .unwrap_or_default();
    let watch = Watch {
        id,
        folder,
        out,
        job: args.get("job").cloned().unwrap_or_default(),
        seen,
        error: None,
        token: CancelToken::new(),
    };
    watches.push(watch.clone());
    if let Err(e) = save(state, &watches) {
        watches.pop();
        return Err(e);
    }
    drop(watches);
    let answer = to_json(state, &watch);
    spawn(state, watch);
    Ok(answer)
}

/// Whether files written to `from` end up in `to` through other watches.
fn feeds(watches: &[Watch], from: &Path, to: &Path) -> bool {
    let mut open = vec![from];
    let mut known = vec![from];
    while let Some(at) = open.pop() {
        for w in watches.iter().filter(|w| w.folder == at) {
            if w.out == to {
                return true;
            }
            if !known.contains(&w.out.as_path()) {
                known.push(&w.out);
                open.push(&w.out);
            }
        }
    }
    false
}

pub fn list(state: &State) -> Value {
    let watches = lock(&state.watches).clone();
    let watches: Vec<Value> = watches.iter().map(|w| to_json(state, w)).collect();
    json!({ "watches": watches })
}

pub fn stop(state: &State, args: &Value) -> Result<Value> {
    let id = text(args, "id")?;
    let mut watches = lock(&state.watches);
    let Some(at) = watches.iter().position(|w| w.id == id) else {
        return Ok(json!({ "stopped": false }));
    };
    watches.remove(at).token.cancel();
    save(state, &watches)?;
    Ok(json!({ "stopped": true }))
}

fn to_json(state: &State, w: &Watch) -> Value {
    let grant = |path: &Path| {
        state.host.grant(path.to_path_buf()).unwrap_or_else(
            |_| json!({ "id": null, "name": path.file_name().map(|n| n.to_string_lossy()), "dir": true }),
        )
    };
    json!({
        "id": w.id, "folder": grant(&w.folder), "out": grant(&w.out), "job": w.job,
        "kept": !has_password(&w.job),
        "error": w.error.as_ref().map(Error::to_json),
    })
}

// ------------------------------------------------------------ on disk

/// Whether a password is set anywhere in the job. Such a watch lasts until the
/// app closes: a password is never written to disk.
fn has_password(job: &Value) -> bool {
    match job {
        Value::Object(map) => map.iter().any(|(key, value)| {
            let empty = value.is_null() || value.as_str() == Some("");
            (key.to_ascii_lowercase().contains("password") && !empty) || has_password(value)
        }),
        Value::Array(all) => all.iter().any(has_password),
        // A step can be written as text: `pdf.protect:user-password=…`.
        Value::String(text) => text.to_ascii_lowercase().contains("password"),
        _ => false,
    }
}

fn save(state: &State, watches: &[Watch]) -> Result<()> {
    let all: Vec<Value> = watches
        .iter()
        .filter(|w| !has_password(&w.job))
        .map(|w| json!({ "id": w.id, "folder": w.folder, "out": w.out, "job": w.job, "seen": w.seen }))
        .collect();
    let dir = state.host.data_dir();
    let (path, tmp) = (dir.join("watch.json"), dir.join(".watch.json.new"));
    let write = || {
        std::fs::create_dir_all(&dir)?;
        let _ = std::fs::remove_file(&tmp);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        // Folder names are nobody else's business.
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(&tmp)?;
        serde_json::to_writer(&file, &all)?;
        file.sync_all()?;
        std::fs::rename(&tmp, &path)
    };
    write().map_err(|e| OxiError::io("cannot save the watch folders", e).into())
}

/// Starts the saved watches again. Entries that cannot be read are left out.
pub fn resume(state: &Arc<State>) {
    let saved = std::fs::read(state.host.data_dir().join("watch.json")).unwrap_or_default();
    let saved: Vec<Value> = serde_json::from_slice(&saved).unwrap_or_default();
    let watches: Vec<Watch> = saved.iter().filter_map(from_saved).collect();
    lock(&state.watches).extend(watches.iter().cloned());
    for watch in watches {
        spawn(state, watch);
    }
}

fn from_saved(saved: &Value) -> Option<Watch> {
    let field = |key| saved.get(key).and_then(Value::as_str);
    Some(Watch {
        id: field("id")?.to_string(),
        folder: field("folder")?.into(),
        out: field("out")?.into(),
        job: saved.get("job")?.clone(),
        seen: serde_json::from_value(saved.get("seen")?.clone()).ok()?,
        error: None,
        token: CancelToken::new(),
    })
}

// ------------------------------------------------------------ the work

fn stamps(folder: &Path) -> Result<Stamps> {
    let mut all = Stamps::new();
    for path in list_files(folder)? {
        // A file can go away between the two calls.
        if let (Some(name), Ok(meta)) = (path.file_name(), std::fs::symlink_metadata(&path)) {
            let time = meta.modified().ok();
            let time = time.and_then(|t| t.duration_since(UNIX_EPOCH).ok());
            let time = time.map_or(0, |t| u64::try_from(t.as_millis()).unwrap_or(0));
            all.insert(name.to_string_lossy().into_owned(), (meta.len(), time));
        }
    }
    Ok(all)
}

fn spawn(state: &Arc<State>, watch: Watch) {
    let state = Arc::clone(state);
    std::thread::spawn(move || {
        let mut watch = watch;
        match template(&state, Some(&watch.job)) {
            Ok(job) => look(&state, &mut watch, &job),
            Err(e) => {
                watch.error = Some(e);
                put_back(&state, &watch);
            }
        }
    });
}

/// Copies this thread's view of the watch into the shared list and saves it.
fn put_back(state: &State, watch: &Watch) {
    let mut watches = lock(&state.watches);
    if let Some(w) = watches.iter_mut().find(|w| w.id == watch.id) {
        w.seen = watch.seen.clone();
        w.error = watch.error.clone();
        // A full disk is no reason to stop; the next save may work.
        let _ = save(state, &watches);
    }
}

fn look(state: &Arc<State>, watch: &mut Watch, job: &Job) {
    let (id, token) = (watch.id.clone(), watch.token.clone());
    let emit = |file: Option<&str>, word: &str, key: &str, value: Value| {
        state
            .host
            .emit(json!({ "type": "watch", "id": id, "file": file, "state": word, key: value }));
    };
    let mut before = Stamps::new();
    let mut first = true;
    loop {
        if !first {
            std::thread::sleep(LOOK_EVERY);
        }
        first = false;
        if token.is_cancelled() {
            return;
        }
        let now = match stamps(&watch.folder) {
            Ok(now) => now,
            Err(e) => {
                if watch.error.is_none() {
                    emit(None, "failed", "error", e.to_json());
                    watch.error = Some(e);
                    put_back(state, watch);
                }
                continue;
            }
        };
        if watch.error.take().is_some() {
            emit(None, "done", "out", json!([]));
            put_back(state, watch);
        }
        let known = watch.seen.len();
        watch.seen.retain(|name, _| now.contains_key(name));
        if watch.seen.len() != known {
            put_back(state, watch);
        }
        for (name, stamp) in &now {
            let ext = name.rsplit_once('.').map_or("", |(_, ext)| ext);
            if watch.seen.get(name) == Some(stamp)
                || before.get(name) != Some(stamp)
                || stamp.0 == 0
                || ON_ITS_WAY.iter().any(|e| ext.eq_ignore_ascii_case(e))
            {
                continue;
            }
            // Marked before the work: a file that brings the app down must not do so at every start.
            let old = watch.seen.insert(name.clone(), *stamp);
            put_back(state, watch);
            let Ok(run) = state.begin(id.clone(), token.clone()) else {
                return;
            };
            emit(Some(name), "running", "out", json!([]));
            let path = watch.folder.join(name);
            let result = one_file(
                state,
                job,
                &path,
                &watch.out,
                Arc::new(NullReporter),
                &token,
            );
            match result {
                Ok(out) => emit(Some(name), "done", "out", json!(out)),
                Err(e) if e.code == "E-CANCELLED" => {
                    match old {
                        Some(old) => watch.seen.insert(name.clone(), old),
                        None => watch.seen.remove(name),
                    };
                    put_back(state, watch);
                    return;
                }
                Err(e) => emit(Some(name), "failed", "error", e.to_json()),
            }
            drop(run);
            if token.is_cancelled() {
                return;
            }
        }
        before = now;
    }
}
