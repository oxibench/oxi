//! Output paths, directories and templates.
//!
//! An output argument is one of:
//!
//! - `-`: standard output;
//! - a directory, written with a trailing `/` (or an existing directory);
//! - a template containing `{...}` placeholders, such as `out/{stem}-p{page:03}.png`;
//! - a plain file path.
//!
//! Placeholders: `{stem}` (input file name without extension), `{name}` (output
//! file name chosen by the tool), `{ext}` (output extension), `{n}` (1-based input
//! number in the batch), `{page}` (1-based output number for one input). Numbers
//! take a width: `{n:03}` zero-pads to three digits. `{{` and `}}` are literal braces.
//!
//! A resolved path that leaves the output directory (through `..`, an absolute
//! name or a hostile tool-chosen name) is refused with `E-OUTPUT-ESCAPE`.

use oxi_core::{OxiError, Result};
use std::path::{Component, Path, PathBuf};

/// A parsed output argument.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputSpec {
    /// One file.
    Path(PathBuf),
    /// A directory; each output keeps its own file name.
    Dir(PathBuf),
    /// A path template.
    Template(String),
    /// Standard output.
    Stdout,
}

/// Values substituted into a template.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TemplateVars {
    /// Input file name without extension.
    pub stem: String,
    /// Output file name chosen by the tool, with extension.
    pub name: String,
    /// Output extension without the dot.
    pub ext: String,
    /// 1-based input number in the batch.
    pub n: u64,
    /// 1-based output number for this input.
    pub page: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Piece {
    Lit(String),
    Var { key: Key, width: usize, zero: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Key {
    Stem,
    Name,
    Ext,
    N,
    Page,
}

fn parse_template(t: &str) -> Result<Vec<Piece>> {
    let bad = |msg: String| {
        OxiError::usage("E-TEMPLATE-PARSE", msg).with_hint(
            "placeholders are {stem}, {name}, {ext}, {n} and {page}; numbers take a width such as {n:03}",
        )
    };
    let mut pieces = Vec::new();
    let mut lit = String::new();
    let mut chars = t.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '{' if chars.peek() == Some(&'{') => {
                chars.next();
                lit.push('{');
            }
            '}' if chars.peek() == Some(&'}') => {
                chars.next();
                lit.push('}');
            }
            '}' => return Err(bad(format!("unmatched `}}` in template `{t}`"))),
            '{' => {
                let mut inner = String::new();
                let mut closed = false;
                for c in chars.by_ref() {
                    if c == '}' {
                        closed = true;
                        break;
                    }
                    inner.push(c);
                }
                if !closed {
                    return Err(bad(format!("unterminated `{{` in template `{t}`")));
                }
                let (name, fmt) = match inner.split_once(':') {
                    Some((n, f)) => (n.trim(), Some(f.trim())),
                    None => (inner.trim(), None),
                };
                let key = match name {
                    "stem" => Key::Stem,
                    "name" => Key::Name,
                    "ext" => Key::Ext,
                    "n" => Key::N,
                    "page" => Key::Page,
                    other => return Err(bad(format!("unknown placeholder `{{{other}}}`"))),
                };
                let (width, zero) = match fmt {
                    None | Some("") => (0, false),
                    Some(f) => {
                        if !matches!(key, Key::N | Key::Page) {
                            return Err(bad(format!("`{{{name}}}` takes no width")));
                        }
                        let width: usize =
                            f.parse().ok().filter(|w| *w <= 12).ok_or_else(|| {
                                bad(format!("invalid width `{f}` in `{{{inner}}}`"))
                            })?;
                        (width, f.starts_with('0'))
                    }
                };
                if !lit.is_empty() {
                    pieces.push(Piece::Lit(std::mem::take(&mut lit)));
                }
                pieces.push(Piece::Var { key, width, zero });
            }
            other => lit.push(other),
        }
    }
    if !lit.is_empty() {
        pieces.push(Piece::Lit(lit));
    }
    Ok(pieces)
}

fn render(pieces: &[Piece], vars: &TemplateVars) -> String {
    let mut out = String::new();
    for p in pieces {
        match p {
            Piece::Lit(s) => out.push_str(s),
            Piece::Var { key, width, zero } => match key {
                Key::Stem => out.push_str(&vars.stem),
                Key::Name => out.push_str(&vars.name),
                Key::Ext => out.push_str(&vars.ext),
                Key::N | Key::Page => {
                    let n = if *key == Key::N { vars.n } else { vars.page };
                    if *zero {
                        out.push_str(&format!("{n:0width$}", width = *width));
                    } else {
                        out.push_str(&format!("{n:width$}", width = *width));
                    }
                }
            },
        }
    }
    out
}

