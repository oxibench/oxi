//! GIF encoder: one palette for the whole animation, mapped through a lookup
//! table, and only the pixels that change between frames.
//!
//! The `image` crate's encoder trains a NeuQuant palette per frame and maps
//! each pixel by search: about 90 ms per 480 × 270 frame in WebAssembly, so a
//! 10 s clip took 13 s. Here the palette is trained once on pixels sampled
//! from every frame (as ffmpeg's `palettegen` does by default) and frames
//! map through a 6-bit-per-channel table. A frame keeps only the rectangle
//! that changed; unchanged pixels inside it are transparent, which also
//! makes animations of mostly still video much smaller.
//!
//! An image with at most 256 colours (255 with transparency) keeps them
//! exactly.

use crate::util::encode_err;
use color_quant::NeuQuant;
use oxi_core::format::GIF;
use oxi_core::ir::Raster;
use oxi_core::{Ctx, OxiError, Result};
use std::borrow::Cow;

/// Pixels the palette is trained on, at most (RGBA, so 4 MB).
const SAMPLE_PIXELS: usize = 1 << 20;
/// Pixels NeuQuant learns from, about.
const LEARN_PIXELS: usize = 350_000;
/// k-means passes that move each trained colour to the mean of its pixels.
const REFINE_PASSES: usize = 4;
/// Colours are looked up by their top 6 bits per channel.
const BINS: usize = 1 << 18;
const UNKNOWN: u16 = u16::MAX;

enum Palette {
    /// Every colour of the image, sorted; index = position.
    Exact(Vec<u32>),
    /// Trained colours, and the nearest one for each 6-bit bin, filled in as
    /// bins turn up.
    Trained {
        colors: Vec<[u8; 3]>,
        nearest: Nearest,
        table: Vec<u16>,
    },
}

impl Palette {
    fn index(&mut self, px: &[u8; 4]) -> u8 {
        match self {
            Self::Exact(colors) => {
                let i = colors.binary_search(&rgb_key(px)).unwrap_or(0);
                u8::try_from(i).unwrap_or(0)
            }
            Self::Trained { nearest, table, .. } => {
                let bin = bin_of(px);
                match table.get(bin).copied() {
                    Some(UNKNOWN) => {
                        let i = nearest.find(bin_centre(bin));
                        if let Some(slot) = table.get_mut(bin) {
                            *slot = u16::from(i);
                        }
                        i
                    }
                    Some(i) => u8::try_from(i).unwrap_or(0),
                    None => 0,
                }
            }
        }
    }

    /// `[r, g, b, ...]` for the GIF colour table.
    fn rgb(&self) -> Vec<u8> {
        match self {
            Self::Exact(colors) => colors
                .iter()
                .flat_map(|c| [(c >> 16) as u8, (c >> 8) as u8, *c as u8])
                .collect(),
            Self::Trained { colors, .. } => colors.iter().flatten().copied().collect(),
        }
    }
}

fn rgb_key(px: &[u8; 4]) -> u32 {
    (u32::from(px[0]) << 16) | (u32::from(px[1]) << 8) | u32::from(px[2])
}

fn bin_of(px: &[u8; 4]) -> usize {
    (usize::from(px[0] >> 2) << 12) | (usize::from(px[1] >> 2) << 6) | usize::from(px[2] >> 2)
}

/// The middle of a bin, so rounding is even both ways.
fn bin_centre(bin: usize) -> [i32; 3] {
    let c = |s: usize| (((bin >> s) & 63) << 2 | 2) as i32;
    [c(12), c(6), c(0)]
}

/// Nearest-colour search over a palette sorted by green: it walks out from
/// the closest green and stops once green alone is further than the best.
struct Nearest {
    by_g: Vec<([i32; 3], u8)>,
}

impl Nearest {
    fn new(colors: &[[u8; 3]]) -> Self {
        let mut by_g: Vec<([i32; 3], u8)> = colors
            .iter()
            .zip(0u8..=255)
            .map(|(c, i)| ([i32::from(c[0]), i32::from(c[1]), i32::from(c[2])], i))
            .collect();
        by_g.sort_by_key(|e| (e.0[1], e.1));
        Self { by_g }
    }

    fn find(&self, c: [i32; 3]) -> u8 {
        let start = self.by_g.partition_point(|e| e.0[1] < c[1]);
        let mut best = i32::MAX;
        let mut best_i = 0u8;
        let mut look = |e: &([i32; 3], u8)| {
            let dg = e.0[1] - c[1];
            if dg * dg >= best {
                return false;
            }
            let (dr, db) = (e.0[0] - c[0], e.0[2] - c[2]);
            let d = dr * dr + dg * dg + db * db;
            if d < best || (d == best && e.1 < best_i) {
                best = d;
                best_i = e.1;
            }
            true
        };
        for e in self.by_g.iter().skip(start) {
            if !look(e) {
                break;
            }
        }
        for e in self.by_g.iter().take(start).rev() {
            if !look(e) {
                break;
            }
        }
        best_i
    }
}

const OPAQUE: u8 = 128;

