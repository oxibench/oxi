//! DOCX to `Doc`.
//!
//! Styles are resolved (document defaults, `basedOn` chains, character styles,
//! theme fonts), numbering is expanded into nested `Block::List`s, merged table
//! cells become spans, fields keep their cached results (page fields become
//! `Inline::Field`), tracked changes are read as accepted, and drawings without
//! a usable cached image produce a warning. Nothing is fetched and no macro runs.

use super::{Semantic, semantic_char_style, semantic_para_style};
use crate::container::{Container, resolve_path};
use crate::util::{self, from_twips, snap_page};
use crate::xml::{self, Element};
use oxi_core::ir::{
    Align, Block, Border, BorderStyle, Cell, CellBorders, Color, Doc, DocTable, Field, Inline,
    ListStyle, Meta, NumberFormat, PageSetup, ParaStyle, Resource, TabAlign, TabLeader, TabStop,
    TableBorders, TextStyle,
};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write as _;

/// One package relationship.
#[derive(Debug, Clone)]
pub struct Rel {
    /// Relationship id.
    pub id: String,
    /// Last path segment of the relationship type (`image`, `hyperlink`, ...).
    pub kind: String,
    /// Target as written.
    pub target: String,
    /// `TargetMode="External"`.
    pub external: bool,
}

/// Path of the rels part for `part` (`word/document.xml` -> `word/_rels/document.xml.rels`).
pub fn rels_path(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, name)) => format!("{dir}/_rels/{name}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

/// Read the relationships of `part` in document order.
pub fn read_rels(ctx: &Ctx, c: &mut Container, part: &str) -> Result<Vec<Rel>> {
    let path = rels_path(part);
    let Some(data) = c.read(ctx, &path)? else {
        return Ok(Vec::new());
    };
    let root = xml::parse(ctx, &data, &path)?;
    Ok(root
        .elems()
        .filter(|e| e.local() == "Relationship")
        .map(|e| Rel {
            id: e.attr("Id").unwrap_or_default().to_string(),
            kind: e
                .attr("Type")
                .unwrap_or_default()
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_string(),
            target: e.attr("Target").unwrap_or_default().to_string(),
            external: e
                .attr("TargetMode")
                .is_some_and(|m| m.eq_ignore_ascii_case("external")),
        })
        .collect())
}

/// The main document part named by the package relationships.
pub fn main_part(ctx: &Ctx, c: &mut Container) -> Result<String> {
    let rels = read_rels(ctx, c, "")?;
    let target = rels
        .iter()
        .find(|r| r.kind == "officeDocument" && !r.external)
        .map(|r| r.target.trim_start_matches('/').to_string());
    match target {
        Some(t) if c.has(&t) => Ok(t),
        _ if c.has("word/document.xml") => Ok("word/document.xml".into()),
        _ => Err(OxiError::corrupt(
            "E-OFFICE-MISSING-PART",
            "the DOCX has no `word/document.xml` main part",
        )
        .with_hint("the file is incomplete, or it is another kind of ZIP")),
    }
}

// ---------------------------------------------------------------- properties

#[derive(Debug, Clone, Default)]
struct PProps {
    align: Option<Align>,
    ind_left: Option<f32>,
    ind_right: Option<f32>,
    ind_first: Option<f32>,
    before: Option<f32>,
    after: Option<f32>,
    /// (value, rule): rule `auto` means 240ths of a line, otherwise twips.
    line: Option<(i64, bool)>,
    keep_next: Option<bool>,
    page_break_before: Option<bool>,
    /// Paragraph background (`w:shd`). The IR has no paragraph fill, so this is
    /// painted onto runs that have no highlight of their own.
    shd: Option<Color>,
    num_id: Option<String>,
    ilvl: Option<u32>,
    outline: Option<u8>,
    /// Tab stops in twips, in the order set; `None` clears an inherited stop.
    tabs: Vec<(i64, Option<TabStop>)>,
}

impl PProps {
    fn over(&mut self, o: &PProps) {
        // Tab stops accumulate along the style chain; `clear` removes one.
        if self.tabs.len() < 256 {
            self.tabs.extend(o.tabs.iter().take(64).cloned());
        }
        macro_rules! take {
            ($($f:ident),*) => { $( if o.$f.is_some() { self.$f = o.$f.clone(); } )* };
        }
        take!(
            align,
            ind_left,
            ind_right,
            ind_first,
            before,
            after,
            line,
            keep_next,
            page_break_before,
            shd,
            num_id,
            ilvl,
            outline
        );
    }
}

#[derive(Debug, Clone, Default)]
struct RProps {
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    sup: Option<bool>,
    sub: Option<bool>,
    small_caps: Option<bool>,
    caps: Option<bool>,
    hidden: Option<bool>,
    font: Option<String>,
    size: Option<f32>,
    color: Option<Option<Color>>,
    highlight: Option<Option<Color>>,
    /// Character spacing in points (`w:spacing`).
    spacing: Option<f32>,
}

impl RProps {
    fn over(&mut self, o: &RProps) {
        macro_rules! take {
            ($($f:ident),*) => { $( if o.$f.is_some() { self.$f = o.$f.clone(); } )* };
        }
        take!(
            bold, italic, underline, strike, sup, sub, small_caps, caps, hidden, font, size, color,
            highlight, spacing
        );
    }
}

fn on_off(e: &Element) -> bool {
    !matches!(e.attr("w:val"), Some("0" | "false" | "off" | "none"))
}

fn twip_attr(e: &Element, name: &str) -> Option<f32> {
    e.attr(name)
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| from_twips(v.round() as i64))
}

fn parse_ppr(ppr: &Element) -> PProps {
    let mut p = PProps::default();
    for e in ppr.elems() {
        match e.name.as_str() {
            "w:jc" => {
                p.align = Some(match e.attr("w:val").unwrap_or("left") {
                    "center" => Align::Center,
                    "right" | "end" => Align::Right,
                    "both" | "distribute" | "justify" | "lowKashida" | "mediumKashida"
                    | "highKashida" | "thaiDistribute" => Align::Justify,
                    _ => Align::Left,
                });
            }
            "w:ind" => {
                if let Some(v) = twip_attr(e, "w:left").or_else(|| twip_attr(e, "w:start")) {
                    p.ind_left = Some(v);
                }
                if let Some(v) = twip_attr(e, "w:right").or_else(|| twip_attr(e, "w:end")) {
                    p.ind_right = Some(v);
                }
                if let Some(v) = twip_attr(e, "w:firstLine") {
                    p.ind_first = Some(v);
                }
                if let Some(v) = twip_attr(e, "w:hanging") {
                    p.ind_first = Some(-v);
                }
            }
            "w:spacing" => {
                if let Some(v) = twip_attr(e, "w:before") {
                    p.before = Some(v);
                }
                if let Some(v) = twip_attr(e, "w:after") {
                    p.after = Some(v);
                }
                if let Some(v) = e.attr("w:line").and_then(|v| v.trim().parse::<i64>().ok()) {
                    let auto = matches!(e.attr("w:lineRule"), None | Some("auto"));
                    p.line = Some((v, auto));
                }
            }
            "w:tabs" => {
                for t in e.children_named("w:tab").take(64) {
                    let Some(pos) = t
                        .attr("w:pos")
                        .and_then(|v| v.trim().parse::<f64>().ok())
                        .filter(|v| v.is_finite())
                        .map(|v| v.round().clamp(-1e6, 1e6) as i64)
                    else {
                        continue;
                    };
                    let align = match t.attr("w:val").unwrap_or("left") {
                        "clear" => {
                            p.tabs.push((pos, None));
                            continue;
                        }
                        // Bar tabs draw a rule and are not stops; list tabs
                        // belong to numbering.
                        "bar" | "num" => continue,
                        "center" => TabAlign::Center,
                        "right" | "end" => TabAlign::Right,
                        "decimal" => TabAlign::Decimal,
                        _ => TabAlign::Left,
                    };
                    let leader = match t.attr("w:leader").unwrap_or("none") {
                        "dot" => TabLeader::Dot,
                        "hyphen" => TabLeader::Hyphen,
                        "underscore" | "heavy" => TabLeader::Underscore,
                        "middleDot" => TabLeader::MiddleDot,
                        _ => TabLeader::None,
                    };
                    p.tabs.push((
                        pos,
                        Some(TabStop {
                            pos: from_twips(pos),
                            align,
                            leader,
                        }),
                    ));
                }
            }
            "w:keepNext" => p.keep_next = Some(on_off(e)),
            "w:pageBreakBefore" => p.page_break_before = Some(on_off(e)),
            "w:shd" => {
                if e.attr("w:val") != Some("nil")
                    && let Some(fill) = e.attr("w:fill").and_then(util::parse_hex_color)
                    && fill != Color::WHITE
                {
                    p.shd = Some(fill);
                }
            }
            "w:outlineLvl" => {
                p.outline = e.attr("w:val").and_then(|v| v.parse::<u8>().ok());
            }
            "w:numPr" => {
                if let Some(id) = e.child("w:numId").and_then(|n| n.attr("w:val")) {
                    p.num_id = Some(id.to_string());
                }
                if let Some(l) = e
                    .child("w:ilvl")
                    .and_then(|n| n.attr("w:val"))
                    .and_then(|v| v.parse().ok())
                {
                    p.ilvl = Some(l);
                }
            }
            _ => {}
        }
    }
    p
}

/// Word's 16 highlight colour names.
fn highlight_color(name: &str) -> Option<Color> {
    match name {
        "none" => None,
        "darkBlue" => util::named_color("navy"),
        "darkCyan" => util::named_color("teal"),
        "darkGreen" => util::named_color("darkgreen"),
        "darkMagenta" => util::named_color("purple"),
        "darkRed" => util::named_color("maroon"),
        "darkYellow" => util::named_color("olive"),
        "darkGray" => util::named_color("gray"),
        "lightGray" => util::named_color("silver"),
        other => util::named_color(other),
    }
}

struct Theme {
    major: Option<String>,
    minor: Option<String>,
}

fn parse_rpr(rpr: &Element, theme: &Theme) -> RProps {
    let mut r = RProps::default();
    for e in rpr.elems() {
        match e.name.as_str() {
            "w:b" => r.bold = Some(on_off(e)),
            "w:i" => r.italic = Some(on_off(e)),
            "w:u" => r.underline = Some(e.attr("w:val") != Some("none")),
            "w:strike" | "w:dstrike" => r.strike = Some(on_off(e)),
            "w:smallCaps" => r.small_caps = Some(on_off(e)),
            "w:caps" => r.caps = Some(on_off(e)),
            "w:vanish" | "w:specVanish" => r.hidden = Some(on_off(e)),
            "w:spacing" => {
                r.spacing = e
                    .attr("w:val")
                    .and_then(|v| v.trim().parse::<f32>().ok())
                    .filter(|v| v.is_finite())
                    .map(|v| (v / 20.0).clamp(-100.0, 100.0));
            }
            "w:vertAlign" => {
                let v = e.attr("w:val").unwrap_or("baseline");
                r.sup = Some(v == "superscript");
                r.sub = Some(v == "subscript");
            }
            "w:sz" => {
                r.size = e
                    .attr("w:val")
                    .and_then(|v| v.parse::<f32>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .map(|v| v / 2.0);
            }
            "w:color" => {
                r.color = Some(e.attr("w:val").and_then(util::parse_hex_color));
            }
            "w:highlight" => {
                r.highlight = Some(e.attr("w:val").and_then(highlight_color));
            }
            "w:shd" => {
                if r.highlight.is_none()
                    && let Some(fill) = e.attr("w:fill").and_then(util::parse_hex_color)
                    && fill != Color::WHITE
                {
                    r.highlight = Some(Some(fill));
                }
            }
            "w:rFonts" => {
                let theme_font = |a: &str| {
                    e.attr(a).and_then(|t| {
                        if t.starts_with("major") {
                            theme.major.clone()
                        } else if t.starts_with("minor") {
                            theme.minor.clone()
                        } else {
                            None
                        }
                    })
                };
                let font = e
                    .attr("w:ascii")
                    .or_else(|| e.attr("w:hAnsi"))
                    .map(str::to_string)
                    .or_else(|| theme_font("w:asciiTheme"))
                    .or_else(|| theme_font("w:hAnsiTheme"))
                    .or_else(|| e.attr("w:cs").map(str::to_string))
                    .or_else(|| e.attr("w:eastAsia").map(str::to_string));
                if font.is_some() {
                    r.font = font;
                }
            }
            _ => {}
        }
    }
    r
}

// ---------------------------------------------------------------- borders

/// Border sides as set at one level (table style, table, cell); `None` inherits.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct SideBorders {
    top: Option<Border>,
    right: Option<Border>,
    bottom: Option<Border>,
    left: Option<Border>,
    inside_h: Option<Border>,
    inside_v: Option<Border>,
}

