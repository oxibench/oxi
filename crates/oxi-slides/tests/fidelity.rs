//! Rendering fidelity of an ordinary business deck built in code (`deck/`):
//! positions in the decoded pages, text in the PDF and colours in the PNG.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod deck;

use oxi_core::format::{PNG, PPTX};
use oxi_core::ir::{
    Color, FontSpec, Pages, Paint, PathSeg, PixelFormat, Raster, Transform, VecItem,
};
use oxi_core::{
    Blob, Ctx, Event, IrKind, Options, OxiError, Registry, Reporter, Result, Signature, Tool, Value,
};
use std::sync::{Arc, Mutex};

// ------------------------------------------------------------------ harness

#[derive(Default)]
struct Warnings(Mutex<Vec<(String, String)>>);

impl Reporter for Warnings {
    fn emit(&self, e: Event) {
        if let Event::Warning { code, message, .. } = e {
            self.0.lock().unwrap().push((code, message));
        }
    }
}

impl Warnings {
    fn codes(&self) -> Vec<String> {
        self.0.lock().unwrap().iter().map(|w| w.0.clone()).collect()
    }
}

/// A real PNG decoder (the image family is not a dependency of this crate).
struct Png;

impl Tool for Png {
    fn id(&self) -> &'static str {
        "image.decode.png"
    }
    fn summary(&self) -> &'static str {
        "test PNG decoder"
    }
    fn signature(&self) -> Signature {
        Signature::decode(PNG, IrKind::Raster)
    }
    fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let data = inputs[0].as_blob()?.data.to_vec();
        let mut dec = png::Decoder::new(std::io::Cursor::new(data));
        dec.set_transformations(png::Transformations::EXPAND);
        let mut reader = dec
            .read_info()
            .map_err(|e| OxiError::corrupt("E-TEST-PNG", e.to_string()))?;
        let mut buf = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader
            .next_frame(&mut buf)
            .map_err(|e| OxiError::corrupt("E-TEST-PNG", e.to_string()))?;
        buf.truncate(info.buffer_size());
        let rgba = match info.color_type {
            png::ColorType::Rgba => buf,
            png::ColorType::Rgb => buf
                .chunks(3)
                .flat_map(|p| [p[0], p[1], p[2], 255])
                .collect(),
            other => panic!("test decoder: {other:?}"),
        };
        Ok(vec![
            Raster::still(info.width, info.height, PixelFormat::Rgba8, rgba).into(),
        ])
    }
}

fn ctx() -> (Ctx, Arc<Warnings>) {
    let mut reg = Registry::new();
    oxi_slides::register(&mut reg);
    oxi_render::register(&mut reg);
    reg.add(Png);
    let mut ctx = Ctx::new(Arc::new(reg));
    ctx.deterministic = true;
    let w = Arc::new(Warnings::default());
    ctx.reporter = w.clone();
    (ctx, w)
}

fn decode_with(c: &Ctx, bytes: Vec<u8>, opts: &Options) -> Result<Pages> {
    let tool = c.registry.get("slides.decode.pptx").unwrap();
    let v = Value::Bytes(Blob::new(bytes, PPTX).named("deck.pptx"));
    let out = tool.run(c, vec![v], opts)?;
    Ok(out[0].as_pages()?.clone())
}

fn decode(size: (u64, u64)) -> (Pages, Arc<Warnings>) {
    let (c, w) = ctx();
    let pages = decode_with(&c, deck::build(size), &Options::empty()).unwrap();
    (pages, w)
}

fn wide() -> Pages {
    decode(deck::WIDE).0
}

/// Page index (0-based) of each slide in the default (hidden slide left out) output.
const TITLE: usize = 0;
const BULLETS: usize = 1;
const SHAPES: usize = 2;
const PICTURES: usize = 3;
const GROUPS: usize = 4;
const TABLE: usize = 5;
const CHART: usize = 6;
const LAST: usize = 7;

fn apply(t: &Transform, x: f32, y: f32) -> (f32, f32) {
    let [a, b, c, d, e, f] = t.0;
    (a * x + c * y + e, b * x + d * y + f)
}

