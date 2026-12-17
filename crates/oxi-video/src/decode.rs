//! Frame decoders. AV1, VP8, VP9 and H.264 have pure-Rust decoders.
//! HEVC does not: callers get `E-VIDEO-CODEC-UNSUPPORTED`.

use crate::color::{BT601, BT709, BT2020, Space, Yuv, planes_to_rgb};
use crate::model::{Codec, Sample, Track};
use crate::util::{codec_unsupported, corrupt};
use oxi_core::ir::{ColorSpace, Frame, PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};

/// Sample indices in presentation order: by decode time plus composition
/// offset, ties kept in decode order. Equal to `0..n` without B-frames.
pub fn presentation_order(track: &Track) -> Vec<usize> {
    let mut order: Vec<usize> = (0..track.samples.len()).collect();
    order.sort_by_key(|&i| track.samples.get(i).map(Sample::present).unwrap_or(0));
    order
}

/// Decode `indices` (into `track.samples`) to still rasters, in that order.
pub fn decode_indices(ctx: &Ctx, track: &Track, indices: &[usize]) -> Result<Vec<Raster>> {
    if !track.codec.decodable() {
        let name = match track.codec {
            Codec::Hevc => "hevc",
            other => other.name(),
        };
        return Err(codec_unsupported(name));
    }
    if track.samples.is_empty() || indices.is_empty() {
        return Err(corrupt("EMPTY", "there is no frame to decode"));
    }
    let last = indices.iter().copied().max().unwrap_or(0);
    let first = indices.iter().copied().min().unwrap_or(0);
    if last >= track.samples.len() {
        return Err(corrupt(
            "FRAME",
            format!("frame {last} is past the end of the video"),
        ));
    }
    let mut start = 0usize;
    for (i, sample) in track.samples.iter().enumerate() {
        if i > first {
            break;
        }
        if sample.keyframe {
            start = i;
        }
    }
    // Only the frames asked for are converted and kept; the others are decoded as references and
    // dropped, so the limit counts the kept frames, not the whole span from the keyframe.
    let mut keep = vec![false; last - start + 1];
    for &index in indices {
        if let Some(k) = keep.get_mut(index - start) {
            *k = true;
        }
    }
    let kept = keep.iter().filter(|&&k| k).count();
    ctx.limits.check_pixels(
        track.width,
        track.height,
        u32::try_from(kept).unwrap_or(u32::MAX),
    )?;
    let wanted = |i: usize| keep.get(i).copied().unwrap_or(false);
    let decoded = decode_span(ctx, track, &track.samples[start..=last], &wanted)?;
    let mut out = Vec::with_capacity(indices.len());
    for index in indices {
        let local = index - start;
        let raster = decoded.get(local).cloned().ok_or_else(|| {
            corrupt(
                "DECODE",
                format!("the decoder did not return frame {index}"),
            )
        })?;
        out.push(raster);
    }
    Ok(out)
}

/// Whether output frame `i` (in sample order) is wanted; the others come back as [`skipped`].
type Keep<'a> = &'a dyn Fn(usize) -> bool;

/// A frame that was decoded (later frames may predict from it) but not asked for: no pixels.
fn skipped(width: u32, height: u32) -> Raster {
    Raster {
        width,
        height,
        format: PixelFormat::Rgb8,
        color: ColorSpace::Srgb,
        icc: None,
        exif: None,
        xmp: None,
        dpi: None,
        frames: Vec::new(),
        loop_count: 0,
    }
}

fn decode_span(ctx: &Ctx, track: &Track, samples: &[Sample], keep: Keep) -> Result<Vec<Raster>> {
    let frames = match track.codec {
        Codec::Av1 => decode_av1(ctx, track, samples, keep)?,
        Codec::Vp8 => decode_vp8(ctx, track, samples, keep)?,
        Codec::Vp9 => decode_vp9(ctx, track, samples, keep)?,
        Codec::H264 => decode_h264(ctx, track, samples, keep)?,
        other => return Err(codec_unsupported(other.name())),
    };
    if frames.len() < samples.len() {
        return Err(corrupt(
            "DECODE",
            format!(
                "decoded {} frames from {} samples",
                frames.len(),
                samples.len()
            ),
        ));
    }
    Ok(frames.into_iter().take(samples.len()).collect())
}

