//! AV1 encoding with rav1e. Assembly and C build scripts are disabled.

use crate::color::{Space, bytes_per_pixel, rgb_to_i420};
use crate::model::{Codec, Sample, Track, TrackKind};
use crate::util::{corrupt, unsupported};
use oxi_core::ir::{Frame, PixelFormat, Raster};
use oxi_core::{Ctx, OxiError, Result};
use rav1e::prelude::*;

pub struct Encoded {
    pub track: Track,
}

/// Inputs for [`encode_av1`].
#[derive(Clone, Copy)]
pub struct Av1Job<'a> {
    pub frames: &'a [Frame],
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub timescale: u32,
    pub durations: &'a [u32],
    pub key_interval: u32,
}

/// Encode raster frames as AV1. Durations are in the job timescale, one per frame.
pub fn encode_av1(ctx: &Ctx, job: Av1Job<'_>) -> Result<Encoded> {
    let Av1Job {
        frames,
        width,
        height,
        format,
        timescale,
        durations,
        key_interval,
    } = job;
    if frames.is_empty() {
        return Err(corrupt("EMPTY", "there are no frames to encode"));
    }
    if durations.len() != frames.len() {
        return Err(OxiError::internal("frame and duration counts differ"));
    }
    let (width, height) = even_size(ctx, width, height);
    let count = u32::try_from(frames.len()).unwrap_or(u32::MAX);
    ctx.limits.check_pixels(width, height, count)?;
    let bpp = bytes_per_pixel(format)?;
    let frame_bytes = u64::from(width)
        .saturating_mul(u64::from(height))
        .saturating_mul(u64::from(bpp as u32))
        .saturating_mul(u64::from(count));
    if frame_bytes > ctx.limits.max_decompressed_bytes {
        return Err(OxiError::limit(
            "decompressed",
            "the frames to encode exceed the decompressed-byte limit",
        ));
    }
    let mut enc = EncoderConfig::with_speed_preset(10);
    enc.width = width as usize;
    enc.height = height as usize;
    enc.time_base = Rational {
        num: 1,
        den: u64::from(timescale.max(1)),
    };
    enc.low_latency = true;
    enc.tiles = 1;
    enc.still_picture = frames.len() == 1;
    // The matrix a player assumes for this size, and said in the stream too.
    let space = Space::guess(width, height);
    enc.color_description = Some(if space.h273() == 1 {
        ColorDescription {
            color_primaries: ColorPrimaries::BT709,
            transfer_characteristics: TransferCharacteristics::BT709,
            matrix_coefficients: MatrixCoefficients::BT709,
        }
    } else {
        ColorDescription {
            color_primaries: ColorPrimaries::BT601,
            transfer_characteristics: TransferCharacteristics::BT601,
            matrix_coefficients: MatrixCoefficients::BT601,
        }
    });
    let key = u64::from(key_interval.max(1));
    enc.set_key_frame_interval(key, key);
    let cfg = Config::new().with_encoder_config(enc).with_threads(1);
    let mut rctx: Context<u8> = cfg
        .new_context()
        .map_err(|err| unsupported("ENCODE", format!("AV1 encoder rejected the frames: {err}")))?;
    let header = rctx.container_sequence_header();
    let mut packets = Vec::new();
    for (i, frame) in frames.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, frames.len() as u64, "frame");
        let rgb = padded_rgb(&frame.data, width, height, bpp)?;
        let (y, u, v) = rgb_to_i420(&rgb, width, height, bpp, space)?;
        let mut yuv = rctx.new_frame();
        paint(&mut yuv.planes[0], &y, width as usize)?;
        let cw = width.div_ceil(2) as usize;
        paint(&mut yuv.planes[1], &u, cw)?;
        paint(&mut yuv.planes[2], &v, cw)?;
        let lw = width as usize;
        let lh = height as usize;
        yuv.planes[0].pad(lw, lh);
        yuv.planes[1].pad(lw, lh);
        yuv.planes[2].pad(lw, lh);
        let params = FrameParameters {
            frame_type_override: if i % key_interval.max(1) as usize == 0 {
                FrameTypeOverride::Key
            } else {
                FrameTypeOverride::No
            },
            ..FrameParameters::default()
        };
        rctx.send_frame((yuv, params)).map_err(encode_err)?;
        drain(&mut rctx, &mut packets, false)?;
    }
    rctx.send_frame(None).map_err(encode_err)?;
    drain(&mut rctx, &mut packets, true)?;
    if packets.len() != frames.len() {
        return Err(unsupported(
            "ENCODE",
            format!(
                "the AV1 encoder returned {} packets for {} frames",
                packets.len(),
                frames.len()
            ),
        ));
    }
    packets.sort_by_key(|p| p.input_frameno);
    let mut seq = None;
    for packet in &packets {
        if let Some(obu) = sequence_obu(&packet.data) {
            seq = Some(obu);
            break;
        }
    }
    let mut config = header;
    if let Some(obu) = seq {
        config.extend_from_slice(&obu);
    }
    let mut pts = 0u64;
    let mut samples = Vec::with_capacity(packets.len());
    for (packet, dur) in packets.iter().zip(durations.iter()) {
        let key = matches!(packet.frame_type, FrameType::KEY | FrameType::INTRA_ONLY);
        samples.push(Sample {
            data: packet.data.clone(),
            duration: (*dur).max(1),
            pts,
            cto: 0,
            keyframe: key,
        });
        pts = pts.saturating_add(u64::from((*dur).max(1)));
    }
    let default_duration = durations.first().copied().unwrap_or(1).max(1);
    Ok(Encoded {
        track: Track {
            id: 1,
            kind: TrackKind::Video,
            codec: Codec::Av1,
            fourcc: *b"av01",
            config,
            width,
            height,
            sample_rate: 0,
            channels: 0,
            timescale,
            sample_count: count,
            default_duration,
            duration_ticks: pts,
            delay: 0,
            codec_delay_ns: 0,
            rotation: 0,
            language: *b"und",
            samples,
        },
    })
}

