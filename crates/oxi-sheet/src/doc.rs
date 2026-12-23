//! `sheet.convert.table-doc`: lay a table out as a document, so the office
//! family can render `book.xlsx` to PDF, DOCX or HTML.

use crate::one_table;
use crate::print::add_headings;
use crate::printopts::{
    self, PrintOpts, add_page_numbers, margin_points, paper_points, pick_sheets, switch,
};
use crate::table::{CellRef, get, sheet_rows};
use crate::xlsx::column_chars;
use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Inline, PageSetup, ParaStyle, Sheet, Table,
    TableBorders, TextStyle,
};
use oxi_core::{
    Cost, Ctx, IrKind, Kind, OptionSchema, ProbeReport, Result, Role, Signature, Tool, ToolOptions,
    Value,
};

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

/// Widest unbreakable word of each column, in characters.
fn word_chars(sheet: &Sheet, sample: usize) -> Vec<usize> {
    let rows = sheet_rows(sheet).min(sample);
    let longest = |s: &str| {
        s.split_whitespace()
            .map(|w| w.chars().count())
            .max()
            .unwrap_or(0)
    };
    sheet
        .columns
        .iter()
        .map(|(name, col)| {
            (0..rows).fold(longest(name), |m, r| m.max(longest(&get(col, r).display())))
        })
        .collect()
}

fn widths_for(chars: &[usize], size: f32) -> Vec<f32> {
    chars
        .iter()
        .map(|c| (*c.min(&40)).max(3) as f32 * size * CHAR_EM + PAD)
        .collect()
}

/// Columns of one sheet as they fit `avail`: every column keeps its longest
/// word whole, and what room is left goes to the columns that wanted more.
fn share(natural: &[f32], least: &[f32], avail: f32) -> Vec<f32> {
    let want: f32 = natural.iter().sum();
    let min: f32 = least.iter().sum();
    if want <= avail {
        return natural.to_vec();
    }
    if min >= avail {
        return fit(least.to_vec(), avail);
    }
    let k = (avail - min) / (want - min).max(1.0);
    natural
        .iter()
        .zip(least)
        .map(|(n, l)| l + (n - l).max(0.0) * k)
        .collect()
}

/// Consecutive columns that fit one page width each.
fn bands(widths: &[f32], avail: f32) -> Vec<std::ops::Range<usize>> {
    let mut out = Vec::new();
    let (mut start, mut w) = (0usize, 0.0f32);
    for (i, cw) in widths.iter().enumerate() {
        if i > start && w + cw > avail + 0.5 {
            out.push(start..i);
            (start, w) = (i, 0.0);
        }
        w += cw;
    }
    out.push(start..widths.len());
    out
}

/// Text size and columns of one sheet on a page `avail` wide.
fn size_columns(sheet: &Sheet, opts: &PrintOpts, avail: f32, height: f32) -> (f32, Vec<f32>, bool) {
    let chars = column_chars(sheet, 500);
    let at = |size: f32| widths_for(&chars, size);
    match opts.scaling.as_str() {
        "actual" => (BODY_PT, at(BODY_PT), true),
        "percent" => {
            let size = BODY_PT * opts.scale as f32 / 100.0;
            (size, at(size), true)
        }
        mode => {
            let words = word_chars(sheet, 500);
            let natural: f32 = at(BODY_PT).iter().sum();
            let mut size = if natural > avail { SMALL_PT } else { BODY_PT };
            // Slightly smaller text reads better than rows wrapped to three lines.
            while size > 6.5 && at(size).iter().sum::<f32>() > avail {
                size -= 0.5;
            }
            while size > 5.0 && widths_for(&words, size).iter().sum::<f32>() > avail {
                size -= 0.5;
            }
            if mode == "fit-page" {
                // About one and a third line heights and the padding per row.
                let rows = (sheet_rows(sheet) + 3) as f32;
                while size > 2.0 && rows * (size * 1.35 + PAD) > height {
                    size -= 0.5;
                }
            }
            let widths = share(&at(size), &widths_for(&words, size), avail);
            (size, widths, false)
        }
    }
}