fn raster(ctx: &Ctx, width: u32, height: u32, data: Vec<u8>, delay_ms: u32) -> Result<Raster> {
    if width == 0 || height == 0 {
        return Err(corrupt(
            "DIMENSIONS",
            format!("decoded frame is {width}x{height}"),
        ));
    }
    ctx.limits.check_pixels(width, height, 1)?;
    let bytes = u64::from(width)
        .saturating_mul(u64::from(height))
        .saturating_mul(3);
    if bytes > ctx.limits.max_decompressed_bytes {
        return Err(OxiError::limit(
            "decompressed",
            "a decoded frame exceeds the decompressed-byte limit",
        ));
    }
    Ok(Raster {
        width,
        height,
        format: PixelFormat::Rgb8,
        color: ColorSpace::Srgb,
        icc: None,
        exif: None,
        xmp: None,
        dpi: None,
        frames: vec![Frame { data, delay_ms }],
        loop_count: 0,
    })
}

fn delay_of(sample: &Sample, timescale: u32) -> u32 {
    if timescale == 0 {
        0
    } else {
        u32::try_from(u64::from(sample.duration).saturating_mul(1000) / u64::from(timescale))
            .unwrap_or(u32::MAX)
    }
}

fn yuv_rgb(src: &Yuv<'_>) -> Result<Vec<u8>> {
    planes_to_rgb(src)
}

fn is_again(err: &impl std::fmt::Display) -> bool {
    err.to_string() == "Try again"
}

fn decode_av1(ctx: &Ctx, track: &Track, samples: &[Sample], keep: Keep) -> Result<Vec<Raster>> {
    use rusty_av1d::rust_api::{Decoder, Settings};
    let mut settings = Settings::default();
    settings.set_n_threads(1);
    settings.set_max_frame_delay(1);
    let mut dec = Decoder::with_settings(&settings)
        .map_err(|err| corrupt("DECODE", format!("AV1 decoder failed to start: {err}")))?;
    let mut rasters = Vec::new();
    let a = Av1Run { ctx, track, keep };
    if track.config.len() > 4 {
        push_av1(&a, &mut dec, &track.config[4..], 0, None, &mut rasters)?;
    }
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        push_av1(
            &a,
            &mut dec,
            &sample.data,
            i as i64,
            Some(sample),
            &mut rasters,
        )?;
    }
    dec.flush();
    pull_av1(&a, &mut dec, None, &mut rasters)?;
    Ok(rasters)
}

/// What every AV1 push and pull needs besides the decoder.
struct Av1Run<'a> {
    ctx: &'a Ctx,
    track: &'a Track,
    keep: Keep<'a>,
}

fn push_av1(
    a: &Av1Run,
    dec: &mut rusty_av1d::rust_api::Decoder,
    data: &[u8],
    pts: i64,
    sample: Option<&Sample>,
    out: &mut Vec<Raster>,
) -> Result<()> {
    if data.is_empty() {
        return Ok(());
    }
    let owned: Box<[u8]> = data.to_vec().into_boxed_slice();
    match dec.send_data(owned, None, Some(pts), None) {
        Ok(()) => {}
        Err(err) if is_again(&err) => {
            pull_av1(a, dec, sample, out)?;
            let _ = dec.send_pending_data();
        }
        Err(err) => {
            return Err(corrupt("DECODE", format!("AV1 decode failed: {err}")));
        }
    }
    pull_av1(a, dec, sample, out)
}

fn pull_av1(
    a: &Av1Run,
    dec: &mut rusty_av1d::rust_api::Decoder,
    sample: Option<&Sample>,
    out: &mut Vec<Raster>,
) -> Result<()> {
    let Av1Run { ctx, track, keep } = *a;
    use rusty_av1d::rust_api::{PixelLayout, PlanarImageComponent};
    for _ in 0..64 {
        match dec.get_picture() {
            Ok(pic) if !keep(out.len()) => out.push(skipped(pic.width(), pic.height())),
            Ok(pic) => {
                if pic.bit_depth() != 8 {
                    return Err(codec_unsupported(&format!("{}-bit av1", pic.bit_depth())));
                }
                let (sub_x, sub_y) = match pic.pixel_layout() {
                    PixelLayout::I400 => (1, 1),
                    PixelLayout::I420 => (2, 2),
                    PixelLayout::I422 => (2, 1),
                    PixelLayout::I444 => (1, 1),
                };
                let y = pic.plane(PlanarImageComponent::Y);
                let u = pic.plane(PlanarImageComponent::U);
                let v = pic.plane(PlanarImageComponent::V);
                // The matrix is not read from the picture (that accessor
                // panics on reserved codes): AV1 that does not say, and
                // ours, which says what `Space::guess` picks, use the guess.
                let full = matches!(
                    pic.color_range(),
                    rusty_av1d::rust_api::pixel::YUVRange::Full
                );
                let rgb = yuv_rgb(&Yuv {
                    y,
                    u,
                    v,
                    width: pic.width(),
                    height: pic.height(),
                    y_stride: pic.stride(PlanarImageComponent::Y) as usize,
                    c_stride: pic.stride(PlanarImageComponent::U) as usize,
                    sub_x,
                    sub_y,
                    space: Space {
                        full,
                        ..Space::guess(pic.width(), pic.height())
                    },
                })?;
                let delay = sample.map(|s| delay_of(s, track.timescale)).unwrap_or(0);
                out.push(raster(ctx, pic.width(), pic.height(), rgb, delay)?);
            }
            Err(err) if is_again(&err) => break,
            Err(err) => return Err(corrupt("DECODE", format!("AV1 decode failed: {err}"))),
        }
    }
    Ok(())
}

