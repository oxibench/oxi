//! The window, its menu, the site files, dialogs and file grants.

mod assets;
mod grants;
#[cfg(any(feature = "window", test))]
mod instance;
#[cfg(all(feature = "window", target_os = "macos"))]
mod menu;
#[cfg(debug_assertions)]
pub mod serve;
#[cfg(feature = "window")]
pub mod window;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use oxi::io::{WriteOptions, write_atomic};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde_json::{Value, json};

use assets::NATIVE;
pub use assets::Site;
use grants::{Grants, describe, stat};

use crate::bridge::{Error, Host, Reply, Request, Result, SharedHost};
use crate::native;

/// Longest `x-oxi-args`, still percent-encoded.
const MAX_ARGS: usize = 4 << 20;
/// Most files one folder listing answers with.
const MAX_LIST: usize = 10_000;

/// What the page asks of the window itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowOp {
    /// Follow the page: light, dark, or `None` for the system's.
    Theme(Option<Light>),
    /// The page has unsaved work.
    Dirty(bool),
    /// Close without asking.
    Close,
    /// The page can take events.
    Ready,
    /// Move with the pointer: the button went down on the page's title bar.
    Drag,
    /// Fill the screen, or go back: a double click on the title bar.
    Zoom,
}

/// A fixed colour scheme.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Light {
    /// Light.
    Light,
    /// Dark.
    Dark,
}

/// What a file dialog should offer.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Pick {
    /// More than one file.
    pub multiple: bool,
    /// Folders instead of files.
    pub folder: bool,
    /// Lowercase, without dots; empty means every file.
    pub extensions: Vec<String>,
}

/// The part that differs between the real window and `--serve`. Called from worker threads.
pub trait Front: Send + Sync {
    /// Delivers an `oxi:native` event.
    fn emit(&self, event: Value);
    /// Asks for files or a folder; empty when cancelled.
    fn pick(&self, ask: &Pick) -> Vec<PathBuf>;
    /// Asks where to save; `None` when cancelled.
    fn save_as(&self, name: &str, folder: Option<&Path>) -> Option<PathBuf>;
    /// Changes the window.
    fn window(&self, op: WindowOp);
    /// Opens a checked https address in the browser.
    fn browse(&self, url: &str);
    /// Shows a file in Finder or its like.
    fn reveal(&self, path: &Path);
}

/// An HTTP-like answer, for the window's scheme and for `--serve`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    /// Status code.
    pub status: u16,
    /// Lowercase names.
    pub headers: Vec<(String, String)>,
    /// The bytes.
    pub body: Vec<u8>,
}

impl Answer {
    fn new(status: u16, body: Vec<u8>) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body,
        }
    }

    fn text(status: u16, text: &str) -> Self {
        let mut a = Self::new(status, text.as_bytes().to_vec());
        a.set("content-type", "text/plain; charset=utf-8");
        a
    }

    fn set(&mut self, name: &str, value: &str) {
        self.headers.retain(|(n, _)| n != name);
        self.headers.push((name.to_string(), value.to_string()));
    }

    #[cfg(test)]
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

/// One request, from the window's scheme or from `--serve`.
#[derive(Debug, Clone, Default)]
pub struct Call {
    /// `GET` or `POST`.
    pub method: String,
    /// Percent-encoded path without the query.
    pub path: String,
    /// The `x-oxi-args` header.
    pub args: Option<String>,
    /// The `range` header.
    pub range: Option<String>,
    /// The `x-oxi-length` header: how many bytes the page sent.
    pub length: Option<String>,
    /// Raw bytes.
    pub body: Vec<u8>,
}

/// The app behind the window: the site, the grants and the bridge.
pub struct App {
    site: Site,
    grants: Grants,
    data: PathBuf,
    front: Box<dyn Front>,
    ready: AtomicBool,
    /// `open` events that wait for the page.
    waiting: Mutex<Vec<Value>>,
}

impl Host for App {
    fn path(&self, id: &str) -> Result<PathBuf> {
        self.grants.path(id)
    }
    fn grant(&self, path: PathBuf) -> Result<Value> {
        self.grants.add(path)
    }
    fn emit(&self, event: Value) {
        self.front.emit(event);
    }
    fn data_dir(&self) -> PathBuf {
        self.data.clone()
    }
}

