//! Raster-to-SVG tracing: `image.trace` and the `image.encode.svg` edge.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::event::{Event, Reporter};
use oxi_core::format::{PNG, SVG};
use oxi_core::ir::{Frame, PixelFormat, Raster};
use oxi_core::{Blob, CancelToken, ErrorKind, Kind, Limits, Value};
use serde_json::json;
use std::sync::Arc;

const W: u32 = 64;
const H: u32 = 64;
const RED: [u8; 3] = [220, 30, 30];
const BLUE: [u8; 3] = [20, 40, 200];
const WHITE: [u8; 3] = [255, 255, 255];

/// White canvas with a red disc (top left) and a blue square (bottom right).
fn shapes() -> Raster {
    let mut data = Vec::with_capacity((W * H * 3) as usize);
    for y in 0..H {
        for x in 0..W {
            let (dx, dy) = (x as i32 - 20, y as i32 - 20);
            let px = if dx * dx + dy * dy <= 13 * 13 {
                RED
            } else if (36..58).contains(&x) && (36..58).contains(&y) {
                BLUE
            } else {
                WHITE
            };
            data.extend_from_slice(&px);
        }
    }
    Raster::still(W, H, PixelFormat::Rgb8, data)
}

fn trace(ctx: &oxi_core::Ctx, r: &Raster, opts: serde_json::Value) -> oxi_core::Result<String> {
    let blob = run1(ctx, "image.trace", r.clone().into(), opts)?.into_blob()?;
    assert_eq!(blob.format, Some(SVG));
    Ok(String::from_utf8(blob.data.to_vec()).unwrap())
}

fn assert_svg(svg: &str, what: &str) {
    assert!(svg.contains("<svg"), "{what}: not SVG: {svg}");
    assert!(svg.contains("<path"), "{what}: no paths: {svg}");
    assert!(
        svg.contains(&format!("width=\"{W}\"")) && svg.contains(&format!("height=\"{H}\"")),
        "{what}: wrong size"
    );
    assert!(svg.trim_end().ends_with("</svg>"), "{what}: unterminated");
}

fn pixel(r: &Raster, x: u32, y: u32) -> [u8; 4] {
    assert_eq!(r.format, PixelFormat::Rgba8);
    let i = ((y * r.width + x) * 4) as usize;
    let d = &r.frames[0].data;
    [d[i], d[i + 1], d[i + 2], d[i + 3]]
}

fn near(a: [u8; 4], b: [u8; 3]) -> bool {
    a[3] > 200 && a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 40)
}

fn render(svg: &str) -> Raster {
    let ctx = ctx();
    let blob = Blob::new(svg.as_bytes().to_vec(), SVG);
    let r = decode(&ctx, &blob, "svg").unwrap();
    raster_rgba8(&ctx, r)
}

fn raster_rgba8(ctx: &oxi_core::Ctx, r: Raster) -> Raster {
    if r.format == PixelFormat::Rgba8 {
        return r;
    }
    run1(
        ctx,
        "image.color-convert",
        r.into(),
        json!({"space": "rgb", "depth": "8", "alpha": "add"}),
    )
    .unwrap()
    .into_raster()
    .unwrap()
}

// ------------------------------------------------------------ options

#[test]
fn every_preset_and_override_produces_paths() {
    let ctx = ctx();
    let r = shapes();
    let cases = [
        json!({}),
        json!({"preset": "poster"}),
        json!({"preset": "bw"}),
        json!({"preset": "photo"}),
        json!({"mode": "color"}),
        json!({"mode": "binary"}),
        json!({"mode": "watershed"}),
        json!({"hierarchical": "cutout"}),
        json!({"hierarchical": "stacked"}),
        json!({"curve": "polygon"}),
        json!({"curve": "pixel"}),
        json!({"curve": "spline", "simplify": 1.5}),
        json!({"max_colors": 3}),
        json!({"filter_speckle": 0, "color_precision": 4, "corner_threshold": 90, "path_precision": 0}),
        json!({"preset": "photo", "hierarchical": "cutout", "curve": "polygon", "max_colors": 256}),
    ];
    for opts in cases {
        let svg = trace(&ctx, &r, opts.clone()).unwrap();
        assert_svg(&svg, &opts.to_string());
    }
}

