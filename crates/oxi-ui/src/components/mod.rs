//! Dioxus views for the workbench. Present only with the `desktop` or `web` feature.

#[cfg(not(target_arch = "wasm32"))]
mod models_view;
mod workbench;

pub(crate) use workbench::app;
