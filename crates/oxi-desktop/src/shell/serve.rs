//! `--serve`: the same app over http on 127.0.0.1, for tests without a window. Debug builds only.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::Value;

use super::{Answer, App, Call, Front, Pick, WindowOp};
use crate::bridge::{Error, Result};

/// Longest request head; the arguments travel in it.
const MAX_HEAD: u64 = 5 << 20;
/// Largest request body.
const MAX_BODY: u64 = 2 << 30;

/// Answers dialogs from a folder instead of asking.
#[derive(Debug, Clone, Default)]
pub struct Scripted {
    /// Where files are picked from and saved to.
    pub files: Option<PathBuf>,
}

impl Scripted {
    /// See `docs/desktop.md`, "`--serve` for tests".
    pub fn pick(&self, ask: &Pick) -> Vec<PathBuf> {
        let Some(dir) = &self.files else {
            return Vec::new();
        };
        if ask.folder {
            return vec![dir.clone()];
        }
        let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file())
            .filter(|p| {
                let ext = p.extension().unwrap_or_default().to_ascii_lowercase();
                ask.extensions.is_empty() || ask.extensions.iter().any(|e| **e == *ext)
            })
            .collect();
        found.sort();
        if !ask.multiple {
            found.truncate(1);
        }
        found
    }

    /// `<files>/saved/<name>`.
    pub fn save_as(&self, name: &str) -> Option<PathBuf> {
        let dir = self.files.as_ref()?.join("saved");
        std::fs::create_dir_all(&dir).ok()?;
        Some(dir.join(name))
    }
}

/// Open event streams, and events sent while there was none.
#[derive(Default)]
struct Streams {
    open: Vec<TcpStream>,
    held: Vec<String>,
}

type Listeners = Arc<Mutex<Streams>>;

struct ServeFront {
    scripted: Scripted,
    listeners: Listeners,
}

impl Front for ServeFront {
    fn emit(&self, event: Value) {
        let line = format!("data: {event}\n\n");
        let mut to = self
            .listeners
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        to.open.retain_mut(|s| s.write_all(line.as_bytes()).is_ok());
        if to.open.is_empty() {
            to.held.push(line);
        }
    }
    fn pick(&self, ask: &Pick) -> Vec<PathBuf> {
        self.scripted.pick(ask)
    }
    fn save_as(&self, name: &str, _: Option<&Path>) -> Option<PathBuf> {
        self.scripted.save_as(name)
    }
    fn window(&self, op: WindowOp) {
        println!("window: {op:?}");
    }
    fn browse(&self, url: &str) {
        println!("open in browser: {url}");
    }
    fn reveal(&self, path: &Path) {
        println!("reveal: {}", path.display());
    }
}

/// A running server.
pub struct Server {
    listener: TcpListener,
    app: Arc<App>,
    listeners: Listeners,
    port: u16,
    token: String,
}

impl Server {
    /// Binds 127.0.0.1; port 0 takes a free one.
    pub fn bind(port: u16, site: super::Site, data: PathBuf, scripted: Scripted) -> Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
            .map_err(|e| oxi::OxiError::io(format!("cannot use port {port}"), e))?;
        let port = listener
            .local_addr()
            .map_err(|e| oxi::OxiError::io("cannot read the port", e))?
            .port();
        let listeners = Listeners::default();
        let front = ServeFront {
            scripted,
            listeners: listeners.clone(),
        };
        Ok(Self {
            listener,
            app: App::new(site, data, Box::new(front))?,
            listeners,
            port,
            token: super::grants::random_id()?,
        })
    }

    /// The address to open once.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/?token={}", self.port, self.token)
    }

    /// The app behind it.
    pub fn app(&self) -> &Arc<App> {
        &self.app
    }

    /// Answers requests until the process ends.
    pub fn run(self) {
        let server = Arc::new(self);
        for stream in server.listener.incoming().flatten() {
            let server = server.clone();
            std::thread::spawn(move || {
                let _ = server.connection(&stream);
            });
        }
    }

    fn connection(&self, stream: &TcpStream) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream);
        let mut head = Vec::new();
        let mut limited = (&mut reader).take(MAX_HEAD);
        while !head.ends_with(b"\r\n\r\n") {
            if limited.read_until(b'\n', &mut head)? == 0 {
                return respond(stream, &Answer::text(431, "bad request head"), None);
            }
        }
        let head = String::from_utf8_lossy(&head);
        let mut lines = head.lines();
        let mut first = lines.next().unwrap_or_default().split(' ');
        let (method, target) = (
            first.next().unwrap_or_default(),
            first.next().unwrap_or_default(),
        );
        let header = |name: &str| {
            head.lines().skip(1).find_map(|l| {
                let (n, v) = l.split_once(':')?;
                n.eq_ignore_ascii_case(name).then(|| v.trim().to_string())
            })
        };
        // Only this address: a page elsewhere cannot reach us through its own name.
        let port = self.port;
        let host = header("host").unwrap_or_default();
        if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
            return respond(stream, &Answer::text(403, "wrong host"), None);
        }
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let cookie = format!("oxi-{port}={}", self.token);
        let known = header("cookie").is_some_and(|c| c.split(';').any(|c| c.trim() == cookie));
        let given = query
            .split('&')
            .any(|q| q == format!("token={}", self.token));
        if path.starts_with(super::NATIVE) && !known {
            let e = Error::new("E-DESKTOP-TOKEN", "Open the printed address first.");
            let mut a = Answer::new(403, e.to_json().to_string().into_bytes());
            a.set("content-type", "application/json");
            return respond(stream, &a, None);
        }
        if path == "/__native/events" {
            let mut out = stream;
            out.write_all(
                b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncache-control: no-store\r\n\r\n",
            )?;
            let mut to = self
                .listeners
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            for line in to.held.drain(..) {
                out.write_all(line.as_bytes())?;
            }
            to.open.push(stream.try_clone()?);
            return Ok(());
        }
        let length = header("content-length").map_or(Ok(0), |v| v.parse::<u64>());
        let Some(length) = length.ok().filter(|n| *n <= MAX_BODY) else {
            return respond(stream, &Answer::text(413, "body too large"), None);
        };
        let mut body = Vec::new();
        (&mut reader).take(length).read_to_end(&mut body)?;
        if (body.len() as u64) < length {
            return Ok(());
        }
        let call = Call {
            method: method.to_string(),
            path: path.to_string(),
            args: header("x-oxi-args"),
            range: header("range"),
            length: header("x-oxi-length"),
            body,
        };
        let cookie = given.then(|| format!("{cookie}; Path=/; HttpOnly; SameSite=Strict"));
        respond(stream, &self.app.answer(call, true), cookie)
    }
}

fn respond(mut out: &TcpStream, a: &Answer, cookie: Option<String>) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {} -\r\n", a.status);
    for (name, value) in &a.headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    if let Some(cookie) = cookie {
        head.push_str(&format!("set-cookie: {cookie}\r\n"));
    }
    head.push_str(&format!(
        "content-length: {}\r\nconnection: close\r\n\r\n",
        a.body.len()
    ));
    out.write_all(head.as_bytes())?;
    out.write_all(&a.body)
}
