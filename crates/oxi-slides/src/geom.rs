//! Shape geometry: preset shapes, custom geometry and transforms.

use crate::xml::XNode;
use oxi_core::ir::{PathSeg, Transform};

const KAPPA: f32 = 0.552_284_8;

/// Rectangle path.
pub(crate) fn rect(x: f32, y: f32, w: f32, h: f32) -> Vec<PathSeg> {
    vec![
        PathSeg::MoveTo(x, y),
        PathSeg::LineTo(x + w, y),
        PathSeg::LineTo(x + w, y + h),
        PathSeg::LineTo(x, y + h),
        PathSeg::Close,
    ]
}

/// Ellipse inscribed in a rectangle.
pub(crate) fn ellipse(x: f32, y: f32, w: f32, h: f32) -> Vec<PathSeg> {
    let (rx, ry) = (w / 2.0, h / 2.0);
    let (cx, cy) = (x + rx, y + ry);
    let (kx, ky) = (rx * KAPPA, ry * KAPPA);
    vec![
        PathSeg::MoveTo(cx + rx, cy),
        PathSeg::CubicTo(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry),
        PathSeg::CubicTo(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy),
        PathSeg::CubicTo(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry),
        PathSeg::CubicTo(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy),
        PathSeg::Close,
    ]
}

/// Rectangle with rounded corners of radius `r`.
pub(crate) fn round_rect(x: f32, y: f32, w: f32, h: f32, r: f32) -> Vec<PathSeg> {
    let r = r.clamp(0.0, w.min(h) / 2.0);
    if r <= 0.0 {
        return rect(x, y, w, h);
    }
    let k = r * KAPPA;
    let (x2, y2) = (x + w, y + h);
    vec![
        PathSeg::MoveTo(x + r, y),
        PathSeg::LineTo(x2 - r, y),
        PathSeg::CubicTo(x2 - r + k, y, x2, y + r - k, x2, y + r),
        PathSeg::LineTo(x2, y2 - r),
        PathSeg::CubicTo(x2, y2 - r + k, x2 - r + k, y2, x2 - r, y2),
        PathSeg::LineTo(x + r, y2),
        PathSeg::CubicTo(x + r - k, y2, x, y2 - r + k, x, y2 - r),
        PathSeg::LineTo(x, y + r),
        PathSeg::CubicTo(x, y + r - k, x + r - k, y, x + r, y),
        PathSeg::Close,
    ]
}

fn poly(points: &[(f32, f32)], close: bool) -> Vec<PathSeg> {
    let mut out = Vec::with_capacity(points.len() + 1);
    for (i, &(x, y)) in points.iter().enumerate() {
        out.push(if i == 0 {
            PathSeg::MoveTo(x, y)
        } else {
            PathSeg::LineTo(x, y)
        });
    }
    if close {
        out.push(PathSeg::Close);
    }
    out
}

/// Elliptical arc as cubic Béziers. Angles in radians, y down, clockwise positive.
/// Starts at the current point, which must lie on the ellipse at `start`.
pub(crate) fn arc(cx: f32, cy: f32, rx: f32, ry: f32, start: f32, sweep: f32) -> Vec<PathSeg> {
    let n = (sweep.abs() / std::f32::consts::FRAC_PI_2)
        .ceil()
        .clamp(1.0, 16.0) as usize;
    let step = sweep / n as f32;
    let k = 4.0 / 3.0 * (step / 4.0).tan();
    let mut out = Vec::with_capacity(n);
    let mut a = start;
    for _ in 0..n {
        let b = a + step;
        let (ca, sa, cb, sb) = (a.cos(), a.sin(), b.cos(), b.sin());
        out.push(PathSeg::CubicTo(
            cx + rx * (ca - k * sa),
            cy + ry * (sa + k * ca),
            cx + rx * (cb + k * sb),
            cy + ry * (sb - k * cb),
            cx + rx * cb,
            cy + ry * sb,
        ));
        a = b;
    }
    out
}

/// Whether a preset is an open line (never filled).
pub(crate) fn is_line_preset(name: &str) -> bool {
    matches!(
        name,
        "line"
            | "straightConnector1"
            | "bentConnector2"
            | "bentConnector3"
            | "bentConnector4"
            | "curvedConnector2"
            | "curvedConnector3"
            | "curvedConnector4"
            | "arc"
    )
}

