//! Oxibench facade: the Rust API and the one entry point every shell uses.
//!
//! [`registry`] builds the registry from every enabled family feature.
//! The job runner (`Engine`) lives in [`engine`].

pub use oxi_core as core;
pub use oxi_core::*;
pub use oxi_io as io;

use std::sync::Arc;

pub mod engine;
pub mod shell;
pub use engine::{
    Config, Engine, Failure, Input, InspectRecord, Job, Output, OutputRecord, Planned, RunSummary,
};

/// Build a registry holding every tool, prober and detector compiled into this build.
pub fn registry() -> Arc<Registry> {
    let mut reg = Registry::new();
    oxi_detect::register(&mut reg);
    oxi_render::register(&mut reg);
    #[cfg(feature = "pdf")]
    oxi_pdf::register(&mut reg);
    #[cfg(feature = "image")]
    oxi_image::register(&mut reg);
    #[cfg(feature = "office")]
    {
        oxi_office::register(&mut reg);
        oxi_typst_bridge::register(&mut reg);
    }
    #[cfg(feature = "slides")]
    oxi_slides::register(&mut reg);
    #[cfg(feature = "sheet")]
    oxi_sheet::register(&mut reg);
    #[cfg(feature = "archive")]
    oxi_archive::register(&mut reg);
    #[cfg(feature = "data")]
    oxi_data::register(&mut reg);
    #[cfg(feature = "font")]
    oxi_font::register(&mut reg);
    #[cfg(feature = "crypto")]
    oxi_crypto::register(&mut reg);
    #[cfg(feature = "text")]
    oxi_text::register(&mut reg);
    #[cfg(feature = "audio")]
    oxi_audio::register(&mut reg);
    #[cfg(feature = "video")]
    oxi_video::register(&mut reg);
    #[cfg(feature = "ml")]
    oxi_ml::register(&mut reg);
    #[cfg(feature = "apple")]
    oxi_apple::register(&mut reg);
    Arc::new(reg)
}