impl OutputSpec {
    /// Parse an output argument.
    pub fn parse(arg: &str) -> Result<Self> {
        if arg.is_empty() {
            return Err(OxiError::usage("E-OUTPUT-PATH", "the output path is empty"));
        }
        if arg == "-" {
            return Ok(Self::Stdout);
        }
        if arg.ends_with('/') || arg.ends_with(std::path::MAIN_SEPARATOR) {
            return Ok(Self::Dir(PathBuf::from(arg)));
        }
        if arg.contains(['{', '}']) {
            parse_template(arg)?;
            return Ok(Self::Template(arg.to_string()));
        }
        let path = PathBuf::from(arg);
        if path.is_dir() {
            return Ok(Self::Dir(path));
        }
        Ok(Self::Path(path))
    }

    /// A file name whose extension tells the output format, if the spec has one:
    /// the file name of a path, or the literal tail of a template (`x.png` for
    /// `out/{stem}-p{page}.png`).
    pub fn format_hint(&self) -> Option<String> {
        match self {
            Self::Path(p) => p.file_name().map(|n| n.to_string_lossy().into_owned()),
            Self::Template(t) => {
                let last = t.rsplit(['/', '\\']).next().unwrap_or(t);
                let tail = last.rsplit_once('}').map_or(last, |(_, tail)| tail);
                let dot = tail.find('.')?;
                Some(format!("x{}", tail.get(dot..)?))
            }
            Self::Dir(_) | Self::Stdout => None,
        }
    }

    /// The directory outputs must stay inside: the directory itself, or the
    /// literal directory prefix of a template. Empty means the current directory.
    pub fn base_dir(&self) -> PathBuf {
        match self {
            Self::Dir(d) => d.clone(),
            Self::Path(p) => p.parent().map(Path::to_path_buf).unwrap_or_default(),
            Self::Template(t) => {
                let prefix = t.split('{').next().unwrap_or("");
                match prefix.rfind(['/', '\\']) {
                    Some(i) => PathBuf::from(prefix.get(..=i).unwrap_or("")),
                    None => PathBuf::new(),
                }
            }
            Self::Stdout => PathBuf::new(),
        }
    }

    /// Whether every output of a run would go to the same place, so several
    /// outputs would collide.
    pub fn is_single(&self) -> bool {
        matches!(self, Self::Path(_) | Self::Stdout)
    }

    /// The destination for one output. `Path` returns the path itself; `Dir`
    /// joins `vars.name`; `Template` renders. Fails with `E-OUTPUT-ESCAPE` when a
    /// `Dir` or `Template` result leaves [`base_dir`](Self::base_dir).
    pub fn resolve(&self, vars: &TemplateVars) -> Result<PathBuf> {
        let path = match self {
            Self::Stdout => {
                return Err(OxiError::internal("standard output has no path"));
            }
            Self::Path(p) => return Ok(p.clone()),
            Self::Dir(d) => {
                if vars.name.is_empty() {
                    return Err(OxiError::internal("output has no file name"));
                }
                d.join(&vars.name)
            }
            Self::Template(t) => PathBuf::from(render(&parse_template(t)?, vars)),
        };
        check_inside(&self.base_dir(), &path)?;
        Ok(path)
    }
}

fn check_inside(base: &Path, path: &Path) -> Result<()> {
    let base_n = normalize_lexically(base);
    let path_n = normalize_lexically(path);
    let inside = if base_n.as_os_str().is_empty() {
        // Not `is_relative`: on Windows `/x` and `C:x` count as relative, yet
        // they leave the current directory.
        matches!(path_n.components().next(), Some(Component::Normal(_)))
    } else {
        path_n.starts_with(&base_n) && path_n != base_n
    };
    if inside {
        Ok(())
    } else {
        Err(OxiError::usage(
            "E-OUTPUT-ESCAPE",
            format!(
                "output path {} leaves the output directory {}",
                path.display(),
                if base.as_os_str().is_empty() {
                    ".".to_string()
                } else {
                    base.display().to_string()
                }
            ),
        )
        .with_hint("an input or tool produced a file name with `..` or an absolute path"))
    }
}

