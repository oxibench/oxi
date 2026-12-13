//! Animated GIF to a still format decodes only the first frame
//! (`image.convert.gif-*`); animated targets keep the full pixel limit.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::{Frame, PixelFormat, Raster};
use oxi_core::{Blob, ErrorKind, Kind, planner};
use serde_json::json;

const W: u32 = 64;
const H: u32 = 48;

/// A GIF with `n` frames of different solid colours, the first one red.
fn many_frame_gif(n: usize) -> Blob {
    let mut r = Raster::still(W, H, PixelFormat::Rgba8, Vec::new());
    r.frames = (0..n)
        .map(|i| {
            let v = (i * 37 % 200) as u8;
            let px = if i == 0 {
                [255, 0, 0, 255]
            } else {
                [v, 255 - v, (v / 2) + 40, 255]
            };
            Frame {
                data: px.repeat((W * H) as usize),
                delay_ms: 40,
            }
        })
        .collect();
    encode(&ctx(), &r, "gif", json!({}))
}

/// A context whose pixel limit fits about ten frames.
fn small_limit_ctx() -> (oxi_core::Ctx, std::sync::Arc<Events>) {
    let (mut c, events) = ctx_with_events();
    c.limits.max_pixels = u64::from(W * H) * 10;
    (c, events)
}

#[test]
fn planner_takes_the_first_frame_edge_for_still_targets_only() {
    let reg = registry();
    let gif = Kind::Format(fmt("gif"));
    for target in ["jpeg", "bmp", "ico", "qoi", "avif"] {
        let route = planner::plan(&reg, gif, Kind::Format(fmt(target))).unwrap();
        assert_eq!(
            route.steps,
            vec![format!("image.convert.gif-{target}").as_str()],
            "{target}"
        );
    }
    for target in ["png", "webp", "tiff"] {
        let route = planner::plan(&reg, gif, Kind::Format(fmt(target))).unwrap();
        assert_eq!(
            route.steps,
            vec![
                "image.decode.gif",
                format!("image.encode.{target}").as_str()
            ],
            "{target}"
        );
    }
}

#[test]
fn long_animation_to_jpeg_fits_a_limit_the_animation_exceeds() {
    let gif = many_frame_gif(60);
    let (c, events) = small_limit_ctx();
    // Decoding every frame is over the limit (60 frames, room for 10)...
    let err = decode(&c, &gif, "gif").unwrap_err();
    assert_eq!(err.kind, ErrorKind::Limit, "{err:?}");
    // ...but the still conversion decodes only the first frame.
    let jpeg = c.to_format(gif.clone().into(), fmt("jpeg")).unwrap();
    assert_eq!(jpeg.format, Some(fmt("jpeg")));
    let back = decode(&ctx(), &jpeg, "jpeg").unwrap();
    assert_eq!((back.width, back.height, back.frames.len()), (W, H, 1));
    let px = &back.frames[0].data[..3];
    assert!(px[0] > 200 && px[1] < 60 && px[2] < 60, "not red: {px:?}");
    assert!(
        events
            .warnings()
            .iter()
            .any(|w| w == "W-IMAGE-FRAMES-DROPPED"),
        "{:?}",
        events.warnings()
    );
    for target in ["bmp", "qoi"] {
        let out = c.to_format(gif.clone().into(), fmt(target)).unwrap();
        let back = decode(&ctx(), &out, target).unwrap();
        assert_eq!(&back.frames[0].data[..3], &[255, 0, 0], "{target}");
    }
}

#[test]
fn animated_targets_keep_the_limit() {
    let gif = many_frame_gif(60);
    let (c, _) = small_limit_ctx();
    // (GIF to GIF needs no conversion at all.)
    for target in ["png", "webp", "tiff"] {
        let err = c.to_format(gif.clone().into(), fmt(target)).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Limit, "{target}: {err:?}");
    }
}

#[test]
fn a_still_gif_converts_without_a_warning() {
    let gif = many_frame_gif(1);
    let (c, events) = ctx_with_events();
    let out = run1(
        &c,
        "image.convert.gif-jpeg",
        gif.into(),
        json!({"quality": 90}),
    )
    .unwrap();
    let back = decode(&ctx(), &out.into_blob().unwrap(), "jpeg").unwrap();
    assert_eq!((back.width, back.height), (W, H));
    // JPEG drops the alpha channel the GIF decoder adds; no frames are dropped.
    assert!(
        !events
            .warnings()
            .iter()
            .any(|w| w == "W-IMAGE-FRAMES-DROPPED"),
        "{:?}",
        events.warnings()
    );
}

#[test]
fn the_first_frame_alone_is_still_limited() {
    let gif = many_frame_gif(3);
    let (mut c, _) = ctx_with_events();
    c.limits.max_pixels = u64::from(W * H) - 1;
    let err = run1(&c, "image.convert.gif-jpeg", gif.into(), json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Limit, "{err:?}");
}

#[test]
fn hostile_gifs_are_errors() {
    let gif = many_frame_gif(5);
    let c = ctx();
    let cases: Vec<Vec<u8>> = vec![
        Vec::new(),
        b"GIF89a".to_vec(),
        // Cut before the first frame's image data.
        gif.data[..40.min(gif.data.len())].to_vec(),
        {
            // Screen size of 65535 x 65535 with nothing after it.
            let mut d = b"GIF89a".to_vec();
            d.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF, 0, 0, 0]);
            d
        },
        b"not a gif at all".to_vec(),
    ];
    for (i, data) in cases.into_iter().enumerate() {
        let blob = Blob::new(data, fmt("gif"));
        for target in ["jpeg", "bmp"] {
            let r = run1(
                &c,
                &format!("image.convert.gif-{target}"),
                blob.clone().into(),
                json!({}),
            );
            assert!(r.is_err(), "case {i} to {target} was accepted");
        }
    }
}
