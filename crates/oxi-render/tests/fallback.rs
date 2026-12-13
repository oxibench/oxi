//! Font fallback on the `Pages` path (PDF, SVG and images): characters the
//! requested font lacks are drawn by another bundled face or by a system
//! font, right-to-left runs are shaped and ordered by the bidi algorithm,
//! missing scripts warn once, and Latin output never changes.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, missing_docs)]
#![cfg(not(feature = "external-fonts"))]

use oxi_core::ir::{Color, FontSpec, Meta, Page, Pages, Paint, Transform, VecItem, Vector};
use oxi_core::{Ctx, Event, Registry, Reporter};
use oxi_render::fonts::fallback::{self, SystemFonts};
use oxi_render::fonts::{Fallback, FontDb, SYSTEM_FONTS_MARKER};
use oxi_render::raster::{RasterOptions, rasterize};
use oxi_render::{pdf, svg, text};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Events(Mutex<Vec<(String, String)>>);

impl Reporter for Events {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, message, .. } = event {
            self.0.lock().unwrap().push((code, message));
        }
    }
}

impl Events {
    fn with_code(&self, code: &str) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|(c, _)| c == code)
            .map(|(_, m)| m.clone())
            .collect()
    }
    fn all(&self) -> Vec<(String, String)> {
        self.0.lock().unwrap().clone()
    }
}

fn ctx(font_dirs: Vec<PathBuf>) -> (Ctx, Arc<Events>) {
    let mut reg = Registry::new();
    oxi_render::register(&mut reg);
    let mut ctx = Ctx::new(Arc::new(reg));
    let events = Arc::new(Events::default());
    ctx.reporter = events.clone();
    ctx.deterministic = true;
    ctx.font_dirs = font_dirs;
    (ctx, events)
}

/// `[marker, dirs...]`: the font directory list a shell passes.
fn with_system(dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from(SYSTEM_FONTS_MARKER)];
    v.extend(dirs.iter().cloned());
    v
}

fn temp_dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("oxi-render-fb-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn spec(family: &str) -> FontSpec {
    FontSpec {
        family: family.into(),
        size: 24.0,
        weight: 400,
        italic: false,
    }
}

fn text_item(s: &str, family: &str, y: f32) -> VecItem {
    VecItem::Text {
        text: s.into(),
        x: 20.0,
        y,
        font: spec(family),
        fill: Paint::Solid(Color::rgba8(0, 0, 0, 255)),
        transform: Transform::IDENTITY,
    }
}

fn vector(items: Vec<VecItem>) -> Vector {
    Vector {
        width: 400.0,
        height: 300.0,
        items,
    }
}

fn pages(items: Vec<VecItem>) -> Pages {
    Pages {
        pages: vec![Page {
            content: vector(items),
            notes: None,
        }],
        meta: Meta::default(),
    }
}

fn base_fonts(pdf: &[u8]) -> Vec<String> {
    let d = lopdf::Document::load_mem(pdf).unwrap();
    d.objects
        .values()
        .filter_map(|o| o.as_dict().ok())
        .filter_map(|dict| {
            let n = dict.get(b"BaseFont").ok()?.as_name().ok()?;
            Some(String::from_utf8_lossy(n).into_owned())
        })
        .collect()
}

fn latin_items() -> Vec<VecItem> {
    vec![
        text_item("Hello, world! Ünïcödé “quotes” — 1234", "Calibri", 40.0),
        text_item(
            "Tabs\tand\u{00a0}spaces, Ελληνικά, Кириллица",
            "Times New Roman",
            80.0,
        ),
        text_item("Monospace {code}", "Courier New", 120.0),
    ]
}

#[test]
fn marker_matches_the_shells() {
    assert_eq!(
        SYSTEM_FONTS_MARKER,
        oxi_io::system_fonts::SYSTEM_FONTS_MARKER
    );
}

