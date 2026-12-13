//! Integration tests: run the built `oxi` binary and check exit codes, NDJSON,
//! atomic writes, overwrite rules, dry runs, input expansion, templates and
//! error rendering. Same-format copies (`a.txt` to `b.txt`) need no family
//! crate, so most tests run on any build; tests that need a real conversion
//! ask the registry first and skip when the route is absent.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi::io::TempDir;
use serde_json::Value as Json;
use std::path::Path;
use std::process::{Command, Output, Stdio};

const OXI: &str = env!("CARGO_BIN_EXE_oxi");

struct Dir(TempDir);

impl Dir {
    fn new() -> Self {
        Self(TempDir::new(None).unwrap())
    }
    fn path(&self) -> &Path {
        self.0.path()
    }
    fn write(&self, name: &str, content: &[u8]) {
        let p = self.path().join(name);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(p, content).unwrap();
    }
    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.path().join(name)).unwrap()
    }
    fn exists(&self, name: &str) -> bool {
        self.path().join(name).exists()
    }
    /// Every file below the directory, relative and sorted.
    fn files(&self) -> Vec<String> {
        fn walk(base: &Path, dir: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    walk(base, &p, out);
                } else {
                    out.push(
                        p.strip_prefix(base)
                            .unwrap()
                            .to_string_lossy()
                            .replace('\\', "/"),
                    );
                }
            }
        }
        let mut v = Vec::new();
        walk(self.path(), self.path(), &mut v);
        v.sort();
        v
    }
    fn oxi(&self, args: &[&str]) -> Output {
        Command::new(OXI)
            .args(args)
            .current_dir(self.path())
            .env_remove("OXI_PASSWORD")
            .env("NO_COLOR", "1")
            .output()
            .unwrap()
    }
    fn oxi_stdin(&self, args: &[&str], stdin: &[u8]) -> Output {
        use std::io::Write;
        let mut child = Command::new(OXI)
            .args(args)
            .current_dir(self.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(stdin).unwrap();
        child.wait_with_output().unwrap()
    }
}

fn code(o: &Output) -> i32 {
    o.status.code().unwrap_or(-1)
}

