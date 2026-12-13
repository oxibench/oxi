//! [`Ctx`]: everything a tool needs besides its inputs and options.

use crate::error::{OxiError, Result};
use crate::event::{Event, NullReporter, Reporter};
use crate::format::FormatId;
use crate::registry::Registry;
use crate::value::{Blob, IrKind, Kind, Value};
use bytes::Bytes;
use serde_json::{Map, Value as Json};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// Resource limits. On by default; override per run.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Limits {
    /// Largest input file in bytes. Default 2 GB.
    pub max_input_bytes: u64,
    /// Most decoded pixels per image, across frames. Default 268 million.
    pub max_pixels: u64,
    /// Most pages, sheets or slides per document. Default 10,000.
    pub max_pages: u64,
    /// Largest decompression ratio. Default 100.
    pub max_ratio: u64,
    /// Most decompressed bytes in total. Default 4 GB.
    pub max_decompressed_bytes: u64,
    /// Deepest XML or object nesting. Default 64.
    pub max_depth: u32,
    /// Most archive entries. Default 100,000.
    pub max_entries: u64,
    /// Wall time per file in milliseconds; 0 means none. Library default 60 s, CLI default none.
    pub timeout_ms: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_input_bytes: 2 << 30,
            max_pixels: 268_000_000,
            max_pages: 10_000,
            max_ratio: 100,
            max_decompressed_bytes: 4 << 30,
            max_depth: 64,
            max_entries: 100_000,
            timeout_ms: 60_000,
        }
    }
}

impl Limits {
    /// Fail with `E-LIMIT-INPUT` if an input of `len` bytes is too large.
    pub fn check_input(&self, len: u64) -> Result<()> {
        if len > self.max_input_bytes {
            return Err(OxiError::limit(
                "input",
                format!(
                    "input is {len} bytes; the limit is {}",
                    self.max_input_bytes
                ),
            ));
        }
        Ok(())
    }
    /// Fail with `E-LIMIT-PIXELS` if `width * height * frames` is too large. Call before allocating.
    pub fn check_pixels(&self, width: u32, height: u32, frames: u32) -> Result<()> {
        let n = u64::from(width)
            .saturating_mul(u64::from(height))
            .saturating_mul(u64::from(frames.max(1)));
        if n > self.max_pixels {
            return Err(OxiError::limit(
                "pixels",
                format!("image has {n} pixels; the limit is {}", self.max_pixels),
            ));
        }
        Ok(())
    }
    /// Fail with `E-LIMIT-PAGES` if a document has too many pages.
    pub fn check_pages(&self, pages: u64) -> Result<()> {
        if pages > self.max_pages {
            return Err(OxiError::limit(
                "pages",
                format!(
                    "document has {pages} pages; the limit is {}",
                    self.max_pages
                ),
            ));
        }
        Ok(())
    }
    /// Fail with `E-LIMIT-DEPTH` if nesting is too deep.
    pub fn check_depth(&self, depth: u32) -> Result<()> {
        if depth > self.max_depth {
            return Err(OxiError::limit(
                "depth",
                format!(
                    "nesting depth {depth} exceeds the limit of {}",
                    self.max_depth
                ),
            ));
        }
        Ok(())
    }
    /// Fail with `E-LIMIT-ENTRIES` if an archive has too many entries.
    pub fn check_entries(&self, entries: u64) -> Result<()> {
        if entries > self.max_entries {
            return Err(OxiError::limit(
                "entries",
                format!(
                    "archive has {entries} entries; the limit is {}",
                    self.max_entries
                ),
            ));
        }
        Ok(())
    }
    /// Fail with `E-LIMIT-DECOMPRESSED` or `E-LIMIT-RATIO` given the bytes produced
    /// so far and the compressed bytes they came from. Call while decompressing.
    pub fn check_decompressed(&self, produced: u64, compressed: u64) -> Result<()> {
        if produced > self.max_decompressed_bytes {
            return Err(OxiError::limit(
                "decompressed",
                format!(
                    "decompressed size exceeds the limit of {} bytes",
                    self.max_decompressed_bytes
                ),
            ));
        }
        // Small inputs get a floor so a tiny, legitimately dense file is not rejected.
        if produced > (1 << 20) && produced / compressed.max(1) > self.max_ratio {
            return Err(OxiError::limit(
                "ratio",
                format!(
                    "decompression ratio exceeds {}:1; this looks like a decompression bomb",
                    self.max_ratio
                ),
            ));
        }
        Ok(())
    }
}

