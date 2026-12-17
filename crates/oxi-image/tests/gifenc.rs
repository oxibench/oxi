//! The GIF encoder: one palette per animation, changed-rectangle frames and
//! transparency, checked by decoding the result.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::{Frame, PixelFormat, Raster};
use serde_json::json;

fn rgba_anim(w: u32, h: u32, frames: Vec<Vec<u8>>, delay_ms: u32) -> Raster {
    let mut r = Raster::still(w, h, PixelFormat::Rgba8, Vec::new());
    r.frames = frames
        .into_iter()
        .map(|data| Frame { data, delay_ms })
        .collect();
    r.loop_count = 0;
    r
}

/// A grey background with a small square that moves one step per frame,
/// in a handful of colours, so every frame keeps its exact colours.
fn moving_square(w: u32, h: u32, n: usize) -> Raster {
    let frames = (0..n)
        .map(|i| {
            let mut px = [90u8, 90, 90, 255].repeat((w * h) as usize);
            let colour = [[255u8, 0, 0, 255], [0, 200, 0, 255], [10, 20, 250, 255]][i % 3];
            for y in 4..12 {
                for x in (i * 3)..(i * 3 + 8) {
                    let at = (y * w as usize + x) * 4;
                    px[at..at + 4].copy_from_slice(&colour);
                }
            }
            px
        })
        .collect();
    rgba_anim(w, h, frames, 40)
}

#[test]
fn few_colour_animation_round_trips_exactly() {
    let ctx = ctx();
    let r = moving_square(48, 16, 8);
    let blob = encode(&ctx, &r, "gif", json!({}));
    let back = decode(&ctx, &blob, "gif").unwrap();
    assert_eq!(back.frames.len(), 8);
    for (i, (a, b)) in back.frames.iter().zip(&r.frames).enumerate() {
        assert_eq!(a.data, b.data, "frame {i} differs after compositing");
        assert_eq!(a.delay_ms, 40);
    }
}

#[test]
fn unchanged_frames_are_kept_with_their_delay() {
    let ctx = ctx();
    let mut r = moving_square(48, 16, 2);
    let same = r.frames[1].clone();
    r.frames.push(same.clone());
    r.frames.push(same);
    let blob = encode(&ctx, &r, "gif", json!({}));
    let back = decode(&ctx, &blob, "gif").unwrap();
    assert_eq!(back.frames.len(), 4);
    assert_eq!(back.frames[3].data, r.frames[3].data);
    let total: u32 = back.frames.iter().map(|f| f.delay_ms).sum();
    assert_eq!(total, 160);
}

#[test]
fn mostly_still_animation_is_small() {
    let ctx = ctx();
    // A detailed background (128 colours) that never changes and a small
    // moving square, so every frame keeps its exact colours.
    let (w, h) = (160u32, 120u32);
    let bg = noise((w * h * 4) as usize, 7)
        .chunks(4)
        .flat_map(|p| [p[0] & 0xe0, p[1] & 0xc0, p[2] & 0xc0, 255])
        .collect::<Vec<u8>>();
    let frames = (0..20)
        .map(|i| {
            let mut px = bg.clone();
            for y in 10..20 {
                for x in (i * 5)..(i * 5 + 10) {
                    let at = (y * w as usize + x) * 4;
                    px[at..at + 4].copy_from_slice(&[255, 255, 255, 255]);
                }
            }
            px
        })
        .collect();
    let r = rgba_anim(w, h, frames, 50);
    let blob = encode(&ctx, &r, "gif", json!({}));
    let first = encode(&ctx, &rgba_anim(w, h, vec![bg], 50), "gif", json!({}));
    // Nineteen more frames cost far less than nineteen more full images.
    assert!(
        blob.data.len() < first.data.len() * 2,
        "{} vs one frame {}",
        blob.data.len(),
        first.data.len()
    );
    let back = decode(&ctx, &blob, "gif").unwrap();
    assert_eq!(back.frames.len(), 20);
    assert_eq!(back.frames[19].data, r.frames[19].data);
}

