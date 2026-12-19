//! Page layout analysis: glyphs to segments (runs on one baseline), segments
//! to blocks, blocks to reading order across columns, and tables from
//! ruling lines or column alignment. Heuristic by nature.

use crate::interp::{Glyph, PageScan, Rule, Shade};
use crate::util::Rect;

/// One styled span inside a [`Segment`].
#[derive(Debug, Clone)]
pub(crate) struct StyleRun {
    pub text: String,
    pub size: f32,
    pub bold: bool,
    pub italic: bool,
    pub color: [f32; 3],
    pub font: String,
}

/// A run of glyphs on one baseline without a large gap.
#[derive(Debug, Clone)]
pub(crate) struct Segment {
    pub text: String,
    /// Styled pieces of `text`, in order. Their texts concatenate to `text`
    /// before trimming.
    pub runs: Vec<StyleRun>,
    /// Glyph index for every char of `text` (`None` for synthesized spaces).
    pub chars: Vec<Option<usize>>,
    pub x0: f32,
    pub x1: f32,
    /// Baseline.
    pub y: f32,
    pub size: f32,
    pub bold: bool,
}

/// Lines of text that belong together.
#[derive(Debug, Clone)]
pub(crate) struct Block {
    pub lines: Vec<Segment>,
    pub bbox: Rect,
    pub size: f32,
    pub bold: bool,
}