#[test]
fn latin_output_is_identical_with_system_fonts() {
    // A directory list no other test uses, so the cache entry is ours.
    let unique = temp_dir("latin");
    let mut sys = vec![unique.clone()];
    sys.extend(oxi_io::system_fonts::system_font_dirs());
    let (plain, plain_ev) = ctx(Vec::new());
    let (with, with_ev) = ctx(with_system(&sys));

    let p = pages(latin_items());
    assert_eq!(
        pdf::encode(&plain, &p).unwrap(),
        pdf::encode(&with, &p).unwrap()
    );
    let v = vector(latin_items());
    assert_eq!(
        svg::encode(&plain, &v).unwrap(),
        svg::encode(&with, &v).unwrap()
    );
    let opts = RasterOptions::default();
    assert_eq!(
        rasterize(&plain, &v, &opts).unwrap(),
        rasterize(&with, &v, &opts).unwrap()
    );
    assert_eq!(plain_ev.all(), with_ev.all());
    // Latin text never lists, let alone parses, the system font directories.
    let system = SystemFonts::get(&sys).unwrap();
    assert!(
        !system.is_indexed(),
        "system fonts were scanned for Latin text"
    );
    let _ = std::fs::remove_dir_all(&unique);
}

#[test]
fn bundled_face_draws_hebrew_missing_from_carlito() {
    let (c, ev) = ctx(Vec::new());
    let db = FontDb::for_ctx(&c);
    let primary = db.resolve(&spec("Carlito")).unwrap().face;
    let t = "Shalom שלום!";
    let segs = Fallback::new(db.clone())
        .segments(&c, &primary, t, 400, false)
        .expect("Carlito has no Hebrew");
    let hebrew = t.find('ש').unwrap();
    let (range, face) = segs.iter().find(|(r, _)| r.contains(&hebrew)).unwrap();
    assert_eq!(face.family, "Liberation Sans");
    assert!(t[range.clone()].starts_with("שלום"));
    assert_eq!(segs[0].1.family, "Carlito");

    // Shaped right to left: the first glyph drawn is the last letter.
    let pieces = text::shape_pieces(t, &segs, 24.0);
    let heb = pieces.iter().find(|p| p.range.start == hebrew).unwrap();
    let first = heb.run.glyphs.first().unwrap().text_range.start;
    let last = heb.run.glyphs.last().unwrap().text_range.start;
    assert!(first > last, "Hebrew glyphs are not in visual order");
    assert_eq!(heb.run.missing, 0);
    assert!(pieces.windows(2).all(|w| w[1].x >= w[0].x));

    let out = pdf::encode(&c, &pages(vec![text_item(t, "Carlito", 40.0)])).unwrap();
    let fonts = base_fonts(&out).join(" ");
    assert!(
        fonts.contains("Carlito") && fonts.contains("Liberation"),
        "{fonts}"
    );
    assert!(ev.with_code(fallback::W_MISSING_GLYPHS).is_empty());
}

#[test]
fn right_to_left_runs_are_reordered() {
    let (c, _) = ctx(Vec::new());
    let db = FontDb::for_ctx(&c);
    let sans = db.resolve(&spec("Liberation Sans")).unwrap().face;
    let serif = db.resolve(&spec("Liberation Serif")).unwrap().face;
    // Two Hebrew words in two faces: the second word is drawn first.
    let t = "אב גד";
    let segs = vec![(0..5, sans.clone()), (5..9, serif.clone())];
    let pieces = text::shape_pieces(t, &segs, 20.0);
    assert_eq!(pieces.len(), 2);
    assert_eq!(pieces[0].face.family, "Liberation Serif");
    assert_eq!(pieces[0].range, 5..9);
    assert_eq!(pieces[0].x, 0.0);
    assert!((pieces[1].x - pieces[0].run.width).abs() < 1e-3);
    // Left-to-right text keeps logical order.
    let t = "ab cd";
    let segs = vec![(0..3, sans), (3..5, serif)];
    let pieces = text::shape_pieces(t, &segs, 20.0);
    assert_eq!(pieces[0].range, 0..3);
    assert_eq!(pieces[1].range, 3..5);
}

#[test]
fn missing_scripts_warn_once_each() {
    let (c, ev) = ctx(Vec::new());
    let p = pages(vec![
        text_item("สวัสดี", "Arial", 40.0),
        text_item("ขอบคุณ", "Arial", 80.0),
        text_item("नमस्ते", "Arial", 120.0),
    ]);
    pdf::encode(&c, &p).unwrap();
    let msgs = ev.with_code(fallback::W_MISSING_GLYPHS);
    assert_eq!(msgs.len(), 2, "{msgs:?}");
    assert!(msgs[0].contains("Thai text has no font"), "{msgs:?}");
    assert!(msgs[1].contains("Devanagari"), "{msgs:?}");
    // The same for SVG and images.
    let (c, ev) = ctx(Vec::new());
    svg::encode(&c, &vector(vec![text_item("สวัสดี", "Arial", 40.0)])).unwrap();
    assert_eq!(ev.with_code(fallback::W_MISSING_GLYPHS).len(), 1);
    let (c, ev) = ctx(Vec::new());
    let v = vector(vec![text_item("สวัสดี", "Arial", 40.0)]);
    rasterize(&c, &v, &RasterOptions::default()).unwrap();
    assert_eq!(ev.with_code(fallback::W_MISSING_GLYPHS).len(), 1);
}