impl SideBorders {
    fn over(&mut self, o: &SideBorders) {
        for (mine, theirs) in [
            (&mut self.top, o.top),
            (&mut self.right, o.right),
            (&mut self.bottom, o.bottom),
            (&mut self.left, o.left),
            (&mut self.inside_h, o.inside_h),
            (&mut self.inside_v, o.inside_v),
        ] {
            if theirs.is_some() {
                *mine = theirs;
            }
        }
    }

    fn is_empty(&self) -> bool {
        *self == SideBorders::default()
    }

    fn table(&self) -> TableBorders {
        TableBorders {
            top: self.top.unwrap_or(Border::NONE),
            right: self.right.unwrap_or(Border::NONE),
            bottom: self.bottom.unwrap_or(Border::NONE),
            left: self.left.unwrap_or(Border::NONE),
            inside_h: self.inside_h.unwrap_or(Border::NONE),
            inside_v: self.inside_v.unwrap_or(Border::NONE),
        }
    }
}

/// One `w:top` / `w:left` / ... border element.
fn parse_border(e: &Element) -> Border {
    match e.attr("w:val").unwrap_or("single") {
        "nil" | "none" => Border::NONE,
        kind => {
            // Eighths of a point; Word's minimum is 2 (a quarter point).
            let eighths = e
                .attr("w:sz")
                .and_then(|v| v.trim().parse::<f32>().ok())
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(4.0)
                .clamp(2.0, 96.0);
            let mut width = eighths / 8.0;
            if matches!(
                kind,
                "double" | "triple" | "thinThickSmallGap" | "thickThinSmallGap"
            ) {
                width = (width * 2.0).min(12.0);
            }
            let style = match kind {
                "dashed" | "dashSmallGap" | "dashDotStroked" => BorderStyle::Dashed,
                "dotted" => BorderStyle::Dotted,
                "dotDash" | "dotDotDash" => BorderStyle::DashDot,
                "double" | "triple" | "thinThickSmallGap" | "thickThinSmallGap"
                | "thinThickMediumGap" | "thickThinMediumGap" | "thinThickLargeGap"
                | "thickThinLargeGap" => BorderStyle::Double,
                _ => BorderStyle::Solid,
            };
            Border {
                width,
                style,
                color: e
                    .attr("w:color")
                    .filter(|c| !c.eq_ignore_ascii_case("auto"))
                    .and_then(util::parse_hex_color),
            }
        }
    }
}

fn parse_borders(e: &Element) -> SideBorders {
    let mut b = SideBorders::default();
    for c in e.elems() {
        let slot = match c.name.as_str() {
            "w:top" => &mut b.top,
            "w:bottom" => &mut b.bottom,
            "w:left" | "w:start" => &mut b.left,
            "w:right" | "w:end" => &mut b.right,
            "w:insideH" => &mut b.inside_h,
            "w:insideV" => &mut b.inside_v,
            _ => continue,
        };
        *slot = Some(parse_border(c));
    }
    b
}

// ---------------------------------------------------------------- styles

#[derive(Debug, Clone, Default)]
struct Style {
    based_on: Option<String>,
    name: String,
    ppr: PProps,
    rpr: RProps,
    /// Table styles: cell fill and character formatting of each conditional
    /// region (`wholeTable`, `firstRow`, `band1Horz`, ...).
    regions: Vec<(String, Option<Color>, RProps)>,
    /// Table styles: `w:tblPr/w:tblBorders`.
    borders: SideBorders,
}

#[derive(Default)]
struct Styles {
    styles: HashMap<String, Style>,
    default_para: Option<String>,
    default_table: Option<String>,
    doc_ppr: PProps,
    doc_rpr: RProps,
}

impl Styles {
    fn parse(root: &Element, theme: &Theme) -> Self {
        let mut s = Styles::default();
        if let Some(dd) = root.child("w:docDefaults") {
            if let Some(rpr) = dd.child("w:rPrDefault").and_then(|d| d.child("w:rPr")) {
                s.doc_rpr = parse_rpr(rpr, theme);
            }
            if let Some(ppr) = dd.child("w:pPrDefault").and_then(|d| d.child("w:pPr")) {
                s.doc_ppr = parse_ppr(ppr);
            }
        }
        for st in root.children_named("w:style") {
            let Some(id) = st.attr("w:styleId") else {
                continue;
            };
            let kind = st.attr("w:type").unwrap_or("paragraph");
            let is_default = st
                .attr("w:default")
                .is_some_and(|d| d == "1" || d == "true");
            if kind == "paragraph" && is_default {
                s.default_para = Some(id.to_string());
            }
            if kind == "table" && is_default {
                s.default_table = Some(id.to_string());
            }
            let mut regions = Vec::new();
            if kind == "table" {
                let fill_of = |e: &Element| {
                    e.child("w:tcPr")
                        .and_then(|p| p.child("w:shd"))
                        .filter(|s| s.attr("w:val") != Some("nil"))
                        .and_then(|s| s.attr("w:fill"))
                        .and_then(util::parse_hex_color)
                };
                regions.push(("wholeTable".to_string(), fill_of(st), RProps::default()));
                for c in st.children_named("w:tblStylePr").take(16) {
                    if let Some(t) = c.attr("w:type") {
                        regions.push((
                            t.to_string(),
                            fill_of(c),
                            c.child("w:rPr")
                                .map(|r| parse_rpr(r, theme))
                                .unwrap_or_default(),
                        ));
                    }
                }
            }
            s.styles.insert(
                id.to_string(),
                Style {
                    based_on: st
                        .child("w:basedOn")
                        .and_then(|b| b.attr("w:val"))
                        .map(str::to_string),
                    name: st
                        .child("w:name")
                        .and_then(|b| b.attr("w:val"))
                        .unwrap_or(id)
                        .to_string(),
                    ppr: st.child("w:pPr").map(parse_ppr).unwrap_or_default(),
                    rpr: st
                        .child("w:rPr")
                        .map(|r| parse_rpr(r, theme))
                        .unwrap_or_default(),
                    regions,
                    borders: st
                        .child("w:tblPr")
                        .and_then(|p| p.child("w:tblBorders"))
                        .map(parse_borders)
                        .unwrap_or_default(),
                },
            );
        }
        s
    }

    /// The style chain from the root ancestor down to `id`, cycle-safe.
    fn chain(&self, id: &str) -> Vec<&Style> {
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();
        let mut cur = Some(id.to_string());
        while let Some(c) = cur {
            if !seen.insert(c.clone()) || out.len() > 32 {
                break;
            }
            let Some(st) = self.styles.get(&c) else {
                break;
            };
            out.push(st);
            cur = st.based_on.clone();
        }
        out.reverse();
        out
    }

    fn para(&self, id: &str) -> (PProps, RProps) {
        let mut p = PProps::default();
        let mut r = RProps::default();
        for st in self.chain(id) {
            p.over(&st.ppr);
            r.over(&st.rpr);
        }
        (p, r)
    }

    fn char_style(&self, id: &str) -> RProps {
        let mut r = RProps::default();
        for st in self.chain(id) {
            r.over(&st.rpr);
        }
        r
    }

    /// Paragraph properties and conditional regions of table style `id`,
    /// inherited along `w:basedOn` (a derived style's region wins).
    fn table(&self, id: &str) -> TableStyle {
        let mut t = TableStyle::default();
        for st in self.chain(id) {
            t.ppr.over(&st.ppr);
            t.rpr.over(&st.rpr);
            t.borders.over(&st.borders);
            for (kind, fill, rpr) in &st.regions {
                match t.regions.iter_mut().find(|(k, _, _)| k == kind) {
                    Some(slot) => {
                        if fill.is_some() {
                            slot.1 = *fill;
                        }
                        slot.2.over(rpr);
                    }
                    None => t.regions.push((kind.clone(), *fill, rpr.clone())),
                }
            }
        }
        t
    }

    fn name_of(&self, id: &str) -> String {
        self.styles
            .get(id)
            .map_or_else(|| id.to_string(), |s| s.name.clone())
    }
}

/// A resolved table style.
#[derive(Debug, Clone, Default)]
struct TableStyle {
    /// Paragraph properties of cell paragraphs, over the document defaults.
    ppr: PProps,
    /// Character properties of cell text.
    rpr: RProps,
    regions: Vec<(String, Option<Color>, RProps)>,
    borders: SideBorders,
}

impl TableStyle {
    /// Fill and character properties of the cell at (`row`, `col`), applying
    /// the regions `look` enables in Word's order of precedence.
    fn cell(
        &self,
        look: &TblLook,
        row: usize,
        rows: usize,
        col: usize,
        cols: usize,
    ) -> (Option<Color>, RProps) {
        let mut kinds: Vec<&str> = vec!["wholeTable"];
        let first_body = usize::from(look.first_row);
        let last_body = if look.last_row {
            rows.saturating_sub(1)
        } else {
            rows
        };
        if look.h_band && row >= first_body && row < last_body {
            kinds.push(if (row - first_body).is_multiple_of(2) {
                "band1Horz"
            } else {
                "band2Horz"
            });
        }
        if look.v_band {
            let first = usize::from(look.first_col);
            if col >= first {
                kinds.push(if (col - first).is_multiple_of(2) {
                    "band1Vert"
                } else {
                    "band2Vert"
                });
            }
        }
        if look.first_col && col == 0 {
            kinds.push("firstCol");
        }
        if look.last_col && cols > 1 && col + 1 == cols {
            kinds.push("lastCol");
        }
        if look.first_row && row == 0 {
            kinds.push("firstRow");
        }
        if look.last_row && rows > 1 && row + 1 == rows {
            kinds.push("lastRow");
        }
        let mut fill = None;
        let mut rpr = self.rpr.clone();
        for k in kinds {
            if let Some((_, f, r)) = self.regions.iter().find(|(name, _, _)| name == k) {
                if f.is_some() {
                    fill = *f;
                }
                rpr.over(r);
            }
        }
        (fill, rpr)
    }
}

