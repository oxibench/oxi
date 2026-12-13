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
pub mod preview;
pub mod routes;
pub mod watch;

#[cfg(any(feature = "desktop", feature = "web"))]
pub mod app;
#[cfg(any(feature = "desktop", feature = "web"))]
pub mod components;

pub use cli_gen::{PipelineBuilder, cli_command, recipe_yaml};
pub use forms::{Field, FieldKind, form_from_schema, validate_values};
pub use model::{
    Workbench, actions_for, inspect_bytes, inspect_path, run_batch, run_memory, view_of,
};
pub use preview::Preview;
pub use routes::{Focus, Landing, apply_landing, parse_route};
pub use watch::WatchFolder;

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests;
