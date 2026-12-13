//! Text shaping, measurement, line breaking and glyph outlines.
//!
//! Shaping uses `rustybuzz` (a pure-Rust HarfBuzz port) with the real metrics of
//! the resolved font, so kerning and ligatures count. The free functions use the
//! bundled fonts; the `*_with` variants take a resolved [`Face`] from a
//! [`FontDb`](crate::fonts::FontDb) that may include `Ctx::font_dirs`.
//!
//! Other crates may rely on this API.

use crate::fonts::{self, Face};
use oxi_core::ir::{FontSpec, PathSeg};
use rustybuzz::ttf_parser;
use std::ops::Range;
use std::sync::Arc;
use unicode_linebreak::{BreakOpportunity, linebreaks};

/// One laid-out line.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    /// The text of the line, without the trailing break.
    pub text: String,
    /// Advance width in points.
    pub width: f32,
}

/// One positioned glyph. Lengths are points at the requested size.
#[derive(Debug, Clone, PartialEq)]
pub struct ShapedGlyph {
    /// Glyph id in the face.
    pub id: u16,
    /// Byte range of the source text this glyph's cluster covers.
    pub text_range: std::ops::Range<usize>,
    /// Horizontal advance.
    pub x_advance: f32,
    /// Horizontal offset from the pen position.
    pub x_offset: f32,
    /// Vertical offset, positive is up (font convention).
    pub y_offset: f32,
}

/// A shaped run of text in one face.
#[derive(Debug, Clone, PartialEq)]
pub struct ShapedRun {
    /// Glyphs in visual order.
    pub glyphs: Vec<ShapedGlyph>,
    /// Total advance in points.
    pub width: f32,
    /// Font size in points.
    pub size: f32,
    /// Units per em of the face.
    pub units_per_em: u16,
    /// Number of characters the face has no glyph for.
    pub missing: usize,
}

fn clean_size(size: f32) -> f32 {
    if size.is_finite() && size > 0.0 {
        size.min(10_000.0)
    } else {
        0.0
    }
}

/// Shape `text` with `face` at `size` points.
pub fn shape_with(face: &Face, text: &str, size: f32) -> ShapedRun {
    shape_dir(face, text, size, None)
}

/// [`shape_with`] in a given direction: `Some(true)` right to left,
/// `Some(false)` left to right, `None` guessed from the text.
pub fn shape_dir(face: &Face, text: &str, size: f32, rtl: Option<bool>) -> ShapedRun {
    let size = clean_size(size);
    let upem = face.units_per_em.max(1);
    let empty = ShapedRun {
        glyphs: Vec::new(),
        width: 0.0,
        size,
        units_per_em: upem,
        missing: 0,
    };
    if text.is_empty() {
        return empty;
    }
    let Some(rb) = face.shaper() else {
        return empty;
    };
    let mut buffer = rustybuzz::UnicodeBuffer::new();
    buffer.push_str(text);
    buffer.guess_segment_properties();
    match rtl {
        Some(true) => buffer.set_direction(rustybuzz::Direction::RightToLeft),
        Some(false) => buffer.set_direction(rustybuzz::Direction::LeftToRight),
        None => {}
    }
    let out = rustybuzz::shape(&rb, &[], buffer);
    let scale = size / f32::from(upem);
    let infos = out.glyph_infos();
    let positions = out.glyph_positions();

    // Cluster starts, sorted, to find where each cluster ends.
    let mut starts: Vec<usize> = infos.iter().map(|i| i.cluster as usize).collect();
    starts.sort_unstable();
    starts.dedup();
    let end_of = |start: usize| {
        let i = starts.partition_point(|&s| s <= start);
        starts.get(i).copied().unwrap_or(text.len())
    };

    let mut glyphs = Vec::with_capacity(infos.len());
    let mut width = 0.0;
    let mut missing = 0;
    for (info, pos) in infos.iter().zip(positions) {
        let start = (info.cluster as usize).min(text.len());
        let id = u16::try_from(info.glyph_id).unwrap_or(0);
        if id == 0 {
            missing += 1;
        }
        let g = ShapedGlyph {
            id,
            text_range: start..end_of(start).max(start),
            x_advance: pos.x_advance as f32 * scale,
            x_offset: pos.x_offset as f32 * scale,
            y_offset: pos.y_offset as f32 * scale,
        };
        width += g.x_advance;
        glyphs.push(g);
    }
    ShapedRun {
        glyphs,
        width,
        size,
        units_per_em: upem,
        missing,
    }
}

