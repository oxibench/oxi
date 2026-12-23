//! Conditional formatting of an XLSX worksheet, evaluated for printing: value
//! and text rules, top/bottom, averages, duplicates, colour scales and simple
//! formulas. Data bars, icon sets, date rules and other formulas cannot be
//! drawn and are reported with `W-SHEET-PRINT-CONDITIONAL`.

use std::collections::BTreeSet;

use oxi_core::ir::{Border, BorderStyle, Color};
use oxi_core::{Ctx, Result};

use crate::xml::{X, XmlReader, attr, local};

/// Rules kept per sheet.
const MAX_RULES: usize = 1024;
/// Differential formats kept per workbook.
const MAX_DXFS: usize = 4096;
/// Longest formula read.
const MAX_FORMULA: usize = 512;
/// Cells looked at to collect the statistics of all rules of a sheet.
const MAX_WORK: u64 = 40_000_000;
/// Deepest formula nesting.
const MAX_DEPTH: usize = 16;

/// A 0-based inclusive cell range.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Area {
    pub r0: u32,
    pub c0: u32,
    pub r1: u32,
    pub c1: u32,
}

impl Area {
    fn has(&self, r: u32, c: u32) -> bool {
        (self.r0..=self.r1).contains(&r) && (self.c0..=self.c1).contains(&c)
    }
}

/// What a cell holds, as the rules see it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Val {
    Blank,
    Num(f64),
    Text(String),
    Bool(bool),
    Error,
}

/// A differential format: only what it sets changes.
#[derive(Debug, Clone, Default)]
pub(crate) struct Dxf {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub color: Option<Color>,
    pub fill: Option<Color>,
    pub left: Option<Border>,
    pub right: Option<Border>,
    pub top: Option<Border>,
    pub bottom: Option<Border>,
    pub num_fmt: Option<String>,
}

impl Dxf {
    /// Take from `other` what this one does not already set.
    fn fill_in(&mut self, other: &Dxf) {
        self.bold = self.bold.or(other.bold);
        self.italic = self.italic.or(other.italic);
        self.underline = self.underline.or(other.underline);
        self.strike = self.strike.or(other.strike);
        self.color = self.color.or(other.color);
        self.fill = self.fill.or(other.fill);
        self.left = self.left.or(other.left);
        self.right = self.right.or(other.right);
        self.top = self.top.or(other.top);
        self.bottom = self.bottom.or(other.bottom);
        if self.num_fmt.is_none() {
            self.num_fmt.clone_from(&other.num_fmt);
        }
    }
}

