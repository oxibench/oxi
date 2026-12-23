#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, missing_docs)]
// These tests need the fonts compiled in; `tests/font_pack.rs` covers the
// `external-fonts` build.
#![cfg(not(feature = "external-fonts"))]

use oxi_core::ir::{
    Color, FontSpec, Frame, Meta, Page, Pages, Paint, PathSeg, PixelFormat, Raster, Stroke,
    Transform, VecItem, Vector,
};
use oxi_core::{Ctx, Event, Options, Registry, Reporter, Value};
use oxi_render::fonts::{self, FontDb, SubstitutionKind};
use oxi_render::raster::{RasterOptions, rasterize};
use oxi_render::text;
use std::sync::{Arc, Mutex};

// ---------------------------------------------------------------- helpers

#[derive(Default)]
struct Events(Mutex<Vec<Event>>);

impl Reporter for Events {
    fn emit(&self, event: Event) {
        self.0.lock().unwrap().push(event);
    }
}

impl Events {
    fn warnings(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                Event::Warning { code, .. } => Some(code.clone()),
                _ => None,
            })
            .collect()
    }
    fn progress(&self) -> usize {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|e| matches!(e, Event::Progress { .. }))
            .count()
    }
}

fn ctx() -> (Ctx, Arc<Events>) {
    let mut reg = Registry::new();
    oxi_render::register(&mut reg);
    let mut ctx = Ctx::new(Arc::new(reg));
    let events = Arc::new(Events::default());
    ctx.reporter = events.clone();
    (ctx, events)
}

fn rect(x: f32, y: f32, w: f32, h: f32) -> Vec<PathSeg> {
    vec![
        PathSeg::MoveTo(x, y),
        PathSeg::LineTo(x + w, y),
        PathSeg::LineTo(x + w, y + h),
        PathSeg::LineTo(x, y + h),
        PathSeg::Close,
    ]
}

fn fill(segs: Vec<PathSeg>, c: Color) -> VecItem {
    VecItem::Path {
        segs,
        fill: Some(Paint::Solid(c)),
        stroke: None,
        transform: Transform::IDENTITY,
    }
}

const RED: Color = Color {
    r: 1.0,
    g: 0.0,
    b: 0.0,
    a: 1.0,
};
const BLUE: Color = Color {
    r: 0.0,
    g: 0.0,
    b: 1.0,
    a: 1.0,
};

fn at72() -> RasterOptions {
    RasterOptions {
        dpi: 72.0,
        ..RasterOptions::default()
    }
}

fn draw(width: f32, height: f32, items: Vec<VecItem>) -> Raster {
    let (ctx, _) = ctx();
    rasterize(
        &ctx,
        &Vector {
            width,
            height,
            items,
        },
        &at72(),
    )
    .unwrap()
}

fn px(r: &Raster, x: u32, y: u32) -> [u8; 4] {
    assert_eq!(r.format, PixelFormat::Rgba8);
    let i = ((y * r.width + x) * 4) as usize;
    let d = &r.frames[0].data;
    [d[i], d[i + 1], d[i + 2], d[i + 3]]
}

fn near(a: [u8; 4], b: [u8; 4], tol: u8) -> bool {
    a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= tol)
}

fn text_item(s: &str, family: &str, size: f32, x: f32, y: f32) -> VecItem {
    VecItem::Text {
        text: s.into(),
        x,
        y,
        font: FontSpec {
            family: family.into(),
            size,
            ..FontSpec::default()
        },
        fill: Paint::Solid(Color::BLACK),
        transform: Transform::IDENTITY,
    }
}

fn run_tool(
    ctx: &Ctx,
    id: &str,
    input: Value,
    opts: serde_json::Value,
) -> oxi_core::Result<Vec<Value>> {
    let tool = ctx.registry.get(id).unwrap();
    let opts: Options = tool.options().resolve(opts.as_object().unwrap())?;
    tool.run(ctx, vec![input], &opts)
}

fn sample_pages() -> Pages {
    let page = |w: f32, h: f32, s: &str| Page {
        content: Vector {
            width: w,
            height: h,
            items: vec![
                fill(rect(72.0, 72.0, 100.0, 50.0), BLUE),
                text_item(s, "Calibri", 14.0, 72.0, 200.0),
            ],
        },
        notes: None,
    };
    Pages {
        pages: vec![
            page(595.0, 842.0, "Hello Oxibench"),
            page(612.0, 792.0, "Second page"),
        ],
        meta: Meta {
            title: Some("Render Test".into()),
            author: Some("Test Author".into()),
            created: Some("2024-05-01T10:20:30Z".into()),
            ..Meta::default()
        },
    }
}

// ---------------------------------------------------------------- fonts

#[test]
fn twenty_faces_are_bundled_and_parse() {
    assert_eq!(fonts::bundled().len(), 20);
    for f in fonts::bundled() {
        assert!(f.data.len() > 50_000, "{} looks truncated", f.family);
    }
    assert_eq!(FontDb::bundled().faces().len(), 20);
    let families = FontDb::bundled().families();
    for fam in [
        "Liberation Sans",
        "Liberation Serif",
        "Liberation Mono",
        "Carlito",
        "Caladea",
    ] {
        assert!(families.contains(&fam), "{fam} missing");
    }
}

#[test]
fn bundled_fonts_inflate_to_the_exact_ttf_files() {
    // build.rs compresses assets/fonts/*.ttf; the inflated bytes must match the
    // files byte for byte, and repeated calls must hand out the same memory.
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/fonts");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "ttf"))
        .collect();
    files.sort();
    assert_eq!(files.len(), 20);
    let mut raw_total = 0;
    for path in &files {
        let raw = std::fs::read(path).unwrap();
        raw_total += raw.len();
        assert!(
            fonts::bundled().iter().any(|f| f.data == raw.as_slice()),
            "{} does not round-trip",
            path.display()
        );
    }
    let total: usize = fonts::bundled().iter().map(|f| f.data.len()).sum();
    assert_eq!(total, raw_total);
    assert!(std::ptr::eq(fonts::bundled(), fonts::bundled()));
    assert!(std::ptr::eq(
        fonts::bundled()[0].data,
        fonts::bundled()[0].data
    ));
}

