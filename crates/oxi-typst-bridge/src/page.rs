//! Page settings a caller may set over a document's own when it is laid out.
//! `auto` leaves what the document says.

use oxi_core::ir::{Align, Block, Doc, Field, Inline, PageSetup, ParaStyle};
use oxi_core::{Ctx, ToolOptions};
use std::borrow::Cow;

/// Options of `office.encode.pdf`.
#[derive(ToolOptions, Debug, Clone)]
pub struct PdfPageOpts {
    /// Paper size; auto keeps the document's
    #[opt(default = "auto", choices = ["auto", "a3", "a4", "a5", "letter", "legal", "tabloid"])]
    pub paper: String,
    /// Page orientation; auto keeps the document's
    #[opt(default = "auto", choices = ["auto", "portrait", "landscape"])]
    pub orientation: String,
    /// Page margins; auto keeps the document's
    #[opt(default = "auto", choices = ["auto", "none", "narrow", "normal", "wide"])]
    pub margins: String,
    /// Size in points of text the document gives no size; 0 keeps the usual size
    #[opt(default = 0, range = 0..=48)]
    pub text_size: u32,
    /// Add "page / pages" at the foot of each page, unless the document has its own footer
    pub page_numbers: bool,
}

impl Default for PdfPageOpts {
    fn default() -> Self {
        let auto = || "auto".to_string();
        Self {
            paper: auto(),
            orientation: auto(),
            margins: auto(),
            text_size: 0,
            page_numbers: false,
        }
    }
}

fn paper_points(name: &str) -> Option<(f32, f32)> {
    Some(match name {
        "a3" => (841.89, 1190.55),
        "a4" => (595.28, 841.89),
        "a5" => (419.53, 595.28),
        "letter" => (612.0, 792.0),
        "legal" => (612.0, 1008.0),
        "tabloid" => (792.0, 1224.0),
        _ => return None,
    })
}

fn margin_points(name: &str) -> Option<f32> {
    Some(match name {
        "none" => 0.0,
        "narrow" => 18.0,
        "normal" => 54.0,
        "wide" => 72.0,
        _ => return None,
    })
}

impl PdfPageOpts {
    fn changes_page(&self) -> bool {
        self.paper != "auto" || self.orientation != "auto" || self.margins != "auto"
    }

    fn page(&self, p: &mut PageSetup) {
        let wide = p.width > p.height;
        if let Some((w, h)) = paper_points(&self.paper) {
            (p.width, p.height) = if wide { (h, w) } else { (w, h) };
        }
        let want_wide = match self.orientation.as_str() {
            "portrait" => false,
            "landscape" => true,
            _ => p.width > p.height,
        };
        if want_wide != (p.width > p.height) {
            (p.width, p.height) = (p.height, p.width);
        }
        if let Some(m) = margin_points(&self.margins) {
            // Already laid out with these margins (a centred spreadsheet keeps
            // its wider sides).
            let same = (p.margin_top - m).abs() < 0.01 && (p.margin_bottom - m).abs() < 0.01;
            if !same {
                p.margin_top = m;
                p.margin_right = m;
                p.margin_bottom = m;
                p.margin_left = m;
            }
        }
    }

    /// `doc` with these settings; the document itself when there are none.
    pub(crate) fn apply<'a>(&self, ctx: &Ctx, doc: &'a Doc) -> oxi_core::Result<Cow<'a, Doc>> {
        let numbers = self.page_numbers && doc.footer.is_empty();
        if !self.changes_page() && !numbers {
            return Ok(Cow::Borrowed(doc));
        }
        ctx.check_cancelled()?;
        let mut doc = doc.clone();
        if self.changes_page() {
            self.page(&mut doc.page);
            for block in &mut doc.blocks {
                if let Block::Para { style, .. } = block
                    && let Some(p) = style.section_start.as_mut()
                {
                    self.page(p);
                }
            }
        }
        if numbers {
            doc.footer = vec![Block::Para {
                style: ParaStyle {
                    align: Align::Center,
                    ..ParaStyle::default()
                },
                inlines: vec![
                    Inline::Field(Field::PageNumber),
                    Inline::plain(" / "),
                    Inline::Field(Field::PageCount),
                ],
            }];
        }
        Ok(Cow::Owned(doc))
    }
}
