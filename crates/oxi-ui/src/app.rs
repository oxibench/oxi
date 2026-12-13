//! Launch the Dioxus workbench on the feature-selected platform.

/// Open the workbench window, or the web renderer on `wasm32`.
pub fn launch() {
    dioxus::launch(crate::components::app);
}