#[test]
fn poster_keeps_both_colours_and_bw_is_monochrome() {
    let ctx = ctx();
    let poster = trace(&ctx, &shapes(), json!({})).unwrap();
    let lower = poster.to_ascii_lowercase();
    assert!(lower.contains("#dc1e1e"), "red missing: {poster}");
    assert!(lower.contains("#1428c8"), "blue missing: {poster}");

    let bw = trace(&ctx, &shapes(), json!({"preset": "bw"})).unwrap();
    let lower = bw.to_ascii_lowercase();
    assert!(!lower.contains("#dc1e1e") && !lower.contains("#1428c8"));
}

#[test]
fn pixel_curves_have_no_beziers_and_polygon_is_smaller_than_pixel() {
    let ctx = ctx();
    let pixel = trace(&ctx, &shapes(), json!({"curve": "pixel"})).unwrap();
    let polygon = trace(&ctx, &shapes(), json!({"curve": "polygon"})).unwrap();
    let spline = trace(&ctx, &shapes(), json!({"curve": "spline"})).unwrap();
    let d_attrs = |s: &str| -> String {
        s.split("d=\"")
            .skip(1)
            .filter_map(|p| p.split('"').next())
            .collect::<Vec<_>>()
            .join(" ")
    };
    assert!(
        !d_attrs(&pixel).contains(['C', 'c']),
        "pixel mode has curves"
    );
    assert!(
        d_attrs(&spline).contains(['C', 'c']),
        "spline mode has no curves"
    );
    assert!(
        polygon.len() < pixel.len(),
        "polygon not simpler than pixel"
    );
}

#[test]
fn max_colors_limits_the_palette() {
    let ctx = ctx();
    let svg = trace(&ctx, &smooth(64, 64), json!({"max_colors": 2})).unwrap();
    let mut fills: Vec<&str> = svg
        .split("fill=\"")
        .skip(1)
        .filter_map(|p| p.split('"').next())
        .collect();
    fills.sort_unstable();
    fills.dedup();
    assert!(!fills.is_empty() && fills.len() <= 2, "fills: {fills:?}");
}

#[test]
fn out_of_range_and_unknown_options_are_rejected() {
    let ctx = ctx();
    for bad in [
        json!({"preset": "comic"}),
        json!({"mode": "laser"}),
        json!({"curve": "bezier"}),
        json!({"hierarchical": "flat"}),
        json!({"filter_speckle": 129}),
        json!({"color_precision": 0}),
        json!({"color_precision": 9}),
        json!({"corner_threshold": 181}),
        json!({"path_precision": 9}),
        json!({"max_colors": 1}),
        json!({"max_colors": 257}),
        json!({"simplify": 20.5}),
        json!({"simplify": -1.0}),
    ] {
        let err = trace(&ctx, &shapes(), bad.clone()).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Usage, "{bad}: {err:?}");
    }
}

// ------------------------------------------------------------ round trip

#[test]
fn traced_svg_renders_back_with_matching_size_and_colours() {
    let ctx = ctx();
    for opts in [
        json!({}),
        json!({"hierarchical": "cutout"}),
        json!({"curve": "polygon"}),
        json!({"curve": "pixel"}),
    ] {
        let svg = trace(&ctx, &shapes(), opts.clone()).unwrap();
        let back = render(&svg);
        assert_eq!((back.width, back.height), (W, H), "{opts}");
        assert!(near(pixel(&back, 20, 20), RED), "{opts}: disc centre");
        assert!(near(pixel(&back, 47, 47), BLUE), "{opts}: square centre");
        assert!(near(pixel(&back, 60, 4), WHITE), "{opts}: background");
    }
}

