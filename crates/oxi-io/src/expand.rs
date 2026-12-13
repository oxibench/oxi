//! Input argument expansion: globs, `@list.txt` and `-`.
//!
//! Globs are expanded here rather than by the shell, so `oxi "*.pdf" out/`
//! behaves the same on Windows as on Unix.

use oxi_core::{OxiError, Result};
use std::path::{Path, PathBuf};

/// One expanded input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputSpec {
    /// A file path.
    Path(PathBuf),
    /// Standard input (`-`).
    Stdin,
}

/// Most entries a single `@list` file may name, guarding against runaway lists.
const MAX_LIST_ENTRIES: usize = 1_000_000;

/// Expand input arguments in order:
///
/// - `-` is standard input (at most once);
/// - `@file` reads one input per line from `file` (blank lines and lines starting
///   with `#` are skipped; relative paths resolve against the list's directory;
///   lines are expanded again, so they may hold globs but not further `@` lists);
/// - an argument containing `*`, `?` or `[` that is not an existing path is a glob,
///   expanded in sorted order; a glob matching nothing is `E-IO-NO-MATCH`;
/// - anything else is a path, checked when it is read.
pub fn expand_inputs<S: AsRef<str>>(args: &[S]) -> Result<Vec<InputSpec>> {
    let mut out = Vec::new();
    for arg in args {
        expand_one(arg.as_ref(), None, true, &mut out)?;
    }
    if out.iter().filter(|i| **i == InputSpec::Stdin).count() > 1 {
        return Err(OxiError::usage(
            "E-INPUT-STDIN",
            "standard input (`-`) can be given only once",
        ));
    }
    Ok(out)
}

fn expand_one(
    arg: &str,
    base: Option<&Path>,
    allow_list: bool,
    out: &mut Vec<InputSpec>,
) -> Result<()> {
    if arg == "-" {
        out.push(InputSpec::Stdin);
        return Ok(());
    }
    if let Some(list) = arg.strip_prefix('@')
        && allow_list
        && !list.is_empty()
    {
        return expand_list(Path::new(list), out);
    }
    let path = match base {
        Some(b) if Path::new(arg).is_relative() => b.join(arg),
        _ => PathBuf::from(arg),
    };
    if is_glob(arg) && std::fs::symlink_metadata(&path).is_err() {
        let pattern = path.to_string_lossy().into_owned();
        let paths = glob::glob_with(
            &pattern,
            glob::MatchOptions {
                case_sensitive: true,
                require_literal_separator: true,
                require_literal_leading_dot: true,
            },
        )
        .map_err(|e| OxiError::usage("E-IO-GLOB", format!("invalid glob `{arg}`: {}", e.msg)))?;
        let mut matched: Vec<PathBuf> = Vec::new();
        for entry in paths {
            let p = entry.map_err(|e| {
                let shown = e.path().display().to_string();
                OxiError::io(format!("cannot read {shown}"), e.into())
            })?;
            if p.is_file() {
                matched.push(p);
            }
        }
        if matched.is_empty() {
            return Err(OxiError::usage(
                "E-IO-NO-MATCH",
                format!("no files match `{arg}`"),
            ));
        }
        matched.sort();
        out.extend(matched.into_iter().map(InputSpec::Path));
        return Ok(());
    }
    out.push(InputSpec::Path(path));
    Ok(())
}

fn expand_list(list: &Path, out: &mut Vec<InputSpec>) -> Result<()> {
    let text = std::fs::read_to_string(list)
        .map_err(|e| OxiError::io(format!("cannot read list {}", list.display()), e))?;
    let base = list.parent().filter(|p| !p.as_os_str().is_empty());
    let mut count = 0usize;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        count += 1;
        if count > MAX_LIST_ENTRIES {
            return Err(OxiError::usage(
                "E-INPUT-LIST",
                format!(
                    "{} names more than {MAX_LIST_ENTRIES} inputs",
                    list.display()
                ),
            ));
        }
        expand_one(line, base, false, out)?;
    }
    Ok(())
}

fn is_glob(s: &str) -> bool {
    s.contains(['*', '?', '['])
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use crate::TempDir;

    fn setup() -> TempDir {
        let dir = TempDir::new(None).unwrap();
        for n in ["b.pdf", "a.pdf", "c.txt", ".hidden.pdf"] {
            std::fs::write(dir.path().join(n), b"x").unwrap();
        }
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub/d.pdf"), b"x").unwrap();
        dir
    }

    fn names(v: &[InputSpec]) -> Vec<String> {
        v.iter()
            .map(|i| match i {
                InputSpec::Path(p) => p.file_name().unwrap().to_string_lossy().into_owned(),
                InputSpec::Stdin => "-".into(),
            })
            .collect()
    }

    #[test]
    fn glob_is_sorted_and_skips_hidden() {
        let dir = setup();
        let pat = format!("{}/*.pdf", dir.path().display());
        let got = expand_inputs(&[pat]).unwrap();
        assert_eq!(names(&got), vec!["a.pdf", "b.pdf"]);
        let rec = format!("{}/**/*.pdf", dir.path().display());
        assert_eq!(expand_inputs(&[rec]).unwrap().len(), 3);
    }

    #[test]
    fn no_match_is_an_error() {
        let dir = setup();
        let pat = format!("{}/*.docx", dir.path().display());
        assert_eq!(expand_inputs(&[pat]).unwrap_err().code, "E-IO-NO-MATCH");
        assert_eq!(
            expand_inputs(&["[".to_string()]).unwrap_err().code,
            "E-IO-GLOB"
        );
    }

    #[test]
    fn list_files_and_stdin() {
        let dir = setup();
        let list = dir.path().join("list.txt");
        std::fs::write(&list, "# comment\n\nc.txt\nsub/*.pdf\n@nested\n").unwrap();
        let got = expand_inputs(&[format!("@{}", list.display()), "-".into()]).unwrap();
        assert_eq!(names(&got), vec!["c.txt", "d.pdf", "@nested", "-"]);
        assert_eq!(
            expand_inputs(&["-", "-"]).unwrap_err().code,
            "E-INPUT-STDIN"
        );
        assert_eq!(
            expand_inputs(&[format!("@{}/missing", dir.path().display())])
                .unwrap_err()
                .code,
            "E-IO-NOT-FOUND"
        );
    }

    #[test]
    fn literal_paths_pass_through() {
        let got = expand_inputs(&["does/not/exist.pdf"]).unwrap();
        assert_eq!(
            got,
            vec![InputSpec::Path(PathBuf::from("does/not/exist.pdf"))]
        );
    }
}