/// Path of a preset geometry in a `w` x `h` box at the origin, or `None` when
/// the preset is not supported. `adj` holds `(name, value)` from `avLst`.
pub(crate) fn preset(name: &str, w: f32, h: f32, adj: &[(String, f64)]) -> Option<Vec<PathSeg>> {
    let ss = w.min(h);
    let a = |key: &str, default: f64| -> f32 {
        let alt = if key == "adj" { "adj1" } else { key };
        adj.iter()
            .find(|(k, _)| k == key || k == alt)
            .map_or(default, |(_, v)| *v) as f32
            / 100_000.0
    };
    Some(match name {
        "rect" | "flowChartProcess" | "textBox" => rect(0.0, 0.0, w, h),
        "roundRect" | "flowChartAlternateProcess" => {
            round_rect(0.0, 0.0, w, h, ss * a("adj", 16_667.0))
        }
        "flowChartTerminator" => round_rect(0.0, 0.0, w, h, ss / 2.0),
        "ellipse" | "flowChartConnector" => ellipse(0.0, 0.0, w, h),
        "line" | "straightConnector1" => poly(&[(0.0, 0.0), (w, h)], false),
        "bentConnector2" => poly(&[(0.0, 0.0), (w, 0.0), (w, h)], false),
        "bentConnector3" => {
            let x1 = w * a("adj1", 50_000.0);
            poly(&[(0.0, 0.0), (x1, 0.0), (x1, h), (w, h)], false)
        }
        "curvedConnector3" => {
            let x1 = w * a("adj1", 50_000.0);
            vec![
                PathSeg::MoveTo(0.0, 0.0),
                PathSeg::CubicTo(x1, 0.0, x1, h, w, h),
            ]
        }
        "triangle" | "flowChartExtract" => {
            let x = w * a("adj", 50_000.0);
            poly(&[(x, 0.0), (w, h), (0.0, h)], true)
        }
        "rtTriangle" => poly(&[(0.0, 0.0), (w, h), (0.0, h)], true),
        "diamond" | "flowChartDecision" => poly(
            &[(w / 2.0, 0.0), (w, h / 2.0), (w / 2.0, h), (0.0, h / 2.0)],
            true,
        ),
        "parallelogram" | "flowChartInputOutput" => {
            let x = ss * a("adj", 25_000.0);
            poly(&[(x, 0.0), (w, 0.0), (w - x, h), (0.0, h)], true)
        }
        "trapezoid" => {
            let x = ss * a("adj", 25_000.0);
            poly(&[(0.0, h), (x, 0.0), (w - x, 0.0), (w, h)], true)
        }
        "pentagon" => poly(
            &[
                (w / 2.0, 0.0),
                (w, 0.382 * h),
                (0.809 * w, h),
                (0.191 * w, h),
                (0.0, 0.382 * h),
            ],
            true,
        ),
        "hexagon" => {
            let x = ss * a("adj", 25_000.0);
            poly(
                &[
                    (x, 0.0),
                    (w - x, 0.0),
                    (w, h / 2.0),
                    (w - x, h),
                    (x, h),
                    (0.0, h / 2.0),
                ],
                true,
            )
        }
        "octagon" => {
            let x = ss * a("adj", 29_289.0);
            poly(
                &[
                    (x, 0.0),
                    (w - x, 0.0),
                    (w, x),
                    (w, h - x),
                    (w - x, h),
                    (x, h),
                    (0.0, h - x),
                    (0.0, x),
                ],
                true,
            )
        }
        "plus" | "mathPlus" => {
            let x = ss * a("adj", 25_000.0);
            poly(
                &[
                    (x, 0.0),
                    (w - x, 0.0),
                    (w - x, x),
                    (w, x),
                    (w, h - x),
                    (w - x, h - x),
                    (w - x, h),
                    (x, h),
                    (x, h - x),
                    (0.0, h - x),
                    (0.0, x),
                    (x, x),
                ],
                true,
            )
        }
        "rightArrow" | "leftArrow" => {
            let dy = h * a("adj1", 50_000.0) / 2.0;
            let x1 = w - ss * a("adj2", 50_000.0);
            let pts = [
                (0.0, h / 2.0 - dy),
                (x1, h / 2.0 - dy),
                (x1, 0.0),
                (w, h / 2.0),
                (x1, h),
                (x1, h / 2.0 + dy),
                (0.0, h / 2.0 + dy),
            ];
            if name == "leftArrow" {
                poly(&pts.map(|(x, y)| (w - x, y)), true)
            } else {
                poly(&pts, true)
            }
        }
        "downArrow" | "upArrow" => {
            let dx = w * a("adj1", 50_000.0) / 2.0;
            let y1 = h - ss * a("adj2", 50_000.0);
            let pts = [
                (w / 2.0 - dx, 0.0),
                (w / 2.0 + dx, 0.0),
                (w / 2.0 + dx, y1),
                (w, y1),
                (w / 2.0, h),
                (0.0, y1),
                (w / 2.0 - dx, y1),
            ];
            if name == "upArrow" {
                poly(&pts.map(|(x, y)| (x, h - y)), true)
            } else {
                poly(&pts, true)
            }
        }
        "chevron" => {
            let x = ss * a("adj", 50_000.0);
            poly(
                &[
                    (0.0, 0.0),
                    (w - x, 0.0),
                    (w, h / 2.0),
                    (w - x, h),
                    (0.0, h),
                    (x, h / 2.0),
                ],
                true,
            )
        }
        "homePlate" => {
            let x = ss * a("adj", 50_000.0);
            poly(
                &[(0.0, 0.0), (w - x, 0.0), (w, h / 2.0), (w - x, h), (0.0, h)],
                true,
            )
        }
        "snip1Rect" => {
            let x = ss * a("adj", 16_667.0);
            poly(&[(0.0, 0.0), (w - x, 0.0), (w, x), (w, h), (0.0, h)], true)
        }
        "star5" => {
            let inner = 0.382f32;
            let pts: Vec<(f32, f32)> = (0..10)
                .map(|i| {
                    let ang = -std::f32::consts::FRAC_PI_2 + i as f32 * std::f32::consts::PI / 5.0;
                    let r = if i % 2 == 0 { 1.0 } else { inner };
                    (
                        w / 2.0 + r * w / 2.0 * ang.cos(),
                        h / 2.0 + r * h / 2.0 * ang.sin(),
                    )
                })
                .collect();
            poly(&pts, true)
        }
        _ => return None,
    })
}