/// Resolves a `<color>`-like element against the workbook's theme.
pub(crate) type ColorOf<'a> =
    dyn Fn(&quick_xml::events::BytesStart<'_>) -> Result<Option<Color>> + 'a;

/// The `<dxfs>` of the styles part.
pub(crate) fn parse_dxfs(
    ctx: &Ctx,
    text: &str,
    what: &str,
    color: &ColorOf<'_>,
) -> Result<Vec<Dxf>> {
    let mut x = XmlReader::new(ctx, text, what);
    let mut out: Vec<Dxf> = Vec::new();
    let mut inside = false;
    let mut cur: Option<Dxf> = None;
    let mut part = "";
    let mut side = "";
    let off = |v: Option<String>| v.is_some_and(|v| v == "0" || v == "false" || v == "none");
    loop {
        match x.next()? {
            X::Start(e) => {
                let name = local(&e);
                match name.as_slice() {
                    b"dxfs" => inside = true,
                    b"dxf" if inside => cur = Some(Dxf::default()),
                    _ => {}
                }
                if let Some(d) = cur.as_mut() {
                    match name.as_slice() {
                        b"font" => part = "font",
                        b"fill" => part = "fill",
                        b"border" => part = "border",
                        b"left" | b"start" => side = "left",
                        b"right" | b"end" => side = "right",
                        b"top" => side = "top",
                        b"bottom" => side = "bottom",
                        _ => {}
                    }
                    if matches!(name.as_slice(), b"left" | b"right" | b"top" | b"bottom")
                        && let Some(b) = border_of(attr(&e, "style", what)?)
                    {
                        *side_mut(d, side) = Some(b);
                    }
                }
            }
            X::Empty(e) => {
                let name = local(&e);
                let Some(d) = cur.as_mut() else {
                    if inside && name.as_slice() == b"dxf" && out.len() < MAX_DXFS {
                        out.push(Dxf::default());
                    }
                    continue;
                };
                match (part, name.as_slice()) {
                    ("font", b"b") => d.bold = Some(!off(attr(&e, "val", what)?)),
                    ("font", b"i") => d.italic = Some(!off(attr(&e, "val", what)?)),
                    ("font", b"u") => d.underline = Some(!off(attr(&e, "val", what)?)),
                    ("font", b"strike") => d.strike = Some(!off(attr(&e, "val", what)?)),
                    ("font", b"color") => d.color = color(&e)?,
                    ("fill", b"bgColor") => d.fill = color(&e)?.or(d.fill),
                    ("fill", b"fgColor") => d.fill = d.fill.or(color(&e)?),
                    ("border", b"color") => {
                        let c = color(&e)?;
                        if let Some(b) = side_mut(d, side).as_mut() {
                            b.color = c;
                        }
                    }
                    ("border", b"left" | b"right" | b"top" | b"bottom") => {
                        if let Some(b) = border_of(attr(&e, "style", what)?) {
                            let which = match name.as_slice() {
                                b"left" => "left",
                                b"right" => "right",
                                b"top" => "top",
                                _ => "bottom",
                            };
                            *side_mut(d, which) = Some(b);
                        }
                    }
                    (_, b"numFmt") => {
                        d.num_fmt = attr(&e, "formatCode", what)?.filter(|f| f.len() <= 255);
                    }
                    _ => {}
                }
            }
            X::End => {
                // `<dxfs>` is at depth 1, its `<dxf>` children at depth 2.
                if inside && x.depth() == 2 {
                    if let Some(d) = cur.take()
                        && out.len() < MAX_DXFS
                    {
                        out.push(d);
                    }
                    part = "";
                } else if inside && x.depth() < 2 {
                    break;
                }
            }
            X::Eof => break,
            X::Text(_) => {}
        }
    }
    Ok(out)
}

fn side_mut<'a>(d: &'a mut Dxf, side: &str) -> &'a mut Option<Border> {
    match side {
        "left" => &mut d.left,
        "right" => &mut d.right,
        "top" => &mut d.top,
        _ => &mut d.bottom,
    }
}

fn border_of(style: Option<String>) -> Option<Border> {
    let style = style.filter(|s| !s.is_empty() && s != "none")?;
    Some(Border {
        width: match style.as_str() {
            "thick" => 2.0,
            s if s.starts_with("medium") => 1.25,
            "hair" => 0.25,
            _ => 0.5,
        },
        color: None,
        style: match style.as_str() {
            "double" => BorderStyle::Double,
            "dotted" | "hair" => BorderStyle::Dotted,
            s if s.to_ascii_lowercase().contains("dash") => BorderStyle::Dashed,
            _ => BorderStyle::Solid,
        },
    })
}

/// A threshold of a colour scale.
#[derive(Debug, Clone, Default)]
struct Cfvo {
    kind: String,
    val: f64,
}

#[derive(Debug, Clone)]
enum Kind {
    CellIs(String),
    /// Operator and the text looked for.
    Text(String, String),
    Blanks(bool),
    Errors(bool),
    Top {
        rank: u32,
        percent: bool,
        bottom: bool,
    },
    Average {
        above: bool,
        equal: bool,
        std_dev: f64,
    },
    Duplicate(bool),
    Scale,
    Expression,
    Unsupported(String),
}

#[derive(Debug, Clone)]
struct Rule {
    areas: Vec<Area>,
    priority: i64,
    stop: bool,
    dxf: Option<usize>,
    kind: Kind,
    formulas: Vec<String>,
    stops: Vec<Cfvo>,
    colors: Vec<Color>,
    /// Filled in by [`Rules::prepare`].
    stats: Stats,
}

#[derive(Debug, Clone, Default)]
struct Stats {
    /// The numbers under the rule, ascending.
    sorted: Vec<f64>,
    mean: f64,
    deviation: f64,
    /// Values that occur more than once.
    repeated: BTreeSet<String>,
}

/// The conditional formatting of one sheet.
#[derive(Debug, Clone, Default)]
pub(crate) struct Rules {
    rules: Vec<Rule>,
}