fn flatten(items: &[VecItem], parent: Transform, opacity: f32, out: &mut Vec<Flat>) {
    for it in items {
        match it {
            VecItem::Group {
                items,
                transform,
                opacity: o,
                ..
            } => flatten(items, parent.then(*transform), opacity * o, out),
            VecItem::Path { transform, .. }
            | VecItem::Text { transform, .. }
            | VecItem::Image { transform, .. } => out.push(Flat {
                item: it.clone(),
                t: parent.then(*transform),
                opacity,
            }),
        }
    }
}

struct Flat {
    item: VecItem,
    t: Transform,
    opacity: f32,
}

fn items(p: &Pages, page: usize) -> Vec<Flat> {
    let mut out = Vec::new();
    flatten(
        &p.pages[page].content.items,
        Transform::IDENTITY,
        1.0,
        &mut out,
    );
    out
}

struct Txt {
    text: String,
    x: f32,
    y: f32,
    font: FontSpec,
    fill: Paint,
    t: Transform,
}

fn texts(p: &Pages, page: usize) -> Vec<Txt> {
    items(p, page)
        .into_iter()
        .filter_map(|f| match f.item {
            VecItem::Text {
                text,
                x,
                y,
                font,
                fill,
                ..
            } => {
                let (x, y) = apply(&f.t, x, y);
                Some(Txt {
                    text,
                    x,
                    y,
                    font,
                    fill,
                    t: f.t,
                })
            }
            _ => None,
        })
        .collect()
}

fn text(p: &Pages, page: usize, needle: &str) -> Txt {
    let all = texts(p, page);
    let names: Vec<String> = all.iter().map(|t| t.text.clone()).collect();
    all.into_iter()
        .find(|t| t.text.contains(needle))
        .unwrap_or_else(|| panic!("`{needle}` not on page {page}: {names:?}"))
}