/// Convert a table to a document: each sheet becomes a heading and a table with
/// a header row. The page turns landscape when the widest sheet does not fit portrait.
pub(crate) fn table_to_doc(ctx: &Ctx, table: &Table, opts: &PrintOpts) -> Result<Doc> {
    let names: Vec<&str> = table.sheets.iter().map(|s| s.name.as_str()).collect();
    let picked = pick_sheets(opts.sheets.as_deref(), &names)?;
    let sheets: Vec<&Sheet> = table
        .sheets
        .iter()
        .enumerate()
        .filter(|(i, _)| picked.as_ref().is_none_or(|p| p.binary_search(i).is_ok()))
        .map(|(_, s)| s)
        .collect();
    let headings = switch(&opts.headings, false);
    let widest = sheets
        .iter()
        .map(|s| natural_widths(s, BODY_PT).iter().sum::<f32>())
        .fold(0.0f32, f32::max);
    let (w, h) = paper_points(&opts.paper).unwrap_or_else(|| {
        let d = PageSetup::default();
        (d.width, d.height)
    });
    let margin = margin_points(&opts.margins);
    let landscape = match opts.orientation.as_str() {
        "portrait" => false,
        "landscape" => true,
        _ => widest > w - 2.0 * margin.unwrap_or(72.0),
    };
    let side = margin.unwrap_or(if landscape { 36.0 } else { 72.0 });
    let (width, height) = if landscape { (h, w) } else { (w, h) };
    let page = PageSetup {
        width,
        height,
        margin_top: side,
        margin_right: side,
        margin_bottom: side,
        margin_left: side,
        columns: 1,
    };
    let number_w = if headings { 28.0 } else { 0.0 };
    let avail = (usable(&page) - number_w).max(72.0);
    let tall = (page.height - 2.0 * side).max(72.0);
    let mut blocks = Vec::new();
    let n = sheets.len() as u64;
    for (i, sheet) in sheets.iter().enumerate() {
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
        let (size, widths, split) = size_columns(sheet, opts, avail, tall);
        let style = TextStyle {
            size: Some(size),
            ..TextStyle::default()
        };
        let head_style = TextStyle {
            bold: true,
            ..style.clone()
        };
        let head_fill = Some(Color::rgba8(230, 230, 230, 255));
        let parts = if split {
            bands(&widths, avail)
        } else {
            std::iter::once(0..widths.len()).collect()
        };
        for (k, part) in parts.into_iter().enumerate() {
            if k > 0 {
                blocks.push(Block::PageBreak);
            }
            let columns = sheet.columns.get(part.clone()).unwrap_or_default();
            let mut rows = Vec::with_capacity(sheet_rows(sheet) + 1);
            rows.push(
                columns
                    .iter()
                    .map(|(name, _)| {
                        text_cell(name.clone(), head_style.clone(), Align::Left, head_fill)
                    })
                    .collect(),
            );
            for r in 0..sheet_rows(sheet) {
                rows.push(
                    columns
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
            let mut t = DocTable {
                widths: widths.get(part.clone()).unwrap_or_default().to_vec(),
                header_rows: usize::from(switch(&opts.repeat_header, true)),
                // No rules at all with gridlines off; else the renderer's grid.
                borders: (!switch(&opts.gridlines, true)).then(TableBorders::default),
                rows,
                ..DocTable::default()
            };
            if headings {
                let cols: Vec<u32> = part.map(|c| c as u32).collect();
                let body: Vec<u32> = (0..t.rows.len()).map(|r| r as u32).collect();
                add_headings(&mut t, &[], &body, &cols, size / 11.0, 0.0);
                if !switch(&opts.repeat_header, true) {
                    t.header_rows = 1;
                }
            }
            blocks.push(Block::Table(t));
        }
    }
    let mut doc = Doc {
        page,
        blocks,
        ..Doc::default()
    };
    if opts.page_numbers {
        add_page_numbers(&mut doc);
    }
    Ok(doc)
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
    fn options(&self) -> &'static OptionSchema {
        printopts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let table = one_table(inputs)?;
        // Called directly, a tool gets no options at all: that is the defaults.
        let opts = if opts.as_map().is_empty() {
            PrintOpts::default()
        } else {
            PrintOpts::from_options(opts)?
        };
        Ok(vec![table_to_doc(ctx, &table, &opts)?.into()])
    }
}