/// What the rules do to one cell.
#[derive(Debug, Default)]
pub(crate) struct Effect {
    pub dxf: Dxf,
}

/// Read the `<conditionalFormatting>` blocks of a worksheet part.
pub(crate) fn parse(
    ctx: &Ctx,
    text: &str,
    what: &str,
    color: &ColorOf<'_>,
    ranges: &dyn Fn(&str) -> Option<Area>,
) -> Result<Rules> {
    let mut out = Rules::default();
    if !text.contains("conditionalFormatting") {
        return Ok(out);
    }
    let mut x = XmlReader::new(ctx, text, what);
    let mut areas: Vec<Area> = Vec::new();
    let mut rule: Option<Rule> = None;
    let mut in_formula = false;
    let mut dropped = false;
    loop {
        let (e, empty) = match x.next()? {
            X::Start(e) => (e, false),
            X::Empty(e) => (e, true),
            X::Text(t) => {
                if in_formula
                    && let Some(f) = rule.as_mut().and_then(|r| r.formulas.last_mut())
                    && f.len() + t.len() <= MAX_FORMULA + 1
                {
                    f.push_str(&t);
                }
                continue;
            }
            X::End => {
                in_formula = false;
                // `worksheet` > `conditionalFormatting` > `cfRule`.
                if x.depth() == 2
                    && let Some(r) = rule.take()
                {
                    if out.rules.len() < MAX_RULES {
                        out.rules.push(r);
                    } else {
                        dropped = true;
                    }
                }
                continue;
            }
            X::Eof => break,
        };
        match local(&e).as_slice() {
            // Extensions repeat the rules in another form.
            b"extLst" | b"sheetData" if !empty => x.skip()?,
            b"conditionalFormatting" => {
                areas = attr(&e, "sqref", what)?
                    .unwrap_or_default()
                    .split_whitespace()
                    .take(256)
                    .filter_map(ranges)
                    .collect();
            }
            b"cfRule" => {
                let ty = attr(&e, "type", what)?.unwrap_or_default();
                let op = attr(&e, "operator", what)?.unwrap_or_default();
                let flag = |v: Option<String>| v.is_some_and(|v| v == "1" || v == "true");
                let looked_for = attr(&e, "text", what)?.unwrap_or_default();
                let kind = match ty.as_str() {
                    "cellIs" => Kind::CellIs(op),
                    "containsText" | "notContainsText" | "beginsWith" | "endsWith" => {
                        Kind::Text(ty.clone(), looked_for.to_lowercase())
                    }
                    "containsBlanks" => Kind::Blanks(true),
                    "notContainsBlanks" => Kind::Blanks(false),
                    "containsErrors" => Kind::Errors(true),
                    "notContainsErrors" => Kind::Errors(false),
                    "top10" => Kind::Top {
                        rank: attr(&e, "rank", what)?
                            .and_then(|v| v.trim().parse().ok())
                            .unwrap_or(10),
                        percent: flag(attr(&e, "percent", what)?),
                        bottom: flag(attr(&e, "bottom", what)?),
                    },
                    "aboveAverage" => Kind::Average {
                        above: attr(&e, "aboveAverage", what)?
                            .is_none_or(|v| v != "0" && v != "false"),
                        equal: flag(attr(&e, "equalAverage", what)?),
                        std_dev: attr(&e, "stdDev", what)?
                            .and_then(|v| v.trim().parse().ok())
                            .unwrap_or(0.0),
                    },
                    "duplicateValues" => Kind::Duplicate(true),
                    "uniqueValues" => Kind::Duplicate(false),
                    "colorScale" => Kind::Scale,
                    "expression" => Kind::Expression,
                    "dataBar" => Kind::Unsupported("data bars".into()),
                    "iconSet" => Kind::Unsupported("icon sets".into()),
                    "timePeriod" => Kind::Unsupported("date rules".into()),
                    _ => Kind::Unsupported("an unknown rule".into()),
                };
                let r = Rule {
                    areas: areas.clone(),
                    priority: attr(&e, "priority", what)?
                        .and_then(|v| v.trim().parse().ok())
                        .unwrap_or(i64::MAX),
                    stop: flag(attr(&e, "stopIfTrue", what)?),
                    dxf: attr(&e, "dxfId", what)?.and_then(|v| v.trim().parse().ok()),
                    kind,
                    formulas: Vec::new(),
                    stops: Vec::new(),
                    colors: Vec::new(),
                    stats: Stats::default(),
                };
                if empty {
                    if out.rules.len() < MAX_RULES {
                        out.rules.push(r);
                    } else {
                        dropped = true;
                    }
                } else {
                    rule = Some(r);
                }
            }
            b"formula" if !empty => {
                if let Some(r) = rule.as_mut()
                    && r.formulas.len() < 3
                {
                    r.formulas.push(String::new());
                    in_formula = true;
                }
            }
            b"cfvo" => {
                if let Some(r) = rule.as_mut()
                    && r.stops.len() < 3
                {
                    r.stops.push(Cfvo {
                        kind: attr(&e, "type", what)?.unwrap_or_default(),
                        val: attr(&e, "val", what)?
                            .and_then(|v| v.trim().parse().ok())
                            .unwrap_or(0.0),
                    });
                }
            }
            b"color" => {
                if let Some(r) = rule.as_mut()
                    && r.colors.len() < 3
                {
                    r.colors.push(color(&e)?.unwrap_or(Color::BLACK));
                }
            }
            _ => {}
        }
    }
    if dropped {
        ctx.warn(
            "W-SHEET-PRINT-CONDITIONAL",
            format!(
                "`{what}` has more than {MAX_RULES} conditional formats; the rest were left out"
            ),
        );
    }
    out.rules.sort_by_key(|r| r.priority);
    Ok(out)
}