fn num(v: Option<&str>) -> Option<f32> {
    v?.trim().parse::<f32>().ok().filter(|v| v.is_finite())
}

/// Custom geometry (`a:custGeom`) in a `w` x `h` box. `None` when a coordinate
/// is a guide formula rather than a number.
pub(crate) fn cust_geom(geom: &XNode, w: f32, h: f32) -> Option<(Vec<PathSeg>, bool)> {
    let list = geom.child("pathLst")?;
    let mut segs = Vec::new();
    let mut any_fill = false;
    for path in list.children_named("path") {
        let pw = num(path.attr("w")).filter(|v| *v > 0.0);
        let ph = num(path.attr("h")).filter(|v| *v > 0.0);
        let sx = pw.map_or(1.0 / 12_700.0, |pw| w / pw);
        let sy = ph.map_or(1.0 / 12_700.0, |ph| h / ph);
        if path.attr("fill") != Some("none") {
            any_fill = true;
        }
        let mut cur = (0.0f32, 0.0f32);
        let pt = |n: &XNode| -> Option<(f32, f32)> {
            Some((num(n.attr("x"))? * sx, num(n.attr("y"))? * sy))
        };
        for cmd in path.elements() {
            let pts: Vec<&XNode> = cmd.children_named("pt").collect();
            match cmd.local() {
                "moveTo" => {
                    let p = pt(pts.first()?)?;
                    segs.push(PathSeg::MoveTo(p.0, p.1));
                    cur = p;
                }
                "lnTo" => {
                    let p = pt(pts.first()?)?;
                    segs.push(PathSeg::LineTo(p.0, p.1));
                    cur = p;
                }
                "cubicBezTo" => {
                    let (a, b, c) = (pt(pts.first()?)?, pt(pts.get(1)?)?, pt(pts.get(2)?)?);
                    segs.push(PathSeg::CubicTo(a.0, a.1, b.0, b.1, c.0, c.1));
                    cur = c;
                }
                "quadBezTo" => {
                    let (a, b) = (pt(pts.first()?)?, pt(pts.get(1)?)?);
                    segs.push(PathSeg::QuadTo(a.0, a.1, b.0, b.1));
                    cur = b;
                }
                "arcTo" => {
                    let rx = num(cmd.attr("wR"))? * sx;
                    let ry = num(cmd.attr("hR"))? * sy;
                    let st = (num(cmd.attr("stAng"))? / 60_000.0).to_radians();
                    let sw = (num(cmd.attr("swAng"))? / 60_000.0).to_radians();
                    let cx = cur.0 - rx * st.cos();
                    let cy = cur.1 - ry * st.sin();
                    segs.extend(arc(cx, cy, rx, ry, st, sw));
                    cur = (cx + rx * (st + sw).cos(), cy + ry * (st + sw).sin());
                }
                "close" => segs.push(PathSeg::Close),
                _ => {}
            }
        }
    }
    if segs.is_empty() {
        return None;
    }
    Some((segs, any_fill))
}

