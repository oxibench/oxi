#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;
use oxi::io::TempDir;

/// Answers dialogs from a list and records everything else.
#[derive(Default)]
struct Fake {
    picks: Mutex<Vec<PathBuf>>,
    save: Mutex<Option<PathBuf>>,
    log: Arc<Mutex<Vec<String>>>,
}

impl Fake {
    fn note(&self, s: String) {
        self.log.lock().unwrap().push(s);
    }
}

impl Front for Fake {
    fn emit(&self, event: Value) {
        self.note(format!("emit {event}"));
    }
    fn pick(&self, ask: &Pick) -> Vec<PathBuf> {
        self.note(format!("pick {ask:?}"));
        self.picks.lock().unwrap().clone()
    }
    fn save_as(&self, name: &str, folder: Option<&Path>) -> Option<PathBuf> {
        self.note(format!("save-as {name} {}", folder.is_some()));
        self.save.lock().unwrap().clone()
    }
    fn window(&self, op: WindowOp) {
        self.note(format!("{op:?}"));
    }
    fn browse(&self, url: &str) {
        self.note(format!("browse {url}"));
    }
    fn reveal(&self, path: &Path) {
        self.note(format!("reveal {}", path.display()));
    }
}

struct Bench {
    dir: TempDir,
    app: Arc<App>,
    log: Arc<Mutex<Vec<String>>>,
}

fn bench(front: impl FnOnce(&Path) -> Fake) -> Bench {
    let dir = TempDir::new(None).unwrap();
    std::fs::create_dir(dir.path().join("site")).unwrap();
    std::fs::write(dir.path().join("site/index.html"), "<head>").unwrap();
    std::fs::write(dir.path().join("a.txt"), "hello").unwrap();
    let front = front(dir.path());
    let log = front.log.clone();
    let site = Site::open(&dir.path().join("site")).unwrap();
    let app = App::new(site, dir.path().join("data"), Box::new(front)).unwrap();
    Bench { dir, app, log }
}

impl Bench {
    fn raw(&self, cmd: &str, args: Option<&str>, body: &[u8]) -> Answer {
        self.app.answer(
            Call {
                method: "POST".into(),
                path: format!("/__native/{cmd}"),
                args: args.map(|a| utf8_percent_encode(a, NON_ALPHANUMERIC).to_string()),
                length: Some(body.len().to_string()),
                body: body.to_vec(),
                ..Call::default()
            },
            false,
        )
    }
    fn call(&self, cmd: &str, args: Value, body: &[u8]) -> (u16, Value) {
        let a = self.raw(cmd, Some(&args.to_string()), body);
        (a.status, serde_json::from_slice(&a.body).unwrap())
    }
    fn code(&self, cmd: &str, args: Value) -> String {
        let (status, v) = self.call(cmd, args, b"");
        assert!(status >= 400, "{cmd} answered {status} {v}");
        v["code"].as_str().unwrap().to_string()
    }
    fn picked(&self) -> Value {
        self.call("file.pick", json!({}), b"").1[0].clone()
    }
    fn logged(&self) -> Vec<String> {
        std::mem::take(&mut self.log.lock().unwrap())
    }
}

fn with_file() -> Bench {
    bench(|d| Fake {
        picks: Mutex::new(vec![d.join("a.txt")]),
        save: Mutex::new(Some(d.join("out.txt"))),
        ..Fake::default()
    })
}

#[test]
fn hostile_calls_get_an_error() {
    let b = with_file();
    for args in [
        None,
        Some(""),
        Some("{"),
        Some("[]"),
        Some("1"),
        Some("\u{0}"),
    ] {
        assert_eq!(b.raw("app.info", args, b"").status, 400, "{args:?}");
    }
    let deep = "[".repeat(100_000);
    assert_eq!(b.raw("app.info", Some(&deep), b"").status, 400);
    let huge = format!("{{\"a\":\"{}\"}}", "x".repeat(MAX_ARGS));
    assert_eq!(b.raw("app.info", Some(&huge), b"").status, 400);
    let bad_utf8 = Call {
        method: "POST".into(),
        path: "/__native/app.info".into(),
        args: Some("%ff%fe".into()),
        ..Call::default()
    };
    assert_eq!(b.app.answer(bad_utf8, false).status, 400);
    for cmd in ["", "nope", "file.read/../x", "../index.html"] {
        assert_eq!(b.code(cmd, json!({})), "E-DESKTOP-CMD", "{cmd}");
    }
    let get = Call {
        method: "GET".into(),
        path: "/__native/file.pick".into(),
        ..Call::default()
    };
    assert_eq!(b.app.answer(get, false).status, 405);
    let post = Call {
        method: "POST".into(),
        path: "/index.html".into(),
        ..Call::default()
    };
    assert_eq!(b.app.answer(post, false).status, 405);
}

