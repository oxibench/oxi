//! DrawingML charts drawn from the values cached in the chart part.
//!
//! PowerPoint stores the last computed values of every series (`c:numCache`,
//! `c:strCache`) next to the formulas, so a chart can be drawn without the
//! embedded workbook. This module draws the common kinds: clustered and
//! stacked bars and columns, lines, XY scatters, areas, pies and doughnuts, with a title,
//! a value axis with gridlines, category labels and a legend. Other kinds
//! return `None`; the caller then draws a placeholder with the title.

use crate::color::{self, ColorCtx};
use crate::geom;
use crate::xml::XNode;
use oxi_core::ir::{Color, FontSpec, Paint, PathSeg, Stroke, Transform, VecItem};
use oxi_render::text::Measurer;

/// Most series and points drawn; the rest are dropped with a warning by the caller.
pub(crate) const MAX_SERIES: usize = 64;
pub(crate) const MAX_POINTS: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Bar {
        horizontal: bool,
        stacked: bool,
        percent: bool,
    },
    Line {
        stacked: bool,
    },
    Area {
        stacked: bool,
    },
    Pie {
        hole: f32,
    },
    /// XY scatter: points placed by their X values on a numeric axis.
    Scatter {
        /// `c:scatterStyle` includes markers (`lineMarker`, `marker`, `smoothMarker`).
        markers: bool,
    },
}

#[derive(Debug, Clone)]
struct Series {
    name: String,
    color: Color,
    values: Vec<Option<f64>>,
    /// Scatter X values, one per point; `None` when absent or not numeric.
    xs: Option<Vec<Option<f64>>>,
    /// `c:marker/c:symbol`: `Some(false)` for `none`, `Some(true)` for a symbol.
    marker: Option<bool>,
    /// The series line is hidden (`c:spPr/a:ln/a:noFill`).
    no_line: bool,
}

/// A parsed chart.
#[derive(Debug, Clone)]
pub(crate) struct Chart {
    pub title: Option<String>,
    kind: Option<Kind>,
    cats: Vec<String>,
    series: Vec<Series>,
    legend: Option<String>,
    gridlines: bool,
    /// Pies: one colour per point.
    vary: bool,
    pub truncated: bool,
}