fn joined(p: &Pages, page: usize) -> String {
    texts(p, page)
        .iter()
        .map(|t| t.text.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

fn bbox(segs: &[PathSeg], t: &Transform) -> [f32; 4] {
    let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    let mut add = |x: f32, y: f32| {
        let (x, y) = apply(t, x, y);
        b = [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)];
    };
    for s in segs {
        match *s {
            PathSeg::MoveTo(x, y) | PathSeg::LineTo(x, y) => add(x, y),
            PathSeg::QuadTo(x1, y1, x, y) => {
                add(x1, y1);
                add(x, y)
            }
            PathSeg::CubicTo(x1, y1, x2, y2, x, y) => {
                add(x1, y1);
                add(x2, y2);
                add(x, y)
            }
            PathSeg::Close => {}
        }
    }
    b
}

/// Filled paths with their page-space bounding box.
fn fills(p: &Pages, page: usize) -> Vec<([f32; 4], Paint, f32)> {
    items(p, page)
        .into_iter()
        .filter_map(|f| match &f.item {
            VecItem::Path {
                segs,
                fill: Some(paint),
                ..
            } => Some((bbox(segs, &f.t), paint.clone(), f.opacity)),
            _ => None,
        })
        .collect()
}

fn solid_rgb(p: &Paint) -> Option<[u8; 3]> {
    match p {
        Paint::Solid(c) => Some(rgb(c)),
        _ => None,
    }
}

fn rgb(c: &Color) -> [u8; 3] {
    let k = |v: f32| (v * 255.0).round() as u8;
    [k(c.r), k(c.g), k(c.b)]
}

fn hex(s: &str) -> [u8; 3] {
    let v = u32::from_str_radix(s, 16).unwrap();
    [(v >> 16) as u8, (v >> 8) as u8, v as u8]
}

fn near(a: f32, b: f32, tol: f32) -> bool {
    (a - b).abs() <= tol
}

fn close_rgb(a: [u8; 3], b: [u8; 3], tol: i32) -> bool {
    a.iter()
        .zip(b.iter())
        .all(|(x, y)| (*x as i32 - *y as i32).abs() <= tol)
}

/// Render one page at 72 dpi (one pixel per point).
fn render(p: &Pages, page: usize) -> Raster {
    let (c, _) = ctx();
    let opts = oxi_render::raster::RasterOptions {
        dpi: 72.0,
        ..Default::default()
    };
    oxi_render::raster::rasterize(&c, &p.pages[page].content, &opts).unwrap()
}

fn px(r: &Raster, x: f32, y: f32) -> [u8; 3] {
    let (x, y) = (x.round() as usize, y.round() as usize);
    let i = (y * r.width as usize + x) * 4;
    let d = &r.frames[0].data;
    [d[i], d[i + 1], d[i + 2]]
}

const EMU_PT: f32 = 12_700.0;

fn pt(emu: i64) -> f32 {
    emu as f32 / EMU_PT
}

fn run_lengths(r: &Raster, y: f32, x0: f32, x1: f32, want: [u8; 3]) -> usize {
    let mut runs = 0;
    let mut inside = false;
    let mut x = x0;
    while x < x1 {
        let hit = close_rgb(px(r, x, y), want, 40);
        if hit && !inside {
            runs += 1;
        }
        inside = hit;
        x += 1.0;
    }
    runs
}

fn with_part(name: &str, data: &[u8]) -> Vec<u8> {
    let mut e = deck::entries(deck::WIDE);
    for (n, d) in e.iter_mut() {
        if n == name {
            *d = data.to_vec();
        }
    }
    deck::zip(&e)
}

const RED: [u8; 3] = deck::QUAD[0];
const GREEN: [u8; 3] = deck::QUAD[1];
const BLUE: [u8; 3] = deck::QUAD[2];
const YELLOW: [u8; 3] = deck::QUAD[3];

// ------------------------------------------------------- slide size and order

#[test]
fn slide_sizes_follow_the_presentation() {
    for (size, w, h) in [
        (deck::WIDE, 960.0, 540.0),
        (deck::STANDARD, 720.0, 540.0),
        (deck::PORTRAIT, 612.0, 792.0),
    ] {
        let (p, _) = decode(size);
        assert_eq!(p.pages.len(), 8);
        for page in &p.pages {
            assert!(near(page.content.width, w, 0.01) && near(page.content.height, h, 0.01));
        }
        // Layout placeholders scale with the slide: the title stays on the page.
        let t = text(&p, BULLETS, "Agenda");
        assert!(t.x > 0.0 && t.x < w / 2.0 && t.y > 0.0 && t.y < h / 3.0);
    }
}

#[test]
fn hidden_slides_are_left_out_with_a_warning() {
    let (p, w) = decode(deck::WIDE);
    assert!(
        (0..p.pages.len()).all(|i| !joined(&p, i).contains("Hidden Slide")),
        "hidden slide drawn"
    );
    assert!(w.codes().iter().any(|c| c == "W-SLIDES-HIDDEN"));

    let (c, w) = ctx();
    let tool = c.registry.get("slides.decode.pptx").unwrap();
    let mut raw = serde_json::Map::new();
    raw.insert("hidden".into(), serde_json::Value::Bool(true));
    let opts = tool.options().resolve(&raw).unwrap();
    let p = decode_with(&c, deck::build(deck::WIDE), &opts).unwrap();
    assert_eq!(p.pages.len(), 9);
    assert!(joined(&p, 7).contains("Hidden Slide"));
    assert!(!w.codes().iter().any(|c| c == "W-SLIDES-HIDDEN"));
}

#[test]
fn speaker_notes_are_attached_not_drawn() {
    let p = wide();
    assert_eq!(
        p.pages[BULLETS].notes.as_deref(),
        Some("Speaker notes are not drawn on the slide.")
    );
    assert_eq!(p.pages[LAST].notes.as_deref(), Some("Last slide."));
    assert!(p.pages[TITLE].notes.is_none());
    for i in 0..p.pages.len() {
        assert!(!joined(&p, i).contains("Speaker notes"));
    }
}

// ------------------------------------------------ inheritance, theme, text

#[test]
fn placeholders_inherit_position_font_and_colour() {
    let p = wide();
    let title = text(&p, BULLETS, "Agenda and Highlights");
    // Master title style: +mj-lt (Cambria), 40 pt, tx2 (dk2 1F2A44).
    assert_eq!(title.font.family, "Cambria");
    assert!(near(title.font.size, 40.0, 0.01));
    assert_eq!(solid_rgb(&title.fill), Some(hex("1F2A44")));
    // Every content slide puts its title in the same place.
    for page in [SHAPES, PICTURES, GROUPS, TABLE, CHART] {
        let t = &texts(&p, page)[0];
        assert!(
            near(t.x, title.x, 0.01) && near(t.y, title.y, 0.01),
            "{}",
            t.text
        );
    }
    // The title layout's own centred title and subtitle in accent1 lumMod 75%.
    let ctr = text(&p, TITLE, "Quarterly Business Review");
    assert_eq!(ctr.font.family, "Cambria");
    assert!(
        ctr.x > 100.0 && ctr.x + 10.0 < 960.0 / 2.0,
        "centred: {}",
        ctr.x
    );
    let sub = text(&p, TITLE, "Finance");
    assert!(close_rgb(
        solid_rgb(&sub.fill).unwrap(),
        [0x22, 0x58, 0x89],
        1
    ));
    assert_eq!(sub.font.family, "Calibri");
}

#[test]
fn bullets_levels_and_numbering() {
    let p = wide();
    let t = texts(&p, BULLETS);
    let find = |s: &str| t.iter().position(|x| x.text == s).unwrap();
    // Level 1: "•" 24 pt; level 2: "–" 20 pt and further in.
    let l1 = find("Revenue grew 18% year over year");
    assert_eq!(t[l1 - 1].text, "•");
    assert!(near(t[l1].font.size, 24.0, 0.01));
    let l2 = find("Driven by enterprise renewals");
    assert_eq!(t[l2 - 1].text, "–");
    assert!(near(t[l2].font.size, 20.0, 0.01));
    assert!(t[l2].x > t[l1].x + 20.0);
    // Custom bullet: accent6, 150%.
    let c = find("Custom bullet colour and size");
    assert_eq!(solid_rgb(&t[c - 1].fill), Some(hex("7030A0")));
    assert!(near(t[c - 1].font.size, 36.0, 0.01));
    // Auto numbers 1. 2. 3. with a hanging indent.
    for (n, s) in [
        ("1.", "First numbered step"),
        ("2.", "Second numbered step"),
        ("3.", "Third numbered step"),
    ] {
        let i = t.iter().position(|x| x.text.starts_with(s)).unwrap();
        assert_eq!(t[i - 1].text, n);
        assert!(near(t[i].x - t[i - 1].x, 40.5, 0.01), "marL 0.5625 in");
    }
    // spcBef 18 pt before step 1 widens the gap to it.
    let gap = |a: usize, b: usize| t[b].y - t[a].y;
    assert!(
        gap(c, find("First numbered step"))
            > gap(find("First numbered step"), find("Second numbered step"))
    );
    // The third step wraps inside the frame at 150% line spacing.
    let last = t.iter().find(|x| x.text == "line of the frame").unwrap();
    let third = t.iter().find(|x| x.text.starts_with("Third")).unwrap();
    assert!(near(last.x, third.x, 0.01));
    assert!(last.y - third.y > 24.0 * 1.5 * 1.1);
}

#[test]
fn run_colours_apply_lum_mod_and_bold() {
    let p = wide();
    let t = text(&p, BULLETS, "4.1%");
    // accent2 C55A11 at 75% luminance.
    assert_eq!(solid_rgb(&t.fill), Some([148, 68, 13]));
    assert_eq!(t.font.weight, 700);
    // Same line as the run before it.
    let before = text(&p, BULLETS, "Churn fell to");
    assert!(near(before.y, t.y, 0.01) && t.x > before.x);
}

#[test]
fn autofit_scales_fonts() {
    let p = wide();
    let t = text(&p, LAST, "Autofit paragraph 9");
    // 18 pt at fontScale 62.5%.
    assert!(near(t.font.size, 11.25, 0.01));
    // Nine lines fit in the 3 in box.
    assert!(t.y < pt(457_200 + 2_743_200));
}

#[test]
fn text_frames_honour_anchor_insets_wrap_and_vertical() {
    let p = wide();
    // anchor=b with bIns=0: the baseline sits near the bottom edge.
    let bottom = text(&p, SHAPES, "Anchored bottom");
    let box_bottom = pt(3_383_280 + 1_097_280);
    assert!(
        bottom.y < box_bottom && bottom.y > box_bottom - 8.0,
        "{}",
        bottom.y
    );
    assert!(near(bottom.x, pt(3_474_720), 0.01), "lIns=0");
    // wrap=none keeps one line even though the box is narrower.
    let nowrap = text(&p, SHAPES, "does not wrap");
    assert_eq!(nowrap.text, "A text box that does not wrap at all");
    // Insets: half inch left, quarter inch top.
    let inset = text(&p, SHAPES, "Half-inch left inset");
    assert!(near(inset.x, pt(6_400_800 + 365_760), 0.01));
    assert!(inset.y > pt(3_383_280 + 548_640 + 182_880));
    // vert270: the text runs upward.
    let v = text(&p, SHAPES, "Vertical label");
    let [a, b, c, d, ..] = v.t.0;
    assert!(near(a, 0.0, 1e-3) && near(b, -1.0, 1e-3), "{:?}", v.t);
    assert!(near(c, 1.0, 1e-3) && near(d, 0.0, 1e-3));
    let (bx, by) = (pt(5_577_840), pt(3_383_280));
    assert!(v.x > bx && v.x < bx + pt(548_640));
    assert!(v.y > by && v.y < by + pt(2_011_680));
}

// ------------------------------------------------------------------ shapes

#[test]
fn shapes_fills_and_gradients() {
    let p = wide();
    let f = fills(&p, SHAPES);
    let at = |x: f32, y: f32| {
        f.iter()
            .find(|(b, ..)| near(b[0], x, 0.05) && near(b[1], y, 0.05))
            .unwrap_or_else(|| panic!("no fill at {x},{y}"))
    };
    let solid = at(36.0, 144.0);
    assert_eq!(solid_rgb(&solid.1), Some(hex("2E75B6")));
    assert!(near(solid.0[2], 180.0, 0.05) && near(solid.0[3], 230.4, 0.05));
    let linear = at(201.6, 144.0);
    match &linear.1 {
        Paint::Linear { from, to, stops } => {
            assert!(
                to.0 > from.0 && near(to.1, from.1, 0.5),
                "ang=0 runs left to right"
            );
            assert_eq!(rgb(&stops[0].1), hex("2E75B6"));
            assert_eq!(rgb(&stops.last().unwrap().1), hex("C55A11"));
        }
        other => panic!("{other:?}"),
    }
    // Path gradient: concentric rings from accent5 outside to white inside.
    let rings: Vec<_> = f
        .iter()
        .filter(|(b, ..)| b[0] >= 367.0 && b[2] <= 511.3 && b[1] >= 143.9 && b[3] <= 230.5)
        .collect();
    assert!(rings.len() >= 16, "{} rings", rings.len());
    assert_eq!(solid_rgb(&rings[0].1), Some(hex("548235")));
    let inner = solid_rgb(&rings.last().unwrap().1).unwrap();
    assert!(inner.iter().all(|&v| v > 235), "{inner:?}");
    // Shadowed arrow and custom triangle still draw.
    assert_eq!(solid_rgb(&at(532.8, 144.0).1), Some(hex("7F7F7F")));
    assert_eq!(solid_rgb(&at(698.4, 144.0).1), Some(hex("BF9000")));
}

#[test]
fn line_ends_draw_arrowheads() {
    let p = wide();
    let f = fills(&p, SHAPES);
    let head = |colour: &str, x: f32, y: f32| {
        f.iter().any(|(b, c, _)| {
            solid_rgb(c) == Some(hex(colour))
                && b[0] - 0.5 <= x
                && x <= b[2] + 0.5
                && b[1] - 0.5 <= y
                && y <= b[3] + 0.5
                && b[2] - b[0] < 20.0
        })
    };
    // Triangle tail at the right end of the accent2 line.
    assert!(head("C55A11", 252.0, 288.0));
    // Oval head and large stealth tail on the dashed connector.
    let y = pt(3_383_280 + 640_080);
    assert!(head("7030A0", 36.0, y));
    assert!(head("7030A0", 252.0, y + pt(365_760)));
    // The dashed connector keeps its dash.
    let dashed = items(&p, SHAPES)
        .into_iter()
        .any(|f| matches!(&f.item, VecItem::Path { stroke: Some(s), .. } if !s.dash.is_empty()));
    assert!(dashed);
}

#[test]
fn groups_map_child_coordinates() {
    let p = wide();
    let f = fills(&p, GROUPS);
    // Skip the master's full-width footer band.
    let find = |c: &str| {
        f.iter()
            .find(|x| solid_rgb(&x.1) == Some(hex(c)) && x.0[2] - x.0[0] < 900.0)
            .unwrap()
            .0
    };
    // Outer group: off (1000000, 2000000), ext 2x its child extent.
    let a = find("2E75B6");
    let want = [pt(1_000_000), pt(2_000_000), pt(3_000_000), pt(4_000_000)];
    for (g, w) in a.iter().zip(want) {
        assert!(near(*g, w, 0.05), "{a:?} vs {want:?}");
    }
    let b = find("C55A11");
    assert!(near(b[0], pt(3_000_000), 0.05) && near(b[2], pt(5_000_000), 0.05));
    // Nested group: (0, 1000000) ext 2000000x500000 inside the outer child space.
    let n = find("548235");
    let want = [pt(1_000_000), pt(4_000_000), pt(5_000_000), pt(5_000_000)];
    for (g, w) in n.iter().zip(want) {
        assert!(near(*g, w, 0.05), "{n:?} vs {want:?}");
    }
    let nested = text(&p, GROUPS, "Nested");
    assert!(nested.x > n[0] && nested.x < n[2] && nested.y > n[1] && nested.y < n[3]);
}

// ------------------------------------------------------------------- table

#[test]
fn table_style_and_merged_cells() {
    let p = wide();
    let t = texts(&p, TABLE);
    for h in ["Region", "Q1", "Q2", "Q3"] {
        let c = t.iter().find(|x| x.text == h).unwrap();
        assert_eq!(solid_rgb(&c.fill), Some([255, 255, 255]), "{h}");
        assert_eq!(c.font.weight, 700, "{h}");
    }
    let f = fills(&p, TABLE);
    let cell = |x: f32, y: f32| {
        f.iter()
            .find(|(b, ..)| near(b[0], x, 0.05) && near(b[1], y, 0.05))
            .unwrap()
    };
    let head = cell(66.0, 144.0);
    assert_eq!(solid_rgb(&head.1), Some(hex("2E75B6")));
    // rowSpan=2: one fill over two rows.
    let north = cell(66.0, 180.0);
    assert!(near(north.0[3], 252.0, 0.05), "{:?}", north.0);
    // gridSpan=2: one fill over two columns.
    let merged = cell(282.0, 216.0);
    assert!(near(merged.0[2], 570.0, 0.05), "{:?}", merged.0);
    // Banded rows differ.
    assert_ne!(solid_rgb(&merged.1), solid_rgb(&north.1));
    // The spanning label is centred vertically over both rows.
    let n = t.iter().find(|x| x.text == "North").unwrap();
    assert!(n.y > 210.0 && n.y < 235.0, "{}", n.y);
}

// ------------------------------------------------------------------- chart

#[test]
fn chart_draws_from_the_cached_values() {
    let p = wide();
    let all = joined(&p, CHART);
    for s in [
        "Revenue by Region",
        "2025",
        "2026",
        "North",
        "South",
        "West",
        "0",
        "60",
    ] {
        assert!(all.contains(s), "{s} missing from {all}");
    }
    let bars: Vec<[f32; 4]> = fills(&p, CHART)
        .into_iter()
        .filter(|(b, ..)| b[3] - b[1] > 40.0 && b[2] - b[0] < 100.0)
        .map(|x| x.0)
        .collect();
    assert_eq!(bars.len(), 6, "{bars:?}");
    let h: Vec<f32> = bars.iter().map(|b| b[3] - b[1]).collect();
    // Heights proportional to 42, 51 / 28, 33 / 35, 30, on one baseline.
    let unit = h[0] / 42.0;
    for (got, v) in h.iter().zip([42.0, 51.0, 28.0, 33.0, 35.0, 30.0]) {
        assert!(near(*got, v * unit, 0.05), "{h:?}");
    }
    assert!(bars.iter().all(|b| near(b[3], bars[0][3], 0.01)));
    assert!(!fills(&p, CHART).is_empty());
}

#[test]
fn unsupported_chart_kinds_become_a_titled_placeholder() {
    let e = deck::entries(deck::WIDE);
    let xml = &e.iter().find(|x| x.0 == "ppt/charts/chart1.xml").unwrap().1;
    let surface = String::from_utf8(xml.clone())
        .unwrap()
        .replace("barChart>", "surfaceChart>")
        .replace("<c:barChart", "<c:surfaceChart");
    let (c, w) = ctx();
    let p = decode_with(
        &c,
        with_part("ppt/charts/chart1.xml", surface.as_bytes()),
        &Options::empty(),
    )
    .unwrap();
    assert!(joined(&p, CHART).contains("Chart: Revenue by Region"));
    assert!(w.codes().iter().any(|c| c == "W-SLIDES-CHART"));
}

#[test]
fn hostile_chart_parts_cost_the_chart_not_the_deck() {
    let e = deck::entries(deck::WIDE);
    let xml = String::from_utf8(
        e.iter()
            .find(|x| x.0 == "ppt/charts/chart1.xml")
            .unwrap()
            .1
            .clone(),
    )
    .unwrap();
    let nan = xml
        .replace("<c:v>42</c:v>", "<c:v>NaN</c:v>")
        .replace("<c:v>51</c:v>", "<c:v>1e309</c:v>")
        .replace("<c:v>28</c:v>", "<c:v>-1e38</c:v>");
    for part in [
        b"<c:chartSpace><c:chart><c:plotArea>".to_vec(),
        b"\xff\xfe not xml at all".to_vec(),
        Vec::new(),
        nan.into_bytes(),
    ] {
        let (c, _) = ctx();
        let p = decode_with(
            &c,
            with_part("ppt/charts/chart1.xml", &part),
            &Options::empty(),
        )
        .unwrap();
        assert_eq!(p.pages.len(), 8);
        assert!(joined(&p, CHART).contains("Chart"));
        // Whatever was drawn renders.
        render(&p, CHART);
    }
}

// --------------------------------------------------------- rendered pixels

#[test]
fn pictures_crop_rotate_and_flip() {
    let p = wide();
    let r = render(&p, PICTURES);
    // Plain picture at (36, 144), 144 x 108.
    assert!(close_rgb(px(&r, 72.0, 171.0), RED, 12));
    assert!(close_rgb(px(&r, 144.0, 225.0), YELLOW, 12));
    // srcRect l=50%: only the right half (green over yellow).
    assert!(close_rgb(px(&r, 237.6, 171.0), GREEN, 12));
    assert!(close_rgb(px(&r, 237.6, 225.0), YELLOW, 12));
    // rot=90: the top-left quadrant turns to the top right.
    let (cx, cy) = (pt(3_840_480) + 72.0, 144.0 + 54.0);
    assert!(close_rgb(px(&r, cx + 27.0, cy - 36.0), RED, 12));
    assert!(close_rgb(px(&r, cx - 27.0, cy + 36.0), YELLOW, 12));
    // flipH: green on the left.
    let fx = pt(6_217_920);
    assert!(close_rgb(px(&r, fx + 36.0, 171.0), GREEN, 12));
    assert!(close_rgb(px(&r, fx + 108.0, 171.0), RED, 12));
}

#[test]
fn picture_fills_clip_and_tile() {
    let p = wide();
    let r = render(&p, PICTURES);
    // Stretched into an ellipse: the corners stay white, the inside shows the picture.
    let (x, y) = (36.0, pt(3_749_040));
    assert!(close_rgb(px(&r, x + 3.0, y + 3.0), [255, 255, 255], 6));
    assert!(close_rgb(px(&r, x + 210.0, y + 104.0), [255, 255, 255], 6));
    assert!(close_rgb(px(&r, x + 54.0, y + 27.0), RED, 12));
    assert!(close_rgb(px(&r, x + 162.0, y + 81.0), YELLOW, 12));
    // Tiled at 50%: red repeats across the row.
    let tx = 288.0;
    let n = run_lengths(&r, y + 4.0, tx + 2.0, tx + 214.0, RED);
    assert!(n >= 3, "red appears {n} time(s) in the tiled row");
}

#[test]
fn backgrounds_come_from_master_and_layout() {
    let p = wide();
    // Master footer band in accent1 on every slide that shows master shapes.
    for page in [TITLE, BULLETS, CHART] {
        let r = render(&p, page);
        assert!(
            close_rgb(px(&r, 480.0, 535.0), hex("2E75B6"), 3),
            "page {page}"
        );
    }
    // Title layout: gradient from accent1 tint at the top to white at the bottom.
    let r = render(&p, TITLE);
    let top = px(&r, 480.0, 2.0);
    let bottom = px(&r, 480.0, 520.0);
    assert!(top[2] > top[0] && top != [255, 255, 255], "{top:?}");
    assert!(bottom.iter().all(|&v| v > 245), "{bottom:?}");
    // Picture layout: picture at alphaModFix 35%, no master band.
    let bg = items(&p, LAST)
        .into_iter()
        .find(|f| matches!(f.item, VecItem::Image { .. }))
        .unwrap();
    assert!(near(bg.opacity, 0.35, 0.001));
    let r = render(&p, LAST);
    let blend = |c: [u8; 3]| c.map(|v| (v as f32 * 0.35 + 255.0 * 0.65).round() as u8);
    assert!(close_rgb(px(&r, 240.0, 470.0), blend(BLUE), 10));
    assert!(close_rgb(px(&r, 720.0, 470.0), blend(YELLOW), 10));
}

#[test]
fn chart_and_table_colours_reach_the_png() {
    let p = wide();
    let r = render(&p, CHART);
    assert!(close_rgb(px(&r, 151.0, 330.0), hex("2E75B6"), 3));
    assert!(close_rgb(px(&r, 213.0, 330.0), hex("C55A11"), 3));
    let r = render(&p, TABLE);
    assert!(close_rgb(px(&r, 70.0, 148.0), hex("2E75B6"), 3));
}

// --------------------------------------------------------------------- PDF

#[test]
fn pdf_carries_the_text_and_is_deterministic() {
    let (c, _) = ctx();
    let p = decode_with(&c, deck::build(deck::WIDE), &Options::empty()).unwrap();
    let a = oxi_render::pdf::encode(&c, &p).unwrap();
    let p2 = decode_with(&c, deck::build(deck::WIDE), &Options::empty()).unwrap();
    assert_eq!(p, p2, "decoding is repeatable");
    let b = oxi_render::pdf::encode(&c, &p2).unwrap();
    assert!(a == b, "PDF bytes differ between runs");
    let doc = lopdf::Document::load_mem(&a).unwrap();
    assert_eq!(doc.get_pages().len(), 8);
    let page = |n: u32| doc.extract_text(&[n]).unwrap_or_default();
    let norm = |s: String| s.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(norm(page(1)).contains("Quarterly Business Review"));
    assert!(norm(page(2)).contains("Churn fell to"));
    assert!(norm(page(6)).contains("Merged across two columns"));
    assert!(norm(page(7)).contains("Revenue by Region"));
    for n in 1..=8 {
        assert!(!page(n).contains("Hidden Slide"));
    }
}

// --------------------------------------------------------------------- dump

#[test]
#[ignore]
fn dump() {
    let p = wide();
    for page in 0..p.pages.len() {
        println!("--- page {page}");
        for t in texts(&p, page) {
            println!(
                "T {:?} at ({:.2},{:.2}) {} {} {} {:?}",
                t.text,
                t.x,
                t.y,
                t.font.family,
                t.font.size,
                t.font.weight,
                solid_rgb(&t.fill)
            );
        }
        for (b, paint, o) in fills(&p, page) {
            println!(
                "P [{:.2},{:.2},{:.2},{:.2}] {:?} {o}",
                b[0],
                b[1],
                b[2],
                b[3],
                solid_rgb(&paint).map(|c| format!("{:02X}{:02X}{:02X}", c[0], c[1], c[2]))
            );
        }
    }
}

/// Save the decks for visual checks: `OXI_DECK_DIR=dir cargo test -p oxi-slides
/// --test fidelity write_decks -- --ignored`.
#[test]
#[ignore]
fn write_decks() {
    let Ok(dir) = std::env::var("OXI_DECK_DIR") else {
        return;
    };
    for (name, size) in [
        ("deck-16x9.pptx", deck::WIDE),
        ("deck-4x3.pptx", deck::STANDARD),
        ("deck-portrait.pptx", deck::PORTRAIT),
    ] {
        std::fs::write(format!("{dir}/{name}"), deck::build(size)).unwrap();
    }
}
