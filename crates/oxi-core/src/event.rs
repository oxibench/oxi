//! The one event enum that feeds every shell.
//!
//! The CLI prints events as NDJSON, bindings deliver them to callbacks, and WASM
//! posts them to the UI. Each NDJSON line is an [`Envelope`]:
//!
//! ```json
//! {"schema_version":1,"event":"progress","done":3,"total":24,"unit":"page"}
//! ```

use crate::error::{Location, OxiError};

/// An event from a run. Fields are only ever added within a major version.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum Event {
    /// Work on one input started.
    Started {
        /// Input name or path.
        input: String,
        /// Tool about to run, if a single tool.
        #[serde(skip_serializing_if = "Option::is_none")]
        tool: Option<String>,
    },
    /// Progress inside the current step.
    Progress {
        /// Units finished.
        done: u64,
        /// Total units, 0 if unknown.
        total: u64,
        /// `page`, `frame`, `file`, `byte`, `row` or `entry`.
        unit: String,
    },
    /// A non-fatal problem, such as a substituted font. Never aborts a run.
    Warning {
        /// Stable code `W-<FAMILY>-<REASON>`.
        code: String,
        /// What happened.
        message: String,
        /// Where it happened.
        #[serde(skip_serializing_if = "Option::is_none")]
        location: Option<Location>,
    },
    /// A file was written.
    Output {
        /// Path written, or `-` for stdout.
        path: String,
        /// Format id of the output.
        #[serde(skip_serializing_if = "Option::is_none")]
        format: Option<String>,
        /// Size in bytes.
        size: u64,
    },
    /// One input failed. In a batch, the run continues with the next input.
    Error {
        /// Stable code `E-<FAMILY>-<REASON>`.
        code: String,
        /// What happened.
        message: String,
        /// What to do next.
        #[serde(skip_serializing_if = "Option::is_none")]
        hint: Option<String>,
        /// Where it happened.
        #[serde(skip_serializing_if = "Option::is_none")]
        location: Option<Location>,
        /// Exit code this error maps to.
        exit_code: i32,
    },
    /// The whole run ended.
    Finished {
        /// Whether every input succeeded.
        ok: bool,
        /// Files written.
        outputs: u64,
        /// Inputs that failed.
        failed: u64,
        /// Wall time in milliseconds.
        elapsed_ms: u64,
    },
}

impl Event {
    /// An `Error` event from an [`OxiError`].
    pub fn from_error(err: &OxiError) -> Self {
        Event::Error {
            code: err.code.clone(),
            message: err.message.clone(),
            hint: err.hint.clone(),
            location: err.location.clone(),
            exit_code: err.exit_code(),
        }
    }
    /// The NDJSON line for this event, without a trailing newline.
    pub fn to_ndjson(&self) -> String {
        serde_json::to_string(&Envelope {
            schema_version: crate::SCHEMA_VERSION,
            event: self.clone(),
        })
        .unwrap_or_else(|_| String::from("{}"))
    }
}

/// An event plus the schema version, as written on the wire.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Envelope {
    /// Version of the event schema.
    pub schema_version: u32,
    /// The event.
    #[serde(flatten)]
    pub event: Event,
}

/// Receives events. Implementations must be cheap and must not block for long.
pub trait Reporter: Send + Sync {
    /// Handle one event.
    fn emit(&self, event: Event);
}

/// A reporter that drops every event.
#[derive(Debug, Default, Clone, Copy)]
pub struct NullReporter;

impl Reporter for NullReporter {
    fn emit(&self, _: Event) {}
}

impl<F: Fn(Event) + Send + Sync> Reporter for F {
    fn emit(&self, event: Event) {
        self(event);
    }
}

/// A reporter that stores events, for tests and bindings.
#[derive(Debug, Default)]
pub struct CollectReporter(std::sync::Mutex<Vec<Event>>);

impl CollectReporter {
    /// Take the events collected so far.
    pub fn take(&self) -> Vec<Event> {
        self.0
            .lock()
            .map(|mut g| std::mem::take(&mut *g))
            .unwrap_or_default()
    }
}

impl Reporter for CollectReporter {
    fn emit(&self, event: Event) {
        if let Ok(mut g) = self.0.lock() {
            g.push(event);
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn ndjson_shape() {
        let line = Event::Progress {
            done: 3,
            total: 24,
            unit: "page".into(),
        }
        .to_ndjson();
        assert_eq!(
            line,
            r#"{"schema_version":1,"event":"progress","done":3,"total":24,"unit":"page"}"#
        );
        let back: Envelope = serde_json::from_str(&line).unwrap();
        assert_eq!(back.schema_version, 1);
    }
}