#[test]
fn substitution_table() {
    let s = fonts::substitute;
    assert_eq!(s("Calibri"), Some("Carlito"));
    assert_eq!(s("Cambria"), Some("Caladea"));
    assert_eq!(s("Arial"), Some("Liberation Sans"));
    assert_eq!(s("Helvetica"), Some("Liberation Sans"));
    assert_eq!(s("Times New Roman"), Some("Liberation Serif"));
    assert_eq!(s("Courier New"), Some("Liberation Mono"));
    // Case, quotes and spacing do not matter.
    assert_eq!(s("  CALIBRI "), Some("Carlito"));
    assert_eq!(s("times  new  roman"), Some("Liberation Serif"));
    assert_eq!(s("'Courier New'"), Some("Liberation Mono"));
    // Aliases.
    assert_eq!(s("Times"), Some("Liberation Serif"));
    assert_eq!(s("Courier"), Some("Liberation Mono"));
    assert_eq!(s("sans-serif"), Some("Liberation Sans"));
    assert_eq!(s("serif"), Some("Liberation Serif"));
    assert_eq!(s("monospace"), Some("Liberation Mono"));
    // Bundled families and unknown names have no substitute.
    assert_eq!(s("Liberation Sans"), None);
    assert_eq!(s("carlito"), None);
    assert_eq!(s("Comic Sans MS"), None);
    assert_eq!(s(""), None);
}

#[test]
fn resolve_reports_substitutions_and_styles() {
    let (ctx, events) = ctx();
    let spec = FontSpec {
        family: "Calibri".into(),
        size: 11.0,
        weight: 700,
        italic: true,
    };
    let r = fonts::resolve_in(&ctx, &spec).unwrap();
    assert_eq!(r.face.family, "Carlito");
    assert!(r.face.bold() && r.face.italic);
    let sub = r.substitution.clone().unwrap();
    assert_eq!(sub.kind, SubstitutionKind::MetricCompatible);
    assert_eq!(sub.requested, "Calibri");
    sub.warn(&ctx);
    assert_eq!(events.warnings(), vec!["W-FONT-SUBSTITUTED"]);

    // A bundled family resolves without substitution.
    let plain = FontSpec::default();
    assert!(fonts::substitution(&ctx, &plain).is_none());
    let (bytes, index) = fonts::font_bytes(&ctx, &plain).unwrap();
    assert!(bytes.as_slice().len() > 100_000);
    assert_eq!(index, 0);

    // Unknown families fall back by name.
    let mono = FontSpec {
        family: "Fira Mono".into(),
        ..FontSpec::default()
    };
    let r = fonts::resolve(&mono);
    assert_eq!(r.face.family, "Liberation Mono");
    assert_eq!(r.substitution.unwrap().kind, SubstitutionKind::Fallback);
    // Odd weights are clamped, not rejected.
    let odd = FontSpec {
        weight: 0,
        ..FontSpec::default()
    };
    assert!(!fonts::resolve(&odd).face.bold());
}

#[test]
fn font_dirs_are_searched_first() {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("oxi-render-fontdir");
    std::fs::create_dir_all(&dir).unwrap();
    let mono = fonts::bundled()
        .iter()
        .find(|f| f.family == "Liberation Mono" && !f.bold && !f.italic)
        .unwrap();
    std::fs::write(dir.join("custom.ttf"), mono.data).unwrap();
    // Garbage files are skipped, not fatal.
    std::fs::write(dir.join("broken.ttf"), b"not a font").unwrap();
    let db = FontDb::with_dirs(&[dir.clone(), dir.join("missing")]);
    assert_eq!(db.faces().len(), 21);
    let face = db.query("liberation mono", 400, false).unwrap();
    assert!(!face.bundled);

    let (mut ctx, _) = ctx();
    ctx.font_dirs = vec![dir];
    let r = fonts::resolve_in(
        &ctx,
        &FontSpec {
            family: "Liberation Mono".into(),
            ..FontSpec::default()
        },
    )
    .unwrap();
    assert!(!r.face.bundled);
}

// ---------------------------------------------------------------- text

#[test]
fn liberation_sans_has_arial_metrics() {
    // Arial advances in 2048 units/em: H 1479, e 1139, l 455, o 1139, space 569.
    let font = FontSpec {
        family: "Liberation Sans".into(),
        size: 12.0,
        ..FontSpec::default()
    };
    let expected = (1479.0 + 1139.0 + 455.0 + 455.0 + 1139.0) / 2048.0 * 12.0;
    let got = text::measure("Hello", &font);
    assert!((got - expected).abs() < 0.05, "Hello: {got} vs {expected}");
    // Arial substitutes to the same metrics.
    let arial = FontSpec {
        family: "Arial".into(),
        ..font.clone()
    };
    assert_eq!(text::measure("Hello", &arial), got);
    let space = text::measure(" ", &font);
    assert!((space - 569.0 / 2048.0 * 12.0).abs() < 0.01);
    assert_eq!(text::measure("", &font), 0.0);
    // Bold is wider than regular.
    let bold = FontSpec {
        weight: 700,
        ..font.clone()
    };
    assert!(text::measure("Hello", &bold) > got);
    // Line height from hhea: (1854 + 434 + 67) / 2048 em.
    let lh = text::line_height(&font);
    assert!(
        (lh - 2355.0 / 2048.0 * 12.0).abs() < 0.01,
        "line height {lh}"
    );
}