/// Encode an RGBA8 raster (one frame or many) as GIF.
pub(crate) fn encode(ctx: &Ctx, r: &Raster) -> Result<Vec<u8>> {
    let w = u16::try_from(r.width).map_err(|_| encode_err(GIF, "the image is too wide"))?;
    let h = u16::try_from(r.height).map_err(|_| encode_err(GIF, "the image is too tall"))?;
    let size = usize::from(w)
        .checked_mul(usize::from(h))
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| encode_err(GIF, "the image is too large"))?;
    if w == 0 || h == 0 || r.frames.is_empty() {
        return Err(encode_err(GIF, "the image has no pixels"));
    }
    for f in &r.frames {
        if f.data.len() < size {
            return Err(OxiError::internal("frame size mismatch"));
        }
    }
    let alpha = r.frames.iter().any(|f| {
        f.data[..size]
            .as_chunks::<4>()
            .0
            .iter()
            .any(|p| p[3] < OPAQUE)
    });
    let many = r.frames.len() > 1;
    // A transparent index: for transparent pixels, and in an animation for
    // pixels that did not change.
    let reserve = alpha || many;
    let colors = if reserve { 255 } else { 256 };
    let mut palette = build_palette(r, size, colors);
    let mut table = palette.rgb();
    let transparent = if reserve {
        let t = u8::try_from(table.len() / 3).unwrap_or(255);
        table.extend_from_slice(&[0, 0, 0]);
        Some(t)
    } else {
        None
    };

    let mut out = Vec::new();
    {
        let mut enc = gif::Encoder::new(&mut out, w, h, &table).map_err(|e| encode_err(GIF, e))?;
        if many {
            let repeat = match u16::try_from(r.loop_count) {
                Ok(0) | Err(_) => gif::Repeat::Infinite,
                Ok(n) => gif::Repeat::Finite(n),
            };
            enc.set_repeat(repeat).map_err(|e| encode_err(GIF, e))?;
        }
        let pixels = usize::from(w) * usize::from(h);
        // What the screen shows after the frames written so far (palette indices).
        let mut screen: Vec<u16> = vec![u16::MAX; pixels];
        // Diffing against the screen is only right when nothing is transparent.
        let diff = many && !alpha;
        let total = r.frames.len() as u64;
        // GIF delays are in hundredths of a second. Each frame gets the
        // difference of the rounded running times, so 66.7 ms frames come
        // out 7, 6, 7 … and a 10 s clip still lasts 10 s (not 10.5 s).
        let mut elapsed_ms = 0u64;
        let mut idx = vec![0u8; pixels];
        for (i, f) in r.frames.iter().enumerate() {
            ctx.check_cancelled()?;
            for (slot, px) in idx.iter_mut().zip(f.data[..size].as_chunks::<4>().0) {
                *slot = match transparent {
                    Some(t) if px[3] < OPAQUE => t,
                    _ => palette.index(px),
                };
            }
            let start_cs = (elapsed_ms + 5) / 10;
            elapsed_ms = elapsed_ms.saturating_add(u64::from(f.delay_ms));
            let delay =
                u16::try_from(((elapsed_ms + 5) / 10).saturating_sub(start_cs)).unwrap_or(u16::MAX);
            let frame = if diff && i > 0 {
                changed_frame(&idx, &mut screen, w, h, transparent.unwrap_or(0), delay)
            } else {
                if diff {
                    for (s, &v) in screen.iter_mut().zip(&idx) {
                        *s = u16::from(v);
                    }
                }
                gif::Frame {
                    width: w,
                    height: h,
                    buffer: Cow::Borrowed(&idx),
                    transparent: if alpha { transparent } else { None },
                    delay,
                    dispose: if alpha && many {
                        gif::DisposalMethod::Background
                    } else {
                        gif::DisposalMethod::Keep
                    },
                    ..gif::Frame::default()
                }
            };
            enc.write_frame(&frame).map_err(|e| encode_err(GIF, e))?;
            ctx.progress(i as u64 + 1, total, "frame");
        }
    }
    Ok(out)
}

/// The rectangle of `idx` that differs from `screen`, with unchanged pixels
/// inside it transparent; `screen` is updated. A frame equal to the last one
/// is a single transparent pixel, so its delay still counts.
fn changed_frame<'a>(
    idx: &[u8],
    screen: &mut [u16],
    w: u16,
    h: u16,
    t: u8,
    delay: u16,
) -> gif::Frame<'a> {
    let (wu, hu) = (usize::from(w), usize::from(h));
    let (mut x0, mut y0, mut x1, mut y1) = (wu, hu, 0usize, 0usize);
    for y in 0..hu {
        let row = y * wu;
        for x in 0..wu {
            if screen[row + x] != u16::from(idx[row + x]) {
                x0 = x0.min(x);
                x1 = x1.max(x + 1);
                y0 = y0.min(y);
                y1 = y1.max(y + 1);
            }
        }
    }
    let keep = gif::DisposalMethod::Keep;
    if x1 == 0 {
        return gif::Frame {
            width: 1,
            height: 1,
            buffer: Cow::Owned(vec![t]),
            transparent: Some(t),
            delay,
            dispose: keep,
            ..gif::Frame::default()
        };
    }
    let mut buf = Vec::with_capacity((x1 - x0) * (y1 - y0));
    for y in y0..y1 {
        let row = y * wu;
        for x in x0..x1 {
            let v = idx[row + x];
            if screen[row + x] == u16::from(v) {
                buf.push(t);
            } else {
                screen[row + x] = u16::from(v);
                buf.push(v);
            }
        }
    }
    // x0 < x1 <= w and y0 < y1 <= h, all from u16 values.
    gif::Frame {
        left: u16::try_from(x0).unwrap_or(0),
        top: u16::try_from(y0).unwrap_or(0),
        width: u16::try_from(x1 - x0).unwrap_or(w),
        height: u16::try_from(y1 - y0).unwrap_or(h),
        buffer: Cow::Owned(buf),
        transparent: Some(t),
        delay,
        dispose: keep,
        ..gif::Frame::default()
    }
}