/// A run of text in one face and direction, placed on a line.
#[derive(Debug, Clone)]
pub struct Piece {
    /// The face that draws it.
    pub face: Arc<Face>,
    /// Byte range of the line's text; glyph `text_range`s are relative to it.
    pub range: Range<usize>,
    /// The shaped glyphs, in visual order.
    pub run: ShapedRun,
    /// Pen position of the first glyph, from the start of the line, in points.
    pub x: f32,
}

/// Shape one line drawn by several faces (`segments` in logical order, from
/// [`Fallback::segments`](crate::fonts::Fallback::segments)) into pieces in
/// visual order. Bidirectional text follows the Unicode Bidirectional
/// Algorithm: the paragraph direction comes from the first strong character,
/// right-to-left runs are shaped right to left (so Arabic letters join) and
/// runs are reordered on the line.
pub fn shape_pieces(text: &str, segments: &[(Range<usize>, Arc<Face>)], size: f32) -> Vec<Piece> {
    let bidi = unicode_bidi::BidiInfo::new(text, None);
    let level_at = |i: usize| bidi.levels.get(i).map_or(0, |l| l.number());
    // Logical pieces: split segments where the embedding level changes.
    let mut logical: Vec<(Range<usize>, &Arc<Face>, u8)> = Vec::new();
    for (range, face) in segments {
        let mut start = range.start;
        let mut level = level_at(start);
        for (off, _) in text.get(range.clone()).unwrap_or("").char_indices() {
            let i = range.start + off;
            let l = level_at(i);
            if l != level {
                if i > start {
                    logical.push((start..i, face, level));
                }
                start = i;
                level = l;
            }
        }
        if range.end > start {
            logical.push((start..range.end, face, level));
        }
    }
    // Rule L2: from the highest level down to the lowest odd level, reverse
    // every sequence of pieces at that level or higher.
    let mut order: Vec<usize> = (0..logical.len()).collect();
    let max = logical.iter().map(|p| p.2).max().unwrap_or(0);
    let min_odd = logical
        .iter()
        .map(|p| p.2)
        .filter(|l| l % 2 == 1)
        .min()
        .unwrap_or(max.saturating_add(1));
    let mut level = max;
    while level >= min_odd && level > 0 {
        let mut i = 0;
        while i < order.len() {
            let at = |k: usize| {
                order
                    .get(k)
                    .and_then(|&o| logical.get(o))
                    .map_or(0, |p| p.2)
            };
            if at(i) >= level {
                let mut j = i;
                while j < order.len() && at(j) >= level {
                    j += 1;
                }
                if let Some(s) = order.get_mut(i..j) {
                    s.reverse();
                }
                i = j;
            } else {
                i += 1;
            }
        }
        level -= 1;
    }
    let mut x = 0.0;
    let mut out = Vec::with_capacity(order.len());
    for o in order {
        let Some((range, face, level)) = logical.get(o) else {
            continue;
        };
        let Some(t) = text.get(range.clone()) else {
            continue;
        };
        let run = shape_dir(face, t, size, Some(level % 2 == 1));
        let w = run.width;
        out.push(Piece {
            face: (*face).clone(),
            range: range.clone(),
            run,
            x,
        });
        x += w;
    }
    out
}

