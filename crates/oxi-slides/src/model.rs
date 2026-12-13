//! What the decoders report besides the drawn pages: the text structure of each
//! slide, used by the text, notes, outline and stats tools.

use oxi_core::ir::Pages;

/// One paragraph of slide text.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct OutPara {
    /// Outline level, 0 for top level.
    pub level: u32,
    pub text: String,
    /// Whether the paragraph shows a bullet or number.
    pub bullet: bool,
}

/// Role of a text frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BlockKind {
    /// Title or centred-title placeholder.
    Title,
    /// Body, subtitle or content placeholder.
    Body,
    /// Any other text box or shape.
    Other,
    /// A table, one paragraph per row with cells separated by tabs.
    Table,
}

/// The text of one frame.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TextBlock {
    pub kind: BlockKind,
    pub paras: Vec<OutPara>,
}

/// Structure of one slide.
#[derive(Debug, Clone, Default)]
pub(crate) struct SlideInfo {
    pub blocks: Vec<TextBlock>,
    pub notes: Option<String>,
    pub images: usize,
    pub tables: usize,
    pub charts: usize,
    /// SmartArt, OLE and other embedded objects.
    pub objects: usize,
    pub shapes: usize,
    pub hidden: bool,
}

impl SlideInfo {
    /// Text of the first title frame.
    pub fn title(&self) -> Option<String> {
        self.blocks
            .iter()
            .find(|b| b.kind == BlockKind::Title)
            .map(|b| {
                b.paras
                    .iter()
                    .map(|p| p.text.trim())
                    .filter(|t| !t.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .filter(|t| !t.is_empty())
    }
}

/// A decoded deck.
#[derive(Debug, Clone)]
pub(crate) struct Decoded {
    pub pages: Pages,
    pub slides: Vec<SlideInfo>,
}

/// One embedded media file.
#[derive(Debug, Clone)]
pub(crate) struct Media {
    /// 1-based slide that first uses it.
    pub slide: usize,
    /// Part name inside the package.
    pub part: String,
    pub data: Vec<u8>,
}
