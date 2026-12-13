//! Oxibench for WebAssembly: the `@oxibench/wasm` package.
//!
//! One crate, several modules: each `.wasm` is this crate built with a different
//! cargo feature set (`core`, `image`, `pdf`, ..., `all`). Every module exports
//! the same `Engine` class (see [`bindings`] on `wasm32`):
//!
//! - `new Engine(configJson?)`
//! - `info()`: module name, families, tool ids, formats read and written
//! - `tools()`: ids, summaries, signatures and option schemas
//! - `probe(bytes, name?)`: the probe report (`docs/engine-api.md`, section 6)
//! - `explain(jobJson, inputs?)`: the planned route, as lines
//! - `run(jobJson, inputs, onEvent?, cancelFlag?)`: outputs as `Uint8Array`s plus the run summary
//!
//! Errors are thrown as objects with `code`, `message`, `hint` and `exit_code`.
//! Inputs and outputs live in memory only; there is no file system.
//! The Web Worker, the message protocol and the page-side client are in `js/`.

pub mod shell;

#[cfg(target_arch = "wasm32")]
pub mod bindings;