impl Rules {
    pub(crate) fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }

    /// Collect what each rule needs to know about all its cells, and report
    /// the rules that cannot be shown.
    pub(crate) fn prepare(
        &mut self,
        ctx: &Ctx,
        sheet: &str,
        cells: impl Iterator<Item = (u32, u32, Val)> + Clone,
        count: usize,
    ) -> Result<()> {
        let mut missing: BTreeSet<String> = BTreeSet::new();
        let mut work = 0u64;
        for rule in &mut self.rules {
            ctx.check_cancelled()?;
            match &rule.kind {
                Kind::Unsupported(what) => {
                    missing.insert(what.clone());
                    continue;
                }
                Kind::Expression | Kind::CellIs(_) => {
                    let readable = rule
                        .formulas
                        .iter()
                        .all(|f| eval(f, &|_, _| Val::Num(1.0), (0, 0), (0, 0)).is_some());
                    if !readable {
                        missing.insert("rules with formulas".into());
                        rule.kind = Kind::Unsupported(String::new());
                    }
                    continue;
                }
                Kind::Top { .. } | Kind::Average { .. } | Kind::Scale | Kind::Duplicate(_) => {}
                _ => continue,
            }
            work = work.saturating_add(count as u64);
            if work > MAX_WORK {
                missing.insert("some rules of a very large sheet".into());
                rule.kind = Kind::Unsupported(String::new());
                continue;
            }
            let mut sorted = Vec::new();
            let mut seen: BTreeSet<String> = BTreeSet::new();
            let mut repeated = BTreeSet::new();
            let duplicates = matches!(rule.kind, Kind::Duplicate(_));
            for (r, c, v) in cells.clone() {
                if !rule.areas.iter().any(|a| a.has(r, c)) {
                    continue;
                }
                if duplicates {
                    if let Some(k) = key(&v)
                        && !seen.insert(k.clone())
                    {
                        repeated.insert(k);
                    }
                } else if let Val::Num(n) = v
                    && n.is_finite()
                {
                    sorted.push(n);
                }
            }
            sorted.sort_by(f64::total_cmp);
            let n = sorted.len().max(1) as f64;
            let mean = sorted.iter().sum::<f64>() / n;
            let deviation =
                (sorted.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / n).sqrt();
            rule.stats = Stats {
                sorted,
                mean,
                deviation,
                repeated,
            };
        }
        if !missing.is_empty() {
            let list: Vec<String> = missing.into_iter().collect();
            let shown: String = sheet.chars().take(64).collect();
            ctx.warn(
                "W-SHEET-PRINT-CONDITIONAL",
                format!(
                    "sheet `{shown}` has conditional formatting that is not printed: {}",
                    list.join(", ")
                ),
            );
        }
        Ok(())
    }

    /// What the rules make of the cell at `(r, c)`, the higher priority first.
    pub(crate) fn effect(
        &self,
        r: u32,
        c: u32,
        dxfs: &[Dxf],
        value: &dyn Fn(u32, u32) -> Val,
    ) -> Option<Effect> {
        let mut out: Option<Effect> = None;
        let mut own: Option<Val> = None;
        for rule in &self.rules {
            if !rule.areas.iter().any(|a| a.has(r, c)) {
                continue;
            }
            let v = own.get_or_insert_with(|| value(r, c));
            if matches!(rule.kind, Kind::Scale) {
                if let Some(color) = scale_color(rule, v) {
                    let e = out.get_or_insert_with(Effect::default);
                    e.dxf.fill = e.dxf.fill.or(Some(color));
                }
                continue;
            }
            if !matches(rule, v, (r, c), value) {
                continue;
            }
            if let Some(d) = rule.dxf.and_then(|i| dxfs.get(i)) {
                out.get_or_insert_with(Effect::default).dxf.fill_in(d);
            }
            if rule.stop {
                break;
            }
        }
        out
    }
}

