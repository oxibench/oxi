//! Path sandbox for the MCP server.
//!
//! Every input and output is resolved before the engine opens it. Existing
//! paths are canonicalized, so a symlink whose target leaves `--allow-dir` is
//! refused. A path that does not exist yet is resolved from its deepest
//! existing ancestor; `..` in the missing tail is applied lexically and the
//! result still has to land inside an allow directory.

use oxi::{OxiError, Result};
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

const PATH_DENIED: &str = "E-MCP-PATH-DENIED";
const HINT_ALLOW: &str = "pass --allow-dir for each directory the server may read and write";
const HINT_INSIDE: &str = "the path must stay inside a directory passed with --allow-dir; symlinks are resolved and `-` (stdin/stdout) is refused";

/// How many symlink hops to follow before treating the path as hostile.
const MAX_SYMLINKS: u32 = 40;

/// Canonicalize each allow directory. An empty list is kept empty: every later
/// path check then fails with `E-MCP-PATH-DENIED`.
pub(crate) fn prepare_allow(dirs: &[PathBuf]) -> Result<Vec<PathBuf>> {
    let mut out = Vec::with_capacity(dirs.len());
    for dir in dirs {
        let canon = std::fs::canonicalize(dir).map_err(|err| {
            OxiError::usage(
                "E-MCP-ALLOW-DIR",
                format!("allow-dir {}: {err}", dir.display()),
            )
            .with_hint("each --allow-dir must name an existing directory")
        })?;
        if !canon.is_dir() {
            return Err(OxiError::usage(
                "E-MCP-ALLOW-DIR",
                format!("{} is not a directory", dir.display()),
            ));
        }
        if !out.contains(&canon) {
            out.push(canon);
        }
    }
    Ok(out)
}

/// Refuse `path` unless its resolved form is inside one of `allow`.
pub(crate) fn ensure_allowed_path(path: &Path, allow: &[PathBuf]) -> Result<()> {
    let Some(raw) = path.to_str() else {
        return Err(denied(&path.to_string_lossy(), HINT_INSIDE));
    };
    ensure_allowed(raw, allow)
}

/// Refuse `raw` unless its resolved form is inside one of `allow`.
pub(crate) fn ensure_allowed(raw: &str, allow: &[PathBuf]) -> Result<()> {
    if allow.is_empty() {
        return Err(denied(raw, HINT_ALLOW));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "-" || raw.contains('\0') {
        return Err(denied(raw, HINT_INSIDE));
    }
    let resolved = resolve(Path::new(raw))?;
    if !is_inside(&resolved, allow) {
        return Err(denied(raw, HINT_INSIDE));
    }
    Ok(())
}

fn denied(path: &str, hint: &str) -> OxiError {
    let shown: String = path.chars().take(512).collect();
    OxiError::usage(PATH_DENIED, format!("refusing path `{shown}`")).with_hint(hint)
}

fn is_inside(path: &Path, allow: &[PathBuf]) -> bool {
    allow.iter().any(|root| path.starts_with(root))
}

fn resolve(path: &Path) -> Result<PathBuf> {
    resolve_depth(path, 0)
}

fn resolve_depth(path: &Path, depth: u32) -> Result<PathBuf> {
    if depth > MAX_SYMLINKS {
        return Err(denied(
            &path.display().to_string(),
            "too many symlinks; refusing the path",
        ));
    }
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|e| OxiError::io("current directory", e))?
            .join(path)
    };
    // Existing files, including symlinks to existing targets, follow the OS.
    if let Ok(canon) = std::fs::canonicalize(&absolute) {
        return Ok(canon);
    }
    let parts = parts_of(&absolute);
    let mut resolved = PathBuf::new();
    let mut tail: Vec<OsString> = Vec::new();
    let mut index = 0;
    while index < parts.len() {
        let part = parts[index].clone();
        match part {
            Part::Prefix(prefix) => resolved.push(prefix),
            Part::Root => resolved.push(Component::RootDir.as_os_str()),
            Part::Cur => {}
            Part::Parent => {
                if tail.pop().is_none() && !resolved.pop() {
                    return Err(denied(&absolute.display().to_string(), HINT_INSIDE));
                }
            }
            Part::Name(name) => {
                if !tail.is_empty() {
                    tail.push(name);
                } else {
                    let next = resolved.join(&name);
                    match std::fs::symlink_metadata(&next) {
                        Ok(meta) if meta.file_type().is_symlink() => {
                            let target = std::fs::read_link(&next).map_err(|e| {
                                OxiError::io(format!("reading symlink {}", next.display()), e)
                            })?;
                            let mut combined = if target.is_absolute() {
                                target
                            } else {
                                resolved.join(target)
                            };
                            for rest in parts.iter().skip(index + 1) {
                                push_part(&mut combined, rest);
                            }
                            return resolve_depth(&combined, depth + 1);
                        }
                        Ok(_) => resolved = next,
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => tail.push(name),
                        Err(e) => {
                            return Err(OxiError::io(format!("stat {}", next.display()), e));
                        }
                    }
                }
            }
        }
        index += 1;
    }
    for name in tail {
        if name == "." || name == ".." || name.is_empty() {
            return Err(denied(&absolute.display().to_string(), HINT_INSIDE));
        }
        resolved.push(name);
    }
    Ok(resolved)
}

fn push_part(path: &mut PathBuf, part: &Part) {
    match part {
        Part::Prefix(prefix) => path.push(prefix),
        Part::Root => {}
        Part::Cur => {}
        Part::Parent => path.push(".."),
        Part::Name(name) => path.push(name),
    }
}

#[derive(Clone)]
enum Part {
    Prefix(OsString),
    Root,
    Cur,
    Parent,
    Name(OsString),
}

fn parts_of(path: &Path) -> Vec<Part> {
    path.components()
        .map(|component| match component {
            Component::Prefix(prefix) => Part::Prefix(prefix.as_os_str().to_os_string()),
            Component::RootDir => Part::Root,
            Component::CurDir => Part::Cur,
            Component::ParentDir => Part::Parent,
            Component::Normal(name) => Part::Name(name.to_os_string()),
        })
        .collect()
}
