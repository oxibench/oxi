//! `sheet.convert.table-doc`: lay a table out as a document, so the office
//! family can render `book.xlsx` to PDF, DOCX or HTML.

use crate::one_table;
use crate::table::{CellRef, get, sheet_rows};
use crate::xlsx::column_chars;
use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Inline, PageSetup, ParaStyle, Sheet, Table, TextStyle,
};
use oxi_core::{Cost, Ctx, IrKind, Kind, ProbeReport, Result, Role, Signature, Tool, Value};

/// Average glyph advance as a fraction of the font size, for width estimates.
const CHAR_EM: f32 = 0.55;
/// Horizontal cell padding in points.
const PAD: f32 = 8.0;
const BODY_PT: f32 = 10.0;
const SMALL_PT: f32 = 8.0;

/// Natural column widths in points for a font size.
fn natural_widths(sheet: &Sheet, size: f32) -> Vec<f32> {
    column_chars(sheet, 500)
        .into_iter()
        .map(|c| (c.clamp(3, 40) as f32) * size * CHAR_EM + PAD)
        .collect()
}

fn portrait() -> PageSetup {
    PageSetup::default()
}

fn landscape() -> PageSetup {
    let p = PageSetup::default();
    PageSetup {
        width: p.height,
        height: p.width,
        margin_top: 36.0,
        margin_right: 36.0,
        margin_bottom: 36.0,
        margin_left: 36.0,
        columns: 1,
    }
}

fn usable(p: &PageSetup) -> f32 {
    p.width - p.margin_left - p.margin_right
}

fn text_cell(text: String, style: TextStyle, align: Align, fill: Option<Color>) -> Cell {
    Cell {
        blocks: vec![Block::Para {
            style: ParaStyle {
                align,
                ..ParaStyle::default()
            },
            inlines: vec![Inline::Text { text, style }],
        }],
        fill,
        align,
        ..Cell::default()
    }
}

/// Fit widths into `avail` points, scaling down but keeping a readable minimum.
fn fit(widths: Vec<f32>, avail: f32) -> Vec<f32> {
    let total: f32 = widths.iter().sum();
    if total <= avail || total <= 0.0 {
        return widths;
    }
    let scale = avail / total;
    widths.into_iter().map(|w| (w * scale).max(18.0)).collect()
}

/// Convert a table to a document: each sheet becomes a heading and a table with
/// a header row. The page turns landscape when the widest sheet does not fit portrait.
pub(crate) fn table_to_doc(ctx: &Ctx, table: &Table) -> Result<Doc> {
    let widest = table
        .sheets
        .iter()
        .map(|s| natural_widths(s, BODY_PT).iter().sum::<f32>())
        .fold(0.0f32, f32::max);
    let page = if widest > usable(&portrait()) {
        landscape()
    } else {
        portrait()
    };
    let avail = usable(&page);
    let mut blocks = Vec::new();
    let n = table.sheets.len() as u64;
    for (i, sheet) in table.sheets.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, n, "page");
        if i > 0 {
            blocks.push(Block::PageBreak);
        }
        blocks.push(Block::Heading {
            level: 1,
            inlines: vec![Inline::plain(sheet.name.clone())],
        });
        if sheet.columns.is_empty() {
            blocks.push(Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::plain("(empty sheet)")],
            });
            continue;
        }
        let natural: f32 = natural_widths(sheet, BODY_PT).iter().sum();
        let size = if natural > avail { SMALL_PT } else { BODY_PT };
        let widths = fit(natural_widths(sheet, size), avail);
        let style = TextStyle {
            size: Some(size),
            ..TextStyle::default()
        };
        let head_style = TextStyle {
            bold: true,
            ..style.clone()
        };
        let head_fill = Some(Color::rgba8(230, 230, 230, 255));
        let mut rows = Vec::with_capacity(sheet_rows(sheet) + 1);
        rows.push(
            sheet
                .columns
                .iter()
                .map(|(name, _)| {
                    text_cell(name.clone(), head_style.clone(), Align::Left, head_fill)
                })
                .collect(),
        );
        for r in 0..sheet_rows(sheet) {
            rows.push(
                sheet
                    .columns
                    .iter()
                    .map(|(_, col)| {
                        let v = get(col, r);
                        let align = match v {
                            CellRef::Int(_) | CellRef::Float(_) => Align::Right,
                            CellRef::Bool(_) => Align::Center,
                            _ => Align::Left,
                        };
                        text_cell(v.display(), style.clone(), align, None)
                    })
                    .collect(),
            );
            if r.is_multiple_of(10_000) {
                ctx.check_cancelled()?;
            }
        }
        blocks.push(Block::Table(DocTable {
            widths,
            header_rows: 1,
            rows,
            ..DocTable::default()
        }));
    }
    Ok(Doc {
        page,
        blocks,
        ..Doc::default()
    })
}

/// `sheet.convert.table-doc`
pub(crate) struct TableToDoc;
impl Tool for TableToDoc {
    fn id(&self) -> &'static str {
        "sheet.convert.table-doc"
    }
    fn summary(&self) -> &'static str {
        "Lay a table out as a document: a heading and a table per sheet"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Table),
            Kind::Ir(IrKind::Doc),
            Role::Convert,
        )
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Cell types become text.
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
        let table = one_table(inputs)?;
        Ok(vec![table_to_doc(ctx, &table)?.into()])
    }
}