/// What makes two values duplicates of each other.
fn key(v: &Val) -> Option<String> {
    match v {
        Val::Num(n) => Some(format!("n{n}")),
        Val::Text(t) if !t.is_empty() => Some(format!("t{}", t.to_lowercase())),
        Val::Bool(b) => Some(format!("b{b}")),
        _ => None,
    }
}

fn matches(rule: &Rule, v: &Val, at: (u32, u32), value: &dyn Fn(u32, u32) -> Val) -> bool {
    // References in a rule are relative to the top left cell of its ranges.
    let base = rule
        .areas
        .iter()
        .map(|a| (a.r0, a.c0))
        .min()
        .unwrap_or((0, 0));
    let formula = |i: usize| rule.formulas.get(i).and_then(|f| eval(f, value, base, at));
    match &rule.kind {
        Kind::CellIs(op) => {
            let Some(a) = formula(0) else { return false };
            // A blank cell compares as zero or as an empty text.
            let v = match (v, &a) {
                (Val::Blank, Val::Num(_)) => Val::Num(0.0),
                (Val::Blank, _) => Val::Text(String::new()),
                (v, _) => v.clone(),
            };
            let ord = |b: &Val| compare(&v, b);
            use std::cmp::Ordering::{Equal, Greater, Less};
            match op.as_str() {
                "lessThan" => ord(&a) == Some(Less),
                "lessThanOrEqual" => matches!(ord(&a), Some(Less | Equal)),
                "equal" => ord(&a) == Some(Equal),
                "notEqual" => ord(&a) != Some(Equal),
                "greaterThanOrEqual" => matches!(ord(&a), Some(Greater | Equal)),
                "greaterThan" => ord(&a) == Some(Greater),
                "between" | "notBetween" => {
                    let Some(b) = formula(1) else { return false };
                    let (lo, hi) = if compare(&a, &b) == Some(Greater) {
                        (&b, &a)
                    } else {
                        (&a, &b)
                    };
                    let inside = matches!(ord(lo), Some(Greater | Equal))
                        && matches!(ord(hi), Some(Less | Equal));
                    inside == (op == "between")
                }
                _ => false,
            }
        }
        Kind::Text(op, want) => {
            let have = match v {
                Val::Text(t) => t.to_lowercase(),
                Val::Num(n) => n.to_string(),
                Val::Bool(b) => b.to_string(),
                Val::Blank => String::new(),
                Val::Error => return false,
            };
            match op.as_str() {
                "containsText" => have.contains(want.as_str()),
                "notContainsText" => !have.contains(want.as_str()),
                "beginsWith" => have.starts_with(want.as_str()),
                _ => have.ends_with(want.as_str()),
            }
        }
        Kind::Blanks(blank) => {
            let is = match v {
                Val::Blank => true,
                Val::Text(t) => t.trim().is_empty(),
                _ => false,
            };
            is == *blank
        }
        Kind::Errors(error) => matches!(v, Val::Error) == *error,
        Kind::Top {
            rank,
            percent,
            bottom,
        } => {
            let Val::Num(n) = v else { return false };
            let len = rule.stats.sorted.len();
            if len == 0 || *rank == 0 {
                return false;
            }
            let take = if *percent {
                (len.saturating_mul((*rank).min(100) as usize) / 100).max(1)
            } else {
                (*rank as usize).min(len)
            };
            let i = if *bottom { take - 1 } else { len - take };
            rule.stats
                .sorted
                .get(i)
                .is_some_and(|edge| if *bottom { n <= edge } else { n >= edge })
        }
        Kind::Average {
            above,
            equal,
            std_dev,
        } => {
            let Val::Num(n) = v else { return false };
            if rule.stats.sorted.is_empty() {
                return false;
            }
            let off = std_dev * rule.stats.deviation;
            let edge = rule.stats.mean + if *above { off } else { -off };
            if *equal && (*n - edge).abs() < f64::EPSILON {
                return true;
            }
            if *above { *n > edge } else { *n < edge }
        }
        Kind::Duplicate(wanted) => {
            key(v).is_some_and(|k| rule.stats.repeated.contains(&k) == *wanted)
        }
        Kind::Expression => formula(0).is_some_and(|r| truthy(&r)),
        Kind::Scale | Kind::Unsupported(_) => false,
    }
}

