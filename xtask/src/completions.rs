//! Shell completions and man pages, by running `oxi completions` and `oxi manpages`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const SHELLS: &[(&str, &str)] = &[
    ("bash", "oxi.bash"),
    ("zsh", "oxi.zsh"),
    ("fish", "oxi.fish"),
    ("powershell", "oxi.ps1"),
];

pub(crate) fn generate(root: &Path) -> Result<(), String> {
    let out = root.join("docs/generated");
    let comp = out.join("completions");
    let man = out.join("man");
    std::fs::create_dir_all(&comp).map_err(|e| format!("cannot create {}: {e}", comp.display()))?;
    std::fs::create_dir_all(&man).map_err(|e| format!("cannot create {}: {e}", man.display()))?;

    let invoc = locate(root);
    println!("completions: {}", invoc.describe());
    for (shell, file) in SHELLS {
        let bytes = invoc.run(&["completions", shell])?;
        if bytes.is_empty() {
            return Err(format!("oxi completions {shell} produced no output"));
        }
        let path = comp.join(file);
        std::fs::write(&path, &bytes)
            .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
        println!("completions: {}", path.display());
    }
    let man_arg = man.display().to_string();
    invoc.run(&["manpages", "--dir", &man_arg])?;
    println!("completions: man pages in {}", man.display());
    Ok(())
}

struct Invoc {
    program: String,
    prefix: Vec<String>,
    label: String,
}

impl Invoc {
    fn describe(&self) -> &str {
        &self.label
    }

    fn run(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        let mut cmd = Command::new(&self.program);
        cmd.args(&self.prefix)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let out = cmd
            .output()
            .map_err(|e| format!("cannot run {}: {e}", self.program))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            let code = out.status.code().unwrap_or(-1);
            return Err(format!(
                "oxi {} failed (exit {code}): {err}",
                args.join(" ")
            ));
        }
        Ok(out.stdout)
    }
}

fn locate(root: &Path) -> Invoc {
    if let Some(bin) = std::env::var_os("OXI_BIN") {
        let path = PathBuf::from(bin);
        return Invoc {
            label: format!("using {}", path.display()),
            program: path.to_string_lossy().into_owned(),
            prefix: Vec::new(),
        };
    }
    for rel in ["target/debug/oxi", "target/release/oxi", "target/cli/oxi"] {
        let path = root.join(rel);
        if path.is_file() {
            return Invoc {
                label: format!("using {}", path.display()),
                program: path.to_string_lossy().into_owned(),
                prefix: Vec::new(),
            };
        }
    }
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_string());
    Invoc {
        label: format!("using {cargo} run -p oxi-cli"),
        program: cargo,
        prefix: vec![
            "run".into(),
            "-q".into(),
            "-p".into(),
            "oxi-cli".into(),
            "--".into(),
        ],
    }
}