#[test]
fn wrapped_lines_never_exceed_the_width() {
    let font = FontSpec::default();
    let para = "The quick brown fox jumps over the lazy dog. Pack my box with five dozen \
                liquor jugs! Sphinx of black quartz, judge my vow; how vexingly quick daft \
                zebras jump.";
    for width in [40.0, 80.0, 123.0, 200.0, 333.0] {
        let lines = text::wrap(para, &font, width);
        assert!(lines.len() > 1);
        for l in &lines {
            assert!(l.width <= width + 1e-3, "{:?} wider than {width}", l);
            assert_eq!(l.width, text::measure(&l.text, &font));
            assert_eq!(l.text, l.text.trim_end());
        }
        let joined: Vec<&str> = lines
            .iter()
            .flat_map(|l| l.text.split_whitespace())
            .collect();
        let words: Vec<&str> = para.split_whitespace().collect();
        if width >= 80.0 {
            assert_eq!(joined, words, "words lost at width {width}");
        }
    }
}

#[test]
fn wrap_handles_newlines_and_long_words() {
    let font = FontSpec::default();
    let lines = text::wrap("one\ntwo\n\nthree", &font, 1000.0);
    let texts: Vec<&str> = lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, vec!["one", "two", "", "three"]);

    let long = "Pneumonoultramicroscopicsilicovolcanoconiosis";
    let lines = text::wrap(long, &font, 50.0);
    assert!(lines.len() > 2);
    assert_eq!(
        lines.iter().map(|l| l.text.as_str()).collect::<String>(),
        long
    );
    assert!(lines.iter().all(|l| l.width <= 50.0));

    assert_eq!(text::wrap("", &font, 100.0).len(), 1);
    // NaN width disables wrapping; zero width still makes progress.
    assert_eq!(text::wrap("a b c", &font, f32::NAN).len(), 1);
    assert_eq!(text::wrap("abc", &font, 0.0).len(), 3);
    // Wrapping is linear in the text length: 8 times the text may not take
    // anything near the 64 times of a quadratic one. A ratio, not seconds, so
    // slow machines pass.
    let timed = |words: usize| {
        let big = "lorem ipsum dolor sit amet ".repeat(words);
        let start = std::time::Instant::now();
        assert_eq!(text::wrap(&big, &font, f32::INFINITY).len(), 1);
        let lines = text::wrap(&big, &font, 300.0);
        assert!(lines.len() > words / 40 && lines.iter().all(|l| l.width <= 300.0));
        start.elapsed()
    };
    let (short, long) = (timed(100), timed(800));
    assert!(long < short * 30, "{short:?} for 100, {long:?} for 800");
    // Windows line endings.
    assert_eq!(text::wrap("a\r\nb", &font, 100.0)[0].text, "a");
}

#[test]
fn glyph_outlines_exist() {
    let r = fonts::resolve(&FontSpec::default());
    let run = text::shape_with(&r.face, "Ab", 10.0);
    assert_eq!(run.glyphs.len(), 2);
    assert_eq!(run.glyphs[1].text_range, 1..2);
    let outline = text::glyph_outline(&r.face, run.glyphs[0].id);
    assert!(outline.len() > 3);
    // Font units, y up: the top of "A" is near the cap height (1409 units).
    let max_y = outline
        .iter()
        .filter_map(|s| match s {
            PathSeg::LineTo(_, y) | PathSeg::MoveTo(_, y) => Some(*y),
            _ => None,
        })
        .fold(f32::MIN, f32::max);
    assert!((1300.0..1500.0).contains(&max_y), "{max_y}");
    assert!(text::glyph_outline(&r.face, 3).is_empty()); // space
    let placed = text::outline("A", &FontSpec::default(), 10.0, 20.0);
    assert!(placed.iter().all(|s| match s {
        PathSeg::MoveTo(_, y) | PathSeg::LineTo(_, y) => *y <= 20.01,
        _ => true,
    }));
}

// ---------------------------------------------------------------- raster goldens

#[test]
fn filled_rect_pixels() {
    let r = draw(10.0, 10.0, vec![fill(rect(2.0, 2.0, 6.0, 6.0), RED)]);
    assert_eq!((r.width, r.height), (10, 10));
    assert_eq!(px(&r, 5, 5), [255, 0, 0, 255]);
    assert_eq!(px(&r, 2, 2), [255, 0, 0, 255]);
    assert_eq!(px(&r, 0, 0), [255, 255, 255, 255]);
    assert_eq!(px(&r, 8, 8), [255, 255, 255, 255]);
    assert_eq!(r.dpi, Some((72.0, 72.0)));
}

#[test]
fn dpi_scales_output() {
    let (ctx, _) = ctx();
    let v = Vector {
        width: 10.0,
        height: 5.0,
        items: vec![fill(rect(0.0, 0.0, 5.0, 5.0), RED)],
    };
    let r = rasterize(
        &ctx,
        &v,
        &RasterOptions {
            dpi: 144.0,
            ..RasterOptions::default()
        },
    )
    .unwrap();
    assert_eq!((r.width, r.height), (20, 10));
    assert_eq!(px(&r, 9, 5), [255, 0, 0, 255]);
    assert_eq!(px(&r, 10, 5), [255, 255, 255, 255]);
    // Transparent background.
    let t = rasterize(
        &ctx,
        &v,
        &RasterOptions {
            dpi: 72.0,
            background: None,
        },
    )
    .unwrap();
    assert_eq!(px(&t, 8, 2), [0, 0, 0, 0]);
}