#[test]
fn broken_font_files_are_skipped_with_a_warning() {
    let d = temp_dir("broken");
    std::fs::write(d.join("garbage.ttf"), b"<!DOCTYPE html><p>not a font</p>").unwrap();
    let real = oxi_render::fonts::bundled()[0].data;
    std::fs::write(d.join("truncated.ttf"), &real[..2000]).unwrap();
    std::fs::write(d.join("bad.ttc"), b"ttcf\0\x01\0\0\x7f\xff\xff\xff").unwrap();

    // As a --font-dir directory.
    let (c, ev) = ctx(vec![d.clone()]);
    pdf::encode(&c, &pages(latin_items())).unwrap();
    let msgs = ev.with_code(fallback::W_UNREADABLE);
    assert_eq!(msgs.len(), 1, "{:?}", ev.all());
    assert!(msgs[0].contains("garbage.ttf"));

    // As a system font directory, scanned only for text that needs it.
    let (c, ev) = ctx(with_system(std::slice::from_ref(&d)));
    let p = pages(vec![text_item("Thai สวัสดี", "Arial", 40.0)]);
    pdf::encode(&c, &p).unwrap();
    assert_eq!(
        ev.with_code(fallback::W_UNREADABLE).len(),
        1,
        "{:?}",
        ev.all()
    );
    assert_eq!(ev.with_code(fallback::W_MISSING_GLYPHS).len(), 1);
    let _ = std::fs::remove_dir_all(&d);
}

/// macOS only, and only when the system has the fonts: Arabic and Chinese
/// come from system fonts, Arabic letters join and run right to left, and the
/// PDF embeds the chosen faces.
#[test]
fn system_fonts_draw_arabic_and_cjk() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let sys = oxi_io::system_fonts::system_font_dirs();
    let (c, ev) = ctx(with_system(&sys));
    let db = FontDb::for_ctx(&c);
    let primary = db.resolve(&spec("Arial")).unwrap().face;
    let mut fb = Fallback::new(db.clone());
    let arabic = "مرحبا";
    let segs = fb.segments(&c, &primary, arabic, 400, false).unwrap();
    if !ev.with_code(fallback::W_MISSING_GLYPHS).is_empty() {
        eprintln!("skipped: no Arabic system font");
        return;
    }
    assert_eq!(segs.len(), 1);
    let face = segs[0].1.clone();
    assert!(!face.bundled);
    eprintln!("Arabic (Pages path): {}", face.family);

    // Joined: the shaped word uses other glyphs than its letters alone.
    let word = text::shape_dir(&face, arabic, 24.0, Some(true));
    let alone: Vec<u16> = arabic
        .chars()
        .map(|ch| text::shape_with(&face, &ch.to_string(), 24.0).glyphs[0].id)
        .collect();
    let mut joined: Vec<u16> = word.glyphs.iter().map(|g| g.id).collect();
    joined.reverse();
    assert_eq!(word.missing, 0);
    assert_ne!(joined, alone, "Arabic letters did not join");
    let pieces = text::shape_pieces(arabic, &segs, 24.0);
    let g = &pieces[0].run.glyphs;
    assert!(g.first().unwrap().text_range.start > g.last().unwrap().text_range.start);

    let cjk = "你好世界";
    let segs = fb.segments(&c, &primary, cjk, 400, false).unwrap();
    if !ev.with_code(fallback::W_MISSING_GLYPHS).is_empty() {
        eprintln!("skipped: no CJK system font");
        return;
    }
    eprintln!("Chinese (Pages path): {}", segs[0].1.family);
    let out = pdf::encode(
        &c,
        &pages(vec![
            text_item(arabic, "Arial", 40.0),
            text_item(cjk, "Arial", 80.0),
        ]),
    )
    .unwrap();
    let fonts = base_fonts(&out).join(" ").to_lowercase();
    for family in [&face.family, &segs[0].1.family] {
        let key: String = family.to_lowercase().split_whitespace().collect();
        assert!(fonts.contains(&key), "{key} not embedded: {fonts}");
    }
}