/// Parse an SVG path (`svg:d`, or an ODF `draw:enhanced-path` with numeric
/// coordinates) in a `view` box `(x, y, w, h)` and scale it to `w` x `h`.
/// `None` when the path uses formulas or is empty.
pub(crate) fn svg_path(
    d: &str,
    view: (f32, f32, f32, f32),
    w: f32,
    h: f32,
) -> Option<Vec<PathSeg>> {
    let (vx, vy, vw, vh) = view;
    let sx = if vw > 0.0 { w / vw } else { 1.0 };
    let sy = if vh > 0.0 { h / vh } else { 1.0 };
    let map = |x: f32, y: f32| ((x - vx) * sx, (y - vy) * sy);
    // Tokenize into commands and numbers.
    let mut toks: Vec<Result<char, f32>> = Vec::new();
    let b = d.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let c = b[i] as char;
        if c.is_ascii_alphabetic() && c != 'e' && c != 'E' {
            toks.push(Ok(c));
            i += 1;
        } else if c == '-' || c == '+' || c == '.' || c.is_ascii_digit() {
            let start = i;
            i += 1;
            while i < b.len() {
                let ch = b[i] as char;
                let prev = b[i - 1] as char;
                if ch.is_ascii_digit()
                    || (ch == '.'
                        && !d[start..i].contains('.')
                        && !d[start..i].contains(['e', 'E']))
                    || ch == 'e'
                    || ch == 'E'
                    || ((ch == '-' || ch == '+') && (prev == 'e' || prev == 'E'))
                {
                    i += 1;
                } else {
                    break;
                }
            }
            toks.push(Err(d
                .get(start..i)?
                .parse::<f32>()
                .ok()
                .filter(|v| v.is_finite())?));
        } else if c == '?' || c == '$' {
            return None;
        } else {
            i += 1;
        }
    }
    let mut segs = Vec::new();
    let (mut cx, mut cy) = (0.0f32, 0.0f32);
    let (mut startx, mut starty) = (0.0f32, 0.0f32);
    let mut cmd = 'M';
    let mut k = 0;
    let num = |k: &mut usize| -> Option<f32> {
        match toks.get(*k) {
            Some(Err(v)) => {
                *k += 1;
                Some(*v)
            }
            _ => None,
        }
    };
    while k < toks.len() {
        if let Some(Ok(c)) = toks.get(k) {
            cmd = *c;
            k += 1;
            if matches!(cmd, 'Z' | 'z') {
                segs.push(PathSeg::Close);
                (cx, cy) = (startx, starty);
                continue;
            }
            if matches!(cmd, 'N' | 'F' | 'S') {
                continue;
            }
        }
        let rel = cmd.is_ascii_lowercase();
        let (ox, oy) = if rel { (cx, cy) } else { (0.0, 0.0) };
        match cmd.to_ascii_uppercase() {
            'M' => {
                let (x, y) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let p = map(x, y);
                segs.push(PathSeg::MoveTo(p.0, p.1));
                (cx, cy, startx, starty) = (x, y, x, y);
                cmd = if rel { 'l' } else { 'L' };
            }
            'L' => {
                let (x, y) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let p = map(x, y);
                segs.push(PathSeg::LineTo(p.0, p.1));
                (cx, cy) = (x, y);
            }
            'H' => {
                let x = num(&mut k)? + ox;
                let p = map(x, cy);
                segs.push(PathSeg::LineTo(p.0, p.1));
                cx = x;
            }
            'V' => {
                let y = num(&mut k)? + if rel { cy } else { 0.0 };
                let p = map(cx, y);
                segs.push(PathSeg::LineTo(p.0, p.1));
                cy = y;
            }
            'C' => {
                let (x1, y1) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let (x2, y2) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let (x, y) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let (a, b2, c) = (map(x1, y1), map(x2, y2), map(x, y));
                segs.push(PathSeg::CubicTo(a.0, a.1, b2.0, b2.1, c.0, c.1));
                (cx, cy) = (x, y);
            }
            'Q' => {
                let (x1, y1) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let (x, y) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let (a, c) = (map(x1, y1), map(x, y));
                segs.push(PathSeg::QuadTo(a.0, a.1, c.0, c.1));
                (cx, cy) = (x, y);
            }
            'A' => {
                // Elliptical arcs are approximated by a straight line to the end point.
                for _ in 0..5 {
                    num(&mut k)?;
                }
                let (x, y) = (num(&mut k)? + ox, num(&mut k)? + oy);
                let p = map(x, y);
                segs.push(PathSeg::LineTo(p.0, p.1));
                (cx, cy) = (x, y);
            }
            _ => return None,
        }
    }
    (!segs.is_empty()).then_some(segs)
}

