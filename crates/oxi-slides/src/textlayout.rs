//! Text frames: paragraphs of styled runs broken into lines inside a box.
//!
//! Measurement and line breaking come from `oxi_render::text`; this module only
//! positions lines (indents, bullets, alignment, spacing, vertical anchoring)
//! and shrinks text to fit when the frame asks for it.

use oxi_core::ir::{Align, Color, FontSpec, Paint, PathSeg, Stroke, Transform, VecItem};
use oxi_render::text::Measurer;

/// One run of uniformly styled text. A run whose text is `"\n"` is a line break.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TRun {
    pub text: String,
    pub font: FontSpec,
    pub color: Color,
    pub underline: bool,
    pub strike: bool,
    /// Baseline shift as a fraction of the font size; positive raises.
    pub baseline: f32,
}

impl TRun {
    fn same_style(&self, o: &TRun) -> bool {
        self.font == o.font
            && self.color == o.color
            && self.underline == o.underline
            && self.strike == o.strike
            && self.baseline == o.baseline
    }
}

/// Line or paragraph spacing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Spacing {
    /// Multiple of the single line height (1.0 = single).
    Pct(f32),
    /// Exact points.
    Pts(f32),
}

/// A bullet or number drawn before the first line.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TBullet {
    pub text: String,
    pub font: FontSpec,
    pub color: Color,
}

/// One paragraph.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TPara {
    pub runs: Vec<TRun>,
    pub align: Align,
    /// Left margin of every line, points.
    pub mar_l: f32,
    /// First-line offset relative to `mar_l`, points (negative for hanging bullets).
    pub indent: f32,
    pub line: Spacing,
    pub before: Spacing,
    pub after: Spacing,
    pub bullet: Option<TBullet>,
    /// Font size used for an empty paragraph's height.
    pub empty_size: f32,
}

/// Vertical anchoring of the text block.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Anchor {
    Top,
    Middle,
    Bottom,
}

/// Autofit behaviour.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Autofit {
    None,
    /// Shrink text on overflow. `font_scale` is the stored scale when the file has one.
    Shrink {
        font_scale: Option<f32>,
        line_reduction: f32,
    },
}

/// A text frame.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TBody {
    pub paras: Vec<TPara>,
    /// Left, top, right, bottom insets in points.
    pub insets: [f32; 4],
    pub anchor: Anchor,
    pub wrap: bool,
    pub autofit: Autofit,
}

struct Seg {
    text: String,
    run: TRun,
    x: f32,
    width: f32,
}

struct Line {
    segs: Vec<Seg>,
    #[allow(dead_code)]
    advance: f32,
    baseline: f32,
    bullet: Option<(TBullet, f32)>,
}

fn scaled(font: &FontSpec, s: f32) -> FontSpec {
    FontSpec {
        size: (font.size * s).max(1.0),
        ..font.clone()
    }
}

fn spacing_pts(sp: Spacing, size: f32) -> f32 {
    match sp {
        Spacing::Pct(p) => p * size * 1.2,
        Spacing::Pts(v) => v,
    }
}

/// A piece of a run: the text up to a line-break opportunity, split into the
/// word and its trailing whitespace.
struct Piece {
    word: String,
    space: String,
    run: usize,
    brk: bool,
    /// A line may end before this piece.
    can_break: bool,
}

fn pieces(runs: &[TRun]) -> Vec<Piece> {
    let mut out: Vec<Piece> = Vec::new();
    for (i, r) in runs.iter().enumerate() {
        if r.text == "\n" {
            out.push(Piece {
                word: String::new(),
                space: String::new(),
                run: i,
                brk: true,
                can_break: true,
            });
            continue;
        }
        let text = r.text.replace('\t', " ");
        // Between runs only whitespace allows a break.
        let mut first = true;
        let mut last = 0;
        // Opportunities follow UAX #14, so ideographs break between characters.
        for (idx, _) in unicode_linebreak::linebreaks(&text) {
            let Some(seg) = text.get(last..idx) else {
                continue;
            };
            last = idx;
            if seg.is_empty() {
                continue;
            }
            let word = seg.trim_end();
            let can_break = if first {
                out.last().is_none_or(|p| p.brk || !p.space.is_empty())
            } else {
                true
            };
            first = false;
            out.push(Piece {
                word: word.to_string(),
                space: seg.get(word.len()..).unwrap_or("").to_string(),
                run: i,
                brk: false,
                can_break,
            });
        }
    }
    out
}

