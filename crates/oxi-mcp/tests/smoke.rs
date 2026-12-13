//! Subprocess smoke test for the `oxi-mcp` binary.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

fn exe() -> std::path::PathBuf {
    if let Some(path) = option_env!("CARGO_BIN_EXE_oxi_mcp") {
        std::path::PathBuf::from(path)
    } else {
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/debug/oxi-mcp")
    }
}

#[test]
fn stdio_speaks_json_rpc() {
    let dir = std::env::temp_dir().join(format!("oxi-mcp-smoke-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut child = Command::new(exe())
        .args([
            "--allow-dir",
            dir.to_str().unwrap(),
            "--jobs",
            "1",
            "--mem-limit",
            "64M",
            "--timeout",
            "30s",
            "--deterministic",
            "-X",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut lines = Vec::new();
        let mut buf = String::new();
        while reader.read_line(&mut buf).unwrap_or(0) > 0 {
            lines.push(buf.trim().to_string());
            buf.clear();
        }
        let _ = tx.send(lines);
    });
    let request = concat!(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#,
        "\n",
    );
    stdin.write_all(request.as_bytes()).unwrap();
    drop(stdin);
    let lines = match rx.recv_timeout(Duration::from_secs(60)) {
        Ok(lines) => lines,
        Err(_) => {
            let _ = child.kill();
            panic!("oxi-mcp did not answer within 60s");
        }
    };
    let status = child.wait().unwrap();
    assert!(status.success(), "stderr status {status}");
    assert!(lines.len() >= 2, "{lines:?}");
    let init: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], "oxibench");
    assert_eq!(init["result"]["protocolVersion"], "2024-11-05");
    let ping: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
    assert_eq!(ping["id"], 2);
    assert_eq!(ping["result"], serde_json::json!({}));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn help_and_bad_flags_exit() {
    let help = Command::new(exe()).arg("--help").output().unwrap();
    assert!(help.status.success());
    let text = String::from_utf8(help.stdout).unwrap();
    assert!(text.contains("--allow-dir"));
    assert!(text.contains("--mem-limit"));
    assert!(text.contains("--timeout"));
    assert!(text.contains("--deterministic"));
    assert!(text.contains("--experimental"));

    let bad = Command::new(exe())
        .args(["--jobs", "nope"])
        .output()
        .unwrap();
    assert!(!bad.status.success());
    assert!(String::from_utf8_lossy(&bad.stderr).contains("E-CLI-VALUE"));
}
