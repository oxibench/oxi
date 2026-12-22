//! User tools: geometry, orientation, colour, metadata, composition and the prober.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::{Frame, PixelFormat, Raster};
use oxi_core::pipeline::{ExecOptions, Pipeline, execute};
use oxi_core::{Blob, Bytes, Kind, Value};
use serde_json::json;

fn raster(v: Value) -> Raster {
    v.into_raster().unwrap()
}

/// A 3x2 RGB image whose pixels are numbered 1..=6, row by row.
fn numbered() -> Raster {
    let data = (1..=6u8).flat_map(|i| [i, i, i]).collect();
    Raster::still(3, 2, PixelFormat::Rgb8, data)
}

fn ids(r: &Raster) -> Vec<u8> {
    r.frames[0].data.chunks(3).map(|p| p[0]).collect()
}

fn oriented(o: u16) -> Raster {
    let mut r = numbered();
    r.exif = Some(Bytes::from(exif_block(Some(o), false)));
    r
}

fn orientation_of(r: &Raster) -> Option<u32> {
    let exif = exif::Reader::new()
        .read_raw(r.exif.clone()?.to_vec())
        .ok()?;
    exif.get_field(exif::Tag::Orientation, exif::In::PRIMARY)?
        .value
        .get_uint(0)
}

// ---------------------------------------------------------------- orientation

#[test]
fn auto_orient_applies_every_orientation() {
    let ctx = ctx();
    // Displayed layouts of the numbered 3x2 image for EXIF orientations 1..8.
    let expected: [(u32, u32, [u8; 6]); 8] = [
        (3, 2, [1, 2, 3, 4, 5, 6]),
        (3, 2, [3, 2, 1, 6, 5, 4]),
        (3, 2, [6, 5, 4, 3, 2, 1]),
        (3, 2, [4, 5, 6, 1, 2, 3]),
        (2, 3, [1, 4, 2, 5, 3, 6]),
        (2, 3, [4, 1, 5, 2, 6, 3]),
        (2, 3, [6, 3, 5, 2, 4, 1]),
        (2, 3, [3, 6, 2, 5, 1, 4]),
    ];
    for (i, (w, h, px)) in expected.iter().enumerate() {
        let o = i as u16 + 1;
        let out = raster(run1(&ctx, "image.auto-orient", oriented(o).into(), json!({})).unwrap());
        assert_eq!((out.width, out.height), (*w, *h), "orientation {o}");
        assert_eq!(ids(&out), px.to_vec(), "orientation {o}");
        assert_eq!(orientation_of(&out), Some(1), "orientation {o} tag reset");
    }
    // No EXIF: unchanged.
    let out = raster(run1(&ctx, "image.auto-orient", numbered().into(), json!({})).unwrap());
    assert_eq!(out, numbered());
    // Wrong kind of input is an error, not a panic.
    assert!(
        run1(
            &ctx,
            "image.auto-orient",
            Blob::new(&b"x"[..], fmt("png")).into(),
            json!({})
        )
        .is_err()
    );
}

#[test]
fn auto_orient_works_on_a_real_jpeg_and_resize_respects_it() {
    let ctx = ctx();
    let mut r = smooth(40, 20);
    r.exif = Some(Bytes::from(exif_block(Some(6), false)));
    let jpeg = encode(&ctx, &r, "jpeg", json!({}));
    let decoded = decode(&ctx, &jpeg, "jpeg").unwrap();
    assert_eq!((decoded.width, decoded.height), (40, 20));
    let resized = raster(
        run1(
            &ctx,
            "image.resize",
            decoded.clone().into(),
            json!({"width": 10}),
        )
        .unwrap(),
    );
    // Displayed size is 20x40, so width 10 gives height 20.
    assert_eq!((resized.width, resized.height), (10, 20));
    assert_eq!(orientation_of(&resized), Some(1));
    let raw = raster(
        run1(
            &ctx,
            "image.resize",
            decoded.into(),
            json!({"width": 10, "orient": false}),
        )
        .unwrap(),
    );
    assert_eq!((raw.width, raw.height), (10, 5));
}

// ---------------------------------------------------------------- resize

#[test]
fn resize_fit_modes() {
    let ctx = ctx();
    let r = pattern(40, 20, PixelFormat::Rgba8);
    let run = |o| raster(run1(&ctx, "image.resize", r.clone().into(), o).unwrap());
    let c = run(json!({"width": 10, "height": 10}));
    assert_eq!((c.width, c.height), (10, 5));
    let c = run(json!({"width": 10, "height": 10, "fit": "cover"}));
    assert_eq!((c.width, c.height), (10, 10));
    let c = run(json!({"width": 10, "height": 10, "fit": "stretch", "filter": "nearest"}));
    assert_eq!((c.width, c.height), (10, 10));
    let c = run(json!({"scale": 0.5}));
    assert_eq!((c.width, c.height), (20, 10));
    let c = run(json!({"height": 5}));
    assert_eq!((c.width, c.height), (10, 5));
    let c = run(json!({"width": 400, "no_upscale": true}));
    assert_eq!((c.width, c.height), (40, 20));
    assert_eq!(c.format, PixelFormat::Rgba8);
}

#[test]
fn resize_handles_frames_and_16_bit() {
    let (ctx, events) = ctx_with_events();
    let mut r = pattern(8, 8, PixelFormat::Rgb16);
    r.frames = vec![r.frames[0].clone(); 3];
    let out = raster(run1(&ctx, "image.resize", r.into(), json!({"width": 4})).unwrap());
    assert_eq!(out.frames.len(), 3);
    assert_eq!(out.format, PixelFormat::Rgb16);
    assert!(events.progress_count() >= 3);
}