#[test]
fn stroke_and_dash_pixels() {
    let line = |dash: Vec<f32>| VecItem::Path {
        segs: vec![PathSeg::MoveTo(0.0, 5.0), PathSeg::LineTo(10.0, 5.0)],
        fill: None,
        stroke: Some(Stroke {
            paint: Paint::Solid(BLUE),
            width: 2.0,
            dash,
        }),
        transform: Transform::IDENTITY,
    };
    let r = draw(10.0, 10.0, vec![line(vec![])]);
    assert_eq!(px(&r, 5, 4), [0, 0, 255, 255]);
    assert_eq!(px(&r, 5, 5), [0, 0, 255, 255]);
    assert_eq!(px(&r, 5, 2), [255, 255, 255, 255]);
    assert_eq!(px(&r, 5, 7), [255, 255, 255, 255]);

    let d = draw(10.0, 10.0, vec![line(vec![2.0, 2.0])]);
    assert_eq!(px(&d, 0, 4), [0, 0, 255, 255]);
    assert_eq!(px(&d, 1, 5), [0, 0, 255, 255]);
    assert_eq!(px(&d, 2, 5), [255, 255, 255, 255]);
    assert_eq!(px(&d, 3, 4), [255, 255, 255, 255]);
    assert_eq!(px(&d, 4, 5), [0, 0, 255, 255]);
    // An odd dash list repeats: [3] means 3 on, 3 off.
    let o = draw(10.0, 10.0, vec![line(vec![3.0])]);
    assert_eq!(px(&o, 2, 5), [0, 0, 255, 255]);
    assert_eq!(px(&o, 4, 5), [255, 255, 255, 255]);
    assert_eq!(px(&o, 7, 5), [0, 0, 255, 255]);
}

#[test]
fn linear_gradient_pixels() {
    let item = VecItem::Path {
        segs: rect(0.0, 0.0, 10.0, 10.0),
        fill: Some(Paint::Linear {
            from: (0.0, 0.0),
            to: (10.0, 0.0),
            stops: vec![(0.0, Color::BLACK), (1.0, Color::WHITE)],
        }),
        stroke: None,
        transform: Transform::IDENTITY,
    };
    let r = draw(10.0, 10.0, vec![item]);
    let left = px(&r, 0, 5);
    let mid = px(&r, 5, 5);
    let right = px(&r, 9, 5);
    assert!(left[0] < 30, "{left:?}");
    assert!((110..150).contains(&mid[0]), "{mid:?}");
    assert!(right[0] > 225, "{right:?}");
    assert!(left[0] < mid[0] && mid[0] < right[0]);
}

#[test]
fn transform_moves_paths() {
    let item = VecItem::Path {
        segs: rect(0.0, 0.0, 2.0, 2.0),
        fill: Some(Paint::Solid(RED)),
        stroke: None,
        transform: Transform::translate(6.0, 6.0).then(Transform::scale(2.0, 2.0)),
    };
    let r = draw(10.0, 10.0, vec![item]);
    assert_eq!(px(&r, 7, 7), [255, 0, 0, 255]);
    assert_eq!(px(&r, 9, 9), [255, 0, 0, 255]);
    assert_eq!(px(&r, 1, 1), [255, 255, 255, 255]);
}

#[test]
fn group_opacity_and_clip_pixels() {
    let half = VecItem::Group {
        items: vec![
            fill(rect(0.0, 0.0, 10.0, 10.0), RED),
            // Overlap inside the group must not double the opacity.
            fill(rect(0.0, 0.0, 10.0, 10.0), RED),
        ],
        transform: Transform::IDENTITY,
        opacity: 0.5,
        clip: None,
    };
    let r = draw(10.0, 10.0, vec![half]);
    assert!(
        near(px(&r, 5, 5), [255, 128, 128, 255], 2),
        "{:?}",
        px(&r, 5, 5)
    );

    let clipped = VecItem::Group {
        items: vec![fill(rect(0.0, 0.0, 10.0, 10.0), RED)],
        transform: Transform::translate(1.0, 0.0),
        opacity: 1.0,
        clip: Some((0.0, 0.0, 4.0, 10.0)),
    };
    let r = draw(10.0, 10.0, vec![clipped]);
    assert_eq!(px(&r, 0, 5), [255, 255, 255, 255]);
    assert_eq!(px(&r, 2, 5), [255, 0, 0, 255]);
    assert_eq!(px(&r, 4, 5), [255, 0, 0, 255]);
    assert_eq!(px(&r, 6, 5), [255, 255, 255, 255]);

    // Nested clips intersect.
    let nested = VecItem::Group {
        items: vec![VecItem::Group {
            items: vec![fill(rect(0.0, 0.0, 10.0, 10.0), RED)],
            transform: Transform::IDENTITY,
            opacity: 1.0,
            clip: Some((3.0, 0.0, 10.0, 10.0)),
        }],
        transform: Transform::IDENTITY,
        opacity: 1.0,
        clip: Some((0.0, 0.0, 6.0, 10.0)),
    };
    let r = draw(10.0, 10.0, vec![nested]);
    assert_eq!(px(&r, 1, 5), [255, 255, 255, 255]);
    assert_eq!(px(&r, 4, 5), [255, 0, 0, 255]);
    assert_eq!(px(&r, 8, 5), [255, 255, 255, 255]);
}

fn quad_image() -> Arc<Raster> {
    #[rustfmt::skip]
    let data = vec![
        255, 0, 0, 255,   0, 255, 0, 255,
        0, 0, 255, 255,   255, 255, 255, 255,
    ];
    Arc::new(Raster::still(2, 2, PixelFormat::Rgba8, data))
}

#[test]
fn image_pixels() {
    let img = VecItem::Image {
        raster: quad_image(),
        x: 0.0,
        y: 0.0,
        w: 10.0,
        h: 10.0,
        transform: Transform::translate(10.0, 0.0),
    };
    let r = draw(20.0, 10.0, vec![img]);
    assert_eq!(px(&r, 2, 2), [255, 255, 255, 255]);
    assert!(
        near(px(&r, 11, 1), [255, 0, 0, 255], 8),
        "{:?}",
        px(&r, 11, 1)
    );
    assert!(near(px(&r, 18, 1), [0, 255, 0, 255], 8));
    assert!(near(px(&r, 11, 8), [0, 0, 255, 255], 8));

    // Gray 16-bit input converts too.
    let gray = Raster::still(1, 1, PixelFormat::L16, 0x8000u16.to_ne_bytes().to_vec());
    let r = draw(
        4.0,
        4.0,
        vec![VecItem::Image {
            raster: Arc::new(gray),
            x: 0.0,
            y: 0.0,
            w: 4.0,
            h: 4.0,
            transform: Transform::IDENTITY,
        }],
    );
    assert!(near(px(&r, 2, 2), [128, 128, 128, 255], 1));
}