impl App {
    /// Puts the parts together. `data` is created when missing.
    pub fn new(site: Site, data: PathBuf, front: Box<dyn Front>) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&data)
            .map_err(|e| oxi::OxiError::io(format!("cannot create {}", data.display()), e))?;
        Ok(Arc::new(Self {
            site,
            grants: Grants::load(data.join("grants.json")),
            data,
            front,
            ready: AtomicBool::new(false),
            waiting: Mutex::default(),
        }))
    }

    /// Hands files from Finder, the command line or a second launch to the page.
    pub fn open(&self, paths: Vec<PathBuf>) {
        if paths.is_empty() {
            return;
        }
        match self.grants.choose(paths) {
            Ok(files) if !files.is_empty() => {
                let event = json!({ "type": "open", "files": files });
                let mut waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
                if self.ready.load(Ordering::SeqCst) {
                    self.front.emit(event);
                } else {
                    waiting.push(event);
                }
            }
            Ok(_) => {}
            Err(e) => eprintln!("{}", e.message),
        }
    }

    /// The page starts over, so events wait for it again.
    fn page_started(&self) {
        self.ready.store(false, Ordering::SeqCst);
        self.front.window(WindowOp::Dirty(false));
    }

    /// Starts the engine side: saved watch folders go on.
    pub fn start(self: &Arc<Self>) {
        let host: SharedHost = self.clone();
        native::start(&host);
    }

    /// Stops runs and downloads. Call before the process ends.
    pub fn stop(self: &Arc<Self>) {
        let host: SharedHost = self.clone();
        native::stop(&host);
    }

    /// Grants for files dropped on the window, as a `drop` event.
    pub fn dropped(&self, paths: Vec<PathBuf>) -> Option<Value> {
        let files = self.grants.choose(paths).ok()?;
        (!files.is_empty()).then(|| json!({ "type": "drop", "files": files }))
    }

    /// The boot script. `serve` makes it listen to `/__native/events`.
    fn boot(serve: bool) -> Answer {
        let info = json!({
            "os": std::env::consts::OS,
            "version": env!("CARGO_PKG_VERSION"),
            "serve": serve,
        });
        let js = include_str!("boot.js").replace("INFO);", &format!("{info});"));
        let mut a = Answer::new(200, js.into_bytes());
        a.set("content-type", "text/javascript; charset=utf-8");
        a.set("cache-control", "no-cache");
        a
    }

    /// Answers one request.
    pub fn answer(self: &Arc<Self>, call: Call, serve: bool) -> Answer {
        let Some(cmd) = call.path.strip_prefix(NATIVE) else {
            return match call.method.as_str() {
                "GET" | "HEAD" => self.site.get(&call.path, call.range.as_deref()),
                _ => Answer::text(405, "GET only"),
            };
        };
        let mut answer = if call.method == "GET" && cmd == "boot.js" {
            // Every page load asks for it first.
            self.page_started();
            Self::boot(serve)
        } else if call.method != "POST" {
            Answer::text(405, "POST only")
        } else {
            let cmd = cmd.to_string();
            // A bug in one command must answer as an error, not leave the page waiting.
            let run = std::panic::AssertUnwindSafe(|| {
                let args = parse_args(call.args.as_deref())?;
                check_length(&cmd, call.length.as_deref(), call.body.len())?;
                self.run(Request {
                    cmd,
                    args,
                    body: call.body,
                })
            });
            into_answer(std::panic::catch_unwind(run).unwrap_or_else(|_| {
                Err(Error::new(
                    "E-DESKTOP-CRASH",
                    "Oxibench hit an internal error.",
                ))
            }))
        };
        self.site.common_headers(&mut answer);
        answer
    }

    /// Runs one bridge command.
    pub fn run(self: &Arc<Self>, req: Request) -> Result<Reply> {
        let a = &req.args;
        match req.cmd.as_str() {
            "app.info" => {
                let tools = native::tool_ids();
                Ok(Reply::Json(json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "os": std::env::consts::OS,
                    "vision": tools.iter().any(|t| t.starts_with("apple.")),
                    "ml": cfg!(feature = "ml"),
                    "tools": tools,
                })))
            }
            "app.ready" => {
                self.front.window(WindowOp::Ready);
                let mut waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
                self.ready.store(true, Ordering::SeqCst);
                for event in waiting.drain(..) {
                    self.front.emit(event);
                }
                done()
            }
            "app.dirty" => {
                let dirty = a.get("dirty").and_then(Value::as_bool);
                self.front
                    .window(WindowOp::Dirty(dirty.ok_or_else(|| bad("dirty"))?));
                done()
            }
            "app.theme" => {
                self.front.window(WindowOp::Theme(match text(a, "theme")? {
                    "light" => Some(Light::Light),
                    "dark" => Some(Light::Dark),
                    "system" => None,
                    _ => return Err(bad("theme")),
                }));
                done()
            }
            "app.close" => {
                self.front.window(WindowOp::Close);
                done()
            }
            "app.drag" => {
                self.front.window(WindowOp::Drag);
                done()
            }
            "app.zoom" => {
                self.front.window(WindowOp::Zoom);
                done()
            }
            "app.external" => {
                let url = text(a, "url")?;
                if !is_web_link(url) {
                    return Err(Error::new(
                        "E-DESKTOP-ARGS",
                        "Only https links can be opened.",
                    ));
                }
                self.front.browse(url);
                done()
            }
            "file.pick" => {
                let ask = Pick {
                    multiple: a.get("multiple").and_then(Value::as_bool) == Some(true),
                    folder: a.get("folder").and_then(Value::as_bool) == Some(true),
                    extensions: extensions(a.get("extensions"))?,
                };
                let files = self.grants.choose(self.front.pick(&ask))?;
                Ok(Reply::Json(json!(files)))
            }
            "file.read" => {
                let id = text(a, "id")?;
                let path = self.grants.path(id)?;
                // Before the bytes: a change while reading then shows up when saving.
                let facts = stat(&path)?;
                if facts.dir {
                    return Err(Error::new("E-DESKTOP-ARGS", "This is a folder."));
                }
                let limits = oxi::Limits::default();
                limits.check_input(facts.size)?;
                let file = std::fs::File::open(&path)
                    .map_err(|e| oxi::OxiError::io("cannot open the file", e))?;
                Ok(Reply::Bytes {
                    meta: describe(id, &path, facts),
                    body: oxi::io::read_reader(file, &limits)?.into(),
                })
            }
            "file.save-as" => {
                let near = match a.get("near").and_then(Value::as_str) {
                    Some(id) => {
                        let path = self.grants.path(id)?;
                        if path.is_dir() {
                            Some(path)
                        } else {
                            path.parent().map(Path::to_path_buf)
                        }
                    }
                    None => None,
                };
                let name = safe_name(text(a, "name")?);
                let Some(path) = self.front.save_as(&name, near.as_deref()) else {
                    return Ok(Reply::Json(Value::Null));
                };
                write(&path, &req.body)?;
                Ok(Reply::Json(json!(self.grants.choose(vec![path])?.pop())))
            }
            "file.save" => self.save(a, &req.body),
            "file.reveal" => {
                let path = self.grants.path(text(a, "id")?)?;
                stat(&path)?;
                self.front.reveal(&path);
                done()
            }
            "file.list" => self.list(&self.grants.path(text(a, "id")?)?),
            _ => {
                let host: SharedHost = self.clone();
                native::handle(&host, &req).unwrap_or_else(|| {
                    Err(Error::new(
                        "E-DESKTOP-CMD",
                        "This version of the app cannot do that.",
                    ))
                })
            }
        }
    }

    fn save(&self, a: &Value, body: &[u8]) -> Result<Reply> {
        let id = text(a, "id")?;
        let path = self.grants.path(id)?;
        let expected = match a.get("mtime") {
            Some(Value::Null) => None,
            Some(v) => Some(v.as_u64().ok_or_else(|| bad("mtime"))?),
            None => return Err(bad("mtime")),
        };
        match stat(&path) {
            Ok(now) if now.dir => return Err(Error::new("E-DESKTOP-ARGS", "This is a folder.")),
            Ok(now) if now.readonly => {
                return Err(Error::new("E-DESKTOP-READ-ONLY", "This file is read-only.")
                    .with_hint("Save a copy instead."));
            }
            Ok(now) if expected.is_some_and(|m| m != now.mtime) => {
                return Err(
                    Error::new("E-DESKTOP-CHANGED", "Another program changed this file.")
                        .with_hint("Replace it, or save a copy."),
                );
            }
            Err(e) if expected.is_some() => return Err(e),
            _ => {}
        }
        write(&path, body)?;
        Ok(Reply::Json(describe(id, &path, stat(&path)?)))
    }

    fn list(&self, folder: &Path) -> Result<Reply> {
        if !stat(folder)?.dir {
            return Err(Error::new("E-DESKTOP-ARGS", "This is not a folder."));
        }
        let mut paths: Vec<PathBuf> = std::fs::read_dir(folder)
            .map_err(|e| oxi::OxiError::io("cannot read the folder", e))?
            .flatten()
            // Links could lead out of the folder the person chose.
            .filter(|e| !e.file_type().is_ok_and(|t| t.is_symlink()))
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .map(|e| e.path())
            .take(MAX_LIST)
            .collect();
        paths.sort();
        let files: Vec<Value> = paths
            .into_iter()
            .filter_map(|p| self.grants.add(p).ok())
            .collect();
        Ok(Reply::Json(json!(files)))
    }
}