#[test]
fn bw_round_trip_is_dark_shapes_on_light_ground() {
    let ctx = ctx();
    let svg = trace(&ctx, &shapes(), json!({"preset": "bw"})).unwrap();
    let back = render(&svg);
    assert_eq!((back.width, back.height), (W, H));
    let p = pixel(&back, 47, 47);
    assert!(p[3] > 200 && p[0] < 80 && p[1] < 80 && p[2] < 80, "{p:?}");
    let bg = pixel(&back, 60, 4);
    assert!(bg[3] == 0 || bg[0] > 200, "{bg:?}");
}

// ------------------------------------------------------------ encoder edge

#[test]
fn encode_svg_from_png_bytes() {
    let ctx = ctx();
    let png = encode(&ctx, &shapes(), "png", json!({}));
    let raster = decode(&ctx, &png, "png").unwrap();
    let blob = run1(&ctx, "image.encode.svg", raster.into(), json!({}))
        .unwrap()
        .into_blob()
        .unwrap();
    assert_eq!(blob.format, Some(SVG));
    let svg = String::from_utf8(blob.data.to_vec()).unwrap();
    assert_svg(&svg, "encode.svg");
    // Defaults equal image.trace's defaults (poster, colour splines).
    assert_eq!(svg, trace(&ctx, &shapes(), json!({})).unwrap());
}

#[test]
fn encode_svg_is_a_lossy_planner_edge() {
    let reg = registry();
    let tool = reg.get("image.encode.svg").unwrap();
    assert!(tool.signature().is_edge());
    assert!(tool.estimate(None).lossy);
    assert!(reg.get("image.trace").unwrap().estimate(None).lossy);
    assert!(!reg.get("image.trace").unwrap().signature().is_edge());

    // With only the image family, png -> svg traces.
    let route = oxi_core::planner::plan(&reg, Kind::Format(PNG), Kind::Format(SVG)).unwrap();
    assert_eq!(route.steps, vec!["image.decode.png", "image.encode.svg"]);
    assert!(route.lossy);
    // svg -> png still renders, never through the tracer.
    let back = oxi_core::planner::plan(&reg, Kind::Format(SVG), Kind::Format(PNG)).unwrap();
    assert_eq!(back.steps, vec!["image.decode.svg", "image.encode.png"]);
}

#[test]
fn deterministic_output() {
    let ctx = ctx();
    let a = trace(&ctx, &shapes(), json!({"hierarchical": "cutout"})).unwrap();
    let b = trace(&ctx, &shapes(), json!({"hierarchical": "cutout"})).unwrap();
    assert_eq!(a, b);
}

// ------------------------------------------------------------ pixel formats

#[test]
fn every_pixel_format_traces() {
    let ctx = ctx();
    for format in [
        PixelFormat::L8,
        PixelFormat::La8,
        PixelFormat::Rgb8,
        PixelFormat::Rgba8,
        PixelFormat::L16,
        PixelFormat::La16,
        PixelFormat::Rgb16,
        PixelFormat::Rgba16,
        PixelFormat::RgbF32,
        PixelFormat::RgbaF32,
    ] {
        let svg = trace(&ctx, &pattern(24, 16, format), json!({"max_colors": 8})).unwrap();
        assert!(
            svg.contains("<svg") && svg.contains("width=\"24\""),
            "{format:?}"
        );
    }
}