#[test]
fn text_is_drawn_inside_its_box() {
    let (ctx, events) = ctx();
    let v = Vector {
        width: 100.0,
        height: 40.0,
        items: vec![text_item("Hi", "Calibri", 20.0, 10.0, 30.0)],
    };
    let r = rasterize(&ctx, &v, &at72()).unwrap();
    let mut dark = 0;
    for y in 0..40 {
        for x in 0..100 {
            let p = px(&r, x, y);
            if p[0] < 128 {
                dark += 1;
                // Glyphs sit above the baseline (y = 30) and right of x = 10.
                assert!(
                    (9..40).contains(&x) && (14..31).contains(&y),
                    "ink at {x},{y}"
                );
            }
        }
    }
    assert!(dark > 30, "only {dark} dark pixels");
    assert_eq!(events.warnings(), vec!["W-FONT-SUBSTITUTED"]);
}

// ---------------------------------------------------------------- hostile raster input

#[test]
fn zero_size_and_nan_size_are_errors() {
    let (ctx, _) = ctx();
    for (w, h) in [
        (0.0, 10.0),
        (10.0, 0.0),
        (f32::NAN, 10.0),
        (-5.0, 5.0),
        (f32::INFINITY, 1.0),
    ] {
        let v = Vector {
            width: w,
            height: h,
            items: vec![],
        };
        let e = rasterize(&ctx, &v, &RasterOptions::default()).unwrap_err();
        assert_eq!(e.code, "E-RENDER-SIZE", "{w} x {h}");
        let e = oxi_render::svg::encode(&ctx, &v).unwrap_err();
        assert_eq!(e.code, "E-RENDER-SIZE");
    }
    let e = rasterize(
        &ctx,
        &Vector {
            width: 10.0,
            height: 10.0,
            items: vec![],
        },
        &RasterOptions {
            dpi: f32::NAN,
            background: None,
        },
    )
    .unwrap_err();
    assert_eq!(e.code, "E-RENDER-DPI");
}

#[test]
fn nan_coordinates_are_skipped_with_a_warning() {
    let (ctx, events) = ctx();
    let v = Vector {
        width: 10.0,
        height: 10.0,
        items: vec![
            fill(
                vec![
                    PathSeg::MoveTo(f32::NAN, 0.0),
                    PathSeg::LineTo(10.0, 10.0),
                    PathSeg::LineTo(0.0, 10.0),
                ],
                RED,
            ),
            text_item("x", "Arial", f32::NAN, 0.0, 0.0),
            VecItem::Group {
                items: vec![fill(rect(0.0, 0.0, 10.0, 10.0), RED)],
                transform: Transform([f32::INFINITY, 0.0, 0.0, 1.0, 0.0, 0.0]),
                opacity: 1.0,
                clip: None,
            },
            fill(rect(0.0, 0.0, 2.0, 2.0), BLUE),
        ],
    };
    let r = rasterize(&ctx, &v, &at72()).unwrap();
    assert_eq!(px(&r, 1, 1), [0, 0, 255, 255]);
    assert_eq!(px(&r, 6, 6), [255, 255, 255, 255]);
    assert!(
        events
            .warnings()
            .contains(&"W-RENDER-INVALID-ITEM".to_string())
    );
    // The same input through PDF and SVG does not panic either.
    let pages = Pages {
        pages: vec![Page {
            content: v.clone(),
            notes: None,
        }],
        meta: Meta::default(),
    };
    oxi_render::pdf::encode(&ctx, &pages).unwrap();
    oxi_render::svg::encode(&ctx, &v).unwrap();
}

#[test]
fn pixel_limit_is_enforced_before_allocating() {
    let (mut ctx, _) = ctx();
    ctx.limits.max_pixels = 10_000;
    let v = Vector {
        width: 1000.0,
        height: 1000.0,
        items: vec![],
    };
    let e = rasterize(&ctx, &v, &at72()).unwrap_err();
    assert_eq!(e.code, "E-LIMIT-PIXELS");
    // Huge DPI on a legal page overflows the limit too, without allocating.
    let (ctx, _) = self::ctx();
    let v = Vector {
        width: 14_400.0,
        height: 14_400.0,
        items: vec![],
    };
    let e = rasterize(
        &ctx,
        &v,
        &RasterOptions {
            dpi: 2400.0,
            background: None,
        },
    )
    .unwrap_err();
    assert_eq!(e.code, "E-LIMIT-PIXELS");
    // Opacity layers count against the limit.
    let (mut ctx, _) = self::ctx();
    ctx.limits.max_pixels = 150;
    let layered = Vector {
        width: 10.0,
        height: 10.0,
        items: vec![VecItem::Group {
            items: vec![fill(rect(0.0, 0.0, 1.0, 1.0), RED)],
            transform: Transform::IDENTITY,
            opacity: 0.5,
            clip: None,
        }],
    };
    assert_eq!(
        rasterize(&ctx, &layered, &at72()).unwrap_err().code,
        "E-LIMIT-PIXELS"
    );
}

#[test]
fn deep_nesting_and_hostile_dashes_are_bounded() {
    let (ctx, _) = ctx();
    let mut item = fill(rect(0.0, 0.0, 1.0, 1.0), RED);
    for _ in 0..200 {
        item = VecItem::Group {
            items: vec![item],
            transform: Transform::IDENTITY,
            opacity: 1.0,
            clip: None,
        };
    }
    let v = Vector {
        width: 10.0,
        height: 10.0,
        items: vec![item],
    };
    assert_eq!(
        rasterize(&ctx, &v, &at72()).unwrap_err().code,
        "E-LIMIT-DEPTH"
    );

    // A microscopic dash on a very long line would mean billions of dashes.
    let v = Vector {
        width: 10.0,
        height: 10.0,
        items: vec![VecItem::Path {
            segs: vec![PathSeg::MoveTo(-1.0e6, 5.0), PathSeg::LineTo(1.0e6, 5.0)],
            fill: None,
            stroke: Some(Stroke {
                paint: Paint::Solid(BLUE),
                width: 2.0,
                dash: vec![0.001, 0.001],
            }),
            transform: Transform::IDENTITY,
        }],
    };
    let start = std::time::Instant::now();
    let r = rasterize(&ctx, &v, &at72()).unwrap();
    assert!(start.elapsed().as_secs() < 5);
    assert_eq!(px(&r, 5, 5), [0, 0, 255, 255]);
}

