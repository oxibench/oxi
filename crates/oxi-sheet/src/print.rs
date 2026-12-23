//! `sheet.convert.xlsx-doc`: lay an XLSX workbook out as Excel prints it.
//!
//! The `Table` IR keeps values only, so printing reads the package again for
//! what a printout shows: number formats, fonts, fills, borders, alignment,
//! merged cells, column widths, hidden rows and columns, and each sheet's
//! print settings (print area, print titles, orientation, paper size,
//! scaling and fit to page, margins, centring, gridlines, page breaks, page
//! order, headers and footers). Hidden sheets are not printed.
//!
//! A caller may override the setup ([`PrintOpts`]): scaling, orientation,
//! paper, margins, sheets, gridlines, headings, the repeated header row and
//! page numbers. A sheet with no setup of its own is made readable: a wide one
//! turns landscape and is fitted to the width, down to half size.
//!
//! Rows keep Excel's heights (`<row ht>`, else the sheet's default row
//! height, grown to fit wrapped or larger text as Excel's auto-fit does) and
//! clip what does not fit; cells keep their vertical alignment (bottom by
//! default) and Excel's narrow padding.
//!
//! What the document model cannot express is approximated and reported:
//! rotated text prints horizontally (stacked text prints one character per
//! line). The document model holds one set of headers and footers (default,
//! first page, even pages) and document-wide page fields, so when sheets'
//! headers or footers differ (or name the sheet with `&A`), the first printed
//! sheet's serve every page and `W-SHEET-PRINT-HEADERS` says so; `&P` and `&N`
//! count the whole printout, as Excel does when it prints a whole workbook.

use crate::condfmt;
use crate::numfmt::{self, Shown, rgb};
use crate::printopts::{
    self, PrintOpts, add_page_numbers, margin_points, paper_points, pick_sheets, switch,
};
use crate::table::{ms_to_serial, parse_datetime};
use crate::xlsx::{MAX_COLS, MAX_ROWS, ooxml_unescape, parse_ref, read_workbook, resolve_target};
use crate::xml::{X, XmlReader, attr, local};
use crate::zipio::Package;
use crate::{cell_cap, check_cells, one_blob};
use oxi_core::format::XLSX;
use oxi_core::ir::{
    Align, Block, Border, BorderStyle, Cell, CellBorders, Color, Doc, DocTable, Field, Inline,
    Insets, PageSetup, ParaStyle, TableBorders, TextStyle, VAlign,
};
use oxi_core::{
    Cost, Ctx, IrKind, Kind, OptionSchema, OxiError, ProbeReport, Result, Role, Signature, Tool,
    ToolOptions, Value,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};

const PT_PER_INCH: f32 = 72.0;
/// Excel's default font size.
const DEFAULT_SIZE: f32 = 11.0;
/// Most bytes kept of one header or footer string (Excel allows 255
/// characters), so hostile strings stay cheap to lay out.
const HF_CAP: usize = 4096;
/// Points per indent level.
const INDENT_PT: f32 = 9.0;
/// Printed gridline.
const GRID: Border = Border {
    width: 0.25,
    color: None,
    style: BorderStyle::Solid,
};
/// Excel's default row height for Calibri 11.
const DEFAULT_ROW_PT: f32 = 15.0;
/// Excel allows 1,026 manual page breaks in each direction.
const MAX_BREAKS: usize = 1026;
/// Column definitions read per sheet; Excel needs at most one per column.
const MAX_COL_DEFS: usize = MAX_COLS as usize;
/// The thinnest row the page estimate assumes, in points, so a file cannot
/// shrink the estimate with near-zero row heights.
const MIN_EST_ROW_PT: f32 = 2.0;
/// Cell padding at 100 %, in points. Excel pads about 2 pt left and right;
/// the vertical values place a single line where Excel draws it, with the
/// text's descenders inside the bottom padding (the layout's line box runs
/// from cap height to baseline).
const PAD: Insets = Insets {
    top: 2.0,
    right: 2.0,
    bottom: 3.5,
    left: 2.0,
};

// ---------------------------------------------------------------- styles

#[derive(Debug, Clone, PartialEq)]
struct Font {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    size: f32,
    color: Option<Color>,
    name: Option<String>,
}