/// Which conditional regions of the table style apply (`w:tblLook`).
#[derive(Debug, Clone, Copy)]
struct TblLook {
    first_row: bool,
    last_row: bool,
    first_col: bool,
    last_col: bool,
    h_band: bool,
    v_band: bool,
}

impl TblLook {
    fn parse(e: Option<&Element>) -> Self {
        // Word's default look is 04A0: header row, first column, row bands.
        let mut bits: u32 = 0x04A0;
        if let Some(v) = e
            .and_then(|e| e.attr("w:val"))
            .and_then(|v| u32::from_str_radix(v.trim(), 16).ok())
        {
            bits = v;
        }
        let mut look = TblLook {
            first_row: bits & 0x0020 != 0,
            last_row: bits & 0x0040 != 0,
            first_col: bits & 0x0080 != 0,
            last_col: bits & 0x0100 != 0,
            h_band: bits & 0x0200 == 0,
            v_band: bits & 0x0400 == 0,
        };
        if let Some(e) = e {
            let flag = |name: &str| e.attr(name).map(|v| matches!(v, "1" | "true" | "on"));
            if let Some(v) = flag("w:firstRow") {
                look.first_row = v;
            }
            if let Some(v) = flag("w:lastRow") {
                look.last_row = v;
            }
            if let Some(v) = flag("w:firstColumn") {
                look.first_col = v;
            }
            if let Some(v) = flag("w:lastColumn") {
                look.last_col = v;
            }
            if let Some(v) = flag("w:noHBand") {
                look.h_band = !v;
            }
            if let Some(v) = flag("w:noVBand") {
                look.v_band = !v;
            }
        }
        look
    }
}

/// Apply table-style character properties to cell text that does not set them.
fn apply_cell_rpr(blocks: &mut [Block], r: &RProps) {
    if r.bold.is_none() && r.italic.is_none() && r.color.is_none() {
        return;
    }
    util::walk_inlines_mut(blocks, &mut |inlines| {
        apply_inline_rpr(inlines, r);
    });
}

fn apply_inline_rpr(inlines: &mut [Inline], r: &RProps) {
    for i in inlines {
        match i {
            Inline::Text { style, .. } => {
                if r.bold == Some(true) {
                    style.bold = true;
                }
                if r.italic == Some(true) {
                    style.italic = true;
                }
                if style.color.is_none()
                    && let Some(c) = r.color.flatten()
                {
                    style.color = Some(c);
                }
            }
            Inline::Link { inlines, .. } => apply_inline_rpr(inlines, r),
            _ => {}
        }
    }
}

// ---------------------------------------------------------------- numbering

#[derive(Debug, Clone)]
struct Level {
    ordered: bool,
    start: u32,
    /// `w:numFmt`, such as `decimal`, `lowerRoman` or `bullet`.
    fmt: String,
    /// `w:lvlText`, such as `%1.%2.`.
    text: String,
    /// Font of the label (`w:rPr/w:rFonts`), which decides what a bullet
    /// character in a symbol font looks like.
    font: Option<String>,
}

impl Level {
    fn fallback() -> Self {
        Level {
            ordered: true,
            start: 1,
            fmt: "decimal".into(),
            text: String::new(),
            font: None,
        }
    }
}

/// The IR number format of a Word `w:numFmt`.
fn number_format(fmt: &str) -> NumberFormat {
    match fmt {
        "decimalZero" => NumberFormat::DecimalZero,
        "lowerRoman" => NumberFormat::LowerRoman,
        "upperRoman" => NumberFormat::UpperRoman,
        "lowerLetter" => NumberFormat::LowerLetter,
        "upperLetter" => NumberFormat::UpperLetter,
        "none" => NumberFormat::None,
        _ => NumberFormat::Decimal,
    }
}

/// The visible bullet of a `w:lvlText` drawn in `font`. Symbol and
/// Wingdings bullets are private-use or ASCII code points that only look
/// like bullets in those fonts; they become the Unicode character they show.
fn bullet_text(text: &str, font: Option<&str>) -> String {
    let font = font.unwrap_or_default().to_ascii_lowercase();
    let wingdings = font.starts_with("wingdings");
    let symbol = font == "symbol";
    let mut out = String::new();
    for c in text.chars().take(8) {
        let pua = (0xF020..=0xF0FF).contains(&u32::from(c));
        let code = if pua {
            u32::from(c) - 0xF000
        } else {
            u32::from(c)
        };
        let ch = match (code, wingdings, symbol) {
            (0xB7, _, _) => '\u{2022}',
            (0xA7, true, _) | (0x6E, true, _) => '\u{25AA}',
            (0xD8, true, _) => '\u{27A2}',
            (0xFC, true, _) => '\u{2713}',
            (0x76, true, _) => '\u{2756}',
            (0x71, true, _) => '\u{274F}',
            (0x6C, true, _) => '\u{25CF}',
            (0xA8, _, true) => '\u{2666}',
            (0x6F, _, _) if !wingdings => '\u{25E6}',
            _ if pua || wingdings || symbol => '\u{2022}',
            _ => c,
        };
        out.push(ch);
    }
    out
}

#[derive(Default)]
struct Numbering {
    abstracts: HashMap<String, BTreeMap<u32, Level>>,
    nums: HashMap<String, (String, HashMap<u32, u32>)>,
}

impl Numbering {
    fn parse(root: &Element) -> Self {
        let mut n = Numbering::default();
        for a in root.children_named("w:abstractNum") {
            let Some(id) = a.attr("w:abstractNumId") else {
                continue;
            };
            let mut levels = BTreeMap::new();
            for l in a.children_named("w:lvl") {
                let Some(ilvl) = l.attr("w:ilvl").and_then(|v| v.parse::<u32>().ok()) else {
                    continue;
                };
                let fmt = l
                    .child("w:numFmt")
                    .and_then(|f| f.attr("w:val"))
                    .unwrap_or("decimal");
                let start = l
                    .child("w:start")
                    .and_then(|f| f.attr("w:val"))
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(1);
                let text = l
                    .child("w:lvlText")
                    .and_then(|f| f.attr("w:val"))
                    .unwrap_or_default()
                    .chars()
                    .take(64)
                    .collect();
                let font = l
                    .child("w:rPr")
                    .and_then(|r| r.child("w:rFonts"))
                    .and_then(|f| f.attr("w:ascii").or_else(|| f.attr("w:hAnsi")))
                    .map(str::to_string);
                levels.insert(
                    ilvl,
                    Level {
                        ordered: fmt != "bullet",
                        start,
                        fmt: fmt.to_string(),
                        text,
                        font,
                    },
                );
            }
            n.abstracts.insert(id.to_string(), levels);
        }
        for num in root.children_named("w:num") {
            let Some(id) = num.attr("w:numId") else {
                continue;
            };
            let Some(abs) = num.child("w:abstractNumId").and_then(|a| a.attr("w:val")) else {
                continue;
            };
            let mut overrides = HashMap::new();
            for o in num.children_named("w:lvlOverride") {
                if let (Some(l), Some(s)) = (
                    o.attr("w:ilvl").and_then(|v| v.parse().ok()),
                    o.child("w:startOverride")
                        .and_then(|s| s.attr("w:val"))
                        .and_then(|v| v.parse().ok()),
                ) {
                    overrides.insert(l, s);
                }
            }
            n.nums.insert(id.to_string(), (abs.to_string(), overrides));
        }
        n
    }

    fn level(&self, num: &str, ilvl: u32) -> Option<Level> {
        let (abs, overrides) = self.nums.get(num)?;
        let mut lvl = self
            .abstracts
            .get(abs)
            .and_then(|l| l.get(&ilvl).cloned())
            .unwrap_or_else(Level::fallback);
        if let Some(s) = overrides.get(&ilvl) {
            lvl.start = *s;
        }
        Some(lvl)
    }
}

/// `n` in a Word number format (`w:numFmt`). Bullets and `none` give "".
fn format_number(n: u32, fmt: &str) -> String {
    fn letters(n: u32, upper: bool) -> String {
        let n = n.max(1) - 1;
        let base = if upper { b'A' } else { b'a' };
        let ch = char::from(base + (n % 26) as u8);
        // Word repeats the letter: 27 is `aa`, 53 is `aaa`.
        let reps = (n / 26 + 1).min(16) as usize;
        std::iter::repeat_n(ch, reps).collect()
    }
    fn roman(n: u32, upper: bool) -> String {
        if n == 0 || n >= 4000 {
            return n.to_string();
        }
        const TABLE: [(u32, &str); 13] = [
            (1000, "m"),
            (900, "cm"),
            (500, "d"),
            (400, "cd"),
            (100, "c"),
            (90, "xc"),
            (50, "l"),
            (40, "xl"),
            (10, "x"),
            (9, "ix"),
            (5, "v"),
            (4, "iv"),
            (1, "i"),
        ];
        let mut n = n;
        let mut out = String::new();
        for (v, s) in TABLE {
            while n >= v {
                out.push_str(s);
                n -= v;
            }
        }
        if upper { out.to_uppercase() } else { out }
    }
    match fmt {
        "bullet" | "none" => String::new(),
        "lowerLetter" => letters(n, false),
        "upperLetter" => letters(n, true),
        "lowerRoman" => roman(n, false),
        "upperRoman" => roman(n, true),
        "decimalZero" if n < 10 => format!("0{n}"),
        _ => n.to_string(),
    }
}

impl Numbering {
    /// The visible label of a numbered paragraph at `ilvl` whose counters for
    /// levels 0..=ilvl are `counts`, from the level's `w:lvlText`.
    fn label(&self, num: &str, ilvl: u32, counts: &[u32; 9]) -> String {
        let Some(lvl) = self.level(num, ilvl) else {
            return String::new();
        };
        if lvl.fmt == "bullet" || lvl.fmt == "none" {
            return String::new();
        }
        let mut out = String::new();
        let mut chars = lvl.text.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '%'
                && let Some(d) = chars.peek().and_then(|d| d.to_digit(10))
                && (1..=9).contains(&d)
            {
                chars.next();
                let l = d - 1;
                let fmt = self
                    .level(num, l)
                    .map_or_else(|| "decimal".to_string(), |x| x.fmt);
                let n = counts.get(l as usize).copied().unwrap_or(1);
                out.push_str(&format_number(n, &fmt));
            } else {
                out.push(c);
            }
        }
        out
    }
}

// ---------------------------------------------------------------- reader