#[test]
fn malformed_images_are_skipped() {
    let (ctx, events) = ctx();
    let bad = Raster {
        frames: vec![Frame {
            data: vec![1, 2, 3],
            delay_ms: 0,
        }],
        ..Raster::still(100, 100, PixelFormat::Rgba8, vec![])
    };
    let v = Vector {
        width: 10.0,
        height: 10.0,
        items: vec![VecItem::Image {
            raster: Arc::new(bad),
            x: 0.0,
            y: 0.0,
            w: 10.0,
            h: 10.0,
            transform: Transform::IDENTITY,
        }],
    };
    let r = rasterize(&ctx, &v, &at72()).unwrap();
    assert_eq!(px(&r, 5, 5), [255, 255, 255, 255]);
    assert!(
        events
            .warnings()
            .contains(&"W-RENDER-INVALID-ITEM".to_string())
    );
}

// ---------------------------------------------------------------- PDF

#[test]
fn pdf_reparses_with_pages_sizes_text_and_metadata() {
    let (ctx, events) = ctx();
    let bytes = oxi_render::pdf::encode(&ctx, &sample_pages()).unwrap();
    assert!(bytes.starts_with(b"%PDF-"));
    let doc = lopdf::Document::load_mem(&bytes).unwrap();
    let pages = doc.get_pages();
    assert_eq!(pages.len(), 2);

    let media_box = |n: u32| -> Vec<f32> {
        let id = pages[&n];
        let page = doc.get_object(id).unwrap().as_dict().unwrap();
        page.get(b"MediaBox")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|o| o.as_float().unwrap())
            .collect()
    };
    assert_eq!(media_box(1), vec![0.0, 0.0, 595.0, 842.0]);
    assert_eq!(media_box(2), vec![0.0, 0.0, 612.0, 792.0]);

    let text = doc.extract_text(&[1]).unwrap();
    assert!(text.contains("Hello Oxibench"), "extracted: {text:?}");
    let text2 = doc.extract_text(&[2]).unwrap();
    assert!(text2.contains("Second page"), "extracted: {text2:?}");

    // The font is embedded (FontFile2) and subset (tagged name ABCDEF+...).
    let raw = String::from_utf8_lossy(&bytes);
    assert!(raw.contains("FontFile2"));
    assert!(raw.contains("+Carlito"));
    assert!(
        bytes.len() < 200_000,
        "font was not subset: {} bytes",
        bytes.len()
    );
    assert!(raw.contains("Render Test"));
    assert!(raw.contains("Test Author"));
    assert!(
        events
            .warnings()
            .contains(&"W-FONT-SUBSTITUTED".to_string())
    );
    assert_eq!(events.progress(), 2);
}

#[test]
fn pdf_is_deterministic_and_strips_metadata() {
    let (mut ctx, _) = ctx();
    ctx.deterministic = true;
    let a = oxi_render::pdf::encode(&ctx, &sample_pages()).unwrap();
    let b = oxi_render::pdf::encode(&ctx, &sample_pages()).unwrap();
    assert_eq!(a, b);

    ctx.strip_metadata = true;
    let s = oxi_render::pdf::encode(&ctx, &sample_pages()).unwrap();
    let raw = String::from_utf8_lossy(&s);
    assert!(!raw.contains("Render Test"));
    assert!(!raw.contains("Test Author"));
    assert!(lopdf::Document::load_mem(&s).is_ok());
}

#[test]
fn pdf_draws_every_item_kind() {
    let (ctx, _) = ctx();
    let v = Vector {
        width: 200.0,
        height: 200.0,
        items: vec![
            VecItem::Path {
                segs: rect(10.0, 10.0, 50.0, 50.0),
                fill: Some(Paint::Linear {
                    from: (10.0, 0.0),
                    to: (60.0, 0.0),
                    stops: vec![(0.0, RED), (1.0, BLUE)],
                }),
                stroke: Some(Stroke {
                    paint: Paint::Solid(Color::BLACK),
                    width: 1.5,
                    dash: vec![3.0, 1.0],
                }),
                transform: Transform::IDENTITY,
            },
            VecItem::Group {
                items: vec![
                    VecItem::Image {
                        raster: quad_image(),
                        x: 0.0,
                        y: 0.0,
                        w: 40.0,
                        h: 40.0,
                        transform: Transform::IDENTITY,
                    },
                    text_item("Grouped", "Times New Roman", 12.0, 0.0, 60.0),
                ],
                transform: Transform::translate(100.0, 100.0),
                opacity: 0.5,
                clip: Some((0.0, 0.0, 80.0, 80.0)),
            },
        ],
    };
    let pages = Pages {
        pages: vec![Page {
            content: v,
            notes: None,
        }],
        meta: Meta::default(),
    };
    let bytes = oxi_render::pdf::encode(&ctx, &pages).unwrap();
    let doc = lopdf::Document::load_mem(&bytes).unwrap();
    assert_eq!(doc.get_pages().len(), 1);
    let raw = String::from_utf8_lossy(&bytes);
    // Text inside an opacity group lives in a form XObject, which lopdf's text
    // extraction does not enter; check that its font was embedded instead.
    assert!(raw.contains("+LiberationSerif"));
    assert!(raw.contains("/Image"));
    assert!(raw.contains("/ShadingType"));
}

