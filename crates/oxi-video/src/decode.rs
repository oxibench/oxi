//! Frame decoders. AV1, VP8, VP9 and H.264 have pure-Rust decoders.
//! HEVC does not: callers get `E-VIDEO-CODEC-UNSUPPORTED`.

use crate::color::{Yuv, planes_to_rgb};
use crate::model::{Codec, Sample, Track};
use crate::util::{codec_unsupported, corrupt};
use oxi_core::ir::{ColorSpace, Frame, PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};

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
    let span = last - start + 1;
    ctx.limits.check_pixels(
        track.width,
        track.height,
        u32::try_from(span).unwrap_or(u32::MAX),
    )?;
    let decoded = decode_span(ctx, track, &track.samples[start..=last])?;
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

fn decode_span(ctx: &Ctx, track: &Track, samples: &[Sample]) -> Result<Vec<Raster>> {
    let frames = match track.codec {
        Codec::Av1 => decode_av1(ctx, track, samples)?,
        Codec::Vp8 => decode_vp8(ctx, track, samples)?,
        Codec::Vp9 => decode_vp9(ctx, track, samples)?,
        Codec::H264 => decode_h264(ctx, track, samples)?,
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

fn decode_av1(ctx: &Ctx, track: &Track, samples: &[Sample]) -> Result<Vec<Raster>> {
    use rusty_av1d::rust_api::{Decoder, Settings};
    let mut settings = Settings::default();
    settings.set_n_threads(1);
    settings.set_max_frame_delay(1);
    let mut dec = Decoder::with_settings(&settings)
        .map_err(|err| corrupt("DECODE", format!("AV1 decoder failed to start: {err}")))?;
    let mut rasters = Vec::new();
    if track.config.len() > 4 {
        push_av1(
            ctx,
            &mut dec,
            &track.config[4..],
            0,
            track,
            None,
            &mut rasters,
        )?;
    }
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        push_av1(
            ctx,
            &mut dec,
            &sample.data,
            i as i64,
            track,
            Some(sample),
            &mut rasters,
        )?;
    }
    dec.flush();
    pull_av1(ctx, &mut dec, track, None, &mut rasters)?;
    Ok(rasters)
}

fn push_av1(
    ctx: &Ctx,
    dec: &mut rusty_av1d::rust_api::Decoder,
    data: &[u8],
    pts: i64,
    track: &Track,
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
            pull_av1(ctx, dec, track, sample, out)?;
            let _ = dec.send_pending_data();
        }
        Err(err) => {
            return Err(corrupt("DECODE", format!("AV1 decode failed: {err}")));
        }
    }
    pull_av1(ctx, dec, track, sample, out)
}

fn pull_av1(
    ctx: &Ctx,
    dec: &mut rusty_av1d::rust_api::Decoder,
    track: &Track,
    sample: Option<&Sample>,
    out: &mut Vec<Raster>,
) -> Result<()> {
    use rusty_av1d::rust_api::{PixelLayout, PlanarImageComponent};
    for _ in 0..64 {
        match dec.get_picture() {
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

fn decode_vp8(ctx: &Ctx, track: &Track, samples: &[Sample]) -> Result<Vec<Raster>> {
    let mut dec = vp8_decoder::Decoder::new();
    let mut out = Vec::new();
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        match dec.decode(&sample.data) {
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

fn decode_vp9(ctx: &Ctx, track: &Track, samples: &[Sample]) -> Result<Vec<Raster>> {
    let mut dec = rusty_vp9::Vp9Decoder::new();
    let mut out = Vec::new();
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        dec.push(&sample.data, Some(i as i64))
            .map_err(|err| corrupt("DECODE", format!("VP9 decode failed: {err}")))?;
        loop {
            match dec.next_frame() {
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
                    let sub_x = frame.subsampling_x.max(1);
                    let sub_y = frame.subsampling_y.max(1);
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

fn decode_h264(ctx: &Ctx, track: &Track, samples: &[Sample]) -> Result<Vec<Raster>> {
    use rust_h264::decoder::OrderedDecoder;
    use rust_h264::nal::{parse_annex_b, parse_avcc, parse_avcc_config};
    let mut dec = OrderedDecoder::new();
    if let Ok(config) = parse_avcc_config(&track.config) {
        for nal in config.sps_nals.iter().chain(config.pps_nals.iter()) {
            dec.decode_nal(nal)
                .map_err(|err| corrupt("DECODE", format!("H.264 decode failed: {err}")))?;
        }
        let mut out = Vec::new();
        for (i, sample) in samples.iter().enumerate() {
            ctx.check_cancelled()?;
            ctx.progress(i as u64, samples.len() as u64, "frame");
            let nals =
                if sample.data.starts_with(&[0, 0, 0, 1]) || sample.data.starts_with(&[0, 0, 1]) {
                    parse_annex_b(&sample.data)
                } else {
                    parse_avcc(&sample.data, config.length_size)
                };
            for nal in &nals {
                for frame in dec
                    .decode_nal(nal)
                    .map_err(|err| corrupt("DECODE", format!("H.264 decode failed: {err}")))?
                {
                    out.push(h264_frame(ctx, track, sample, &frame)?);
                }
            }
        }
        for frame in dec.flush() {
            let delay = samples
                .last()
                .map(|s| delay_of(s, track.timescale))
                .unwrap_or(0);
            out.push(h264_owned(ctx, &frame, delay)?);
        }
        return Ok(out);
    }
    let mut dec = OrderedDecoder::new();
    let mut out = Vec::new();
    for (i, sample) in samples.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, samples.len() as u64, "frame");
        let nals = parse_annex_b(&sample.data);
        for nal in &nals {
            for frame in dec
                .decode_nal(nal)
                .map_err(|err| corrupt("DECODE", format!("H.264 decode failed: {err}")))?
            {
                out.push(h264_frame(ctx, track, sample, &frame)?);
            }
        }
    }
    for frame in dec.flush() {
        out.push(h264_owned(ctx, &frame, 0)?);
    }
    Ok(out)
}

fn h264_frame(
    ctx: &Ctx,
    track: &Track,
    sample: &Sample,
    frame: &rust_h264::decoder::Frame,
) -> Result<Raster> {
    h264_owned(ctx, frame, delay_of(sample, track.timescale))
}

fn h264_owned(ctx: &Ctx, frame: &rust_h264::decoder::Frame, delay: u32) -> Result<Raster> {
    if frame.bit_depth != 8 {
        return Err(codec_unsupported(&format!("{}-bit h264", frame.bit_depth)));
    }
    let width = frame.width;
    let height = frame.height;
    let y_stride = frame.y.len() / height.max(1) as usize;
    let c_stride = frame.u.len() / (height.max(1) as usize / 2).max(1);
    let rgb = yuv_rgb(&Yuv {
        y: &frame.y,
        u: &frame.u,
        v: &frame.v,
        width,
        height,
        y_stride: y_stride.max(width as usize),
        c_stride: c_stride.max(width as usize / 2),
        sub_x: 2,
        sub_y: 2,
    })?;
    raster(ctx, width, height, rgb, delay)
}