/// Break a paragraph's runs into lines of segments. `first` and `rest` are the
/// available widths of the first and following lines.
fn break_lines(
    m: &Measurer<'_>,
    runs: &[TRun],
    first: f32,
    rest: f32,
    wrap: bool,
) -> Vec<Vec<Seg>> {
    // Uniform paragraphs go through the shared line breaker.
    if let Some(r0) = runs.first()
        && wrap
        && (first - rest).abs() < 0.01
        && runs.iter().all(|r| r.text == "\n" || r.same_style(r0))
    {
        let joined: String = runs.iter().map(|r| r.text.as_str()).collect();
        return m
            .wrap(&joined, &r0.font, first.max(1.0))
            .into_iter()
            .map(|l| {
                if l.text.is_empty() {
                    Vec::new()
                } else {
                    vec![Seg {
                        width: l.width,
                        text: l.text,
                        run: r0.clone(),
                        x: 0.0,
                    }]
                }
            })
            .collect();
    }
    let mut lines: Vec<Vec<Seg>> = Vec::new();
    let mut cur: Vec<Seg> = Vec::new();
    let mut width = 0.0f32;
    let mut pending_space = 0.0f32;
    let mut limit = first;
    let flush = |lines: &mut Vec<Vec<Seg>>, cur: &mut Vec<Seg>| {
        // Drop trailing whitespace of the last segment.
        if let Some(last) = cur.last_mut() {
            let trimmed = last.text.trim_end().to_string();
            if trimmed.len() != last.text.len() {
                last.width = m.measure(&trimmed, &last.run.font);
                last.text = trimmed;
            }
        }
        lines.push(std::mem::take(cur));
    };
    for p in pieces(runs) {
        let Some(run) = runs.get(p.run) else { continue };
        if p.brk {
            flush(&mut lines, &mut cur);
            width = 0.0;
            pending_space = 0.0;
            limit = rest;
            continue;
        }
        let ww = m.measure(&p.word, &run.font);
        let sw = m.measure(&p.space, &run.font);
        if wrap && p.can_break && !cur.is_empty() && width + pending_space + ww > limit {
            flush(&mut lines, &mut cur);
            width = 0.0;
            pending_space = 0.0;
            limit = rest;
        }
        let x = width + pending_space;
        let piece_text = format!("{}{}", p.word, p.space);
        match cur.last_mut() {
            Some(last) if last.run.same_style(run) => {
                last.text.push_str(&piece_text);
                last.width = x + ww - last.x;
            }
            _ => cur.push(Seg {
                text: piece_text,
                run: run.clone(),
                x,
                width: ww,
            }),
        }
        width = x + ww;
        pending_space = sw;
    }
    flush(&mut lines, &mut cur);
    // Recompute segment widths from their own text so whitespace is counted consistently.
    for line in &mut lines {
        let mut x = 0.0;
        for s in line.iter_mut() {
            s.x = x;
            s.width = m.measure(&s.text, &s.run.font);
            x += s.width;
        }
        if let Some(last) = line.last_mut() {
            let t = last.text.trim_end();
            if t.len() != last.text.len() {
                last.text = t.to_string();
                last.width = m.measure(&last.text, &last.run.font);
            }
        }
    }
    lines
}