#[test]
fn pdf_rejects_empty_and_bad_pages() {
    let (ctx, _) = ctx();
    let e = oxi_render::pdf::encode(&ctx, &Pages::default()).unwrap_err();
    assert_eq!(e.code, "E-RENDER-EMPTY");
    let bad = Pages {
        pages: vec![Page {
            content: Vector {
                width: f32::NAN,
                height: 100.0,
                items: vec![],
            },
            notes: None,
        }],
        meta: Meta::default(),
    };
    let e = oxi_render::pdf::encode(&ctx, &bad).unwrap_err();
    assert_eq!(e.code, "E-RENDER-SIZE");
    assert_eq!(e.location.as_ref().unwrap().page, Some(1));
}

// ---------------------------------------------------------------- SVG

#[test]
fn svg_output_is_well_formed_and_deterministic() {
    let (ctx, _) = ctx();
    let v = Vector {
        width: 100.0,
        height: 50.0,
        items: vec![
            VecItem::Path {
                segs: rect(0.0, 0.0, 10.0, 10.0),
                fill: Some(Paint::Linear {
                    from: (0.0, 0.0),
                    to: (10.0, 0.0),
                    stops: vec![(0.0, RED), (1.0, BLUE)],
                }),
                stroke: Some(Stroke {
                    paint: Paint::Solid(Color::BLACK),
                    width: 1.0,
                    dash: vec![2.0, 1.0],
                }),
                transform: Transform::translate(5.0, 5.0),
            },
            text_item("a < b & \"c\"", "Arial", 12.0, 10.0, 40.0),
            VecItem::Group {
                items: vec![VecItem::Image {
                    raster: quad_image(),
                    x: 0.0,
                    y: 0.0,
                    w: 10.0,
                    h: 10.0,
                    transform: Transform::IDENTITY,
                }],
                transform: Transform::IDENTITY,
                opacity: 0.25,
                clip: Some((0.0, 0.0, 5.0, 5.0)),
            },
        ],
    };
    let a = oxi_render::svg::encode(&ctx, &v).unwrap();
    let b = oxi_render::svg::encode(&ctx, &v).unwrap();
    assert_eq!(a, b);
    assert!(a.starts_with("<?xml"));
    assert!(a.contains("viewBox=\"0 0 100 50\""));
    assert!(a.contains("<linearGradient id=\"g1\""));
    assert!(a.contains("fill=\"url(#g1)\""));
    assert!(a.contains("stroke-dasharray=\"2 1\""));
    assert!(a.contains("aria-label=\"a &lt; b &amp; &quot;c&quot;\""));
    assert!(a.contains("data:image/png;base64,"));
    assert!(a.contains("clip-path=\"url(#c2)\""));
    assert!(a.contains("opacity=\"0.25\""));
    assert!(a.trim_end().ends_with("</svg>"));
    // Balanced groups.
    assert_eq!(a.matches("<g").count(), a.matches("</g>").count());
}

// ---------------------------------------------------------------- tools

#[test]
fn tools_are_registered_with_the_right_signatures() {
    let (ctx, _) = ctx();
    let ids: Vec<&str> = ctx.registry.tools().map(|t| t.id()).collect();
    for id in [
        "render.convert.vector-raster",
        "render.rasterize",
        "render.encode.pdf",
        "render.encode.svg",
        "render.convert.pages-vector",
    ] {
        assert!(ids.contains(&id), "{id} missing");
    }
    let t = ctx.registry.get("render.rasterize").unwrap();
    assert_eq!(t.signature().output_arity, oxi_core::Arity::Many);
    assert!(
        ctx.registry
            .get("render.convert.pages-vector")
            .unwrap()
            .estimate(None)
            .lossy
    );
    assert!(
        ctx.registry
            .get("render.encode.pdf")
            .unwrap()
            .signature()
            .is_edge()
    );
}