/// A block-level item before lists and quotes are folded.
enum Item {
    Block(Block),
    List {
        num: String,
        level: u32,
        block: Block,
    },
    Quote(Block),
    /// The section after the one whose `w:sectPr` is number `.0` starts here.
    Section(usize),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum FieldKind {
    Page,
    Count,
    Hyperlink,
    Other,
}

struct FieldState {
    instr: String,
    in_result: bool,
    kind: FieldKind,
    url: String,
    result: Vec<Inline>,
    emitted: bool,
}

#[derive(Default)]
struct ParaBuilder {
    cur: Vec<Inline>,
    segments: Vec<Vec<Inline>>,
    extra: Vec<Item>,
}

impl ParaBuilder {
    fn page_break(&mut self) {
        self.segments.push(std::mem::take(&mut self.cur));
    }
}

struct Media {
    resources: Vec<Resource>,
    by_path: HashMap<String, usize>,
}

struct Walker<'a> {
    ctx: &'a Ctx,
    c: &'a mut Container,
    styles: Styles,
    numbering: Numbering,
    theme: Theme,
    rels: HashMap<String, Rel>,
    part: String,
    media: Media,
    notes: HashMap<String, Element>,
    endnotes: HashMap<String, Element>,
    note_depth: u32,
    fields: Vec<FieldState>,
    warned: BTreeSet<&'static str>,
    /// A new section starts before the next block: the index of the
    /// `w:sectPr` that ended the previous one.
    pending_section: Option<usize>,
    /// Paragraph-level `w:sectPr`s of the body, in order.
    sects: Vec<Element>,
    /// Page setup of every section, filled once the body has been read.
    section_pages: Vec<PageSetup>,
    /// Depth inside tables, notes, text boxes and header parts, where a
    /// `w:sectPr` cannot end a section.
    nested: u32,
    /// The package was written by Oxibench.
    ours: bool,
    /// Paragraph formatting of the heading styles in use, by level.
    heading_styles: Vec<(u8, ParaStyle)>,
    blocks_seen: u64,
    /// Counters of numbered headings, per numbering instance and level.
    heading_counts: HashMap<String, [u32; 9]>,
    /// Paragraph and character properties of the table styles of the
    /// enclosing tables, innermost last.
    table_props: Vec<(PProps, RProps)>,
}

/// Decode DOCX bytes into a `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let mut c = Container::open(ctx, data, "DOCX")?;
    let part = main_part(ctx, &mut c)?;
    let doc_xml = c.require(ctx, &part, "DOCX")?;
    let root = xml::parse(ctx, &doc_xml, &part)?;
    let body = root
        .child("w:body")
        .ok_or_else(|| OxiError::corrupt("E-OFFICE-DOCX", "the DOCX main part has no `w:body`"))?;
    ctx.check_cancelled()?;

    let rels = read_rels(ctx, &mut c, &part)?;
    let find_part = |kind: &str| {
        rels.iter()
            .find(|r| r.kind == kind && !r.external)
            .and_then(|r| resolve_path(&part, &r.target))
    };
    let theme = match find_part("theme") {
        Some(p) => match c.read(ctx, &p)? {
            Some(d) => {
                let t = xml::parse(ctx, &d, &p)?;
                let face = |name: &str| {
                    t.find(name)
                        .and_then(|f| f.child("a:latin"))
                        .and_then(|l| l.attr("typeface"))
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                };
                Theme {
                    major: face("a:majorFont"),
                    minor: face("a:minorFont"),
                }
            }
            None => Theme {
                major: None,
                minor: None,
            },
        },
        None => Theme {
            major: None,
            minor: None,
        },
    };
    let mut styles = match find_part("styles") {
        Some(p) => match c.read(ctx, &p)? {
            Some(d) => Styles::parse(&xml::parse(ctx, &d, &p)?, &theme),
            None => Styles::default(),
        },
        None => Styles::default(),
    };
    // Our own writer stores display-only defaults; they are not document formatting.
    let ours = written_by_oxibench(ctx, &mut c)?;
    if ours {
        styles.doc_ppr = PProps::default();
        styles.doc_rpr = RProps::default();
        // Its heading styles only make headings look like headings in Word.
        for (id, st) in styles.styles.iter_mut() {
            if matches!(semantic_para_style(id, &st.name), Semantic::Heading(_)) {
                st.rpr = RProps::default();
            }
        }
    }
    let numbering = match find_part("numbering") {
        Some(p) => match c.read(ctx, &p)? {
            Some(d) => Numbering::parse(&xml::parse(ctx, &d, &p)?),
            None => Numbering::default(),
        },
        None => Numbering::default(),
    };
    let mut notes = HashMap::new();
    let mut endnotes = HashMap::new();
    for (kind, map) in [("footnotes", &mut notes), ("endnotes", &mut endnotes)] {
        if let Some(p) = find_part(kind)
            && let Some(d) = c.read(ctx, &p)?
        {
            let r = xml::parse(ctx, &d, &p)?;
            for n in r.elems() {
                if matches!(
                    n.attr("w:type"),
                    Some("separator" | "continuationSeparator" | "continuationNotice")
                ) {
                    continue;
                }
                if let Some(id) = n.attr("w:id") {
                    map.insert(id.to_string(), n.clone());
                }
            }
        }
    }

    // Resources: every internal image relationship of the main part, in order.
    let mut media = Media {
        resources: Vec::new(),
        by_path: HashMap::new(),
    };
    let mut w = Walker {
        ctx,
        c: &mut c,
        styles,
        numbering,
        theme,
        rels: HashMap::new(),
        part: part.clone(),
        media: Media {
            resources: Vec::new(),
            by_path: HashMap::new(),
        },
        notes,
        endnotes,
        note_depth: 0,
        fields: Vec::new(),
        warned: BTreeSet::new(),
        pending_section: None,
        sects: Vec::new(),
        section_pages: Vec::new(),
        nested: 0,
        ours,
        heading_styles: Vec::new(),
        blocks_seen: 0,
        heading_counts: HashMap::new(),
        table_props: Vec::new(),
    };
    for r in &rels {
        if r.kind == "image"
            && !r.external
            && let Some(path) = resolve_path(&part, &r.target)
        {
            w.load_media(&path, &mut media)?;
        }
    }
    w.media = media;
    w.rels = rels.iter().map(|r| (r.id.clone(), r.clone())).collect();

    let mut items = Vec::new();
    w.block_children(body, &mut items)?;
    // Section `i` is set up by the `i`th paragraph-level `w:sectPr`; the last
    // section by the body's own.
    let mut sects = std::mem::take(&mut w.sects);
    if let Some(last) = body.child("w:sectPr") {
        sects.push(last.clone());
    }
    w.section_pages = sects.iter().map(page_setup).collect();
    let blocks = w.fold(items);

    // Page setup, header and footer from the first section.
    let mut doc = Doc {
        blocks,
        ..Doc::default()
    };
    let even_and_odd = match find_part("settings") {
        Some(p) => match w.c.read(ctx, &p)? {
            Some(d) => xml::parse(ctx, &d, &p)?
                .child("w:evenAndOddHeaders")
                .is_some_and(on_off),
            None => false,
        },
        None => false,
    };
    if let Some(first_sect) = sects.first() {
        doc.page = page_setup(first_sect);
        // The IR holds one set of headers and footers for the whole
        // document. They come from the first section. When the first section
        // has none of a kind but a later one does (a cover page section, say),
        // use the first section that defines them, provided the later
        // sections hold most of the body; page 1 still belongs to the first
        // section, so it stays blank.
        let sec0_len = doc
            .blocks
            .iter()
            .position(|b| matches!(b, Block::Para { style, .. } if style.section_start.is_some()))
            .unwrap_or(doc.blocks.len());
        let later_len = doc.blocks.len().saturating_sub(sec0_len);
        for kind in ["w:headerReference", "w:footerReference"] {
            let defines = |s: &Element| s.children_named(kind).next().is_some();
            let (sect, borrowed) = if defines(first_sect) || later_len < sec0_len {
                (first_sect, false)
            } else {
                match sects.iter().skip(1).find(|s| defines(s)) {
                    Some(s) => (s, true),
                    None => (first_sect, false),
                }
            };
            // A borrowed section's own first-page part belongs to its own
            // first page, which the IR cannot address.
            let title_page = !borrowed && sect.child("w:titlePg").is_some_and(on_off);
            let id_of = |ty: &str| {
                sect.children_named(kind)
                    .find(|h| h.attr("w:type").unwrap_or("default") == ty)
                    .and_then(|h| h.attr("r:id"))
                    .map(str::to_string)
            };
            let default_id = id_of("default");
            for ty in ["default", "first", "even"] {
                let wanted = match ty {
                    "first" => title_page,
                    "even" => even_and_odd,
                    _ => true,
                };
                if !wanted {
                    continue;
                }
                let reference = id_of(ty);
                // The default part used for the first or even page too.
                if ty != "default" && reference.is_some() && reference == default_id {
                    continue;
                }
                // A first or even page with no part of its own is blank.
                let blocks = match reference {
                    Some(id) => w.sub_part(&id)?,
                    None => Vec::new(),
                };
                let slot = match (kind, ty) {
                    ("w:headerReference", "default") => {
                        doc.header = blocks;
                        continue;
                    }
                    ("w:footerReference", "default") => {
                        doc.footer = blocks;
                        continue;
                    }
                    ("w:headerReference", "first") => &mut doc.header_first,
                    ("w:footerReference", "first") => &mut doc.footer_first,
                    ("w:headerReference", _) => &mut doc.header_even,
                    _ => &mut doc.footer_even,
                };
                *slot = Some(blocks);
            }
            if borrowed {
                let slot = if kind == "w:headerReference" {
                    &mut doc.header_first
                } else {
                    &mut doc.footer_first
                };
                *slot = Some(Vec::new());
            }
        }
    }
    let mut heading_styles = std::mem::take(&mut w.heading_styles);
    heading_styles.sort_by_key(|(l, _)| *l);
    doc.heading_styles = heading_styles;
    doc.resources = std::mem::take(&mut w.media.resources);
    drop(w);
    doc.meta = read_core_props(ctx, &mut c)?;
    util::normalize_doc(&mut doc);
    Ok(doc)
}

fn written_by_oxibench(ctx: &Ctx, c: &mut Container) -> Result<bool> {
    let Some(data) = c.read(ctx, "docProps/app.xml")? else {
        return Ok(false);
    };
    let root = xml::parse(ctx, &data, "docProps/app.xml")?;
    Ok(root
        .elems()
        .find(|e| e.local() == "Application")
        .is_some_and(|a| a.text().trim() == super::write::APP_NAME))
}

fn page_setup(sect: &Element) -> PageSetup {
    let mut p = PageSetup::default();
    if let Some(sz) = sect.child("w:pgSz") {
        if let Some(w) = twip_attr(sz, "w:w").filter(|v| *v > 0.0) {
            p.width = snap_page(w);
        }
        if let Some(h) = twip_attr(sz, "w:h").filter(|v| *v > 0.0) {
            p.height = snap_page(h);
        }
    }
    if let Some(m) = sect.child("w:pgMar") {
        let get = |n: &str, d: f32| twip_attr(m, n).map_or(d, f32::abs);
        p.margin_top = get("w:top", p.margin_top);
        p.margin_right = get("w:right", p.margin_right);
        p.margin_bottom = get("w:bottom", p.margin_bottom);
        p.margin_left = get("w:left", p.margin_left);
    }
    if let Some(cols) = sect.child("w:cols") {
        p.columns = cols
            .attr("w:num")
            .and_then(|v| v.parse::<u8>().ok())
            .filter(|n| *n >= 1)
            .unwrap_or(1)
            .min(16);
    }
    p
}