fn decode_vp8(ctx: &Ctx, track: &Track, samples: &[Sample], keep: Keep) -> Result<Vec<Raster>> {
    let mut dec = vp8_decoder::Decoder::new();
    let mut out = Vec::new();
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        match dec.decode(&sample.data) {
            Ok(Some(pic)) if !keep(out.len()) => out.push(skipped(pic.width, pic.height)),
            Ok(Some(pic)) => {
                let rgb = yuv_rgb(&Yuv {
                    y: pic.y,
                    u: pic.u,
                    v: pic.v,
                    width: pic.width,
                    height: pic.height,
                    y_stride: pic.y_stride,
                    c_stride: pic.uv_stride,
                    sub_x: 2,
                    sub_y: 2,
                    // VP8 is BT.601 by definition.
                    space: BT601,
                })?;
                out.push(raster(
                    ctx,
                    pic.width,
                    pic.height,
                    rgb,
                    delay_of(sample, track.timescale),
                )?);
            }
            Ok(None) => {}
            Err(err) => return Err(corrupt("DECODE", format!("VP8 decode failed: {err}"))),
        }
    }
    Ok(out)
}

fn decode_vp9(ctx: &Ctx, track: &Track, samples: &[Sample], keep: Keep) -> Result<Vec<Raster>> {
    let mut dec = rusty_vp9::Vp9Decoder::new();
    let mut out = Vec::new();
    let mut color_space = None;
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        if color_space.is_none() {
            color_space = vp9_color_space(&sample.data);
        }
        dec.push(&sample.data, Some(i as i64))
            .map_err(|err| corrupt("DECODE", format!("VP9 decode failed: {err}")))?;
        loop {
            match dec.next_frame() {
                Ok(frame) if !keep(out.len()) => out.push(skipped(frame.width, frame.height)),
                Ok(frame) => {
                    if frame.bit_depth != 8 {
                        return Err(codec_unsupported(&format!("{}-bit vp9", frame.bit_depth)));
                    }
                    let y = frame.planes.first().map(Vec::as_slice).unwrap_or(&[]);
                    let u = frame.planes.get(1).map(Vec::as_slice).unwrap_or(&[]);
                    let v = frame.planes.get(2).map(Vec::as_slice).unwrap_or(&[]);
                    let ys = frame
                        .strides
                        .first()
                        .copied()
                        .unwrap_or(frame.width as usize);
                    let cs = frame.strides.get(1).copied().unwrap_or(ys);
                    // rusty_vp9 gives subsampling as a shift (1 = halved),
                    // `Yuv` wants the divisor.
                    let sub_x = if frame.subsampling_x > 0 { 2 } else { 1 };
                    let sub_y = if frame.subsampling_y > 0 { 2 } else { 1 };
                    let rgb = yuv_rgb(&Yuv {
                        y,
                        u,
                        v,
                        width: frame.width,
                        height: frame.height,
                        y_stride: ys,
                        c_stride: cs,
                        sub_x,
                        sub_y,
                        space: match color_space {
                            Some(1 | 3) => BT601,
                            Some(2) => BT709,
                            Some(5) => BT2020,
                            _ => Space::guess(frame.width, frame.height),
                        },
                    })?;
                    out.push(raster(
                        ctx,
                        frame.width,
                        frame.height,
                        rgb,
                        delay_of(sample, track.timescale),
                    )?);
                }
                Err(rusty_vp9::Error::Again) | Err(rusty_vp9::Error::Eof) => break,
                Err(err) => return Err(corrupt("DECODE", format!("VP9 decode failed: {err}"))),
            }
        }
    }
    dec.flush();
    Ok(out)
}

