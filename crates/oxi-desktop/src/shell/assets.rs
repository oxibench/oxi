//! The site's files, with the headers of its own `_headers` file.

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use percent_encoding::percent_decode_str;

use super::Answer;

/// Where the app answers bridge calls and serves its boot script.
pub const NATIVE: &str = "/__native/";

/// A `_headers` pattern and the headers it adds.
struct Rule {
    pattern: String,
    headers: Vec<(String, String)>,
}

/// The folder the window shows.
pub struct Site {
    root: PathBuf,
    rules: Vec<Rule>,
}

impl Site {
    /// Opens a folder that holds `index.html`.
    pub fn open(root: &Path) -> Option<Self> {
        let root = root.canonicalize().ok()?;
        if !root.join("index.html").is_file() {
            return None;
        }
        let rules = std::fs::read_to_string(root.join("_headers"))
            .map(|text| parse_rules(&text))
            .unwrap_or_default();
        Some(Self { root, rules })
    }

    /// The staged site: inside the bundle, next to the program, or in `share`.
    pub fn find() -> Option<Self> {
        let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
        let dir = exe.parent()?;
        ["../Resources/site", "site", "../share/oxibench/site"]
            .iter()
            .find_map(|sub| Self::open(&dir.join(sub)))
    }

    /// Answers a GET for `path` (still percent-encoded, no query).
    pub fn get(&self, path: &str, range: Option<&str>) -> Answer {
        let Some(file) = self.locate(path) else {
            return Answer::text(404, "not found");
        };
        let mut answer = if file.extension().is_some_and(|e| e == "html") {
            match std::fs::read_to_string(&file) {
                Ok(html) => Answer::new(200, with_boot(&html).into_bytes()),
                Err(_) => return Answer::text(404, "not found"),
            }
        } else {
            read_range(&file, range)
        };
        answer.set("content-type", mime(&file));
        for rule in self.rules.iter().filter(|r| matches(&r.pattern, path)) {
            for (name, value) in &rule.headers {
                answer.set(name, value);
            }
        }
        answer
    }

    /// The headers every page answer carries, for replies that are not files.
    pub fn common_headers(&self, answer: &mut Answer) {
        for rule in self.rules.iter().filter(|r| r.pattern == "/*") {
            for (name, value) in &rule.headers {
                answer.set(name, value);
            }
        }
    }

    /// The file behind a URL path, or `None` when it is missing, hidden or outside the site.
    fn locate(&self, path: &str) -> Option<PathBuf> {
        let decoded = percent_decode_str(path).decode_utf8().ok()?;
        let mut file = self.root.clone();
        for part in decoded.split('/').filter(|p| !p.is_empty()) {
            // `.`, `..`, hidden files, `_headers`, Windows drives and separators.
            if part.starts_with(['.', '_']) || part.contains(['\\', ':', '\0']) {
                return None;
            }
            file.push(part);
        }
        if decoded.ends_with('/') {
            file.push("index.html");
        }
        // Resolves links, so a link inside the site cannot lead out of it.
        let file = file.canonicalize().ok()?;
        (file.starts_with(&self.root) && file.is_file()).then_some(file)
    }
}

/// Puts the boot script before everything else in the page.
fn with_boot(html: &str) -> String {
    html.replacen(
        "<head>",
        &format!("<head>\n<script src=\"{NATIVE}boot.js\"></script>"),
        1,
    )
}

fn parse_rules(text: &str) -> Vec<Rule> {
    let mut rules: Vec<Rule> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if !line.starts_with([' ', '\t']) {
            rules.push(Rule {
                pattern: trimmed.to_string(),
                headers: Vec::new(),
            });
        } else if let (Some(rule), Some((name, value))) =
            (rules.last_mut(), trimmed.split_once(':'))
        {
            rule.headers
                .push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
        }
    }
    rules
}

/// `*` stands for any run of characters.
fn matches(pattern: &str, path: &str) -> bool {
    let mut parts = pattern.split('*');
    let Some(mut rest) = path.strip_prefix(parts.next().unwrap_or_default()) else {
        return false;
    };
    let mut parts = parts.peekable();
    if parts.peek().is_none() {
        return rest.is_empty();
    }
    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            return rest.ends_with(part);
        }
        let Some((_, after)) = rest.split_once(part) else {
            return false;
        };
        rest = after;
    }
    true
}

/// The whole file, or the one byte range asked for.
fn read_range(file: &Path, range: Option<&str>) -> Answer {
    let read = || -> std::io::Result<Answer> {
        let mut f = std::fs::File::open(file)?;
        let len = f.metadata()?.len();
        let mut body = Vec::new();
        let mut answer = match range.map(|r| parse_range(r, len)) {
            None | Some(Span::Ignore) => {
                f.read_to_end(&mut body)?;
                Answer::new(200, body)
            }
            Some(Span::Bad) => {
                let mut a = Answer::text(416, "no such range");
                a.set("content-range", &format!("bytes */{len}"));
                a
            }
            Some(Span::Bytes(start, end)) => {
                f.seek(SeekFrom::Start(start))?;
                f.take(end.saturating_sub(start).saturating_add(1))
                    .read_to_end(&mut body)?;
                let mut a = Answer::new(206, body);
                a.set("content-range", &format!("bytes {start}-{end}/{len}"));
                a
            }
        };
        answer.set("accept-ranges", "bytes");
        Ok(answer)
    };
    read().unwrap_or_else(|_| Answer::text(404, "not found"))
}