/// Shape `text` in the bundled font that `font` resolves to.
pub fn shape(text: &str, font: &FontSpec) -> ShapedRun {
    shape_with(&fonts::resolve(font).face, text, font.size)
}

/// Advance width of `text` in points with a resolved face.
pub fn measure_with(face: &Face, text: &str, size: f32) -> f32 {
    shape_with(face, text, size).width
}

/// Advance width of `text` in points, after font substitution.
pub fn measure(text: &str, font: &FontSpec) -> f32 {
    measure_with(&fonts::resolve(font).face, text, font.size)
}

/// Distance between baselines in points for single-spaced text.
pub fn line_height(font: &FontSpec) -> f32 {
    fonts::resolve(font).face.line_height(clean_size(font.size))
}

/// Break `text` into lines no wider than `max_width` points. Explicit `\n` always breaks.
///
/// Breaks follow the Unicode line breaking algorithm (UAX #14). A word wider
/// than the line is split between characters. A line always holds at least
/// one character, so a single character wider than `max_width` overflows. A
/// non-finite `max_width` disables wrapping.
pub fn wrap(text: &str, font: &FontSpec, max_width: f32) -> Vec<Line> {
    wrap_with(&fonts::resolve(font).face, text, font.size, max_width)
}

/// [`wrap`] with a resolved face.
pub fn wrap_with(face: &Face, text: &str, size: f32, max_width: f32) -> Vec<Line> {
    let max_width = if max_width.is_nan() {
        f32::INFINITY
    } else {
        max_width
    };
    let measure = |s: &str| measure_with(face, s, size);
    let mut lines = Vec::new();
    for para in text.split('\n') {
        let para = para.strip_suffix('\r').unwrap_or(para);
        wrap_paragraph(para, max_width, clean_size(size), &measure, &mut lines);
    }
    lines
}

/// Greedy line filling. Segment widths are measured once and summed; a line
/// is shaped as a whole only when the sum comes close to `max_width`, so long
/// paragraphs stay linear in their length. `em` bounds the error from kerning
/// across segment joints.
fn wrap_paragraph(
    para: &str,
    max_width: f32,
    em: f32,
    measure: &dyn Fn(&str) -> f32,
    out: &mut Vec<Line>,
) {
    // Segments end at each break opportunity; mandatory breaks inside a
    // paragraph (such as U+2028) force a new line.
    let mut segments: Vec<(&str, bool)> = Vec::new();
    let mut last = 0;
    for (idx, op) in linebreaks(para) {
        if idx > last {
            if let Some(seg) = para.get(last..idx) {
                segments.push((seg, op == BreakOpportunity::Mandatory && idx < para.len()));
            }
            last = idx;
        }
    }
    if segments.is_empty() {
        out.push(Line {
            text: String::new(),
            width: 0.0,
        });
        return;
    }

    let push_line = |line: &mut String, out: &mut Vec<Line>| {
        let text = line.trim_end().to_string();
        out.push(Line {
            width: measure(&text),
            text,
        });
        line.clear();
    };
    let first_line = out.len();
    let slack = 0.25 * em.max(0.0);
    let mut line = String::new();
    // Estimated advance of `line` (with trailing spaces) and its segment joints.
    let mut est = 0.0f32;
    let mut joints = 0u32;
    for (seg, mandatory) in segments {
        let seg = seg.trim_end_matches(['\u{2028}', '\u{2029}', '\u{0b}', '\u{0c}', '\u{85}']);
        let seg_w = measure(seg);
        let fits = line.is_empty() || {
            let cand = est + seg_w;
            cand + (joints + 1) as f32 * slack <= max_width
                || measure(format!("{line}{seg}").trim_end()) <= max_width
        };
        if fits {
            if !line.is_empty() {
                joints += 1;
            }
            line.push_str(seg);
            est += seg_w;
        } else {
            push_line(&mut line, out);
            line.push_str(seg);
            est = seg_w;
            joints = 0;
        }
        // A segment that alone is too wide is split between characters.
        if joints == 0 && measure(line.trim_end()) > max_width {
            let mut current = String::new();
            for ch in line.chars() {
                let mut next = current.clone();
                next.push(ch);
                if !current.trim_end().is_empty() && measure(next.trim_end()) > max_width {
                    push_line(&mut current, out);
                    // Spaces at the start of a continuation line are dropped.
                    if !ch.is_whitespace() {
                        current.push(ch);
                    }
                } else {
                    current = next;
                }
            }
            line = current;
            est = measure(&line);
        }
        if mandatory {
            push_line(&mut line, out);
            est = 0.0;
            joints = 0;
        }
    }
    if !line.is_empty() || out.len() == first_line {
        push_line(&mut line, out);
    }
}