/// One raster per sample, in sample (decode) order.
///
/// MP4 and Matroska store H.264 as length-prefixed NAL units (`avcC`), one
/// access unit per sample. Each sample is fed whole and the decoder is then
/// flushed, which finalises that sample's picture: the frame for sample `i`
/// is exactly the picture coded in sample `i`, whatever the B-frame
/// reordering. Reference marking happens at the same point as when the next
/// picture starts, so later samples still predict from it. Callers put the
/// frames in presentation order with the samples' composition offsets.
/// `color_space` from a VP9 key frame's header; `None` for other frames.
fn vp9_color_space(data: &[u8]) -> Option<u32> {
    let mut r = rusty_vp9::BitReader::new(data);
    let h = rusty_vp9::parse_uncompressed_header(&mut r, &[(0, 0); 8]).ok()?;
    h.key_frame.then_some(h.color_space)
}

fn decode_h264(ctx: &Ctx, track: &Track, samples: &[Sample], keep: Keep) -> Result<Vec<Raster>> {
    use rust_h264::decoder::Decoder;
    use rust_h264::nal::parse_sps_info;
    use rust_h264::nal::{parse_annex_b, parse_avcc, parse_avcc_config};
    let config = parse_avcc_config(&track.config).ok();
    // The SPS's VUI says which matrix and range the encoder used.
    let mut sps = config
        .as_ref()
        .and_then(|c| c.sps_nals.iter().find_map(|n| parse_sps_info(n).ok()));
    let mut dec = Decoder::new();
    if let Some(config) = &config {
        for nal in config.sps_nals.iter().chain(config.pps_nals.iter()) {
            dec.decode_nal(nal).map_err(h264_error)?;
        }
    }
    let mut out = Vec::with_capacity(samples.len());
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        // Length-prefixed when there is an avcC record; Annex B (start codes)
        // only without one. Sniffing start codes in a length-prefixed sample
        // misreads any NAL of 256 to 511 bytes (`00 00 01 xx`).
        let nals = match &config {
            Some(config) => parse_avcc(&sample.data, config.length_size),
            None => parse_annex_b(&sample.data),
        };
        let mut picture = None;
        if sps.is_none() {
            sps = nals.iter().find_map(|n| parse_sps_info(n).ok());
        }
        for nal in &nals {
            // A frame returned here is a picture finished by a new one in the
            // same sample, which a well-formed sample does not have; the
            // sample's own picture is the last one.
            if let Some(frame) = dec.decode_nal(nal).map_err(h264_error)? {
                picture = Some(frame);
            }
        }
        if let Some(frame) = dec.flush() {
            picture = Some(frame);
        }
        let frame = picture.ok_or_else(|| {
            corrupt(
                "DECODE",
                format!("H.264 sample {i} holds no picture the decoder could finish"),
            )
        })?;
        if keep(i) {
            let space = match &sps {
                Some(s) => Space::from_h273(s.matrix, s.full_range, frame.width, frame.height),
                None => Space::guess(frame.width, frame.height),
            };
            out.push(h264_raster(
                ctx,
                &frame,
                space,
                delay_of(sample, track.timescale),
            )?);
        } else {
            out.push(skipped(frame.width, frame.height));
        }
    }
    Ok(out)
}

fn h264_error(err: rust_h264::error::DecodeError) -> OxiError {
    corrupt("DECODE", format!("H.264 decode failed: {err}"))
}

fn h264_raster(
    ctx: &Ctx,
    frame: &rust_h264::decoder::Frame,
    space: Space,
    delay: u32,
) -> Result<Raster> {
    use rust_h264::decoder::ChromaFormat;
    let width = frame.width;
    let height = frame.height;
    ctx.limits.check_pixels(width, height, 1)?;
    let (y, u, v) = match frame.bit_depth {
        8 => (
            std::borrow::Cow::Borrowed(frame.y.as_slice()),
            std::borrow::Cow::Borrowed(frame.u.as_slice()),
            std::borrow::Cow::Borrowed(frame.v.as_slice()),
        ),
        // 10-bit samples are two bytes, little-endian: keep the top 8 bits.
        10 => (
            std::borrow::Cow::Owned(to_8bit(&frame.y)),
            std::borrow::Cow::Owned(to_8bit(&frame.u)),
            std::borrow::Cow::Owned(to_8bit(&frame.v)),
        ),
        depth => return Err(codec_unsupported(&format!("{depth}-bit h264"))),
    };
    let sub_y = match frame.chroma_format {
        ChromaFormat::Yuv420 => 2,
        ChromaFormat::Yuv422 => 1,
    };
    let rgb = yuv_rgb(&Yuv {
        y: &y,
        u: &u,
        v: &v,
        width,
        height,
        y_stride: width as usize,
        c_stride: frame.chroma_width() as usize,
        sub_x: 2,
        sub_y,
        space,
    })?;
    raster(ctx, width, height, rgb, delay)
}

fn to_8bit(plane: &[u8]) -> Vec<u8> {
    plane
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| (u16::from_le_bytes(*p) >> 2).min(255) as u8)
        .collect()
}