fn done() -> Result<Reply> {
    Ok(Reply::Json(Value::Null))
}

fn bad(name: &str) -> Error {
    Error::new("E-DESKTOP-ARGS", format!("`{name}` is missing or wrong."))
}

fn text<'a>(args: &'a Value, name: &str) -> Result<&'a str> {
    args.get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| bad(name))
}

/// The header is required: another site cannot send it without asking first.
fn parse_args(header: Option<&str>) -> Result<Value> {
    let header = header.ok_or_else(|| bad("x-oxi-args"))?;
    if header.len() > MAX_ARGS {
        return Err(Error::new("E-DESKTOP-ARGS", "The request is too long."));
    }
    percent_decode_str(header)
        .decode_utf8()
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .filter(Value::is_object)
        .ok_or_else(|| bad("x-oxi-args"))
}

/// WebKit can lose a request body without an error. A save must never write what is left.
fn check_length(cmd: &str, sent: Option<&str>, got: usize) -> Result<()> {
    let whole = match sent {
        Some(n) => n.parse() == Ok(got),
        None => got > 0 || !cmd.starts_with("file.save"),
    };
    if whole {
        Ok(())
    } else {
        Err(Error::new(
            "E-DESKTOP-BODY",
            "The file did not reach the app in full. Nothing was saved.",
        ))
    }
}