#[test]
fn resize_rejects_bad_arguments() {
    let ctx = ctx();
    let r = pattern(8, 8, PixelFormat::Rgb8);
    assert_eq!(
        run1(&ctx, "image.resize", r.clone().into(), json!({}))
            .unwrap_err()
            .code,
        "E-IMAGE-RESIZE-ARGS"
    );
    assert_eq!(
        run1(&ctx, "image.resize", r.clone().into(), json!({"width": 0}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
    assert_eq!(
        run1(&ctx, "image.resize", r.into(), json!({"fit": "fill"}))
            .unwrap_err()
            .code,
        "E-OPT-CHOICE"
    );
    let bad = Raster::still(8, 8, PixelFormat::Rgb8, vec![0; 5]);
    assert!(run1(&ctx, "image.resize", bad.into(), json!({"width": 4})).is_err());
}

// ---------------------------------------------------------------- crop

#[test]
fn crop_is_orientation_aware() {
    let ctx = ctx();
    let out = raster(
        run1(
            &ctx,
            "image.crop",
            numbered().into(),
            json!({"x": 1, "y": 0, "width": 2, "height": 2}),
        )
        .unwrap(),
    );
    assert_eq!(ids(&out), vec![2, 3, 5, 6]);
    // Orientation 6 displays as 2x3: [4 1 / 5 2 / 6 3]; its top row is 4, 1.
    let out = raster(
        run1(
            &ctx,
            "image.crop",
            oriented(6).into(),
            json!({"width": 2, "height": 1}),
        )
        .unwrap(),
    );
    assert_eq!(ids(&out), vec![4, 1]);
    assert_eq!(
        run1(
            &ctx,
            "image.crop",
            numbered().into(),
            json!({"x": 2, "width": 2, "height": 1})
        )
        .unwrap_err()
        .code,
        "E-IMAGE-CROP-BOUNDS"
    );
    assert_eq!(
        run1(&ctx, "image.crop", numbered().into(), json!({"width": 2}))
            .unwrap_err()
            .code,
        "E-OPT-REQUIRED"
    );
}

// ---------------------------------------------------------------- rotate / flip

#[test]
fn rotate_exact_and_arbitrary() {
    let ctx = ctx();
    let out = raster(
        run1(
            &ctx,
            "image.rotate",
            numbered().into(),
            json!({"angle": 90}),
        )
        .unwrap(),
    );
    assert_eq!((out.width, out.height), (2, 3));
    assert_eq!(ids(&out), vec![4, 1, 5, 2, 6, 3]);
    let out = raster(
        run1(
            &ctx,
            "image.rotate",
            numbered().into(),
            json!({"angle": -90}),
        )
        .unwrap(),
    );
    assert_eq!(ids(&out), vec![3, 6, 2, 5, 1, 4]);
    let out = raster(
        run1(
            &ctx,
            "image.rotate",
            numbered().into(),
            json!({"angle": 180}),
        )
        .unwrap(),
    );
    assert_eq!(ids(&out), vec![6, 5, 4, 3, 2, 1]);
    let r = pattern(20, 10, PixelFormat::Rgb8);
    let out = raster(run1(&ctx, "image.rotate", r.clone().into(), json!({"angle": 30})).unwrap());
    assert!(out.width > 20 && out.height > 10);
    assert_eq!(out.format, PixelFormat::Rgba8);
    let out = raster(
        run1(
            &ctx,
            "image.rotate",
            r.into(),
            json!({"angle": 30, "background": "white", "expand": false}),
        )
        .unwrap(),
    );
    assert_eq!(
        (out.width, out.height, out.format),
        (20, 10, PixelFormat::Rgb8)
    );
    assert_eq!(
        run1(
            &ctx,
            "image.rotate",
            numbered().into(),
            json!({"angle": 400})
        )
        .unwrap_err()
        .code,
        "E-OPT-RANGE"
    );
    assert_eq!(
        run1(
            &ctx,
            "image.rotate",
            numbered().into(),
            json!({"angle": 10, "background": "nope"})
        )
        .unwrap_err()
        .code,
        "E-IMAGE-COLOR"
    );
}

#[test]
fn flip_directions() {
    let ctx = ctx();
    let h = raster(run1(&ctx, "image.flip", numbered().into(), json!({})).unwrap());
    assert_eq!(ids(&h), vec![3, 2, 1, 6, 5, 4]);
    let v = raster(
        run1(
            &ctx,
            "image.flip",
            numbered().into(),
            json!({"direction": "vertical"}),
        )
        .unwrap(),
    );
    assert_eq!(ids(&v), vec![4, 5, 6, 1, 2, 3]);
    let b = raster(
        run1(
            &ctx,
            "image.flip",
            numbered().into(),
            json!({"direction": "both"}),
        )
        .unwrap(),
    );
    assert_eq!(ids(&b), vec![6, 5, 4, 3, 2, 1]);
    assert_eq!(
        run1(
            &ctx,
            "image.flip",
            numbered().into(),
            json!({"direction": "diagonal"})
        )
        .unwrap_err()
        .code,
        "E-OPT-CHOICE"
    );
}

// ---------------------------------------------------------------- color-convert

#[test]
fn color_convert_modes() {
    let ctx = ctx();
    let r = pattern(4, 4, PixelFormat::Rgba8);
    let g = raster(
        run1(
            &ctx,
            "image.color-convert",
            r.clone().into(),
            json!({"space": "gray"}),
        )
        .unwrap(),
    );
    assert_eq!(g.format, PixelFormat::La8);
    let d = raster(
        run1(
            &ctx,
            "image.color-convert",
            r.clone().into(),
            json!({"depth": "16"}),
        )
        .unwrap(),
    );
    assert_eq!(d.format, PixelFormat::Rgba16);
    let a = raster(
        run1(
            &ctx,
            "image.color-convert",
            r.clone().into(),
            json!({"alpha": "remove", "background": "#000"}),
        )
        .unwrap(),
    );
    assert_eq!(a.format, PixelFormat::Rgb8);
    let rgb = raster(
        run1(
            &ctx,
            "image.color-convert",
            g.into(),
            json!({"space": "rgb", "alpha": "add"}),
        )
        .unwrap(),
    );
    assert_eq!(rgb.format, PixelFormat::Rgba8);

    let mut p3 = Raster::still(
        1,
        1,
        PixelFormat::Rgb16,
        [20000u16, 50000, 10000]
            .iter()
            .flat_map(|v| v.to_ne_bytes())
            .collect(),
    );
    p3.icc = Some(Bytes::from(
        moxcms::ColorProfile::new_display_p3().encode().unwrap(),
    ));
    let s = raster(
        run1(
            &ctx,
            "image.color-convert",
            p3.clone().into(),
            json!({"space": "srgb"}),
        )
        .unwrap(),
    );
    assert!(s.icc.is_none());
    assert_eq!(s.format, PixelFormat::Rgb16);
    assert_ne!(
        s.frames[0].data, p3.frames[0].data,
        "a P3 colour must change in sRGB"
    );

    let mut bad = pattern(2, 2, PixelFormat::Rgb8);
    bad.icc = Some(Bytes::from_static(b"garbage profile"));
    assert_eq!(
        run1(
            &ctx,
            "image.color-convert",
            bad.into(),
            json!({"space": "srgb"})
        )
        .unwrap_err()
        .code,
        "E-IMAGE-ICC-INVALID"
    );
}

#[test]
fn encoders_bake_orientation_where_viewers_ignore_the_tag() {
    // Orientation 6 (shown turned a quarter clockwise). JPEG and PNG viewers honour the
    // tag, so it stays; every other format gets upright pixels and the tag reset to 1.
    let ctx = ctx();
    let mut r = smooth(32, 16);
    r.exif = Some(Bytes::from(exif_block(Some(6), false)));
    for fmt in ["webp", "bmp", "gif", "tiff", "qoi"] {
        let out = decode(&ctx, &encode(&ctx, &r, fmt, json!({})), fmt).unwrap();
        assert_eq!((out.width, out.height), (16, 32), "{fmt}");
        assert!(matches!(orientation_of(&out), None | Some(1)), "{fmt}");
    }
    for fmt in ["jpeg", "png"] {
        let out = decode(&ctx, &encode(&ctx, &r, fmt, json!({})), fmt).unwrap();
        assert_eq!((out.width, out.height), (32, 16), "{fmt}");
        assert_eq!(orientation_of(&out), Some(6), "{fmt}");
    }
    // A garbage EXIF block is no orientation, not an error.
    let mut bad = smooth(8, 4);
    bad.exif = Some(Bytes::from_static(b"not a tiff header"));
    let out = decode(&ctx, &encode(&ctx, &bad, "bmp", json!({})), "bmp").unwrap();
    assert_eq!((out.width, out.height), (8, 4));
}

// ---------------------------------------------------------------- strip

fn jpeg_with_exif(ctx: &oxi_core::Ctx, orientation: Option<u16>) -> Blob {
    let mut r = smooth(32, 16);
    r.exif = Some(Bytes::from(exif_block(orientation, true)));
    r.xmp = Some(Bytes::from_static(
        b"<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"/>",
    ));
    r.icc = Some(Bytes::from(
        moxcms::ColorProfile::new_srgb().encode().unwrap(),
    ));
    let mut b = encode(ctx, &r, "jpeg", json!({}));
    b.name = Some("photo.jpg".into());
    b
}

fn scan_data(jpeg: &[u8]) -> &[u8] {
    let sos = jpeg.windows(2).position(|w| w == [0xFF, 0xDA]).unwrap();
    &jpeg[sos..]
}

#[test]
fn strip_jpeg_is_lossless_and_removes_exif() {
    let (ctx, events) = ctx_with_events();
    let input = jpeg_with_exif(&ctx, None);
    assert!(contains(&input.data, b"Exif\0\0"));
    let out = run1(&ctx, "image.strip", input.clone().into(), json!({}))
        .unwrap()
        .into_blob()
        .unwrap();
    assert!(
        !contains(&out.data, b"Exif\0\0"),
        "EXIF block still present"
    );
    assert!(!contains(&out.data, b"Test Artist"));
    assert!(!contains(&out.data, b"xmpmeta"));
    assert!(!contains(&out.data, b"ICC_PROFILE"));
    assert_eq!(
        scan_data(&out.data),
        scan_data(&input.data),
        "pixels were re-encoded"
    );
    assert_eq!(out.name.as_deref(), Some("photo.jpg"));
    assert!(
        events
            .warnings()
            .contains(&"W-IMAGE-ICC-REMOVED".to_string())
    );
    let report = probe(&ctx, &out).unwrap();
    assert!(report.flags.is_empty());
    assert_eq!(report.details["image"]["exif"], false);
}

#[test]
fn strip_keeps_orientation_and_icc_on_request() {
    let ctx = ctx();
    let input = jpeg_with_exif(&ctx, Some(6));
    let out = run1(&ctx, "image.strip", input.into(), json!({"keep_icc": true}))
        .unwrap()
        .into_blob()
        .unwrap();
    assert!(!contains(&out.data, b"Test Artist"));
    assert!(contains(&out.data, b"ICC_PROFILE"));
    let report = probe(&ctx, &out).unwrap();
    assert_eq!(report.details["image"]["orientation"], 6);
    assert_eq!(report.details["image"]["gps"], false);
}

#[test]
fn strip_png_and_webp_containers() {
    let ctx = ctx();
    let mut r = pattern(8, 8, PixelFormat::Rgba8);
    r.exif = Some(Bytes::from(exif_block(None, true)));
    r.xmp = Some(Bytes::from_static(b"<x:xmpmeta/>"));
    for f in ["png", "webp"] {
        let input = encode(&ctx, &r, f, json!({}));
        assert!(contains(&input.data, b"Test Artist"));
        let out = run1(&ctx, "image.strip", input.into(), json!({}))
            .unwrap()
            .into_blob()
            .unwrap();
        assert!(!contains(&out.data, b"Test Artist"), "{f}");
        assert!(
            !contains(&out.data, b"eXIf") && !contains(&out.data, b"EXIF"),
            "{f}"
        );
        assert!(!contains(&out.data, b"xmpmeta"), "{f}");
        let back = decode(&ctx, &out, f).unwrap();
        assert_eq!(back.frames[0].data, r.frames[0].data, "{f} pixels changed");
        assert!(back.exif.is_none());
    }
}

fn strip(ctx: &oxi_core::Ctx, data: Vec<u8>) -> oxi_core::Result<Vec<u8>> {
    let format = match data.get(..4) {
        Some([0x89, ..]) => oxi_core::format::PNG,
        Some(b"RIFF") => oxi_core::format::WEBP,
        _ => oxi_core::format::JPEG,
    };
    let out = run1(
        ctx,
        "image.strip",
        Blob::new(data, format).into(),
        json!({}),
    )?;
    Ok(out.into_blob().unwrap().data.to_vec())
}

fn plain_jpeg() -> Vec<u8> {
    let r = pattern(32, 24, PixelFormat::Rgb8);
    encode(&ctx(), &r, "jpeg", json!({})).data.to_vec()
}

/// A JPEG marker segment.
fn seg(marker: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![0xFF, marker];
    out.extend_from_slice(&u16::try_from(body.len() + 2).unwrap().to_be_bytes());
    out.extend_from_slice(body);
    out
}

#[test]
fn strip_jpeg_cuts_motion_video_extra_pictures_and_c2pa() {
    let clean = plain_jpeg();
    // MPF index and C2PA block in the header; a video with its own GPS after EOI.
    let mut dirty = vec![0xFF, 0xD8];
    dirty.extend(seg(0xE2, b"MPF\0SECRET-INDEX"));
    dirty.extend(seg(0xEB, b"JP\0\x01c2pa SECRET-AUTHOR"));
    dirty.extend(seg(0xE0, b"JFXX\0\x10SECRET-THUMB"));
    dirty.extend_from_slice(&clean[2..]);
    let mut motion = dirty.clone();
    motion.extend_from_slice(b"\0\0\0\x18ftypmp42SECRET-GPS");

    let (ctx, events) = ctx_with_events();
    let out = strip(&ctx, motion).unwrap();
    assert!(out.ends_with(&[0xFF, 0xD9]));
    assert!(!contains(&out, b"SECRET") && !contains(&out, b"ftyp"));
    assert_eq!(scan_data(&out), scan_data(&clean));
    assert!(
        events
            .warnings()
            .contains(&"W-IMAGE-MOTION-REMOVED".to_string())
    );

    // A second picture (MPF) is reported as trailing data; zero padding is not.
    let mut extra = dirty.clone();
    extra.extend_from_slice(&jpeg_with_exif(&ctx, None).data);
    let (ctx, events) = ctx_with_events();
    let out = strip(&ctx, extra).unwrap();
    assert!(!contains(&out, b"Exif"));
    assert!(
        events
            .warnings()
            .contains(&"W-IMAGE-TRAILING-REMOVED".to_string())
    );
    dirty.extend_from_slice(&[0; 16]);
    let (ctx, events) = ctx_with_events();
    strip(&ctx, dirty).unwrap();
    assert!(events.warnings().is_empty());
}

#[test]
fn strip_jpeg_walks_several_scans_and_survives_bad_lengths() {
    // Stuffed bytes, a restart marker and a metadata segment between two scans.
    let mut head = vec![0xFF, 0xD8];
    head.extend(seg(0xC2, &[8, 0, 8, 0, 8, 1, 1, 0x11, 0]));
    head.extend(seg(0xDA, &[1, 1, 0, 0, 0, 0]));
    head.extend_from_slice(&[0x12, 0xFF, 0x00, 0xFF, 0xD0, 0x34]);
    let mut scan2 = seg(0xDA, &[1, 1, 0, 1, 63, 0]);
    scan2.extend_from_slice(&[0x56, 0xFF, 0xD9]);
    let input = [&head[..], &seg(0xFE, b"SECRET"), &scan2, b"TAIL"].concat();
    let out = strip(&ctx(), input).unwrap();
    assert_eq!(out, [&head[..], &scan2].concat());

    for bad in [
        &[0xFF, 0xC4, 0xFF, 0xFF][..],
        &[0xFF, 0xFE, 0, 0],
        &[0xFF, 0xC4],
    ] {
        let input = [&head[..], bad].concat();
        assert!(strip(&ctx(), input).is_err());
    }
}

#[test]
fn strip_removes_c2pa_from_png_and_webp() {
    for (format, typ) in [("png", *b"caBX"), ("webp", *b"C2PA")] {
        let ctx = ctx();
        let r = pattern(16, 16, PixelFormat::Rgba8);
        let clean = encode(&ctx, &r, format, json!({})).data.to_vec();
        let body = b"SECRET-MANIFEST!";
        let mut dirty = clean.clone();
        if format == "png" {
            let mut chunk = u32::try_from(body.len()).unwrap().to_be_bytes().to_vec();
            chunk.extend_from_slice(&typ);
            chunk.extend_from_slice(body);
            chunk.extend_from_slice(&crc32(&[&typ[..], body].concat()).to_be_bytes());
            let at = dirty.len() - 12;
            dirty.splice(at..at, chunk);
        } else {
            dirty.extend_from_slice(&typ);
            dirty.extend_from_slice(&u32::try_from(body.len()).unwrap().to_le_bytes());
            dirty.extend_from_slice(body);
            let size = u32::try_from(dirty.len() - 8).unwrap();
            dirty[4..8].copy_from_slice(&size.to_le_bytes());
        }
        let out = strip(&ctx, dirty).unwrap();
        assert!(!contains(&out, b"SECRET"), "{format}");
        let back = decode(&ctx, &Blob::unknown(out), format).unwrap();
        assert_eq!(back.frames[0].data, r.frames[0].data, "{format}");
    }
}

#[test]
fn strip_reencodes_other_formats_and_rejects_garbage() {
    let (ctx, events) = ctx_with_events();
    let mut r = pattern(8, 8, PixelFormat::Rgb8);
    r.xmp = Some(Bytes::from_static(b"<x:xmpmeta/>"));
    let tiff = encode(&ctx, &r, "tiff", json!({}));
    assert!(contains(&tiff.data, b"xmpmeta"));
    let out = run1(&ctx, "image.strip", tiff.into(), json!({}))
        .unwrap()
        .into_blob()
        .unwrap();
    assert!(!contains(&out.data, b"xmpmeta"));
    assert_eq!(
        decode(&ctx, &out, "tiff").unwrap().frames[0].data,
        r.frames[0].data
    );
    let jpeg = jpeg_with_exif(&ctx, None);
    let out = run1(&ctx, "image.strip", jpeg.into(), json!({"reencode": true}))
        .unwrap()
        .into_blob()
        .unwrap();
    assert!(!contains(&out.data, b"Exif\0\0"));
    assert!(events.warnings().contains(&"W-IMAGE-REENCODED".to_string()));
    let garbage = Blob::new(&b"\xff\xd8\xff\xe1\x00\x10Exif"[..], fmt("jpeg"));
    assert!(run1(&ctx, "image.strip", garbage.into(), json!({})).is_err());
    let not_image = Blob::new(&b"%PDF-1.7"[..], fmt("pdf"));
    assert_eq!(
        run1(&ctx, "image.strip", not_image.into(), json!({}))
            .unwrap_err()
            .code,
        "E-IMAGE-NOT-IMAGE"
    );
}

// ---------------------------------------------------------------- edit-exif

fn exif_of(ctx: &oxi_core::Ctx, b: &Blob, f: &str) -> exif::Exif {
    let r = decode(ctx, b, f).unwrap();
    exif::Reader::new()
        .read_raw(r.exif.unwrap().to_vec())
        .unwrap()
}

#[test]
fn edit_exif_sets_and_removes_fields_losslessly() {
    let ctx = ctx();
    let input = jpeg_with_exif(&ctx, Some(3));
    let out = run1(
        &ctx,
        "image.edit-exif",
        input.clone().into(),
        json!({"set": "Copyright=CC-BY;Artist=Jane", "remove": "gps"}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert_eq!(scan_data(&out.data), scan_data(&input.data));
    let e = exif_of(&ctx, &out, "jpeg");
    let artist = e.get_field(exif::Tag::Artist, exif::In::PRIMARY).unwrap();
    assert_eq!(artist.display_value().to_string(), "\"Jane\"");
    assert!(
        e.get_field(exif::Tag::Copyright, exif::In::PRIMARY)
            .is_some()
    );
    assert!(
        e.get_field(exif::Tag::GPSLatitude, exif::In::PRIMARY)
            .is_none()
    );
    assert_eq!(
        e.get_field(exif::Tag::Orientation, exif::In::PRIMARY)
            .unwrap()
            .value
            .get_uint(0),
        Some(3)
    );
    assert!(probe(&ctx, &out).unwrap().flags.is_empty());

    // PNG without any EXIF gains a block.
    let png = encode(&ctx, &pattern(4, 4, PixelFormat::Rgb8), "png", json!({}));
    let out = run1(
        &ctx,
        "image.edit-exif",
        png.into(),
        json!({"set": "Artist=Bob"}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert!(
        exif_of(&ctx, &out, "png")
            .get_field(exif::Tag::Artist, exif::In::PRIMARY)
            .is_some()
    );
}

#[test]
fn edit_exif_errors() {
    let ctx = ctx();
    let jpeg = jpeg_with_exif(&ctx, None);
    let code = |opts| {
        run1(&ctx, "image.edit-exif", jpeg.clone().into(), opts)
            .unwrap_err()
            .code
            .clone()
    };
    assert_eq!(code(json!({})), "E-IMAGE-EXIF-ARGS");
    assert_eq!(code(json!({"set": "Bogus=1"})), "E-IMAGE-EXIF-TAG");
    assert_eq!(code(json!({"set": "Artist"})), "E-IMAGE-EXIF-SET");
    assert_eq!(code(json!({"set": "Orientation=9"})), "E-IMAGE-EXIF-SET");
    let gif = encode(&ctx, &pattern(4, 4, PixelFormat::Rgb8), "gif", json!({}));
    assert_eq!(
        run1(
            &ctx,
            "image.edit-exif",
            gif.into(),
            json!({"set": "Artist=x"})
        )
        .unwrap_err()
        .code,
        "E-IMAGE-EXIF-UNSUPPORTED"
    );
}

// ---------------------------------------------------------------- compress

#[test]
fn compress_lowers_quality_and_hits_targets() {
    let (ctx, events) = ctx_with_events();
    let big = encode(&ctx, &smooth(128, 96), "jpeg", json!({"q": 100}));
    let out = run1(&ctx, "image.compress", big.clone().into(), json!({"q": 40}))
        .unwrap()
        .into_blob()
        .unwrap();
    assert!(out.data.len() < big.data.len());
    assert_eq!(out.format, Some(fmt("jpeg")));
    let target = big.data.len() as u64 / 3;
    let out = run1(
        &ctx,
        "image.compress",
        big.clone().into(),
        json!({"target_size": target.to_string()}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert!(
        out.data.len() as u64 <= target,
        "{} > {target}",
        out.data.len()
    );
    let out = run1(
        &ctx,
        "image.compress",
        big.clone().into(),
        json!({"target_size": "10"}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert!(!out.data.is_empty());
    assert!(
        events
            .warnings()
            .contains(&"W-IMAGE-TARGET-UNREACHED".to_string())
    );
    let mut named = big.clone();
    named.name = Some("a.jpg".into());
    let webp = run1(
        &ctx,
        "image.compress",
        named.into(),
        json!({"format": "webp"}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert_eq!(webp.format, Some(fmt("webp")));
    assert_eq!(webp.name.as_deref(), Some("a.webp"));
    assert!(
        ctx.registry
            .get("image.compress")
            .unwrap()
            .estimate(None)
            .lossy
    );
}

#[test]
fn compress_keeps_original_when_not_smaller_and_rejects_bad_input() {
    let (ctx, events) = ctx_with_events();
    let png = encode(
        &ctx,
        &pattern(16, 16, PixelFormat::Rgb8),
        "png",
        json!({"compression": "best"}),
    );
    let out = run1(&ctx, "image.compress", png.clone().into(), json!({}))
        .unwrap()
        .into_blob()
        .unwrap();
    assert!(out.data.len() <= png.data.len());
    let _ = events;
    let garbage = Blob::new(&b"\x89PNG\r\n\x1a\nnope"[..], fmt("png"));
    assert!(run1(&ctx, "image.compress", garbage.into(), json!({})).is_err());
    assert_eq!(
        run1(
            &ctx,
            "image.compress",
            png.clone().into(),
            json!({"target_size": "lots"})
        )
        .unwrap_err()
        .code,
        "E-IMAGE-SIZE"
    );
    let svg = Blob::new(
        &br#"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>"#[..],
        fmt("svg"),
    );
    assert_eq!(
        run1(&ctx, "image.compress", svg.into(), json!({}))
            .unwrap_err()
            .code,
        "E-IMAGE-NO-ENCODER"
    );
}

// ---------------------------------------------------------------- composition

#[test]
fn icon_set_outputs_named_files() {
    let ctx = ctx();
    let out = run(
        &ctx,
        "image.icon-set",
        vec![pattern(300, 200, PixelFormat::Rgba8).into()],
        json!({}),
    )
    .unwrap();
    let names: Vec<_> = out
        .iter()
        .map(|v| v.as_blob().unwrap().name.clone().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "favicon.ico",
            "favicon-16x16.png",
            "favicon-32x32.png",
            "apple-touch-icon.png",
            "android-chrome-192x192.png",
            "android-chrome-512x512.png"
        ]
    );
    let ico = out[0].as_blob().unwrap();
    assert_eq!(ico.format, Some(fmt("ico")));
    let largest = decode(&ctx, ico, "ico").unwrap();
    assert_eq!((largest.width, largest.height), (48, 48));
    let apple = decode(&ctx, out[3].as_blob().unwrap(), "png").unwrap();
    assert_eq!(
        (apple.width, apple.height, apple.format),
        (180, 180, PixelFormat::Rgb8)
    );
    let sig = ctx.registry.get("image.icon-set").unwrap().signature();
    assert_eq!(sig.output_arity, oxi_core::Arity::Many);
    assert_eq!(
        run(
            &ctx,
            "image.icon-set",
            vec![pattern(4, 4, PixelFormat::Rgb8).into()],
            json!({"ico_sizes": "0"})
        )
        .unwrap_err()
        .code,
        "E-OPT-RANGE"
    );
}

#[test]
fn contact_sheet_and_montage_layouts() {
    let ctx = ctx();
    let imgs: Vec<Value> = vec![
        pattern(40, 20, PixelFormat::Rgb8).into(),
        pattern(10, 30, PixelFormat::Rgba16).into(),
        pattern(5, 5, PixelFormat::L8).into(),
    ];
    let sheet = raster(
        run(
            &ctx,
            "image.contact-sheet",
            imgs.clone(),
            json!({"columns": 2, "cell": 32, "spacing": 4}),
        )
        .unwrap()
        .remove(0),
    );
    assert_eq!((sheet.width, sheet.height), (4 + 2 * 36, 4 + 2 * 36));
    assert_eq!(sheet.format, PixelFormat::Rgb8);
    let montage = raster(
        run(&ctx, "image.montage", imgs.clone(), json!({}))
            .unwrap()
            .remove(0),
    );
    assert_eq!((montage.width, montage.height), (55, 30));
    let grid = raster(
        run(
            &ctx,
            "image.montage",
            imgs,
            json!({"columns": 1, "spacing": 2}),
        )
        .unwrap()
        .remove(0),
    );
    assert_eq!((grid.width, grid.height), (40, 20 + 30 + 5 + 4));
    assert!(
        ctx.registry
            .get("image.montage")
            .unwrap()
            .signature()
            .input_arity
            == oxi_core::Arity::Many
    );
    assert!(run(&ctx, "image.contact-sheet", vec![], json!({})).is_err());
    let mut small = common::ctx();
    small.limits.max_pixels = 1000;
    assert_eq!(
        run(
            &small,
            "image.contact-sheet",
            vec![pattern(4, 4, PixelFormat::Rgb8).into()],
            json!({"cell": 4096})
        )
        .unwrap_err()
        .code,
        "E-LIMIT-PIXELS"
    );
}

#[test]
fn frames_join_and_split() {
    let (ctx, events) = ctx_with_events();
    let frames: Vec<Value> = vec![
        pattern(8, 6, PixelFormat::Rgb8).into(),
        pattern(16, 6, PixelFormat::Rgba8).into(),
        pattern(8, 6, PixelFormat::L8).into(),
    ];
    let anim = raster(
        run(
            &ctx,
            "image.frames-join",
            frames,
            json!({"delay": 80, "loop_count": 2}),
        )
        .unwrap()
        .remove(0),
    );
    assert_eq!(
        (anim.width, anim.height, anim.frames.len(), anim.loop_count),
        (8, 6, 3, 2)
    );
    assert!(anim.frames.iter().all(|f| f.delay_ms == 80));
    for f in ["gif", "webp", "png"] {
        let blob = encode(&ctx, &anim, f, json!({}));
        assert_eq!(decode(&ctx, &blob, f).unwrap().frames.len(), 3, "{f}");
    }
    let parts = run(
        &ctx,
        "image.frames-split",
        vec![anim.clone().into()],
        json!({}),
    )
    .unwrap();
    assert_eq!(parts.len(), 3);
    let names: Vec<_> = parts
        .iter()
        .map(|p| p.as_blob().unwrap().name.clone().unwrap())
        .collect();
    assert_eq!(names, ["frame-001.png", "frame-002.png", "frame-003.png"]);
    let first = decode(&ctx, parts[0].as_blob().unwrap(), "png").unwrap();
    assert_eq!(first.frames[0].data, anim.frames[0].data);
    assert!(events.progress_count() >= 6);
    let jpgs = run(
        &ctx,
        "image.frames-split",
        vec![anim.clone().into()],
        json!({"format": "jpeg"}),
    )
    .unwrap();
    assert_eq!(
        jpgs[2].as_blob().unwrap().name.as_deref(),
        Some("frame-003.jpg")
    );
    assert_eq!(
        run(
            &ctx,
            "image.frames-split",
            vec![anim.into()],
            json!({"format": "pdf"})
        )
        .unwrap_err()
        .code,
        "E-OPT-CHOICE"
    );
    let ctx2 = common::ctx();
    ctx2.cancel.cancel();
    let r = Raster {
        frames: vec![
            Frame {
                data: vec![0; 3],
                delay_ms: 0
            };
            2
        ],
        ..Raster::still(1, 1, PixelFormat::Rgb8, vec![])
    };
    assert_eq!(
        run(&ctx2, "image.frames-split", vec![r.into()], json!({}))
            .unwrap_err()
            .code,
        "E-CANCELLED"
    );
}

// ---------------------------------------------------------------- prober

#[test]
fn probe_reports_details_and_gps_flag() {
    let ctx = ctx();
    let jpeg = jpeg_with_exif(&ctx, Some(8));
    let report = probe(&ctx, &jpeg).unwrap();
    let d = &report.details["image"];
    assert_eq!(
        (d["width"].as_u64(), d["height"].as_u64()),
        (Some(32), Some(16))
    );
    assert_eq!(d["exif"], true);
    assert_eq!(d["gps"], true);
    assert_eq!(d["icc_profile"], true);
    assert_eq!(d["xmp"], true);
    assert_eq!(d["orientation"], 8);
    assert_eq!(d["bit_depth"], 8);
    assert!(report.flags.contains(&"gps-location".to_string()));

    let png16 = encode(&ctx, &pattern(5, 3, PixelFormat::La16), "png", json!({}));
    let d = probe(&ctx, &png16).unwrap().details["image"].clone();
    assert_eq!(
        (
            d["bit_depth"].as_u64(),
            d["color_space"].as_str(),
            d["has_alpha"].as_bool()
        ),
        (Some(16), Some("gray"), Some(true))
    );

    let mut anim = pattern(4, 4, PixelFormat::Rgba8);
    anim.frames = vec![anim.frames[0].clone(); 5];
    for f in ["gif", "webp", "png"] {
        let blob = encode(&ctx, &anim, f, json!({}));
        let d = probe(&ctx, &blob).unwrap().details["image"].clone();
        assert_eq!(d["frames"], 5, "{f}");
        assert_eq!(d["animated"], true, "{f}");
    }
    for f in ["tiff", "bmp", "ico", "qoi", "avif"] {
        let blob = encode(
            &ctx,
            &pattern(6, 4, PixelFormat::Rgb8),
            f,
            json!({"speed": 10}),
        );
        let d = probe(&ctx, &blob).unwrap().details["image"].clone();
        assert_eq!(
            (d["width"].as_u64(), d["height"].as_u64()),
            (Some(6), Some(4)),
            "{f}"
        );
    }
}

#[test]
fn probe_flags_svg_risks_and_rejects_garbage() {
    let ctx = ctx();
    let svg = Blob::new(
        &br#"<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="10"><script>alert(1)</script><image href="http://x/y.png"/></svg>"#[..],
        fmt("svg"),
    );
    let report = probe(&ctx, &svg).unwrap();
    assert!(report.flags.contains(&"external-refs".to_string()));
    assert!(report.flags.contains(&"javascript".to_string()));
    assert_eq!(report.details["image"]["width"], 288);
    for f in [
        "png", "jpeg", "gif", "webp", "tiff", "bmp", "ico", "qoi", "avif", "heic", "svg",
    ] {
        let junk = Blob::new(noise(200, 7), fmt(f));
        assert!(probe(&ctx, &junk).is_err(), "{f}");
    }
}

// ---------------------------------------------------------------- pipeline

#[test]
fn pipeline_runs_raster_tools_on_files() {
    let ctx = ctx();
    let jpeg = encode(&ctx, &smooth(40, 20), "jpeg", json!({})).named("in.jpg");
    let exec = ExecOptions {
        target: Some(Kind::Format(fmt("png"))),
        ..Default::default()
    };
    let p = Pipeline::from_filter("resize:20 | rotate:90").unwrap();
    let out = execute(&ctx, &p, vec![jpeg.into()], &exec).unwrap();
    let blob = out[0].as_blob().unwrap();
    assert_eq!(blob.name.as_deref(), Some("in.png"));
    let r = decode(&ctx, blob, "png").unwrap();
    assert_eq!((r.width, r.height), (10, 20));
}

// ---------------------------------------------------------------- per-tool extras

/// A raster whose pixel buffer is shorter than its size says.
fn malformed() -> Raster {
    Raster::still(8, 8, PixelFormat::Rgb8, vec![0; 5])
}

#[test]
fn every_raster_tool_rejects_malformed_rasters_and_wrong_input() {
    let ctx = ctx();
    let single: [(&str, serde_json::Value); 9] = [
        ("image.resize", json!({"width": 4})),
        ("image.crop", json!({"width": 2, "height": 2})),
        ("image.rotate", json!({"angle": 90})),
        ("image.flip", json!({})),
        ("image.auto-orient", json!({})),
        ("image.color-convert", json!({"space": "gray"})),
        ("image.icon-set", json!({})),
        ("image.frames-split", json!({})),
        ("image.contact-sheet", json!({})),
    ];
    let many = ["image.montage", "image.frames-join"];
    for (id, opts) in single {
        assert!(
            run(&ctx, id, vec![malformed().into()], opts.clone()).is_err(),
            "{id}"
        );
        let blob = Blob::new(&b"\x89PNG"[..], fmt("png"));
        assert!(
            run(&ctx, id, vec![blob.into()], opts).is_err(),
            "{id} took a blob"
        );
    }
    for id in many {
        assert!(
            run(&ctx, id, vec![malformed().into()], json!({})).is_err(),
            "{id}"
        );
        assert!(
            run(&ctx, id, vec![], json!({})).is_err(),
            "{id} took no input"
        );
    }
    for id in ["image.compress", "image.strip", "image.edit-exif"] {
        let opts = if id == "image.edit-exif" {
            json!({"set": "Artist=x"})
        } else {
            json!({})
        };
        assert!(
            run(&ctx, id, vec![malformed().into()], opts.clone()).is_err(),
            "{id}"
        );
        let junk = Blob::new(noise(300, 3), fmt("jpeg"));
        assert!(
            run(&ctx, id, vec![junk.into()], opts).is_err(),
            "{id} took noise"
        );
    }
}

#[test]
fn crop_keeps_depth_frames_and_metadata() {
    let ctx = ctx();
    let mut r = pattern(10, 8, PixelFormat::Rgba16);
    r.frames = vec![r.frames[0].clone(); 2];
    r.xmp = Some(Bytes::from_static(b"<x:xmpmeta/>"));
    let out = raster(
        run1(
            &ctx,
            "image.crop",
            r.into(),
            json!({"x": 2, "y": 3, "width": 4, "height": 5}),
        )
        .unwrap(),
    );
    assert_eq!(
        (out.width, out.height, out.format),
        (4, 5, PixelFormat::Rgba16)
    );
    assert_eq!(out.frames.len(), 2);
    assert!(out.xmp.is_some());
}

#[test]
fn crop_rejects_bounds_and_zero_sizes() {
    let ctx = ctx();
    let code = |o| {
        run1(&ctx, "image.crop", numbered().into(), o)
            .unwrap_err()
            .code
            .clone()
    };
    assert_eq!(
        code(json!({"x": 2, "width": 2, "height": 1})),
        "E-IMAGE-CROP-BOUNDS"
    );
    assert_eq!(
        code(json!({"y": 1, "width": 1, "height": 2})),
        "E-IMAGE-CROP-BOUNDS"
    );
    assert_eq!(
        code(json!({"x": 4294967295u32, "width": 2, "height": 1})),
        "E-IMAGE-CROP-BOUNDS"
    );
    assert_eq!(code(json!({"width": 0, "height": 1})), "E-OPT-RANGE");
    assert_eq!(code(json!({"width": 2})), "E-OPT-REQUIRED");
}

#[test]
fn rotate_walks_frames_and_keeps_alpha() {
    let (ctx, events) = ctx_with_events();
    let mut r = pattern(6, 4, PixelFormat::Rgba8);
    r.frames = vec![r.frames[0].clone(); 3];
    let out = raster(run1(&ctx, "image.rotate", r.into(), json!({"angle": 45})).unwrap());
    assert_eq!(out.frames.len(), 3);
    assert_eq!(out.format, PixelFormat::Rgba8);
    assert!(events.progress_count() >= 3);
    // A full turn is the identity.
    let same = raster(
        run1(
            &ctx,
            "image.rotate",
            numbered().into(),
            json!({"angle": 360}),
        )
        .unwrap(),
    );
    assert_eq!(ids(&same), ids(&numbered()));
}

#[test]
fn rotate_is_orientation_aware() {
    let ctx = ctx();
    // Orientation 6 displays as [4 1 / 5 2 / 6 3]; 90 more degrees gives 3x2 [6 5 4 / 3 2 1].
    let out = raster(
        run1(
            &ctx,
            "image.rotate",
            oriented(6).into(),
            json!({"angle": 90}),
        )
        .unwrap(),
    );
    assert_eq!((out.width, out.height), (3, 2));
    assert_eq!(ids(&out), vec![6, 5, 4, 3, 2, 1]);
}

#[test]
fn flip_keeps_frames_and_depth() {
    let ctx = ctx();
    let mut r = pattern(5, 3, PixelFormat::L16);
    r.frames = vec![r.frames[0].clone(); 2];
    let out = raster(
        run1(
            &ctx,
            "image.flip",
            r.clone().into(),
            json!({"direction": "both"}),
        )
        .unwrap(),
    );
    assert_eq!((out.format, out.frames.len()), (PixelFormat::L16, 2));
    let back = raster(run1(&ctx, "image.flip", out.into(), json!({"direction": "both"})).unwrap());
    assert_eq!(back.frames, r.frames);
}

#[test]
fn flip_is_orientation_aware() {
    let ctx = ctx();
    // Orientation 6 displays as [4 1 / 5 2 / 6 3]; mirrored: [1 4 / 2 5 / 3 6].
    let out = raster(run1(&ctx, "image.flip", oriented(6).into(), json!({})).unwrap());
    assert_eq!((out.width, out.height), (2, 3));
    assert_eq!(ids(&out), vec![1, 4, 2, 5, 3, 6]);
}

#[test]
fn auto_orient_ignores_unknown_orientation_and_rejects_bad_rasters() {
    let ctx = ctx();
    let out = raster(run1(&ctx, "image.auto-orient", oriented(9).into(), json!({})).unwrap());
    assert_eq!(ids(&out), ids(&numbered()));
    let mut junk = numbered();
    junk.exif = Some(Bytes::from_static(b"MM\0*garbage"));
    let out = raster(run1(&ctx, "image.auto-orient", junk.into(), json!({})).unwrap());
    assert_eq!((out.width, out.height), (3, 2));
    assert!(run1(&ctx, "image.auto-orient", malformed().into(), json!({})).is_err());
}

#[test]
fn color_convert_gray_16_bit_and_back() {
    let ctx = ctx();
    let r = pattern(4, 4, PixelFormat::Rgb16);
    let g = raster(
        run1(
            &ctx,
            "image.color-convert",
            r.into(),
            json!({"space": "gray"}),
        )
        .unwrap(),
    );
    assert_eq!(g.format, PixelFormat::L16);
    let g8 = raster(run1(&ctx, "image.color-convert", g.into(), json!({"depth": "8"})).unwrap());
    assert_eq!(g8.format, PixelFormat::L8);
    let png = encode(&ctx, &g8, "png", json!({}));
    assert_eq!(
        probe(&ctx, &png).unwrap().details["image"]["color_space"],
        "gray"
    );
}

#[test]
fn color_convert_rejects_bad_options() {
    let ctx = ctx();
    let r = pattern(2, 2, PixelFormat::Rgba8);
    let code = |o| {
        run1(&ctx, "image.color-convert", r.clone().into(), o)
            .unwrap_err()
            .code
            .clone()
    };
    assert_eq!(code(json!({"space": "cmyk"})), "E-OPT-CHOICE");
    assert_eq!(code(json!({"depth": "12"})), "E-OPT-CHOICE");
    assert_eq!(
        code(json!({"alpha": "remove", "background": "#12"})),
        "E-IMAGE-COLOR"
    );
}

#[test]
fn icon_set_honours_ico_sizes_and_background() {
    let ctx = ctx();
    let out = run(
        &ctx,
        "image.icon-set",
        vec![pattern(64, 64, PixelFormat::Rgba8).into()],
        json!({"ico_sizes": "16;64", "background": "black"}),
    )
    .unwrap();
    assert_eq!(out.len(), 6);
    let ico = decode(&ctx, out[0].as_blob().unwrap(), "ico").unwrap();
    assert_eq!((ico.width, ico.height), (64, 64));
    let big = decode(&ctx, out[5].as_blob().unwrap(), "png").unwrap();
    assert_eq!((big.width, big.height), (512, 512));
}

#[test]
fn icon_set_rejects_bad_options() {
    let ctx = ctx();
    let input = || vec![Value::from(pattern(4, 4, PixelFormat::Rgb8))];
    assert!(run(&ctx, "image.icon-set", input(), json!({"ico_sizes": "big"})).is_err());
    assert!(run(&ctx, "image.icon-set", input(), json!({"ico_sizes": "512"})).is_err());
    assert_eq!(
        run(
            &ctx,
            "image.icon-set",
            input(),
            json!({"background": "nope"})
        )
        .unwrap_err()
        .code,
        "E-IMAGE-COLOR"
    );
}

#[test]
fn contact_sheet_single_image_and_background() {
    let ctx = ctx();
    let sheet = raster(
        run(
            &ctx,
            "image.contact-sheet",
            vec![pattern(8, 8, PixelFormat::Rgb8).into()],
            json!({"columns": 4, "cell": 16, "spacing": 0, "background": "#ff0000"}),
        )
        .unwrap()
        .remove(0),
    );
    // One image never makes a four-column sheet.
    assert_eq!((sheet.width, sheet.height), (16, 16));
    assert_eq!(&sheet.frames[0].data[..3], &[255, 0, 0]);
}

#[test]
fn montage_mixed_formats_and_errors() {
    let ctx = ctx();
    let imgs: Vec<Value> = vec![
        pattern(10, 10, PixelFormat::L8).into(),
        pattern(20, 5, PixelFormat::Rgba16).into(),
    ];
    let m = raster(
        run(&ctx, "image.montage", imgs.clone(), json!({}))
            .unwrap()
            .remove(0),
    );
    assert_eq!((m.width, m.height), (30, 10));
    assert_eq!(
        run(&ctx, "image.montage", imgs, json!({"background": "?"}))
            .unwrap_err()
            .code,
        "E-IMAGE-COLOR"
    );
    assert!(run(&ctx, "image.montage", vec![malformed().into()], json!({})).is_err());
}

#[test]
fn frames_join_flattens_animations_and_defaults() {
    let ctx = ctx();
    let mut anim = pattern(4, 4, PixelFormat::Rgb8);
    anim.frames = vec![anim.frames[0].clone(); 2];
    let joined = raster(
        run(
            &ctx,
            "image.frames-join",
            vec![anim.into(), pattern(4, 4, PixelFormat::Rgb8).into()],
            json!({}),
        )
        .unwrap()
        .remove(0),
    );
    assert_eq!(joined.frames.len(), 3);
    assert_eq!(joined.loop_count, 0);
}

#[test]
fn frames_join_respects_the_pixel_limit() {
    let mut ctx = ctx();
    ctx.limits.max_pixels = 40;
    let frames: Vec<Value> = (0..3)
        .map(|_| pattern(4, 4, PixelFormat::Rgb8).into())
        .collect();
    assert_eq!(
        run(&ctx, "image.frames-join", frames, json!({}))
            .unwrap_err()
            .code,
        "E-LIMIT-PIXELS"
    );
}

#[test]
fn frames_split_still_image_gives_one_file() {
    let ctx = ctx();
    let parts = run(
        &ctx,
        "image.frames-split",
        vec![pattern(3, 3, PixelFormat::Rgb8).into()],
        json!({"format": "webp"}),
    )
    .unwrap();
    assert_eq!(parts.len(), 1);
    let b = parts[0].as_blob().unwrap();
    assert_eq!(b.name.as_deref(), Some("frame-001.webp"));
    assert_eq!(decode(&ctx, b, "webp").unwrap().width, 3);
}

#[test]
fn edit_exif_on_webp_and_remove_all() {
    let ctx = ctx();
    let mut r = pattern(4, 4, PixelFormat::Rgba8);
    r.exif = Some(Bytes::from(exif_block(Some(1), true)));
    let webp = encode(&ctx, &r, "webp", json!({}));
    let out = run1(
        &ctx,
        "image.edit-exif",
        webp.into(),
        json!({"set": "Model=Cam"}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    let e = exif_of(&ctx, &out, "webp");
    assert!(e.get_field(exif::Tag::Model, exif::In::PRIMARY).is_some());
    assert!(e.get_field(exif::Tag::Artist, exif::In::PRIMARY).is_some());
    let gone = run1(
        &ctx,
        "image.edit-exif",
        out.into(),
        json!({"remove": "all"}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert!(!contains(&gone.data, b"Test Artist"));
    assert!(decode(&ctx, &gone, "webp").unwrap().exif.is_none());
}

#[test]
fn compress_png_to_jpeg_and_quality_range() {
    let ctx = ctx();
    let png = encode(&ctx, &smooth(64, 64), "png", json!({}));
    let out = run1(
        &ctx,
        "image.compress",
        png.clone().into(),
        json!({"format": "jpeg", "q": 60}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert_eq!(out.format, Some(fmt("jpeg")));
    let back = decode(&ctx, &out, "jpeg").unwrap();
    assert_eq!((back.width, back.height), (64, 64));
    assert_eq!(
        run1(&ctx, "image.compress", png.into(), json!({"q": 0}))
            .unwrap_err()
            .code,
        "E-OPT-RANGE"
    );
}

#[test]
fn compress_applies_quality_for_jpeg_webp_and_jpg_alias() {
    let (ctx, events) = ctx_with_events();
    let png = encode(&ctx, &smooth(64, 48), "png", json!({}));
    let jpeg = run1(
        &ctx,
        "image.compress",
        png.clone().into(),
        json!({"format": "jpeg", "q": 60}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert_eq!(jpeg.format, Some(fmt("jpeg")));
    assert!(
        !events
            .warnings()
            .iter()
            .any(|w| w == "W-IMAGE-QUALITY-IGNORED")
    );
    let jpg = run1(
        &ctx,
        "image.compress",
        png.clone().into(),
        json!({"format": "jpg", "q": 50}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert_eq!(jpg.format, Some(fmt("jpeg")));
    let hi = run1(
        &ctx,
        "image.compress",
        png.clone().into(),
        json!({"format": "webp", "q": 95}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    let lo = run1(
        &ctx,
        "image.compress",
        png.into(),
        json!({"format": "webp", "q": 15}),
    )
    .unwrap()
    .into_blob()
    .unwrap();
    assert_eq!(hi.format, Some(fmt("webp")));
    assert_eq!(lo.format, Some(fmt("webp")));
    assert!(
        lo.data.len() < hi.data.len(),
        "q=15 ({} bytes) should be smaller than q=95 ({} bytes)",
        lo.data.len(),
        hi.data.len()
    );
    assert!(
        !events
            .warnings()
            .iter()
            .any(|w| w == "W-IMAGE-QUALITY-IGNORED")
    );
}

#[test]
fn probe_reads_dpi_orientation_and_frames_of_tiff_pages() {
    let ctx = ctx();
    let mut r = pattern(8, 4, PixelFormat::Rgb8);
    r.dpi = Some((72.0, 72.0));
    r.frames = vec![r.frames[0].clone(); 2];
    let tiff = encode(&ctx, &r, "tiff", json!({}));
    let d = probe(&ctx, &tiff).unwrap().details["image"].clone();
    assert_eq!(d["frames"], 2);
    assert_eq!(d["width"], 8);
    let svg = Blob::new(
        &br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 20"/>"#[..],
        fmt("svg"),
    );
    let d = probe(&ctx, &svg).unwrap().details["image"].clone();
    assert_eq!(
        (d["width"].as_u64(), d["vector"].as_bool()),
        (Some(30), Some(true))
    );
    let truncated = Blob::new(tiff.data[..10].to_vec(), fmt("tiff"));
    assert!(probe(&ctx, &truncated).is_err());
}