#[test]
fn tiny_flat_and_transparent_images_do_not_panic() {
    let ctx = ctx();
    let one = Raster::still(1, 1, PixelFormat::Rgb8, vec![10, 20, 30]);
    assert!(trace(&ctx, &one, json!({})).unwrap().contains("<svg"));
    let flat = Raster::still(8, 8, PixelFormat::Rgb8, vec![200; 8 * 8 * 3]);
    assert!(
        trace(&ctx, &flat, json!({"preset": "bw"}))
            .unwrap()
            .contains("<svg")
    );
    let clear = Raster::still(16, 16, PixelFormat::Rgba8, vec![0; 16 * 16 * 4]);
    // Fully transparent input used to divide by zero inside vtracer's
    // colour clustering; it now yields an empty canvas of the right size.
    for opts in [
        json!({}),
        json!({"hierarchical": "cutout"}),
        json!({"mode": "watershed"}),
        json!({"preset": "bw"}),
    ] {
        let svg = trace(&ctx, &clear, opts.clone()).unwrap();
        assert!(svg.contains("width=\"16\" height=\"16\""), "{opts}: {svg}");
        assert!(!svg.contains("<path"), "{opts}: {svg}");
        assert_eq!(render(&svg).width, 16);
    }
    let mut sparse = vec![0u8; 16 * 16 * 4];
    sparse[..4].copy_from_slice(&[255, 0, 0, 255]);
    let sparse = Raster::still(16, 16, PixelFormat::Rgba8, sparse);
    for opts in [
        json!({}),
        json!({"hierarchical": "cutout"}),
        json!({"filter_speckle": 0}),
    ] {
        assert!(trace(&ctx, &sparse, opts).unwrap().contains("<svg"));
    }
    let line = Raster::still(32, 1, PixelFormat::L8, (0..32).map(|i| i * 8).collect());
    assert!(
        trace(&ctx, &line, json!({"curve": "pixel"}))
            .unwrap()
            .contains("<svg")
    );
}

#[test]
fn only_the_first_frame_is_traced_with_a_warning() {
    let (ctx, events) = ctx_with_events();
    let mut r = shapes();
    let second = vec![0u8; (W * H * 3) as usize];
    r.frames.push(Frame {
        data: second,
        delay_ms: 100,
    });
    r.frames[0].delay_ms = 100;
    let svg = trace(&ctx, &r, json!({})).unwrap();
    assert!(svg.to_ascii_lowercase().contains("#dc1e1e"));
    assert!(
        events
            .warnings()
            .contains(&"W-IMAGE-FRAMES-DROPPED".to_string())
    );
    assert!(events.progress_count() > 0, "no progress events");
}

// ------------------------------------------------------------ hostile

#[test]
fn malformed_raster_is_an_error() {
    let ctx = ctx();
    let mut r = shapes();
    r.frames[0].data.truncate(10);
    let err = trace(&ctx, &r, json!({})).unwrap_err();
    assert!(err.code.starts_with("E-"), "{err:?}");

    let empty = Raster {
        frames: Vec::new(),
        ..shapes()
    };
    assert!(trace(&ctx, &empty, json!({})).is_err());
    let zero = Raster::still(0, 0, PixelFormat::Rgb8, Vec::new());
    assert!(trace(&ctx, &zero, json!({})).is_err());
}

#[test]
fn wrong_input_kind_is_an_error() {
    let ctx = ctx();
    let blob: Value = Blob::new(b"not an image".to_vec(), PNG).into();
    let err = run1(&ctx, "image.encode.svg", blob, json!({})).unwrap_err();
    assert!(err.code.starts_with("E-"), "{err:?}");
}

#[test]
fn pixel_limit_is_enforced() {
    let mut ctx = ctx();
    ctx.limits = Limits {
        max_pixels: 100,
        ..Limits::default()
    };
    let err = trace(&ctx, &shapes(), json!({})).unwrap_err();
    assert_eq!(err.code, "E-LIMIT-PIXELS");
}

#[test]
fn output_limit_is_enforced() {
    let mut ctx = ctx();
    ctx.limits = Limits {
        max_decompressed_bytes: 64,
        ..Limits::default()
    };
    let err = trace(&ctx, &shapes(), json!({})).unwrap_err();
    assert_eq!(err.code, "E-LIMIT-OUTPUT");
}

// ------------------------------------------------------------ cancellation

#[test]
fn pre_cancelled_ctx_returns_cancelled() {
    let ctx = ctx();
    ctx.cancel.cancel();
    for id in ["image.trace", "image.encode.svg"] {
        let err = run1(&ctx, id, shapes().into(), json!({})).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Cancelled, "{id}");
        assert_eq!(err.code, "E-CANCELLED", "{id}");
    }
}

