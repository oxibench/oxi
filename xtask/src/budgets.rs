//! Report binary size, `oxi --version` cold start, and WASM module size
//! against the budgets in `docs/architecture.md`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

const CLI_BYTES: u64 = 25 * 1024 * 1024;
const COLD_MS: u128 = 20;
const WASM_CORE: u64 = 2 * 1024 * 1024;
const WASM_FAMILY: u64 = 3 * 1024 * 1024;

pub(crate) fn report(root: &Path) -> Result<(), String> {
    let bins = find_bins(root);
    let wasms = find_wasm(root);
    let mut failed = Vec::new();

    println!("budgets:");
    println!("  CLI binary: {CLI_BYTES} bytes (25 MB), cold start {COLD_MS} ms");
    println!("  WASM core module: {WASM_CORE} bytes gzipped (2 MB)");
    println!("  WASM family module: {WASM_FAMILY} bytes gzipped (3 MB)");

    if bins.is_empty() {
        println!("  binary: none found (build with `cargo build --profile cli -p oxi-cli`)");
    } else {
        let preferred = bins
            .iter()
            .min_by_key(|p| rank(p))
            .ok_or_else(|| "internal: binary list was non-empty".to_string())?;
        for bin in &bins {
            let len = std::fs::metadata(bin)
                .map_err(|e| format!("cannot stat {}: {e}", bin.display()))?
                .len();
            let enforced = rank(bin) < 3;
            let over = enforced && len > CLI_BYTES;
            let mark = if !enforced {
                "debug build; 25 MB budget applies to the stripped cli or release profile"
            } else if over {
                "OVER"
            } else {
                "ok"
            };
            println!(
                "  binary {}: {len} bytes ({mark})",
                bin.strip_prefix(root).unwrap_or(bin).display()
            );
            if over {
                failed.push(format!(
                    "{} is {len} bytes, over the {CLI_BYTES} byte budget",
                    bin.display()
                ));
            }
        }
        match cold_start(preferred) {
            Ok((version, ms)) => {
                let enforced = rank(preferred) < 3;
                let over = enforced && ms > COLD_MS;
                let mark = if !enforced {
                    "debug build; 20 ms budget applies to the stripped cli or release profile"
                } else if over {
                    "OVER"
                } else {
                    "ok"
                };
                println!(
                    "  cold start: {ms} ms ({version}) ({mark}) [{}]",
                    preferred.strip_prefix(root).unwrap_or(preferred).display()
                );
                if over {
                    failed.push(format!(
                        "cold start {ms} ms exceeds the {COLD_MS} ms budget"
                    ));
                }
            }
            Err(e) => {
                println!("  cold start: not measured ({e})");
            }
        }
    }

    if wasms.is_empty() {
        println!("  wasm: none built");
    }
    for wasm in &wasms {
        let raw = std::fs::metadata(wasm)
            .map_err(|e| format!("cannot stat {}: {e}", wasm.display()))?
            .len();
        let name = wasm
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| wasm.display().to_string());
        let rel = wasm.strip_prefix(root).unwrap_or(wasm);
        match gzip_len(wasm) {
            Ok(gz) => {
                let budget = wasm_budget(&name);
                let over = budget.is_some_and(|b| gz > b);
                let mark = match budget {
                    None => "combined module, no per-family budget",
                    Some(_) if over => "OVER",
                    Some(_) => "ok",
                };
                let limit = budget
                    .map(|b| b.to_string())
                    .unwrap_or_else(|| "n/a".into());
                println!(
                    "  wasm {}: {raw} bytes, gzip {gz} bytes, budget {limit} ({mark})",
                    rel.display()
                );
                if over {
                    failed.push(format!(
                        "{} gzip {gz} bytes exceeds budget {limit}",
                        rel.display()
                    ));
                }
            }
            Err(e) => {
                println!(
                    "  wasm {}: {raw} bytes, gzip not measured ({e})",
                    rel.display()
                );
            }
        }
    }

    if failed.is_empty() {
        Ok(())
    } else {
        Err(failed.join("; "))
    }
}

/// Lower is a better match for the spec binary. 3 is a debug build.
fn rank(path: &Path) -> u8 {
    let s = path.to_string_lossy();
    if s.contains("musl") && (s.contains("/cli/") || s.contains("\\cli\\")) {
        0
    } else if s.contains("/cli/") || s.contains("\\cli\\") {
        1
    } else if s.contains("/release/") || s.contains("\\release\\") {
        2
    } else {
        3
    }
}

fn wasm_budget(name: &str) -> Option<u64> {
    let n = name.to_ascii_lowercase();
    if n.contains("all") {
        None
    } else if n.contains("core") || n == "oxi_wasm.wasm" || n == "liboxi_wasm.wasm" {
        Some(WASM_CORE)
    } else {
        Some(WASM_FAMILY)
    }
}

fn cold_start(bin: &Path) -> Result<(String, u128), String> {
    let start = Instant::now();
    let out = Command::new(bin)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("cannot run {}: {e}", bin.display()))?;
    let ms = start.elapsed().as_millis();
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("exit {}: {err}", out.status.code().unwrap_or(-1)));
    }
    let mut version = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if version.is_empty() {
        version = String::from_utf8_lossy(&out.stderr).trim().to_string();
    }
    Ok((version, ms))
}

fn gzip_len(path: &Path) -> Result<u64, String> {
    let out = Command::new("gzip")
        .args(["-c", "-n"])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("gzip: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(err.trim().to_string());
    }
    Ok(u64::try_from(out.stdout.len()).unwrap_or(u64::MAX))
}

fn find_bins(root: &Path) -> Vec<PathBuf> {
    let target = root.join("target");
    let mut out = Vec::new();
    for rel in [
        "cli/oxi",
        "cli/oxi.exe",
        "release/oxi",
        "release/oxi.exe",
        "debug/oxi",
        "debug/oxi.exe",
    ] {
        let path = target.join(rel);
        if path.is_file() {
            out.push(path);
        }
    }
    if let Ok(rd) = std::fs::read_dir(&target) {
        for ent in rd.flatten() {
            let dir = ent.path();
            if !dir.is_dir() {
                continue;
            }
            for profile in ["cli", "release"] {
                for name in ["oxi", "oxi.exe"] {
                    let path = dir.join(profile).join(name);
                    if path.is_file() {
                        out.push(path);
                    }
                }
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

fn find_wasm(root: &Path) -> Vec<PathBuf> {
    let dirs = [
        root.join("crates/oxi-wasm/dist/modules"),
        root.join("target/wasm32-unknown-unknown/wasm"),
        root.join("target/wasm32-unknown-unknown/release"),
    ];
    let mut out = Vec::new();
    for dir in dirs {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for ent in rd.flatten() {
            let path = ent.path();
            if path.extension().and_then(|e| e.to_str()) == Some("wasm") {
                out.push(path);
            }
        }
    }
    out.sort();
    out.dedup();
    out
}