/// Resolve `.` and `..` components without touching the file system. A leading
/// `..` that cannot be resolved is kept.
pub fn normalize_lexically(path: &Path) -> PathBuf {
    let mut out: Vec<Component<'_>> = Vec::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => match out.last() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                Some(Component::RootDir | Component::Prefix(_)) => {}
                _ => out.push(c),
            },
            other => out.push(other),
        }
    }
    out.iter().collect()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn vars(name: &str) -> TemplateVars {
        TemplateVars {
            stem: "report".into(),
            name: name.into(),
            ext: "png".into(),
            n: 7,
            page: 3,
        }
    }

    #[test]
    fn parse_kinds() {
        assert_eq!(OutputSpec::parse("-").unwrap(), OutputSpec::Stdout);
        assert_eq!(
            OutputSpec::parse("out/").unwrap(),
            OutputSpec::Dir("out/".into())
        );
        assert!(matches!(
            OutputSpec::parse("out/{stem}.png").unwrap(),
            OutputSpec::Template(_)
        ));
        assert_eq!(
            OutputSpec::parse("a.pdf").unwrap(),
            OutputSpec::Path("a.pdf".into())
        );
        assert_eq!(
            OutputSpec::parse("out/{bogus}.png").unwrap_err().code,
            "E-TEMPLATE-PARSE"
        );
        assert_eq!(
            OutputSpec::parse("out/{stem").unwrap_err().code,
            "E-TEMPLATE-PARSE"
        );
        assert_eq!(
            OutputSpec::parse("out/{stem:03}").unwrap_err().code,
            "E-TEMPLATE-PARSE"
        );
    }

    #[test]
    fn template_rendering() {
        let t = OutputSpec::parse("out/{stem}-p{page:03}-{n}.{ext}").unwrap();
        assert_eq!(
            t.resolve(&vars("x.png")).unwrap(),
            PathBuf::from("out/report-p003-7.png")
        );
        let t = OutputSpec::parse("{{lit}}-{n:4}.txt").unwrap();
        assert_eq!(
            t.resolve(&vars("x")).unwrap(),
            PathBuf::from("{lit}-   7.txt")
        );
        assert_eq!(
            OutputSpec::parse("out/{stem}-p{page}.png")
                .unwrap()
                .format_hint()
                .as_deref(),
            Some("x.png")
        );
        assert_eq!(
            OutputSpec::parse("o/{stem}.tar.gz")
                .unwrap()
                .format_hint()
                .as_deref(),
            Some("x.tar.gz")
        );
        assert_eq!(OutputSpec::parse("o/{name}").unwrap().format_hint(), None);
    }

    #[test]
    fn escapes_are_refused() {
        let dir = OutputSpec::Dir("out".into());
        assert_eq!(
            dir.resolve(&vars("page-1.png")).unwrap(),
            PathBuf::from("out/page-1.png")
        );
        assert_eq!(
            dir.resolve(&vars("sub/page-1.png")).unwrap(),
            PathBuf::from("out/sub/page-1.png")
        );
        for evil in ["../x.png", "a/../../x.png", "/etc/passwd", ".."] {
            assert_eq!(
                dir.resolve(&vars(evil)).unwrap_err().code,
                "E-OUTPUT-ESCAPE",
                "{evil}"
            );
        }
        let t = OutputSpec::parse("{name}").unwrap();
        assert!(t.resolve(&vars("ok.png")).is_ok());
        assert_eq!(
            t.resolve(&vars("../up.png")).unwrap_err().code,
            "E-OUTPUT-ESCAPE"
        );
        assert_eq!(
            t.resolve(&vars("/abs.png")).unwrap_err().code,
            "E-OUTPUT-ESCAPE"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_roots_and_drives_are_refused() {
        for spec in ["{name}", "out/"] {
            let spec = OutputSpec::parse(spec).unwrap();
            for evil in [
                r"\abs.png",
                "/abs.png",
                "C:x.png",
                r"C:\x.png",
                r"\\srv\s\x.png",
            ] {
                assert_eq!(
                    spec.resolve(&vars(evil)).unwrap_err().code,
                    "E-OUTPUT-ESCAPE",
                    "{evil}"
                );
            }
        }
    }

    #[test]
    fn normalize() {
        assert_eq!(
            normalize_lexically(Path::new("a/./b/../c")),
            PathBuf::from("a/c")
        );
        assert_eq!(
            normalize_lexically(Path::new("../a")),
            PathBuf::from("../a")
        );
        assert_eq!(normalize_lexically(Path::new("/../a")), PathBuf::from("/a"));
    }

    proptest! {
        #[test]
        fn dir_outputs_never_escape(name in "[a-z./\\\\]{0,24}") {
            let dir = OutputSpec::Dir("base".into());
            if let Ok(p) = dir.resolve(&vars(&name)) {
                let n = normalize_lexically(&p);
                prop_assert!(n.starts_with("base"));
                prop_assert!(n != Path::new("base"));
            }
        }

        #[test]
        fn template_parse_never_panics(t in "\\PC{0,40}") {
            let _ = OutputSpec::parse(&t).map(|s| s.resolve(&vars("x")));
        }
    }
}