#[test]
fn photo_animation_keeps_colours_close() {
    let ctx = ctx();
    let (w, h) = (96u32, 64u32);
    let frames = (0..12u32)
        .map(|i| {
            let mut px = Vec::with_capacity((w * h * 4) as usize);
            for y in 0..h {
                for x in 0..w {
                    px.extend_from_slice(&[
                        ((x + i * 4) * 255 / (w + 48)) as u8,
                        (y * 255 / h) as u8,
                        ((x + y) * 255 / (w + h)) as u8,
                        255,
                    ]);
                }
            }
            px
        })
        .collect();
    let r = rgba_anim(w, h, frames, 66);
    let blob = encode(&ctx, &r, "gif", json!({}));
    let back = decode(&ctx, &blob, "gif").unwrap();
    assert_eq!(back.frames.len(), 12);
    // One palette for the clip, and still closer than the per-frame
    // palettes of the encoder it replaced (5.1 on this clip).
    let mut sum = 0.0;
    for (i, (a, b)) in back.frames.iter().zip(&r.frames).enumerate() {
        let d = mad(&a.data, &b.data);
        assert!(d < 6.5, "frame {i} drifted by {d}");
        sum += d;
    }
    assert!(sum / 12.0 < 5.1, "mean drift {}", sum / 12.0);
}

#[test]
fn transparency_survives_in_stills_and_animations() {
    let ctx = ctx();
    let (w, h) = (8u32, 8u32);
    let frame = |c: [u8; 4]| {
        (0..w * h)
            .flat_map(|i| if i % 2 == 0 { c } else { [0, 0, 0, 0] })
            .collect::<Vec<u8>>()
    };
    let still = rgba_anim(w, h, vec![frame([200, 30, 30, 255])], 0);
    let back = decode(&ctx, &encode(&ctx, &still, "gif", json!({})), "gif").unwrap();
    assert_eq!(&back.frames[0].data[..8], &[200, 30, 30, 255, 0, 0, 0, 0]);

    let anim = rgba_anim(
        w,
        h,
        vec![frame([200, 30, 30, 255]), frame([30, 200, 30, 255])],
        100,
    );
    let back = decode(&ctx, &encode(&ctx, &anim, "gif", json!({})), "gif").unwrap();
    assert_eq!(back.frames.len(), 2);
    assert_eq!(&back.frames[1].data[..8], &[30, 200, 30, 255, 0, 0, 0, 0]);
}

#[test]
fn empty_and_short_rasters_are_errors() {
    let ctx = ctx();
    let mut none = Raster::still(4, 4, PixelFormat::Rgba8, Vec::new());
    none.frames.clear();
    assert!(
        run1(&ctx, "image.encode.gif", none.into(), json!({})).is_err(),
        "no frames"
    );
    let short = Raster::still(4, 4, PixelFormat::Rgba8, vec![0; 10]);
    assert!(run1(&ctx, "image.encode.gif", short.into(), json!({})).is_err());
}

#[test]
fn flat_colours_in_a_many_colour_image_are_exact() {
    let ctx = ctx();
    // A gradient with far more than 256 colours, and flat bars beside it.
    let (w, h) = (128u32, 96u32);
    let bars = [[253u8, 0, 252], [0, 221, 254], [253, 254, 0], [12, 12, 12]];
    let mut px = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let c = if y < 32 {
                bars[(x / 32) as usize]
            } else {
                [(x * 2) as u8, (y * 2) as u8, ((x + y) % 256) as u8]
            };
            px.extend_from_slice(&[c[0], c[1], c[2], 255]);
        }
    }
    let r = rgba_anim(w, h, vec![px], 0);
    let back = decode(&ctx, &encode(&ctx, &r, "gif", json!({})), "gif").unwrap();
    for (i, bar) in bars.iter().enumerate() {
        let at = (10 * w as usize + i * 32 + 16) * 4;
        let got = &back.frames[0].data[at..at + 3];
        for (g, b) in got.iter().zip(bar) {
            assert!(g.abs_diff(*b) <= 1, "bar {i}: {got:?} vs {bar:?}");
        }
    }
    let d = mad(&back.frames[0].data, &r.frames[0].data);
    assert!(d < 3.0, "drift {d}");
}

#[test]
fn delays_keep_the_clip_length() {
    let ctx = ctx();
    // 15 fps: 66 or 67 ms per frame, which GIF cannot store exactly.
    let mut r = moving_square(48, 16, 15);
    for (i, f) in r.frames.iter_mut().enumerate() {
        f.delay_ms = if i % 3 == 2 { 66 } else { 67 };
    }
    let back = decode(&ctx, &encode(&ctx, &r, "gif", json!({})), "gif").unwrap();
    let total: u32 = back.frames.iter().map(|f| f.delay_ms).sum();
    assert_eq!(total, 1000, "15 frames at 15 fps last one second");
    assert!(
        back.frames
            .iter()
            .all(|f| f.delay_ms == 60 || f.delay_ms == 70)
    );
}