/// Read `docProps/core.xml` into `Meta`.
pub fn read_core_props(ctx: &Ctx, c: &mut Container) -> Result<Meta> {
    let mut meta = Meta::default();
    let Some(data) = c.read(ctx, "docProps/core.xml")? else {
        return Ok(meta);
    };
    let root = xml::parse(ctx, &data, "docProps/core.xml")?;
    let text = |n: &str| {
        root.child(n)
            .map(|e| e.text().trim().to_string())
            .filter(|s| !s.is_empty())
    };
    meta.title = text("dc:title");
    meta.author = text("dc:creator");
    meta.subject = text("dc:subject");
    meta.language = text("dc:language");
    meta.created = text("dcterms:created");
    meta.modified = text("dcterms:modified");
    meta.keywords = text("cp:keywords")
        .map(|k| {
            k.split([',', ';'])
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Ok(meta)
}

impl Walker<'_> {
    fn warn_once(&mut self, code: &'static str, msg: &str) {
        if self.warned.insert(code) {
            self.ctx.warn(code, msg);
        }
    }

    fn load_media(&mut self, path: &str, media: &mut Media) -> Result<Option<usize>> {
        if let Some(i) = media.by_path.get(path) {
            return Ok(Some(*i));
        }
        let Some(data) = self.c.read(self.ctx, path)? else {
            return Ok(None);
        };
        let name = util::basename(path).to_string();
        let index = media.resources.len();
        media.resources.push(Resource {
            mime: util::mime_for(&name).to_string(),
            name,
            data: Bytes::from(data),
        });
        media.by_path.insert(path.to_string(), index);
        Ok(Some(index))
    }

    fn image_for_rel(&mut self, rid: &str) -> Result<Option<usize>> {
        let Some(rel) = self.rels.get(rid).cloned() else {
            return Ok(None);
        };
        if rel.external {
            self.warn_once(
                "W-OFFICE-LINKED-IMAGE",
                "the document links to an external image; it was not fetched",
            );
            return Ok(None);
        }
        let Some(path) = resolve_path(&self.part, &rel.target) else {
            return Ok(None);
        };
        let mut media = std::mem::replace(
            &mut self.media,
            Media {
                resources: Vec::new(),
                by_path: HashMap::new(),
            },
        );
        let r = self.load_media(&path, &mut media);
        self.media = media;
        r
    }

    /// Blocks of a header or footer part referenced from the main part.
    fn sub_part(&mut self, rid: &str) -> Result<Vec<Block>> {
        let Some(rel) = self.rels.get(rid).cloned() else {
            return Ok(Vec::new());
        };
        let Some(path) = resolve_path(&self.part, &rel.target) else {
            return Ok(Vec::new());
        };
        let Some(data) = self.c.read(self.ctx, &path)? else {
            return Ok(Vec::new());
        };
        let root = xml::parse(self.ctx, &data, &path)?;
        let rels = read_rels(self.ctx, self.c, &path)?;
        let saved_rels = std::mem::replace(
            &mut self.rels,
            rels.into_iter().map(|r| (r.id.clone(), r)).collect(),
        );
        let saved_part = std::mem::replace(&mut self.part, path);
        let saved_fields = std::mem::take(&mut self.fields);
        let mut items = Vec::new();
        self.nested += 1;
        let r = self.block_children(&root, &mut items);
        self.nested -= 1;
        self.rels = saved_rels;
        self.part = saved_part;
        self.fields = saved_fields;
        r?;
        Ok(self.fold(items))
    }

    fn note(&mut self, id: &str, endnote: bool) -> Result<Option<Inline>> {
        let el = if endnote {
            self.endnotes.get(id).cloned()
        } else {
            self.notes.get(id).cloned()
        };
        let Some(el) = el else {
            return Ok(None);
        };
        if self.note_depth > 2 {
            return Ok(None);
        }
        self.note_depth += 1;
        // Note parts keep their own relationships.
        let kind = if endnote { "endnotes" } else { "footnotes" };
        let main_rels = self.rels.clone();
        let note_part = main_rels
            .values()
            .find(|r| r.kind == kind)
            .and_then(|r| resolve_path(&self.part, &r.target));
        let mut saved = None;
        if let Some(np) = note_part {
            let rels = read_rels(self.ctx, self.c, &np)?;
            saved = Some((
                std::mem::replace(
                    &mut self.rels,
                    rels.into_iter().map(|r| (r.id.clone(), r)).collect(),
                ),
                std::mem::replace(&mut self.part, np),
            ));
        }
        let saved_fields = std::mem::take(&mut self.fields);
        let mut items = Vec::new();
        self.nested += 1;
        let r = self.block_children(&el, &mut items);
        self.nested -= 1;
        if let Some((rels, part)) = saved {
            self.rels = rels;
            self.part = part;
        }
        self.fields = saved_fields;
        self.note_depth -= 1;
        r?;
        let mut blocks = self.fold(items);
        // Drop the leading space Word puts after the reference mark.
        if let Some(Block::Para { inlines, .. }) = blocks.first_mut()
            && let Some(Inline::Text { text, .. }) = inlines.first_mut()
        {
            let trimmed = text.trim_start().to_string();
            *text = trimmed;
        }
        Ok(Some(Inline::Footnote(blocks)))
    }

    fn push_item(&mut self, out: &mut Vec<Item>, item: Item) {
        // Only at body level: not into a table cell, note or text box.
        if self.nested == 0
            && let Some(i) = self.pending_section.take()
        {
            out.push(Item::Section(i));
        }
        out.push(item);
    }

    fn block_children(&mut self, parent: &Element, out: &mut Vec<Item>) -> Result<()> {
        for e in parent.elems() {
            self.blocks_seen += 1;
            if self.blocks_seen.is_multiple_of(64) {
                self.ctx.check_cancelled()?;
            }
            match e.name.as_str() {
                "w:p" => self.paragraph(e, out)?,
                "w:tbl" => {
                    let t = self.table(e)?;
                    self.push_item(out, Item::Block(Block::Table(t)));
                }
                "w:sdt" => {
                    if let Some(content) = e.child("w:sdtContent") {
                        self.block_children(content, out)?;
                    }
                }
                "w:customXml" | "w:ins" | "w:moveTo" | "w:smartTag" => {
                    self.block_children(e, out)?;
                }
                "mc:AlternateContent" => {
                    if let Some(alt) = choose_alternate(e) {
                        self.block_children(alt, out)?;
                    }
                }
                "w:altChunk" => self.warn_once(
                    "W-OFFICE-ALTCHUNK",
                    "an embedded alternative-format chunk was skipped",
                ),
                _ => {}
            }
        }
        Ok(())
    }

    fn paragraph(&mut self, p: &Element, out: &mut Vec<Item>) -> Result<()> {
        let ppr = p.child("w:pPr");
        let style_id = ppr
            .and_then(|x| x.child("w:pStyle"))
            .and_then(|s| s.attr("w:val"))
            .map(str::to_string)
            .or_else(|| self.styles.default_para.clone());
        let semantic = style_id
            .as_deref()
            .map(|id| semantic_para_style(id, &self.styles.name_of(id)))
            .unwrap_or(Semantic::None);
        let (style_p, style_r) = style_id
            .as_deref()
            .map(|id| self.styles.para(id))
            .unwrap_or_default();
        let direct = ppr.map(parse_ppr).unwrap_or_default();

        let mut eff_p = PProps::default();
        let mut base_r = RProps::default();
        match semantic {
            Semantic::Heading(_) => {
                // The heading level is structure; the style's character
                // formatting (theme font, colour, size) is kept on the runs
                // so the heading looks as the document styled it.
                base_r.over(&self.styles.doc_rpr);
                base_r.over(&style_r);
                // Numbering may come from the style.
                eff_p.num_id = style_p.num_id.clone();
                eff_p.ilvl = style_p.ilvl;
            }
            Semantic::None => {
                // Word's order: document defaults, then the table style of
                // an enclosing table, then the paragraph style.
                eff_p.over(&self.styles.doc_ppr);
                base_r.over(&self.styles.doc_rpr);
                if let Some((tp, tr)) = self.table_props.last() {
                    eff_p.over(tp);
                    base_r.over(tr);
                }
                eff_p.over(&style_p);
                base_r.over(&style_r);
            }
            _ => {
                base_r.over(&self.styles.doc_rpr);
                // Numbering may still come from the style.
                eff_p.num_id = style_p.num_id.clone();
                eff_p.ilvl = style_p.ilvl;
            }
        }
        eff_p.over(&direct);

        let heading = match semantic {
            Semantic::Heading(l) => Some(l),
            _ => style_p
                .outline
                .or(direct.outline)
                .filter(|o| *o < 6 && semantic == Semantic::None)
                .map(|o| o + 1),
        };

        let mut pb = ParaBuilder::default();
        self.inline_children(p, &base_r, &mut pb)?;
        // Only a heading can be a link target in the IR: bookmarks elsewhere go.
        if heading.is_none() {
            pb.cur.retain(|i| !util::is_anchor_marker(i));
            for seg in &mut pb.segments {
                seg.retain(|i| !util::is_anchor_marker(i));
            }
        }
        // Flush any hyperlink field still collecting its result at paragraph end.
        for f in self.fields.iter_mut() {
            if f.kind == FieldKind::Hyperlink && !f.result.is_empty() {
                pb.cur.push(Inline::Link {
                    url: f.url.clone(),
                    inlines: std::mem::take(&mut f.result),
                });
            }
        }
        // A `w:sectPr` in a body paragraph ends a section there.
        let sect = ppr
            .and_then(|x| x.child("w:sectPr"))
            .filter(|_| self.nested == 0);
        if let Some(level) = heading
            && self.nested == 0
            && !self.heading_styles.iter().any(|(l, _)| *l == level)
        {
            self.record_heading_style(level, &style_p, base_r.size);
        }

        let is_rule = ppr
            .and_then(|x| x.child("w:pBdr"))
            .is_some_and(|b| b.child("w:bottom").is_some())
            && pb.segments.is_empty()
            && pb.cur.iter().all(is_blank)
            && heading.is_none();
        if is_rule {
            self.push_item(out, Item::Block(Block::Rule));
            return Ok(());
        }
        // The empty paragraph that only carries a section break is not content.
        let sect_only = sect.is_some()
            && pb.segments.is_empty()
            && pb.extra.is_empty()
            && pb.cur.iter().all(is_blank)
            && heading.is_none();
        if let Some(sect) = sect
            && sect_only
        {
            self.end_section(sect);
            return Ok(());
        }
        let style = para_style(&eff_p, base_r.size);
        let num = eff_p
            .num_id
            .clone()
            .filter(|n| n != "0" && self.numbering.nums.contains_key(n));
        // A numbered heading shows its label ("2.1", "Article IV") as text:
        // `Block::Heading` has no numbering of its own.
        if heading.is_some()
            && let Some(n) = &num
        {
            let ilvl = eff_p.ilvl.unwrap_or(0).min(8);
            let label = self.heading_label(n, ilvl);
            if !label.is_empty() {
                let target = pb.segments.first_mut().unwrap_or(&mut pb.cur);
                target.insert(
                    0,
                    Inline::Text {
                        text: format!("{label} "),
                        style: text_style(&base_r, false),
                    },
                );
            }
        }
        let has_breaks = !pb.segments.is_empty();
        let mut segments = std::mem::take(&mut pb.segments);
        segments.push(std::mem::take(&mut pb.cur));
        let count = segments.len();
        for (i, mut inlines) in segments.into_iter().enumerate() {
            if let Some(fill) = eff_p.shd {
                util::paint_highlight(&mut inlines, fill);
            }
            if i > 0 {
                self.push_item(out, Item::Block(Block::PageBreak));
            }
            if has_breaks && inlines.iter().all(is_blank) {
                continue;
            }
            let item = match (heading, semantic, &num) {
                (Some(level), _, _) => Item::Block(Block::Heading {
                    level: level.clamp(1, 6),
                    inlines,
                }),
                (None, Semantic::Code, _) => Item::Block(Block::Code {
                    lang: None,
                    text: code_text(&inlines),
                }),
                (None, _, Some(n)) if i == 0 || count == 1 => Item::List {
                    num: n.clone(),
                    level: eff_p.ilvl.unwrap_or(0).min(8),
                    block: Block::Para {
                        style: style.clone(),
                        inlines,
                    },
                },
                (None, Semantic::Quote, _) => Item::Quote(Block::Para {
                    style: style.clone(),
                    inlines,
                }),
                _ => Item::Block(Block::Para {
                    style: style.clone(),
                    inlines,
                }),
            };
            self.push_item(out, item);
        }
        out.append(&mut pb.extra);
        if let Some(sect) = sect {
            self.end_section(sect);
        }
        Ok(())
    }

    /// Record the end of a section; the next block starts the next one.
    fn end_section(&mut self, sect: &Element) {
        if self.sects.len() >= 4096 {
            return;
        }
        let index = self.sects.len();
        self.sects.push(sect.clone());
        let kind = sect
            .child("w:type")
            .and_then(|t| t.attr("w:val"))
            .unwrap_or("nextPage");
        // A continuous break keeps flowing on the same page; its page setup
        // is not applied.
        if kind != "continuous" {
            self.pending_section = Some(index);
        }
    }

    /// The paragraph formatting heading `level`'s style gives, unless it is
    /// our writer's display-only default.
    fn record_heading_style(&mut self, level: u8, style_p: &PProps, size: Option<f32>) {
        let mut hp = PProps::default();
        hp.over(&self.styles.doc_ppr);
        hp.over(style_p);
        hp.tabs.clear();
        let ps = para_style(&hp, size);
        if self.ours && ps == super::write::default_heading_style(level) {
            return;
        }
        self.heading_styles.push((level, ps));
    }

    /// Advance the counters of numbering instance `num` at `ilvl` and return
    /// the label of that paragraph.
    fn heading_label(&mut self, num: &str, ilvl: u32) -> String {
        let starts: Vec<u32> = (0..9)
            .map(|l| self.numbering.level(num, l).map_or(1, |x| x.start))
            .collect();
        let counts = self
            .heading_counts
            .entry(num.to_string())
            .or_insert([0u32; 9]);
        let i = ilvl as usize;
        for (l, c) in counts.iter_mut().enumerate() {
            let start = starts.get(l).copied().unwrap_or(1);
            if l == i {
                *c = if *c == 0 { start } else { c.saturating_add(1) };
            } else if l < i && *c == 0 {
                // A level never reached shows its start value.
                *c = start;
            } else if l > i {
                *c = 0;
            }
        }
        let snapshot = *counts;
        self.numbering.label(num, ilvl, &snapshot)
    }

    fn emit(&mut self, pb: &mut ParaBuilder, inline: Inline) {
        if let Some(f) = self.fields.last_mut() {
            if !f.in_result {
                return;
            }
            match f.kind {
                FieldKind::Page | FieldKind::Count => return,
                FieldKind::Hyperlink => {
                    f.result.push(inline);
                    return;
                }
                FieldKind::Other => {}
            }
        }
        pb.cur.push(inline);
    }

    fn inline_children(
        &mut self,
        parent: &Element,
        base: &RProps,
        pb: &mut ParaBuilder,
    ) -> Result<()> {
        for e in parent.elems() {
            match e.name.as_str() {
                "w:r" => self.run(e, base, pb)?,
                "w:hyperlink" => {
                    let url = e
                        .attr("r:id")
                        .and_then(|id| self.rels.get(id))
                        .map(|r| r.target.clone())
                        .or_else(|| e.attr("w:anchor").map(|a| format!("#{a}")));
                    let start = pb.cur.len();
                    let segs = pb.segments.len();
                    self.inline_children(e, base, pb)?;
                    if let Some(url) = url
                        && pb.segments.len() == segs
                        && pb.cur.len() > start
                    {
                        let inner: Vec<Inline> = pb.cur.drain(start..).collect();
                        pb.cur.push(Inline::Link {
                            url,
                            inlines: inner,
                        });
                    }
                }
                "w:fldSimple" => {
                    let instr = e.attr("w:instr").unwrap_or_default().to_string();
                    let (kind, url) = classify_field(&instr);
                    match kind {
                        FieldKind::Page => self.emit(pb, Inline::Field(Field::PageNumber)),
                        FieldKind::Count => self.emit(pb, Inline::Field(Field::PageCount)),
                        FieldKind::Hyperlink => {
                            let start = pb.cur.len();
                            self.inline_children(e, base, pb)?;
                            if pb.cur.len() > start {
                                let inner: Vec<Inline> = pb.cur.drain(start..).collect();
                                pb.cur.push(Inline::Link {
                                    url,
                                    inlines: inner,
                                });
                            }
                        }
                        FieldKind::Other => self.inline_children(e, base, pb)?,
                    }
                }
                "w:ins" | "w:moveTo" | "w:smartTag" | "w:customXml" | "w:dir" | "w:bdo" => {
                    self.inline_children(e, base, pb)?;
                }
                "w:sdt" => {
                    if let Some(c) = e.child("w:sdtContent") {
                        self.inline_children(c, base, pb)?;
                    }
                }
                "mc:AlternateContent" => {
                    if let Some(alt) = choose_alternate(e) {
                        self.inline_children(alt, base, pb)?;
                    }
                }
                "m:oMath" | "m:oMathPara" => self.math(e, pb),
                // A bookmark: links to it (`w:anchor`) reach a heading through its slug
                // (`util::resolve_anchors`); markers outside headings are dropped there.
                "w:bookmarkStart" => {
                    if let Some(name) = e
                        .attr("w:name")
                        .filter(|n| !n.is_empty() && *n != "_GoBack")
                    {
                        pb.cur.push(util::anchor_marker(name));
                    }
                }
                // Deleted content and comments are dropped (changes read as accepted).
                _ => {}
            }
        }
        Ok(())
    }

    fn math(&mut self, e: &Element, pb: &mut ParaBuilder) {
        self.warn_once(
            "W-OFFICE-EQUATION",
            "equations have no cached image in DOCX; their text is shown instead",
        );
        let text: String = e
            .descendants()
            .into_iter()
            .filter(|d| d.name == "m:t")
            .map(Element::text)
            .collect();
        if !text.is_empty() {
            self.emit(
                pb,
                Inline::Text {
                    text,
                    style: TextStyle {
                        italic: true,
                        ..TextStyle::default()
                    },
                },
            );
        }
    }

    fn run(&mut self, r: &Element, base: &RProps, pb: &mut ParaBuilder) -> Result<()> {
        let rpr_el = r.child("w:rPr");
        let char_style = rpr_el
            .and_then(|x| x.child("w:rStyle"))
            .and_then(|s| s.attr("w:val"))
            .map(str::to_string);
        let mut props = base.clone();
        let mut code = false;
        if let Some(cs) = &char_style {
            match semantic_char_style(cs, &self.styles.name_of(cs)) {
                Semantic::Code => code = true,
                Semantic::None => props.over(&self.styles.char_style(cs)),
                _ => {}
            }
        }
        if let Some(rpr) = rpr_el {
            props.over(&parse_rpr(rpr, &self.theme));
        }
        let hidden = props.hidden == Some(true);
        let style = text_style(&props, code);
        let caps = props.caps == Some(true);
        let text_inline = |t: String| Inline::Text {
            text: if caps { t.to_uppercase() } else { t },
            style: style.clone(),
        };
        for e in r.elems() {
            match e.name.as_str() {
                "w:t" if !hidden => self.emit(pb, text_inline(e.text())),
                "w:sym" if !hidden => {
                    if let Some(ch) = e
                        .attr("w:char")
                        .and_then(|h| u32::from_str_radix(h, 16).ok())
                        .map(|v| if v >= 0xF000 { v - 0xF000 } else { v })
                        .and_then(char::from_u32)
                    {
                        self.emit(pb, text_inline(ch.to_string()));
                    }
                }
                "w:tab" | "w:ptab" if !hidden => self.emit(pb, text_inline("\t".into())),
                "w:noBreakHyphen" => self.emit(pb, text_inline("\u{2011}".into())),
                "w:softHyphen" => self.emit(pb, text_inline("\u{ad}".into())),
                "w:br" | "w:cr" => match e.attr("w:type") {
                    Some("page") => pb.page_break(),
                    Some("column") => {}
                    _ => self.emit(pb, Inline::LineBreak),
                },
                "w:fldChar" => self.field_char(e, pb),
                "w:instrText" => {
                    if let Some(f) = self.fields.last_mut()
                        && !f.in_result
                    {
                        f.instr.push_str(&e.text());
                    }
                }
                "w:footnoteReference" | "w:endnoteReference" => {
                    let endnote = e.name == "w:endnoteReference";
                    if endnote {
                        self.warn_once("W-OFFICE-ENDNOTES", "endnotes are laid out as footnotes");
                    }
                    if let Some(id) = e.attr("w:id")
                        && let Some(n) = self.note(id, endnote)?
                    {
                        self.emit(pb, n);
                    }
                }
                "w:drawing" => self.drawing(e, pb)?,
                "w:pict" | "w:object" => self.vml(e, pb)?,
                "mc:AlternateContent" => {
                    if let Some(alt) = choose_alternate(e) {
                        let wrapper = Element {
                            name: "w:r".into(),
                            attrs: Vec::new(),
                            children: alt.children.clone(),
                        };
                        let mut with_rpr = wrapper;
                        if let Some(rp) = rpr_el {
                            with_rpr
                                .children
                                .insert(0, crate::xml::Node::Elem(rp.clone()));
                        }
                        self.run(&with_rpr, base, pb)?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn field_char(&mut self, e: &Element, pb: &mut ParaBuilder) {
        match e.attr("w:fldCharType") {
            Some("begin") => {
                if self.fields.len() < 16 {
                    self.fields.push(FieldState {
                        instr: String::new(),
                        in_result: false,
                        kind: FieldKind::Other,
                        url: String::new(),
                        result: Vec::new(),
                        emitted: false,
                    });
                }
            }
            Some("separate") => {
                if let Some(f) = self.fields.last_mut() {
                    let (kind, url) = classify_field(&f.instr);
                    f.kind = kind;
                    f.url = url;
                    f.in_result = true;
                }
                self.emit_field_value(pb);
            }
            Some("end") => {
                self.emit_field_value(pb);
                if let Some(f) = self.fields.pop()
                    && f.kind == FieldKind::Hyperlink
                    && !f.result.is_empty()
                {
                    self.emit(
                        pb,
                        Inline::Link {
                            url: f.url,
                            inlines: f.result,
                        },
                    );
                } else if let Some(f) = self.fields.last()
                    && !f.in_result
                {
                    // An inner field ended inside another field's instruction.
                }
            }
            _ => {}
        }
    }

    fn emit_field_value(&mut self, pb: &mut ParaBuilder) {
        let Some(f) = self.fields.last_mut() else {
            return;
        };
        if f.emitted {
            return;
        }
        if !f.in_result {
            let (kind, url) = classify_field(&f.instr);
            f.kind = kind;
            f.url = url;
        }
        let value = match f.kind {
            FieldKind::Page => Inline::Field(Field::PageNumber),
            FieldKind::Count => Inline::Field(Field::PageCount),
            _ => return,
        };
        f.emitted = true;
        // Emit below this field, as if it were a plain inline of the enclosing context.
        let top = self.fields.pop();
        self.emit(pb, value);
        if let Some(t) = top {
            self.fields.push(t);
        }
    }

    fn drawing(&mut self, d: &Element, pb: &mut ParaBuilder) -> Result<()> {
        let Some(frame) = d
            .elems()
            .find(|e| e.name == "wp:inline" || e.name == "wp:anchor")
        else {
            return Ok(());
        };
        if frame.name == "wp:anchor" {
            self.warn_once(
                "W-OFFICE-FLOATING",
                "floating images are placed inline at their anchor",
            );
        }
        let (width, height) = frame
            .child("wp:extent")
            .map(|x| {
                let emu = |n: &str| {
                    x.attr(n)
                        .and_then(|v| v.parse::<f64>().ok())
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .map(|v| (v / 12700.0) as f32)
                };
                (emu("cx"), emu("cy"))
            })
            .unwrap_or((None, None));
        let alt = frame
            .child("wp:docPr")
            .and_then(|p| p.attr("descr").or_else(|| p.attr("title")))
            .unwrap_or_default()
            .to_string();
        let blip = frame
            .descendants()
            .into_iter()
            .find(|e| e.name == "a:blip")
            .cloned();
        if let Some(blip) = blip {
            if let Some(id) = blip.attr("r:embed")
                && let Some(index) = self.image_for_rel(id)?
            {
                self.emit(
                    pb,
                    Inline::Image {
                        resource: index,
                        alt,
                        width,
                        height,
                    },
                );
                return Ok(());
            }
            if blip.attr("r:link").is_some() {
                self.warn_once(
                    "W-OFFICE-LINKED-IMAGE",
                    "the document links to an external image; it was not fetched",
                );
                return Ok(());
            }
        }
        // Text boxes: their paragraphs follow the anchoring paragraph.
        let txbx = frame
            .descendants()
            .into_iter()
            .find(|e| e.name == "w:txbxContent")
            .cloned();
        if let Some(tx) = txbx {
            let mut items = Vec::new();
            self.nested += 1;
            let r = self.block_children(&tx, &mut items);
            self.nested -= 1;
            r?;
            pb.extra.extend(items);
            return Ok(());
        }
        self.warn_once(
            "W-OFFICE-NO-FALLBACK",
            "a chart, SmartArt diagram or shape has no cached image and was dropped",
        );
        Ok(())
    }

    fn vml(&mut self, e: &Element, pb: &mut ParaBuilder) -> Result<()> {
        let all = e.descendants();
        if let Some(img) = all.iter().find(|d| d.name == "v:imagedata") {
            let id = img.attr("r:id").or_else(|| img.attr("o:relid"));
            if let Some(id) = id
                && let Some(index) = self.image_for_rel(id)?
            {
                let style = all
                    .iter()
                    .find(|d| d.name == "v:shape" || d.name == "v:rect")
                    .and_then(|s| s.attr("style"))
                    .unwrap_or_default()
                    .to_string();
                let dim = |key: &str| {
                    style.split(';').find_map(|kv| {
                        let (k, v) = kv.split_once(':')?;
                        (k.trim() == key)
                            .then(|| util::parse_length_pt(v))
                            .flatten()
                    })
                };
                let alt = img.attr("o:title").unwrap_or_default().to_string();
                self.emit(
                    pb,
                    Inline::Image {
                        resource: index,
                        alt,
                        width: dim("width"),
                        height: dim("height"),
                    },
                );
                return Ok(());
            }
        }
        if let Some(tx) = all.iter().find(|d| d.name == "w:txbxContent") {
            let tx = (*tx).clone();
            let mut items = Vec::new();
            self.nested += 1;
            let r = self.block_children(&tx, &mut items);
            self.nested -= 1;
            r?;
            pb.extra.extend(items);
            return Ok(());
        }
        if e.name == "w:object" {
            self.warn_once(
                "W-OFFICE-NO-FALLBACK",
                "an embedded OLE object has no cached preview image and was dropped",
            );
        }
        Ok(())
    }

    fn table(&mut self, t: &Element) -> Result<DocTable> {
        let tbl_pr = t.child("w:tblPr");
        let style = tbl_pr
            .and_then(|p| p.child("w:tblStyle"))
            .and_then(|s| s.attr("w:val"))
            .map(str::to_string)
            .or_else(|| self.styles.default_table.clone())
            .map(|id| self.styles.table(&id))
            .unwrap_or_default();
        let look = TblLook::parse(tbl_pr.and_then(|p| p.child("w:tblLook")));
        // Nesting is bounded by the XML depth limit.
        self.table_props
            .push((style.ppr.clone(), style.rpr.clone()));
        self.nested += 1;
        let out = self.table_inner(t, &style, &look);
        self.nested -= 1;
        self.table_props.pop();
        let mut out = out?;
        // A table with no borders of its own and no style borders has none.
        // Our writer's grid style is display-only: such a table had no borders
        // in the IR.
        let direct = tbl_pr
            .and_then(|p| p.child("w:tblBorders"))
            .map(parse_borders)
            .unwrap_or_default();
        let mut sides = style.borders;
        sides.over(&direct);
        out.borders = if self.ours && direct.is_empty() {
            None
        } else {
            Some(sides.table())
        };
        Ok(out)
    }

    fn table_inner(&mut self, t: &Element, style: &TableStyle, look: &TblLook) -> Result<DocTable> {
        let widths: Vec<f32> = t
            .child("w:tblGrid")
            .map(|g| {
                g.children_named("w:gridCol")
                    .filter_map(|c| twip_attr(c, "w:w"))
                    .collect()
            })
            .unwrap_or_default();
        #[derive(Clone, Copy, PartialEq)]
        enum VMerge {
            None,
            Restart,
            Continue,
        }
        struct Raw {
            col: usize,
            vmerge: VMerge,
            cell: Cell,
        }
        let mut rows: Vec<Vec<Raw>> = Vec::new();
        let mut header_rows = 0usize;
        let mut counting_headers = true;
        let mut tr_list: Vec<&Element> = Vec::new();
        collect_named(t, "w:tr", &mut tr_list);
        let row_count = tr_list.len();
        for tr in tr_list {
            self.ctx.check_cancelled()?;
            let is_header = tr
                .child("w:trPr")
                .and_then(|p| p.child("w:tblHeader"))
                .is_some_and(on_off);
            if counting_headers && is_header {
                header_rows += 1;
            } else {
                counting_headers = false;
            }
            let mut col = tr
                .child("w:trPr")
                .and_then(|p| p.child("w:gridBefore"))
                .and_then(|g| g.attr("w:val"))
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(0)
                .min(64);
            let mut row = Vec::new();
            let mut tcs: Vec<&Element> = Vec::new();
            collect_named(tr, "w:tc", &mut tcs);
            for tc in tcs {
                let pr = tc.child("w:tcPr");
                let span = pr
                    .and_then(|p| p.child("w:gridSpan"))
                    .and_then(|g| g.attr("w:val"))
                    .and_then(|v| v.parse::<u32>().ok())
                    .unwrap_or(1)
                    .clamp(1, 1000);
                let vmerge = match pr.and_then(|p| p.child("w:vMerge")) {
                    None => VMerge::None,
                    Some(v) => match v.attr("w:val") {
                        Some("restart") => VMerge::Restart,
                        _ => VMerge::Continue,
                    },
                };
                let fill = pr
                    .and_then(|p| p.child("w:shd"))
                    .and_then(|s| s.attr("w:fill"))
                    .and_then(util::parse_hex_color);
                let sides = pr
                    .and_then(|p| p.child("w:tcBorders"))
                    .map(parse_borders)
                    .unwrap_or_default();
                let mut items = Vec::new();
                if vmerge != VMerge::Continue {
                    self.block_children(tc, &mut items)?;
                }
                let mut blocks = self.fold(items);
                let cols = widths.len().max(col.saturating_add(span as usize));
                let (region_fill, region_rpr) = style.cell(look, rows.len(), row_count, col, cols);
                apply_cell_rpr(&mut blocks, &region_rpr);
                let fill = fill.or(region_fill);
                // Word requires a paragraph at the end of every cell; drop the filler.
                if matches!(blocks.last(), Some(Block::Para { style, inlines }) if inlines.is_empty() && *style == ParaStyle::default())
                    && (blocks.len() == 1
                        || matches!(
                            blocks.get(blocks.len().wrapping_sub(2)),
                            Some(Block::Table(_))
                        ))
                {
                    blocks.pop();
                }
                let mut cell = Cell {
                    blocks,
                    col_span: span,
                    row_span: 1,
                    fill,
                    align: Align::Left,
                    borders: CellBorders {
                        top: sides.top,
                        right: sides.right,
                        bottom: sides.bottom,
                        left: sides.left,
                    },
                    ..Cell::default()
                };
                util::lift_cell_align(&mut cell);
                row.push(Raw { col, vmerge, cell });
                col = col.saturating_add(span as usize);
            }
            rows.push(row);
        }
        // Resolve vertical merges into row spans.
        let n = rows.len();
        for r in 0..n {
            let len = rows.get(r).map_or(0, Vec::len);
            for ci in 0..len {
                let Some((col, vm)) = rows
                    .get(r)
                    .and_then(|row| row.get(ci))
                    .map(|c| (c.col, c.vmerge))
                else {
                    continue;
                };
                if vm != VMerge::Restart {
                    continue;
                }
                let mut span = 1u32;
                for below in rows.iter().skip(r + 1) {
                    if below
                        .iter()
                        .any(|c| c.col == col && c.vmerge == VMerge::Continue)
                    {
                        span += 1;
                    } else {
                        break;
                    }
                }
                if let Some(c) = rows.get_mut(r).and_then(|row| row.get_mut(ci)) {
                    c.cell.row_span = span;
                }
            }
        }
        // A continuation with no restart above is an ordinary (empty) cell.
        let mut out_rows = Vec::with_capacity(n);
        for (r, row) in rows.iter().enumerate() {
            let mut out = Vec::new();
            for c in row {
                if c.vmerge == VMerge::Continue {
                    // Covered when a restart sits above through unbroken continuations.
                    let mut covered = false;
                    for above in rows.iter().take(r).rev() {
                        match above.iter().find(|a| a.col == c.col).map(|a| a.vmerge) {
                            Some(VMerge::Restart) => {
                                covered = true;
                                break;
                            }
                            Some(VMerge::Continue) => {}
                            _ => break,
                        }
                    }
                    if covered {
                        continue;
                    }
                }
                out.push(c.cell.clone());
            }
            out_rows.push(out);
        }
        Ok(DocTable {
            widths,
            header_rows: header_rows.min(out_rows.len()),
            rows: out_rows,
            borders: None,
            ..DocTable::default()
        })
    }

    /// How a list at Word level `level` of numbering `num` labels its
    /// items, nested inside lists `parents` (outermost first, as
    /// `(numbering, level)`).
    fn list_style(&self, num: &str, level: u32, lvl: &Level, parents: &[(&str, u32)]) -> ListStyle {
        let depth = parents.len() + 1;
        if !lvl.ordered {
            let bullet = bullet_text(&lvl.text, lvl.font.as_deref());
            // The renderer's own bullets per depth.
            let default = ["\u{2022}", "\u{25E6}", "\u{25AA}"][(depth - 1) % 3];
            return ListStyle {
                bullet: if bullet == default {
                    String::new()
                } else {
                    bullet
                },
                ..ListStyle::default()
            };
        }
        let mut label = String::new();
        let mut chars = lvl.text.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '%'
                && let Some(d) = chars.peek().and_then(|d| d.to_digit(10))
                && (1..=9).contains(&d)
            {
                chars.next();
                let l = d - 1;
                if l == level {
                    let _ = write!(label, "%{depth}");
                } else if let Some(i) = parents
                    .iter()
                    .position(|(n, pl)| *n == num && *pl == l)
                    .or_else(|| parents.iter().position(|(_, pl)| *pl == l))
                {
                    // The enclosing list at that level, preferably of the
                    // same numbering.
                    let _ = write!(label, "%{}", i + 1);
                } else {
                    // A level with no open list here shows its start value.
                    let (fmt, start) = self
                        .numbering
                        .level(num, l)
                        .map_or_else(|| ("decimal".to_string(), 1), |x| (x.fmt, x.start));
                    label.push_str(&format_number(start, &fmt).replace('%', "%%"));
                }
            } else if c == '%' {
                label.push_str("%%");
            } else {
                label.push(c);
            }
        }
        if label == format!("%{depth}.") {
            label.clear();
        }
        ListStyle {
            format: number_format(&lvl.fmt),
            label,
            bullet: String::new(),
        }
    }

    /// Fold list and quote items into nested blocks.
    fn fold(&mut self, items: Vec<Item>) -> Vec<Block> {
        struct Open {
            level: u32,
            num: String,
            ordered: bool,
            start: u32,
            items: Vec<Vec<Block>>,
            style: ListStyle,
        }
        fn close(stack: &mut Vec<Open>, out: &mut Vec<Block>) {
            if let Some(o) = stack.pop() {
                let list = Block::List {
                    ordered: o.ordered,
                    start: o.start,
                    items: o.items,
                    style: o.style,
                };
                attach(stack, out, list);
            }
        }
        fn attach(stack: &mut [Open], out: &mut Vec<Block>, block: Block) {
            match stack.last_mut() {
                Some(parent) => match parent.items.last_mut() {
                    Some(item) => item.push(block),
                    None => parent.items.push(vec![block]),
                },
                None => out.push(block),
            }
        }
        let mut out = Vec::new();
        let mut stack: Vec<Open> = Vec::new();
        let mut quote: Vec<Block> = Vec::new();
        let mut counters: HashMap<(String, u32), u32> = HashMap::new();
        for item in items {
            match item {
                Item::List { num, level, block } => {
                    if !quote.is_empty() {
                        out.push(Block::Quote(std::mem::take(&mut quote)));
                    }
                    loop {
                        match stack.last() {
                            Some(top) if top.level > level => close(&mut stack, &mut out),
                            Some(top) if top.level == level && top.num != num => {
                                close(&mut stack, &mut out);
                            }
                            Some(top) if top.level == level => break,
                            _ => {
                                let lvl = self
                                    .numbering
                                    .level(&num, level)
                                    .unwrap_or_else(Level::fallback);
                                let start = counters
                                    .get(&(num.clone(), level))
                                    .map_or(lvl.start, |c| c.saturating_add(1));
                                let parents: Vec<(&str, u32)> =
                                    stack.iter().map(|o| (o.num.as_str(), o.level)).collect();
                                let style = self.list_style(&num, level, &lvl, &parents);
                                stack.push(Open {
                                    level,
                                    num: num.clone(),
                                    ordered: lvl.ordered,
                                    start,
                                    items: Vec::new(),
                                    style,
                                });
                                break;
                            }
                        }
                    }
                    if let Some(top) = stack.last_mut() {
                        let n = top.start.saturating_add(top.items.len() as u32);
                        counters.insert((num.clone(), level), n);
                        counters.retain(|(k, l), _| !(k == &num && *l > level));
                        top.items.push(vec![block]);
                    }
                }
                Item::Quote(b) => {
                    while !stack.is_empty() {
                        close(&mut stack, &mut out);
                    }
                    quote.push(b);
                }
                Item::Block(b) => {
                    while !stack.is_empty() {
                        close(&mut stack, &mut out);
                    }
                    if !quote.is_empty() {
                        out.push(Block::Quote(std::mem::take(&mut quote)));
                    }
                    out.push(b);
                }
                Item::Section(i) => {
                    while !stack.is_empty() {
                        close(&mut stack, &mut out);
                    }
                    if !quote.is_empty() {
                        out.push(Block::Quote(std::mem::take(&mut quote)));
                    }
                    out.push(match self.section_pages.get(i.saturating_add(1)) {
                        Some(page) => Block::Para {
                            style: ParaStyle {
                                section_start: Some(*page),
                                ..ParaStyle::default()
                            },
                            inlines: Vec::new(),
                        },
                        None => Block::PageBreak,
                    });
                }
            }
        }
        while !stack.is_empty() {
            close(&mut stack, &mut out);
        }
        if !quote.is_empty() {
            out.push(Block::Quote(quote));
        }
        out
    }
}

fn collect_named<'a>(parent: &'a Element, name: &str, out: &mut Vec<&'a Element>) {
    for e in parent.elems() {
        if e.name == name {
            out.push(e);
        } else if matches!(
            e.name.as_str(),
            "w:sdt" | "w:sdtContent" | "w:customXml" | "w:ins" | "w:moveTo"
        ) {
            collect_named(e, name, out);
        }
    }
}

fn choose_alternate(e: &Element) -> Option<&Element> {
    let choice = e.child("mc:Choice");
    if let Some(c) = choice {
        let useful = c
            .descendants()
            .iter()
            .any(|d| matches!(d.name.as_str(), "a:blip" | "w:txbxContent" | "w:t" | "w:p"));
        if useful {
            return Some(c);
        }
    }
    e.child("mc:Fallback").or(choice)
}

fn classify_field(instr: &str) -> (FieldKind, String) {
    let trimmed = instr.trim();
    let word = trimmed
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    match word.as_str() {
        "PAGE" => (FieldKind::Page, String::new()),
        "NUMPAGES" | "SECTIONPAGES" => (FieldKind::Count, String::new()),
        "HYPERLINK" => {
            let rest = trimmed.get(9..).unwrap_or("").trim();
            let url = if let Some(q) = rest.strip_prefix('"') {
                q.split('"').next().unwrap_or("").to_string()
            } else if let Some(anchor) = rest.strip_prefix("\\l") {
                format!("#{}", anchor.trim().trim_matches('"'))
            } else {
                rest.split_whitespace().next().unwrap_or("").to_string()
            };
            (FieldKind::Hyperlink, url)
        }
        _ => (FieldKind::Other, String::new()),
    }
}

fn is_blank(i: &Inline) -> bool {
    matches!(i, Inline::Text { text, .. } if text.trim().is_empty())
}

fn code_text(inlines: &[Inline]) -> String {
    util::inline_text(inlines)
}

fn para_style(p: &PProps, font_size: Option<f32>) -> ParaStyle {
    ParaStyle {
        align: p.align.unwrap_or_default(),
        indent_left: p.ind_left.unwrap_or(0.0),
        indent_right: p.ind_right.unwrap_or(0.0),
        indent_first: p.ind_first.unwrap_or(0.0),
        space_before: p.before.unwrap_or(0.0),
        space_after: p.after.unwrap_or(0.0),
        line_height: p.line.and_then(|(v, auto)| {
            if v <= 0 {
                return None;
            }
            if auto {
                Some(v as f32 / 240.0)
            } else {
                let size = font_size.unwrap_or(11.0).max(1.0);
                Some(from_twips(v) / (size * 1.15))
            }
        }),
        keep_with_next: p.keep_next.unwrap_or(false),
        page_break_before: p.page_break_before.unwrap_or(false),
        tabs: resolve_tabs(&p.tabs),
        section_start: None,
    }
}

/// The tab stops left after applying sets and clears in order, by position.
fn resolve_tabs(tabs: &[(i64, Option<TabStop>)]) -> Vec<TabStop> {
    let mut stops: BTreeMap<i64, TabStop> = BTreeMap::new();
    for (pos, stop) in tabs {
        match stop {
            Some(t) => {
                stops.insert(*pos, *t);
            }
            None => {
                stops.remove(pos);
            }
        }
    }
    stops
        .into_iter()
        .filter(|(pos, _)| *pos >= 0)
        .map(|(_, t)| t)
        .take(64)
        .collect()
}

fn text_style(r: &RProps, code: bool) -> TextStyle {
    TextStyle {
        bold: r.bold == Some(true),
        italic: r.italic == Some(true),
        underline: r.underline == Some(true),
        strike: r.strike == Some(true),
        superscript: r.sup == Some(true),
        subscript: r.sub == Some(true),
        small_caps: r.small_caps == Some(true),
        code,
        font: if code { None } else { r.font.clone() },
        size: r.size,
        color: r.color.flatten(),
        highlight: r.highlight.flatten(),
        letter_spacing: r.spacing.filter(|v| v.abs() >= 0.05),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn border_line_styles() {
        let xml = br#"<w:b xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:top w:val="dashed" w:sz="8"/><w:left w:val="dotted"/><w:bottom w:val="double" w:sz="4"/><w:right w:val="dotDash"/><w:insideH w:val="wave"/><w:insideV w:val="nil"/></w:b>"#;
        let ctx = Ctx::new(std::sync::Arc::new(oxi_core::Registry::new()));
        let root = xml::parse(&ctx, &Bytes::from_static(xml), "b.xml").unwrap();
        let b = parse_borders(&root);
        let style = |s: Option<Border>| s.map(|b| b.style);
        assert_eq!(style(b.top), Some(BorderStyle::Dashed));
        assert_eq!(style(b.left), Some(BorderStyle::Dotted));
        assert_eq!(style(b.bottom), Some(BorderStyle::Double));
        assert_eq!(style(b.right), Some(BorderStyle::DashDot));
        // Styles we cannot draw fall back to a solid line.
        assert_eq!(style(b.inside_h), Some(BorderStyle::Solid));
        assert!(!b.inside_v.is_some_and(|b| b.is_visible()));
    }

    #[test]
    fn word_number_formats() {
        assert_eq!(format_number(4, "lowerRoman"), "iv");
        assert_eq!(format_number(1994, "upperRoman"), "MCMXCIV");
        assert_eq!(format_number(0, "lowerRoman"), "0");
        assert_eq!(format_number(5000, "upperRoman"), "5000");
        assert_eq!(format_number(1, "lowerLetter"), "a");
        assert_eq!(format_number(26, "upperLetter"), "Z");
        assert_eq!(format_number(27, "lowerLetter"), "aa");
        assert_eq!(format_number(u32::MAX, "lowerLetter").len(), 16);
        assert_eq!(format_number(0, "lowerLetter"), "a");
        assert_eq!(format_number(7, "decimalZero"), "07");
        assert_eq!(format_number(12, "decimal"), "12");
        assert_eq!(format_number(3, "bullet"), "");
        assert_eq!(format_number(3, "chineseCounting"), "3");
    }

    #[test]
    fn labels_follow_lvl_text() {
        let xml = br#"<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="Article %1"/></w:lvl>
<w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%2) %1%"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"#;
        let ctx = Ctx::new(std::sync::Arc::new(oxi_core::Registry::new()));
        let root = xml::parse(&ctx, &Bytes::from_static(xml), "numbering.xml").unwrap();
        let n = Numbering::parse(&root);
        assert_eq!(n.label("1", 0, &[3, 0, 0, 0, 0, 0, 0, 0, 0]), "Article III");
        assert_eq!(n.label("1", 1, &[3, 2, 0, 0, 0, 0, 0, 0, 0]), "(b) III%");
        assert_eq!(n.label("9", 0, &[1; 9]), "");
    }
}