/// A line end decoration (`a:headEnd` / `a:tailEnd`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct LineEnd {
    /// `triangle`, `stealth`, `arrow`, `diamond` or `oval`.
    pub kind: EndKind,
    /// Width and length as multiples of the line width.
    pub w: f32,
    pub len: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EndKind {
    Triangle,
    Stealth,
    Arrow,
    Diamond,
    Oval,
}

impl LineEnd {
    pub fn parse(n: &XNode) -> Option<Self> {
        let kind = match n.attr("type")? {
            "triangle" => EndKind::Triangle,
            "stealth" => EndKind::Stealth,
            "arrow" => EndKind::Arrow,
            "diamond" => EndKind::Diamond,
            "oval" => EndKind::Oval,
            _ => return None,
        };
        let size = |k: &str| match n.attr(k) {
            Some("sm") => 2.0,
            Some("lg") => 5.0,
            _ => 3.0,
        };
        Some(Self {
            kind,
            w: size("w"),
            len: size("len"),
        })
    }
}

/// An end of an open path: its tip and the unit direction towards the tip.
pub(crate) type End = ((f32, f32), (f32, f32));

/// The two ends of an open path: `(tip, direction towards the tip)` for its
/// start and its end. `None` for closed or empty paths.
pub(crate) fn open_ends(segs: &[PathSeg]) -> Option<[End; 2]> {
    if segs.iter().any(|s| matches!(s, PathSeg::Close)) {
        return None;
    }
    let first = match segs.first()? {
        PathSeg::MoveTo(x, y) => (*x, *y),
        _ => return None,
    };
    let next = segs.get(1).map(|s| match *s {
        PathSeg::LineTo(x, y) | PathSeg::MoveTo(x, y) => (x, y),
        PathSeg::QuadTo(x, y, ..) | PathSeg::CubicTo(x, y, ..) => (x, y),
        PathSeg::Close => first,
    })?;
    let mut prev = first;
    let mut last = first;
    for s in segs.iter().skip(1) {
        match *s {
            PathSeg::MoveTo(x, y) | PathSeg::LineTo(x, y) => {
                prev = last;
                last = (x, y);
            }
            PathSeg::QuadTo(cx, cy, x, y) => {
                prev = (cx, cy);
                last = (x, y);
            }
            PathSeg::CubicTo(_, _, cx, cy, x, y) => {
                prev = (cx, cy);
                last = (x, y);
            }
            PathSeg::Close => {}
        }
    }
    let dir = |from: (f32, f32), to: (f32, f32)| {
        let (dx, dy) = (to.0 - from.0, to.1 - from.1);
        let l = (dx * dx + dy * dy).sqrt();
        if l > 1e-6 {
            Some((dx / l, dy / l))
        } else {
            None
        }
    };
    Some([(first, dir(next, first)?), (last, dir(prev, last)?)])
}