fn extensions(value: Option<&Value>) -> Result<Vec<String>> {
    let Some(list) = value.filter(|v| !v.is_null()) else {
        return Ok(Vec::new());
    };
    let list = list.as_array().ok_or_else(|| bad("extensions"))?;
    list.iter()
        .map(|v| {
            v.as_str()
                .map(|s| s.trim_start_matches('.').to_ascii_lowercase())
                .filter(|s| {
                    (1..=16).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
                })
                .ok_or_else(|| bad("extensions"))
        })
        .collect()
}

/// An https address that is safe to hand to the system's opener.
fn is_web_link(url: &str) -> bool {
    url.len() <= 8192
        && url.strip_prefix("https://").is_some_and(|rest| {
            rest.starts_with(|c: char| c.is_ascii_alphanumeric())
                && rest.bytes().all(|b| {
                    b.is_ascii_graphic() && !matches!(b, b'"' | b'<' | b'>' | b'\\' | b'^')
                })
        })
}

/// A suggested file name without folders, control characters or a leading dot.
fn safe_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"/\:*?"<>|"#.contains(c) {
                '-'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim().trim_start_matches('.');
    if clean.is_empty() {
        return "Untitled".into();
    }
    // Keep the extension when a very long name is cut.
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && e.len() <= 16 => (s, format!(".{e}")),
        _ => (clean, String::new()),
    };
    let mut end = stem.len().min(200);
    while !stem.is_char_boundary(end) {
        end = end.saturating_sub(1);
    }
    format!("{}{ext}", stem.get(..end).unwrap_or(stem))
}

/// Writes through a temporary file, so the old content survives a failure. A link keeps being a link.
fn write(path: &Path, body: &[u8]) -> Result<()> {
    let options = WriteOptions {
        overwrite: true,
        in_place: true,
        inputs: path.canonicalize().into_iter().collect(),
        create_dirs: false,
    };
    write_atomic(path, body, &options)?;
    Ok(())
}

fn into_answer(result: Result<Reply>) -> Answer {
    match result {
        Ok(Reply::Json(v)) => {
            let mut a = Answer::new(200, v.to_string().into_bytes());
            a.set("content-type", "application/json");
            a
        }
        Ok(Reply::Bytes { meta, body }) => {
            let mut a = Answer::new(200, body);
            a.set("content-type", "application/octet-stream");
            let meta = meta.to_string();
            a.set(
                "x-oxi-meta",
                &utf8_percent_encode(&meta, NON_ALPHANUMERIC).to_string(),
            );
            a
        }
        Err(e) => {
            let status = match e.code.as_str() {
                "E-DESKTOP-NO-GRANT" | "E-DESKTOP-CMD" | "E-DESKTOP-GONE" => 404,
                "E-DESKTOP-CHANGED" => 409,
                "E-DESKTOP-CRASH" => 500,
                _ => 400,
            };
            let mut a = Answer::new(status, e.to_json().to_string().into_bytes());
            a.set("content-type", "application/json");
            a
        }
    }
}

/// Reads a small JSON file the app wrote; anything wrong counts as missing.
#[cfg(feature = "window")]
fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// The app's own data folder, next to the engine's model folder.
pub fn data_dir() -> Option<PathBuf> {
    let var = |n: &str| {
        std::env::var_os(n)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    };
    let base = if cfg!(target_os = "macos") {
        var("HOME")?.join("Library/Application Support")
    } else if cfg!(windows) {
        var("LOCALAPPDATA")?
    } else {
        var("XDG_DATA_HOME").or_else(|| Some(var("HOME")?.join(".local/share")))?
    };
    Some(base.join("oxibench").join("desktop"))
}

#[cfg(test)]
mod tests;