/// Cooperative cancellation flag. Clones share the flag.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    /// A fresh, uncancelled token.
    pub fn new() -> Self {
        Self::default()
    }
    /// Request cancellation.
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
    /// Whether cancellation was requested.
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// Per-run context. Cheap to clone; shared across worker threads by reference.
#[derive(Clone)]
pub struct Ctx {
    /// Tools, probers and the detector.
    pub registry: Arc<Registry>,
    /// Resource limits.
    pub limits: Limits,
    /// Cancellation flag.
    pub cancel: CancelToken,
    /// Event sink.
    pub reporter: Arc<dyn Reporter>,
    /// Byte-identical output for identical input: fixed timestamps, ids and ordering.
    pub deterministic: bool,
    /// Current time, seconds since the Unix epoch. The shell sets it (the core never
    /// reads a clock). In deterministic mode it is `SOURCE_DATE_EPOCH` or 0.
    pub now_epoch: i64,
    /// Directory for temporary files. Empty when the shell has no file system (WASM).
    pub temp_dir: PathBuf,
    /// Password for encrypted inputs and outputs.
    pub password: Option<String>,
    /// Extra font directories, searched before bundled fonts.
    pub font_dirs: Vec<PathBuf>,
    /// Remove EXIF, author and document metadata from outputs.
    pub strip_metadata: bool,
    /// Nesting depth of `convert` calls (an archive inside an archive, a document
    /// embedded in a document). Checked against `limits.max_depth`.
    pub depth: u32,
    /// Bytes decompressed so far in this run, shared by every clone of the context.
    /// See [`Ctx::account_decompressed`].
    pub decompressed: Arc<std::sync::atomic::AtomicU64>,
    /// Unix permission bits for the inputs of the current tool call, in input
    /// order. The engine fills this when it reads files for `archive.create`.
    /// `None` means the source had no mode (memory, stdin, or a non-Unix host).
    /// Existing `Ctx::new` callers get an empty list, so tools keep their
    /// previous default mode.
    pub input_modes: Vec<Option<u32>>,
    /// Returns true when the per-file deadline has passed. Set by the shell.
    pub deadline: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
    /// Reads files a document refers to by a relative path (`![](img/a.png)`).
    /// Set by a shell that read the input from a file; `None` (the default) for
    /// stdin and in-memory inputs. Tools call [`Ctx::resource`], never this.
    pub resources: Option<Arc<dyn ResourceResolver>>,
}

/// Reads a document's local resources for a tool, on the shell's side.
///
/// The shell decides where `relative` points (normally the input file's
/// directory) and must refuse anything that leaves it. `relative` has already
/// passed [`normalize_resource_path`] when it arrives through [`Ctx::resource`].
pub trait ResourceResolver: Send + Sync {
    /// The bytes of `relative`, `Ok(None)` when there is no such file, or an
    /// error (`E-RESOURCE-*`, `E-LIMIT-*`) when it is refused.
    fn resolve(&self, relative: &str) -> Result<Option<Bytes>>;
}

/// Most percent-decoded bytes accepted in a resource reference.
const MAX_RESOURCE_REF: usize = 4096;

