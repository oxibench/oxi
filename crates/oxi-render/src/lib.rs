//! Oxibench: Shared rasterizer, text shaping, bundled fonts and font substitution.

use oxi_core::Registry;

/// Register this crate's tools, probers and detectors.
pub fn register(_reg: &mut Registry) {}

/// Bundled fonts and name-based substitution. Other crates may rely on this API.
pub mod fonts {
    /// One bundled font face.
    #[derive(Debug, Clone, Copy)]
    pub struct FontFile {
        /// Family name, such as `Liberation Sans`.
        pub family: &'static str,
        /// Whether the face is bold.
        pub bold: bool,
        /// Whether the face is italic.
        pub italic: bool,
        /// The TTF or OTF bytes.
        pub data: &'static [u8],
    }

    /// Every bundled face.
    pub fn bundled() -> &'static [FontFile] {
        &[]
    }

    /// The bundled family that stands in for `requested` (`Calibri` gives `Carlito`).
    /// `None` when `requested` is itself bundled or has no metric-compatible substitute.
    pub fn substitute(_requested: &str) -> Option<&'static str> {
        None
    }
}