// ---------------------------------------------------------------- measurer

/// Measures text exactly as the renderers draw it: fonts resolve through
/// [`FontDb::for_ctx`](crate::fonts::FontDb::for_ctx) (bundled faces plus
/// `ctx.font_dirs`) and characters the resolved face lacks are measured in the
/// fallback face that [`Fallback`](crate::fonts::Fallback) picks for them.
///
/// Use it to lay out text that `oxi-render` draws later, so lines wrap where
/// the drawn glyphs end. It emits no warnings; the renderer reports missing
/// glyphs and substitutions when it draws. Widths are cached per string and font.
pub struct Measurer<'c> {
    ctx: &'c oxi_core::Ctx,
    db: Arc<fonts::FontDb>,
    fb: std::cell::RefCell<fonts::Fallback>,
    cache: std::cell::RefCell<std::collections::HashMap<MeasureKey, f32>>,
}

/// Cache key: text, family, size bits, weight and italic.
type MeasureKey = (String, String, u32, u16, bool);

impl<'c> Measurer<'c> {
    /// A measurer for the fonts `ctx` can use.
    pub fn new(ctx: &'c oxi_core::Ctx) -> Self {
        let db = fonts::FontDb::for_ctx(ctx);
        Self {
            ctx,
            fb: std::cell::RefCell::new(fonts::Fallback::quiet(db.clone())),
            db,
            cache: std::cell::RefCell::new(std::collections::HashMap::new()),
        }
    }

    fn face(&self, font: &FontSpec) -> Option<Arc<Face>> {
        self.db
            .resolve(font)
            .map(|r| r.face)
            .or_else(|| Some(fonts::resolve(font).face))
    }

    /// Advance width of `text` in points.
    pub fn measure(&self, text: &str, font: &FontSpec) -> f32 {
        if text.is_empty() {
            return 0.0;
        }
        let key = (
            text.to_string(),
            font.family.clone(),
            clean_size(font.size).to_bits(),
            font.weight,
            font.italic,
        );
        if let Some(w) = self.cache.borrow().get(&key) {
            return *w;
        }
        let Some(face) = self.face(font) else {
            return 0.0;
        };
        let segments =
            self.fb
                .borrow_mut()
                .segments(self.ctx, &face, text, font.weight, font.italic);
        let w = match segments {
            None => measure_with(&face, text, font.size),
            Some(segs) => shape_pieces(text, &segs, font.size)
                .iter()
                .map(|p| p.run.width)
                .sum(),
        };
        let mut cache = self.cache.borrow_mut();
        if cache.len() > 50_000 {
            cache.clear();
        }
        cache.insert(key, w);
        w
    }

    /// Distance between baselines in points for single-spaced text.
    pub fn line_height(&self, font: &FontSpec) -> f32 {
        match self.face(font) {
            Some(f) => f.line_height(clean_size(font.size)),
            None => line_height(font),
        }
    }