/// The decoration at `tip`, pointing along `d`, for a line `width` wide.
/// Returns the path and whether it is filled (an open `arrow` is stroked).
pub(crate) fn line_end(
    end: LineEnd,
    tip: (f32, f32),
    d: (f32, f32),
    width: f32,
) -> (Vec<PathSeg>, bool) {
    let lw = width.max(1.0);
    let (hw, len) = (end.w * lw / 2.0, end.len * lw);
    // Perpendicular.
    let n = (-d.1, d.0);
    let at = |along: f32, across: f32| {
        (
            tip.0 - d.0 * along + n.0 * across,
            tip.1 - d.1 * along + n.1 * across,
        )
    };
    let poly_of = |pts: &[(f32, f32)], close: bool| poly(pts, close);
    match end.kind {
        EndKind::Triangle => (poly_of(&[tip, at(len, hw), at(len, -hw)], true), true),
        EndKind::Stealth => (
            poly_of(&[tip, at(len, hw), at(len * 0.6, 0.0), at(len, -hw)], true),
            true,
        ),
        EndKind::Arrow => (poly_of(&[at(len, hw), tip, at(len, -hw)], false), false),
        EndKind::Diamond => (
            poly_of(
                &[
                    at(-len / 2.0, 0.0),
                    at(0.0, hw),
                    at(len / 2.0, 0.0),
                    at(0.0, -hw),
                ],
                true,
            ),
            true,
        ),
        EndKind::Oval => (ellipse(tip.0 - len / 2.0, tip.1 - hw, len, hw * 2.0), true),
    }
}

/// Rotation by `deg` degrees, clockwise on screen (y grows downward).
pub(crate) fn rotate(deg: f32) -> Transform {
    let (s, c) = deg.to_radians().sin_cos();
    Transform([c, s, -s, c, 0.0, 0.0])
}

/// Map a `w` x `h` box at the origin onto `(x, y)`, rotated `rot` degrees about its
/// centre and optionally flipped.
pub(crate) fn place(
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    rot: f32,
    flip_h: bool,
    flip_v: bool,
) -> Transform {
    let fx = if flip_h { -1.0 } else { 1.0 };
    let fy = if flip_v { -1.0 } else { 1.0 };
    Transform::translate(x + w / 2.0, y + h / 2.0)
        .then(rotate(rot))
        .then(Transform::scale(fx, fy))
        .then(Transform::translate(-w / 2.0, -h / 2.0))
}

