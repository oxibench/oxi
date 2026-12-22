//! What the page and the app say to each other (`docs/desktop.md`).
//! `shell` and `native` each answer their own commands and share only this file.

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value, json};

/// One call from the page.
#[derive(Debug, Clone, Default)]
pub struct Request {
    /// Command name, such as `engine.run`.
    pub cmd: String,
    /// Its arguments.
    pub args: Value,
    /// Raw bytes that came with it.
    pub body: Vec<u8>,
}

/// What goes back.
#[derive(Debug, Clone, PartialEq)]
pub enum Reply {
    /// Plain data.
    Json(Value),
    /// Raw bytes and what they are.
    Bytes {
        /// Names, sizes and types.
        meta: Value,
        /// The bytes.
        body: Vec<u8>,
    },
}

/// A failure in words a person can act on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    /// Stable code, `E-DESKTOP-…` or the engine's own.
    pub code: String,
    /// One plain sentence.
    pub message: String,
    /// What to do about it.
    pub hint: Option<String>,
    /// The engine's exit code for this class of error; 1 when there is none.
    pub exit_code: i32,
}

impl Error {
    /// A failure without a hint.
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            hint: None,
            exit_code: 1,
        }
    }

    /// Adds what to do about it.
    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    /// As the page receives it.
    pub fn to_json(&self) -> Value {
        json!({ "code": self.code, "message": self.message, "hint": self.hint, "exit_code": self.exit_code })
    }
}

impl From<oxi::OxiError> for Error {
    fn from(e: oxi::OxiError) -> Self {
        Self {
            code: e.code.clone(),
            message: e.message.clone(),
            hint: e.hint.clone(),
            exit_code: e.exit_code(),
        }
    }
}

/// The bridge's result.
pub type Result<T> = std::result::Result<T, Error>;

/// What `native` needs from `shell`. Calls run on worker threads, never on the window's thread.
pub trait Host: Send + Sync {
    /// The path behind a grant id, or `E-DESKTOP-NO-GRANT`.
    fn path(&self, id: &str) -> Result<PathBuf>;
    /// Make a grant (`{id, name, size, mtime, dir}`) for a file the app itself wrote or listed.
    fn grant(&self, path: PathBuf) -> Result<Value>;
    /// Send an `oxi:native` event to the page. `event` has a `type`.
    fn emit(&self, event: Value);
    /// The app's own data folder.
    fn data_dir(&self) -> PathBuf;
}

/// The host as the native side holds it.
pub type SharedHost = Arc<dyn Host>;