#[derive(Debug, PartialEq)]
enum Span {
    /// Not a form we serve; the whole file is a valid answer.
    Ignore,
    /// Outside the file.
    Bad,
    /// First and last byte.
    Bytes(u64, u64),
}

fn parse_range(value: &str, len: u64) -> Span {
    let Some((a, b)) = value
        .trim()
        .strip_prefix("bytes=")
        .and_then(|v| v.split_once('-'))
    else {
        return Span::Ignore;
    };
    let last = len.saturating_sub(1);
    let (start, end) = match (a.parse::<u64>(), b.parse::<u64>()) {
        (Ok(a), Ok(b)) if a <= b => (a, b.min(last)),
        (Ok(a), Err(_)) if b.is_empty() => (a, last),
        (Err(_), Ok(n)) if a.is_empty() && n > 0 => (len.saturating_sub(n), last),
        (Err(_), Ok(0)) if a.is_empty() => return Span::Bad,
        _ => return Span::Ignore,
    };
    if start >= len {
        Span::Bad
    } else {
        Span::Bytes(start, end)
    }
}

fn mime(file: &Path) -> &'static str {
    let ext = file
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "gz" => "application/gzip",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "woff2" => "font/woff2",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi::io::TempDir;

    fn site() -> (TempDir, Site) {
        let dir = TempDir::new(None).unwrap();
        let root = dir.path().join("site");
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::write(dir.path().join("secret.txt"), "secret").unwrap();
        std::fs::write(root.join("index.html"), "<html><head><title>x</title>").unwrap();
        std::fs::write(root.join("a/b c.bin"), "0123456789").unwrap();
        std::fs::write(root.join("a/x.wasm"), "w").unwrap();
        std::fs::write(root.join(".hidden"), "h").unwrap();
        std::fs::write(
            root.join("_headers"),
            "# note\n/*\n  X-All: yes\n/a/*.wasm\n  Cache-Control: immutable\n",
        )
        .unwrap();
        let site = Site::open(&root).unwrap();
        (dir, site)
    }

    #[test]
    fn serves_files_with_their_headers() {
        let (_dir, site) = site();
        let page = site.get("/", None);
        assert_eq!(page.status, 200);
        assert_eq!(page.header("x-all"), Some("yes"));
        let html = String::from_utf8(page.body).unwrap();
        assert!(html.contains("<head>\n<script src=\"/__native/boot.js\"></script><title>"));
        let wasm = site.get("/a/x.wasm", None);
        assert_eq!(wasm.header("content-type"), Some("application/wasm"));
        assert_eq!(wasm.header("cache-control"), Some("immutable"));
        assert_eq!(site.get("/a/b%20c.bin", None).body, b"0123456789");
    }

    #[test]
    fn nothing_outside_the_site_is_served() {
        let (dir, site) = site();
        for path in [
            "/../secret.txt",
            "/%2e%2e/secret.txt",
            "/a/..%2f..%2fsecret.txt",
            "/a/%2e%2e/%2e%2e/secret.txt",
            "/..%5csecret.txt",
            "/%00",
            "/%ff",
            "/C:/x",
            "/.hidden",
            "/_headers",
            "/a",
            "/missing.js",
        ] {
            assert_eq!(site.get(path, None).status, 404, "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join("secret.txt"),
                dir.path().join("site/link.txt"),
            )
            .unwrap();
            assert_eq!(site.get("/link.txt", None).status, 404);
        }
        let _ = dir;
    }

    #[test]
    fn ranges() {
        let (_dir, site) = site();
        let get = |r| site.get("/a/b%20c.bin", Some(r));
        let part = get("bytes=2-4");
        assert_eq!((part.status, part.body.as_slice()), (206, &b"234"[..]));
        assert_eq!(part.header("content-range"), Some("bytes 2-4/10"));
        assert_eq!(get("bytes=8-").body, b"89");
        assert_eq!(get("bytes=-3").body, b"789");
        assert_eq!(get("bytes=0-99999999999").body.len(), 10);
        assert_eq!(get("bytes=10-").status, 416);
        assert_eq!(get("bytes=-0").status, 416);
        for whole in ["bytes=5-2", "bytes=x-y", "lines=1-2", "bytes=1-2,4-5"] {
            assert_eq!(get(whole).status, 200, "{whole}");
        }
    }

    #[test]
    fn patterns() {
        assert!(matches("/", "/"));
        assert!(!matches("/", "/a"));
        assert!(matches("/*", "/a/b"));
        assert!(matches("/e/*.*.js", "/e/a.b.js"));
        assert!(!matches("/e/*.*.js", "/e/a.css"));
    }
}