/// Lay out every paragraph at font scale `s` and line-spacing reduction `red`.
fn lay(m: &Measurer<'_>, body: &TBody, width: f32, s: f32, red: f32) -> (Vec<Line>, f32) {
    let avail = (width - body.insets[0] - body.insets[2]).max(1.0);
    let mut lines = Vec::new();
    let mut y = 0.0f32;
    for para in &body.paras {
        let runs: Vec<TRun> = para
            .runs
            .iter()
            .map(|r| TRun {
                font: scaled(&r.font, s),
                ..r.clone()
            })
            .collect();
        let has_text = runs
            .iter()
            .any(|r| r.text != "\n" && !r.text.trim().is_empty());
        let size0 = runs
            .iter()
            .find(|r| r.text != "\n")
            .map_or(para.empty_size * s, |r| r.font.size);
        y += spacing_pts(para.before, size0);
        let line_sp = match para.line {
            Spacing::Pct(p) => Spacing::Pct((p - red).max(0.5)),
            other => other,
        };
        let first_x = (para.mar_l + para.indent).max(0.0);
        let mut bullet = None;
        let text_first = match (&para.bullet, has_text) {
            (Some(b), true) => {
                let bf = scaled(&b.font, s);
                let bw = m.measure(&b.text, &bf);
                bullet = Some((
                    TBullet {
                        font: bf.clone(),
                        ..b.clone()
                    },
                    first_x,
                ));
                if para.indent < 0.0 && first_x + bw <= para.mar_l {
                    para.mar_l
                } else {
                    first_x + bw + bf.size * 0.3
                }
            }
            _ => first_x,
        };
        let broken = if has_text || runs.iter().any(|r| r.text == "\n") {
            break_lines(
                m,
                &runs,
                (avail - text_first).max(1.0),
                (avail - para.mar_l).max(1.0),
                body.wrap,
            )
        } else {
            vec![Vec::new()]
        };
        for (i, segs) in broken.into_iter().enumerate() {
            let font_lh = segs
                .iter()
                .map(|s| m.line_height(&s.run.font))
                .fold(0.0f32, f32::max);
            let base_lh = if font_lh > 0.0 {
                font_lh
            } else {
                m.line_height(&FontSpec {
                    size: size0.max(1.0),
                    ..FontSpec::default()
                })
            };
            let advance = match line_sp {
                Spacing::Pct(p) => base_lh * p,
                Spacing::Pts(v) => v,
            };
            let start = if i == 0 { text_first } else { para.mar_l };
            let line_w: f32 = segs.last().map_or(0.0, |s| s.x + s.width);
            let room = avail - start;
            let shift = match para.align {
                Align::Center => (room - line_w) / 2.0,
                Align::Right => room - line_w,
                Align::Left | Align::Justify => 0.0,
            };
            let segs = segs
                .into_iter()
                .map(|mut sg| {
                    sg.x += body.insets[0] + start + shift;
                    sg
                })
                .collect();
            lines.push(Line {
                segs,
                advance,
                baseline: y + advance * 0.8,
                bullet: if i == 0 {
                    bullet.take().map(|(b, x)| (b, x + body.insets[0]))
                } else {
                    None
                },
            });
            y += advance;
        }
        y += spacing_pts(para.after, size0);
    }
    (lines, y)
}

/// Height of the laid-out text, insets included.
pub(crate) fn body_height(m: &Measurer<'_>, body: &TBody, width: f32) -> f32 {
    let (_, h) = lay(m, body, width, 1.0, 0.0);
    h + body.insets[1] + body.insets[3]
}

/// Lay out `body` inside the box `(x, y, w, h)` and emit drawing items.
pub(crate) fn layout_body(
    m: &Measurer<'_>,
    body: &TBody,
    bx: (f32, f32, f32, f32),
    transform: Transform,
) -> Vec<VecItem> {
    let (x0, y0, w, h) = bx;
    let avail_h = h - body.insets[1] - body.insets[3];
    let (lines, total) = match body.autofit {
        Autofit::Shrink {
            font_scale: Some(fs),
            line_reduction,
        } => lay(m, body, w, fs.clamp(0.05, 1.0), line_reduction),
        Autofit::Shrink {
            font_scale: None,
            line_reduction,
        } => {
            let mut scale = 1.0f32;
            let mut red = line_reduction;
            loop {
                let (lines, total) = lay(m, body, w, scale, red);
                if total <= avail_h + 0.01 || scale <= 0.25 {
                    break (lines, total);
                }
                scale -= 0.05;
                red = (red + 0.02).min(0.2);
            }
        }
        Autofit::None => lay(m, body, w, 1.0, 0.0),
    };
    let top = match body.anchor {
        Anchor::Top => body.insets[1],
        Anchor::Middle => body.insets[1] + (avail_h - total) / 2.0,
        Anchor::Bottom => h - body.insets[3] - total,
    };
    let mut out = Vec::new();
    for line in lines {
        let base = y0 + top + line.baseline;
        if let Some((b, bx)) = &line.bullet {
            out.push(VecItem::Text {
                text: b.text.clone(),
                x: x0 + bx,
                y: base,
                font: b.font.clone(),
                fill: Paint::Solid(b.color),
                transform,
            });
        }
        for s in line.segs {
            if s.text.is_empty() {
                continue;
            }
            let size = s.run.font.size;
            let (font, dy) = if s.run.baseline.abs() > f32::EPSILON {
                (scaled(&s.run.font, 0.65), -s.run.baseline * size)
            } else {
                (s.run.font.clone(), 0.0)
            };
            let sx = x0 + s.x;
            let mut deco = |yoff: f32| {
                out.push(VecItem::Path {
                    segs: vec![
                        PathSeg::MoveTo(sx, base + yoff),
                        PathSeg::LineTo(sx + s.width, base + yoff),
                    ],
                    fill: None,
                    stroke: Some(Stroke {
                        paint: Paint::Solid(s.run.color),
                        width: (size / 18.0).max(0.5),
                        dash: Vec::new(),
                    }),
                    transform,
                });
            };
            if s.run.underline {
                deco(size * 0.12);
            }
            if s.run.strike {
                deco(-size * 0.3);
            }
            out.push(VecItem::Text {
                text: s.text,
                x: sx,
                y: base + dy,
                font,
                fill: Paint::Solid(s.run.color),
                transform,
            });
        }
    }
    out
}