#[test]
fn paths_and_unknown_ids_are_refused() {
    let b = with_file();
    let path = b.dir.path().join("a.txt").display().to_string();
    for id in [
        path.as_str(),
        "",
        "../a.txt",
        "0123456789abcdef0123456789abcdef",
    ] {
        for cmd in ["file.read", "file.reveal", "file.list"] {
            assert_eq!(b.code(cmd, json!({ "id": id })), "E-DESKTOP-NO-GRANT");
        }
        let args = json!({ "id": id, "mtime": null });
        assert_eq!(b.code("file.save", args), "E-DESKTOP-NO-GRANT");
        let args = json!({ "name": "x", "near": id });
        assert_eq!(b.code("file.save-as", args), "E-DESKTOP-NO-GRANT");
    }
    for cmd in [
        "file.read",
        "file.save",
        "file.save-as",
        "file.reveal",
        "file.list",
    ] {
        assert_eq!(b.code(cmd, json!({ "id": 5 })), "E-DESKTOP-ARGS", "{cmd}");
    }
}

#[test]
fn pick_read_and_reveal() {
    let b = with_file();
    let args = json!({ "multiple": true, "extensions": [".TXT", "md"], "folder": false });
    let (_, files) = b.call("file.pick", args, b"");
    assert_eq!(files[0]["name"], "a.txt");
    assert!(b.logged()[0].contains(r#"multiple: true, folder: false, extensions: ["txt", "md"]"#));
    let id = files[0]["id"].as_str().unwrap();
    let read = b.raw("file.read", Some(&json!({ "id": id }).to_string()), b"");
    assert_eq!((read.status, read.body.as_slice()), (200, &b"hello"[..]));
    let meta = percent_decode_str(read.header("x-oxi-meta").unwrap())
        .decode_utf8()
        .unwrap()
        .into_owned();
    assert_eq!(serde_json::from_str::<Value>(&meta).unwrap(), files[0]);
    b.call("file.reveal", json!({ "id": id }), b"");
    assert!(b.logged()[0].starts_with("reveal "));

    for wrong in [json!("txt"), json!([1]), json!(["a/b"]), json!([""])] {
        let args = json!({ "extensions": wrong });
        assert_eq!(b.code("file.pick", args), "E-DESKTOP-ARGS");
    }
    std::fs::remove_file(b.dir.path().join("a.txt")).unwrap();
    assert_eq!(b.code("file.read", json!({ "id": id })), "E-DESKTOP-GONE");
}

#[test]
fn a_cancelled_dialog_answers_nothing() {
    let b = bench(|_| Fake::default());
    assert_eq!(b.call("file.pick", json!({}), b"").1, json!([]));
    let (status, v) = b.call("file.save-as", json!({ "name": "x" }), b"data");
    assert_eq!((status, v), (200, Value::Null));
}

#[test]
fn save_checks_for_changes_on_disk() {
    let b = with_file();
    let path = b.dir.path().join("a.txt");
    let g = b.picked();
    let (status, saved) = b.call(
        "file.save",
        json!({ "id": g["id"], "mtime": g["mtime"] }),
        b"one",
    );
    assert_eq!((status, &saved["id"]), (200, &g["id"]));
    assert_eq!(std::fs::read(&path).unwrap(), b"one");

    // Another program writes.
    std::fs::write(&path, "other").unwrap();
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(later)
        .unwrap();
    let old = json!({ "id": g["id"], "mtime": saved["mtime"] });
    let (status, e) = b.call("file.save", old, b"two");
    assert_eq!(
        (status, e["code"].as_str()),
        (409, Some("E-DESKTOP-CHANGED"))
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"other");
    let (status, _) = b.call("file.save", json!({ "id": g["id"], "mtime": null }), b"two");
    assert_eq!(
        (status, std::fs::read(&path).unwrap()),
        (200, b"two".to_vec())
    );

    assert_eq!(
        b.code("file.save", json!({ "id": g["id"] })),
        "E-DESKTOP-ARGS"
    );
    let args = json!({ "id": g["id"], "mtime": -1 });
    assert_eq!(b.code("file.save", args), "E-DESKTOP-ARGS");

    let mut mode = std::fs::metadata(&path).unwrap().permissions();
    mode.set_readonly(true);
    std::fs::set_permissions(&path, mode).unwrap();
    let args = json!({ "id": g["id"], "mtime": null });
    assert_eq!(b.code("file.save", args), "E-DESKTOP-READ-ONLY");

    std::fs::remove_file(&path).unwrap();
    let args = json!({ "id": g["id"], "mtime": 1 });
    assert_eq!(b.code("file.save", args), "E-DESKTOP-GONE");
}

#[test]
fn save_as_writes_where_the_person_said() {
    let b = with_file();
    let g = b.picked();
    b.logged();
    let args = json!({ "name": "../../e\u{7}vil/.name.txt", "near": g["id"] });
    let (_, saved) = b.call("file.save-as", args, b"data");
    assert_eq!(saved["name"], "out.txt");
    assert_eq!(
        saved["folder"],
        b.dir.path().file_name().unwrap().to_str().unwrap()
    );
    assert_eq!(b.logged()[0], "save-as -..-e-vil-.name.txt true");
    assert_eq!(
        std::fs::read(b.dir.path().join("out.txt")).unwrap(),
        b"data"
    );
}

#[test]
fn a_lost_body_is_never_saved() {
    let b = with_file();
    let g = b.picked();
    let save = |length: Option<&str>, body: &[u8]| {
        let args = json!({ "id": g["id"], "mtime": null }).to_string();
        let call = Call {
            method: "POST".into(),
            path: "/__native/file.save".into(),
            args: Some(utf8_percent_encode(&args, NON_ALPHANUMERIC).to_string()),
            length: length.map(Into::into),
            body: body.to_vec(),
            ..Call::default()
        };
        b.app.answer(call, false).status
    };
    let file = b.dir.path().join("a.txt");
    for (length, body) in [
        (None, &b""[..]),
        (Some("5"), b""),
        (Some("5"), b"abc"),
        (Some("x"), b"abc"),
    ] {
        assert_eq!(save(length, body), 400);
        assert_eq!(std::fs::read(&file).unwrap(), b"hello");
    }
    assert_eq!(save(Some("0"), b""), 200);
    assert!(std::fs::read(&file).unwrap().is_empty());
}

#[test]
fn names_are_made_safe() {
    assert_eq!(safe_name("a/b\\c:d.txt"), "a-b-c-d.txt");
    assert_eq!(safe_name(" ...hidden "), "hidden");
    assert_eq!(safe_name("\n"), "-");
    assert_eq!(safe_name(".."), "Untitled");
    let long = safe_name(&format!("{}.pdf", "é".repeat(5000)));
    assert!(long.len() <= 204 && long.ends_with("é.pdf"));
}

#[test]
fn a_folder_lists_its_files_but_no_links_or_hidden_ones() {
    let b = bench(|d| {
        let f = d.join("folder");
        std::fs::create_dir_all(f.join("sub")).unwrap();
        std::fs::write(f.join("b.txt"), "b").unwrap();
        std::fs::write(f.join(".secret"), "s").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(d.join("a.txt"), f.join("link")).unwrap();
        Fake {
            picks: Mutex::new(vec![f]),
            ..Fake::default()
        }
    });
    let folder = b.picked();
    assert_eq!(folder["dir"], true);
    let (_, files) = b.call("file.list", json!({ "id": folder["id"] }), b"");
    let names: Vec<_> = files
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["b.txt", "sub"]);
    assert_eq!(
        b.code("file.list", json!({ "id": files[0]["id"] })),
        "E-DESKTOP-ARGS"
    );
    for cmd in ["file.read", "file.save"] {
        let args = json!({ "id": folder["id"], "mtime": null });
        assert_eq!(b.code(cmd, args), "E-DESKTOP-ARGS");
    }
}

#[test]
fn app_commands() {
    let b = with_file();
    let (_, info) = b.call("app.info", json!({}), b"");
    assert_eq!(info["os"], std::env::consts::OS);
    assert!(info["tools"].is_array());

    for (theme, op) in [
        ("light", "Theme(Some(Light))"),
        ("dark", "Theme(Some(Dark))"),
        ("system", "Theme(None)"),
    ] {
        b.call("app.theme", json!({ "theme": theme }), b"");
        assert_eq!(b.logged(), [op]);
    }
    assert_eq!(
        b.code("app.theme", json!({ "theme": "pink" })),
        "E-DESKTOP-ARGS"
    );
    b.call("app.dirty", json!({ "dirty": true }), b"");
    b.call("app.drag", json!({}), b"");
    b.call("app.zoom", json!({}), b"");
    b.call("app.close", json!({}), b"");
    assert_eq!(b.logged(), ["Dirty(true)", "Drag", "Zoom", "Close"]);
    assert_eq!(
        b.code("app.dirty", json!({ "dirty": "yes" })),
        "E-DESKTOP-ARGS"
    );

    b.call(
        "app.external",
        json!({ "url": "https://example.com/a?b=c#d" }),
        b"",
    );
    assert_eq!(b.logged(), ["browse https://example.com/a?b=c#d"]);
    for url in [
        "http://example.com",
        "file:///etc/passwd",
        "javascript:1",
        "https://",
        "https://-a",
        "https://a b",
        "https://a\"&calc",
        "-R",
    ] {
        assert_eq!(
            b.code("app.external", json!({ "url": url })),
            "E-DESKTOP-ARGS",
            "{url}"
        );
    }
    assert!(b.logged().is_empty());
}

#[test]
fn opened_files_wait_for_the_page() {
    let b = with_file();
    let file = b.dir.path().join("a.txt");
    b.app.open(vec![file.clone()]);
    b.app.open(vec![b.dir.path().join("missing")]);
    assert!(b.logged().is_empty());
    b.call("app.ready", json!({}), b"");
    let log = b.logged();
    assert_eq!((log.len(), log[0].as_str()), (2, "Ready"));
    assert!(log[1].contains(r#""type":"open""#) && log[1].contains("a.txt"));
    b.app.open(vec![file.clone()]);
    assert_eq!(b.logged().len(), 1);
    b.app.page_started();
    b.app.open(vec![file.clone()]);
    assert_eq!(b.logged(), ["Dirty(false)"]);
    assert_eq!(b.app.dropped(vec![file]).unwrap()["type"], "drop");
    assert!(b.app.dropped(vec![b.dir.path().join("missing")]).is_none());
}

#[cfg(debug_assertions)]
#[test]
fn serve_needs_its_token_and_its_own_host() {
    use std::io::{Read, Write};
    let dir = TempDir::new(None).unwrap();
    std::fs::write(dir.path().join("index.html"), "<head>").unwrap();
    let site = Site::open(dir.path()).unwrap();
    let scripted = serve::Scripted {
        files: Some(dir.path().to_path_buf()),
    };
    let server = serve::Server::bind(0, site, dir.path().join("data"), scripted).unwrap();
    let url = server.url();
    let host = url
        .strip_prefix("http://")
        .unwrap()
        .split('/')
        .next()
        .unwrap()
        .to_string();
    let token = url.split_once("token=").unwrap().1.to_string();
    let port = host.split_once(':').unwrap().1.to_string();
    std::thread::spawn(move || server.run());

    let ask = |request: String| {
        let mut s = std::net::TcpStream::connect(&host).unwrap();
        s.write_all(request.as_bytes()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    };
    let info = |h: &str, extra: &str| {
        ask(format!(
            "POST /__native/app.info HTTP/1.1\r\nHost: {h}\r\nx-oxi-args: %7B%7D\r\n{extra}\r\n"
        ))
    };
    assert!(info(&host, "").starts_with("HTTP/1.1 403"));
    assert!(info(&host, &format!("Cookie: oxi-{port}=wrong\r\n")).starts_with("HTTP/1.1 403"));
    let cookie = format!("Cookie: oxi-{port}={token}\r\n");
    assert!(info("evil.example", &cookie).starts_with("HTTP/1.1 403"));
    assert!(info(&host, &cookie).contains("\"version\""));
    let page = ask(format!("GET / HTTP/1.1\r\nHost: {host}\r\n\r\n"));
    assert!(page.starts_with("HTTP/1.1 200") && !page.contains("set-cookie"));
    let page = ask(format!(
        "GET /?token={token} HTTP/1.1\r\nHost: {host}\r\n\r\n"
    ));
    assert!(page.contains("SameSite=Strict"));
    let big = format!(
        "POST /__native/file.pick HTTP/1.1\r\nHost: {host}\r\n{cookie}Content-Length: 99999999999999\r\n\r\n"
    );
    assert!(ask(big).starts_with("HTTP/1.1 413"));
}