/// The image's own colours when they fit, else a NeuQuant palette trained
/// on pixels sampled evenly from every frame.
fn build_palette(r: &Raster, size: usize, colors: usize) -> Palette {
    // Exact colours: a sorted list of at most `colors`, abandoned as soon as
    // one more turns up (a photo stops within its first rows).
    let mut exact: Vec<u32> = Vec::new();
    let mut fits = true;
    'frames: for f in &r.frames {
        for p in f.data[..size].as_chunks::<4>().0 {
            if p[3] < OPAQUE {
                continue;
            }
            let key = rgb_key(p);
            if let Err(at) = exact.binary_search(&key) {
                if exact.len() == colors {
                    fits = false;
                    break 'frames;
                }
                exact.insert(at, key);
            }
        }
    }
    if fits {
        if exact.is_empty() {
            exact.push(0);
        }
        return Palette::Exact(exact);
    }

    let pixels_per_frame = size / 4;
    let all = pixels_per_frame.saturating_mul(r.frames.len()).max(1);
    let step = all.div_ceil(SAMPLE_PIXELS).max(1);
    let mut sample = Vec::with_capacity(all.div_ceil(step).min(SAMPLE_PIXELS) * 4);
    let mut n = 0usize;
    for f in &r.frames {
        for p in f.data[..size].as_chunks::<4>().0 {
            if n.is_multiple_of(step) && p[3] >= OPAQUE {
                sample.extend_from_slice(&[p[0], p[1], p[2], 255]);
            }
            n += 1;
        }
    }
    if sample.is_empty() {
        sample.extend_from_slice(&[0, 0, 0, 255]);
    }
    // NeuQuant learns from every `samplefac`-th pixel: all of a small
    // sample, about 350 000 of a large one, so training stays well under a
    // second.
    let samplefac =
        i32::try_from((sample.len() / 4).div_ceil(LEARN_PIXELS).clamp(1, 10)).unwrap_or(10);
    let quant = NeuQuant::new(samplefac, colors, &sample);
    let mut palette: Vec<[u8; 3]> = quant.color_map_rgb().as_chunks::<3>().0.to_vec();
    refine(&mut palette, &sample);
    Palette::Trained {
        nearest: Nearest::new(&palette),
        colors: palette,
        table: vec![UNKNOWN; BINS],
    }
}

/// k-means on a 6-bit histogram of the sample: each colour moves to the mean
/// of the pixels nearest to it. NeuQuant spreads colours well but misses flat
/// areas by up to 15 levels; after this a flat colour is matched exactly.
fn refine(palette: &mut [[u8; 3]], sample: &[u8]) {
    // Per bin: pixel count and the sums of the real channel values.
    let mut hist = vec![[0u32; 4]; BINS];
    for p in sample.as_chunks::<4>().0 {
        if let Some(h) = hist.get_mut(bin_of(p)) {
            h[0] = h[0].saturating_add(1);
            for k in 0..3 {
                h[k + 1] = h[k + 1].saturating_add(u32::from(p[k]));
            }
        }
    }
    let bins: Vec<(u64, [u64; 3], [i32; 3])> = hist
        .iter()
        .filter(|h| h[0] > 0)
        .map(|h| {
            let n = u64::from(h[0]);
            let sums = [u64::from(h[1]), u64::from(h[2]), u64::from(h[3])];
            let mean = sums.map(|s| i32::try_from((s + n / 2) / n).unwrap_or(0));
            (n, sums, mean)
        })
        .collect();
    drop(hist);
    for _ in 0..REFINE_PASSES {
        let nearest = Nearest::new(palette);
        let mut acc = vec![(0u64, [0u64; 3]); palette.len()];
        for (n, sums, mean) in &bins {
            if let Some(a) = acc.get_mut(usize::from(nearest.find(*mean))) {
                a.0 += n;
                for (t, s) in a.1.iter_mut().zip(sums) {
                    *t += s;
                }
            }
        }
        for (c, (n, sums)) in palette.iter_mut().zip(&acc) {
            if *n > 0 {
                *c = sums.map(|s| u8::try_from((s + n / 2) / n).unwrap_or(255));
            }
        }
    }
}