fn truthy(v: &Val) -> bool {
    match v {
        Val::Bool(b) => *b,
        Val::Num(n) => *n != 0.0,
        _ => false,
    }
}

/// Numbers before texts before booleans, as Excel orders them; texts ignore
/// case.
fn compare(a: &Val, b: &Val) -> Option<std::cmp::Ordering> {
    let rank = |v: &Val| match v {
        Val::Blank | Val::Num(_) => 0,
        Val::Text(_) => 1,
        Val::Bool(_) => 2,
        Val::Error => 3,
    };
    match (a, b) {
        (Val::Error, _) | (_, Val::Error) => None,
        (Val::Num(x), Val::Num(y)) => x.partial_cmp(y),
        (Val::Text(x), Val::Text(y)) => Some(x.to_lowercase().cmp(&y.to_lowercase())),
        (Val::Bool(x), Val::Bool(y)) => Some(x.cmp(y)),
        (Val::Blank, Val::Blank) => Some(std::cmp::Ordering::Equal),
        (Val::Blank, Val::Num(y)) => 0.0f64.partial_cmp(y),
        (Val::Num(x), Val::Blank) => x.partial_cmp(&0.0),
        (Val::Blank, Val::Text(y)) => Some("".cmp(y.as_str())),
        (Val::Text(x), Val::Blank) => Some(x.as_str().cmp("")),
        _ => Some(rank(a).cmp(&rank(b))),
    }
}

fn scale_color(rule: &Rule, v: &Val) -> Option<Color> {
    let Val::Num(n) = v else { return None };
    let s = &rule.stats.sorted;
    let (min, max) = (*s.first()?, *s.last()?);
    let points: Vec<(f64, Color)> = rule
        .stops
        .iter()
        .zip(&rule.colors)
        .map(|(cfvo, color)| {
            let at = match cfvo.kind.as_str() {
                "min" => min,
                "max" => max,
                "percent" => min + (max - min) * cfvo.val / 100.0,
                "percentile" => {
                    let k = (cfvo.val / 100.0).clamp(0.0, 1.0) * (s.len() - 1) as f64;
                    let lo = s.get(k.floor() as usize).copied().unwrap_or(min);
                    let hi = s.get(k.ceil() as usize).copied().unwrap_or(max);
                    lo + (hi - lo) * (k - k.floor())
                }
                _ => cfvo.val,
            };
            (at, *color)
        })
        .collect();
    let first = points.first()?;
    if *n <= first.0 {
        return Some(first.1);
    }
    for pair in points.windows(2) {
        let [(a, ca), (b, cb)] = pair else { continue };
        if *n <= *b {
            let t = if b > a {
                ((n - a) / (b - a)).clamp(0.0, 1.0) as f32
            } else {
                1.0
            };
            let mix = |x: f32, y: f32| x + (y - x) * t;
            return Some(Color {
                r: mix(ca.r, cb.r),
                g: mix(ca.g, cb.g),
                b: mix(ca.b, cb.b),
                a: 1.0,
            });
        }
    }
    points.last().map(|p| p.1)
}

// ------------------------------------------------------------- formulas

