//! Oxibench I/O: everything that touches the file system, for the shells.
//!
//! - [`read`]: inputs into [`oxi_core::Bytes`] from a path (memory-mapped when
//!   large), stdin or memory, with [`Limits::check_input`](oxi_core::Limits::check_input)
//!   enforced before reading.
//! - [`write`]: atomic writes (temp file, fsync, rename) that refuse to clobber.
//! - [`expand`]: input arguments: globs, `@list.txt` files and `-` for stdin.
//! - [`output`]: output paths, directories and templates such as `out/{stem}-p{page:03}.png`.
//! - [`temp`]: a scoped temporary directory removed on drop.
//! - [`system_fonts`]: the platform's font directories, passed to layout as a
//!   fallback for characters the bundled fonts cannot draw.
//! - [`model_dir`]: the per-user ML model directory and how `ml.*` tools get it.
//! - `models` (not on wasm32): list, verify, download (system curl) and delete
//!   the local ML weights.
//!
//! Format crates never use this crate; only the facade and shells do.

pub mod expand;
pub mod model_dir;
#[cfg(not(target_arch = "wasm32"))]
pub mod models;
pub mod output;
pub mod read;
pub mod system_fonts;
pub mod temp;
pub mod write;

pub use expand::{InputSpec, expand_inputs};
pub use output::{OutputSpec, TemplateVars, normalize_lexically};
pub use read::{MMAP_THRESHOLD, read_memory, read_path, read_reader, read_stdin};
pub use temp::TempDir;
pub use write::{WriteOptions, write_atomic, write_atomic_with};

use oxi_core::Registry;

/// Register this crate's tools, probers and detectors. `oxi-io` has none; the
/// function exists so every crate plugs in the same way.
pub fn register(_reg: &mut Registry) {}