    /// [`wrap`] with fallback-aware widths.
    pub fn wrap(&self, text: &str, font: &FontSpec, max_width: f32) -> Vec<Line> {
        let max_width = if max_width.is_nan() {
            f32::INFINITY
        } else {
            max_width
        };
        let measure = |s: &str| self.measure(s, font);
        let mut lines = Vec::new();
        for para in text.split('\n') {
            let para = para.strip_suffix('\r').unwrap_or(para);
            wrap_paragraph(para, max_width, clean_size(font.size), &measure, &mut lines);
        }
        lines
    }
}

// ---------------------------------------------------------------- outlines

struct SegBuilder<'a> {
    segs: &'a mut Vec<PathSeg>,
    scale: f32,
    dx: f32,
    dy: f32,
}

impl SegBuilder<'_> {
    // Font units are y-up; output is y-down.
    fn pt(&self, x: f32, y: f32) -> (f32, f32) {
        (self.dx + x * self.scale, self.dy - y * self.scale)
    }
}

impl ttf_parser::OutlineBuilder for SegBuilder<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.pt(x, y);
        self.segs.push(PathSeg::MoveTo(x, y));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.pt(x, y);
        self.segs.push(PathSeg::LineTo(x, y));
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let (x1, y1) = self.pt(x1, y1);
        let (x, y) = self.pt(x, y);
        self.segs.push(PathSeg::QuadTo(x1, y1, x, y));
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let (x1, y1) = self.pt(x1, y1);
        let (x2, y2) = self.pt(x2, y2);
        let (x, y) = self.pt(x, y);
        self.segs.push(PathSeg::CubicTo(x1, y1, x2, y2, x, y));
    }
    fn close(&mut self) {
        self.segs.push(PathSeg::Close);
    }
}

/// Outline of one glyph in font units, y up, origin at the glyph origin.
/// Empty for glyphs without an outline (spaces) or unknown ids.
pub fn glyph_outline(face: &Face, glyph: u16) -> Vec<PathSeg> {
    let mut segs = Vec::new();
    if let Ok(parsed) = ttf_parser::Face::parse(face.bytes(), face.index) {
        let mut b = SegBuilder {
            segs: &mut segs,
            scale: 1.0,
            dx: 0.0,
            dy: 0.0,
        };
        // The builder flips y for user space; flip back to keep font units y-up.
        let _ = parsed.outline_glyph(ttf_parser::GlyphId(glyph), &mut FlipY(&mut b));
    }
    segs
}

struct FlipY<'a, 'b>(&'a mut SegBuilder<'b>);

impl ttf_parser::OutlineBuilder for FlipY<'_, '_> {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to(x, -y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to(x, -y);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.0.quad_to(x1, -y1, x, -y);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.0.curve_to(x1, -y1, x2, -y2, x, -y);
    }
    fn close(&mut self) {
        self.0.close();
    }
}

/// Outlines of a shaped run placed with its baseline starting at `(x, y)`,
/// in user units with y growing downward. This is what the rasterizer fills.
pub fn run_outline(face: &Face, run: &ShapedRun, x: f32, y: f32) -> Vec<PathSeg> {
    let mut segs = Vec::new();
    let Ok(parsed) = ttf_parser::Face::parse(face.bytes(), face.index) else {
        return segs;
    };
    let scale = run.size / f32::from(run.units_per_em.max(1));
    let mut pen = x;
    for g in &run.glyphs {
        let mut b = SegBuilder {
            segs: &mut segs,
            scale,
            dx: pen + g.x_offset,
            dy: y - g.y_offset,
        };
        let _ = parsed.outline_glyph(ttf_parser::GlyphId(g.id), &mut b);
        pen += g.x_advance;
    }
    segs
}

/// Outlines of `text` in the bundled font for `font`, baseline at `(x, y)`.
pub fn outline(text: &str, font: &FontSpec, x: f32, y: f32) -> Vec<PathSeg> {
    let face = fonts::resolve(font).face;
    let run = shape_with(&face, text, font.size);
    run_outline(&face, &run, x, y)
}