/// Apply a transform to a point.
#[cfg(test)]
pub(crate) fn apply(t: &Transform, x: f32, y: f32) -> (f32, f32) {
    let [a, b, c, d, e, f] = t.0;
    (a * x + c * y + e, b * x + d * y + f)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn rotation_about_centre() {
        // A 20x10 box at (100, 100) rotated 90 degrees clockwise.
        let t = place(100.0, 100.0, 20.0, 10.0, 90.0, false, false);
        let (x, y) = apply(&t, 0.0, 0.0);
        // Top-left corner goes to the top-right of the rotated footprint.
        assert!(
            (x - 115.0).abs() < 1e-3 && (y - 95.0).abs() < 1e-3,
            "{x} {y}"
        );
    }

    #[test]
    fn presets_close_and_unknown_is_none() {
        for p in [
            "rect",
            "roundRect",
            "ellipse",
            "triangle",
            "star5",
            "rightArrow",
            "chevron",
        ] {
            assert!(preset(p, 10.0, 5.0, &[]).is_some(), "{p}");
        }
        assert!(preset("cloud", 10.0, 5.0, &[]).is_none());
    }

    #[test]
    fn cust_geom_scales() {
        let x = crate::xml::parse(
            br#"<custGeom><pathLst><path w="100" h="100"><moveTo><pt x="0" y="0"/></moveTo><lnTo><pt x="100" y="50"/></lnTo><close/></path></pathLst></custGeom>"#,
            "g",
            &oxi_core::Limits::default(),
        )
        .unwrap();
        let (segs, _) = cust_geom(&x, 200.0, 20.0).unwrap();
        assert_eq!(segs[1], PathSeg::LineTo(200.0, 10.0));
    }

    #[test]
    fn open_ends_point_outward() {
        let segs = [PathSeg::MoveTo(0.0, 0.0), PathSeg::LineTo(10.0, 0.0)];
        let [(start, sd), (end, ed)] = open_ends(&segs).unwrap();
        assert_eq!((start, end), ((0.0, 0.0), (10.0, 0.0)));
        assert_eq!((sd, ed), ((-1.0, 0.0), (1.0, 0.0)));
        // A curve ends along its last control point.
        let c = [
            PathSeg::MoveTo(0.0, 0.0),
            PathSeg::CubicTo(0.0, 10.0, 10.0, 10.0, 10.0, 20.0),
        ];
        let [(_, sd), (_, ed)] = open_ends(&c).unwrap();
        assert_eq!(sd, (0.0, -1.0));
        assert_eq!(ed, (0.0, 1.0));
    }

    #[test]
    fn open_ends_reject_closed_empty_and_degenerate_paths() {
        assert!(open_ends(&[]).is_none());
        assert!(open_ends(&[PathSeg::MoveTo(1.0, 1.0)]).is_none());
        assert!(open_ends(&[PathSeg::LineTo(1.0, 1.0)]).is_none());
        assert!(
            open_ends(&[
                PathSeg::MoveTo(0.0, 0.0),
                PathSeg::LineTo(5.0, 5.0),
                PathSeg::Close
            ])
            .is_none()
        );
        assert!(open_ends(&[PathSeg::MoveTo(2.0, 2.0), PathSeg::LineTo(2.0, 2.0)]).is_none());
    }

    #[test]
    fn line_ends_sit_behind_the_tip() {
        let end = |kind| LineEnd {
            kind,
            w: 3.0,
            len: 3.0,
        };
        // A triangle 3 line widths long and wide, pointing right at (100, 50).
        let (segs, filled) = line_end(end(EndKind::Triangle), (100.0, 50.0), (1.0, 0.0), 2.0);
        assert!(filled);
        assert_eq!(segs[0], PathSeg::MoveTo(100.0, 50.0));
        let xs: Vec<f32> = segs
            .iter()
            .filter_map(|s| match *s {
                PathSeg::MoveTo(x, _) | PathSeg::LineTo(x, _) => Some(x),
                _ => None,
            })
            .collect();
        assert!(xs.iter().all(|&x| (94.0..=100.0).contains(&x)), "{xs:?}");
        // An open arrow is stroked, every other kind filled.
        assert!(!line_end(end(EndKind::Arrow), (0.0, 0.0), (1.0, 0.0), 1.0).1);
        for k in [EndKind::Stealth, EndKind::Diamond, EndKind::Oval] {
            let (segs, filled) = line_end(end(k), (0.0, 0.0), (0.0, 1.0), 1.0);
            assert!(filled && !segs.is_empty(), "{k:?}");
        }
        // Hostile widths stay finite.
        let (segs, _) = line_end(end(EndKind::Triangle), (0.0, 0.0), (1.0, 0.0), f32::NAN);
        assert!(segs.iter().all(|s| match *s {
            PathSeg::MoveTo(x, y) | PathSeg::LineTo(x, y) => x.is_finite() && y.is_finite(),
            _ => true,
        }));
    }

    #[test]
    fn line_end_sizes_parse() {
        let x = crate::xml::parse(
            br#"<tailEnd type="stealth" w="lg" len="sm"/>"#,
            "e",
            &oxi_core::Limits::default(),
        )
        .unwrap();
        let e = LineEnd::parse(&x).unwrap();
        assert_eq!((e.kind, e.w, e.len), (EndKind::Stealth, 5.0, 2.0));
        for bad in [
            &br#"<tailEnd type="none"/>"#[..],
            br#"<tailEnd/>"#,
            br#"<tailEnd type="x"/>"#,
        ] {
            let x = crate::xml::parse(bad, "e", &oxi_core::Limits::default()).unwrap();
            assert!(LineEnd::parse(&x).is_none());
        }
    }
}