fn even_size(ctx: &Ctx, width: u32, height: u32) -> (u32, u32) {
    let w = width + (width & 1);
    let h = height + (height & 1);
    if w != width || h != height {
        ctx.warn(
            "W-VIDEO-PADDED",
            format!("padded {width}x{height} to {w}x{h} for 4:2:0"),
        );
    }
    (w.max(2), h.max(2))
}

fn padded_rgb(src: &[u8], width: u32, height: u32, bpp: usize) -> Result<Vec<u8>> {
    let need = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(bpp))
        .ok_or_else(|| corrupt("PIXEL", "frame dimensions overflow"))?;
    if src.len() >= need && width.is_multiple_of(2) && height.is_multiple_of(2) {
        return Ok(src[..need].to_vec());
    }
    // The source may be the unpadded size. Repeat the last row and column.
    let src_w = if width.is_multiple_of(2) {
        width
    } else {
        width.saturating_sub(1)
    };
    let src_h = if height.is_multiple_of(2) {
        height
    } else {
        height.saturating_sub(1)
    };
    let src_need = (src_w as usize)
        .saturating_mul(src_h as usize)
        .saturating_mul(bpp);
    if src.len() < src_need && src.len() < need {
        return Err(corrupt("PIXEL", "a frame is shorter than its dimensions"));
    }
    if src.len() >= need {
        return Ok(src[..need].to_vec());
    }
    let mut out = vec![0u8; need];
    let dw = width as usize;
    let sw = src_w as usize;
    for row in 0..height as usize {
        let srow = row.min(src_h as usize - 1);
        for col in 0..dw {
            let scol = col.min(sw - 1);
            let from = (srow * sw + scol) * bpp;
            let to = (row * dw + col) * bpp;
            if let (Some(dst), Some(pix)) = (out.get_mut(to..to + bpp), src.get(from..from + bpp)) {
                dst.copy_from_slice(pix);
            }
        }
    }
    Ok(out)
}

fn paint(plane: &mut Plane<u8>, src: &[u8], stride: usize) -> Result<()> {
    if plane.cfg.stride == 0 || stride == 0 {
        return Err(corrupt("ENCODE", "the encoder plane has no stride"));
    }
    plane.copy_from_raw_u8(src, stride, 1);
    Ok(())
}

fn drain(ctx: &mut Context<u8>, out: &mut Vec<Packet<u8>>, finishing: bool) -> Result<()> {
    let mut spins = 0u32;
    loop {
        match ctx.receive_packet() {
            Ok(packet) => {
                out.push(packet);
                spins = 0;
            }
            Err(EncoderStatus::Encoded) => {
                spins += 1;
                if spins > 16 {
                    break;
                }
            }
            Err(EncoderStatus::NeedMoreData) => break,
            Err(EncoderStatus::LimitReached) => return Ok(()),
            Err(err) => {
                if finishing {
                    return Err(encode_err(err));
                }
                break;
            }
        }
    }
    Ok(())
}

fn encode_err(err: EncoderStatus) -> OxiError {
    unsupported("ENCODE", format!("AV1 encoding failed: {err}"))
}

fn sequence_obu(packet: &[u8]) -> Option<Vec<u8>> {
    let mut i = 0usize;
    while i < packet.len() {
        let b = *packet.get(i)?;
        if b & 0x80 != 0 {
            return None;
        }
        let obu_type = (b >> 3) & 0x0F;
        let ext = (b & 0x04) != 0;
        let has_size = (b & 0x02) != 0;
        let mut header = 1usize;
        if ext {
            header += 1;
        }
        if i + header > packet.len() {
            return None;
        }
        let (payload, size_len) = if has_size {
            read_leb128(packet.get(i + header..)?)?
        } else {
            (packet.len() - i - header, 0)
        };
        let total = header + size_len + payload;
        let end = i.checked_add(total)?;
        if end > packet.len() {
            return None;
        }
        if obu_type == 1 {
            return Some(packet[i..end].to_vec());
        }
        if !has_size {
            break;
        }
        i = end;
    }
    None
}

fn read_leb128(data: &[u8]) -> Option<(usize, usize)> {
    let mut value = 0usize;
    for i in 0..8 {
        let b = *data.get(i)?;
        value |= usize::from(b & 0x7F) << (i * 7);
        if b & 0x80 == 0 {
            return Some((value, i + 1));
        }
    }
    None
}

/// Frames of one raster, using each frame's delay as the sample duration.
pub fn raster_frames(raster: &Raster) -> Result<(u32, Vec<u32>)> {
    if raster.frames.is_empty() {
        return Err(corrupt("EMPTY", "the raster has no frames"));
    }
    let mut durations = Vec::with_capacity(raster.frames.len());
    for frame in &raster.frames {
        let delay = if frame.delay_ms == 0 {
            100
        } else {
            frame.delay_ms
        };
        durations.push(delay);
    }
    Ok((1000, durations))
}