/// Evaluate the simple formulas rules are usually made of: constants, cell
/// references, comparisons, arithmetic and a few functions. `None` for
/// anything else.
fn eval(
    formula: &str,
    value: &dyn Fn(u32, u32) -> Val,
    base: (u32, u32),
    at: (u32, u32),
) -> Option<Val> {
    if formula.len() > MAX_FORMULA {
        return None;
    }
    let mut p = Parser {
        chars: formula.trim().trim_start_matches('=').chars().collect(),
        i: 0,
        value,
        base,
        at,
        depth: 0,
    };
    let v = p.comparison()?;
    p.space();
    (p.i >= p.chars.len()).then_some(v)
}

struct Parser<'a> {
    chars: Vec<char>,
    i: usize,
    value: &'a dyn Fn(u32, u32) -> Val,
    base: (u32, u32),
    at: (u32, u32),
    depth: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.i).copied()
    }

    fn space(&mut self) {
        while self.peek().is_some_and(char::is_whitespace) {
            self.i += 1;
        }
    }

    fn eat(&mut self, c: char) -> bool {
        self.space();
        if self.peek() == Some(c) {
            self.i += 1;
            true
        } else {
            false
        }
    }

    fn comparison(&mut self) -> Option<Val> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return None;
        }
        let a = self.sum()?;
        self.space();
        let op = match self.peek() {
            Some(c @ ('=' | '<' | '>')) => {
                self.i += 1;
                let mut op = c.to_string();
                if let Some(d @ ('=' | '>')) = self.peek()
                    && c != '='
                {
                    op.push(d);
                    self.i += 1;
                }
                op
            }
            _ => {
                self.depth -= 1;
                return Some(a);
            }
        };
        let b = self.sum()?;
        self.depth -= 1;
        use std::cmp::Ordering::{Equal, Greater, Less};
        let ord = compare(&a, &b);
        Some(Val::Bool(match op.as_str() {
            "=" => ord == Some(Equal),
            "<>" => ord != Some(Equal),
            "<" => ord == Some(Less),
            "<=" => matches!(ord, Some(Less | Equal)),
            ">" => ord == Some(Greater),
            ">=" => matches!(ord, Some(Greater | Equal)),
            _ => return None,
        }))
    }

    fn sum(&mut self) -> Option<Val> {
        let mut v = self.product()?;
        loop {
            self.space();
            match self.peek() {
                Some(op @ ('+' | '-')) => {
                    self.i += 1;
                    let b = self.product()?;
                    v = arithmetic(&v, &b, op);
                }
                _ => return Some(v),
            }
        }
    }

    fn product(&mut self) -> Option<Val> {
        let mut v = self.atom()?;
        loop {
            self.space();
            match self.peek() {
                Some(op @ ('*' | '/')) => {
                    self.i += 1;
                    let b = self.atom()?;
                    v = arithmetic(&v, &b, op);
                }
                _ => return Some(v),
            }
        }
    }

    fn atom(&mut self) -> Option<Val> {
        self.space();
        let c = self.peek()?;
        if c == '(' {
            self.i += 1;
            let v = self.comparison()?;
            return self.eat(')').then_some(v);
        }
        if c == '-' {
            self.i += 1;
            self.depth += 1;
            if self.depth > MAX_DEPTH {
                return None;
            }
            let v = self.atom()?;
            self.depth -= 1;
            return Some(arithmetic(&Val::Num(0.0), &v, '-'));
        }
        if c == '"' {
            self.i += 1;
            let mut s = String::new();
            loop {
                let c = self.peek()?;
                self.i += 1;
                if c == '"' {
                    if self.peek() == Some('"') {
                        self.i += 1;
                    } else {
                        return Some(Val::Text(s));
                    }
                }
                s.push(c);
            }
        }
        if c.is_ascii_digit() || c == '.' {
            let mut s = String::new();
            while let Some(c) = self.peek()
                && (c.is_ascii_digit() || c == '.')
            {
                s.push(c);
                self.i += 1;
            }
            return s.parse().ok().map(Val::Num);
        }
        let mut word = String::new();
        while let Some(c) = self.peek()
            && (c.is_ascii_alphanumeric() || c == '$')
        {
            word.push(c);
            self.i += 1;
        }
        if self.eat('(') {
            return self.call(&word.to_ascii_uppercase());
        }
        match word.to_ascii_uppercase().as_str() {
            "TRUE" => return Some(Val::Bool(true)),
            "FALSE" => return Some(Val::Bool(false)),
            _ => {}
        }
        let (r, c) = self.reference(&word)?;
        Some((self.value)(r, c))
    }

    fn call(&mut self, name: &str) -> Option<Val> {
        let mut args = Vec::new();
        if !self.eat(')') {
            loop {
                args.push(self.comparison()?);
                if args.len() > 30 {
                    return None;
                }
                if self.eat(')') {
                    break;
                }
                if !self.eat(',') {
                    return None;
                }
            }
        }
        Some(match (name, args.as_slice()) {
            ("ROW", []) => Val::Num(f64::from(self.at.0) + 1.0),
            ("COLUMN", []) => Val::Num(f64::from(self.at.1) + 1.0),
            ("MOD", [Val::Num(a), Val::Num(b)]) if *b != 0.0 => Val::Num(a - b * (a / b).floor()),
            ("MOD", [_, _]) => Val::Error,
            ("AND", [_, ..]) => Val::Bool(args.iter().all(truthy)),
            ("OR", [_, ..]) => Val::Bool(args.iter().any(truthy)),
            ("NOT", [a]) => Val::Bool(!truthy(a)),
            ("ISBLANK", [a]) => Val::Bool(*a == Val::Blank),
            ("ISNUMBER", [a]) => Val::Bool(matches!(a, Val::Num(_))),
            ("LEN", [a]) => Val::Num(match a {
                Val::Text(t) => t.chars().count() as f64,
                Val::Num(n) => n.to_string().len() as f64,
                _ => 0.0,
            }),
            _ => return None,
        })
    }

    /// `A1`, `$A1`, `A$1`: moved with the cell unless held by `$`.
    fn reference(&self, word: &str) -> Option<(u32, u32)> {
        let mut rest = word;
        let col_fixed = rest.starts_with('$');
        rest = rest.strip_prefix('$').unwrap_or(rest);
        let letters: String = rest.chars().take_while(char::is_ascii_alphabetic).collect();
        rest = rest.get(letters.len()..)?;
        let row_fixed = rest.starts_with('$');
        rest = rest.strip_prefix('$').unwrap_or(rest);
        if letters.is_empty() || letters.len() > 3 || rest.is_empty() {
            return None;
        }
        let row: u32 = rest.parse::<u32>().ok()?.checked_sub(1)?;
        let col = letters
            .chars()
            .fold(0u32, |n, c| {
                n * 26 + (c.to_ascii_uppercase() as u32 - 'A' as u32 + 1)
            })
            .checked_sub(1)?;
        let shift = |v: u32, at: u32, base: u32, fixed: bool| {
            if fixed {
                v
            } else {
                v.saturating_add(at.saturating_sub(base))
            }
        };
        Some((
            shift(row, self.at.0, self.base.0, row_fixed),
            shift(col, self.at.1, self.base.1, col_fixed),
        ))
    }
}

