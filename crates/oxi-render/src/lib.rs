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

/// Text measurement and line breaking. Other crates may rely on this API.
pub mod text {
    use oxi_core::ir::FontSpec;

    /// One laid-out line.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Line {
        /// The text of the line, without the trailing break.
        pub text: String,
        /// Advance width in points.
        pub width: f32,
    }

    /// Advance width of `text` in points, after font substitution.
    pub fn measure(text: &str, font: &FontSpec) -> f32 {
        text.chars().count() as f32 * font.size * 0.5
    }

    /// Distance between baselines in points for single-spaced text.
    pub fn line_height(font: &FontSpec) -> f32 {
        font.size * 1.2
    }

    /// Break `text` into lines no wider than `max_width` points. Explicit `\n` always breaks.
    pub fn wrap(text: &str, font: &FontSpec, max_width: f32) -> Vec<Line> {
        let mut lines = Vec::new();
        for para in text.split('\n') {
            let mut current = String::new();
            for word in para.split_whitespace() {
                let candidate = if current.is_empty() {
                    word.to_string()
                } else {
                    format!("{current} {word}")
                };
                if !current.is_empty() && measure(&candidate, font) > max_width {
                    lines.push(Line {
                        width: measure(&current, font),
                        text: std::mem::take(&mut current),
                    });
                    current = word.to_string();
                } else {
                    current = candidate;
                }
            }
            lines.push(Line {
                width: measure(&current, font),
                text: current,
            });
        }
        lines
    }
}
