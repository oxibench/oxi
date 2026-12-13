//! `cargo run -p xtask -- <check-deps|docs|completions|budgets>`.

mod budgets;
mod completions;
mod docsgen;
mod graph;
mod license;
mod metadata;

use std::path::PathBuf;

const USAGE: &str = "\
Usage: cargo run -p xtask -- <command>

  check-deps          enforce family isolation, async/network/UI bans and licenses
  docs [--check]      write docs/src/SUMMARY.md and docs/src/tools from the registry
  completions         write shell completions and man pages into docs/generated/
  budgets             report CLI size, cold start and WASM sizes against the spec
  help                show this text
";

fn main() {
    if let Err(err) = run() {
        eprintln!("xtask: {err}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let Some(cmd) = args.next() else {
        return Err(USAGE.trim().to_string());
    };
    match cmd.as_str() {
        "help" | "--help" | "-h" => {
            print!("{USAGE}");
            Ok(())
        }
        "check-deps" => {
            reject_extra(&mut args, "check-deps")?;
            metadata::run(&workspace_root()?)
        }
        "docs" => {
            let check = match args.next() {
                None => false,
                Some(flag) if flag == "--check" => true,
                Some(flag) => return Err(format!("unknown docs option {flag}\n{USAGE}")),
            };
            reject_extra(&mut args, "docs")?;
            let result = docsgen::apply(&workspace_root()?, check)?;
            if result.check {
                println!(
                    "docs: up to date ({} families, {} tools, {} files)",
                    result.families, result.tools, result.files
                );
            } else {
                println!(
                    "docs: wrote {} files ({} families, {} tools)",
                    result.files, result.families, result.tools
                );
            }
            Ok(())
        }
        "completions" => {
            reject_extra(&mut args, "completions")?;
            completions::generate(&workspace_root()?)
        }
        "budgets" => {
            reject_extra(&mut args, "budgets")?;
            budgets::report(&workspace_root()?)
        }
        other => Err(format!("unknown command {other}\n{USAGE}")),
    }
}

fn reject_extra(args: &mut impl Iterator<Item = String>, cmd: &str) -> Result<(), String> {
    if args.next().is_some() {
        Err(format!("{cmd} does not take extra arguments"))
    } else {
        Ok(())
    }
}

fn workspace_root() -> Result<PathBuf, String> {
    let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if !dir.pop() {
        return Err("xtask has no parent directory".into());
    }
    let manifest = dir.join("Cargo.toml");
    let text = std::fs::read_to_string(&manifest)
        .map_err(|e| format!("cannot read {}: {e}", manifest.display()))?;
    if !text.contains("[workspace]") {
        return Err(format!(
            "{} is not a workspace manifest",
            manifest.display()
        ));
    }
    Ok(dir)
}