fn arithmetic(a: &Val, b: &Val, op: char) -> Val {
    let num = |v: &Val| match v {
        Val::Num(n) => Some(*n),
        Val::Blank => Some(0.0),
        Val::Bool(b) => Some(f64::from(u8::from(*b))),
        _ => None,
    };
    let (Some(a), Some(b)) = (num(a), num(b)) else {
        return Val::Error;
    };
    let r = match op {
        '+' => a + b,
        '-' => a - b,
        '*' => a * b,
        _ => a / b,
    };
    if r.is_finite() {
        Val::Num(r)
    } else {
        Val::Error
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn run(f: &str) -> Option<Val> {
        let value = |r: u32, c: u32| Val::Num(f64::from(r * 10 + c));
        eval(f, &value, (0, 0), (2, 1))
    }

    #[test]
    fn formulas_compare_move_references_and_refuse_the_rest() {
        assert_eq!(run("MOD(ROW(),2)=1"), Some(Val::Bool(true)));
        assert_eq!(run("$A1>5"), Some(Val::Bool(true))); // A3
        assert_eq!(run("A$1"), Some(Val::Num(1.0))); // B1
        assert_eq!(run("AND(A1>0, A1<100)"), Some(Val::Bool(true)));
        assert_eq!(run("VLOOKUP(A1,B:B,1)"), None);
        assert_eq!(run("Sheet2!A1"), None);
        assert_eq!(run(&"(".repeat(400)), None);
        assert_eq!(run(&"-".repeat(400)), None);
    }
}
