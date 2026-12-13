//! Output: NDJSON events, human progress on stderr, and error rendering with
//! miette in the spec's format:
//!
//! ```text
//! error[E-PDF-ENCRYPTED]: the document is encrypted
//!   hint: pass --password, or set OXI_PASSWORD
//! ```

use oxi::{Event, OxiError, Reporter};
use std::fmt;
use std::io::{IsTerminal, Write};

/// How the run talks to the user.
#[derive(Debug, Clone, Copy)]
pub struct Style {
    /// NDJSON on stdout, no human text.
    pub json: bool,
    /// Only errors.
    pub quiet: bool,
    /// 0 normal, 1 `-v`, 2 `-vv`.
    pub verbose: u8,
}

/// Print one NDJSON line to stdout.
pub fn ndjson_line(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// A JSON line that is not an [`Event`]: `result`, `plan` or `explain`.
pub fn extra_line(event: &str, mut body: serde_json::Map<String, serde_json::Value>) {
    let mut obj = serde_json::Map::new();
    obj.insert("schema_version".into(), oxi::SCHEMA_VERSION.into());
    obj.insert("event".into(), event.into());
    obj.append(&mut body);
    ndjson_line(&serde_json::Value::Object(obj).to_string());
}

/// Reporter for `--json`: every event as one line on stdout.
pub struct JsonReporter;

impl Reporter for JsonReporter {
    fn emit(&self, event: Event) {
        ndjson_line(&event.to_ndjson());
    }
}

/// Reporter for humans: stderr, filtered by verbosity.
pub struct HumanReporter {
    pub style: Style,
}

fn human_size(n: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = n as f64;
    let mut u = 0;
    while v >= 1024.0 && u + 1 < UNITS.len() {
        v /= 1024.0;
        u += 1;
    }
    if u == 0 {
        format!("{n} B")
    } else {
        format!("{v:.1} {}", UNITS.get(u).copied().unwrap_or("B"))
    }
}

impl Reporter for HumanReporter {
    fn emit(&self, event: Event) {
        let s = self.style;
        let mut err = std::io::stderr().lock();
        let _ = match event {
            Event::Started { input, tool } if s.verbose >= 1 && !s.quiet => match tool {
                Some(t) => writeln!(err, "{input}: {t}"),
                None => writeln!(err, "{input}"),
            },
            Event::Progress { done, total, unit } if s.verbose >= 2 && !s.quiet => {
                if total > 0 {
                    writeln!(err, "  {done}/{total} {unit}")
                } else {
                    writeln!(err, "  {done} {unit}")
                }
            }
            Event::Warning { code, message, .. } if !s.quiet => {
                writeln!(err, "{}[{code}]: {message}", paint("warning", "33"))
            }
            Event::Output { path, size, .. } if !s.quiet && path != "-" => {
                writeln!(err, "wrote {path} ({})", human_size(size))
            }
            Event::Error {
                code,
                message,
                hint,
                location,
                exit_code,
            } => {
                let mut e = OxiError::new(kind_of(exit_code), code, message);
                e.hint = hint;
                e.location = location;
                drop(err);
                render(&e);
                Ok(())
            }
            Event::Finished {
                outputs,
                failed,
                elapsed_ms,
                ..
            } if s.verbose >= 1 && !s.quiet => writeln!(
                err,
                "done: {outputs} written, {failed} failed, {elapsed_ms} ms"
            ),
            _ => Ok(()),
        };
    }
}

fn kind_of(exit: i32) -> oxi::ErrorKind {
    use oxi::ErrorKind as K;
    match exit {
        2 => K::Usage,
        3 => K::Unsupported,
        4 => K::Corrupt,
        5 => K::Limit,
        6 => K::Password,
        7 => K::Partial,
        130 => K::Cancelled,
        _ => K::Internal,
    }
}

fn color_enabled() -> bool {
    std::env::var_os("NO_COLOR").is_none() && std::io::stderr().is_terminal()
}

fn paint(text: &str, code: &str) -> String {
    if color_enabled() {
        format!("\x1b[1;{code}m{text}\x1b[0m")
    } else {
        text.to_string()
    }
}

/// An [`OxiError`] as a miette diagnostic.
#[derive(Debug)]
struct Diag {
    code: String,
    message: String,
    hint: Option<String>,
    location: Option<String>,
}

impl fmt::Display for Diag {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Diag {}

impl miette::Diagnostic for Diag {
    fn code<'a>(&'a self) -> Option<Box<dyn fmt::Display + 'a>> {
        Some(Box::new(&self.code))
    }
    fn help<'a>(&'a self) -> Option<Box<dyn fmt::Display + 'a>> {
        self.hint
            .as_ref()
            .map(|h| Box::new(h) as Box<dyn fmt::Display>)
    }
    fn url<'a>(&'a self) -> Option<Box<dyn fmt::Display + 'a>> {
        self.location
            .as_ref()
            .map(|l| Box::new(l) as Box<dyn fmt::Display>)
    }
}

/// Renders diagnostics as `error[CODE]: message` plus `  hint:` and `  at:` lines.
struct OxiHandler;

impl miette::ReportHandler for OxiHandler {
    fn debug(&self, diag: &dyn miette::Diagnostic, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let code = diag
            .code()
            .map_or_else(|| "E-INTERNAL".to_string(), |c| c.to_string());
        write!(f, "{}[{code}]: {diag}", paint("error", "31"))?;
        if let Some(help) = diag.help() {
            write!(f, "\n  {}: {help}", paint("hint", "36"))?;
        }
        if let Some(at) = diag.url() {
            write!(f, "\n  at: {at}")?;
        }
        Ok(())
    }
}

/// Install the miette hook. Call once at startup.
pub fn install_hook() {
    let _ = miette::set_hook(Box::new(|_| Box::new(OxiHandler)));
}

fn location_text(e: &OxiError) -> Option<String> {
    let loc = e.location.as_ref()?;
    let mut parts = Vec::new();
    if let Some(file) = &loc.file
        && !e.message.contains(file.as_str())
    {
        parts.push(file.clone());
    }
    if let Some(p) = loc.page {
        parts.push(format!("page {p}"));
    }
    if let Some(o) = loc.offset {
        parts.push(format!("byte {o}"));
    }
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// Render an error on stderr for humans.
pub fn render(e: &OxiError) {
    let report = miette::Report::new(Diag {
        code: e.code.clone(),
        message: e.message.clone(),
        hint: e.hint.clone(),
        location: location_text(e),
    });
    let mut err = std::io::stderr().lock();
    let _ = writeln!(err, "{report:?}");
}

/// Report a job-level error in the active style.
pub fn report_error(e: &OxiError, json: bool) {
    if json {
        ndjson_line(&Event::from_error(e).to_ndjson());
    } else {
        render(e);
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn spec_format() {
        install_hook();
        let report = miette::Report::new(Diag {
            code: "E-PDF-ENCRYPTED".into(),
            message: "the document is encrypted".into(),
            hint: Some("pass --password, or set OXI_PASSWORD".into()),
            location: None,
        });
        assert_eq!(
            format!("{report:?}"),
            format!(
                "{}[E-PDF-ENCRYPTED]: the document is encrypted\n  {}: pass --password, or set OXI_PASSWORD",
                paint("error", "31"),
                paint("hint", "36"),
            )
        );
        assert_eq!(human_size(512), "512 B");
        assert_eq!(human_size(2048), "2.0 KB");
    }
}