fn stderr(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

fn stdout(o: &Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

fn ndjson(o: &Output) -> Vec<Json> {
    stdout(o)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap_or_else(|e| panic!("not JSON: {l:?}: {e}")))
        .collect()
}

fn events(lines: &[Json]) -> Vec<String> {
    lines
        .iter()
        .map(|l| l["event"].as_str().unwrap().to_string())
        .collect()
}

fn no_temp_files(d: &Dir) {
    assert!(
        d.files().iter().all(|f| !f.contains(".oxi-tmp")),
        "temp files left: {:?}",
        d.files()
    );
}

// ------------------------------------------------------------ basics

#[test]
fn version_and_help_are_fast_and_registry_free() {
    let d = Dir::new();
    let start = std::time::Instant::now();
    let o = d.oxi(&["--version"]);
    let elapsed = start.elapsed();
    assert_eq!(code(&o), 0);
    assert_eq!(
        stdout(&o).trim(),
        format!("oxi {}", env!("CARGO_PKG_VERSION"))
    );
    // Debug builds on a loaded machine: a loose bound that still catches a
    // registry build (which decodes fonts and initialises every family).
    assert!(elapsed.as_millis() < 2000, "{elapsed:?}");
    let o = d.oxi(&["--help"]);
    assert_eq!(code(&o), 0);
    assert!(stdout(&o).contains("oxi <FAMILY> <ACTION>"));
    assert!(stdout(&o).contains("--limit-pixels"));
    let o = d.oxi(&[]);
    assert_eq!(code(&o), 2);
}

#[test]
fn copy_same_format() {
    let d = Dir::new();
    d.write("a.txt", b"hello\n");
    let o = d.oxi(&["a.txt", "b.txt"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert_eq!(d.read("b.txt"), "hello\n");
    assert!(stderr(&o).contains("wrote b.txt"));
    let o = d.oxi(&["-q", "a.txt", "c.txt"]);
    assert_eq!(code(&o), 0);
    assert!(stderr(&o).is_empty(), "{}", stderr(&o));
}

#[test]
fn ndjson_shape() {
    let d = Dir::new();
    d.write("a.txt", b"hello\n");
    let o = d.oxi(&["--json", "a.txt", "b.txt"]);
    assert_eq!(code(&o), 0);
    assert!(
        stderr(&o).is_empty(),
        "human text in --json mode: {}",
        stderr(&o)
    );
    let lines = ndjson(&o);
    assert_eq!(events(&lines), vec!["started", "output", "finished"]);
    for l in &lines {
        assert_eq!(l["schema_version"], 1);
    }
    assert_eq!(lines[0]["input"], "a.txt");
    assert_eq!(lines[1]["path"], "b.txt");
    assert_eq!(lines[1]["format"], "txt");
    assert_eq!(lines[1]["size"], 6);
    assert_eq!(lines[2]["ok"], true);
    assert_eq!(lines[2]["outputs"], 1);
    assert!(lines[2]["elapsed_ms"].is_u64());

    // A job-level error is one error event with its code and exit code.
    let o = d.oxi(&["--json", "missing.txt", "x.txt"]);
    assert_eq!(code(&o), 2);
    let lines = ndjson(&o);
    let err = lines.iter().find(|l| l["event"] == "error").unwrap();
    assert_eq!(err["code"], "E-IO-NOT-FOUND");
    assert_eq!(err["exit_code"], 2);
    assert!(
        err["location"]["file"]
            .as_str()
            .unwrap()
            .contains("missing.txt")
    );

    // Usage errors from flag parsing are events too.
    let o = d.oxi(&["--json", "--bogus", "a.txt", "b.txt"]);
    assert_eq!(code(&o), 2);
    assert_eq!(ndjson(&o)[0]["code"], "E-USAGE");
}

// ------------------------------------------------------------ exit codes

#[test]
fn exit_codes() {
    let d = Dir::new();
    d.write("a.txt", b"0123456789");
    assert_eq!(code(&d.oxi(&["missing.txt", "o.txt"])), 2);
    assert_eq!(code(&d.oxi(&["a.txt"])), 2);
    assert_eq!(
        code(&d.oxi(&["--format", "nosuchformat", "a.txt", "o.x"])),
        3
    );
    assert_eq!(code(&d.oxi(&["--limit-input", "4", "a.txt", "o.txt"])), 5);
    assert_eq!(
        code(&d.oxi(&["--limit-input", "four", "a.txt", "o.txt"])),
        2
    );
    assert_eq!(code(&d.oxi(&["mcp"])), 2);
    let o = d.oxi(&["help", "no-such-tool"]);
    assert_eq!(code(&o), 2);
    assert!(stderr(&o).contains("E-TOOL-UNKNOWN"));
    // No route: a format with no codec in any build.
    d.write("x.age", b"age-encryption.org/v1\n-> X25519 abc\n");
    let o = d.oxi(&["x.age", "x.parquet"]);
    if code(&o) != 0 {
        assert!(matches!(code(&o), 3 | 4 | 6), "{}", stderr(&o));
    }
}

#[test]
fn partial_batch_exits_7_without_partial_files() {
    let d = Dir::new();
    d.write("small.txt", b"ok\n");
    d.write("big.txt", &[b'x'; 64]);
    let o = d.oxi(&[
        "--json",
        "--limit-input",
        "32",
        "--format",
        "txt",
        "small.txt",
        "big.txt",
        "out/",
    ]);
    assert_eq!(code(&o), 7, "{}", stdout(&o));
    let lines = ndjson(&o);
    let err = lines.iter().find(|l| l["event"] == "error").unwrap();
    assert_eq!(err["code"], "E-LIMIT-INPUT");
    assert_eq!(err["exit_code"], 5);
    assert!(err["hint"].as_str().unwrap().contains("--limit-"));
    let fin = lines.last().unwrap();
    assert_eq!(fin["event"], "finished");
    assert_eq!(fin["ok"], false);
    assert_eq!(fin["failed"], 1);
    assert!(d.exists("out/small.txt"));
    assert!(!d.exists("out/big.txt"));
    no_temp_files(&d);
}

#[test]
fn failed_run_leaves_no_file() {
    let d = Dir::new();
    d.write("a.txt", b"0123456789");
    let o = d.oxi(&["--limit-input", "4", "a.txt", "out.txt"]);
    assert_eq!(code(&o), 5);
    assert_eq!(d.files(), vec!["a.txt"]);
}

// ------------------------------------------------------------ overwrite rules

#[test]
fn overwrite_needs_y() {
    let d = Dir::new();
    d.write("a.txt", b"new\n");
    d.write("b.txt", b"old\n");
    let o = d.oxi(&["a.txt", "b.txt"]);
    assert_eq!(code(&o), 2);
    assert_eq!(
        stderr(&o).lines().take(2).collect::<Vec<_>>(),
        vec![
            "error[E-IO-EXISTS]: b.txt already exists",
            "  hint: pass -y to overwrite it"
        ]
    );
    assert_eq!(d.read("b.txt"), "old\n");
    let o = d.oxi(&["-y", "a.txt", "b.txt"]);
    assert_eq!(code(&o), 0);
    assert_eq!(d.read("b.txt"), "new\n");
    no_temp_files(&d);
}

#[test]
fn inputs_are_never_overwritten_without_in_place() {
    let d = Dir::new();
    d.write("a.txt", b"keep\n");
    let o = d.oxi(&["-y", "a.txt", "a.txt"]);
    assert_eq!(code(&o), 2);
    assert!(
        stderr(&o).contains("E-IO-INPUT-OVERWRITE"),
        "{}",
        stderr(&o)
    );
    assert_eq!(d.read("a.txt"), "keep\n");
    let o = d.oxi(&["--in-place", "a.txt", "a.txt"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert_eq!(d.read("a.txt"), "keep\n");
}

#[test]
fn dry_run_writes_nothing() {
    let d = Dir::new();
    d.write("a.txt", b"x\n");
    let o = d.oxi(&["-n", "a.txt", "out/b.txt"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert!(stdout(&o).contains("a.txt (txt)"));
    assert!(stdout(&o).contains("write    out/b.txt"));
    assert_eq!(d.files(), vec!["a.txt"]);

    let o = d.oxi(&["--json", "-n", "--explain", "a.txt", "b.txt"]);
    assert_eq!(code(&o), 0);
    let lines = ndjson(&o);
    let ev = events(&lines);
    assert!(ev.contains(&"explain".to_string()));
    assert!(ev.contains(&"plan".to_string()));
    assert!(!ev.contains(&"output".to_string()));
    assert_eq!(d.files(), vec!["a.txt"]);

    // A dry run still refuses an existing output.
    d.write("c.txt", b"old");
    let o = d.oxi(&["-n", "a.txt", "c.txt"]);
    assert_eq!(code(&o), 2);
    assert!(stderr(&o).contains("E-IO-EXISTS"));
}

// ------------------------------------------------------------ inputs and outputs

#[test]
fn globs_and_lists() {
    let d = Dir::new();
    d.write("in/a.txt", b"a");
    d.write("in/b.txt", b"b");
    d.write("in/skip.md", b"# no");
    d.write("list.txt", b"# inputs\nin/a.txt\n\nin/b.txt\n");
    let o = d.oxi(&["--format", "txt", "in/*.txt", "g/"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert!(d.exists("g/a.txt") && d.exists("g/b.txt") && !d.exists("g/skip.md"));
    let o = d.oxi(&["--format", "txt", "@list.txt", "-o", "l/"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert_eq!(d.read("l/b.txt"), "b");
    let o = d.oxi(&["--format", "txt", "in/*.pdf", "x/"]);
    assert_eq!(code(&o), 2);
    assert!(stderr(&o).contains("E-IO-NO-MATCH"));
}

#[test]
fn template_outputs() {
    let d = Dir::new();
    d.write("one.txt", b"1");
    d.write("two.txt", b"2");
    let o = d.oxi(&["one.txt", "two.txt", "-o", "t/{n:03}-{stem}.txt"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert_eq!(d.read("t/001-one.txt"), "1");
    assert_eq!(d.read("t/002-two.txt"), "2");
    // `{ext}` is the output's own extension, so the format must come from elsewhere.
    let o = d.oxi(&["one.txt", "-o", "e/{stem}.{ext}"]);
    assert_eq!(code(&o), 2);
    assert!(stderr(&o).contains("E-OUTPUT-FORMAT"));
    let o = d.oxi(&["--format", "txt", "one.txt", "-o", "e/{stem}.{ext}"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert_eq!(d.read("e/one.txt"), "1");
    let o = d.oxi(&["one.txt", "-o", "t/{bogus}.txt"]);
    assert_eq!(code(&o), 2);
    assert!(stderr(&o).contains("E-TEMPLATE-PARSE"));
    let o = d.oxi(&["one.txt", "two.txt", "-o", "t/same.txt"]);
    assert_eq!(code(&o), 2);
    assert!(stderr(&o).contains("E-OUTPUT-AMBIGUOUS"));
}

#[test]
fn stdin_to_stdout() {
    let d = Dir::new();
    let o = d.oxi_stdin(&["--format", "txt", "-", "-"], b"piped text\n");
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert_eq!(stdout(&o), "piped text\n");
}

// ------------------------------------------------------------ probe, tools, help

#[test]
fn probe_json_and_human() {
    let d = Dir::new();
    d.write("a.csv", b"x,y\n1,2\n");
    let o = d.oxi(&["probe", "--json", "a.csv"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    let j: Json = serde_json::from_str(stdout(&o).trim()).unwrap();
    assert_eq!(j["schema_version"], 1);
    assert_eq!(j["format"], "csv");
    assert_eq!(j["size"], 8);
    assert_eq!(j["blake3"].as_str().unwrap().len(), 64);
    assert!(j["flags"].is_array());
    let o = d.oxi(&["probe", "a.csv"]);
    assert!(stdout(&o).contains("format:     csv"));
    // Content beats the extension, and the mismatch is flagged.
    const TINY_PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8,
        0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0xc9, 0xfe, 0x92, 0xef, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];
    d.write("fake.pdf", TINY_PNG);
    let o = d.oxi(&["probe", "--json", "fake.pdf"]);
    let j: Json = serde_json::from_str(stdout(&o).lines().next().unwrap()).unwrap();
    assert_eq!(j["format"], "png");
    assert!(
        j["flags"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f == "ext-mismatch")
    );
    let o = d.oxi(&["probe", "missing.bin"]);
    assert_eq!(code(&o), 2);
}

#[test]
fn tools_and_generated_flags() {
    let d = Dir::new();
    let o = d.oxi(&["tools", "--json"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    let list: Vec<Json> = serde_json::from_str(&stdout(&o)).unwrap();
    for t in &list {
        assert!(t["id"].as_str().unwrap().contains('.'));
        assert!(t["options"]["type"] == "object");
    }
    // Every user tool gets `oxi <family> <verb> --help` with its options as
    // kebab-case flags, generated from the schema.
    let reg = oxi::registry();
    for tool in reg.user_tools().take(40) {
        let (family, verb) = tool.id().split_once('.').unwrap();
        let o = d.oxi(&[family, verb, "--help"]);
        assert_eq!(code(&o), 0, "{} --help: {}", tool.id(), stderr(&o));
        let help = stdout(&o);
        for spec in tool.options().options {
            let flag = spec.flag();
            assert!(
                help.contains(&format!("--{flag}")) || help.contains(&format!("--opt-{flag}")),
                "{}: --{flag} missing from help",
                tool.id()
            );
        }
        let o = d.oxi(&["help", tool.id()]);
        assert_eq!(code(&o), 0);
    }
    if reg.get("pdf.merge").is_some() {
        let o = d.oxi(&["pdf", "merge", "--help"]);
        assert_eq!(code(&o), 0);
    } else {
        eprintln!("skipped: pdf.merge is not in this build");
    }
    let o = d.oxi(&["completions", "zsh"]);
    assert_eq!(code(&o), 0);
    assert!(stdout(&o).contains("#compdef oxi"));
    let o = d.oxi(&["manpages", "--dir", "man"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    assert!(d.exists("man/oxi.1"));
    assert!(d.exists("man/oxi-probe.1"));
}

#[test]
fn real_conversion_when_available() {
    use oxi::core::format::{CSV, JSON};
    let reg = oxi::registry();
    if oxi::core::planner::plan(&reg, oxi::Kind::Format(CSV), oxi::Kind::Format(JSON)).is_err() {
        eprintln!("skipped: no csv -> json route in this build");
        return;
    }
    let d = Dir::new();
    d.write("t.csv", b"name,n\nx,1\ny,2\n");
    let o = d.oxi(&["--json", "t.csv", "t.json"]);
    assert_eq!(code(&o), 0, "{}", stdout(&o));
    let _: Json = serde_json::from_str(&d.read("t.json")).unwrap();
    let o = d.oxi(&["--explain", "-n", "t.csv", "u.json"]);
    assert!(stdout(&o).contains("cost"), "{}", stdout(&o));
}

#[cfg(unix)]
#[test]
fn ctrl_c_exits_130() {
    use std::io::Write;
    let d = Dir::new();
    // Reading stdin that never closes keeps the run busy. Writing more than a
    // pipe buffer guarantees `oxi` has finished startup, installed its Ctrl-C
    // handler and entered `read_stdin` before we send SIGINT.
    let mut child = Command::new(OXI)
        .args(["--format", "txt", "-", "out.txt"])
        .current_dir(d.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(&vec![b'a'; 256 * 1024]).unwrap();
    for _ in 0..2 {
        Command::new("kill")
            .args(["-INT", &child.id().to_string()])
            .status()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let status = child.wait().unwrap();
    drop(stdin);
    assert_eq!(status.code(), Some(130), "status={status:?}");
    assert!(!d.exists("out.txt"));
}

#[test]
fn mcp_subcommand_serves_jsonrpc() {
    use std::io::Write;
    let d = Dir::new();
    // Missing --allow-dir fails with exit code 2.
    let o = d.oxi(&["mcp"]);
    assert_eq!(code(&o), 2, "{}", stderr(&o));

    // With --allow-dir, initialize + tools/list work over stdio.
    let mut child = Command::new(OXI)
        .args([
            "mcp",
            "--mode",
            "full",
            "--allow-dir",
            d.path().to_str().unwrap(),
        ])
        .current_dir(d.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let mut stdin = child.stdin.take().unwrap();
        writeln!(
            stdin,
            r#"{{"jsonrpc":"2.0","id":1,"method":"initialize","params":{{"protocolVersion":"2024-11-05","capabilities":{{}},"clientInfo":{{"name":"test","version":"1"}}}}}}"#
        )
        .unwrap();
        writeln!(
            stdin,
            r#"{{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{{}}}}"#
        )
        .unwrap();
    }
    let out = child.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    let lines: Vec<Json> = stdout(&out)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["result"]["serverInfo"]["name"], "oxibench");
    assert!(lines[1]["result"]["tools"].as_array().unwrap().len() >= 50);
}

const PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
    0x44, 0xAE, 0x42, 0x60, 0x82,
];

fn png_with_text() -> Vec<u8> {
    fn crc(buf: &[u8]) -> u32 {
        let mut c = 0xFFFF_FFFFu32;
        for &byte in buf {
            c ^= u32::from(byte);
            for _ in 0..8 {
                c = if c & 1 == 1 {
                    (c >> 1) ^ 0xEDB8_8320
                } else {
                    c >> 1
                };
            }
        }
        !c
    }
    fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut body = Vec::with_capacity(4 + data.len());
        body.extend_from_slice(kind);
        body.extend_from_slice(data);
        let sum = crc(&body);
        let mut out = Vec::new();
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend(body);
        out.extend_from_slice(&sum.to_be_bytes());
        out
    }
    let mut png = PNG[..PNG.len() - 12].to_vec();
    let mut text = b"Comment".to_vec();
    text.push(0);
    text.extend_from_slice(b"SecretAuthor");
    png.extend(chunk(b"tEXt", &text));
    png.extend(chunk(b"IEND", b""));
    png
}

#[test]
fn same_format_strip_metadata_removes_pdf_and_png_metadata() {
    let d = Dir::new();
    let hello = include_bytes!("../../../corpus/smoke/valid/hello.pdf");
    d.write("hello.pdf", hello);
    let tagged = d.oxi(&[
        "pdf",
        "set-metadata",
        "hello.pdf",
        "-o",
        "meta.pdf",
        "--title",
        "Secret Title",
        "--author",
        "Secret Author",
    ]);
    assert_eq!(code(&tagged), 0, "{}", stderr(&tagged));
    let copied = d.oxi(&["meta.pdf", "copy.pdf"]);
    assert_eq!(code(&copied), 0, "{}", stderr(&copied));
    let copy = std::fs::read(d.path().join("copy.pdf")).unwrap();
    assert!(
        copy.windows(13).any(|w| w == b"Secret Author"),
        "plain copy should keep the author"
    );
    let stripped = d.oxi(&["--strip-metadata", "meta.pdf", "out.pdf"]);
    assert_eq!(code(&stripped), 0, "{}", stderr(&stripped));
    let out = std::fs::read(d.path().join("out.pdf")).unwrap();
    assert!(
        !out.windows(13).any(|w| w == b"Secret Author"),
        "author survived --strip-metadata"
    );
    assert!(
        !out.windows(12).any(|w| w == b"Secret Title"),
        "title survived --strip-metadata"
    );

    let png = png_with_text();
    d.write("in.png", &png);
    let kept = d.oxi(&["in.png", "copy.png"]);
    assert_eq!(code(&kept), 0, "{}", stderr(&kept));
    assert!(
        std::fs::read(d.path().join("copy.png"))
            .unwrap()
            .windows(12)
            .any(|w| w == b"SecretAuthor")
    );
    let image = d.oxi(&["--strip-metadata", "in.png", "out.png"]);
    assert_eq!(code(&image), 0, "{}", stderr(&image));
    assert!(
        !std::fs::read(d.path().join("out.png"))
            .unwrap()
            .windows(12)
            .any(|w| w == b"SecretAuthor"),
        "png text survived --strip-metadata"
    );
}

#[test]
fn explain_and_dry_run_print_the_plan_once() {
    let d = Dir::new();
    d.write("a.txt", b"x\n");
    let o = d.oxi(&["--explain", "-n", "a.txt", "b.txt"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    let text = format!("{}{}", stdout(&o), stderr(&o));
    assert_eq!(text.matches("copy").count(), 1, "{text}");
}

#[test]
fn unknown_convert_option_is_rejected() {
    let d = Dir::new();
    d.write("a.png", PNG);
    let bad = d.oxi(&["--opt", "qualty=10", "a.png", "b.jpg"]);
    assert_eq!(code(&bad), 2, "{}", stderr(&bad));
    assert!(stderr(&bad).contains("E-OPT-UNKNOWN"), "{}", stderr(&bad));
    let good = d.oxi(&["--opt", "quality=80", "a.png", "b.jpg"]);
    assert_eq!(code(&good), 0, "{}", stderr(&good));
    assert!(d.exists("b.jpg"));
}

#[test]
fn password_flag_fails_when_stdin_is_not_a_terminal() {
    let d = Dir::new();
    d.write("a.txt", b"x\n");
    let o = d.oxi(&["--password", "a.txt", "b.txt"]);
    assert_eq!(code(&o), 6, "{}", stderr(&o));
    let err = stderr(&o);
    assert!(err.contains("E-PASSWORD-REQUIRED"), "{err}");
    assert!(err.contains("OXI_PASSWORD"), "{err}");
}

#[test]
fn keygen_writes_a_key_without_an_input_file() {
    let d = Dir::new();
    let o = d.oxi(&["crypto", "keygen", "-o", "key.txt"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    let text = d.read("key.txt");
    assert!(text.contains("AGE-SECRET-KEY-"), "{text}");
}

#[test]
fn schema_option_reads_an_at_file() {
    let d = Dir::new();
    d.write("a.json", br#"{"n": 1}"#);
    d.write("schema.json", br#"{"type": "object"}"#);
    let o = d.oxi(&["data", "validate", "a.json", "--schema", "@schema.json"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
}

#[test]
fn help_lists_only_compiled_families_and_mcp_hides_convert_flags() {
    let help = Command::new(OXI)
        .arg("--help")
        .env("NO_COLOR", "1")
        .output()
        .unwrap();
    let text = stdout(&help);
    assert!(text.contains("Families:"), "{text}");
    assert!(text.contains("pdf"), "{text}");
    let full = cfg!(feature = "full");
    assert_eq!(text.contains(" audio "), full, "{text}");
    assert_eq!(text.contains(" video "), full, "{text}");
    assert_eq!(
        text.contains(" ml "),
        cfg!(any(feature = "ml", feature = "full")),
        "{text}"
    );
    let mcp = Command::new(OXI)
        .args(["mcp", "--help"])
        .env("NO_COLOR", "1")
        .output()
        .unwrap();
    let mcp_text = format!("{}{}", stdout(&mcp), stderr(&mcp));
    assert!(mcp_text.contains("--mode"), "{mcp_text}");
    assert!(mcp_text.contains("--families"), "{mcp_text}");
    assert!(!mcp_text.contains("--opt"), "{mcp_text}");
    assert!(!mcp_text.contains("--via"), "{mcp_text}");
    assert!(!mcp_text.contains("--in-place"), "{mcp_text}");
}

#[cfg(unix)]
#[test]
fn archive_create_refuses_symlinks_and_keeps_the_file_mode() {
    use std::io::Write;
    use std::os::unix::fs::{PermissionsExt, symlink};
    let d = Dir::new();
    let real = d.path().join("real.txt");
    let mut file = std::fs::File::create(&real).unwrap();
    file.write_all(b"#!/bin/sh\necho hi\n").unwrap();
    drop(file);
    std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o755)).unwrap();
    let canary = std::env::temp_dir().join(format!("oxi-canary-{}", std::process::id()));
    std::fs::write(&canary, b"CANARY-SECRET-BYTES").unwrap();
    symlink(&canary, d.path().join("evil_link")).unwrap();
    let refused = d.oxi(&[
        "archive",
        "create",
        "real.txt",
        "evil_link",
        "-o",
        "sym.tar",
    ]);
    let _ = std::fs::remove_file(&canary);
    // One `archive.create` call takes both files, so a single failure is exit 7
    // (the job had two inputs and one failure record).
    assert_eq!(code(&refused), 7, "{}", stderr(&refused));
    assert!(
        stderr(&refused).contains("E-IO-SYMLINK"),
        "{}",
        stderr(&refused)
    );
    assert!(!d.exists("sym.tar"));
    let packed = d.oxi(&["archive", "create", "real.txt", "-o", "ok.tar"]);
    assert_eq!(code(&packed), 0, "{}", stderr(&packed));
    let listed = d.oxi(&["archive", "list", "ok.tar"]);
    assert_eq!(code(&listed), 0, "{}", stderr(&listed));
    let text = stdout(&listed);
    assert!(
        text.contains("493") || text.contains("755") || text.contains("0o755"),
        "mode was not preserved: {text}"
    );
}

// ------------------------------------------------------------ oxi models

/// Run `oxi` with `OXI_MODEL_DIR` set and `PATH` replaced by `path`, so the
/// only `curl` it can find is the test's fake (or none at all).
#[cfg(all(unix, any(feature = "ml", feature = "full")))]
fn oxi_models(d: &Dir, path: &Path, args: &[&str]) -> Output {
    Command::new(OXI)
        .args(args)
        .current_dir(d.path())
        .env("OXI_MODEL_DIR", d.path().join("models"))
        .env("PATH", path)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

#[test]
fn models_path_follows_oxi_model_dir() {
    let d = Dir::new();
    let o = Command::new(OXI)
        .args(["--json", "models", "path"])
        .env("OXI_MODEL_DIR", d.path().join("m"))
        .output()
        .unwrap();
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    let lines = ndjson(&o);
    assert_eq!(events(&lines), vec!["models-path"]);
    assert_eq!(lines[0]["source"], "OXI_MODEL_DIR");
    assert_eq!(lines[0]["exists"], false);
    assert!(lines[0]["path"].as_str().unwrap().ends_with("m"));
}

#[cfg(not(any(feature = "ml", feature = "full")))]
#[test]
fn models_without_the_ml_feature_say_how_to_get_it() {
    let d = Dir::new();
    let o = d.oxi(&["models", "list"]);
    assert_eq!(code(&o), 3, "{}", stderr(&o));
    assert!(
        stderr(&o).contains("E-MODELS-UNAVAILABLE"),
        "{}",
        stderr(&o)
    );
    assert!(stderr(&o).contains("--features ml"), "{}", stderr(&o));
}

#[cfg(all(unix, any(feature = "ml", feature = "full")))]
mod models_ml {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn fake_curl(bin: &Path, body: &str) {
        std::fs::create_dir_all(bin).unwrap();
        let script = format!(
            "#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output ]; then out=$2; fi\n  shift\ndone\nprintf '{body}' > \"$out\"\n"
        );
        let p = bin.join("curl");
        std::fs::write(&p, script).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn list_json_has_every_model_with_its_licence() {
        let d = Dir::new();
        let o = oxi_models(&d, &d.path().join("bin"), &["--json", "models", "list"]);
        assert_eq!(code(&o), 0, "{}", stderr(&o));
        let lines = ndjson(&o);
        assert!(lines.iter().all(|l| l["event"] == "model"));
        let ocrs = lines.iter().find(|l| l["name"] == "ocrs-en").unwrap();
        assert_eq!(ocrs["licence"], "CC-BY-SA-4.0");
        assert_eq!(ocrs["licence_allowed"], false);
        assert_eq!(ocrs["status"], "missing");
        let u2 = lines.iter().find(|l| l["name"] == "u2netp").unwrap();
        assert_eq!(u2["licence_allowed"], true);
    }

    #[test]
    fn server_sending_wrong_bytes_exits_4_and_leaves_no_file() {
        let d = Dir::new();
        let bin = d.path().join("bin");
        fake_curl(&bin, "this is not u2netp");
        let o = oxi_models(&d, &bin, &["models", "download", "u2netp"]);
        assert_eq!(code(&o), 4, "{}", stderr(&o));
        assert!(stderr(&o).contains("E-ML-MODEL-SIZE"), "{}", stderr(&o));
        let left: Vec<String> = d
            .files()
            .into_iter()
            .filter(|f| f.starts_with("models"))
            .collect();
        assert!(left.is_empty(), "left behind: {left:?}");
    }

    #[test]
    fn missing_curl_exits_3_with_a_hint() {
        let d = Dir::new();
        let empty = d.path().join("empty-bin");
        std::fs::create_dir_all(&empty).unwrap();
        let o = oxi_models(&d, &empty, &["models", "download", "u2netp"]);
        assert_eq!(code(&o), 3, "{}", stderr(&o));
        assert!(stderr(&o).contains("E-MODELS-CURL"), "{}", stderr(&o));
        assert!(stderr(&o).contains("install curl"), "{}", stderr(&o));
    }

    #[test]
    fn restricted_licence_without_a_terminal_needs_the_flag() {
        let d = Dir::new();
        let bin = d.path().join("bin");
        fake_curl(&bin, "x");
        let o = oxi_models(&d, &bin, &["models", "download", "ocrs-en"]);
        assert_eq!(code(&o), 2, "{}", stderr(&o));
        assert!(stderr(&o).contains("E-MODELS-LICENCE"), "{}", stderr(&o));
        assert!(stderr(&o).contains("--accept-licence"), "{}", stderr(&o));
        assert!(!d.path().join("models").exists());
    }

    #[test]
    fn hostile_model_names_are_usage_errors() {
        let d = Dir::new();
        let bin = d.path().join("bin");
        fake_curl(&bin, "x");
        for name in ["../u2netp", "/etc/passwd", "u2netp/.."] {
            let o = oxi_models(&d, &bin, &["models", "download", name]);
            assert_eq!(code(&o), 2, "{name}: {}", stderr(&o));
            assert!(stderr(&o).contains("E-MODELS-UNKNOWN"), "{}", stderr(&o));
        }
        assert!(!d.path().join("models").exists());
    }

    #[test]
    fn verify_reports_a_tampered_file_with_exit_4() {
        let d = Dir::new();
        d.write("models/matting/u2netp.onnx", b"tampered");
        let bin = d.path().join("bin");
        let o = oxi_models(&d, &bin, &["models", "verify"]);
        assert_eq!(code(&o), 4, "{}", stdout(&o));
        assert!(stdout(&o).contains("u2netp"), "{}", stdout(&o));
        assert!(stdout(&o).contains("invalid"), "{}", stdout(&o));
    }

    #[test]
    fn ml_tools_get_the_default_model_dir() {
        let d = Dir::new();
        d.write(
            "one.svg",
            br#"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="red"/></svg>"#,
        );
        let made = d.oxi(&["one.svg", "one.png"]);
        assert_eq!(code(&made), 0, "{}", stderr(&made));
        let o = Command::new(OXI)
            .args(["-X", "ml", "remove-background", "one.png", "-o", "x.png"])
            .current_dir(d.path())
            .env("OXI_MODEL_DIR", d.path().join("models"))
            .output()
            .unwrap();
        assert_eq!(code(&o), 2, "{}", stderr(&o));
        let err = stderr(&o);
        assert!(err.contains("E-ML-MODEL-MISSING"), "{err}");
        assert!(
            err.contains(&d.path().join("models").display().to_string()),
            "{err}"
        );
        assert!(err.contains("oxi models download u2netp"), "{err}");
    }
}

#[test]
fn any_file_tools_accept_undetectable_bytes() {
    let d = Dir::new();
    // Bytes no detector recognises: tools that take any file still work.
    d.write("blob.bin", b"\x00\x9f\x13\x88 opaque \xfe\xfd");
    let o = d.oxi(&["crypto", "hash", "blob.bin", "--algorithm", "sha256"]);
    assert_eq!(code(&o), 0, "{}", stdout(&o));
    assert!(
        stdout(&o).contains("\"sha256\""),
        "no digest: {}",
        stdout(&o)
    );
    // Conversions still say the format is unknown.
    let o = d.oxi(&["blob.bin", "blob.png"]);
    assert_eq!(code(&o), 3);
    assert!(!d.exists("blob.png"));
}

#[test]
fn rendering_html_misnamed_as_pdf_into_a_directory_writes_png() {
    let d = Dir::new();
    // HTML saved with a `.pdf` name: the engine converts it to PDF first, and
    // the rendered page has no route back to HTML, so it is written as PNG.
    d.write(
        "page.pdf",
        b"<html><body><h1>Hi</h1><p>text</p></body></html>",
    );
    let o = d.oxi(&["pdf", "render", "page.pdf", "-o", "out/"]);
    assert_eq!(code(&o), 0, "{}{}", stdout(&o), stderr(&o));
    assert!(d.exists("out/page.png"), "{}", stdout(&o));
    assert!(!d.exists("out/page.html"));
}

#[test]
fn rendering_a_pdf_into_a_directory_writes_png_pages() {
    let d = Dir::new();
    d.write("notes.md", b"# Title\n\nOne page of text.\n");
    let o = d.oxi(&["notes.md", "notes.pdf"]);
    assert_eq!(code(&o), 0, "{}", stderr(&o));
    // Rendered pages used to be wrapped back into one-page PDFs.
    let o = d.oxi(&["pdf", "render", "notes.pdf", "--dpi", "30", "-o", "pages/"]);
    assert_eq!(code(&o), 0, "{}{}", stdout(&o), stderr(&o));
    assert!(d.exists("pages/notes.png"), "{}", stdout(&o));
    // Image tools still write their input's format.
    let o = d.oxi(&["pages/notes.png", "-f", "rotate:angle=90", "-o", "rot/"]);
    assert_eq!(code(&o), 0, "{}{}", stdout(&o), stderr(&o));
    assert!(d.exists("rot/notes.png"), "{}", stdout(&o));
}
