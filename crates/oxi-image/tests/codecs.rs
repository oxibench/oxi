//! Codec round trips, metadata preservation and determinism.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::Bytes;
use oxi_core::ir::{Frame, PixelFormat, Raster};
use serde_json::json;

fn lossless_round_trip(format: &str, pf: PixelFormat) {
    let ctx = ctx();
    let r = pattern(23, 17, pf);
    let blob = encode(&ctx, &r, format, json!({}));
    assert_eq!(blob.format, Some(fmt(format)));
    let back = decode(&ctx, &blob, format).unwrap();
    assert_eq!((back.width, back.height), (23, 17), "{format}");
    assert_eq!(back.format, pf, "{format} pixel format");
    assert_eq!(
        back.frames[0].data, r.frames[0].data,
        "{format} {pf:?} pixels differ"
    );
}

#[test]
fn png_round_trips_are_identical() {
    for pf in [
        PixelFormat::L8,
        PixelFormat::La8,
        PixelFormat::Rgb8,
        PixelFormat::Rgba8,
        PixelFormat::L16,
        PixelFormat::La16,
        PixelFormat::Rgb16,
        PixelFormat::Rgba16,
    ] {
        lossless_round_trip("png", pf);
    }
}

#[test]
fn png_to_raster_to_png_keeps_pixels() {
    let ctx = ctx();
    let first = encode(&ctx, &pattern(9, 9, PixelFormat::Rgba16), "png", json!({}));
    let r = decode(&ctx, &first, "png").unwrap();
    let second = encode(&ctx, &r, "png", json!({}));
    let again = decode(&ctx, &second, "png").unwrap();
    assert_eq!(r.frames[0].data, again.frames[0].data);
}

#[test]
fn qoi_bmp_webp_tiff_round_trips_are_identical() {
    lossless_round_trip("qoi", PixelFormat::Rgb8);
    lossless_round_trip("qoi", PixelFormat::Rgba8);
    lossless_round_trip("bmp", PixelFormat::Rgb8);
    lossless_round_trip("bmp", PixelFormat::Rgba8);
    lossless_round_trip("webp", PixelFormat::Rgb8);
    lossless_round_trip("webp", PixelFormat::Rgba8);
    lossless_round_trip("tiff", PixelFormat::L8);
    lossless_round_trip("tiff", PixelFormat::Rgb8);
    lossless_round_trip("tiff", PixelFormat::Rgba8);
    lossless_round_trip("tiff", PixelFormat::L16);
    lossless_round_trip("tiff", PixelFormat::Rgb16);
    lossless_round_trip("tiff", PixelFormat::Rgba16);
}

#[test]
fn ico_round_trip_is_identical() {
    lossless_round_trip("ico", PixelFormat::Rgba8);
}

