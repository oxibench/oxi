//! Errors with stable codes.
//!
//! Codes are `E-<FAMILY>-<REASON>` and never change meaning once released.
//! Every error says what happened and, through `hint`, what to do next.

use std::fmt;

/// Result alias used across Oxibench.
pub type Result<T, E = OxiError> = std::result::Result<T, E>;

/// Error class. Decides the CLI exit code and the C ABI return code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    /// A bug in Oxibench. Exit code 1.
    Internal,
    /// Bad flags, options or recipe. Exit code 2.
    Usage,
    /// Unsupported format or no conversion route. Exit code 3.
    Unsupported,
    /// Corrupt or invalid input. Exit code 4.
    Corrupt,
    /// A resource limit was exceeded. Exit code 5.
    Limit,
    /// Password required or wrong. Exit code 6.
    Password,
    /// A batch finished with some files failed. Exit code 7.
    Partial,
    /// Cancelled by the caller. Exit code 130.
    Cancelled,
}

impl ErrorKind {
    /// Process exit code for this class.
    pub fn exit_code(self) -> i32 {
        match self {
            Self::Internal => 1,
            Self::Usage => 2,
            Self::Unsupported => 3,
            Self::Corrupt => 4,
            Self::Limit => 5,
            Self::Password => 6,
            Self::Partial => 7,
            Self::Cancelled => 130,
        }
    }
}

/// Where in the input an error happened.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Location {
    /// Input file or entry name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// 1-based page, sheet, slide or frame.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<u64>,
    /// Byte offset in the input.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<u64>,
}

/// The fields of an [`OxiError`]. Reached through `Deref`, so `err.code` works.
#[derive(Debug)]
pub struct ErrorData {
    /// Error class.
    pub kind: ErrorKind,
    /// Stable code such as `E-PDF-ENCRYPTED`.
    pub code: String,
    /// What happened.
    pub message: String,
    /// What to do next.
    pub hint: Option<String>,
    /// Where it happened.
    pub location: Option<Location>,
    /// Underlying cause.
    pub source: Option<Box<dyn std::error::Error + Send + Sync + 'static>>,
}

/// The one error type of Oxibench. One pointer wide, so `Result<T>` stays small.
#[derive(Debug)]
pub struct OxiError(Box<ErrorData>);

impl std::ops::Deref for OxiError {
    type Target = ErrorData;
    fn deref(&self) -> &ErrorData {
        &self.0
    }
}

impl std::ops::DerefMut for OxiError {
    fn deref_mut(&mut self) -> &mut ErrorData {
        &mut self.0
    }
}

impl OxiError {
    /// Build an error from a class, a stable code and a message.
    pub fn new(kind: ErrorKind, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self(Box::new(ErrorData {
            kind,
            code: code.into(),
            message: message.into(),
            hint: None,
            location: None,
            source: None,
        }))
    }
    /// Internal error (`E-INTERNAL`).
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Internal, "E-INTERNAL", message)
    }
    /// Usage error with the given code.
    pub fn usage(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Usage, code, message)
    }
    /// Unsupported format or feature.
    pub fn unsupported(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Unsupported, code, message)
    }
    /// Corrupt or invalid input.
    pub fn corrupt(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Corrupt, code, message)
    }
    /// Limit exceeded. `name` is the limit, giving code `E-LIMIT-<NAME>`.
    pub fn limit(name: &str, message: impl Into<String>) -> Self {
        Self::new(
            ErrorKind::Limit,
            format!("E-LIMIT-{}", name.to_ascii_uppercase()),
            message,
        )
        .with_hint("raise the limit with the matching --limit-* flag or Limits field")
    }
    /// Password required or wrong.
    pub fn password(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Password, code, message)
            .with_hint("pass --password, or set OXI_PASSWORD")
    }
    /// Run was cancelled.
    pub fn cancelled() -> Self {
        Self::new(ErrorKind::Cancelled, "E-CANCELLED", "the run was cancelled")
    }
    /// I/O failure, classified from the `std::io::Error`.
    pub fn io(context: impl fmt::Display, err: std::io::Error) -> Self {
        use std::io::ErrorKind as K;
        let (kind, code) = match err.kind() {
            K::NotFound => (ErrorKind::Usage, "E-IO-NOT-FOUND"),
            K::PermissionDenied => (ErrorKind::Usage, "E-IO-PERMISSION"),
            K::AlreadyExists => (ErrorKind::Usage, "E-IO-EXISTS"),
            K::UnexpectedEof => (ErrorKind::Corrupt, "E-IO-TRUNCATED"),
            _ => (ErrorKind::Internal, "E-IO"),
        };
        Self::new(kind, code, format!("{context}: {err}")).with_source(err)
    }
    /// Attach a hint.
    #[must_use]
    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }
    /// Attach a source error.
    #[must_use]
    pub fn with_source(mut self, source: impl std::error::Error + Send + Sync + 'static) -> Self {
        self.source = Some(Box::new(source));
        self
    }
    /// Attach a page number (1-based).
    #[must_use]
    pub fn at_page(mut self, page: u64) -> Self {
        self.location.get_or_insert_with(Location::default).page = Some(page);
        self
    }
    /// Attach a byte offset.
    #[must_use]
    pub fn at_offset(mut self, offset: u64) -> Self {
        self.location.get_or_insert_with(Location::default).offset = Some(offset);
        self
    }
    /// Attach a file name.
    #[must_use]
    pub fn in_file(mut self, file: impl Into<String>) -> Self {
        self.location.get_or_insert_with(Location::default).file = Some(file.into());
        self
    }
    /// Process exit code.
    pub fn exit_code(&self) -> i32 {
        self.kind.exit_code()
    }
}

impl fmt::Display for OxiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "error[{}]: {}", self.code, self.message)?;
        if let Some(hint) = &self.hint {
            write!(f, "\n  hint: {hint}")?;
        }
        Ok(())
    }
}

impl std::error::Error for OxiError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        self.source
            .as_deref()
            .map(|e| e as &(dyn std::error::Error + 'static))
    }
}

/// Extension to turn foreign errors into [`OxiError`] with a code.
pub trait ResultExt<T> {
    /// Map the error to a corrupt-input error with `code`.
    fn corrupt(self, code: &str) -> Result<T>;
    /// Map the error to an internal error with context.
    fn internal(self, context: &str) -> Result<T>;
}

impl<T, E: std::error::Error + Send + Sync + 'static> ResultExt<T> for std::result::Result<T, E> {
    fn corrupt(self, code: &str) -> Result<T> {
        self.map_err(|e| OxiError::corrupt(code, e.to_string()).with_source(e))
    }
    fn internal(self, context: &str) -> Result<T> {
        self.map_err(|e| OxiError::internal(format!("{context}: {e}")).with_source(e))
    }
}