/// A document's reference to a local resource as a clean relative path of
/// `/`-separated segments, or `None` when it is not one.
///
/// The query and fragment are dropped and percent-escapes decoded first, then
/// the path is refused if it is absolute (`/a`, `\\host\share`), carries a
/// scheme or drive (`file:`, `http:`, `C:`), names a parent (`..`, also as
/// `%2e%2e`), or contains NUL or control characters. `.` and empty segments
/// are dropped. Backslashes count as separators.
pub fn normalize_resource_path(reference: &str) -> Option<String> {
    let raw = reference.trim();
    let raw = raw.split(['?', '#']).next().unwrap_or("");
    if raw.is_empty() || raw.len() > MAX_RESOURCE_REF || raw.starts_with("//") {
        return None;
    }
    let decoded = percent_decode(raw)?;
    if decoded.is_empty()
        || decoded.starts_with(['/', '\\'])
        || decoded.chars().any(|c| c.is_control() || c == ':')
    {
        return None;
    }
    let mut parts = Vec::new();
    for seg in decoded.split(['/', '\\']) {
        match seg {
            "" | "." => {}
            ".." => return None,
            s => parts.push(s),
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

/// Decode `%XX` escapes. `None` on a malformed escape or invalid UTF-8.
fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while let Some(&b) = bytes.get(i) {
        if b == b'%' {
            let hi = hex(*bytes.get(i + 1)?)?;
            let lo = hex(*bytes.get(i + 2)?)?;
            out.push(hi << 4 | lo);
            i += 3;
        } else {
            out.push(b);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

impl std::fmt::Debug for Ctx {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Ctx")
            .field("limits", &self.limits)
            .field("deterministic", &self.deterministic)
            .field("temp_dir", &self.temp_dir)
            .finish_non_exhaustive()
    }
}

impl Ctx {
    /// A context with default limits, no reporter and no deadline.
    pub fn new(registry: Arc<Registry>) -> Self {
        Self {
            registry,
            limits: Limits::default(),
            cancel: CancelToken::new(),
            reporter: Arc::new(NullReporter),
            deterministic: false,
            now_epoch: 0,
            temp_dir: PathBuf::new(),
            password: None,
            font_dirs: Vec::new(),
            strip_metadata: false,
            deadline: None,
            depth: 0,
            decompressed: Arc::new(std::sync::atomic::AtomicU64::new(0)),
            input_modes: Vec::new(),
            resources: None,
        }
    }

    /// Read a resource the document names by a relative path, such as an
    /// image in `![logo](img/logo.png)`.
    ///
    /// `Ok(None)` when there is no resolver (stdin and in-memory inputs, or the
    /// shell turned local resources off), the reference is not a clean relative
    /// path (see [`normalize_resource_path`]), or the file does not exist.
    /// `Err` when the shell refused it (outside the input's directory, too many
    /// or too large) or the bytes exceed `limits.max_input_bytes`
    /// (`E-LIMIT-INPUT`). Callers fall back to the alt text and warn.
    pub fn resource(&self, reference: &str) -> Result<Option<Bytes>> {
        let Some(resolver) = &self.resources else {
            return Ok(None);
        };
        let Some(path) = normalize_resource_path(reference) else {
            return Err(OxiError::usage(
                "E-RESOURCE-PATH",
                "only relative paths inside the input file's directory are read",
            ));
        };
        let Some(data) = resolver.resolve(&path)? else {
            return Ok(None);
        };
        self.limits.check_input(data.len() as u64)?;
        Ok(Some(data))
    }

    /// Count `produced` newly decompressed bytes against the run-wide budget and fail
    /// with `E-LIMIT-DECOMPRESSED` or `E-LIMIT-RATIO` when it is exceeded. `compressed`
    /// is the size of the whole input file. Unlike `Limits::check_decompressed`, the
    /// total spans every entry and every nested conversion of the run, so many small
    /// entries cannot add up past the limit.
    pub fn account_decompressed(&self, produced: u64, compressed: u64) -> Result<()> {
        let total = self
            .decompressed
            .fetch_add(produced, Ordering::Relaxed)
            .saturating_add(produced);
        self.limits.check_decompressed(total, compressed)
    }

    /// Fail with `E-CANCELLED` or `E-LIMIT-TIME` if the run should stop.
    /// Call once per page, frame or chunk.
    pub fn check_cancelled(&self) -> Result<()> {
        if self.cancel.is_cancelled() {
            return Err(OxiError::cancelled());
        }
        if self.deadline.as_ref().is_some_and(|expired| expired()) {
            return Err(
                OxiError::limit("time", "the per-file time limit was reached")
                    .with_hint("raise it with --timeout, or Limits::timeout_ms"),
            );
        }
        Ok(())
    }

    /// Emit an event.
    pub fn emit(&self, event: Event) {
        self.reporter.emit(event);
    }

    /// Report progress. `unit` is `page`, `frame`, `file`, `byte`, `row` or `entry`.
    pub fn progress(&self, done: u64, total: u64, unit: &str) {
        self.emit(Event::Progress {
            done,
            total,
            unit: unit.to_string(),
        });
    }

    /// Emit a warning with a stable `W-<FAMILY>-<REASON>` code. Never aborts the run.
    pub fn warn(&self, code: &str, message: impl Into<String>) {
        self.emit(Event::Warning {
            code: code.to_string(),
            message: message.into(),
            location: None,
        });
    }

    /// The format of a blob, detecting it when unknown. Fails with `E-DETECT-UNKNOWN`.
    pub fn format_of(&self, blob: &Blob) -> Result<FormatId> {
        if let Some(format) = blob.format {
            return Ok(format);
        }
        self.registry
            .detect(&blob.data, blob.name.as_deref())
            .map(|d| d.format)
            .ok_or_else(|| {
                OxiError::unsupported("E-DETECT-UNKNOWN", "could not recognise the file format")
                    .with_hint("run `oxi probe` on the file, or state the format explicitly")
            })
    }

    /// The kind of a value, detecting blob formats when unknown.
    pub fn kind_of(&self, value: &Value) -> Result<Kind> {
        match value {
            Value::Bytes(blob) => Ok(Kind::Format(self.format_of(blob)?)),
            other => other
                .kind()
                .ok_or_else(|| OxiError::internal("value has no kind")),
        }
    }

    /// Convert a value to another kind along the planner's cheapest route.
    /// This is how one family uses another family's codecs without importing it.
    pub fn convert(&self, value: Value, to: Kind) -> Result<Value> {
        self.convert_with(value, to, &Map::new())
    }

    /// Like [`convert`](Self::convert), offering `opts` to every step of the route.
    /// Each step takes the options it knows and ignores the rest.
    pub fn convert_with(&self, value: Value, to: Kind, opts: &Map<String, Json>) -> Result<Value> {
        if to == Kind::Any {
            return Ok(value);
        }
        let from = self.kind_of(&value)?;
        let mut value = match value {
            Value::Bytes(mut blob) if blob.format.is_none() => {
                if let Kind::Format(f) = from {
                    blob.format = Some(f);
                }
                Value::Bytes(blob)
            }
            other => other,
        };
        if from == to {
            return Ok(value);
        }
        self.limits.check_depth(self.depth.saturating_add(1))?;
        let inner = Ctx {
            depth: self.depth + 1,
            ..self.clone()
        };
        let route = crate::planner::plan(&self.registry, from, to)?;
        for id in &route.steps {
            self.check_cancelled()?;
            let tool = self.registry.get(id).ok_or_else(|| {
                OxiError::internal(format!("planned tool `{id}` is not registered"))
            })?;
            let resolved = tool.options().resolve_lenient(opts)?;
            let mut out = tool.run(&inner, vec![value], &resolved)?;
            value = out.pop().filter(|_| out.is_empty()).ok_or_else(|| {
                OxiError::internal(format!("codec `{id}` must return exactly one value"))
            })?;
        }
        Ok(value)
    }

    /// Decode a value into the given IR.
    pub fn to_ir(&self, value: Value, ir: IrKind) -> Result<Value> {
        self.convert(value, Kind::Ir(ir))
    }

    /// Encode a value into the given format.
    pub fn to_format(&self, value: Value, format: FormatId) -> Result<Blob> {
        self.convert(value, Kind::Format(format))?.into_blob()
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod resource_tests {
    use super::*;

    #[test]
    fn clean_relative_paths_normalise() {
        assert_eq!(normalize_resource_path("img/a.png").unwrap(), "img/a.png");
        assert_eq!(
            normalize_resource_path("./img//a.png").unwrap(),
            "img/a.png"
        );
        assert_eq!(normalize_resource_path("img\\a.png").unwrap(), "img/a.png");
        assert_eq!(
            normalize_resource_path("my%20logo.png?v=2#x").unwrap(),
            "my logo.png"
        );
    }

    #[test]
    fn hostile_references_are_refused() {
        for bad in [
            "",
            "../a.png",
            "img/../../a.png",
            "%2e%2e/a.png",
            "%2E%2E%2Fsecret",
            "..%5csecret",
            "/etc/passwd",
            "\\\\server\\share\\a.png",
            "//host/a.png",
            "C:\\Windows\\a.png",
            "c:/a.png",
            "file:///etc/passwd",
            "file:a.png",
            "http://example.com/a.png",
            "a\0.png",
            "a%00.png",
            "%zz.png",
            ".",
            "./",
        ] {
            assert!(
                normalize_resource_path(bad).is_none(),
                "{bad:?} was accepted"
            );
        }
    }

    struct Fixed(Vec<u8>);
    impl ResourceResolver for Fixed {
        fn resolve(&self, relative: &str) -> Result<Option<Bytes>> {
            assert!(!relative.contains(".."));
            Ok(Some(Bytes::from(self.0.clone())))
        }
    }

    #[test]
    fn resource_enforces_limits_and_defaults_to_none() {
        let reg = Arc::new(Registry::new());
        let mut ctx = Ctx::new(reg);
        assert!(ctx.resource("a.png").unwrap().is_none());
        ctx.resources = Some(Arc::new(Fixed(vec![0; 64])));
        assert_eq!(ctx.resource("a.png").unwrap().unwrap().len(), 64);
        assert_eq!(
            ctx.resource("../a.png").unwrap_err().code,
            "E-RESOURCE-PATH"
        );
        ctx.limits.max_input_bytes = 10;
        assert_eq!(ctx.resource("a.png").unwrap_err().code, "E-LIMIT-INPUT");
    }
}