#[test]
fn to_svg_writes_every_selected_page() {
    let (ctx, events) = ctx();
    let out = run_tool(
        &ctx,
        "render.to-svg",
        sample_pages().into(),
        serde_json::json!({}),
    )
    .unwrap();
    assert_eq!(out.len(), 2);
    for (i, v) in out.iter().enumerate() {
        let Value::Bytes(b) = v else {
            panic!("not bytes")
        };
        assert_eq!(
            b.name.as_deref(),
            Some(format!("page-{:03}.svg", i + 1).as_str())
        );
        let text = std::str::from_utf8(&b.data).unwrap();
        assert!(text.starts_with("<?xml") && text.trim_end().ends_with("</svg>"));
    }
    assert_eq!(events.progress(), 2);
    let t = ctx.registry.get("render.to-svg").unwrap();
    assert_eq!(t.signature().output_arity, oxi_core::Arity::Many);
    assert!(t.estimate(None).lossy);
    let out = run_tool(
        &ctx,
        "render.to-svg",
        sample_pages().into(),
        serde_json::json!({"pages": "2"}),
    )
    .unwrap();
    let Value::Bytes(b) = &out[0] else {
        panic!("not bytes")
    };
    assert_eq!((out.len(), b.name.as_deref()), (1, Some("page-002.svg")));
    for (spec, n) in [("1-2", 2), ("2-", 1), ("1, 1; 2", 2)] {
        let out = run_tool(
            &ctx,
            "render.to-svg",
            sample_pages().into(),
            serde_json::json!({ "pages": spec }),
        )
        .unwrap();
        assert_eq!(out.len(), n, "{spec}");
    }
    // Hostile: pages that do not exist, malformed lists, and a document with no pages.
    for bad in ["3", "0", "2-1", "x-y", ",", "1-99999999"] {
        let e = run_tool(
            &ctx,
            "render.to-svg",
            sample_pages().into(),
            serde_json::json!({ "pages": bad }),
        )
        .unwrap_err();
        assert_eq!(e.code, "E-RENDER-PAGE");
    }
    let e = run_tool(
        &ctx,
        "render.to-svg",
        oxi_core::ir::Pages::default().into(),
        serde_json::json!({}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-RENDER-EMPTY");
}

#[test]
fn vector_raster_tool() {
    let (ctx, _) = ctx();
    let v = Vector {
        width: 72.0,
        height: 36.0,
        items: vec![fill(rect(0.0, 0.0, 36.0, 36.0), RED)],
    };
    let out = run_tool(
        &ctx,
        "render.convert.vector-raster",
        v.clone().into(),
        serde_json::json!({}),
    )
    .unwrap();
    let r = out[0].as_raster().unwrap();
    // 150 dpi by default, the same as PDF pages to raster.
    assert_eq!((r.width, r.height), (150, 75));
    let out = run_tool(
        &ctx,
        "render.convert.vector-raster",
        v.into(),
        serde_json::json!({"dpi": 72}),
    )
    .unwrap();
    assert_eq!(out[0].as_raster().unwrap().width, 72);
    // Hostile: empty drawing.
    let e = run_tool(
        &ctx,
        "render.convert.vector-raster",
        Vector::default().into(),
        serde_json::json!({}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-RENDER-SIZE");
    // Bad options are usage errors.
    let tool = ctx.registry.get("render.convert.vector-raster").unwrap();
    let e = tool
        .options()
        .resolve(serde_json::json!({"dpi": 0}).as_object().unwrap())
        .unwrap_err();
    assert_eq!(e.code, "E-OPT-RANGE");
}

#[test]
fn rasterize_tool_renders_selected_pages_with_progress() {
    let (ctx, events) = ctx();
    let out = run_tool(
        &ctx,
        "render.rasterize",
        sample_pages().into(),
        serde_json::json!({"dpi": 36}),
    )
    .unwrap();
    assert_eq!(out.len(), 2);
    assert_eq!(out[0].as_raster().unwrap().width, 298);
    assert_eq!(out[1].as_raster().unwrap().width, 306);
    assert_eq!(events.progress(), 2);

    let out = run_tool(
        &ctx,
        "render.rasterize",
        sample_pages().into(),
        serde_json::json!({"dpi": 36, "pages": "2"}),
    )
    .unwrap();
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].as_raster().unwrap().width, 306);

    // Ranges, open ranges and lists, as the site's page field sends them.
    for (spec, n) in [("1-2", 2), ("2-", 1), ("2, 1", 2), (" ", 2)] {
        let out = run_tool(
            &ctx,
            "render.rasterize",
            sample_pages().into(),
            serde_json::json!({"dpi": 36, "pages": spec}),
        )
        .unwrap();
        assert_eq!(out.len(), n, "{spec}");
    }

    for bad in ["3", "0", "2-1", "x"] {
        let e = run_tool(
            &ctx,
            "render.rasterize",
            sample_pages().into(),
            serde_json::json!({"pages": bad}),
        )
        .unwrap_err();
        assert_eq!(e.code, "E-RENDER-PAGE");
    }
    let e = run_tool(
        &ctx,
        "render.rasterize",
        Pages::default().into(),
        serde_json::json!({}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-RENDER-EMPTY");
}

#[test]
fn encode_tools_and_pages_vector() {
    let (ctx, events) = ctx();
    let out = run_tool(
        &ctx,
        "render.encode.pdf",
        sample_pages().into(),
        serde_json::json!({}),
    )
    .unwrap();
    let blob = out[0].as_blob().unwrap();
    assert_eq!(blob.format, Some(oxi_core::format::PDF));
    assert!(blob.data.starts_with(b"%PDF-"));
    let e = run_tool(
        &ctx,
        "render.encode.pdf",
        Pages::default().into(),
        serde_json::json!({}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-RENDER-EMPTY");

    let out = run_tool(
        &ctx,
        "render.convert.pages-vector",
        sample_pages().into(),
        serde_json::json!({}),
    )
    .unwrap();
    let v = out[0].as_vector().unwrap();
    assert_eq!((v.width, v.height), (595.0, 842.0));
    assert!(
        events
            .warnings()
            .contains(&"W-RENDER-PAGES-DROPPED".to_string())
    );
    let e = run_tool(
        &ctx,
        "render.convert.pages-vector",
        Pages::default().into(),
        serde_json::json!({}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-RENDER-EMPTY");

    let out = run_tool(
        &ctx,
        "render.encode.svg",
        v.clone().into(),
        serde_json::json!({}),
    )
    .unwrap();
    let blob = out[0].as_blob().unwrap();
    assert_eq!(blob.format, Some(oxi_core::format::SVG));
    assert!(blob.data.starts_with(b"<?xml"));
    let e = run_tool(
        &ctx,
        "render.encode.svg",
        Vector::default().into(),
        serde_json::json!({}),
    )
    .unwrap_err();
    assert_eq!(e.code, "E-RENDER-SIZE");
}

#[test]
fn planner_routes_pages_to_pdf_through_ctx() {
    let (ctx, _) = ctx();
    let blob = ctx
        .to_format(sample_pages().into(), oxi_core::format::PDF)
        .unwrap();
    assert!(blob.data.starts_with(b"%PDF-"));
    let v = ctx
        .to_ir(sample_pages().into(), oxi_core::IrKind::Raster)
        .unwrap();
    assert!(v.as_raster().unwrap().width > 0);
}

#[test]
fn rasterizing_is_deterministic_and_survives_degenerate_transforms() {
    let (ctx, _) = ctx();
    let mut pages = sample_pages();
    pages.pages[0].content.items.push(VecItem::Path {
        segs: rect(0.0, 0.0, 10.0, 10.0),
        fill: Some(Paint::Solid(RED)),
        stroke: None,
        transform: Transform([0.0; 6]),
    });
    let v = &pages.pages[0].content;
    let a = rasterize(&ctx, v, &RasterOptions::default()).unwrap();
    let b = rasterize(&ctx, v, &RasterOptions::default()).unwrap();
    assert_eq!(a, b);
    oxi_render::pdf::encode(&ctx, &pages).unwrap();
    oxi_render::svg::encode(&ctx, v).unwrap();
}
