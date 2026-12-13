//! Oxibench workbench.
//!
//! The desktop window and the web app are one Dioxus tree over [`oxi::Engine`].
//! Tool lists, option forms, the CLI preview and the recipe YAML all come from
//! the registry and from [`oxi::OptionSchema`]. This crate does not decode
//! formats itself.
//!
//! Without the `desktop` or `web` feature the library still builds: the view
//! model, forms, previews and the watch folder are plain Rust and covered by
//! `cargo test -p oxi-ui`.

pub mod cli_gen;
pub mod forms;
pub mod model;
#[cfg(not(target_arch = "wasm32"))]
pub mod models;
pub mod present;
pub mod preview;
pub mod routes;
pub mod save;
pub mod sound;
pub mod watch;

#[cfg(any(feature = "desktop", feature = "web"))]
pub mod app;
#[cfg(any(feature = "desktop", feature = "web"))]
pub mod components;

pub use cli_gen::{PipelineBuilder, cli_command, recipe_yaml};
pub use forms::{Field, FieldKind, form_from_schema, validate_values};
pub use model::{
    MemoryRun, ModelOffer, OpenFile, OutputArtifact, ReadableResult, RunUpdate, Shortcut,
    Workbench, actions_for, field_owns_key, inspect_bytes, inspect_path, pipeline_uses_every_file,
    progress_ignore, readable_result, run_batch, run_batch_live, run_memory, run_memory_live,
    shortcut_for, spawn_memory_run, subtitle_artifacts, view_of,
};
pub use present::{
    NoticeLevel, badge_class, badge_code, default_batch_dir, document_facts, format_bytes,
    human_flag, option_label, option_label_for, progress_percent, security_pill, size_change,
    tool_label,
};
pub use preview::Preview;
pub use routes::{Focus, Landing, apply_landing, parse_route, resolve_tool, vision_landings};
pub use save::reveal_args;
#[cfg(not(target_arch = "wasm32"))]
pub use save::write_bytes_atomic;
pub use sound::{Sound, sound_js};
pub use watch::{POLL_EVERY, WatchFolder, WatchSession};

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests;

#[cfg(all(test, not(target_arch = "wasm32")))]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod models_tests;