impl Default for Font {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            size: DEFAULT_SIZE,
            color: None,
            name: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
enum HAlign {
    #[default]
    General,
    Left,
    Center,
    Right,
    Fill,
    Justify,
    CenterContinuous,
    Distributed,
}

#[derive(Debug, Clone, Default)]
struct Xf {
    num_fmt: u32,
    font: usize,
    fill: usize,
    border: usize,
    h: HAlign,
    /// `None` is Excel's default, bottom.
    v: Option<VAlign>,
    wrap: bool,
    indent: u32,
    rotation: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Sides {
    left: Option<Border>,
    right: Option<Border>,
    top: Option<Border>,
    bottom: Option<Border>,
}

#[derive(Debug, Default)]
struct Styles {
    num_fmts: HashMap<u32, String>,
    fonts: Vec<Font>,
    fills: Vec<Option<Color>>,
    borders: Vec<Sides>,
    xfs: Vec<Xf>,
}

impl Styles {
    fn xf(&self, i: usize) -> Xf {
        self.xfs
            .get(i)
            .or_else(|| self.xfs.first())
            .cloned()
            .unwrap_or_default()
    }
    fn font(&self, i: usize) -> Font {
        self.fonts
            .get(i)
            .or_else(|| self.fonts.first())
            .cloned()
            .unwrap_or_default()
    }
    fn code(&self, id: u32) -> &str {
        self.num_fmts
            .get(&id)
            .map(String::as_str)
            .or_else(|| numfmt::builtin(id))
            .unwrap_or("General")
    }
    fn fill(&self, i: usize) -> Option<Color> {
        self.fills.get(i).copied().flatten()
    }
    fn sides(&self, i: usize) -> Sides {
        self.borders.get(i).copied().unwrap_or_default()
    }
    /// Whether a style shows anything on an empty cell.
    fn visible_empty(&self, i: usize) -> bool {
        let xf = self.xf(i);
        self.fill(xf.fill).is_some() || self.sides(xf.border) != Sides::default()
    }
}

/// Theme colours in Excel's index order: lt1, dk1, lt2, dk2, accent1-6, hlink, folHlink.
#[derive(Clone)]
struct Theme([u32; 12]);

impl Default for Theme {
    fn default() -> Self {
        Self([
            0xFFFFFF, 0x000000, 0xE7E6E6, 0x44546A, 0x4472C4, 0xED7D31, 0xA5A5A5, 0xFFC000,
            0x5B9BD5, 0x70AD47, 0x0563C1, 0x954F72,
        ])
    }
}

fn parse_theme(ctx: &Ctx, text: &str, what: &str) -> Result<Theme> {
    let mut theme = Theme::default();
    let names = [
        "lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5",
        "accent6", "hlink", "folHlink",
    ];
    let mut x = XmlReader::new(ctx, text, what);
    let mut cur: Option<usize> = None;
    let mut in_scheme = false;
    loop {
        match x.next()? {
            X::Start(e) | X::Empty(e) => {
                let name = local(&e);
                if name == b"clrScheme" {
                    in_scheme = true;
                } else if in_scheme
                    && let Some(i) = names.iter().position(|n| n.as_bytes() == name.as_slice())
                {
                    cur = Some(i);
                } else if let Some(i) = cur {
                    let val = match name.as_slice() {
                        b"srgbClr" => attr(&e, "val", what)?,
                        b"sysClr" => attr(&e, "lastClr", what)?,
                        _ => None,
                    };
                    if let Some(v) = val.and_then(|v| u32::from_str_radix(v.trim(), 16).ok())
                        && let Some(slot) = theme.0.get_mut(i)
                    {
                        *slot = v & 0xFF_FFFF;
                    }
                    cur = None;
                }
            }
            X::End => {}
            X::Eof => break,
            X::Text(_) => {}
        }
    }
    Ok(theme)
}

/// Apply an Excel tint (-1..1) to a colour through HSL lightness.
fn tint(c: u32, t: f64) -> u32 {
    if !t.is_finite() || t == 0.0 {
        return c;
    }
    let t = t.clamp(-1.0, 1.0);
    let (r, g, b) = (
        f64::from((c >> 16) & 0xFF) / 255.0,
        f64::from((c >> 8) & 0xFF) / 255.0,
        f64::from(c & 0xFF) / 255.0,
    );
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let mut l = (max + min) / 2.0;
    let d = max - min;
    let (h, s) = if d == 0.0 {
        (0.0, 0.0)
    } else {
        let s = if l > 0.5 {
            d / (2.0 - max - min)
        } else {
            d / (max + min)
        };
        let h = if max == r {
            (g - b) / d + if g < b { 6.0 } else { 0.0 }
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        (h / 6.0, s)
    };
    l = if t < 0.0 {
        l * (1.0 + t)
    } else {
        l * (1.0 - t) + t
    };
    let hue = |p: f64, q: f64, mut t: f64| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    let (r, g, b) = if s == 0.0 {
        (l, l, l)
    } else {
        let q = if l < 0.5 {
            l * (1.0 + s)
        } else {
            l + s - l * s
        };
        let p = 2.0 * l - q;
        (
            hue(p, q, h + 1.0 / 3.0),
            hue(p, q, h),
            hue(p, q, h - 1.0 / 3.0),
        )
    };
    let ch = |v: f64| ((v.clamp(0.0, 1.0) * 255.0).round() as u32) & 0xFF;
    (ch(r) << 16) | (ch(g) << 8) | ch(b)
}

struct Palette {
    theme: Theme,
    indexed: Vec<u32>,
}

impl Palette {
    /// A colour from a `<color>`-like element. `None` is automatic.
    fn color(&self, e: &quick_xml::events::BytesStart<'_>, what: &str) -> Result<Option<Color>> {
        if attr(e, "auto", what)?.is_some_and(|v| v == "1" || v == "true") {
            return Ok(None);
        }
        let t: f64 = attr(e, "tint", what)?
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(0.0);
        if let Some(v) = attr(e, "rgb", what)? {
            let v = v.trim();
            let hex = if v.len() == 8 {
                v.get(2..).unwrap_or(v)
            } else {
                v
            };
            if let Ok(n) = u32::from_str_radix(hex, 16) {
                return Ok(Some(rgb(tint(n & 0xFF_FFFF, t))));
            }
            return Ok(None);
        }
        if let Some(i) = attr(e, "theme", what)?.and_then(|v| v.trim().parse::<usize>().ok()) {
            return Ok(self.theme.0.get(i).map(|c| rgb(tint(*c, t))));
        }
        if let Some(i) = attr(e, "indexed", what)?.and_then(|v| v.trim().parse::<usize>().ok()) {
            let c = match i {
                64 => return Ok(None),
                65 => 0xFFFFFF,
                0..=7 => self.indexed.get(i).copied().unwrap_or(0),
                _ => match self.indexed.get(i) {
                    Some(c) => *c,
                    None => return Ok(None),
                },
            };
            return Ok(Some(rgb(tint(c, t))));
        }
        Ok(None)
    }
}

fn default_indexed() -> Vec<u32> {
    let mut v: Vec<u32> = numfmt::PALETTE.iter().take(8).copied().collect();
    v.extend_from_slice(&numfmt::PALETTE);
    v
}

/// The line style of an XLSX border `style` attribute.
fn xlsx_border_style(kind: &str) -> BorderStyle {
    match kind {
        "dashed" | "mediumDashed" => BorderStyle::Dashed,
        "dotted" | "hair" => BorderStyle::Dotted,
        "dashDot" | "dashDotDot" | "mediumDashDot" | "mediumDashDotDot" | "slantDashDot" => {
            BorderStyle::DashDot
        }
        "double" => BorderStyle::Double,
        _ => BorderStyle::Solid,
    }
}

fn border_width(style: &str) -> f32 {
    match style {
        "hair" => 0.25,
        "medium" | "mediumDashed" | "mediumDashDot" | "mediumDashDotDot" | "slantDashDot" => 1.0,
        "thick" | "double" => 1.5,
        "none" | "" => 0.0,
        _ => 0.5,
    }
}

fn parse_styles(ctx: &Ctx, text: &str, what: &str, theme: Theme) -> Result<Styles> {
    // Custom indexed palette first: colours elsewhere refer to it.
    let mut indexed = default_indexed();
    {
        let mut x = XmlReader::new(ctx, text, what);
        let mut custom = Vec::new();
        let mut in_indexed = false;
        loop {
            match x.next()? {
                X::Start(e) | X::Empty(e) => match local(&e).as_slice() {
                    b"indexedColors" => in_indexed = true,
                    b"rgbColor" if in_indexed => {
                        let v = attr(&e, "rgb", what)?.unwrap_or_default();
                        let hex = if v.len() == 8 {
                            v.get(2..).unwrap_or(&v)
                        } else {
                            &v
                        };
                        custom.push(u32::from_str_radix(hex, 16).unwrap_or(0) & 0xFF_FFFF);
                        if custom.len() > 256 {
                            break;
                        }
                    }
                    _ => {}
                },
                X::End => {
                    if in_indexed && x.depth() < 2 {
                        in_indexed = false;
                    }
                }
                X::Eof => break,
                X::Text(_) => {}
            }
        }
        if !custom.is_empty() {
            indexed = custom;
        }
    }
    let pal = Palette { theme, indexed };
    let mut st = Styles::default();
    let mut x = XmlReader::new(ctx, text, what);
    #[derive(PartialEq, Clone, Copy)]
    enum Sec {
        None,
        Fonts,
        Fills,
        Borders,
        CellXfs,
        Other,
    }
    let mut sec = Sec::None;
    let mut sec_depth = 0u32;
    let mut font: Option<Font> = None;
    let mut fill: Option<(String, Option<Color>, Option<Color>)> = None;
    let mut fill_child = "";
    // A gradient prints as the average of its stops: (sum of r, g, b, count), capped at 8 stops.
    let mut gradient: Option<(f32, f32, f32, u32)> = None;
    let mut border: Option<Sides> = None;
    let mut side: Option<(&'static str, f32, BorderStyle)> = None;
    let mut xf: Option<Xf> = None;
    let mut count = 0u64;
    loop {
        let ev = x.next()?;
        let (e, empty) = match ev {
            X::Start(e) => (e, false),
            X::Empty(e) => (e, true),
            X::End => {
                let d = x.depth();
                if sec != Sec::None && d < sec_depth {
                    sec = Sec::None;
                }
                match sec {
                    Sec::Fonts if d == sec_depth => {
                        if let Some(f) = font.take() {
                            st.fonts.push(f);
                        }
                    }
                    Sec::Fills if d == sec_depth => {
                        let c = match (fill.take(), gradient.take()) {
                            (_, Some((r, g, b, n))) if n > 0 => {
                                let k = n as f32;
                                Some(Color {
                                    r: r / k,
                                    g: g / k,
                                    b: b / k,
                                    a: 1.0,
                                })
                            }
                            (_, Some(_)) => None,
                            (Some((pattern, fg, bg)), None) => match pattern.as_str() {
                                "" | "none" => None,
                                "solid" => fg.or(bg).or(Some(Color::BLACK)),
                                p => pattern_ink(p).map(|ink| {
                                    // Patterned fills print as their overall tone: the pattern
                                    // colour over the background at the pattern's ink coverage.
                                    let f = fg.unwrap_or(Color::BLACK);
                                    let b = bg.unwrap_or(Color::WHITE);
                                    Color {
                                        r: f.r * ink + b.r * (1.0 - ink),
                                        g: f.g * ink + b.g * (1.0 - ink),
                                        b: f.b * ink + b.b * (1.0 - ink),
                                        a: 1.0,
                                    }
                                }),
                            },
                            (None, None) => None,
                        };
                        st.fills.push(c);
                    }
                    Sec::Fills => {
                        fill_child = "";
                    }
                    Sec::Borders if d == sec_depth => {
                        if let Some(b) = border.take() {
                            st.borders.push(b);
                        }
                    }
                    Sec::Borders => {
                        side = None;
                    }
                    Sec::CellXfs if d == sec_depth => {
                        if let Some(v) = xf.take() {
                            st.xfs.push(v);
                        }
                    }
                    _ => {}
                }
                continue;
            }
            X::Eof => break,
            X::Text(_) => continue,
        };
        let name = local(&e);
        let d = x.depth();
        if sec == Sec::None {
            sec = match name.as_slice() {
                b"fonts" => Sec::Fonts,
                b"fills" => Sec::Fills,
                b"borders" => Sec::Borders,
                b"cellXfs" => Sec::CellXfs,
                b"numFmt" => {
                    if let (Some(id), Some(code)) =
                        (attr(&e, "numFmtId", what)?, attr(&e, "formatCode", what)?)
                        && let Ok(id) = id.trim().parse::<u32>()
                    {
                        // Excel caps format codes at 255 characters; a longer
                        // one cannot come from Excel and prints as General.
                        let code = if code.chars().take(numfmt::MAX_CODE_CHARS + 1).count()
                            > numfmt::MAX_CODE_CHARS
                        {
                            ctx.warn(
                                "W-SHEET-NUMFMT-LONG",
                                format!("number format {id} is longer than 255 characters; General was used"),
                            );
                            "General".to_string()
                        } else {
                            code
                        };
                        st.num_fmts.insert(id, code);
                        count += 1;
                        check_cells(ctx, count)?;
                    }
                    Sec::None
                }
                b"dxfs" | b"cellStyleXfs" | b"extLst" | b"tableStyles" | b"colors" => {
                    if empty {
                        Sec::None
                    } else {
                        Sec::Other
                    }
                }
                _ => Sec::None,
            };
            if sec != Sec::None {
                if empty {
                    sec = Sec::None;
                } else {
                    // A child's end returns to the section's own depth.
                    sec_depth = d;
                }
            }
            continue;
        }
        count += 1;
        if count.is_multiple_of(4096) {
            check_cells(ctx, count)?;
            ctx.check_cancelled()?;
        }
        match sec {
            Sec::Fonts => match name.as_slice() {
                b"font" => {
                    font = Some(Font::default());
                    if empty {
                        st.fonts.push(Font::default());
                        font = None;
                    }
                }
                other => {
                    if let Some(f) = font.as_mut() {
                        apply_font_prop(f, other, &e, &pal, what)?;
                    }
                }
            },
            Sec::Fills => match name.as_slice() {
                b"fill" => {
                    fill = Some((String::new(), None, None));
                    if empty {
                        st.fills.push(None);
                        fill = None;
                    }
                }
                b"patternFill" => {
                    if let Some(f) = fill.as_mut() {
                        f.0 = attr(&e, "patternType", what)?.unwrap_or_default();
                    }
                }
                b"fgColor" => {
                    if let Some(f) = fill.as_mut() {
                        f.1 = pal.color(&e, what)?;
                    }
                }
                b"bgColor" => {
                    if let Some(f) = fill.as_mut() {
                        f.2 = pal.color(&e, what)?;
                    }
                }
                b"gradientFill" => gradient = Some((0.0, 0.0, 0.0, 0)),
                b"stop" => fill_child = "stop",
                b"color" if fill_child == "stop" => {
                    if let Some(g) = gradient.as_mut()
                        && g.3 < 8
                        && let Some(c) = pal.color(&e, what)?
                    {
                        g.0 += c.r;
                        g.1 += c.g;
                        g.2 += c.b;
                        g.3 += 1;
                    }
                }
                _ => {}
            },
            Sec::Borders => match name.as_slice() {
                b"border" => {
                    border = Some(Sides::default());
                    if empty {
                        st.borders.push(Sides::default());
                        border = None;
                    }
                }
                b"left" | b"start" | b"right" | b"end" | b"top" | b"bottom" => {
                    let which: &'static str = match name.as_slice() {
                        b"left" | b"start" => "left",
                        b"right" | b"end" => "right",
                        b"top" => "top",
                        _ => "bottom",
                    };
                    let kind = attr(&e, "style", what)?.unwrap_or_default();
                    let w = border_width(&kind);
                    let style = xlsx_border_style(&kind);
                    if w > 0.0 {
                        set_side(
                            border.as_mut(),
                            which,
                            Border {
                                width: w,
                                color: None,
                                style,
                            },
                        );
                        if !empty {
                            side = Some((which, w, style));
                        }
                    }
                }
                b"color" => {
                    if let Some((which, w, style)) = side {
                        let color = pal.color(&e, what)?;
                        set_side(
                            border.as_mut(),
                            which,
                            Border {
                                width: w,
                                color,
                                style,
                            },
                        );
                    }
                }
                _ => {}
            },
            Sec::CellXfs => match name.as_slice() {
                b"xf" => {
                    let num = |n: Option<String>| n.and_then(|v| v.trim().parse::<u64>().ok());
                    let v = Xf {
                        num_fmt: num(attr(&e, "numFmtId", what)?)
                            .unwrap_or(0)
                            .min(u64::from(u32::MAX)) as u32,
                        font: num(attr(&e, "fontId", what)?).unwrap_or(0) as usize,
                        fill: num(attr(&e, "fillId", what)?).unwrap_or(0) as usize,
                        border: num(attr(&e, "borderId", what)?).unwrap_or(0) as usize,
                        ..Xf::default()
                    };
                    if empty {
                        st.xfs.push(v);
                    } else {
                        xf = Some(v);
                    }
                }
                b"alignment" => {
                    if let Some(v) = xf.as_mut() {
                        v.h = match attr(&e, "horizontal", what)?.as_deref() {
                            Some("left") => HAlign::Left,
                            Some("center") => HAlign::Center,
                            Some("right") => HAlign::Right,
                            Some("fill") => HAlign::Fill,
                            Some("justify") => HAlign::Justify,
                            Some("centerContinuous") => HAlign::CenterContinuous,
                            Some("distributed") => HAlign::Distributed,
                            _ => HAlign::General,
                        };
                        v.v = match attr(&e, "vertical", what)?.as_deref() {
                            Some("top" | "justify" | "distributed") => Some(VAlign::Top),
                            Some("center") => Some(VAlign::Middle),
                            _ => None,
                        };
                        v.wrap =
                            attr(&e, "wrapText", what)?.is_some_and(|w| w == "1" || w == "true");
                        v.indent = attr(&e, "indent", what)?
                            .and_then(|w| w.trim().parse().ok())
                            .unwrap_or(0u32)
                            .min(250);
                        v.rotation = attr(&e, "textRotation", what)?
                            .and_then(|w| w.trim().parse().ok())
                            .unwrap_or(0u32);
                    }
                }
                _ => {}
            },
            Sec::Other | Sec::None => {}
        }
    }
    Ok(st)
}

fn set_side(b: Option<&mut Sides>, which: &str, v: Border) {
    if let Some(b) = b {
        match which {
            "left" => b.left = Some(v),
            "right" => b.right = Some(v),
            "top" => b.top = Some(v),
            _ => b.bottom = Some(v),
        }
    }
}

fn on(e: &quick_xml::events::BytesStart<'_>, what: &str) -> Result<bool> {
    Ok(attr(e, "val", what)?.is_none_or(|v| v != "0" && v != "false" && v != "none"))
}

fn apply_font_prop(
    f: &mut Font,
    name: &[u8],
    e: &quick_xml::events::BytesStart<'_>,
    pal: &Palette,
    what: &str,
) -> Result<()> {
    match name {
        b"b" => f.bold = on(e, what)?,
        b"i" => f.italic = on(e, what)?,
        b"u" => f.underline = on(e, what)?,
        b"strike" => f.strike = on(e, what)?,
        b"sz" => {
            if let Some(v) = attr(e, "val", what)?.and_then(|v| v.trim().parse::<f32>().ok())
                && v.is_finite()
            {
                f.size = v.clamp(1.0, 409.0);
            }
        }
        b"color" => f.color = pal.color(e, what)?,
        b"name" | b"rFont" => {
            f.name = attr(e, "val", what)?.filter(|v| !v.is_empty() && v.len() < 64);
        }
        _ => {}
    }
    Ok(())
}

// ---------------------------------------------------------------- shared strings

/// A shared string: plain text, plus runs when it carries rich formatting.
#[derive(Debug, Clone, Default)]
struct SharedStr {
    text: String,
    runs: Vec<(String, Option<Font>)>,
}

fn parse_shared(ctx: &Ctx, text: &str, what: &str, pal: &Palette) -> Result<Vec<SharedStr>> {
    let mut x = XmlReader::new(ctx, text, what);
    let mut out: Vec<SharedStr> = Vec::new();
    let mut cur: Option<(SharedStr, u32)> = None;
    let mut run: Option<(String, Option<Font>)> = None;
    let mut in_rpr = false;
    let mut in_t = false;
    loop {
        match x.next()? {
            X::Start(e) => match local(&e).as_slice() {
                b"si" => cur = Some((SharedStr::default(), x.depth())),
                b"rPh" | b"phoneticPr" => x.skip()?,
                b"r" if cur.is_some() => run = Some((String::new(), None)),
                b"rPr" if run.is_some() => {
                    in_rpr = true;
                    if let Some(r) = run.as_mut() {
                        r.1 = Some(Font::default());
                    }
                }
                b"t" if cur.is_some() => in_t = true,
                other if in_rpr => {
                    if let Some(Some(f)) = run.as_mut().map(|r| &mut r.1) {
                        apply_font_prop(f, other, &e, pal, what)?;
                    }
                }
                _ => {}
            },
            X::Empty(e) => {
                let name = local(&e);
                if name == b"si" {
                    out.push(SharedStr::default());
                    check_cells(ctx, out.len() as u64)?;
                } else if in_rpr && let Some(Some(f)) = run.as_mut().map(|r| &mut r.1) {
                    apply_font_prop(f, &name, &e, pal, what)?;
                }
            }
            X::Text(t) => {
                if in_t && let Some((s, _)) = cur.as_mut() {
                    s.text.push_str(&t);
                    if let Some(r) = run.as_mut() {
                        r.0.push_str(&t);
                    }
                }
            }
            X::End => {
                if in_t {
                    in_t = false;
                } else if in_rpr {
                    // Closing a property element or rPr itself.
                    if run.is_some() && x.depth() < cur.as_ref().map_or(0, |c| c.1) + 2 {
                        in_rpr = false;
                    }
                } else if let Some((s, d)) = cur.as_mut() {
                    let depth = x.depth();
                    if depth < *d {
                        let mut s = std::mem::take(s);
                        s.text = ooxml_unescape(&s.text);
                        // Only keep runs that carry formatting.
                        if !s.runs.iter().any(|r| r.1.is_some()) {
                            s.runs.clear();
                        }
                        for r in &mut s.runs {
                            r.0 = ooxml_unescape(&r.0);
                        }
                        out.push(s);
                        cur = None;
                        check_cells(ctx, out.len() as u64)?;
                        if out.len().is_multiple_of(65_536) {
                            ctx.check_cancelled()?;
                        }
                    } else if depth == *d
                        && let Some(r) = run.take()
                    {
                        s.runs.push(r);
                    }
                }
            }
            X::Eof => break,
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- worksheet

#[derive(Debug, Clone)]
enum CellV {
    Empty,
    Num(f64),
    Str(usize),
    Text(String),
    Bool(bool),
    Err(String),
}

#[derive(Debug, Clone)]
struct CellData {
    v: CellV,
    style: usize,
}

#[derive(Debug, Clone, Copy)]
struct ColDef {
    min: u32,
    max: u32,
    width: Option<f64>,
    hidden: bool,
}

#[derive(Debug, Clone, Copy, Default)]
struct RowDef {
    hidden: bool,
    height: Option<f32>,
    /// `customHeight`: the height is fixed; otherwise it is an auto-fit
    /// height that grows to fit wrapped or larger text.
    custom: bool,
}

#[derive(Debug, Clone)]
struct PageX {
    landscape: bool,
    paper: u32,
    scale: u32,
    fit_w: u32,
    fit_h: u32,
    over_then_down: bool,
}

impl Default for PageX {
    fn default() -> Self {
        Self {
            landscape: false,
            paper: 1,
            scale: 100,
            fit_w: 1,
            fit_h: 1,
            over_then_down: false,
        }
    }
}

#[derive(Debug, Clone)]
struct Margins {
    left: f32,
    right: f32,
    top: f32,
    bottom: f32,
}

impl Default for Margins {
    fn default() -> Self {
        Self {
            left: 0.7,
            right: 0.7,
            top: 0.75,
            bottom: 0.75,
        }
    }
}

#[derive(Debug, Default)]
struct Ws {
    cells: Vec<(u32, u32, CellData)>,
    cols: Vec<ColDef>,
    /// For each column, the index in `cols` of the definition that applies
    /// (the last one covering it), or `u32::MAX`. Built once after parsing.
    col_owner: Vec<u32>,
    rows: BTreeMap<u32, RowDef>,
    default_width_px: Option<f32>,
    /// `sheetFormatPr defaultRowHeight`, else 15 pt.
    default_row_pt: Option<f32>,
    default_row_hidden: bool,
    merges: Vec<Rect>,
    page: PageX,
    fit_to_page: bool,
    margins: Margins,
    grid: bool,
    headings: bool,
    h_center: bool,
    header: String,
    footer: String,
    first_header: Option<String>,
    first_footer: Option<String>,
    even_header: Option<String>,
    even_footer: Option<String>,
    different_first: bool,
    different_odd_even: bool,
    row_breaks: Vec<u32>,
    col_breaks: Vec<u32>,
    has_drawing: bool,
    /// Rows frozen at the top of the sheet's view.
    frozen_rows: u32,
    conditional: condfmt::Rules,
}

/// A 0-based inclusive cell rectangle.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Rect {
    r0: u32,
    c0: u32,
    r1: u32,
    c1: u32,
}

fn parse_range(s: &str) -> Option<Rect> {
    let s = s.trim().replace('$', "");
    let (a, b) = s.split_once(':').unwrap_or((&s, &s));
    let full_col = |t: &str| -> Option<u32> {
        if !t.is_empty() && t.bytes().all(|b| b.is_ascii_alphabetic()) {
            parse_ref(&format!("{t}1")).map(|(_, c)| c)
        } else {
            None
        }
    };
    let full_row = |t: &str| -> Option<u32> {
        t.parse::<u32>()
            .ok()
            .filter(|n| (1..=MAX_ROWS).contains(n))
            .map(|n| n - 1)
    };
    if let (Some(c0), Some(c1)) = (full_col(a), full_col(b)) {
        return Some(Rect {
            r0: 0,
            c0: c0.min(c1),
            r1: MAX_ROWS - 1,
            c1: c0.max(c1),
        });
    }
    if let (Some(r0), Some(r1)) = (full_row(a), full_row(b)) {
        return Some(Rect {
            r0: r0.min(r1),
            c0: 0,
            r1: r0.max(r1),
            c1: MAX_COLS - 1,
        });
    }
    let (r0, c0) = parse_ref(a)?;
    let (r1, c1) = parse_ref(b)?;
    Some(Rect {
        r0: r0.min(r1),
        c0: c0.min(c1),
        r1: r0.max(r1),
        c1: c0.max(c1),
    })
}

/// Split a defined-name formula into its comma-separated areas, dropping
/// sheet prefixes. `None` when any area is not a plain range.
fn parse_areas(formula: &str) -> Option<Vec<Rect>> {
    let mut out = Vec::new();
    let mut quoted = false;
    let mut start = 0;
    let mut parts = Vec::new();
    for (i, c) in formula.char_indices() {
        match c {
            '\'' => quoted = !quoted,
            ',' if !quoted => {
                parts.push(formula.get(start..i).unwrap_or_default());
                start = i + 1;
            }
            _ => {}
        }
    }
    parts.push(formula.get(start..).unwrap_or_default());
    for p in parts.into_iter().take(64) {
        let range = p.rsplit_once('!').map_or(p, |(_, r)| r);
        out.push(parse_range(range)?);
    }
    (!out.is_empty()).then_some(out)
}

fn flag(v: Option<String>) -> bool {
    v.is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

fn parse_ws(ctx: &Ctx, text: &str, what: &str) -> Result<Ws> {
    let mut ws = Ws::default();
    let (mut cols_capped, mut breaks_capped) = (false, false);
    let mut x = XmlReader::new(ctx, text, what);
    let mut row: u32 = 0;
    let mut next_col: u32 = 0;
    struct Cur {
        r: u32,
        c: u32,
        t: String,
        style: usize,
        v: String,
        inline: String,
        depth: u32,
    }
    let mut cur: Option<Cur> = None;
    #[derive(PartialEq)]
    enum Mode {
        None,
        V,
        T,
        Header,
        Footer,
        FirstHeader,
        FirstFooter,
        EvenHeader,
        EvenFooter,
    }
    let mut mode = Mode::None;
    let mut breaks_rows = None::<bool>;
    let mut hf_text = String::new();
    let bad = |r: &str| {
        OxiError::corrupt(
            "E-SHEET-CELL-REF",
            format!("{what} has a cell or row reference `{r}` outside the 1,048,576 x 16,384 grid"),
        )
    };
    loop {
        let ev = x.next()?;
        let (e, empty) = match ev {
            X::Start(e) => (e, false),
            X::Empty(e) => (e, true),
            X::Text(t) => {
                match mode {
                    Mode::V => {
                        if let Some(c) = cur.as_mut() {
                            c.v.push_str(&t);
                        }
                    }
                    Mode::T => {
                        if let Some(c) = cur.as_mut() {
                            c.inline.push_str(&t);
                        }
                    }
                    Mode::Header
                    | Mode::Footer
                    | Mode::FirstHeader
                    | Mode::FirstFooter
                    | Mode::EvenHeader
                    | Mode::EvenFooter => {
                        // Excel allows 255 characters; keep at most `HF_CAP`
                        // bytes, cut on a character boundary.
                        for ch in t.chars() {
                            if hf_text.len() + ch.len_utf8() > HF_CAP {
                                break;
                            }
                            hf_text.push(ch);
                        }
                    }
                    Mode::None => {}
                }
                continue;
            }
            X::End => {
                match mode {
                    Mode::V | Mode::T => mode = Mode::None,
                    Mode::Header => {
                        ws.header = std::mem::take(&mut hf_text);
                        mode = Mode::None;
                    }
                    Mode::Footer => {
                        ws.footer = std::mem::take(&mut hf_text);
                        mode = Mode::None;
                    }
                    Mode::FirstHeader => {
                        ws.first_header = Some(std::mem::take(&mut hf_text));
                        mode = Mode::None;
                    }
                    Mode::FirstFooter => {
                        ws.first_footer = Some(std::mem::take(&mut hf_text));
                        mode = Mode::None;
                    }
                    Mode::EvenHeader => {
                        ws.even_header = Some(std::mem::take(&mut hf_text));
                        mode = Mode::None;
                    }
                    Mode::EvenFooter => {
                        ws.even_footer = Some(std::mem::take(&mut hf_text));
                        mode = Mode::None;
                    }
                    Mode::None => {
                        if cur.as_ref().is_some_and(|c| x.depth() < c.depth)
                            && let Some(c) = cur.take()
                        {
                            finish(&mut ws, c.r, c.c, &c.t, c.style, &c.v, &c.inline, ctx)?;
                        }
                    }
                }
                continue;
            }
            X::Eof => break,
        };
        match local(&e).as_slice() {
            b"row" => {
                row = match attr(&e, "r", what)? {
                    Some(r) => r
                        .trim()
                        .parse::<u32>()
                        .ok()
                        .filter(|n| (1..=MAX_ROWS).contains(n))
                        .ok_or_else(|| bad(&r))?,
                    None => row.saturating_add(1),
                };
                if row > MAX_ROWS {
                    return Err(bad(&row.to_string()));
                }
                next_col = 0;
                let hidden = flag(attr(&e, "hidden", what)?);
                let height = attr(&e, "ht", what)?
                    .and_then(|v| v.trim().parse::<f32>().ok())
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .map(|v| v.min(409.0));
                // Excel stores the height of every row it has measured, custom
                // or auto-fitted; a custom one is kept, an auto-fitted one
                // grows when the text needs more room.
                let custom = flag(attr(&e, "customHeight", what)?);
                if hidden || height.is_some() {
                    ws.rows.insert(
                        row - 1,
                        RowDef {
                            hidden: hidden || height == Some(0.0),
                            height,
                            custom,
                        },
                    );
                } else if ws.default_row_hidden {
                    ws.rows.insert(row - 1, RowDef::default());
                }
                if ws.rows.len().is_multiple_of(65_536) {
                    check_cells(ctx, ws.rows.len() as u64)?;
                }
            }
            b"c" => {
                let (r, c) = match attr(&e, "r", what)? {
                    Some(rf) => parse_ref(rf.trim()).ok_or_else(|| bad(&rf))?,
                    None => {
                        if row == 0 || next_col >= MAX_COLS {
                            return Err(bad("(implicit)"));
                        }
                        (row - 1, next_col)
                    }
                };
                next_col = c.saturating_add(1);
                let t = attr(&e, "t", what)?.unwrap_or_default();
                let style = attr(&e, "s", what)?
                    .and_then(|s| s.trim().parse().ok())
                    .unwrap_or(0);
                if empty {
                    finish(&mut ws, r, c, &t, style, "", "", ctx)?;
                } else {
                    cur = Some(Cur {
                        r,
                        c,
                        t,
                        style,
                        v: String::new(),
                        inline: String::new(),
                        depth: x.depth(),
                    });
                }
            }
            b"v" if !empty && cur.is_some() => mode = Mode::V,
            b"t" if !empty && cur.is_some() => mode = Mode::T,
            b"f" | b"rPh" if !empty => x.skip()?,
            b"sheetFormatPr" => {
                if let Some(w) = attr(&e, "defaultColWidth", what)?
                    .and_then(|v| v.trim().parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v >= 0.0)
                {
                    ws.default_width_px = Some(width_px(w.min(255.0)));
                } else if let Some(b) = attr(&e, "baseColWidth", what)?
                    .and_then(|v| v.trim().parse::<f32>().ok())
                    .filter(|v| v.is_finite() && *v >= 0.0)
                {
                    // Base width in digits plus padding, rounded up to 8 pixels.
                    let px = b.min(255.0) * 7.0 + 5.0;
                    ws.default_width_px = Some((px / 8.0).ceil() * 8.0);
                }
                ws.default_row_hidden = flag(attr(&e, "zeroHeight", what)?);
                ws.default_row_pt = attr(&e, "defaultRowHeight", what)?
                    .and_then(|v| v.trim().parse::<f32>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .map(|v| v.min(409.0));
            }
            b"col" if ws.cols.len() >= MAX_COL_DEFS => {
                if !cols_capped {
                    cols_capped = true;
                    ctx.warn(
                        "W-SHEET-PRINT-COLS",
                        format!("`{what}` has more than {MAX_COL_DEFS} column definitions; the rest were ignored"),
                    );
                }
            }
            b"col" => {
                let num = |v: Option<String>| v.and_then(|v| v.trim().parse::<u32>().ok());
                let min = num(attr(&e, "min", what)?).unwrap_or(1).clamp(1, MAX_COLS);
                let max = num(attr(&e, "max", what)?)
                    .unwrap_or(min)
                    .clamp(min, MAX_COLS);
                ws.cols.push(ColDef {
                    min: min - 1,
                    max: max - 1,
                    width: attr(&e, "width", what)?
                        .and_then(|v| v.trim().parse::<f64>().ok())
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .map(|v| v.min(255.0)),
                    hidden: flag(attr(&e, "hidden", what)?),
                });
                check_cells(ctx, ws.cols.len() as u64)?;
            }
            b"mergeCell" => {
                if let Some(r) = attr(&e, "ref", what)?.and_then(|r| parse_range(&r)) {
                    ws.merges.push(r);
                    check_cells(ctx, ws.merges.len() as u64)?;
                }
            }
            b"pageSetUpPr" => ws.fit_to_page = flag(attr(&e, "fitToPage", what)?),
            b"pane" => {
                let frozen = attr(&e, "state", what)?.is_some_and(|s| s.starts_with("frozen"));
                if frozen {
                    ws.frozen_rows = attr(&e, "ySplit", what)?
                        .and_then(|v| v.trim().parse::<f32>().ok())
                        .filter(|v| v.is_finite() && *v >= 1.0)
                        .map_or(0, |v| v.min(50.0) as u32);
                }
            }
            b"printOptions" => {
                ws.grid = flag(attr(&e, "gridLines", what)?);
                ws.headings = flag(attr(&e, "headings", what)?);
                ws.h_center = flag(attr(&e, "horizontalCentered", what)?);
            }
            b"pageMargins" => {
                let m = |v: Option<String>, d: f32| {
                    v.and_then(|v| v.trim().parse::<f32>().ok())
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .map_or(d, |v| v.min(10.0))
                };
                let def = Margins::default();
                ws.margins = Margins {
                    left: m(attr(&e, "left", what)?, def.left),
                    right: m(attr(&e, "right", what)?, def.right),
                    top: m(attr(&e, "top", what)?, def.top),
                    bottom: m(attr(&e, "bottom", what)?, def.bottom),
                };
            }
            b"pageSetup" => {
                let num = |v: Option<String>| v.and_then(|v| v.trim().parse::<u32>().ok());
                let d = PageX::default();
                ws.page = PageX {
                    landscape: attr(&e, "orientation", what)?.as_deref() == Some("landscape"),
                    paper: num(attr(&e, "paperSize", what)?).unwrap_or(d.paper),
                    scale: num(attr(&e, "scale", what)?).unwrap_or(100).clamp(10, 400),
                    fit_w: num(attr(&e, "fitToWidth", what)?).unwrap_or(1).min(10_000),
                    fit_h: num(attr(&e, "fitToHeight", what)?).unwrap_or(1).min(10_000),
                    over_then_down: attr(&e, "pageOrder", what)?.as_deref() == Some("overThenDown"),
                };
            }
            b"oddHeader" if !empty => mode = Mode::Header,
            b"oddFooter" if !empty => mode = Mode::Footer,
            b"firstHeader" if !empty => mode = Mode::FirstHeader,
            b"firstFooter" if !empty => mode = Mode::FirstFooter,
            b"evenHeader" if !empty => mode = Mode::EvenHeader,
            b"evenFooter" if !empty => mode = Mode::EvenFooter,
            b"headerFooter" => {
                ws.different_first = flag(attr(&e, "differentFirst", what)?);
                ws.different_odd_even = flag(attr(&e, "differentOddEven", what)?);
            }
            b"rowBreaks" => breaks_rows = Some(true),
            b"colBreaks" => breaks_rows = Some(false),
            b"brk" => {
                if let Some(id) = attr(&e, "id", what)?.and_then(|v| v.trim().parse::<u32>().ok()) {
                    let list = match breaks_rows {
                        Some(true) => Some((&mut ws.row_breaks, id.min(MAX_ROWS))),
                        Some(false) => Some((&mut ws.col_breaks, id.min(MAX_COLS))),
                        None => None,
                    };
                    if let Some((list, id)) = list {
                        if list.len() < MAX_BREAKS {
                            list.push(id);
                        } else if !breaks_capped {
                            breaks_capped = true;
                            ctx.warn(
                                "W-SHEET-PRINT-BREAKS",
                                format!("`{what}` has more than {MAX_BREAKS} manual page breaks in one direction; the rest were ignored"),
                            );
                        }
                    }
                }
            }
            b"drawing" | b"legacyDrawing" | b"picture" => ws.has_drawing = true,
            _ => {}
        }
    }
    ws.row_breaks.sort_unstable();
    ws.row_breaks.dedup();
    ws.col_breaks.sort_unstable();
    ws.col_breaks.dedup();
    ws.col_owner = col_owners(&ws.cols);
    Ok(ws)
}

/// Which definition applies to each column: the last one covering it, as in
/// Excel. Later definitions claim their columns first and each column is
/// claimed once, skipping claimed runs, so the work is linear.
fn col_owners(defs: &[ColDef]) -> Vec<u32> {
    let n = MAX_COLS as usize;
    let mut owner = vec![u32::MAX; n];
    if defs.is_empty() {
        return owner;
    }
    // next[i]: the first unclaimed column at or after i (n when none).
    let mut next: Vec<usize> = (0..=n).collect();
    fn find(next: &mut [usize], mut i: usize) -> usize {
        while let Some(&j) = next.get(i) {
            if j == i {
                return i;
            }
            // Path halving.
            let jj = next.get(j).copied().unwrap_or(j);
            if let Some(slot) = next.get_mut(i) {
                *slot = jj;
            }
            i = jj;
        }
        i
    }
    for (k, d) in defs.iter().enumerate().rev() {
        let (lo, hi) = (d.min as usize, d.max as usize);
        let mut c = find(&mut next, lo);
        while c <= hi && c < n {
            if let Some(o) = owner.get_mut(c) {
                *o = k as u32;
            }
            if let Some(slot) = next.get_mut(c) {
                *slot = c + 1;
            }
            c = find(&mut next, c + 1);
        }
    }
    owner
}

#[allow(clippy::too_many_arguments)]
fn finish(
    ws: &mut Ws,
    r: u32,
    c: u32,
    t: &str,
    style: usize,
    v: &str,
    inline: &str,
    ctx: &Ctx,
) -> Result<()> {
    let raw = v.trim();
    let val = match t {
        "s" => match raw.parse::<usize>() {
            Ok(i) => CellV::Str(i),
            Err(_) => CellV::Empty,
        },
        "str" => CellV::Text(ooxml_unescape(v)),
        "inlineStr" => CellV::Text(ooxml_unescape(inline)),
        "b" => match raw {
            "1" | "true" => CellV::Bool(true),
            "0" | "false" => CellV::Bool(false),
            _ => CellV::Empty,
        },
        "e" => CellV::Err(raw.chars().take(16).collect()),
        "d" => parse_datetime(raw).map_or_else(
            || {
                if raw.is_empty() {
                    CellV::Empty
                } else {
                    CellV::Text(raw.to_string())
                }
            },
            |ms| CellV::Num(ms_to_serial(ms)),
        ),
        _ if raw.is_empty() => CellV::Empty,
        _ => match raw.parse::<f64>() {
            Ok(n) if n.is_finite() => CellV::Num(n),
            _ => CellV::Text(raw.to_string()),
        },
    };
    if matches!(val, CellV::Empty) && style == 0 {
        return Ok(());
    }
    ws.cells.push((r, c, CellData { v: val, style }));
    check_cells(ctx, ws.cells.len() as u64)?;
    if ws.cells.len().is_multiple_of(65_536) {
        ctx.check_cancelled()?;
    }
    Ok(())
}

/// Column width in characters to pixels, for Calibri 11's 7-pixel digit.
fn width_px(chars: f64) -> f32 {
    let mdw: f64 = 7.0;
    (((256.0 * chars + (128.0 / mdw).trunc()) / 256.0) * mdw).trunc() as f32
}

impl Ws {
    fn col_def(&self, c: u32) -> Option<&ColDef> {
        // Later definitions win, as in Excel; `col_owner` records the winner.
        let k = *self.col_owner.get(c as usize)?;
        self.cols.get(k as usize)
    }
    fn col_hidden(&self, c: u32) -> bool {
        self.col_def(c)
            .is_some_and(|d| d.hidden || d.width.is_some_and(|w| w == 0.0))
    }
    /// Column width in points.
    fn col_pt(&self, c: u32) -> f32 {
        let px = match self.col_def(c).and_then(|d| d.width) {
            Some(w) => width_px(w),
            None => self.default_width_px.unwrap_or(64.0),
        };
        px * 0.75
    }
    fn default_row(&self) -> f32 {
        self.default_row_pt.unwrap_or(DEFAULT_ROW_PT)
    }

    /// Height of row `r` at 100 %, when the file states one.
    fn row_pt(&self, r: u32) -> Option<f32> {
        self.rows.get(&r).and_then(|d| d.height)
    }

    /// Whether row `r` has a custom (fixed) height.
    fn row_custom(&self, r: u32) -> bool {
        self.rows
            .get(&r)
            .is_some_and(|d| d.custom && d.height.is_some())
    }

    fn row_hidden(&self, r: u32) -> bool {
        match self.rows.get(&r) {
            Some(d) => d.hidden,
            None => self.default_row_hidden,
        }
    }
    fn hidden_cols_in(&self, c0: u32, c1: u32) -> u64 {
        // At most 16,384 columns, each an O(1) lookup.
        (c0..=c1.min(MAX_COLS - 1))
            .filter(|c| self.col_hidden(*c))
            .count() as u64
    }
    fn hidden_rows_in(&self, r0: u32, r1: u32) -> u64 {
        if self.default_row_hidden {
            let shown = self.rows.range(r0..=r1).filter(|(_, d)| !d.hidden).count() as u64;
            return u64::from(r1 - r0 + 1) - shown;
        }
        self.rows.range(r0..=r1).filter(|(_, d)| d.hidden).count() as u64
    }
}

// ---------------------------------------------------------------- header and footer

/// Parse an Excel header/footer string into left, centre and right inlines.
fn header_footer(src: &str, sheet: &str, file: &str, ctx: &Ctx, size: f32) -> [Vec<Inline>; 3] {
    let mut parts: [Vec<Inline>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut which = 1usize;
    let mut style = TextStyle {
        size: Some(size),
        ..TextStyle::default()
    };
    let mut buf = String::new();
    let flush =
        |buf: &mut String, parts: &mut [Vec<Inline>; 3], which: usize, style: &TextStyle| {
            if !buf.is_empty()
                && let Some(p) = parts.get_mut(which)
            {
                p.push(Inline::Text {
                    text: std::mem::take(buf),
                    style: style.clone(),
                });
            }
        };
    let (date, time) = {
        let days = ctx.now_epoch.div_euclid(86_400);
        let secs = ctx.now_epoch.rem_euclid(86_400);
        let (y, m, d) = crate::table::civil_from_days(days);
        let h = secs / 3600;
        let mi = secs / 60 % 60;
        let h12 = match h % 12 {
            0 => 12,
            v => v,
        };
        (
            format!("{m}/{d}/{y}"),
            format!("{h12}:{mi:02} {}", if h >= 12 { "PM" } else { "AM" }),
        )
    };
    let mut chars = src.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '&' {
            if c == '\n' || c == '\r' {
                flush(&mut buf, &mut parts, which, &style);
                if let Some(p) = parts.get_mut(which) {
                    p.push(Inline::LineBreak);
                }
            } else {
                buf.push(c);
            }
            continue;
        }
        let Some(code) = chars.next() else { break };
        match code {
            '&' => buf.push('&'),
            'L' | 'C' | 'R' => {
                flush(&mut buf, &mut parts, which, &style);
                which = match code {
                    'L' => 0,
                    'C' => 1,
                    _ => 2,
                };
            }
            'P' | 'N' => {
                flush(&mut buf, &mut parts, which, &style);
                if let Some(p) = parts.get_mut(which) {
                    p.push(Inline::Field(if code == 'P' {
                        Field::PageNumber
                    } else {
                        Field::PageCount
                    }));
                }
                // `&P+1` offsets are not supported; skip them.
                if matches!(chars.peek(), Some('+' | '-')) {
                    chars.next();
                    while chars.peek().is_some_and(char::is_ascii_digit) {
                        chars.next();
                    }
                }
            }
            'D' => buf.push_str(&date),
            'T' => buf.push_str(&time),
            'F' => buf.push_str(file),
            'A' => buf.push_str(sheet),
            'Z' | 'G' => {}
            'B' | 'I' | 'U' | 'S' | 'E' | 'X' | 'Y' => {
                flush(&mut buf, &mut parts, which, &style);
                match code {
                    'B' => style.bold = !style.bold,
                    'I' => style.italic = !style.italic,
                    'U' | 'E' => style.underline = !style.underline,
                    'S' => style.strike = !style.strike,
                    'X' => style.superscript = !style.superscript,
                    _ => style.subscript = !style.subscript,
                }
            }
            '"' => {
                flush(&mut buf, &mut parts, which, &style);
                let mut spec = String::new();
                for d in chars.by_ref() {
                    if d == '"' {
                        break;
                    }
                    spec.push(d);
                }
                let (font, kind) = spec.split_once(',').unwrap_or((&spec, ""));
                let kind = kind.to_ascii_lowercase();
                style.bold = kind.contains("bold");
                style.italic = kind.contains("italic") || kind.contains("oblique");
                let font = font.trim();
                style.font =
                    (!font.is_empty() && font != "-" && font.len() < 64).then(|| font.to_string());
            }
            'K' => {
                flush(&mut buf, &mut parts, which, &style);
                let hex: String = chars.by_ref().take(6).collect();
                style.color = u32::from_str_radix(&hex, 16).ok().map(rgb);
            }
            d if d.is_ascii_digit() => {
                flush(&mut buf, &mut parts, which, &style);
                let mut n = d.to_string();
                while let Some(x) = chars.peek().copied().filter(char::is_ascii_digit) {
                    n.push(x);
                    chars.next();
                }
                style.size = n
                    .parse::<f32>()
                    .ok()
                    .map(|v| v.clamp(1.0, 200.0) * size / DEFAULT_SIZE);
            }
            _ => {}
        }
    }
    flush(&mut buf, &mut parts, which, &style);
    parts
}

fn furniture(parts: [Vec<Inline>; 3]) -> Vec<Block> {
    if parts.iter().all(Vec::is_empty) {
        return Vec::new();
    }
    let cell = |inlines: Vec<Inline>, align: Align| Cell {
        blocks: if inlines.is_empty() {
            Vec::new()
        } else {
            vec![Block::Para {
                style: ParaStyle {
                    align,
                    ..ParaStyle::default()
                },
                inlines,
            }]
        },
        align,
        ..Cell::default()
    };
    let [l, c, r] = parts;
    vec![Block::Table(DocTable {
        widths: Vec::new(),
        header_rows: 0,
        rows: vec![vec![
            cell(l, Align::Left),
            cell(c, Align::Center),
            cell(r, Align::Right),
        ]],
        borders: Some(TableBorders::default()),
        ..DocTable::default()
    })]
}

// ---------------------------------------------------------------- layout

fn paper(code: u32) -> (f32, f32) {
    let mm = |w: f32, h: f32| (w / 25.4 * PT_PER_INCH, h / 25.4 * PT_PER_INCH);
    match code {
        3 => (792.0, 1224.0),
        4 => (1224.0, 792.0),
        5 => (612.0, 1008.0),
        7 => (522.0, 756.0),
        8 => mm(297.0, 420.0),
        9 | 10 => mm(210.0, 297.0),
        11 => mm(148.0, 210.0),
        12 => mm(250.0, 353.0),
        13 => mm(182.0, 257.0),
        _ => (612.0, 792.0),
    }
}

/// Estimated width in points of text at `size`, for Calibri-like metrics.
fn text_width(s: &str, size: f32, bold: bool) -> f32 {
    let em: f32 = s
        .chars()
        .map(|c| match c {
            ' ' => 0.23,
            'i' | 'j' | 'l' | 'I' | '.' | ',' | ':' | ';' | '\'' | '|' | '!' => 0.25,
            'f' | 't' | 'r' | '(' | ')' | '[' | ']' | '-' | '/' => 0.33,
            '0'..='9' => 0.51,
            'm' | 'w' => 0.8,
            'M' | 'W' => 0.9,
            c if c.is_ascii_uppercase() => 0.6,
            c if c.is_ascii_lowercase() => 0.48,
            c if c as u32 >= 0x2E80 => 1.0,
            _ => 0.55,
        })
        .sum();
    em * size * if bold { 1.05 } else { 1.0 }
}

/// One printed sheet, prepared.
struct Prep<'a> {
    ws: &'a Ws,
    styles: &'a Styles,
    shared: &'a [SharedStr],
    date1904: bool,
    index: HashMap<(u32, u32), usize>,
    scale: f32,
    gridlines: bool,
    fit: &'a FitCols,
    dxfs: &'a [condfmt::Dxf],
}

/// The widest a fitted column gets, in points at 100 %, before its text wraps.
const MAX_FIT_PT: f32 = 260.0;
/// The widest a fitted column gets for a single word that cannot wrap.
const MAX_WORD_PT: f32 = 520.0;
/// The narrowest a column with contents is fitted to.
const MIN_FIT_PT: f32 = 24.0;
/// A number is shrunk to fit its cell down to this size; past it, `#`s.
const MIN_NUMBER_PT: f32 = 3.5;

/// Columns sized from their contents.
#[derive(Default)]
struct FitCols {
    /// Width in points at 100 %.
    widths: BTreeMap<u32, f32>,
    /// Columns held at [`MAX_FIT_PT`]: their longer text wraps.
    capped: BTreeSet<u32>,
    /// Rows holding one value only (titles, notes), which spill to the right.
    lone_rows: BTreeSet<u32>,
}

impl FitCols {
    fn pt(&self, ws: &Ws, c: u32) -> f32 {
        self.widths.get(&c).copied().unwrap_or_else(|| ws.col_pt(c))
    }
}

/// A cell's value as conditional formats see it.
fn value_of(d: &CellData, shared: &[SharedStr]) -> condfmt::Val {
    match &d.v {
        CellV::Empty => condfmt::Val::Blank,
        CellV::Num(n) => condfmt::Val::Num(*n),
        CellV::Bool(b) => condfmt::Val::Bool(*b),
        CellV::Err(_) => condfmt::Val::Error,
        CellV::Text(t) => condfmt::Val::Text(t.clone()),
        CellV::Str(i) => shared
            .get(*i)
            .map_or(condfmt::Val::Blank, |s| condfmt::Val::Text(s.text.clone())),
    }
}

/// The number of lines `text` takes when wrapped at spaces in `room` points.
fn wrapped_lines(text: &str, room: f32, size: f32, bold: bool) -> usize {
    let space = text_width(" ", size, bold);
    text.split('\n')
        .map(|line| {
            let mut lines = 1usize;
            let mut used = 0.0f32;
            for word in line.split(' ') {
                let w = text_width(word, size, bold);
                if used > 0.0 && used + space + w > room {
                    lines = lines.saturating_add(1);
                    used = w;
                } else {
                    used += if used > 0.0 { space + w } else { w };
                }
            }
            lines
        })
        .fold(0usize, usize::saturating_add)
}

/// Size the columns the file gives no width (`auto`), or all of them (`fit`),
/// from what their cells show.
fn fit_columns(
    ctx: &Ctx,
    mode: &str,
    ws: &Ws,
    styles: &Styles,
    shared: &[SharedStr],
    date1904: bool,
) -> Result<FitCols> {
    let mut fit = FitCols::default();
    if mode == "file" {
        return Ok(fit);
    }
    let shows = |d: &CellData| !matches!(d.v, CellV::Empty);
    let mut per_row: BTreeMap<u32, u32> = BTreeMap::new();
    let mut used_cols: BTreeSet<u32> = BTreeSet::new();
    for (r, c, d) in &ws.cells {
        if shows(d) {
            let n = per_row.entry(*r).or_default();
            *n = n.saturating_add(1);
            used_cols.insert(*c);
        }
    }
    if used_cols.len() > 1 {
        fit.lone_rows = per_row
            .iter()
            .filter(|(_, n)| **n == 1)
            .map(|(r, _)| *r)
            .collect();
    }
    // Cells merged across columns are as wide as all of them.
    let merged: BTreeSet<(u32, u32)> = ws
        .merges
        .iter()
        .filter(|m| m.c1 > m.c0)
        .map(|m| (m.r0, m.c0))
        .collect();
    for (i, (r, c, d)) in ws.cells.iter().enumerate() {
        if i.is_multiple_of(4096) {
            ctx.check_cancelled()?;
        }
        if !shows(d)
            || merged.contains(&(*r, *c))
            || ws.row_hidden(*r)
            || ws.col_hidden(*c)
            || (mode != "fit" && ws.col_def(*c).is_some_and(|d| d.width.is_some()))
        {
            continue;
        }
        let xf = styles.xf(d.style);
        if xf.rotation != 0 {
            continue;
        }
        let font = styles.font(xf.font);
        let number = matches!(d.v, CellV::Num(_) | CellV::Bool(_));
        if !number && fit.lone_rows.contains(r) {
            continue;
        }
        let code = styles.code(xf.num_fmt);
        let text = match &d.v {
            CellV::Empty => continue,
            CellV::Num(n) => numfmt::format_number(code, *n, date1904).text,
            CellV::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
            CellV::Err(e) => e.clone(),
            CellV::Text(t) => numfmt::format_text(code, t).text,
            CellV::Str(k) => match shared.get(*k) {
                Some(s) if s.runs.is_empty() => numfmt::format_text(code, &s.text).text,
                Some(s) => s.text.clone(),
                None => continue,
            },
        };
        let size = font.size;
        let extra = (PAD.left + PAD.right) + xf.indent as f32 * INDENT_PT + 1.0;
        // A little over the estimate, so that nothing is cut by a hair.
        let width_of = |s: &str| text_width(s, size, font.bold) * 1.07 + extra;
        let full = text.split('\n').map(&width_of).fold(0.0f32, f32::max);
        let need = if full <= MAX_FIT_PT {
            full
        } else if number {
            full.min(MAX_WORD_PT)
        } else {
            fit.capped.insert(*c);
            let word = text
                .split([' ', '\n'])
                .map(&width_of)
                .fold(0.0f32, f32::max);
            word.clamp(MAX_FIT_PT, MAX_WORD_PT)
        };
        let w = fit.widths.entry(*c).or_insert(MIN_FIT_PT);
        *w = w.max(need);
    }
    Ok(fit)
}

/// A laid-out cell before spans and borders are resolved.
struct Pre {
    cell: Cell,
    /// Text that may spill into empty neighbours to the right.
    spill: Option<f32>,
    /// Row height in points at 100 % that Excel's auto-fit gives this cell.
    need: f32,
    /// Wrapped by us: the row grows even when its height is set in the file.
    forced_wrap: bool,
    empty: bool,
    sides: Sides,
    /// A number's text: its width, font size and boldness at print scale,
    /// and the value when its format is General (decimals may be dropped
    /// to fit). Numbers that do not fit their cell print as `#`s.
    num: Option<NumFit>,
}

#[derive(Debug, Clone, Copy)]
struct NumFit {
    width: f32,
    size: f32,
    bold: bool,
    general: Option<f64>,
}

impl Prep<'_> {
    fn cell_at(&self, r: u32, c: u32) -> Option<&CellData> {
        self.index
            .get(&(r, c))
            .and_then(|i| self.ws.cells.get(*i))
            .map(|(_, _, d)| d)
    }

    fn text_style(&self, f: &Font) -> TextStyle {
        TextStyle {
            bold: f.bold,
            italic: f.italic,
            underline: f.underline,
            strike: f.strike,
            size: Some(f.size * self.scale),
            color: f.color.filter(|c| *c != Color::BLACK),
            font: f
                .name
                .clone()
                .filter(|n| !n.eq_ignore_ascii_case("calibri")),
            ..TextStyle::default()
        }
    }

    fn pre(&self, r: u32, c: u32, width: f32, warned_rot: &mut bool) -> Pre {
        let data = self.cell_at(r, c);
        let style = data.map_or_else(|| self.row_col_style(), |d| d.style);
        let xf = self.styles.xf(style);
        let mut font = self.styles.font(xf.font);
        let mut fill = self.styles.fill(xf.fill);
        let mut sides = self.styles.sides(xf.border);
        let effect = (!self.ws.conditional.is_empty())
            .then(|| {
                self.ws.conditional.effect(r, c, self.dxfs, &|r, c| {
                    self.cell_at(r, c)
                        .map_or(condfmt::Val::Blank, |d| value_of(d, self.shared))
                })
            })
            .flatten();
        let mut code = self.styles.code(xf.num_fmt);
        if let Some(e) = &effect {
            let d = &e.dxf;
            font.bold = d.bold.unwrap_or(font.bold);
            font.italic = d.italic.unwrap_or(font.italic);
            font.underline = d.underline.unwrap_or(font.underline);
            font.strike = d.strike.unwrap_or(font.strike);
            font.color = d.color.or(font.color);
            fill = d.fill.or(fill);
            sides.left = d.left.or(sides.left);
            sides.right = d.right.or(sides.right);
            sides.top = d.top.or(sides.top);
            sides.bottom = d.bottom.or(sides.bottom);
            code = d.num_fmt.as_deref().unwrap_or(code);
        }
        let mut base = self.text_style(&font);
        let (inlines, natural, plain): (Vec<Inline>, Align, String) = match data.map(|d| &d.v) {
            None | Some(CellV::Empty) => (Vec::new(), Align::Left, String::new()),
            Some(CellV::Num(n)) => {
                let shown = numfmt::format_number(code, *n, self.date1904);
                let text = shown.text.clone();
                (self.run(shown, &base), Align::Right, text)
            }
            Some(CellV::Bool(b)) => {
                let t = if *b { "TRUE" } else { "FALSE" };
                (
                    vec![Inline::Text {
                        text: t.into(),
                        style: base.clone(),
                    }],
                    Align::Center,
                    t.into(),
                )
            }
            Some(CellV::Err(e)) => (
                vec![Inline::Text {
                    text: e.clone(),
                    style: base.clone(),
                }],
                Align::Center,
                e.clone(),
            ),
            Some(CellV::Text(t)) => {
                let shown = numfmt::format_text(code, t);
                let text = shown.text.clone();
                (self.run(shown, &base), Align::Left, text)
            }
            Some(CellV::Str(i)) => match self.shared.get(*i) {
                None => (Vec::new(), Align::Left, String::new()),
                Some(s) if s.runs.is_empty() => {
                    let shown = numfmt::format_text(code, &s.text);
                    let text = shown.text.clone();
                    (self.run(shown, &base), Align::Left, text)
                }
                Some(s) => {
                    let mut out = Vec::new();
                    for (text, f) in &s.runs {
                        let st = match f {
                            Some(f) => {
                                let mut st = self.text_style(f);
                                if f.name.is_none() {
                                    st.font.clone_from(&base.font);
                                }
                                st
                            }
                            None => base.clone(),
                        };
                        out.push(Inline::Text {
                            text: text.clone(),
                            style: st,
                        });
                    }
                    (out, Align::Left, s.text.clone())
                }
            },
        };
        let empty = inlines.is_empty();
        let align = match xf.h {
            HAlign::General => natural,
            HAlign::Left | HAlign::Fill => Align::Left,
            HAlign::Center | HAlign::CenterContinuous => Align::Center,
            HAlign::Right => Align::Right,
            HAlign::Justify | HAlign::Distributed => Align::Justify,
        };
        // In a column held at its widest, long text wraps instead of being cut.
        let forced_wrap = !xf.wrap
            && xf.rotation == 0
            && self.fit.capped.contains(&c)
            && !self.fit.lone_rows.contains(&r)
            && matches!(data.map(|d| &d.v), Some(CellV::Str(_) | CellV::Text(_)))
            && text_width(&plain, font.size * self.scale, font.bold) > width - 6.0 * self.scale;
        let wrap = xf.wrap || forced_wrap;
        // Text with line breaks only breaks lines when the cell wraps.
        let mut inlines = split_lines(inlines, wrap);
        if xf.rotation == 255 {
            inlines = stack(inlines);
        } else if xf.rotation != 0 && !empty && !*warned_rot {
            *warned_rot = true;
        }
        base.size = base.size.map(|s| s.max(1.0));
        let indent = xf.indent as f32 * INDENT_PT * self.scale;
        let para = ParaStyle {
            align,
            indent_left: if align == Align::Left { indent } else { 0.0 },
            indent_right: if align == Align::Right { indent } else { 0.0 },
            ..ParaStyle::default()
        };
        // Excel never wraps a cell without "wrap text": the text stays on one
        // line and is cut at the cell's edge when nothing lets it spill.
        let natural_w = text_width(&plain, font.size * self.scale, font.bold) + indent;
        if !wrap && xf.rotation != 255 {
            no_break(&mut inlines);
        }
        let spill = (!empty
            && !wrap
            && xf.rotation == 0
            && align == Align::Left
            && matches!(data.map(|d| &d.v), Some(CellV::Str(_) | CellV::Text(_))))
        .then(|| text_width(&plain, font.size * self.scale, font.bold) + indent)
        .filter(|w| *w > width - 6.0);
        // Auto-fit height: one line per line of text, wrapped lines as they
        // break in the column.
        let lines: usize = if empty {
            0
        } else if xf.rotation == 255 {
            plain.chars().filter(|c| !c.is_whitespace()).count()
        } else if forced_wrap {
            let room = (width - (PAD.left + PAD.right) * self.scale - indent).max(1.0);
            wrapped_lines(&plain, room, font.size * self.scale, font.bold)
        } else if xf.wrap {
            let room = (width - (PAD.left + PAD.right) * self.scale - indent).max(1.0);
            plain
                .split('\n')
                .map(|l| {
                    let w = text_width(l, font.size * self.scale, font.bold);
                    ((w / room).ceil() as usize).max(1)
                })
                .sum()
        } else {
            1
        };
        // The default row height fits one line of the workbook's default
        // font; larger text needs proportionally more.
        // One line of default-size text needs no more than the row has.
        let base = self.styles.font(0).size.max(1.0);
        let need = if lines <= 1 && font.size <= base {
            0.0
        } else {
            lines.min(1000) as f32 * self.ws.default_row() * font.size / base
        };
        let num = match data.map(|d| &d.v) {
            Some(CellV::Num(n)) if !empty && xf.rotation == 0 => Some(NumFit {
                width: natural_w,
                size: font.size * self.scale,
                bold: font.bold,
                general: code.eq_ignore_ascii_case("general").then_some(*n),
            }),
            _ => None,
        };
        Pre {
            cell: Cell {
                blocks: if empty {
                    Vec::new()
                } else {
                    vec![Block::Para {
                        style: para,
                        inlines,
                    }]
                },
                fill,
                align,
                valign: xf.v.unwrap_or(VAlign::Bottom),
                ..Cell::default()
            },
            spill,
            need,
            forced_wrap,
            empty,
            num,
            sides: Sides {
                left: sides.left.map(|b| self.scaled(b)),
                right: sides.right.map(|b| self.scaled(b)),
                top: sides.top.map(|b| self.scaled(b)),
                bottom: sides.bottom.map(|b| self.scaled(b)),
            },
        }
    }

    fn scaled(&self, b: Border) -> Border {
        Border {
            width: (b.width * self.scale).max(0.25),
            color: b.color,
            style: b.style,
        }
    }

    /// Style of an empty cell: none (row and column styles are not tracked).
    fn row_col_style(&self) -> usize {
        0
    }

    fn run(&self, mut shown: Shown, base: &TextStyle) -> Vec<Inline> {
        if shown.text.is_empty() {
            return Vec::new();
        }
        shown.text.shrink_to_fit();
        let mut style = base.clone();
        if let Some(c) = shown.color {
            style.color = Some(c).filter(|c| *c != Color::BLACK);
        }
        vec![Inline::Text {
            text: shown.text,
            style,
        }]
    }
}

/// A number wider than its cell: General drops decimals to fit, as Excel
/// does; anything else is printed smaller, and only a cell too narrow to
/// hold it readably is filled with `#`.
fn fit_number(cell: &mut Cell, num: NumFit, room: f32) {
    if num.width <= room + 0.01 {
        return;
    }
    let Some(Block::Para { inlines, .. }) = cell.blocks.first_mut() else {
        return;
    };
    let Some(style) = inlines.iter().find_map(|i| match i {
        Inline::Text { style, .. } => Some(style.clone()),
        _ => None,
    }) else {
        return;
    };
    let shorter = num.general.filter(|n| n.is_finite()).and_then(|n| {
        (0..=9usize).rev().find_map(|k| {
            let s = format!("{n:.k$}");
            let s = if s.contains('.') {
                s.trim_end_matches('0').trim_end_matches('.').to_string()
            } else {
                s
            };
            (s != "-0" && text_width(&s, num.size, num.bold) <= room).then_some(s)
        })
    });
    if let Some(text) = shorter {
        *inlines = vec![Inline::Text { text, style }];
        return;
    }
    // A number or date is never cut: it is printed smaller.
    let size = num.size * room.max(0.0) / num.width.max(0.1) * 0.95;
    if size >= MIN_NUMBER_PT.min(num.size) {
        for i in inlines.iter_mut() {
            if let Inline::Text { text, style } = i {
                style.size = Some(size);
                *text = text.replace(' ', "\u{a0}");
            }
        }
        return;
    }
    let hash = text_width("#", num.size, num.bold).max(0.1);
    let n = ((room / hash).floor().max(1.0) as usize).min(255);
    *inlines = vec![Inline::Text {
        text: "#".repeat(n),
        style,
    }];
}

/// Turn newlines into line breaks (wrapping cells) or spaces.
fn split_lines(inlines: Vec<Inline>, wrap: bool) -> Vec<Inline> {
    let breaks = |i: &Inline| matches!(i, Inline::Text { text, .. } if text.contains(['\n', '\r']));
    if !inlines.iter().any(breaks) {
        return inlines;
    }
    let mut out = Vec::new();
    for i in inlines {
        match i {
            Inline::Text { text, style } if text.contains(['\n', '\r']) => {
                let text = text.replace("\r\n", "\n").replace('\r', "\n");
                if wrap {
                    for (k, line) in text.split('\n').enumerate() {
                        if k > 0 {
                            out.push(Inline::LineBreak);
                        }
                        if !line.is_empty() {
                            out.push(Inline::Text {
                                text: line.to_string(),
                                style: style.clone(),
                            });
                        }
                    }
                } else {
                    out.push(Inline::Text {
                        text: text.replace('\n', " "),
                        style,
                    });
                }
            }
            other => out.push(other),
        }
    }
    out.shrink_to_fit();
    out
}

/// Keep text on one line: spaces become no-break spaces.
fn no_break(inlines: &mut [Inline]) {
    for i in inlines {
        if let Inline::Text { text, .. } = i
            && text.contains(' ')
        {
            *text = text.replace(' ', "\u{a0}");
        }
    }
}

fn cell_no_break(cell: &mut Cell) {
    for b in &mut cell.blocks {
        if let Block::Para { inlines, .. } = b {
            no_break(inlines);
        }
    }
}

/// Stacked text (rotation 255): one character per line.
fn stack(inlines: Vec<Inline>) -> Vec<Inline> {
    let mut out = Vec::new();
    for i in inlines {
        match i {
            Inline::Text { text, style } => {
                for ch in text.chars().take(1000) {
                    if !out.is_empty() {
                        out.push(Inline::LineBreak);
                    }
                    out.push(Inline::Text {
                        text: ch.to_string(),
                        style: style.clone(),
                    });
                }
            }
            other => out.push(other),
        }
    }
    out
}

/// Pick the visible border of an edge shared by two cells: the heavier line.
fn edge(a: Option<Border>, b: Option<Border>, grid: bool) -> Border {
    match (a, b) {
        (Some(x), Some(y)) => {
            if y.width > x.width {
                y
            } else {
                x
            }
        }
        (Some(x), None) | (None, Some(x)) => x,
        (None, None) => {
            if grid {
                GRID
            } else {
                Border::NONE
            }
        }
    }
}

/// `v` cut into strictly ascending runs.
fn sorted_runs(v: &[u32]) -> Vec<&[u32]> {
    let mut runs = Vec::new();
    let mut start = 0;
    for i in 1..v.len() {
        if v.get(i) <= v.get(i - 1) {
            runs.push(v.get(start..i).unwrap_or_default());
            start = i;
        }
    }
    if start < v.len() {
        runs.push(v.get(start..).unwrap_or_default());
    }
    runs
}

/// The first index and count of the contiguous positions, across sorted
/// `runs` laid end to end, whose values fall in `lo..=hi`. With `join`, a
/// match that reaches the end of a run continues into the next run.
fn first_run_in(runs: &[&[u32]], lo: u32, hi: u32, join: bool) -> Option<(usize, usize)> {
    let mut offset = 0usize;
    let mut found: Option<(usize, usize)> = None;
    let mut open_end = false;
    for run in runs {
        let a = run.partition_point(|v| *v < lo);
        let b = run.partition_point(|v| *v <= hi).max(a);
        match found.as_mut() {
            None if a < b => {
                found = Some((offset + a, b - a));
                open_end = b == run.len();
                if !join {
                    break;
                }
            }
            None => {}
            Some((_, n)) => {
                if open_end && a == 0 && b > 0 {
                    *n += b;
                    open_end = b == run.len();
                } else {
                    break;
                }
            }
        }
        offset += run.len();
    }
    found
}

/// One table on one or more pages: title rows plus a run of body rows, over a band of columns.
fn build_table(
    prep: &Prep<'_>,
    title_rows: &[u32],
    body_rows: &[u32],
    cols: &[u32],
    widths: &[f32],
    warned_rot: &mut bool,
    ctx: &Ctx,
) -> Result<DocTable> {
    let rows: Vec<u32> = title_rows.iter().chain(body_rows).copied().collect();
    let nr = rows.len();
    let nc = cols.len();
    check_cells(ctx, (nr as u64).saturating_mul(nc as u64))?;
    // Lay out every grid cell.
    let mut grid: Vec<Option<Pre>> = Vec::with_capacity(nr * nc);
    for (ri, r) in rows.iter().enumerate() {
        for (ci, c) in cols.iter().enumerate() {
            let w = widths.get(ci).copied().unwrap_or(48.0);
            grid.push(Some(prep.pre(*r, *c, w, warned_rot)));
        }
        if ri.is_multiple_of(256) {
            ctx.check_cancelled()?;
        }
    }
    let at = |ri: usize, ci: usize| ri * nc + ci;
    // Spans: (row span, col span) at the anchor; covered cells are None.
    let mut spans: Vec<(u32, u32)> = vec![(1, 1); nr * nc];
    let mut covered = vec![false; nr * nc];
    // Merged cells. Title rows and body rows are separate runs for spans.
    // Rows run as titles then body, columns as title columns then the band;
    // each run is sorted, so a merge's positions are found by binary search.
    let row_runs: [&[u32]; 2] = [title_rows, body_rows];
    let col_runs = sorted_runs(cols);
    for (k, m) in prep.ws.merges.iter().enumerate() {
        if k.is_multiple_of(4096) {
            ctx.check_cancelled()?;
        }
        // Visible row positions inside the merge, within one run (titles or
        // body): spans never cross from one to the other.
        let (Some((r_first, rs)), Some((c_first, cs))) = (
            first_run_in(&row_runs, m.r0, m.r1, false),
            first_run_in(&col_runs, m.c0, m.c1, true),
        ) else {
            continue;
        };
        if covered.get(at(r_first, c_first)).copied().unwrap_or(true) {
            continue;
        }
        if rs * cs <= 1 {
            continue;
        }
        // The merged area shows the value of its top-left cell; when that
        // cell is hidden or off this band, the anchor shows it anyway.
        if let Some(Some(anchor)) = grid.get(at(r_first, c_first))
            && anchor.empty
            && let (Some(src_r), Some(src_c)) = (Some(m.r0), Some(m.c0))
            && (rows.get(r_first) != Some(&src_r) || cols.get(c_first) != Some(&src_c))
        {
            let w: f32 = widths.iter().skip(c_first).take(cs).sum();
            let mut moved = prep.pre(src_r, src_c, w, warned_rot);
            if let Some(Some(a)) = grid.get(at(r_first, c_first)) {
                moved.cell.fill = a.cell.fill.or(moved.cell.fill);
            }
            if let Some(slot) = grid.get_mut(at(r_first, c_first)) {
                *slot = Some(moved);
            }
        }
        // Outer borders come from the edge cells of the merge.
        let mut sides = grid
            .get(at(r_first, c_first))
            .and_then(Option::as_ref)
            .map(|p| p.sides)
            .unwrap_or_default();
        if let Some(Some(p)) = grid.get(at(r_first, c_first + cs - 1)) {
            sides.right = p.sides.right.or(sides.right);
        }
        if let Some(Some(p)) = grid.get(at(r_first + rs - 1, c_first)) {
            sides.bottom = p.sides.bottom.or(sides.bottom);
        }
        for ri in r_first..r_first + rs {
            for ci in c_first..c_first + cs {
                if (ri, ci) != (r_first, c_first)
                    && let Some(cv) = covered.get_mut(at(ri, ci))
                {
                    *cv = true;
                }
            }
        }
        if let Some(Some(p)) = grid.get_mut(at(r_first, c_first)) {
            p.sides = sides;
            p.spill = None;
        }
        if let Some(s) = spans.get_mut(at(r_first, c_first)) {
            *s = (rs as u32, cs as u32);
        }
    }
    // Text spilling into empty neighbours on the right, as Excel shows it.
    for ri in 0..nr {
        let mut ci = 0;
        while ci < nc {
            let i = at(ri, ci);
            let need = grid
                .get(i)
                .and_then(Option::as_ref)
                .filter(|_| !covered.get(i).copied().unwrap_or(true))
                .filter(|_| spans.get(i) == Some(&(1, 1)))
                .and_then(|p| p.spill.map(|w| (w, p.cell.fill)));
            let Some((need, fill)) = need else {
                ci += 1;
                continue;
            };
            let mut have = widths.get(ci).copied().unwrap_or(0.0);
            let mut span = 1usize;
            while have < need + 6.0 && ci + span < nc {
                let j = at(ri, ci + span);
                let ok = !covered.get(j).copied().unwrap_or(true)
                    && spans.get(j) == Some(&(1, 1))
                    && grid
                        .get(j)
                        .and_then(Option::as_ref)
                        .is_some_and(|p| p.empty && p.cell.fill == fill);
                if !ok {
                    break;
                }
                have += widths.get(ci + span).copied().unwrap_or(0.0);
                span += 1;
            }
            if span > 1 {
                let last_right = grid
                    .get(at(ri, ci + span - 1))
                    .and_then(Option::as_ref)
                    .and_then(|p| p.sides.right);
                for k in 1..span {
                    if let Some(cv) = covered.get_mut(at(ri, ci + k)) {
                        *cv = true;
                    }
                }
                if let Some(Some(p)) = grid.get_mut(i) {
                    p.sides.right = last_right;
                    if have >= need {
                        cell_no_break(&mut p.cell);
                    }
                }
                if let Some(s) = spans.get_mut(i) {
                    *s = (1, span as u32);
                }
            }
            ci += span;
        }
    }
    // Row heights: a custom height as stored; otherwise the stored (or
    // default) height grown to fit single-row cells, as Excel's auto-fit
    // (merged cells do not grow rows).
    let row_heights: Vec<f32> = rows
        .iter()
        .enumerate()
        .map(|(ri, r)| {
            let stored = prep.ws.row_pt(*r);
            let forced = (0..nc).any(|ci| {
                grid.get(at(ri, ci))
                    .and_then(Option::as_ref)
                    .is_some_and(|p| p.forced_wrap)
            });
            let h = if prep.ws.row_custom(*r) && !forced {
                stored.unwrap_or_else(|| prep.ws.default_row())
            } else {
                (0..nc)
                    .filter(|ci| {
                        !covered.get(at(ri, *ci)).copied().unwrap_or(true)
                            && spans.get(at(ri, *ci)).is_some_and(|s| s.0 == 1)
                    })
                    .filter_map(|ci| grid.get(at(ri, ci)).and_then(Option::as_ref))
                    .map(|p| p.need)
                    .fold(stored.unwrap_or_else(|| prep.ws.default_row()), f32::max)
            };
            (h.min(409.0) * prep.scale).max(0.5)
        })
        .collect();
    // Resolve every edge so neighbouring cells agree, before any cell is
    // moved out of the grid.
    let side_of = |grid: &[Option<Pre>], ri: usize, ci: usize| -> Option<Sides> {
        if ci >= nc {
            return None;
        }
        grid.get(at(ri, ci))
            .and_then(Option::as_ref)
            .map(|p| p.sides)
    };
    let g = prep.gridlines;
    for ri in 0..nr {
        for ci in 0..nc {
            let i = at(ri, ci);
            if covered.get(i).copied().unwrap_or(false) {
                continue;
            }
            let Some(me) = side_of(&grid, ri, ci) else {
                continue;
            };
            let (rs, cs) = spans.get(i).copied().unwrap_or((1, 1));
            let above = ri
                .checked_sub(1)
                .and_then(|r| side_of(&grid, r, ci))
                .and_then(|s| s.bottom);
            let left = ci
                .checked_sub(1)
                .and_then(|c| side_of(&grid, ri, c))
                .and_then(|s| s.right);
            let below = side_of(&grid, ri + rs as usize, ci).and_then(|s| s.top);
            let right = side_of(&grid, ri, ci + cs as usize).and_then(|s| s.left);
            let borders = CellBorders {
                top: Some(edge(me.top, above, g)),
                left: Some(edge(me.left, left, g)),
                bottom: Some(edge(me.bottom, below, g)),
                right: Some(edge(me.right, right, g)),
            };
            if let Some(Some(p)) = grid.get_mut(i) {
                p.cell.borders = borders;
            }
        }
        if ri.is_multiple_of(256) {
            ctx.check_cancelled()?;
        }
    }
    // Move cells out from the last row up, releasing the grid as it empties
    // so it and the finished rows are not both held whole.
    let mut out_rows: Vec<Vec<Cell>> = Vec::with_capacity(nr);
    for ri in (0..nr).rev() {
        let mut row = Vec::new();
        for ci in (0..nc).rev() {
            let i = at(ri, ci);
            let slot = grid.pop().flatten();
            if covered.get(i).copied().unwrap_or(false) {
                continue;
            }
            let (rs, cs) = spans.get(i).copied().unwrap_or((1, 1));
            let Some(p) = slot else {
                row.push(Cell::default());
                continue;
            };
            let mut cell = p.cell;
            if let Some(num) = p.num {
                let w: f32 = widths.iter().skip(ci).take(cs as usize).sum();
                fit_number(&mut cell, num, w - (PAD.left + PAD.right) * prep.scale);
            }
            cell.col_span = cs;
            cell.row_span = rs;
            row.push(cell);
        }
        row.reverse();
        out_rows.push(row);
        if ri.is_multiple_of(4096) {
            grid.shrink_to_fit();
        }
    }
    out_rows.reverse();
    Ok(DocTable {
        widths: widths.to_vec(),
        header_rows: title_rows.len(),
        rows: out_rows,
        borders: Some(TableBorders::default()),
        row_heights,
        inset: Some(Insets {
            top: PAD.top * prep.scale,
            right: PAD.right * prep.scale,
            bottom: PAD.bottom * prep.scale,
            left: PAD.left * prep.scale,
        }),
    })
}

/// Visible indexes in `lo..=hi` skipping hidden ones, capped at `cap` items.
fn visible(lo: u32, hi: u32, hidden: impl Fn(u32) -> bool, cap: usize) -> Vec<u32> {
    let mut out = Vec::new();
    let mut i = lo;
    while i <= hi && out.len() < cap {
        if !hidden(i) {
            out.push(i);
        }
        if i == u32::MAX {
            break;
        }
        i += 1;
    }
    out
}

struct SheetOut {
    page: PageSetup,
    blocks: Vec<Block>,
    hf: HeadFoot,
}

/// A sheet's `<headerFooter>` strings as Excel uses them.
#[derive(Debug, Clone, Default, PartialEq)]
struct HeadFoot {
    header: String,
    footer: String,
    /// First-page header and footer, with `differentFirst`.
    first: Option<(String, String)>,
    /// Even-page header and footer, with `differentOddEven`.
    even: Option<(String, String)>,
}

impl HeadFoot {
    fn of(ws: &Ws) -> Self {
        let pair = |h: &Option<String>, f: &Option<String>| {
            (h.clone().unwrap_or_default(), f.clone().unwrap_or_default())
        };
        Self {
            header: ws.header.clone(),
            footer: ws.footer.clone(),
            first: ws
                .different_first
                .then(|| pair(&ws.first_header, &ws.first_footer)),
            even: ws
                .different_odd_even
                .then(|| pair(&ws.even_header, &ws.even_footer)),
        }
    }
}

/// A sheet's header and footer blocks, with its own `&A` sheet name.
#[derive(Debug, Clone, PartialEq)]
struct Furniture {
    header: Vec<Block>,
    footer: Vec<Block>,
    first: Option<(Vec<Block>, Vec<Block>)>,
    even: Option<(Vec<Block>, Vec<Block>)>,
}

impl Furniture {
    fn new(hf: &HeadFoot, sheet: &str, file: &str, ctx: &Ctx, size: f32) -> Self {
        let make = |src: &str| furniture(header_footer(src, sheet, file, ctx, size));
        let pair = |(h, f): &(String, String)| (make(h), make(f));
        Self {
            header: make(&hf.header),
            footer: make(&hf.footer),
            first: hf.first.as_ref().map(pair),
            even: hf.even.as_ref().map(pair),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn layout_sheet(
    ctx: &Ctx,
    name: &str,
    ws: &Ws,
    styles: &Styles,
    shared: &[SharedStr],
    date1904: bool,
    areas: Option<Vec<Rect>>,
    titles: Option<Vec<Rect>>,
    opts: &PrintOpts,
    dxfs: &[condfmt::Dxf],
    warned: &mut Warned,
) -> Result<Option<SheetOut>> {
    let mut index: HashMap<(u32, u32), usize> = HashMap::with_capacity(ws.cells.len());
    let mut used: Option<Rect> = None;
    for (i, (r, c, d)) in ws.cells.iter().enumerate() {
        index.insert((*r, *c), i);
        let shows = !matches!(d.v, CellV::Empty) || styles.visible_empty(d.style);
        if shows {
            used = Some(match used {
                None => Rect {
                    r0: *r,
                    c0: *c,
                    r1: *r,
                    c1: *c,
                },
                Some(u) => Rect {
                    r0: u.r0.min(*r),
                    c0: u.c0.min(*c),
                    r1: u.r1.max(*r),
                    c1: u.c1.max(*c),
                },
            });
        }
    }
    // Merges with content extend the used range.
    if let Some(u) = used.as_mut() {
        for m in &ws.merges {
            if index.contains_key(&(m.r0, m.c0)) {
                u.r1 = u.r1.max(m.r1.min(u.r1.saturating_add(1000)));
                u.c1 = u.c1.max(m.c1.min(u.c1.saturating_add(100)));
            }
        }
    }
    let declared = areas.is_some() || titles.is_some();
    let areas: Vec<Rect> = match areas {
        Some(a) => {
            // Clip whole rows and columns to the used range.
            a.into_iter()
                .filter_map(|r| {
                    let u = used?;
                    let full_rows = r.r0 == 0 && r.r1 == MAX_ROWS - 1;
                    let full_cols = r.c0 == 0 && r.c1 == MAX_COLS - 1;
                    Some(Rect {
                        r0: r.r0,
                        c0: r.c0,
                        r1: if full_rows { u.r1 } else { r.r1 },
                        c1: if full_cols { u.c1 } else { r.c1 },
                    })
                })
                .collect()
        }
        None => used.into_iter().collect(),
    };
    if areas.is_empty() {
        return Ok(None);
    }
    let (mut title_rows_r, mut title_cols_r) = (None, None);
    for t in titles.unwrap_or_default() {
        if t.c0 == 0 && t.c1 == MAX_COLS - 1 {
            title_rows_r = Some((t.r0, t.r1.min(t.r0.saturating_add(100))));
        } else if t.r0 == 0 && t.r1 == MAX_ROWS - 1 {
            title_cols_r = Some((t.c0, t.c1.min(t.c0.saturating_add(50))));
        }
    }
    // A setup someone chose is followed as saved. A sheet with none (or only
    // a writer's defaults) is made readable: wide ones turn landscape and fit.
    // Spreadsheet programs write a `pageSetup` with their defaults into every
    // file, so only something that differs from them counts.
    let has_setup = declared
        || ws.fit_to_page
        || ws.page.scale != 100
        || ws.page.landscape
        || ws.grid
        || ws.headings
        || ws.h_center
        || !ws.row_breaks.is_empty()
        || !ws.col_breaks.is_empty();
    let mode = match opts.scaling.as_str() {
        "auto" if has_setup => Scaling::Saved,
        "auto" => Scaling::Readable,
        "actual" => Scaling::Percent(100),
        "percent" => Scaling::Percent(opts.scale),
        "fit-page" => Scaling::FitPage,
        _ => Scaling::FitWidth,
    };
    let fit = fit_columns(ctx, &opts.column_widths, ws, styles, shared, date1904)?;
    let headings = switch(&opts.headings, ws.headings);
    let headings_w = if headings { HEADINGS_W } else { 0.0 };
    // The widest area decides the orientation.
    let widest_area = areas
        .iter()
        .map(|a| {
            (a.c0..=a.c1.min(a.c0.saturating_add(2000)))
                .filter(|c| !ws.col_hidden(*c))
                .map(|c| fit.pt(ws, c))
                .sum::<f32>()
        })
        .fold(0.0f32, f32::max)
        + headings_w;
    let (pw, ph) = paper_points(&opts.paper).unwrap_or_else(|| paper(ws.page.paper));
    let m = &ws.margins;
    let (left, right, top, bottom) = match margin_points(&opts.margins) {
        Some(v) => (v, v, v, v),
        None => (
            m.left * PT_PER_INCH,
            m.right * PT_PER_INCH,
            m.top * PT_PER_INCH,
            m.bottom * PT_PER_INCH,
        ),
    };
    let landscape = match opts.orientation.as_str() {
        "portrait" => false,
        "landscape" => true,
        _ if has_setup => ws.page.landscape,
        _ => widest_area > pw - left - right,
    };
    let (pw, ph) = if landscape { (ph, pw) } else { (pw, ph) };
    let usable_w = (pw - left - right).max(72.0);
    let usable_h = (ph - top - bottom).max(72.0);
    let cap = cell_cap(ctx).min(usize::MAX as u64) as usize;
    let mut blocks: Vec<Block> = Vec::new();
    let mut page = PageSetup {
        width: pw,
        height: ph,
        margin_top: top,
        margin_right: right,
        margin_bottom: bottom,
        margin_left: left,
        columns: 1,
    };
    let mut first_area = true;
    for area in areas {
        let rows_total = u64::from(area.r1 - area.r0 + 1) - ws.hidden_rows_in(area.r0, area.r1);
        let cols_total = u64::from(area.c1 - area.c0 + 1) - ws.hidden_cols_in(area.c0, area.c1);
        // Sparse: far more grid than cells, or tens of thousands of rows
        // around a handful of cells (empty rows that only set a height).
        let cells_n = ws.cells.len() as u64;
        let sparse = rows_total.saturating_mul(cols_total)
            > cells_n.saturating_mul(64).max(1_000_000)
            || rows_total > cells_n.saturating_mul(64).max(10_000);
        let (rows, cols): (Vec<u32>, Vec<u32>) = if sparse {
            if !warned.sparse {
                warned.sparse = true;
                ctx.warn(
                    "W-SHEET-PRINT-SPARSE",
                    format!(
                        "sheet `{name}` prints a {rows_total} x {cols_total} range holding few cells; empty rows and columns were left out"
                    ),
                );
            }
            let mut rs: Vec<u32> = Vec::new();
            let mut cs: Vec<u32> = Vec::new();
            for (r, c, d) in &ws.cells {
                let shows = !matches!(d.v, CellV::Empty) || styles.visible_empty(d.style);
                if shows
                    && (area.r0..=area.r1).contains(r)
                    && (area.c0..=area.c1).contains(c)
                    && !ws.row_hidden(*r)
                    && !ws.col_hidden(*c)
                {
                    rs.push(*r);
                    cs.push(*c);
                }
            }
            rs.sort_unstable();
            rs.dedup();
            cs.sort_unstable();
            cs.dedup();
            (rs, cs)
        } else {
            check_cells(ctx, rows_total.saturating_mul(cols_total))?;
            (
                visible(area.r0, area.r1, |r| ws.row_hidden(r), cap),
                visible(area.c0, area.c1, |c| ws.col_hidden(c), cap),
            )
        };
        if rows.is_empty() || cols.is_empty() {
            continue;
        }
        let saved_titles: Vec<u32> = title_rows_r
            .map(|(a, b)| visible(a, b, |r| ws.row_hidden(r), 200))
            .unwrap_or_default();
        let title_rows: Vec<u32> = match opts.repeat_header.as_str() {
            "off" => Vec::new(),
            "on" if saved_titles.is_empty() => {
                let n = ws.frozen_rows.max(1) as usize;
                rows.iter().copied().take(n).collect()
            }
            "auto" if saved_titles.is_empty() && !has_setup => {
                if ws.frozen_rows > 0 {
                    rows.iter()
                        .copied()
                        .take_while(|r| *r < ws.frozen_rows)
                        .collect()
                } else if looks_like_header(ws, &index, &rows, &cols) {
                    rows.first().copied().into_iter().collect()
                } else {
                    Vec::new()
                }
            }
            _ => saved_titles,
        };
        let title_cols: Vec<u32> = title_cols_r
            .map(|(a, b)| visible(a, b, |c| ws.col_hidden(c), 100))
            .unwrap_or_default();
        // Title runs come from `visible`, so they are sorted.
        let body_rows: Vec<u32> = rows
            .iter()
            .copied()
            .filter(|r| title_rows.binary_search(r).is_err())
            .collect();
        let body_cols: Vec<u32> = cols
            .iter()
            .copied()
            .filter(|c| title_cols.binary_search(c).is_err())
            .collect();
        let natural_w: f32 = cols.iter().map(|c| fit.pt(ws, *c)).sum::<f32>() + headings_w;
        let row_pt = |r: u32| -> f32 { ws.row_pt(r).unwrap_or_else(|| ws.default_row()) };
        let natural_h: f32 = rows.iter().map(|r| row_pt(*r)).sum::<f32>()
            + if headings { ws.default_row() } else { 0.0 };
        // Fitted sizes leave a hair of room so rounding cannot spill a page.
        let across = |n: f32| usable_w * n / natural_w.max(1.0) * 0.998;
        let down = |n: f32| usable_h * n / natural_h.max(1.0) * 0.995;
        let scale = match mode {
            Scaling::Saved if ws.fit_to_page => {
                let sw = if ws.page.fit_w > 0 {
                    usable_w * ws.page.fit_w as f32 / natural_w.max(1.0)
                } else {
                    1.0
                };
                let sh = if ws.page.fit_h > 0 {
                    usable_h * ws.page.fit_h as f32 / natural_h.max(1.0)
                } else {
                    1.0
                };
                sw.min(sh).clamp(0.1, 1.0)
            }
            Scaling::Saved => ws.page.scale as f32 / 100.0,
            // Never below half size: past that, columns go on further pages.
            Scaling::Readable => across(1.0).clamp(0.5, 1.0),
            Scaling::FitWidth => across(1.0).clamp(0.05, 1.0),
            Scaling::FitPage => across(1.0).min(down(1.0)).clamp(0.02, 1.0),
            Scaling::Percent(p) => p as f32 / 100.0,
        };
        // Columns go over several pages at the floor: print them as large as
        // that same number of pages allows.
        let scale = if matches!(mode, Scaling::Readable) && across(1.0) < scale {
            let count = |s: f32| {
                let title: f32 = title_cols.iter().map(|c| fit.pt(ws, *c) * s).sum::<f32>()
                    + headings_w * s.max(0.5);
                let (mut n, mut w, mut any) = (1usize, title, false);
                for c in &body_cols {
                    let cw = fit.pt(ws, *c) * s;
                    if any && w + cw > usable_w + 0.5 {
                        n = n.saturating_add(1);
                        w = title;
                    }
                    w += cw;
                    any = true;
                }
                n
            };
            let pages = count(scale);
            (1..=10u8)
                .rev()
                .map(|k| scale + f32::from(k) * 0.05)
                .find(|s| *s <= 1.0 && count(*s) == pages)
                .unwrap_or(scale)
        } else {
            scale
        };
        // Page breaks set by hand belong to the saved setup and to real sizes.
        let keep_col_breaks = matches!(mode, Scaling::Saved | Scaling::Percent(_));
        let keep_row_breaks = !matches!(mode, Scaling::FitPage);
        let width_of = |c: u32| fit.pt(ws, c) * scale;
        // Column bands that fit the page width, honouring manual breaks.
        let title_w: f32 =
            title_cols.iter().map(|c| width_of(*c)).sum::<f32>() + headings_w * scale.max(0.5);
        let mut bands: Vec<Vec<u32>> = Vec::new();
        let mut band: Vec<u32> = Vec::new();
        let mut w = title_w;
        for c in &body_cols {
            let cw = width_of(*c);
            let forced =
                keep_col_breaks && ws.col_breaks.binary_search(c).is_ok() && !band.is_empty();
            if (!band.is_empty() && w + cw > usable_w + 0.5) || forced {
                bands.push(std::mem::take(&mut band));
                w = title_w;
            }
            band.push(*c);
            w += cw;
        }
        if !band.is_empty() || bands.is_empty() {
            bands.push(band);
        }
        // Row segments: manual breaks, then, for over-then-down order, pages.
        let mut segments: Vec<Vec<u32>> = Vec::new();
        let mut seg: Vec<u32> = Vec::new();
        for (k, r) in body_rows.iter().enumerate() {
            if k.is_multiple_of(4096) {
                ctx.check_cancelled()?;
            }
            if keep_row_breaks
                && *r > 0
                && ws.row_breaks.binary_search(r).is_ok()
                && !seg.is_empty()
            {
                segments.push(std::mem::take(&mut seg));
            }
            seg.push(*r);
        }
        if !seg.is_empty() || segments.is_empty() {
            segments.push(seg);
        }
        if ws.page.over_then_down && bands.len() > 1 {
            let title_h: f32 = title_rows.iter().map(|r| row_pt(*r) * scale).sum();
            let avail = (usable_h - title_h).max(ws.default_row());
            let mut paged = Vec::new();
            for s in segments {
                let mut cur = Vec::new();
                let mut h = 0.0;
                for r in s {
                    let rh = row_pt(r) * scale;
                    if h + rh > avail && !cur.is_empty() {
                        paged.push(std::mem::take(&mut cur));
                        h = 0.0;
                    }
                    cur.push(r);
                    h += rh;
                }
                if !cur.is_empty() {
                    paged.push(cur);
                }
            }
            segments = paged;
        }
        // Page budget, before any table is built: fill pages with the real
        // row heights (never thinner than MIN_EST_ROW_PT), once per column
        // band, and add it to the running total over all areas and sheets.
        let est_pages = {
            let title_h: f32 = title_rows.iter().map(|r| row_pt(*r) * scale).sum();
            let avail = (usable_h - title_h).max(MIN_EST_ROW_PT);
            let mut pages = 0u64;
            for s in &segments {
                let mut h = 0.0f32;
                let mut any = false;
                for (k, r) in s.iter().enumerate() {
                    if k.is_multiple_of(4096) {
                        ctx.check_cancelled()?;
                    }
                    let rh = (row_pt(*r) * scale).max(MIN_EST_ROW_PT);
                    if any && h + rh > avail {
                        pages = pages.saturating_add(1);
                        h = 0.0;
                    }
                    h += rh;
                    any = true;
                }
                pages = pages.saturating_add(1);
            }
            pages.saturating_mul(bands.len() as u64)
        };
        warned.pages = warned.pages.saturating_add(est_pages);
        ctx.limits.check_pages(warned.pages)?;
        // Centre horizontally by widening the margins.
        if ws.h_center && first_area {
            let widest = bands
                .iter()
                .map(|b| title_w + b.iter().map(|c| width_of(*c)).sum::<f32>())
                .fold(0.0f32, f32::max);
            let extra = ((usable_w - widest) / 2.0).max(0.0);
            page.margin_left += extra;
            page.margin_right += extra;
        }
        let emit = |blocks: &mut Vec<Block>, t: DocTable| {
            if !blocks.is_empty() {
                blocks.push(Block::PageBreak);
            }
            blocks.push(Block::Table(t));
        };
        let prep = Prep {
            ws,
            styles,
            shared,
            date1904,
            index: std::mem::take(&mut index),
            scale,
            gridlines: switch(&opts.gridlines, ws.grid),
            fit: &fit,
            dxfs,
        };
        let order: Vec<(usize, usize)> = if ws.page.over_then_down {
            (0..segments.len())
                .flat_map(|s| (0..bands.len()).map(move |b| (s, b)))
                .collect()
        } else {
            (0..bands.len())
                .flat_map(|b| (0..segments.len()).map(move |s| (s, b)))
                .collect()
        };
        for (n, (s, b)) in order.into_iter().enumerate() {
            ctx.check_cancelled()?;
            let (Some(seg), Some(band)) = (segments.get(s), bands.get(b)) else {
                continue;
            };
            let cols: Vec<u32> = title_cols.iter().chain(band.iter()).copied().collect();
            let widths: Vec<f32> = cols.iter().map(|c| width_of(*c)).collect();
            let mut t = build_table(
                &prep,
                &title_rows,
                seg,
                &cols,
                &widths,
                &mut warned.rotation,
                ctx,
            )?;
            if headings {
                add_headings(&mut t, &title_rows, seg, &cols, scale, ws.default_row());
            }
            emit(&mut blocks, t);
            if n.is_multiple_of(16) {
                ctx.progress(n as u64, 0, "page");
            }
        }
        index = prep.index;
        first_area = false;
    }
    if blocks.is_empty() {
        return Ok(None);
    }
    Ok(Some(SheetOut {
        page,
        blocks,
        hf: HeadFoot::of(ws),
    }))
}

/// Row numbers and column letters, as `printOptions headings` prints them.
pub(crate) fn add_headings(
    t: &mut DocTable,
    title_rows: &[u32],
    body: &[u32],
    cols: &[u32],
    scale: f32,
    row_pt: f32,
) {
    let gray = Some(Color::rgba8(0xF2, 0xF2, 0xF2, 255));
    let line = Some(Border {
        width: 0.25,
        color: None,
        style: BorderStyle::Solid,
    });
    let style = TextStyle {
        size: Some(DEFAULT_SIZE * scale * 0.9),
        ..TextStyle::default()
    };
    let label = |text: String| Cell {
        blocks: vec![Block::Para {
            style: ParaStyle {
                align: Align::Center,
                ..ParaStyle::default()
            },
            inlines: vec![Inline::Text {
                text,
                style: style.clone(),
            }],
        }],
        fill: gray,
        align: Align::Center,
        valign: VAlign::Middle,
        borders: CellBorders {
            top: line,
            right: line,
            bottom: line,
            left: line,
        },
        ..Cell::default()
    };
    let rows: Vec<u32> = title_rows.iter().chain(body).copied().collect();
    for (row, r) in t.rows.iter_mut().zip(rows) {
        row.insert(0, label((r + 1).to_string()));
    }
    let mut head = vec![label(String::new())];
    head.extend(
        cols.iter()
            .map(|c| label(crate::table::column_letters(*c as usize))),
    );
    t.rows.insert(0, head);
    if !t.row_heights.is_empty() {
        t.row_heights.insert(0, row_pt * scale);
    }
    t.header_rows += 1;
    t.widths.insert(0, HEADINGS_W * scale.max(0.5));
}

/// How a sheet is sized on paper.
#[derive(Debug, Clone, Copy)]
enum Scaling {
    /// As the workbook's page setup says.
    Saved,
    /// No setup to follow: fit the width, down to half size.
    Readable,
    FitWidth,
    FitPage,
    Percent(u32),
}

/// Width of the row-number column.
const HEADINGS_W: f32 = 28.0;

/// The first printed row reads as a header: at least two cells, all text, over
/// rows that hold something else.
fn looks_like_header(
    ws: &Ws,
    index: &HashMap<(u32, u32), usize>,
    rows: &[u32],
    cols: &[u32],
) -> bool {
    let value = |r: u32, c: u32| {
        index
            .get(&(r, c))
            .and_then(|i| ws.cells.get(*i))
            .map(|(_, _, d)| &d.v)
    };
    let is_text = |v: &CellV| matches!(v, CellV::Str(_) | CellV::Text(_));
    let Some(first) = rows.first().copied() else {
        return false;
    };
    let mut texts = 0usize;
    for c in cols.iter().take(256) {
        match value(first, *c) {
            None | Some(CellV::Empty) => {}
            Some(v) if is_text(v) => texts += 1,
            Some(_) => return false,
        }
    }
    texts >= 2
        && rows.iter().skip(1).take(20).any(|r| {
            cols.iter()
                .take(256)
                .any(|c| matches!(value(*r, *c), Some(CellV::Num(_) | CellV::Bool(_))))
        })
}

#[derive(Default)]
struct Warned {
    sparse: bool,
    rotation: bool,
    /// Estimated pages so far, over every print area of every sheet.
    pages: u64,
}

// ---------------------------------------------------------------- workbook

/// Read an XLSX package and lay out every visible sheet as Excel prints it.
pub(crate) fn xlsx_to_doc(ctx: &Ctx, blob: &oxi_core::Blob, opts: &PrintOpts) -> Result<Doc> {
    let mut pkg = Package::open(ctx, &blob.data)?;
    let wb = read_workbook(ctx, &mut pkg)?;
    let wb_text = pkg.read_text(ctx, &wb.path)?.unwrap_or_default();
    let (states, names) = workbook_extras(ctx, &wb_text, &wb.path)?;
    let mut theme = Theme::default();
    for rel in &wb.rels {
        if !rel.external && rel.kind.ends_with("/theme") {
            let path = resolve_target(&wb.path, &rel.target);
            if let Some(t) = pkg.read_text(ctx, &path)? {
                theme = parse_theme(ctx, &t, &path)?;
            }
        }
    }
    let mut styles = Styles::default();
    let mut styles_text = None;
    let mut shared_text = None;
    for rel in &wb.rels {
        if rel.external {
            continue;
        }
        let path = resolve_target(&wb.path, &rel.target);
        if rel.kind.ends_with("/styles") {
            styles_text = pkg.read_text(ctx, &path)?.map(|t| (t, path));
        } else if rel.kind.ends_with("/sharedStrings") {
            shared_text = pkg.read_text(ctx, &path)?.map(|t| (t, path));
        }
    }
    if let Some((t, path)) = &styles_text {
        styles = parse_styles(ctx, t, path, theme.clone())?;
    }
    let pal = Palette {
        theme,
        indexed: default_indexed(),
    };
    let dxfs = match &styles_text {
        Some((t, path)) => condfmt::parse_dxfs(ctx, t, path, &|e| pal.color(e, path))?,
        None => Vec::new(),
    };
    let shared = match &shared_text {
        Some((t, path)) => parse_shared(ctx, t, path, &pal)?,
        None => Vec::new(),
    };
    drop(shared_text);
    // `&F` prints the file name only (`&Z`, the folder, is never printed), so
    // a blob named with a path does not leak it.
    let file = blob
        .name
        .as_deref()
        .and_then(|n| n.rsplit(['/', '\\']).find(|p| !p.is_empty()))
        .unwrap_or("Book1.xlsx")
        .chars()
        .take(255)
        .collect::<String>();
    let base_size = styles.fonts.first().map_or(DEFAULT_SIZE, |f| f.size);
    let mut warned = Warned::default();
    let mut outs: Vec<(String, SheetOut)> = Vec::new();
    let total = wb.sheets.len() as u64;
    let sheet_names: Vec<&str> = wb.sheets.iter().map(|(n, ..)| n.as_str()).collect();
    let picked = pick_sheets(opts.sheets.as_deref(), &sheet_names)?;
    for (i, (name, path, is_ws)) in wb.sheets.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, total, "sheet");
        // A sheet asked for by name prints even when it is hidden.
        let wanted = match &picked {
            Some(p) => p.binary_search(&i).is_ok(),
            None => !states.get(i).is_some_and(|hidden| *hidden),
        };
        if !wanted {
            continue;
        }
        let Some(path) = path.as_ref().filter(|_| *is_ws) else {
            ctx.warn(
                "W-SHEET-SKIPPED",
                format!("sheet `{name}` is not a worksheet (a chart sheet or a broken link) and was not printed"),
            );
            continue;
        };
        let text = pkg.read_text(ctx, path)?.ok_or_else(|| {
            OxiError::corrupt(
                "E-SHEET-XLSX",
                format!("worksheet part `{path}` for sheet `{name}` is missing"),
            )
        })?;
        let mut ws = parse_ws(ctx, &text, path).map_err(|e| e.at_page(i as u64 + 1))?;
        ws.conditional = condfmt::parse(ctx, &text, path, &|e| pal.color(e, path), &|r| {
            parse_range(r).map(|r| condfmt::Area {
                r0: r.r0,
                c0: r.c0,
                r1: r.r1,
                c1: r.c1,
            })
        })?;
        drop(text);
        if !ws.conditional.is_empty() {
            let cells = ws
                .cells
                .iter()
                .map(|(r, c, d)| (*r, *c, value_of(d, &shared)));
            let count = ws.cells.len();
            ws.conditional.prepare(ctx, name, cells, count)?;
        }
        if ws.has_drawing {
            ctx.warn(
                "W-SHEET-PRINT-DRAWING",
                format!("sheet `{name}` has charts, pictures or shapes, which are not printed"),
            );
        }
        let local = |kind: &str| -> Option<String> {
            names
                .iter()
                .find(|(n, sheet, _)| n.eq_ignore_ascii_case(kind) && *sheet == Some(i))
                .map(|(_, _, f)| f.clone())
        };
        let areas = match local("_xlnm.Print_Area") {
            Some(f) => match parse_areas(&f) {
                Some(a) => Some(a),
                None => {
                    ctx.warn(
                        "W-SHEET-PRINT-AREA",
                        format!("sheet `{name}` has a print area `{}` that is not a valid range; the used range was printed", f.chars().take(64).collect::<String>()),
                    );
                    None
                }
            },
            None => None,
        };
        let titles = local("_xlnm.Print_Titles").and_then(|f| {
            let t = parse_areas(&f);
            if t.is_none() {
                ctx.warn(
                    "W-SHEET-PRINT-TITLES",
                    format!("sheet `{name}` has print titles that are not a valid range; they were ignored"),
                );
            }
            t
        });
        if let Some(out) = layout_sheet(
            ctx,
            name,
            &ws,
            &styles,
            &shared,
            wb.date1904,
            areas,
            titles,
            opts,
            &dxfs,
            &mut warned,
        )
        .map_err(|e| e.at_page(i as u64 + 1))?
        {
            outs.push((name.clone(), out));
        }
    }
    if warned.rotation {
        ctx.warn(
            "W-SHEET-PRINT-ROTATION",
            "rotated cell text was printed horizontally",
        );
    }
    let mut doc = Doc::default();
    let Some((first_name, first)) = outs.first() else {
        doc.blocks.push(Block::Para {
            style: ParaStyle::default(),
            inlines: Vec::new(),
        });
        return Ok(doc);
    };
    doc.page = first.page;
    // The document model has one set of headers and footers for the whole
    // document (first page, even pages, the rest), and its page fields count
    // the whole document. Each sheet's own headers are used when they all
    // print alike; otherwise the first printed sheet's serve every page.
    let size = base_size.min(DEFAULT_SIZE) * 0.9;
    let furn: Vec<Furniture> = outs
        .iter()
        .map(|(name, o)| Furniture::new(&o.hf, name, &file, ctx, size))
        .collect();
    let Some(main) = furn.first() else {
        return Ok(doc);
    };
    let differing: Vec<&str> = outs
        .iter()
        .zip(&furn)
        .skip(1)
        .filter(|(_, f)| *f != main)
        .map(|((n, _), _)| n.as_str())
        .collect();
    if !differing.is_empty() {
        let mut list: Vec<String> = differing
            .iter()
            .take(5)
            .map(|n| format!("`{}`", n.chars().take(64).collect::<String>()))
            .collect();
        if differing.len() > 5 {
            list.push(format!("and {} more", differing.len() - 5));
        }
        ctx.warn(
            "W-SHEET-PRINT-HEADERS",
            format!(
                "sheets {} have their own headers or footers, which the document model cannot hold per sheet; \
                 sheet `{}`'s are used on every page",
                list.join(", "),
                first_name.chars().take(64).collect::<String>()
            ),
        );
    } else if outs.len() > 1 && main.first.is_some() {
        ctx.warn(
            "W-SHEET-PRINT-HEADERS",
            "the first-page header and footer print on the document's first page only, not on each sheet's first page",
        );
    }
    doc.header = main.header.clone();
    doc.footer = main.footer.clone();
    if let Some((h, f)) = &main.first {
        doc.header_first = Some(h.clone());
        doc.footer_first = Some(f.clone());
    }
    if let Some((h, f)) = &main.even {
        doc.header_even = Some(h.clone());
        doc.footer_even = Some(f.clone());
    }
    for (k, (_, out)) in outs.into_iter().enumerate() {
        if k > 0 {
            doc.blocks.push(Block::Para {
                style: ParaStyle {
                    section_start: Some(out.page),
                    ..ParaStyle::default()
                },
                inlines: Vec::new(),
            });
        }
        doc.blocks.extend(out.blocks);
    }
    if opts.page_numbers {
        add_page_numbers(&mut doc);
    }
    Ok(doc)
}

/// Sheet visibility (true when hidden) and defined names
/// `(name, local sheet index, formula)` from the workbook part.
type Names = Vec<(String, Option<usize>, String)>;
fn workbook_extras(ctx: &Ctx, text: &str, what: &str) -> Result<(Vec<bool>, Names)> {
    let mut x = XmlReader::new(ctx, text, what);
    let mut hidden = Vec::new();
    let mut names: Names = Vec::new();
    let mut cur: Option<(String, Option<usize>, String)> = None;
    loop {
        match x.next()? {
            X::Start(e) | X::Empty(e) => match local(&e).as_slice() {
                b"sheet" => {
                    let state = attr(&e, "state", what)?.unwrap_or_default();
                    hidden.push(state == "hidden" || state == "veryHidden");
                }
                b"definedName" => {
                    let name = attr(&e, "name", what)?.unwrap_or_default();
                    let sheet = attr(&e, "localSheetId", what)?
                        .and_then(|v| v.trim().parse::<usize>().ok());
                    cur = Some((name, sheet, String::new()));
                }
                _ => {}
            },
            X::Text(t) => {
                if let Some(c) = cur.as_mut()
                    && c.2.len() < 8192
                {
                    c.2.push_str(&t);
                }
            }
            X::End => {
                if let Some(c) = cur.take() {
                    names.push(c);
                    check_cells(ctx, names.len() as u64)?;
                }
            }
            X::Eof => break,
        }
    }
    Ok((hidden, names))
}

/// `sheet.convert.xlsx-doc`
pub(crate) struct XlsxToDoc;
impl Tool for XlsxToDoc {
    fn id(&self) -> &'static str {
        "sheet.convert.xlsx-doc"
    }
    fn summary(&self) -> &'static str {
        "Lay an XLSX workbook out as Excel prints it: formats, styles and print settings"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Format(XLSX), Kind::Ir(IrKind::Doc), Role::Convert)
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Cell values become formatted text; formulas, charts and pictures are dropped.
        Cost::LOSSY
    }
    fn options(&self) -> &'static OptionSchema {
        printopts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &oxi_core::Options) -> Result<Vec<Value>> {
        let blob = one_blob(inputs)?;
        // Called directly, a tool gets no options at all: that is the defaults.
        let opts = if opts.as_map().is_empty() {
            PrintOpts::default()
        } else {
            PrintOpts::from_options(opts)?
        };
        Ok(vec![xlsx_to_doc(ctx, &blob, &opts)?.into()])
    }
}

/// The share of a cell an Excel fill pattern inks with its pattern colour (pattern pixels in its 8×8 tile).
fn pattern_ink(p: &str) -> Option<f32> {
    Some(match p {
        "gray0625" => 0.0625,
        "gray125" => 0.125,
        "lightGray" | "lightHorizontal" | "lightVertical" | "lightDown" | "lightUp" => 0.25,
        "lightTrellis" => 0.375,
        "lightGrid" => 0.4375,
        "mediumGray" | "darkHorizontal" | "darkVertical" | "darkDown" | "darkUp" => 0.5,
        "darkGray" | "darkGrid" | "darkTrellis" => 0.75,
        _ => return None,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn ranges_and_areas() {
        assert_eq!(
            parse_range("$A$1:$F$20"),
            Some(Rect {
                r0: 0,
                c0: 0,
                r1: 19,
                c1: 5
            })
        );
        assert_eq!(
            parse_range("$1:$3").map(|r| (r.r0, r.r1, r.c1)),
            Some((0, 2, MAX_COLS - 1))
        );
        assert_eq!(
            parse_range("$B:$C").map(|r| (r.c0, r.c1, r.r1)),
            Some((1, 2, MAX_ROWS - 1))
        );
        assert_eq!(
            parse_areas("'My, Sheet'!$A$1:$B$2,'My, Sheet'!$D$4").map(|a| a.len()),
            Some(2)
        );
        assert!(parse_areas("#REF!").is_none());
        assert!(parse_areas("Sheet1!$A$1:$XFE$1").is_none());
    }

    #[test]
    fn tints_follow_excel() {
        assert_eq!(tint(0x4472C4, 0.0), 0x4472C4);
        // White darkened by 15% is Excel's D9D9D9.
        assert_eq!(tint(0xFFFFFF, -0.1499984740745262), 0xD9D9D9);
        // Accent 1 lightened by 60%: B4C6E7.
        assert_eq!(tint(0x4472C4, 0.5999938962981048), 0xB4C7E7);
    }

    fn styles_of(fills: &str) -> Styles {
        let mut reg = oxi_core::Registry::new();
        crate::register(&mut reg);
        let ctx = Ctx::new(std::sync::Arc::new(reg));
        let xml = format!(
            r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fills>{fills}</fills></styleSheet>"#
        );
        parse_styles(&ctx, &xml, "styles", Theme::default()).unwrap()
    }

    fn rgb(c: Option<Color>) -> Option<(u8, u8, u8)> {
        c.map(|c| {
            let q = |v: f32| (v * 255.0).round() as u8;
            (q(c.r), q(c.g), q(c.b))
        })
    }

    #[test]
    fn gradients_print_as_the_average_of_their_stops() {
        let st = styles_of(
            r#"<fill><gradientFill degree="90"><stop position="0"><color rgb="FFFFFFFF"/></stop><stop position="1"><color rgb="FF0000FF"/></stop></gradientFill></fill>
               <fill><gradientFill type="path"><stop position="0"><color rgb="FFFF0000"/></stop><stop position="0.5"><color rgb="FF00FF00"/></stop><stop position="1"><color rgb="FF0000FF"/></stop></gradientFill></fill>"#,
        );
        // White to blue is a light blue, not white (the first stop).
        assert_eq!(rgb(st.fill(0)), Some((128, 128, 255)));
        assert_eq!(rgb(st.fill(1)), Some((85, 85, 85)));
    }

    #[test]
    fn patterns_print_as_their_tone() {
        let st = styles_of(
            r#"<fill><patternFill patternType="darkGray"><fgColor rgb="FF000000"/><bgColor rgb="FFFFFFFF"/></patternFill></fill>
               <fill><patternFill patternType="lightUp"><fgColor rgb="FFFF0000"/></patternFill></fill>
               <fill><patternFill patternType="madeUp"><fgColor rgb="FFFF0000"/></patternFill></fill>"#,
        );
        assert_eq!(rgb(st.fill(0)), Some((64, 64, 64)));
        assert_eq!(rgb(st.fill(1)), Some((255, 191, 191)));
        assert_eq!(st.fill(2), None);
    }

    #[test]
    fn hostile_gradients_are_capped() {
        // Thousands of stops, colourless stops and an empty gradient never fail.
        let many: String = (0..5000)
            .map(|i| {
                format!(
                    r#"<stop position="0"><color rgb="FF{:06X}"/></stop>"#,
                    (i * 40503) % 0x100_0000
                )
            })
            .collect();
        let st = styles_of(&format!(
            r#"<fill><gradientFill>{many}</gradientFill></fill><fill><gradientFill><stop position="x"><color/></stop></gradientFill></fill><fill><gradientFill/></fill>"#
        ));
        assert!(st.fill(0).is_some());
        assert_eq!(st.fill(1), None);
        assert_eq!(st.fill(2), None);
    }

    #[test]
    fn widths_follow_excel() {
        // Stored widths include the cell padding: 9.140625 is the default 64 px.
        assert_eq!(width_px(9.140625), 64.0);
        assert_eq!(width_px(12.7109375), 89.0);
    }
}
