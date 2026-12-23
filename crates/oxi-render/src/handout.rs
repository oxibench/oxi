//! Slides laid out on paper before they are written as PDF: a choice of
//! slides, several to a sheet, or one to a sheet with its speaker notes.

use crate::text::wrap;
use oxi_core::ir::{Color, FontSpec, Page, Paint, PathSeg, Stroke, Transform, VecItem, Vector};
use oxi_core::{Ctx, OxiError, Result};

/// Margin around the paper and gap between slides, in points.
const MARGIN: f32 = 36.0;
const GAP: f32 = 18.0;
const NOTE_PT: f32 = 11.0;
const NOTE_LINE: f32 = 15.0;
/// Most characters of one slide's notes that are laid out.
const MAX_NOTE_CHARS: usize = 100_000;

pub(crate) struct Layout {
    pub per_page: usize,
    pub notes: bool,
    /// Portrait width and height of the paper, when one was asked for.
    pub paper: Option<(f32, f32)>,
}

impl Layout {
    /// Whether the slides go out as they are, one page each.
    pub(crate) fn is_plain(&self) -> bool {
        self.per_page <= 1 && !self.notes && self.paper.is_none()
    }
}

/// `slide` scaled into the box at `(x, y)` of size `w` by `h`, centred, with a
/// thin frame when `frame` is set.
fn place(slide: &Vector, x: f32, y: f32, w: f32, h: f32, frame: bool) -> Vec<VecItem> {
    let sw = slide.width.max(1.0);
    let sh = slide.height.max(1.0);
    let k = (w / sw).min(h / sh);
    let (dw, dh) = (sw * k, sh * k);
    let (dx, dy) = (x + (w - dw) / 2.0, y + (h - dh) / 2.0);
    let mut out = vec![VecItem::Group {
        items: slide.items.clone(),
        transform: Transform::translate(dx, dy).then(Transform::scale(k, k)),
        opacity: 1.0,
        clip: Some((0.0, 0.0, sw, sh)),
    }];
    if frame {
        out.push(VecItem::Path {
            segs: vec![
                PathSeg::MoveTo(dx, dy),
                PathSeg::LineTo(dx + dw, dy),
                PathSeg::LineTo(dx + dw, dy + dh),
                PathSeg::LineTo(dx, dy + dh),
                PathSeg::Close,
            ],
            fill: None,
            stroke: Some(Stroke {
                paint: Paint::Solid(Color::rgba8(0x99, 0x99, 0x99, 255)),
                width: 0.75,
                dash: Vec::new(),
            }),
            transform: Transform::IDENTITY,
        });
    }
    out
}

fn note_line(text: String, y: f32, font: &FontSpec) -> VecItem {
    VecItem::Text {
        text,
        x: MARGIN,
        y,
        font: font.clone(),
        fill: Paint::Solid(Color::BLACK),
        transform: Transform::IDENTITY,
    }
}

fn sheet(width: f32, height: f32, items: Vec<VecItem>) -> Page {
    Page {
        content: Vector {
            width,
            height,
            items,
        },
        notes: None,
    }
}

/// The pages of paper that hold `slides` (already chosen) in this layout.
pub(crate) fn lay_out(ctx: &Ctx, slides: &[&Page], layout: &Layout) -> Result<Vec<Page>> {
    let (pw, ph) = layout.paper.unwrap_or((595.28, 841.89));
    let mut out = Vec::new();
    let push = |out: &mut Vec<Page>, page: Page| -> Result<()> {
        out.push(page);
        ctx.limits.check_pages(out.len() as u64)
    };
    if layout.notes {
        let font = FontSpec {
            size: NOTE_PT,
            ..FontSpec::default()
        };
        let width = pw - 2.0 * MARGIN;
        let top_h = (ph - 2.0 * MARGIN) * 0.45;
        for slide in slides {
            ctx.check_cancelled()?;
            let mut items = place(&slide.content, MARGIN, MARGIN, width, top_h, true);
            let text: String = slide
                .notes
                .as_deref()
                .unwrap_or_default()
                .chars()
                .take(MAX_NOTE_CHARS)
                .collect();
            let mut y = MARGIN + top_h + GAP + NOTE_PT;
            if !text.trim().is_empty() {
                for line in wrap(&text, &font, width) {
                    // Notes that do not fit go on further pages.
                    if y > ph - MARGIN {
                        push(&mut out, sheet(pw, ph, std::mem::take(&mut items)))?;
                        y = MARGIN + NOTE_PT;
                    }
                    items.push(note_line(line.text, y, &font));
                    y += NOTE_LINE;
                }
            }
            push(&mut out, sheet(pw, ph, items))?;
        }
    } else if layout.per_page <= 1 {
        for slide in slides {
            ctx.check_cancelled()?;
            // The paper turns the way the slide is shaped.
            let wide = slide.content.width > slide.content.height;
            let (w, h) = if wide { (ph, pw) } else { (pw, ph) };
            let items = place(
                &slide.content,
                MARGIN,
                MARGIN,
                w - 2.0 * MARGIN,
                h - 2.0 * MARGIN,
                false,
            );
            push(&mut out, sheet(w, h, items))?;
        }
    } else {
        let (cols, rows, landscape) = match layout.per_page {
            2 => (1u16, 2u16, false),
            4 => (2, 2, true),
            6 => (2, 3, false),
            n => {
                return Err(OxiError::usage(
                    "E-RENDER-PER-PAGE",
                    format!("{n} slides to a page is not a layout; use 1, 2, 4 or 6"),
                ));
            }
        };
        let (w, h) = if landscape { (ph, pw) } else { (pw, ph) };
        let cw = (w - 2.0 * MARGIN - GAP * f32::from(cols - 1)) / f32::from(cols);
        let ch = (h - 2.0 * MARGIN - GAP * f32::from(rows - 1)) / f32::from(rows);
        for group in slides.chunks(layout.per_page) {
            ctx.check_cancelled()?;
            let mut items = Vec::new();
            let cells = (0..rows).flat_map(|r| (0..cols).map(move |c| (r, c)));
            for (slide, (r, c)) in group.iter().zip(cells) {
                let x = MARGIN + f32::from(c) * (cw + GAP);
                let y = MARGIN + f32::from(r) * (ch + GAP);
                items.extend(place(&slide.content, x, y, cw, ch, true));
            }
            push(&mut out, sheet(w, h, items))?;
        }
    }
    Ok(out)
}
