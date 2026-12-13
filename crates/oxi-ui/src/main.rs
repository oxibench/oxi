//! Workbench process entry.
//!
//! A default `cargo run -p oxi-ui` prints how to turn a window or the web
//! build on. The engine calls live in the library and do not need this binary.

fn main() {
    #[cfg(feature = "desktop")]
    {
        oxi_ui::app::launch();
    }
    #[cfg(all(feature = "web", not(feature = "desktop"), target_arch = "wasm32"))]
    {
        oxi_ui::app::launch();
    }
    #[cfg(all(feature = "web", not(feature = "desktop"), not(target_arch = "wasm32")))]
    {
        eprintln!(
            "oxi-ui web builds target wasm32-unknown-unknown.\n\
             From crates/oxi-ui, with the Dioxus CLI: dx serve --platform web\n\
             Or: cargo build -p oxi-ui --features web --target wasm32-unknown-unknown"
        );
    }
    #[cfg(not(any(feature = "desktop", feature = "web")))]
    {
        println!(
            "Oxibench workbench (headless build).\n\
             Desktop: cargo run -p oxi-ui --features desktop\n\
             Web:     dx serve --platform web   (from crates/oxi-ui)\n\
             Tests:   cargo test -p oxi-ui"
        );
    }
}