fn rich_text(n: &XNode) -> String {
    n.find_all("p")
        .iter()
        .map(|p| p.find_all("t").iter().map(|t| t.text()).collect::<String>())
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

/// Points of a cache (`c:strCache`, `c:numCache`, `c:strLit`, `c:numLit`) by index.
fn cache_points(n: &XNode) -> Vec<(usize, String)> {
    let cache = n
        .find("numCache")
        .or_else(|| n.find("strCache"))
        .or_else(|| n.find("numLit"))
        .or_else(|| n.find("strLit"));
    let Some(cache) = cache else {
        return Vec::new();
    };
    cache
        .children_named("pt")
        .filter_map(|pt| {
            let i = usize::try_from(pt.attr_i("idx")?).ok()?;
            Some((i, pt.child("v").map(XNode::text).unwrap_or_default()))
        })
        .filter(|(i, _)| *i < MAX_POINTS)
        .collect()
}

/// Numeric points of a cache by index, or `None` when it is missing, empty or
/// holds any value that is not a finite number (Excel then numbers the points 1..n).
fn numeric_points(n: &XNode) -> Option<Vec<Option<f64>>> {
    let pts = cache_points(n);
    if pts.is_empty() {
        return None;
    }
    let len = pts.iter().map(|p| p.0 + 1).max().unwrap_or(0);
    let mut out = vec![None; len];
    for (i, v) in pts {
        let f = v.trim().parse::<f64>().ok().filter(|f| f.is_finite())?;
        if let Some(slot) = out.get_mut(i) {
            *slot = Some(f.clamp(-MAX_VALUE, MAX_VALUE));
        }
    }
    Some(out)
}

fn accent(cc: &ColorCtx<'_>, i: usize) -> Color {
    let names = [
        "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    ];
    let base = cc
        .scheme_color(names.get(i % 6).copied().unwrap_or("accent1"))
        .unwrap_or(Color::rgba8(0x44, 0x72, 0xC4, 255));
    // Later rounds are darker, as PowerPoint's default palette.
    let round = (i / 6) as f32;
    let k = (1.0 - 0.25 * round).max(0.3);
    Color {
        r: base.r * k,
        g: base.g * k,
        b: base.b * k,
        a: base.a,
    }
}

fn sp_color(n: Option<&XNode>, cc: &ColorCtx<'_>) -> Option<Color> {
    let sp = n?.child("spPr")?;
    sp.child("solidFill")
        .and_then(|f| color::color_in(f, cc))
        .or_else(|| {
            sp.path(&["gradFill", "gsLst", "gs"])
                .and_then(|g| color::color_in(g, cc))
        })
        .or_else(|| {
            sp.path(&["ln", "solidFill"])
                .and_then(|f| color::color_in(f, cc))
        })
}

impl Chart {
    /// Parse a `c:chartSpace` part.
    pub fn parse(space: &XNode, cc: &ColorCtx<'_>) -> Chart {
        let chart = space.child("chart");
        let plot = chart.and_then(|c| c.child("plotArea"));
        let mut title = chart
            .and_then(|c| c.child("title"))
            .and_then(|t| t.path(&["tx", "rich"]))
            .map(rich_text)
            .filter(|t| !t.is_empty());
        let auto_deleted = chart
            .and_then(|c| c.child("autoTitleDeleted"))
            .and_then(|a| a.attr_bool("val"))
            .unwrap_or(false);
        let has_title = chart.and_then(|c| c.child("title")).is_some();
        let mut kind = None;
        let mut series = Vec::new();
        let mut cats: Vec<String> = Vec::new();
        let mut vary = false;
        let mut truncated = false;
        let mut gridlines = false;
        if let Some(plot) = plot {
            gridlines = plot
                .elements()
                .filter(|e| e.local() == "valAx")
                .any(|a| a.child("majorGridlines").is_some());
            for el in plot.elements() {
                let grouping = el
                    .child("grouping")
                    .and_then(|g| g.attr("val"))
                    .unwrap_or("standard");
                let stacked = grouping == "stacked" || grouping == "percentStacked";
                let k = match el.local() {
                    "barChart" | "bar3DChart" => Some(Kind::Bar {
                        horizontal: el.child("barDir").and_then(|d| d.attr("val")) == Some("bar"),
                        stacked,
                        percent: grouping == "percentStacked",
                    }),
                    "scatterChart" => Some(Kind::Scatter {
                        markers: el
                            .child("scatterStyle")
                            .and_then(|s| s.attr("val"))
                            .is_none_or(|v| {
                                matches!(v, "lineMarker" | "marker" | "smoothMarker" | "none")
                            }),
                    }),
                    "lineChart" | "line3DChart" | "radarChart" => Some(Kind::Line { stacked }),
                    "areaChart" | "area3DChart" => Some(Kind::Area { stacked }),
                    "pieChart" | "pie3DChart" | "ofPieChart" => Some(Kind::Pie { hole: 0.0 }),
                    "doughnutChart" => Some(Kind::Pie {
                        hole: el
                            .child("holeSize")
                            .and_then(|h| h.attr_f("val"))
                            .map_or(0.5, |v| (v / 100.0).clamp(0.1, 0.9) as f32),
                    }),
                    _ => None,
                };
                let Some(k) = k else { continue };
                if kind.is_some() {
                    // Combination charts: the first kind wins; later series still draw as it.
                } else {
                    kind = Some(k);
                    vary = el
                        .child("varyColors")
                        .and_then(|v| v.attr_bool("val"))
                        .unwrap_or(matches!(k, Kind::Pie { .. }));
                }
                for ser in el.children_named("ser") {
                    if series.len() >= MAX_SERIES {
                        truncated = true;
                        break;
                    }
                    let idx = ser
                        .child("idx")
                        .and_then(|i| i.attr_i("val"))
                        .and_then(|i| usize::try_from(i).ok())
                        .unwrap_or(series.len());
                    let name = ser
                        .child("tx")
                        .map(|t| {
                            let pts = cache_points(t);
                            pts.first().map_or_else(
                                || t.child("v").map(XNode::text).unwrap_or_default(),
                                |p| p.1.clone(),
                            )
                        })
                        .unwrap_or_else(|| format!("Series {}", idx + 1));
                    let cat_node = ser.child("cat").or_else(|| ser.child("xVal"));
                    if cats.is_empty()
                        && let Some(c) = cat_node
                    {
                        let pts = cache_points(c);
                        let n = pts.iter().map(|p| p.0 + 1).max().unwrap_or(0);
                        cats = vec![String::new(); n];
                        for (i, v) in pts {
                            if let Some(slot) = cats.get_mut(i) {
                                *slot = v;
                            }
                        }
                    }
                    let val_node = ser.child("val").or_else(|| ser.child("yVal"));
                    let pts = val_node.map(cache_points).unwrap_or_default();
                    let n = pts.iter().map(|p| p.0 + 1).max().unwrap_or(0);
                    if pts.len() >= MAX_POINTS {
                        truncated = true;
                    }
                    let mut values = vec![None; n];
                    for (i, v) in pts {
                        if let (Some(slot), Ok(f)) = (values.get_mut(i), v.trim().parse::<f64>())
                            && f.is_finite()
                        {
                            // Clamped so stacked sums stay finite.
                            *slot = Some(f.clamp(-MAX_VALUE, MAX_VALUE));
                        }
                    }
                    let xs = ser.child("xVal").and_then(numeric_points);
                    let marker = ser
                        .path(&["marker", "symbol"])
                        .and_then(|s| s.attr("val"))
                        .map(|v| v != "none");
                    let no_line = ser.path(&["spPr", "ln", "noFill"]).is_some();
                    series.push(Series {
                        name,
                        color: sp_color(Some(ser), cc).unwrap_or_else(|| accent(cc, idx)),
                        values,
                        xs,
                        marker,
                        no_line,
                    });
                }
            }
        }
        if title.is_none() && has_title && !auto_deleted && series.len() == 1 {
            title = series.first().map(|s| s.name.clone());
        }
        let legend = chart.and_then(|c| c.child("legend")).map(|l| {
            l.child("legendPos")
                .and_then(|p| p.attr("val"))
                .unwrap_or("r")
                .to_string()
        });
        Chart {
            title,
            kind,
            cats,
            series,
            legend,
            gridlines,
            vary,
            truncated,
        }
    }

    /// Whether the chart has a kind this module draws and data to draw.
    pub fn drawable(&self) -> bool {
        self.kind.is_some()
            && self
                .series
                .iter()
                .any(|s| s.values.iter().any(Option::is_some))
    }

    /// Draw into the box `(0, 0, w, h)` placed by `t`.
    pub fn draw(
        &self,
        m: &Measurer<'_>,
        cc: &ColorCtx<'_>,
        t: Transform,
        w: f32,
        h: f32,
    ) -> Vec<VecItem> {
        let mut out = Vec::new();
        let Some(kind) = self.kind else {
            return out;
        };
        let text_color = cc
            .scheme_color("tx1")
            .map(|c| mix(c, Color::WHITE, 0.35))
            .unwrap_or(Color::rgba8(0x59, 0x59, 0x59, 255));
        let grid_color = Color::rgba8(0xD9, 0xD9, 0xD9, 255);
        let base = (h.min(w) / 22.0).clamp(6.0, 12.0);
        let label_font = FontSpec {
            family: "Calibri".into(),
            size: base,
            ..FontSpec::default()
        };
        let title_font = FontSpec {
            size: (base * 1.55).min(18.6),
            ..label_font.clone()
        };
        let text = |s: &str, x: f32, y: f32, font: &FontSpec, out: &mut Vec<VecItem>| {
            out.push(VecItem::Text {
                text: s.to_string(),
                x,
                y,
                font: font.clone(),
                fill: Paint::Solid(text_color),
                transform: t,
            });
        };
        let pad = base * 0.8;
        let mut top = pad;
        if let Some(title) = &self.title {
            let tw = m.measure(title, &title_font);
            top += title_font.size;
            text(title, (w - tw) / 2.0, top, &title_font, &mut out);
            top += title_font.size * 0.6;
        }
        let mut bottom = h - pad;
        let mut right = w - pad;
        // Legend entries: series, or categories for one-colour-per-point pies.
        let entries: Vec<(String, Color)> = if self.vary && matches!(kind, Kind::Pie { .. }) {
            let s = self.series.first();
            (0..s.map_or(0, |s| s.values.len()))
                .map(|i| {
                    (
                        self.cats
                            .get(i)
                            .cloned()
                            .unwrap_or_else(|| (i + 1).to_string()),
                        accent(cc, i),
                    )
                })
                .collect()
        } else {
            self.series
                .iter()
                .map(|s| (s.name.clone(), s.color))
                .collect()
        };
        if let Some(pos) = &self.legend
            && !entries.is_empty()
        {
            let sw = label_font.size * 0.7;
            if pos == "r" || pos == "l" || pos == "tr" {
                let col_w = entries
                    .iter()
                    .map(|(n, _)| m.measure(n, &label_font))
                    .fold(0.0f32, f32::max)
                    + sw * 2.0;
                let x0 = w - pad - col_w;
                let total = entries.len() as f32 * label_font.size * 1.4;
                let mut y = (top + bottom - total) / 2.0;
                for (name, c) in &entries {
                    out.push(swatch(x0, y + label_font.size * 0.2, sw, *c, t));
                    text(
                        name,
                        x0 + sw * 1.6,
                        y + label_font.size,
                        &label_font,
                        &mut out,
                    );
                    y += label_font.size * 1.4;
                }
                right = x0 - pad;
            } else {
                let widths: Vec<f32> = entries
                    .iter()
                    .map(|(n, _)| m.measure(n, &label_font) + sw * 1.6 + pad)
                    .collect();
                let total: f32 = widths.iter().sum();
                let mut x = ((w - total) / 2.0).max(pad);
                let y = bottom - label_font.size * 0.3;
                for ((name, c), ew) in entries.iter().zip(&widths) {
                    out.push(swatch(x, y - label_font.size * 0.8, sw, *c, t));
                    text(name, x + sw * 1.6, y, &label_font, &mut out);
                    x += ew;
                }
                bottom -= label_font.size * 1.6;
            }
        }
        if let Kind::Pie { hole } = kind {
            self.draw_pie(cc, t, (pad, top, right - pad, bottom - top), hole, &mut out);
            return out;
        }
        if let Kind::Scatter { markers } = kind {
            let style = AxisStyle {
                font: &label_font,
                text: text_color,
                grid: grid_color,
                pad,
                base,
            };
            self.draw_scatter(m, t, (pad, top, right, bottom), &style, markers, &mut out);
            return out;
        }

        // Value range.
        let n = self
            .series
            .iter()
            .map(|s| s.values.len())
            .max()
            .unwrap_or(0)
            .max(self.cats.len())
            .max(1);
        let stacked = matches!(
            kind,
            Kind::Bar { stacked: true, .. }
                | Kind::Line { stacked: true }
                | Kind::Area { stacked: true }
        );
        let percent = matches!(kind, Kind::Bar { percent: true, .. });
        let totals: Vec<f64> = (0..n)
            .map(|i| {
                self.series
                    .iter()
                    .filter_map(|s| s.values.get(i).copied().flatten())
                    .map(f64::abs)
                    .sum()
            })
            .collect();
        let value = |s: &Series, i: usize| -> Option<f64> {
            let v = s.values.get(i).copied().flatten()?;
            if percent {
                let tot = totals.get(i).copied().unwrap_or(0.0);
                Some(if tot > 0.0 { v / tot * 100.0 } else { 0.0 })
            } else {
                Some(v)
            }
        };
        let (mut lo, mut hi) = (0.0f64, 0.0f64);
        for i in 0..n {
            if stacked {
                let (mut pos, mut neg) = (0.0, 0.0);
                for s in &self.series {
                    match value(s, i) {
                        Some(v) if v >= 0.0 => pos += v,
                        Some(v) => neg += v,
                        None => {}
                    }
                }
                hi = hi.max(pos);
                lo = lo.min(neg);
            } else {
                for s in &self.series {
                    if let Some(v) = value(s, i) {
                        hi = hi.max(v);
                        lo = lo.min(v);
                    }
                }
            }
        }
        let (lo, hi, step) = nice_scale(lo, hi);
        let horizontal = matches!(
            kind,
            Kind::Bar {
                horizontal: true,
                ..
            }
        );

        // Axis labels and plot rectangle.
        let ticks: Vec<f64> = {
            let mut v = Vec::new();
            let mut x = lo;
            while x <= hi + step * 0.01 && v.len() < 50 {
                v.push(x);
                x += step;
            }
            v
        };
        let fmt = |v: f64| {
            let s = if step.fract().abs() < 1e-9 && v.fract().abs() < 1e-9 {
                format!("{v:.0}")
            } else {
                let digits = (-step.log10().floor()).clamp(0.0, 6.0) as usize;
                format!("{v:.digits$}")
            };
            if percent { format!("{s}%") } else { s }
        };
        let tick_w = ticks
            .iter()
            .map(|v| m.measure(&fmt(*v), &label_font))
            .fold(0.0f32, f32::max);
        let cat_w = self
            .cats
            .iter()
            .map(|c| m.measure(c, &label_font))
            .fold(0.0f32, f32::max);
        let (px, py, pw, ph) = if horizontal {
            let left = pad + cat_w.min(w * 0.3) + pad * 0.5;
            let b = bottom - label_font.size * 1.5;
            (
                left,
                top + pad * 0.5,
                (right - left).max(1.0),
                (b - top - pad * 0.5).max(1.0),
            )
        } else {
            let left = pad + tick_w + pad * 0.5;
            let b = bottom - label_font.size * 1.5;
            (
                left,
                top + pad * 0.5,
                (right - left).max(1.0),
                (b - top - pad * 0.5).max(1.0),
            )
        };
        let span = (hi - lo).max(f64::EPSILON);
        // Map a value to the value axis coordinate.
        let vmap = |v: f64| -> f32 {
            let f = ((v - lo) / span) as f32;
            if horizontal {
                px + f * pw
            } else {
                py + ph - f * ph
            }
        };
        for v in &ticks {
            let c = vmap(*v);
            let label = fmt(*v);
            let lw = m.measure(&label, &label_font);
            if horizontal {
                if self.gridlines {
                    out.push(line(c, py, c, py + ph, grid_color, 0.75, t));
                }
                text(
                    &label,
                    c - lw / 2.0,
                    py + ph + label_font.size * 1.2,
                    &label_font,
                    &mut out,
                );
            } else {
                if self.gridlines {
                    out.push(line(px, c, px + pw, c, grid_color, 0.75, t));
                }
                text(
                    &label,
                    px - lw - pad * 0.4,
                    c + label_font.size * 0.35,
                    &label_font,
                    &mut out,
                );
            }
        }
        // Category axis line and labels.
        let zero = vmap(0.0f64.clamp(lo, hi));
        let band = if horizontal { ph } else { pw } / n as f32;
        for (i, c) in self.cats.iter().enumerate().take(n) {
            let mid = (i as f32 + 0.5) * band;
            let lw = m.measure(c, &label_font);
            if horizontal {
                // Categories run bottom to top, as PowerPoint draws them.
                let y = py + ph - mid;
                text(
                    c,
                    px - lw - pad * 0.4,
                    y + label_font.size * 0.35,
                    &label_font,
                    &mut out,
                );
            } else if lw < band * 1.6 || i % 2 == 0 {
                text(
                    c,
                    px + mid - lw / 2.0,
                    py + ph + label_font.size * 1.2,
                    &label_font,
                    &mut out,
                );
            }
        }

        match kind {
            Kind::Bar { stacked, .. } => {
                let k = if stacked { 1 } else { self.series.len().max(1) };
                let gap = 0.6; // gap width 60% of a bar's thickness on each side.
                let bar = band / (k as f32 + gap * 1.5);
                for i in 0..n {
                    let (mut pos, mut neg) = (0.0f64, 0.0f64);
                    for (si, s) in self.series.iter().enumerate() {
                        let Some(v) = value(s, i) else { continue };
                        let (a, b) = if stacked {
                            if v >= 0.0 {
                                pos += v;
                                (pos - v, pos)
                            } else {
                                neg += v;
                                (neg - v, neg)
                            }
                        } else {
                            (0.0, v)
                        };
                        let off = i as f32 * band
                            + bar * gap * 0.75
                            + if stacked { 0.0 } else { si as f32 * bar };
                        let (va, vb) = (vmap(a.clamp(lo, hi)), vmap(b.clamp(lo, hi)));
                        let segs = if horizontal {
                            let y = py + ph - off - bar;
                            geom::rect(va.min(vb), y, (vb - va).abs(), bar)
                        } else {
                            geom::rect(px + off, va.min(vb), bar, (vb - va).abs())
                        };
                        out.push(VecItem::Path {
                            segs,
                            fill: Some(Paint::Solid(s.color)),
                            stroke: None,
                            transform: t,
                        });
                    }
                }
            }
            Kind::Line { stacked } | Kind::Area { stacked } => {
                let area = matches!(kind, Kind::Area { .. });
                let mut acc = vec![0.0f64; n];
                for s in &self.series {
                    let mut pts: Vec<(f32, f32)> = Vec::new();
                    let mut base_pts: Vec<(f32, f32)> = Vec::new();
                    for i in 0..n {
                        let Some(v) = value(s, i) else { continue };
                        let b = acc.get(i).copied().unwrap_or(0.0);
                        let top_v = if stacked { b + v } else { v };
                        if stacked && let Some(a) = acc.get_mut(i) {
                            *a = top_v;
                        }
                        let x = px + (i as f32 + 0.5) * band;
                        pts.push((x, vmap(top_v.clamp(lo, hi))));
                        base_pts.push((x, if stacked { vmap(b.clamp(lo, hi)) } else { zero }));
                    }
                    if pts.is_empty() {
                        continue;
                    }
                    if area {
                        let mut segs = Vec::new();
                        for (j, (x, y)) in pts.iter().enumerate() {
                            segs.push(if j == 0 {
                                PathSeg::MoveTo(*x, *y)
                            } else {
                                PathSeg::LineTo(*x, *y)
                            });
                        }
                        for (x, y) in base_pts.iter().rev() {
                            segs.push(PathSeg::LineTo(*x, *y));
                        }
                        segs.push(PathSeg::Close);
                        out.push(VecItem::Path {
                            segs,
                            fill: Some(Paint::Solid(s.color)),
                            stroke: None,
                            transform: t,
                        });
                    } else {
                        let segs: Vec<PathSeg> = pts
                            .iter()
                            .enumerate()
                            .map(|(j, (x, y))| {
                                if j == 0 {
                                    PathSeg::MoveTo(*x, *y)
                                } else {
                                    PathSeg::LineTo(*x, *y)
                                }
                            })
                            .collect();
                        out.push(VecItem::Path {
                            segs,
                            fill: None,
                            stroke: Some(Stroke {
                                paint: Paint::Solid(s.color),
                                width: (base / 4.5).max(1.0),
                                dash: Vec::new(),
                            }),
                            transform: t,
                        });
                    }
                }
            }
            Kind::Pie { .. } | Kind::Scatter { .. } => {}
        }
        // The category axis line on top of the bars.
        let axis = Color::rgba8(0xBF, 0xBF, 0xBF, 255);
        if horizontal {
            out.push(line(zero, py, zero, py + ph, axis, 0.75, t));
        } else {
            out.push(line(px, zero, px + pw, zero, axis, 0.75, t));
        }
        out
    }

    /// X positions of a series: its own X values, else 1..n.
    fn scatter_xs(s: &Series) -> Vec<Option<f64>> {
        match &s.xs {
            Some(xs) => xs.clone(),
            None => (1..=s.values.len()).map(|i| Some(i as f64)).collect(),
        }
    }

    fn draw_scatter(
        &self,
        m: &Measurer<'_>,
        t: Transform,
        area: (f32, f32, f32, f32),
        st: &AxisStyle<'_>,
        style_markers: bool,
        out: &mut Vec<VecItem>,
    ) {
        let (left, top, right, bottom) = area;
        let pad = st.pad;
        let font = st.font;
        // Ranges include zero, as Excel's automatic axes do for most data.
        let (mut xlo, mut xhi, mut ylo, mut yhi) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
        let mut pts_of: Vec<Vec<(f64, f64)>> = Vec::with_capacity(self.series.len());
        for s in &self.series {
            let xs = Self::scatter_xs(s);
            let pts: Vec<(f64, f64)> = s
                .values
                .iter()
                .zip(xs.iter())
                .filter_map(|(y, x)| Some(((*x)?, (*y)?)))
                .collect();
            for (x, y) in &pts {
                xlo = xlo.min(*x);
                xhi = xhi.max(*x);
                ylo = ylo.min(*y);
                yhi = yhi.max(*y);
            }
            pts_of.push(pts);
        }
        let (xlo, xhi, xstep) = nice_scale(xlo, xhi);
        let (ylo, yhi, ystep) = nice_scale(ylo, yhi);
        let xticks = ticks(xlo, xhi, xstep);
        let yticks = ticks(ylo, yhi, ystep);
        let tick_w = yticks
            .iter()
            .map(|v| m.measure(&fmt_tick(*v, ystep), font))
            .fold(0.0f32, f32::max);
        let px = left + tick_w + pad * 0.5;
        let py = top + pad * 0.5;
        let pw = (right - px).max(1.0);
        let ph = (bottom - font.size * 1.5 - py).max(1.0);
        let xspan = (xhi - xlo).max(f64::EPSILON);
        let yspan = (yhi - ylo).max(f64::EPSILON);
        let xmap = |v: f64| px + ((v.clamp(xlo, xhi) - xlo) / xspan) as f32 * pw;
        let ymap = |v: f64| py + ph - ((v.clamp(ylo, yhi) - ylo) / yspan) as f32 * ph;
        let label = |s: String, x: f32, y: f32, out: &mut Vec<VecItem>| {
            out.push(VecItem::Text {
                text: s,
                x,
                y,
                font: font.clone(),
                fill: Paint::Solid(st.text),
                transform: t,
            });
        };
        for v in &yticks {
            let c = ymap(*v);
            if self.gridlines {
                out.push(line(px, c, px + pw, c, st.grid, 0.75, t));
            }
            let s = fmt_tick(*v, ystep);
            let lw = m.measure(&s, font);
            label(s, px - lw - pad * 0.4, c + font.size * 0.35, out);
        }
        for v in &xticks {
            let c = xmap(*v);
            let s = fmt_tick(*v, xstep);
            let lw = m.measure(&s, font);
            label(s, c - lw / 2.0, py + ph + font.size * 1.2, out);
        }
        let axis = Color::rgba8(0xBF, 0xBF, 0xBF, 255);
        let (x0, y0) = (xmap(0.0), ymap(0.0));
        out.push(line(px, y0, px + pw, y0, axis, 0.75, t));
        out.push(line(x0, py, x0, py + ph, axis, 0.75, t));
        let size = (st.base * 0.6).max(3.0);
        for (s, pts) in self.series.iter().zip(&pts_of) {
            let xy: Vec<(f32, f32)> = pts.iter().map(|(x, y)| (xmap(*x), ymap(*y))).collect();
            if !s.no_line && xy.len() > 1 {
                let segs: Vec<PathSeg> = xy
                    .iter()
                    .enumerate()
                    .map(|(j, (x, y))| {
                        if j == 0 {
                            PathSeg::MoveTo(*x, *y)
                        } else {
                            PathSeg::LineTo(*x, *y)
                        }
                    })
                    .collect();
                out.push(VecItem::Path {
                    segs,
                    fill: None,
                    stroke: Some(Stroke {
                        paint: Paint::Solid(s.color),
                        width: (st.base / 4.5).max(1.0),
                        dash: Vec::new(),
                    }),
                    transform: t,
                });
            }
            if s.marker.unwrap_or(style_markers) {
                for (x, y) in &xy {
                    out.push(VecItem::Path {
                        segs: geom::rect(x - size / 2.0, y - size / 2.0, size, size),
                        fill: Some(Paint::Solid(s.color)),
                        stroke: None,
                        transform: t,
                    });
                }
            }
        }
    }

    fn draw_pie(
        &self,
        cc: &ColorCtx<'_>,
        t: Transform,
        area: (f32, f32, f32, f32),
        hole: f32,
        out: &mut Vec<VecItem>,
    ) {
        let Some(s) = self.series.first() else {
            return;
        };
        let (x, y, w, h) = area;
        let r = (w.min(h) / 2.0).max(1.0);
        let (cx, cy) = (x + w / 2.0, y + h / 2.0);
        let vals: Vec<f64> = s.values.iter().map(|v| v.unwrap_or(0.0).max(0.0)).collect();
        let total: f64 = vals.iter().sum();
        if total <= 0.0 {
            return;
        }
        // Slices start at 12 o'clock and run clockwise.
        let mut start = -90.0f32;
        for (i, v) in vals.iter().enumerate() {
            let sweep = (*v / total * 360.0) as f32;
            if sweep <= 0.0 {
                continue;
            }
            let color = if self.vary { accent(cc, i) } else { s.color };
            let mut segs = vec![PathSeg::MoveTo(
                cx + r * hole * start.to_radians().cos(),
                cy + r * hole * start.to_radians().sin(),
            )];
            let outer = geom::arc(cx, cy, r, r, start.to_radians(), sweep.to_radians());
            segs.push(PathSeg::LineTo(
                cx + r * start.to_radians().cos(),
                cy + r * start.to_radians().sin(),
            ));
            segs.extend(outer);
            if hole > 0.0 {
                let end = start + sweep;
                segs.push(PathSeg::LineTo(
                    cx + r * hole * end.to_radians().cos(),
                    cy + r * hole * end.to_radians().sin(),
                ));
                segs.extend(geom::arc(
                    cx,
                    cy,
                    r * hole,
                    r * hole,
                    end.to_radians(),
                    -sweep.to_radians(),
                ));
            } else {
                segs.push(PathSeg::LineTo(cx, cy));
            }
            segs.push(PathSeg::Close);
            out.push(VecItem::Path {
                segs,
                fill: Some(Paint::Solid(color)),
                stroke: Some(Stroke {
                    paint: Paint::Solid(Color::WHITE),
                    width: 0.75,
                    dash: Vec::new(),
                }),
                transform: t,
            });
            start += sweep;
        }
    }
}

/// Text and line style shared by axes.
struct AxisStyle<'a> {
    font: &'a FontSpec,
    text: Color,
    grid: Color,
    pad: f32,
    base: f32,
}

/// Tick values from `lo` to `hi`, at most 50.
fn ticks(lo: f64, hi: f64, step: f64) -> Vec<f64> {
    let mut v = Vec::new();
    let mut x = lo;
    while x <= hi + step * 0.01 && v.len() < 50 {
        v.push(x);
        x += step;
    }
    v
}

fn fmt_tick(v: f64, step: f64) -> String {
    if step.fract().abs() < 1e-9 && v.fract().abs() < 1e-9 {
        format!("{v:.0}")
    } else {
        let digits = (-step.log10().floor()).clamp(0.0, 6.0) as usize;
        format!("{v:.digits$}")
    }
}

fn mix(a: Color, b: Color, f: f32) -> Color {
    Color {
        r: a.r + (b.r - a.r) * f,
        g: a.g + (b.g - a.g) * f,
        b: a.b + (b.b - a.b) * f,
        a: 1.0,
    }
}

fn swatch(x: f32, y: f32, s: f32, c: Color, t: Transform) -> VecItem {
    VecItem::Path {
        segs: geom::rect(x, y, s, s),
        fill: Some(Paint::Solid(c)),
        stroke: None,
        transform: t,
    }
}

fn line(x1: f32, y1: f32, x2: f32, y2: f32, c: Color, w: f32, t: Transform) -> VecItem {
    VecItem::Path {
        segs: vec![PathSeg::MoveTo(x1, y1), PathSeg::LineTo(x2, y2)],
        fill: None,
        stroke: Some(Stroke {
            paint: Paint::Solid(c),
            width: w,
            dash: Vec::new(),
        }),
        transform: t,
    }
}

/// Largest chart value kept; sums of many series stay finite.
const MAX_VALUE: f64 = 1e300;

/// Axis bounds and step: about five steps of 1, 2 or 5 times a power of ten.
fn nice_scale(lo: f64, hi: f64) -> (f64, f64, f64) {
    let finite = |v: f64| {
        if v.is_nan() {
            0.0
        } else {
            v.clamp(-f64::MAX / 4.0, f64::MAX / 4.0)
        }
    };
    let (lo, hi) = (finite(lo), finite(hi));
    // An empty or inverted range gets a unit span that includes zero.
    let span = hi - lo;
    let (lo, hi) = if span < f64::EPSILON {
        (lo.min(0.0), lo.max(0.0) + 1.0)
    } else {
        (lo, hi)
    };
    let raw = (hi - lo) / 5.0;
    let mag = 10f64.powf(raw.log10().floor());
    let norm = raw / mag;
    let step = mag
        * if norm <= 1.0 {
            1.0
        } else if norm <= 2.0 {
            2.0
        } else if norm <= 5.0 {
            5.0
        } else {
            10.0
        };
    let lo = (lo / step).floor() * step;
    let hi = (hi / step).ceil() * step;
    (lo, hi, step)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn huge_and_infinite_ranges_stay_finite() {
        for (lo, hi) in [
            (f64::NEG_INFINITY, f64::INFINITY),
            (0.0, f64::INFINITY),
            (f64::NAN, 1.0),
            (-1e308, 1e308),
        ] {
            let (a, b, step) = nice_scale(lo, hi);
            assert!(
                a.is_finite() && b.is_finite() && step.is_finite(),
                "{lo} {hi}"
            );
            assert!(step > 0.0);
        }
    }

    #[test]
    fn scale_is_round() {
        assert_eq!(nice_scale(0.0, 51.0), (0.0, 60.0, 20.0));
        assert_eq!(nice_scale(-3.0, 9.0), (-5.0, 10.0, 5.0));
        let (lo, hi, step) = nice_scale(5.0, 5.0);
        assert!(lo <= 5.0 && hi >= 5.0 && step > 0.0);
    }
}