/// Format an automatic number in a DrawingML numbering scheme such as `arabicPeriod`.
pub(crate) fn autonum(scheme: &str, n: u32) -> String {
    let n = n.max(1);
    let roman = |mut v: u32| {
        const T: [(u32, &str); 13] = [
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
        let mut s = String::new();
        for (val, sym) in T {
            while v >= val {
                s.push_str(sym);
                v -= val;
            }
        }
        s
    };
    let alpha = |v: u32| {
        let letter = char::from(b'a' + ((v - 1) % 26) as u8);
        std::iter::repeat_n(letter, ((v - 1) / 26 + 1) as usize).collect::<String>()
    };
    let body = if scheme.starts_with("alphaLc") {
        alpha(n)
    } else if scheme.starts_with("alphaUc") {
        alpha(n).to_uppercase()
    } else if scheme.starts_with("romanLc") {
        roman(n)
    } else if scheme.starts_with("romanUc") {
        roman(n).to_uppercase()
    } else {
        n.to_string()
    };
    if scheme.ends_with("ParenBoth") {
        format!("({body})")
    } else if scheme.ends_with("ParenR") {
        format!("{body})")
    } else if scheme.ends_with("Plain") {
        body
    } else {
        format!("{body}.")
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn ctx() -> oxi_core::Ctx {
        oxi_core::Ctx::new(std::sync::Arc::new(oxi_core::Registry::new()))
    }

    fn run(t: &str, size: f32) -> TRun {
        TRun {
            text: t.into(),
            font: FontSpec {
                size,
                ..FontSpec::default()
            },
            color: Color::BLACK,
            underline: false,
            strike: false,
            baseline: 0.0,
        }
    }

    fn para(runs: Vec<TRun>) -> TPara {
        TPara {
            runs,
            align: Align::Left,
            mar_l: 0.0,
            indent: 0.0,
            line: Spacing::Pct(1.0),
            before: Spacing::Pts(0.0),
            after: Spacing::Pts(0.0),
            bullet: None,
            empty_size: 18.0,
        }
    }

    fn body(paras: Vec<TPara>) -> TBody {
        TBody {
            paras,
            insets: [7.2, 3.6, 7.2, 3.6],
            anchor: Anchor::Top,
            wrap: true,
            autofit: Autofit::None,
        }
    }

    #[test]
    fn mixed_runs_stay_inside_width() {
        let b = body(vec![para(vec![
            run("alpha beta gamma delta ", 18.0),
            run("epsilon zeta eta theta iota kappa", 12.0),
        ])]);
        let c = ctx();
        let m = Measurer::new(&c);
        let items = layout_body(&m, &b, (0.0, 0.0, 150.0, 300.0), Transform::IDENTITY);
        let mut lines = std::collections::BTreeSet::new();
        for it in &items {
            if let VecItem::Text {
                text: t,
                x,
                y,
                font,
                ..
            } = it
            {
                assert!(*x >= 7.2 - 1e-3);
                assert!(x + m.measure(t, font) <= 150.0 - 7.2 + 1e-3, "{t}");
                lines.insert((*y * 10.0) as i64);
            }
        }
        assert!(lines.len() > 2);
    }

    #[test]
    fn shrink_on_overflow_fits() {
        let mut b = body(vec![para(vec![run(&"word ".repeat(80), 24.0)])]);
        b.autofit = Autofit::Shrink {
            font_scale: None,
            line_reduction: 0.0,
        };
        let c = ctx();
        let m = Measurer::new(&c);
        let items = layout_body(&m, &b, (0.0, 0.0, 200.0, 100.0), Transform::IDENTITY);
        let max_y = items
            .iter()
            .filter_map(|i| match i {
                VecItem::Text { y, .. } => Some(*y),
                _ => None,
            })
            .fold(0.0f32, f32::max);
        assert!(max_y <= 100.0);
    }

    #[test]
    fn numbering_schemes() {
        assert_eq!(autonum("arabicPeriod", 3), "3.");
        assert_eq!(autonum("romanUcPeriod", 4), "IV.");
        assert_eq!(autonum("alphaLcParenR", 2), "b)");
        assert_eq!(autonum("arabicParenBoth", 1), "(1)");
    }
}