impl Block {
    fn from(seg: Segment) -> Self {
        let bbox = seg_bbox(&seg);
        Self {
            size: seg.size,
            bold: seg.bold,
            lines: vec![seg],
            bbox,
        }
    }
    /// The block's text with lines joined by newlines.
    pub(crate) fn text(&self) -> String {
        self.lines
            .iter()
            .map(|l| l.text.trim_end())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

/// A table found on a page.
#[derive(Debug, Clone)]
pub(crate) struct Table {
    pub bbox: Rect,
    pub rows: Vec<Vec<String>>,
    /// Fill colour per cell, parallel to `rows`. Empty when none were found.
    pub fills: Vec<Vec<Option<[f32; 3]>>>,
}

/// An item in reading order.
#[derive(Debug, Clone)]
pub(crate) enum Item {
    Block(Block),
    Table(Table),
}

/// Laid-out page.
#[derive(Debug, Clone, Default)]
pub(crate) struct Layout {
    pub items: Vec<Item>,
    pub images: Vec<crate::interp::Placed>,
    pub shades: Vec<Shade>,
    /// Vector art or shading the document IR cannot represent.
    pub complex: bool,
}

fn seg_bbox(s: &Segment) -> Rect {
    [s.x0, s.y - s.size * 0.22, s.x1, s.y + s.size * 0.78]
}

fn rect_area(r: Rect) -> f32 {
    (r[2] - r[0]).abs() * (r[3] - r[1]).abs()
}

fn overlap(a: Rect, b: Rect) -> f32 {
    let x0 = a[0].max(b[0]);
    let y0 = a[1].max(b[1]);
    let x1 = a[2].min(b[2]);
    let y1 = a[3].min(b[3]);
    (x1 - x0).max(0.0) * (y1 - y0).max(0.0)
}

/// Fill behind `target`, ignoring a shade that covers most of the page.
pub(crate) fn shade_for(
    shades: &[Shade],
    target: Rect,
    page_area: f32,
) -> Option<(usize, [f32; 3])> {
    let carea = rect_area(target).max(1.0);
    shades
        .iter()
        .enumerate()
        .find(|(_, s)| {
            let sarea = rect_area(s.bbox);
            if page_area > 1.0 && sarea > page_area * 0.85 {
                return false;
            }
            overlap(s.bbox, target) >= carea * 0.45
        })
        .map(|(i, s)| (i, s.color))
}

/// A shade about the size of one cell.
fn cell_shade(shades: &[Shade], cell: Rect) -> Option<[f32; 3]> {
    let carea = rect_area(cell).max(1.0);
    shades
        .iter()
        .find(|s| rect_area(s.bbox) <= carea * 4.0 && overlap(s.bbox, cell) >= carea * 0.45)
        .map(|s| s.color)
}

fn union(a: Rect, b: Rect) -> Rect {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

fn style_run(text: &str, g: &Glyph) -> StyleRun {
    StyleRun {
        text: text.to_string(),
        size: g.size,
        bold: g.bold,
        italic: g.italic,
        color: g.color,
        font: g.font.clone(),
    }
}

fn same_run(r: &StyleRun, g: &Glyph) -> bool {
    r.bold == g.bold
        && r.italic == g.italic
        && r.font == g.font
        && (r.size - g.size).abs() < 0.4
        && r.color
            .iter()
            .zip(g.color)
            .all(|(a, b)| (a - b).abs() < 0.02)
}

fn push_run(seg: &mut Segment, g: &Glyph) {
    if seg.runs.last().is_some_and(|r| same_run(r, g)) {
        if let Some(r) = seg.runs.last_mut() {
            r.text.push_str(&g.text);
        }
    } else {
        seg.runs.push(style_run(&g.text, g));
    }
}

/// Group the given glyphs into segments, top to bottom then left to right.
pub(crate) fn segments(glyphs: &[Glyph], subset: &[usize]) -> Vec<Segment> {
    let mut idx: Vec<usize> = subset
        .iter()
        .copied()
        .filter(|&i| {
            glyphs
                .get(i)
                .is_some_and(|g| g.size > 0.0 && g.x.is_finite() && g.y.is_finite())
        })
        .collect();
    idx.sort_by(|&a, &b| {
        let (ga, gb) = (&glyphs[a], &glyphs[b]);
        gb.y.total_cmp(&ga.y).then(ga.x.total_cmp(&gb.x))
    });
    // Cluster into lines by baseline.
    let mut lines: Vec<Vec<usize>> = Vec::new();
    let mut anchor = f32::NAN;
    let mut anchor_size = 0.0f32;
    for i in idx {
        let g = &glyphs[i];
        let tol = (anchor_size.max(g.size) * 0.35).max(1.0);
        match lines.last_mut() {
            Some(line) if (anchor - g.y).abs() <= tol => line.push(i),
            _ => {
                lines.push(vec![i]);
                anchor = g.y;
                anchor_size = g.size;
            }
        }
    }
    let mut out = Vec::new();
    for mut line in lines {
        line.sort_by(|&a, &b| glyphs[a].x.total_cmp(&glyphs[b].x));
        let mut seg: Option<Segment> = None;
        for i in line {
            let g = &glyphs[i];
            let blank = g.text.trim().is_empty();
            if let Some(s) = seg.as_mut() {
                let gap = g.x - s.x1;
                let em = s.size.max(g.size).max(1.0);
                if gap > em * 1.5 && !blank {
                    out.extend(seg.take());
                } else if !blank {
                    if gap > em * 0.15 && !s.text.ends_with(' ') {
                        s.text.push(' ');
                        s.chars.push(None);
                        if let Some(r) = s.runs.last_mut() {
                            r.text.push(' ');
                        }
                    }
                    push_run(s, g);
                    for c in g.text.chars() {
                        s.text.push(c);
                        s.chars.push(Some(i));
                    }
                    s.x1 = s.x1.max(g.x + g.w);
                    s.size = s.size.max(g.size);
                    s.bold &= g.bold;
                    continue;
                } else {
                    if !s.text.ends_with(' ') {
                        s.text.push(' ');
                        s.chars.push(Some(i));
                        if let Some(r) = s.runs.last_mut() {
                            r.text.push(' ');
                        }
                    }
                    s.x1 = s.x1.max(g.x + g.w);
                    continue;
                }
            }
            if blank {
                continue;
            }
            seg = Some(Segment {
                runs: vec![style_run(&g.text, g)],
                chars: g.text.chars().map(|_| Some(i)).collect(),
                text: g.text.clone(),
                x0: g.x,
                x1: g.x + g.w,
                y: g.y,
                size: g.size,
                bold: g.bold,
            });
        }
        out.extend(seg);
    }
    for s in &mut out {
        while s.text.ends_with(' ') {
            s.text.pop();
            s.chars.pop();
        }
    }
    out.retain(|s| !s.text.is_empty());
    out
}

/// Group segments into blocks.
pub(crate) fn blocks(segs: Vec<Segment>) -> Vec<Block> {
    let mut blocks: Vec<Block> = Vec::new();
    for seg in segs {
        let sb = seg_bbox(&seg);
        let found = blocks.iter_mut().rev().take(8).find(|b| {
            let Some(last) = b.lines.last() else {
                return false;
            };
            let em = last.size.max(seg.size);
            let gap = last.y - seg.y;
            let overlap = sb[0].min(b.bbox[2]) - sb[0].max(b.bbox[0]).max(sb[0]);
            let h_overlap = seg.x0 < b.bbox[2] && seg.x1 > b.bbox[0];
            let similar = (seg.size / last.size.max(0.1) - 1.0).abs() < 0.2;
            gap > 0.0 && gap <= em * 1.7 && h_overlap && similar && overlap.is_finite()
        });
        match found {
            Some(b) => {
                b.bbox = union(b.bbox, sb);
                b.bold &= seg.bold;
                b.lines.push(seg);
            }
            None => blocks.push(Block::from(seg)),
        }
    }
    for b in &mut blocks {
        let mut sizes: Vec<f32> = b.lines.iter().map(|l| l.size).collect();
        sizes.sort_by(f32::total_cmp);
        b.size = sizes.get(sizes.len() / 2).copied().unwrap_or(b.size);
    }
    blocks
}

/// Order blocks for reading: bands of vertically overlapping blocks top to
/// bottom; inside a band, columns left to right, each top to bottom.
pub(crate) fn reading_order(mut items: Vec<Item>) -> Vec<Item> {
    let bbox = |i: &Item| match i {
        Item::Block(b) => b.bbox,
        Item::Table(t) => t.bbox,
    };
    items.sort_by(|a, b| bbox(b)[3].total_cmp(&bbox(a)[3]));
    let mut bands: Vec<(f32, Vec<Item>)> = Vec::new();
    for item in items {
        let b = bbox(&item);
        match bands.last_mut() {
            Some((bottom, members)) if b[3] > *bottom + 1.0 => {
                *bottom = bottom.min(b[1]);
                members.push(item);
            }
            _ => bands.push((b[1], vec![item])),
        }
    }
    let mut out = Vec::new();
    for (_, mut members) in bands {
        members.sort_by(|a, b| bbox(a)[0].total_cmp(&bbox(b)[0]));
        let mut columns: Vec<(f32, f32, Vec<Item>)> = Vec::new();
        for item in members {
            let b = bbox(&item);
            match columns
                .iter_mut()
                .find(|(x0, x1, _)| b[0] < *x1 && b[2] > *x0)
            {
                Some(col) => {
                    col.0 = col.0.min(b[0]);
                    col.1 = col.1.max(b[2]);
                    col.2.push(item);
                }
                None => columns.push((b[0], b[2], vec![item])),
            }
        }
        for (_, _, mut col) in columns {
            col.sort_by(|a, b| bbox(b)[3].total_cmp(&bbox(a)[3]));
            out.extend(col);
        }
    }
    out
}

// ---------------------------------------------------------------- tables

fn cluster(mut values: Vec<f32>, tol: f32) -> Vec<f32> {
    values.sort_by(f32::total_cmp);
    let mut out: Vec<f32> = Vec::new();
    for v in values {
        match out.last() {
            Some(last) if (v - last).abs() <= tol => {}
            _ => out.push(v),
        }
    }
    out
}

/// Tables bounded by ruling lines.
fn ruled_tables(scan: &PageScan) -> Vec<(Rect, Vec<f32>, Vec<f32>)> {
    let rules: Vec<&Rule> = scan.rules.iter().take(20_000).collect();
    let horizontal = |r: &Rule| (r.y1 - r.y0).abs() < 0.5;
    let n = rules.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(p: &mut [usize], mut i: usize) -> usize {
        while let Some(&up) = p.get(i) {
            if up == i {
                break;
            }
            let grand = p.get(up).copied().unwrap_or(up);
            if let Some(slot) = p.get_mut(i) {
                *slot = grand;
            }
            i = up;
        }
        i
    }
    let tol = 2.5;
    for i in 0..n {
        for j in (i + 1)..n {
            let (a, b) = (rules[i], rules[j]);
            let touch = match (horizontal(a), horizontal(b)) {
                (true, false) => {
                    b.x0 >= a.x0 - tol
                        && b.x0 <= a.x1 + tol
                        && a.y0 >= b.y0 - tol
                        && a.y0 <= b.y1 + tol
                }
                (false, true) => {
                    a.x0 >= b.x0 - tol
                        && a.x0 <= b.x1 + tol
                        && b.y0 >= a.y0 - tol
                        && b.y0 <= a.y1 + tol
                }
                _ => false,
            };
            if touch {
                let (ra, rb) = (find(&mut parent, i), find(&mut parent, j));
                if let Some(slot) = parent.get_mut(ra) {
                    *slot = rb;
                }
            }
        }
    }
    let mut groups: std::collections::BTreeMap<usize, Vec<&Rule>> =
        std::collections::BTreeMap::new();
    for (i, rule) in rules.iter().enumerate() {
        let root = find(&mut parent, i);
        groups.entry(root).or_default().push(rule);
    }
    let mut out = Vec::new();
    for (_, members) in groups {
        let ys = cluster(
            members
                .iter()
                .filter(|r| horizontal(r))
                .map(|r| r.y0)
                .collect(),
            tol,
        );
        let xs = cluster(
            members
                .iter()
                .filter(|r| !horizontal(r))
                .map(|r| r.x0)
                .collect(),
            tol,
        );
        if ys.len() < 2 || xs.len() < 2 || (ys.len() < 3 && xs.len() < 3) {
            continue;
        }
        let (Some(&x0), Some(&x1), Some(&y0), Some(&y1)) =
            (xs.first(), xs.last(), ys.first(), ys.last())
        else {
            continue;
        };
        out.push(([x0, y0, x1, y1], xs, ys));
    }
    out
}

fn cell_text(glyphs: &[Glyph], idx: &[usize]) -> String {
    segments(glyphs, idx)
        .iter()
        .map(|s| s.text.trim().to_string())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Lay out a page: tables first, then the remaining text as blocks, in
/// reading order.
pub(crate) fn layout(scan: &PageScan, page_width: f32) -> Layout {
    let glyphs = &scan.glyphs;
    let mut used = vec![false; glyphs.len()];
    let mut items: Vec<Item> = Vec::new();

    for (bbox, xs, ys) in ruled_tables(scan) {
        let cols = xs.len().saturating_sub(1);
        let rows = ys.len().saturating_sub(1);
        let mut cells: Vec<Vec<Vec<usize>>> = vec![vec![Vec::new(); cols]; rows];
        let mut any = false;
        for (i, g) in glyphs.iter().enumerate() {
            let (cx, cy) = g.center();
            if cx < bbox[0]
                || cx > bbox[2]
                || cy < bbox[1]
                || cy > bbox[3]
                || used.get(i) == Some(&true)
            {
                continue;
            }
            let c = xs.windows(2).position(|w| cx >= w[0] && cx <= w[1]);
            // Rows run top to bottom; `ys` is ascending.
            let r = ys
                .windows(2)
                .position(|w| cy >= w[0] && cy <= w[1])
                .map(|r| rows - 1 - r);
            if let (Some(r), Some(c)) = (r, c)
                && let Some(cell) = cells.get_mut(r).and_then(|row| row.get_mut(c))
            {
                cell.push(i);
                if let Some(u) = used.get_mut(i) {
                    *u = true;
                }
                any = true;
            }
        }
        if !any {
            continue;
        }
        let mut texts = Vec::new();
        let mut fills = Vec::new();
        for (ri, row) in cells.iter().enumerate() {
            let line: Vec<String> = row.iter().map(|c| cell_text(glyphs, c)).collect();
            if line.iter().all(|c| c.is_empty()) {
                continue;
            }
            let wi = rows.saturating_sub(1).saturating_sub(ri);
            let y0 = ys.get(wi).copied().unwrap_or(bbox[1]);
            let y1 = ys.get(wi + 1).copied().unwrap_or(bbox[3]);
            let mut row_fill = Vec::with_capacity(cols);
            for ci in 0..cols {
                let x0 = xs.get(ci).copied().unwrap_or(bbox[0]);
                let x1 = xs.get(ci + 1).copied().unwrap_or(bbox[2]);
                row_fill.push(cell_shade(&scan.shades, [x0, y0.min(y1), x1, y0.max(y1)]));
            }
            texts.push(line);
            fills.push(row_fill);
        }
        items.push(Item::Table(Table {
            bbox,
            rows: texts,
            fills,
        }));
    }

    let rest: Vec<usize> = (0..glyphs.len())
        .filter(|&i| used.get(i) != Some(&true))
        .collect();
    let segs = segments(glyphs, &rest);
    let (table_segs, flow) = aligned_tables(segs, page_width);
    items.extend(table_segs.into_iter().map(Item::Table));
    items.extend(blocks(flow).into_iter().map(Item::Block));
    Layout {
        items: reading_order(items),
        images: scan.images.clone(),
        shades: scan.shades.clone(),
        complex: scan.complex,
    }
}

/// A cell that is only a number, a date, a time or an amount ("1,234.50", "-3%", "$ 7", "(12)").
fn is_figure(s: &Segment) -> bool {
    let t = s.text.trim();
    t.chars().any(|c| c.is_ascii_digit())
        && t.chars().all(|c| {
            c.is_ascii_digit()
                || matches!(
                    c,
                    '.' | ','
                        | '-'
                        | '+'
                        | '%'
                        | '('
                        | ')'
                        | ' '
                        | ':'
                        | '/'
                        | '$'
                        | '€'
                        | '£'
                        | '¥'
                        | '₹'
                )
        })
}

/// Find tables from column alignment: runs of at least three lines that
/// split into the same number (≥ 2) of aligned, narrow segments.
fn aligned_tables(segs: Vec<Segment>, page_width: f32) -> (Vec<Table>, Vec<Segment>) {
    // Group segments into lines by baseline (they arrive sorted top-down).
    let mut lines: Vec<Vec<Segment>> = Vec::new();
    for s in segs {
        match lines.last_mut() {
            Some(line)
                if line
                    .first()
                    .is_some_and(|f| (f.y - s.y).abs() <= f.size.max(s.size) * 0.35) =>
            {
                line.push(s)
            }
            _ => lines.push(vec![s]),
        }
    }
    let narrow = |s: &Segment| s.x1 - s.x0 < page_width.max(1.0) * 0.4;
    // A figure is usually right-aligned under a left-aligned heading ("qty" over
    // "3"): the two do not touch, so a figure counts as aligned when it sits in
    // the heading's lane, between the cells beside it.
    let in_lane = |a: &[Segment], k: usize, q: &Segment| {
        let lo = k
            .checked_sub(1)
            .and_then(|i| a.get(i))
            .map_or(f32::MIN, |s| s.x1);
        let hi = a.get(k + 1).map_or(f32::MAX, |s| s.x0);
        q.x0 >= lo && q.x1 <= hi
    };
    let aligned = |a: &[Segment], b: &[Segment]| {
        a.len() == b.len()
            && a.iter().zip(b).enumerate().all(|(k, (p, q))| {
                let tol = p.size.max(q.size).max(4.0);
                (p.x0 - q.x0).abs() <= tol
                    || (p.x1 - q.x1).abs() <= tol
                    || (p.x0 < q.x1 && q.x0 < p.x1)
                    || ((is_figure(p) || is_figure(q)) && in_lane(a, k, q))
            })
    };
    let mut tables = Vec::new();
    let mut flow = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let Some(first) = lines.get(i) else { break };
        let candidate = first.len() >= 2 && first.iter().all(narrow);
        let mut j = i + 1;
        if candidate {
            while let (Some(prev), Some(next)) = (lines.get(j - 1), lines.get(j)) {
                let gap = prev.first().map_or(0.0, |p| p.y) - next.first().map_or(0.0, |n| n.y);
                let em = prev.first().map_or(10.0, |p| p.size);
                if aligned(prev, next) && next.iter().all(narrow) && gap > 0.0 && gap < em * 3.0 {
                    j += 1;
                } else {
                    break;
                }
            }
        }
        let rows = j - i;
        let cols = first.len();
        // Two side-by-side runs of text are a table only when the gap between
        // them is wide for their size; prose columns sit close together.
        let spacious = cols >= 3 || {
            let (mut width, mut gap, mut n) = (0.0f32, 0.0f32, 0.0f32);
            for line in lines.get(i..j).unwrap_or_default() {
                if let [a, b] = line.as_slice() {
                    width += (a.x1 - a.x0 + b.x1 - b.x0) / 2.0;
                    gap += b.x0 - a.x1;
                    n += 1.0;
                }
            }
            n > 0.0 && gap >= width * 0.5
        };
        if candidate && rows >= 3 && (cols >= 3 || rows >= 4) && spacious {
            let mut bbox = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
            let mut out_rows = Vec::new();
            for line in lines.get(i..j).unwrap_or_default() {
                for s in line {
                    bbox = union(bbox, seg_bbox(s));
                }
                out_rows.push(line.iter().map(|s| s.text.trim().to_string()).collect());
            }
            tables.push(Table {
                bbox,
                rows: out_rows,
                fills: Vec::new(),
            });
        } else {
            for line in lines.get(i..j).unwrap_or_default() {
                flow.extend(line.iter().cloned());
            }
        }
        i = j;
    }
    (tables, flow)
}

/// Plain text of a laid-out page: blocks separated by blank lines, table rows
/// with tab-separated cells.
pub(crate) fn plain_text(layout: &Layout) -> String {
    let mut parts = Vec::new();
    for item in &layout.items {
        match item {
            Item::Block(b) => parts.push(crate::bidi::logical_text(&b.text())),
            Item::Table(t) => parts.push(
                t.rows
                    .iter()
                    .map(|r| {
                        r.iter()
                            .map(|c| crate::bidi::logical_text(c))
                            .collect::<Vec<_>>()
                            .join("\t")
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
        }
    }
    parts.join("\n\n")
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::panic)]
mod tests {
    use super::*;

    fn glyphs(words: &[(&str, f32, f32)]) -> Vec<Glyph> {
        let mut out = Vec::new();
        for (word, x, y) in words {
            let mut x = *x;
            for c in word.chars() {
                out.push(Glyph {
                    text: c.to_string(),
                    x,
                    y: *y,
                    w: 5.0,
                    size: 10.0,
                    bold: false,
                    italic: false,
                    color: [0.0, 0.0, 0.0],
                    font: String::new(),
                    op: 0,
                    elem: 0,
                    code_index: 0,
                    in_form: false,
                    code_len: 1,
                    tj_adv: 500.0,
                });
                x += 5.0;
            }
        }
        out
    }

    #[test]
    fn words_lines_and_columns() {
        // Two columns of two lines each; the left column must be read first.
        let g = glyphs(&[
            ("Left", 50.0, 700.0),
            ("one", 75.0, 700.0),
            ("Left2", 50.0, 688.0),
            ("Right", 350.0, 700.0),
            ("Right2", 350.0, 688.0),
        ]);
        let scan = PageScan {
            glyphs: g,
            ..PageScan::default()
        };
        let text = plain_text(&layout(&scan, 600.0));
        assert_eq!(text, "Left one\nLeft2\n\nRight\nRight2");
    }

    #[test]
    fn right_aligned_figures_under_a_left_aligned_heading_are_a_table() {
        // A printed sheet: "name" and "qty" at the left of their columns, the
        // figures at the right of theirs, so the heading and its figures never touch.
        let mut words = Vec::new();
        for (r, y) in [700.0, 686.0, 672.0, 658.0].iter().enumerate() {
            words.push((["name", "apple", "pear", "plum"][r], 50.0, *y));
            let (w, x) = [("qty", 130.0), ("3", 160.0), ("5", 160.0), ("7", 160.0)][r];
            words.push((w, x, *y));
        }
        let scan = PageScan {
            glyphs: glyphs(&words),
            ..PageScan::default()
        };
        let l = layout(&scan, 600.0);
        let Item::Table(t) = &l.items[0] else {
            panic!("no table")
        };
        assert_eq!(t.rows.len(), 4);
        assert_eq!(t.rows[1], vec!["apple", "3"]);
    }

    #[test]
    fn aligned_table_detected() {
        let mut words = Vec::new();
        for (r, y) in [700.0, 688.0, 676.0].iter().enumerate() {
            words.push((["Name", "Ann", "Bob"][r], 50.0, *y));
            words.push((["Age", "31", "42"][r], 150.0, *y));
            words.push((["City", "Oslo", "Rome"][r], 250.0, *y));
        }
        let scan = PageScan {
            glyphs: glyphs(&words),
            ..PageScan::default()
        };
        let l = layout(&scan, 600.0);
        let Item::Table(t) = &l.items[0] else {
            panic!("no table")
        };
        assert_eq!(t.rows[1], vec!["Ann", "31", "Oslo"]);
    }
}
