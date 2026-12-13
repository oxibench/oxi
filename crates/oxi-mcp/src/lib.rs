//! MCP server for Oxibench.
//!
//! [`serve`] speaks newline-delimited JSON-RPC 2.0 (protocol versions
//! `2024-11-05` and `2025-03-26`) on any buffered reader and writer.
//! [`serve_stdio`] binds that loop to the process standard streams.
//!
//! The tool list is `oxi_probe`, `oxi_convert`, `oxi_run`, `oxi_explain`, and
//! every user-facing registry tool. Codecs are left off the list; conversions
//! go through `oxi_convert`. Results are JSON (paths, sizes, probe reports and
//! plans), never raw file bytes. Every path is checked against
//! [`McpConfig::allow_dirs`] before the engine reads or writes it.

/// The per-user model directory and `model_dir` injection, shared with the
/// CLI and the desktop app (`oxi::io::model_dir`).
pub use oxi::io::model_dir;
mod protocol;
mod sandbox;

use oxi::{OxiError, Result};
use serde_json::Value as Json;
use std::io::{BufRead, Write};
use std::path::PathBuf;

/// How large one JSON-RPC line may be. Tool arguments are paths and options, not file bytes.
const MAX_MESSAGE: usize = 8 * 1024 * 1024;

/// How many tools `tools/list` returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum McpMode {
    /// Five tools: probe, convert, search, run and explain.
    #[default]
    Compact,
    /// Every user-facing tool, optionally limited to [`McpConfig::families`].
    Full,
}

/// Limits and directories for one MCP server process.
#[derive(Debug, Clone)]
pub struct McpConfig {
    /// Directories the server may read and write. Empty refuses every path.
    pub allow_dirs: Vec<PathBuf>,
    /// Engine settings: limits, worker threads, memory budget, deterministic mode.
    pub engine_config: oxi::Config,
    /// When false, experimental tools fail with `E-TOOL-EXPERIMENTAL`.
    pub allow_experimental: bool,
    /// `tools/list` shape. Compact is the default.
    pub mode: McpMode,
    /// In [`McpMode::Full`], only tools from these families. Empty means all.
    pub families: Vec<String>,
    /// Directory every tool with a `model_dir` option (the `ml.*` tools,
    /// `pdf.ocr`) gets when the call names none: the same default as the CLI,
    /// [`model_dir::model_dir`]. It is the server's own setting, so it is not
    /// held to `allow_dirs`; a `model_dir` the client passes still is.
    pub model_dir: Option<PathBuf>,
}

/// Read newline-delimited JSON-RPC from `reader` and write responses to `writer`.
///
/// Returns when `reader` reaches EOF. One malformed line becomes a JSON-RPC
/// error response and the session continues.
pub fn serve<R: BufRead, W: Write>(config: McpConfig, mut reader: R, mut writer: W) -> Result<()> {
    let server = protocol::Server::new(config)?;
    loop {
        match read_message(&mut reader).map_err(|err| OxiError::io("reading MCP message", err))? {
            Incoming::Eof => return Ok(()),
            Incoming::Reject => write_msg(&mut writer, &protocol::parse_error())?,
            Incoming::Line(line) => {
                let trimmed = line.trim().trim_start_matches('\u{feff}').trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Some(response) = server.handle_line(trimmed) {
                    write_msg(&mut writer, &response)?;
                }
            }
        }
    }
}

/// Serve on standard input and standard output.
pub fn serve_stdio(config: McpConfig) -> Result<()> {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    serve(config, stdin.lock(), stdout.lock())
}

enum Incoming {
    Eof,
    Line(String),
    Reject,
}

fn read_message(reader: &mut impl BufRead) -> std::io::Result<Incoming> {
    let mut out = Vec::new();
    let mut over = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if out.is_empty() {
                return Ok(if over {
                    Incoming::Reject
                } else {
                    Incoming::Eof
                });
            }
            break;
        }
        let split = available.iter().position(|byte| *byte == b'\n');
        let take = split.map_or(available.len(), |index| index + 1);
        if !over && out.len().saturating_add(take) > MAX_MESSAGE {
            over = true;
            out.clear();
        }
        if !over {
            out.extend_from_slice(&available[..take]);
        }
        reader.consume(take);
        if split.is_some() {
            break;
        }
    }
    if over {
        return Ok(Incoming::Reject);
    }
    match String::from_utf8(out) {
        Ok(text) => Ok(Incoming::Line(text)),
        Err(_) => Ok(Incoming::Reject),
    }
}

fn write_msg(writer: &mut impl Write, message: &Json) -> Result<()> {
    serde_json::to_writer(&mut *writer, message)
        .map_err(|err| OxiError::io("writing MCP message", std::io::Error::other(err)))?;
    writer
        .write_all(b"\n")
        .map_err(|err| OxiError::io("writing MCP message", err))?;
    writer
        .flush()
        .map_err(|err| OxiError::io("writing MCP message", err))?;
    Ok(())
}

#[cfg(test)]
mod tests;
