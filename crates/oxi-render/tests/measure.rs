//! `text::Measurer` measures with the faces the renderers draw with (fallback
//! included), and `raster::clip_raster` cuts pictures to an outline.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, missing_docs)]
#![cfg(not(feature = "external-fonts"))]

use oxi_core::ir::{FontSpec, PathSeg, PixelFormat, Raster};
use oxi_core::{Ctx, Event, Registry, Reporter};
use oxi_render::fonts::FontDb;
use oxi_render::raster::clip_raster;
use oxi_render::text::{self, Measurer};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Events(Mutex<Vec<String>>);

impl Reporter for Events {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, .. } = event {
            self.0.lock().unwrap().push(code);
        }
    }
}

fn ctx() -> (Ctx, Arc<Events>) {
    let mut ctx = Ctx::new(Arc::new(Registry::new()));
    let events = Arc::new(Events::default());
    ctx.reporter = events.clone();
    (ctx, events)
}

fn spec(family: &str, size: f32) -> FontSpec {
    FontSpec {
        family: family.into(),
        size,
        ..FontSpec::default()
    }
}

#[test]
fn latin_widths_match_the_plain_measure() {
    let (c, _) = ctx();
    let m = Measurer::new(&c);
    let f = spec("Calibri", 18.0);
    let t = "Quarterly Business Review";
    assert!((m.measure(t, &f) - text::measure(t, &f)).abs() < 1e-3);
    assert!((m.line_height(&f) - text::line_height(&f)).abs() < 1e-3);
    // Cached and repeatable.
    assert_eq!(m.measure(t, &f), m.measure(t, &f));
}

#[test]
fn missing_glyphs_are_measured_in_the_fallback_face() {
    let (c, ev) = ctx();
    let m = Measurer::new(&c);
    let f = spec("Carlito", 24.0);
    let hebrew = "שלום עולם";
    // Carlito has no Hebrew; the renderer draws it with Liberation Sans.
    let db = FontDb::for_ctx(&c);
    let lib = db.resolve(&spec("Liberation Sans", 24.0)).unwrap().face;
    let expected = text::measure_with(&lib, hebrew, 24.0);
    let got = m.measure(hebrew, &f);
    assert!((got - expected).abs() < 0.5, "{got} vs {expected}");
    assert!(
        (got - text::measure(hebrew, &f)).abs() > 1.0,
        "fallback width equals the .notdef width"
    );
    // Wrapping uses the same widths.
    let lines = m.wrap(&format!("{hebrew} {hebrew} {hebrew}"), &f, expected * 1.5);
    assert_eq!(lines.len(), 3);
    assert!(lines.iter().all(|l| l.width <= expected * 1.5 + 0.5));
    // Measuring never warns; the renderer reports what it draws.
    assert!(ev.0.lock().unwrap().is_empty());
}

#[test]
fn scripts_without_any_font_measure_quietly() {
    let (c, ev) = ctx();
    let m = Measurer::new(&c);
    let f = spec("Carlito", 12.0);
    let w = m.measure("ሰላም ለዓለም", &f);
    assert!(w.is_finite() && w >= 0.0);
    assert!(ev.0.lock().unwrap().is_empty());
}

#[test]
fn hostile_sizes_and_text_do_not_panic() {
    let (c, _) = ctx();
    let m = Measurer::new(&c);
    for size in [f32::NAN, f32::INFINITY, -5.0, 0.0, 1.0e9] {
        let f = spec("Calibri", size);
        let w = m.measure("abc \u{0}\u{FFFF}\u{202E}", &f);
        assert!(w.is_finite(), "{size}: {w}");
        assert!(m.line_height(&f).is_finite());
        let _ = m.wrap("a b c", &f, f32::NAN);
    }
    assert_eq!(m.measure("", &spec("Calibri", 12.0)), 0.0);
}

fn square(w: u32, h: u32, rgb: [u8; 3]) -> Raster {
    let mut data = Vec::new();
    for _ in 0..w * h {
        data.extend_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
    }
    Raster::still(w, h, PixelFormat::Rgba8, data)
}

fn ellipse(w: f32, h: f32) -> Vec<PathSeg> {
    let k = 0.552_284_8;
    let (rx, ry, cx, cy) = (w / 2.0, h / 2.0, w / 2.0, h / 2.0);
    vec![
        PathSeg::MoveTo(cx + rx, cy),
        PathSeg::CubicTo(cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry),
        PathSeg::CubicTo(cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy),
        PathSeg::CubicTo(cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry),
        PathSeg::CubicTo(cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy),
        PathSeg::Close,
    ]
}

#[test]
fn clip_raster_cuts_to_the_outline() {
    let (c, _) = ctx();
    let r = square(40, 20, [200, 10, 10]);
    let out = clip_raster(&c, &r, [0.0; 4], &ellipse(100.0, 50.0), 100.0, 50.0).unwrap();
    assert_eq!(out.format, PixelFormat::Rgba8);
    // At least three pixels per point.
    assert_eq!((out.width, out.height), (300, 150));
    let px = |x: u32, y: u32| {
        let i = ((y * out.width + x) * 4) as usize;
        out.frames[0].data[i..i + 4].to_vec()
    };
    assert_eq!(px(150, 75), vec![200, 10, 10, 255]);
    assert_eq!(px(1, 1)[3], 0, "corner outside the ellipse is transparent");
}

#[test]
fn clip_raster_crops_first() {
    let (c, _) = ctx();
    // Left half red, right half blue; crop off the left half.
    let mut data = Vec::new();
    for _y in 0..10 {
        for x in 0..20 {
            data.extend_from_slice(if x < 10 {
                &[255, 0, 0, 255]
            } else {
                &[0, 0, 255, 255]
            });
        }
    }
    let r = Raster::still(20, 10, PixelFormat::Rgba8, data);
    let rect = vec![
        PathSeg::MoveTo(0.0, 0.0),
        PathSeg::LineTo(10.0, 0.0),
        PathSeg::LineTo(10.0, 10.0),
        PathSeg::LineTo(0.0, 10.0),
        PathSeg::Close,
    ];
    let out = clip_raster(&c, &r, [0.5, 0.0, 0.0, 0.0], &rect, 10.0, 10.0).unwrap();
    let mid = ((out.height / 2 * out.width + out.width / 2) * 4) as usize;
    assert_eq!(&out.frames[0].data[mid..mid + 3], &[0, 0, 255]);
}

#[test]
fn clip_raster_rejects_bad_input() {
    let (c, _) = ctx();
    let r = square(4, 4, [0, 0, 0]);
    let e = ellipse(10.0, 10.0);
    assert!(clip_raster(&c, &r, [0.0; 4], &e, 0.0, 10.0).is_none());
    assert!(clip_raster(&c, &r, [0.0; 4], &e, f32::NAN, 10.0).is_none());
    assert!(clip_raster(&c, &r, [0.6, 0.0, 0.6, 0.0], &e, 10.0, 10.0).is_none());
    assert!(clip_raster(&c, &r, [0.0; 4], &[], 10.0, 10.0).is_none());
    // Frame data shorter than the declared size.
    let bad = Raster::still(100, 100, PixelFormat::Rgba8, vec![0; 16]);
    assert!(clip_raster(&c, &bad, [0.0; 4], &e, 10.0, 10.0).is_none());
    // Within the pixel limit.
    let mut small = Ctx::new(Arc::new(Registry::new()));
    small.limits.max_pixels = 100;
    assert!(clip_raster(&small, &r, [0.0; 4], &e, 100.0, 100.0).is_none());
}