/// Cancels the run when the first progress event arrives.
struct CancelOnProgress(CancelToken);

impl Reporter for CancelOnProgress {
    fn emit(&self, event: Event) {
        if matches!(event, Event::Progress { .. }) {
            self.0.cancel();
        }
    }
}

#[test]
fn cancelling_mid_run_stops_vtracer() {
    let mut ctx = ctx();
    ctx.reporter = Arc::new(CancelOnProgress(ctx.cancel.clone()));
    let big = Raster::still(128, 128, PixelFormat::Rgb8, noise(128 * 128 * 3, 7));
    let err = trace(&ctx, &big, json!({})).unwrap_err();
    assert_eq!(err.code, "E-CANCELLED", "{err:?}");
}

#[test]
fn deadline_mid_run_reports_time_limit() {
    let mut ctx = ctx();
    let calls = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let seen = calls.clone();
    // Expires after the pre-flight checks, during tracing.
    ctx.deadline = Some(Arc::new(move || {
        seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed) >= 2
    }));
    let big = Raster::still(128, 128, PixelFormat::Rgb8, noise(128 * 128 * 3, 9));
    let err = trace(&ctx, &big, json!({})).unwrap_err();
    assert_eq!(err.code, "E-LIMIT-TIME", "{err:?}");
    assert!(calls.load(std::sync::atomic::Ordering::Relaxed) >= 3);
}

/// Two-colour stripes, `w` x `h`, as RGB8.
fn stripes(w: u32, h: u32) -> Raster {
    let mut data = Vec::with_capacity((w * h * 3) as usize);
    for _y in 0..h {
        for x in 0..w {
            data.extend_from_slice(if (x / 8) % 2 == 0 { &RED } else { &WHITE });
        }
    }
    Raster::still(w, h, PixelFormat::Rgb8, data)
}

#[test]
fn sides_past_vtracer_overflow_are_refused_not_emptied() {
    let c = ctx();
    // vtracer squares coordinates in i32: 46,342 px overflowed and, in
    // release builds, silently produced an SVG with no paths.
    for (w, h) in [(46_342, 2), (2, 46_342)] {
        let err = trace(&c, &stripes(w, h), json!({})).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Limit, "{w}x{h}: {err}");
        assert_eq!(err.code, "E-LIMIT-TRACE", "{w}x{h}");
        assert!(err.hint.as_deref().unwrap_or("").contains("resize"));
    }
    // The largest safe side still traces.
    let svg = trace(&c, &stripes(46_340, 2), json!({})).unwrap();
    assert!(svg.contains("<path"), "46340x2 lost its paths");
}

#[test]
fn megapixel_cap_bounds_tracing_memory() {
    let c = ctx();
    // 4097 x 4096 is one row over the 16.7 MP tracing cap; at full
    // resolution it is refused before any conversion or allocation by vtracer.
    let err = trace(&c, &stripes(4097, 4096), json!({"max_pixels": 0})).unwrap_err();
    assert_eq!(err.code, "E-LIMIT-TRACE");
}

// ------------------------------------------------------------ downscaling

/// `w` x `h` photo-like test card: noisy diagonal gradient with a disc and
/// a bar. The sensor-like noise is what makes full-resolution tracing slow.
fn big_card(w: u32, h: u32) -> Raster {
    let grain = noise((w * h) as usize, 11);
    let mut data = Vec::with_capacity((w * h * 3) as usize);
    for y in 0..h {
        for x in 0..w {
            let (cx, cy) = (x as i64 - i64::from(w / 3), y as i64 - i64::from(h / 2));
            let r = i64::from(h / 4);
            let px = if cx * cx + cy * cy <= r * r {
                RED
            } else if x > w * 2 / 3 && (h / 4..h * 3 / 4).contains(&y) {
                BLUE
            } else {
                let n = grain[(y * w + x) as usize] % 24;
                let g = ((x + y) * 200 / (w + h)) as u8 + n;
                [g, g / 2 + n, 255 - g]
            };
            data.extend_from_slice(&px);
        }
    }
    Raster::still(w, h, PixelFormat::Rgb8, data)
}