#[test]
fn jpeg_round_trip_is_close_and_quality_matters() {
    let ctx = ctx();
    let r = smooth(64, 48);
    let hi = encode(&ctx, &r, "jpeg", json!({"q": 95}));
    let lo = encode(&ctx, &r, "jpeg", json!({"quality": 10}));
    assert!(lo.data.len() < hi.data.len());
    let back = decode(&ctx, &hi, "jpeg").unwrap();
    assert_eq!(
        (back.width, back.height, back.format),
        (64, 48, PixelFormat::Rgb8)
    );
    assert!(mad(&back.frames[0].data, &r.frames[0].data) < 3.0);
    let tool = ctx.registry.get("image.encode.jpeg").unwrap();
    assert!(tool.estimate(None).lossy);
    assert!(
        !ctx.registry
            .get("image.encode.png")
            .unwrap()
            .estimate(None)
            .lossy
    );
    assert_eq!(
        tool.options()
            .resolve(json!({"q": 0}).as_object().unwrap())
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
}

#[test]
fn jpeg_flattens_alpha_and_reduces_depth_with_warnings() {
    let (ctx, events) = ctx_with_events();
    let r = pattern(8, 8, PixelFormat::Rgba16);
    let blob = encode(&ctx, &r, "jpeg", json!({}));
    assert!(decode(&ctx, &blob, "jpeg").is_ok());
    let w = events.warnings();
    assert!(w.contains(&"W-IMAGE-ALPHA-DROPPED".to_string()), "{w:?}");
    assert!(w.contains(&"W-IMAGE-DEPTH-REDUCED".to_string()), "{w:?}");
}

#[test]
fn gray_jpeg_stays_gray() {
    let ctx = ctx();
    let blob = encode(&ctx, &pattern(16, 16, PixelFormat::L8), "jpeg", json!({}));
    assert_eq!(decode(&ctx, &blob, "jpeg").unwrap().format, PixelFormat::L8);
}

fn animation(frames: usize) -> Raster {
    let colors = [[255u8, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 128]];
    let mut r = Raster::still(6, 4, PixelFormat::Rgba8, Vec::new());
    r.frames = (0..frames)
        .map(|i| Frame {
            data: colors[i % 3].repeat(24),
            delay_ms: 50 + i as u32 * 10,
        })
        .collect();
    r.loop_count = 3;
    r
}

#[test]
fn animated_gif_round_trip() {
    let ctx = ctx();
    let r = animation(3);
    let blob = encode(&ctx, &r, "gif", json!({}));
    let back = decode(&ctx, &blob, "gif").unwrap();
    assert_eq!(back.frames.len(), 3);
    assert_eq!(back.loop_count, 3);
    assert_eq!(back.frames[1].delay_ms, 60);
    assert_eq!(&back.frames[0].data[..4], &[255, 0, 0, 255]);
    assert_eq!(&back.frames[1].data[..4], &[0, 255, 0, 255]);
    assert!(
        ctx.registry
            .get("image.encode.gif")
            .unwrap()
            .estimate(None)
            .lossy
    );
}

#[test]
fn animated_webp_round_trip_is_lossless() {
    let ctx = ctx();
    let r = animation(3);
    let blob = encode(&ctx, &r, "webp", json!({}));
    let back = decode(&ctx, &blob, "webp").unwrap();
    assert_eq!(back.frames.len(), 3);
    assert_eq!(back.loop_count, 3);
    for (a, b) in back.frames.iter().zip(&r.frames) {
        assert_eq!(a.data, b.data);
        assert_eq!(a.delay_ms, b.delay_ms);
    }
}

#[test]
fn apng_round_trip_is_lossless() {
    let ctx = ctx();
    let r = animation(3);
    let blob = encode(&ctx, &r, "png", json!({}));
    let back = decode(&ctx, &blob, "png").unwrap();
    assert_eq!(back.frames.len(), 3);
    assert_eq!(back.loop_count, 3);
    for (a, b) in back.frames.iter().zip(&r.frames) {
        assert_eq!(a.data, b.data);
        assert_eq!(a.delay_ms, b.delay_ms);
    }
}

#[test]
fn tiff_writes_one_page_per_frame() {
    let ctx = ctx();
    let blob = encode(&ctx, &animation(2), "tiff", json!({}));
    let report = probe(&ctx, &blob).unwrap();
    assert_eq!(report.details["image"]["frames"], 2);
}

#[test]
fn avif_round_trip_is_close() {
    let ctx = ctx();
    let r = smooth(32, 24);
    let blob = encode(&ctx, &r, "avif", json!({"quality": 90, "speed": 10}));
    assert!(blob.data.len() > 20);
    let back = decode(&ctx, &blob, "avif").unwrap();
    assert_eq!((back.width, back.height), (32, 24));
    // ravif writes 10-bit AV1, which the decoder widens to 16-bit RGB.
    let rgb: Vec<u8> = match back.format {
        PixelFormat::Rgb8 => back.frames[0].data.clone(),
        PixelFormat::Rgb16 => back.frames[0]
            .data
            .chunks(2)
            .map(|c| (u16::from_ne_bytes([c[0], c[1]]) >> 8) as u8)
            .collect(),
        other => panic!("unexpected AVIF pixel format {other:?}"),
    };
    assert!(
        mad(&rgb, &r.frames[0].data) < 8.0,
        "mad {}",
        mad(&rgb, &r.frames[0].data)
    );
    assert!(
        ctx.registry
            .get("image.encode.avif")
            .unwrap()
            .estimate(None)
            .lossy
    );
}

#[cfg(feature = "heic")]
#[test]
fn heic_decodes_with_the_pure_rust_decoder() {
    let ctx = ctx();
    let r = smooth(32, 32);
    let rgba: Vec<u16> = r.frames[0]
        .data
        .chunks(3)
        .flat_map(|p| [u16::from(p[0]), u16::from(p[1]), u16::from(p[2]), 255])
        .collect();
    let img = heifer::Image::new(32, 32, 8, false, rgba);
    let heic = heifer::encode(&img, &heifer::EncodeOptions::default()).unwrap();
    let blob = oxi_core::Blob::new(heic, fmt("heic"));
    let back = decode(&ctx, &blob, "heic").unwrap();
    assert_eq!((back.width, back.height), (32, 32));
    let rgb: Vec<u8> = match back.format {
        PixelFormat::Rgb8 => back.frames[0].data.clone(),
        PixelFormat::Rgba8 => back.frames[0]
            .data
            .chunks(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect(),
        other => panic!("unexpected {other:?}"),
    };
    assert!(mad(&rgb, &r.frames[0].data) < 10.0);
}

#[test]
fn svg_decoder_takes_size_options() {
    let ctx = ctx();
    let svg = oxi_core::Blob::new(
        &br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 5"><rect width="10" height="5" fill="#00f"/></svg>"##[..],
        fmt("svg"),
    );
    let r = run1(
        &ctx,
        "image.decode.svg",
        svg.clone().into(),
        json!({"width": 100}),
    )
    .unwrap()
    .into_raster()
    .unwrap();
    assert_eq!((r.width, r.height), (100, 50));
    assert_eq!(&r.frames[0].data[..4], &[0, 0, 255, 255]);
    let r = run1(
        &ctx,
        "image.decode.svg",
        svg.into(),
        json!({"height": 10, "dpi": 300}),
    )
    .unwrap()
    .into_raster()
    .unwrap();
    assert_eq!((r.width, r.height), (20, 10));
}

fn with_meta(mut r: Raster) -> Raster {
    r.icc = Some(Bytes::from(
        moxcms::ColorProfile::new_display_p3().encode().unwrap(),
    ));
    r.exif = Some(Bytes::from(exif_block(Some(1), true)));
    r.xmp = Some(Bytes::from_static(
        b"<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF/></x:xmpmeta>",
    ));
    r.dpi = Some((300.0, 150.0));
    r
}

#[test]
fn metadata_survives_png_jpeg_webp() {
    let ctx = ctx();
    let r = with_meta(pattern(16, 16, PixelFormat::Rgb8));
    for format in ["png", "jpeg", "webp"] {
        let blob = encode(&ctx, &r, format, json!({}));
        let back = decode(&ctx, &blob, format).unwrap();
        assert_eq!(back.icc, r.icc, "{format} ICC");
        assert_eq!(back.exif, r.exif, "{format} EXIF");
        assert_eq!(back.xmp, r.xmp, "{format} XMP");
        if format != "webp" {
            let (x, y) = back.dpi.unwrap();
            assert!(
                (x - 300.0).abs() < 1.0 && (y - 150.0).abs() < 1.0,
                "{format} dpi {x} {y}"
            );
        }
    }
}

#[test]
fn metadata_survives_tiff_and_bmp_dpi() {
    let ctx = ctx();
    let r = with_meta(pattern(16, 16, PixelFormat::Rgb16));
    let blob = encode(&ctx, &r, "tiff", json!({}));
    let back = decode(&ctx, &blob, "tiff").unwrap();
    assert_eq!(back.format, PixelFormat::Rgb16);
    assert_eq!(back.icc, r.icc);
    assert_eq!(back.xmp, r.xmp);
    assert_eq!(back.dpi, Some((300.0, 150.0)));
    let bmp = encode(&ctx, &r, "bmp", json!({}));
    let (x, _) = decode(&ctx, &bmp, "bmp").unwrap().dpi.unwrap();
    assert!((x - 300.0).abs() < 1.0);
}

#[test]
fn strip_metadata_context_drops_exif_and_converts_icc() {
    let mut ctx = ctx();
    ctx.strip_metadata = true;
    let mut r = with_meta(pattern(8, 4, PixelFormat::Rgb8));
    r.exif = Some(Bytes::from(exif_block(Some(6), true)));
    for format in ["png", "jpeg", "webp", "avif"] {
        let blob = encode(&ctx, &r, format, json!({"speed": 10}));
        assert!(
            !contains(&blob.data, b"Test Artist"),
            "{format} still has EXIF"
        );
        assert!(!contains(&blob.data, b"xmpmeta"), "{format} still has XMP");
        if format == "png" {
            let back = decode(&ctx, &blob, format).unwrap();
            assert!(back.exif.is_none() && back.icc.is_none() && back.xmp.is_none());
            // Orientation 6 was baked into the pixels.
            assert_eq!((back.width, back.height), (4, 8));
        }
    }
}

#[test]
fn encoders_are_deterministic() {
    let ctx = ctx();
    let still = with_meta(pattern(20, 12, PixelFormat::Rgba8));
    for format in [
        "png", "jpeg", "webp", "gif", "tiff", "bmp", "ico", "qoi", "avif",
    ] {
        let a = encode(&ctx, &still, format, json!({"speed": 10}));
        let b = encode(&ctx, &still, format, json!({"speed": 10}));
        assert_eq!(a.data, b.data, "{format} is not deterministic");
    }
    for format in ["png", "webp", "gif"] {
        let a = encode(&ctx, &animation(3), format, json!({}));
        let b = encode(&ctx, &animation(3), format, json!({}));
        assert_eq!(a.data, b.data, "animated {format} is not deterministic");
    }
}

#[test]
fn every_codec_is_registered_with_the_right_signature() {
    let reg = registry();
    for f in [
        "png", "jpeg", "webp", "gif", "tiff", "bmp", "ico", "qoi", "avif", "svg",
    ] {
        let d = reg.get(&format!("image.decode.{f}")).unwrap();
        assert_eq!(
            d.signature(),
            oxi_core::Signature::decode(fmt(f), oxi_core::IrKind::Raster)
        );
    }
    if cfg!(feature = "heic") {
        let d = reg.get("image.decode.heic").unwrap();
        assert_eq!(
            d.signature(),
            oxi_core::Signature::decode(fmt("heic"), oxi_core::IrKind::Raster)
        );
    } else {
        assert!(reg.get("image.decode.heic").is_none());
    }
    for f in [
        "png", "jpeg", "webp", "gif", "tiff", "bmp", "ico", "qoi", "avif",
    ] {
        let e = reg.get(&format!("image.encode.{f}")).unwrap();
        assert_eq!(
            e.signature(),
            oxi_core::Signature::encode(oxi_core::IrKind::Raster, fmt(f))
        );
    }
    assert!(reg.get("image.encode.heic").is_none());
    // SVG is written by tracing, which loses information.
    let svg = reg.get("image.encode.svg").unwrap();
    assert_eq!(
        svg.signature(),
        oxi_core::Signature::encode(oxi_core::IrKind::Raster, fmt("svg"))
    );
    assert!(svg.estimate(None).lossy);
}

#[test]
fn planner_converts_between_formats() {
    let ctx = ctx();
    let jpeg = encode(&ctx, &smooth(16, 8), "jpeg", json!({}));
    let png = ctx.to_format(jpeg.into(), fmt("png")).unwrap();
    let back = decode(&ctx, &png, "png").unwrap();
    assert_eq!((back.width, back.height), (16, 8));
}

#[test]
fn webp_encoder_takes_quality_for_lossy_output() {
    let ctx = ctx();
    let r = smooth(64, 48);
    let lossless = encode(&ctx, &r, "webp", json!({}));
    let lossy = encode(&ctx, &r, "webp", json!({"quality": 30}));
    // Lossless WebP is VP8L, lossy is VP8.
    assert!(contains(&lossless.data, b"VP8L"));
    assert!(contains(&lossy.data, b"VP8 "));
    assert!(lossy.data.len() < lossless.data.len());
    let back = decode(&ctx, &lossy, "webp").unwrap();
    assert_eq!((back.width, back.height), (64, 48));
    let alias = encode(&ctx, &r, "webp", json!({"q": 30}));
    assert_eq!(alias.data, lossy.data);
}

#[test]
fn webp_encoder_rejects_bad_quality() {
    let ctx = ctx();
    let tool = ctx.registry.get("image.encode.webp").unwrap();
    for bad in [json!({"quality": 0}), json!({"quality": 101})] {
        assert_eq!(
            tool.options()
                .resolve(bad.as_object().unwrap())
                .unwrap_err()
                .code,
            "E-OPT-RANGE"
        );
    }
    assert_eq!(
        tool.options()
            .resolve(json!({"quality": "high"}).as_object().unwrap())
            .unwrap_err()
            .code,
        "E-OPT-TYPE"
    );
}