fn has_attr(svg: &str, attr: &str) -> bool {
    svg.lines()
        .find(|l| l.starts_with("<svg"))
        .is_some_and(|l| l.contains(attr))
}

#[test]
fn large_image_is_traced_downscaled_at_full_size() {
    let (ctx, events) = ctx_with_events();
    let r = big_card(3000, 2000);
    let start = std::time::Instant::now();
    let svg = trace(&ctx, &r, json!({})).unwrap();
    let took = start.elapsed();
    assert!(
        events
            .warnings()
            .contains(&"W-IMAGE-TRACE-DOWNSCALED".to_string())
    );
    assert!(has_attr(
        &svg,
        "width=\"3000\" height=\"2000\" viewBox=\"0 0 3000 2000\""
    ));
    assert!(svg.contains("<g transform=\"scale("), "no scaling group");
    assert!(svg.contains("<path"));
    // Full resolution (max_pixels=0) took ~107 s in a debug build, ~24 s now.
    // Loose: about 24 s alone in debug; full resolution took over 100 s.
    assert!(took.as_secs() < 300, "took {took:?}");
    // Renders back at the original size with the disc and bar in place.
    let back = render(&svg);
    assert_eq!((back.width, back.height), (3000, 2000));
    assert!(near(pixel(&back, 1000, 1000), RED));
    assert!(near(pixel(&back, 2500, 1000), BLUE));
}

#[test]
fn max_pixels_controls_downscaling() {
    // A tiny budget downscales even a small image; the output keeps its size.
    let (ctx, events) = ctx_with_events();
    let svg = trace(&ctx, &shapes(), json!({"max_pixels": 1024})).unwrap();
    assert!(
        events
            .warnings()
            .contains(&"W-IMAGE-TRACE-DOWNSCALED".to_string())
    );
    assert!(has_attr(&svg, &format!("viewBox=\"0 0 {W} {H}\"")));
    assert_svg(&svg, "downscaled");
    // 0 traces at full resolution, without a warning.
    let (ctx, events) = ctx_with_events();
    let full = trace(&ctx, &shapes(), json!({"max_pixels": 0})).unwrap();
    assert!(
        !events
            .warnings()
            .contains(&"W-IMAGE-TRACE-DOWNSCALED".to_string())
    );
    assert!(!full.contains("transform="));
    assert_svg(&full, "full");
    // Out of range is a usage error.
    assert!(trace(&ctx, &shapes(), json!({"max_pixels": 16_777_217})).is_err());
}

#[test]
fn small_image_is_untouched_by_default() {
    let (ctx, events) = ctx_with_events();
    let default = trace(&ctx, &shapes(), json!({})).unwrap();
    assert!(
        !events
            .warnings()
            .contains(&"W-IMAGE-TRACE-DOWNSCALED".to_string())
    );
    let full = trace(&ctx, &shapes(), json!({"max_pixels": 0})).unwrap();
    assert_eq!(default, full);
}

#[test]
fn hostile_long_strips_are_refused_not_panicking() {
    let c = ctx();
    // 20 MP in one row: still far past vtracer's side limit after downscaling.
    for (w, h) in [(20_000_000, 1), (1, 20_000_000)] {
        let err = trace(&c, &stripes(w, h), json!({})).unwrap_err();
        assert_eq!(err.code, "E-LIMIT-TRACE", "{w}x{h}");
    }
}

/// Benchmark of the old behaviour (full resolution); run with `--ignored`.
#[test]
#[ignore]
fn full_resolution_large_trace_timing() {
    let ctx = ctx();
    let start = std::time::Instant::now();
    let svg = trace(&ctx, &big_card(3000, 2000), json!({"max_pixels": 0})).unwrap();
    eprintln!("full-resolution 3000x2000: {:?}", start.elapsed());
    assert!(svg.contains("<path"));
}
