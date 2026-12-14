//! Remux between the ISO family (MP4, MOV) and the Matroska family (MKV,
//! WebM) without re-encoding.
//!
//! Sample payloads copy as they are: MP4 samples and Matroska blocks hold the
//! same length-prefixed NAL units for H.264 and HEVC, the same OBUs for AV1
//! and the same frames for VP8, VP9, AAC and Opus. What changes is the codec
//! configuration and the timing model:
//!
//! - MP4 stores decode times (`stts`), composition offsets (`ctts`) and an
//!   edit list that hides the B-frame reorder delay.
//! - Matroska stores blocks in decode order, each with its presentation time.

use crate::model::{Codec, Sample, Track, TrackKind};
use crate::util::corrupt;
use oxi_core::{Ctx, Result};

/// Turn a track read from MP4/MOV into one the Matroska muxer writes.
pub fn iso_to_ebml(ctx: &Ctx, track: &mut Track) -> Result<()> {
    track.config = match track.codec {
        Codec::Aac if !track.config.is_empty() => esds_to_asc(&track.config).ok_or_else(|| {
            corrupt(
                "AAC-CONFIG",
                "the AAC track's esds box holds no AudioSpecificConfig",
            )
        })?,
        // `vpcC` has no Matroska equivalent; VP9 frames carry their own
        // profile, bit depth and colour space.
        Codec::Vp8 | Codec::Vp9 => Vec::new(),
        _ => std::mem::take(&mut track.config),
    };
    // Video presentation times lose the edit-list delay so the first frame
    // shows at 0, as in the source. Audio keeps its decode times: an AAC or
    // Opus priming edit has no exact Matroska equivalent (Opus carries its
    // pre-skip in OpusHead and CodecDelay).
    let shift = if track.kind == TrackKind::Video {
        i64::try_from(track.delay).unwrap_or(i64::MAX)
    } else {
        0
    };
    let total = track.samples.len() as u64;
    for (i, sample) in track.samples.iter_mut().enumerate() {
        tick(ctx, i, total)?;
        let present = sample.present().saturating_sub(shift).max(0);
        sample.pts = u64::try_from(present).unwrap_or(0);
        sample.cto = 0;
    }
    if track.kind == TrackKind::Audio && track.timescale > 0 {
        // An audio edit is encoder priming: Matroska says it as CodecDelay,
        // as FFmpeg writes it. Opus falls back to its OpusHead pre-skip.
        track.codec_delay_ns = u64::try_from(
            (u128::from(track.delay) * 1_000_000_000 + u128::from(track.timescale / 2))
                / u128::from(track.timescale),
        )
        .unwrap_or(0);
    }
    track.delay = 0;
    Ok(())
}

/// Turn a track read from Matroska/WebM into one the MP4 muxer writes.
pub fn ebml_to_iso(ctx: &Ctx, track: &mut Track) -> Result<()> {
    match track.codec {
        Codec::Aac if !track.config.is_empty() => {
            track.config = asc_to_esds(&track.config)?;
        }
        Codec::Vp9 => {
            track.config = vpcc_for(ctx, track);
        }
        _ => {}
    }
    if !audio_timing(ctx, track)? {
        rebuild_decode_times(ctx, track)?;
    }
    track.sample_count = u32::try_from(track.samples.len()).unwrap_or(u32::MAX);
    track.duration_ticks = track.samples.iter().map(|s| u64::from(s.duration)).sum();
    track.default_duration = track.samples.first().map(|s| s.duration).unwrap_or(0);
    Ok(())
}

fn tick(ctx: &Ctx, i: usize, total: u64) -> Result<()> {
    if i.is_multiple_of(32) {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, total, "frame");
    }
    Ok(())
}

/// AAC and Opus going to MP4: exact sample durations at the audio rate
/// instead of millisecond block timestamps. Returns false (and changes
/// nothing) when a frame length cannot be worked out.
fn audio_timing(ctx: &Ctx, track: &mut Track) -> Result<bool> {
    if track.kind != TrackKind::Audio || track.samples.is_empty() {
        return Ok(false);
    }
    let (rate, durations) = match track.codec {
        Codec::Aac if track.sample_rate > 0 => {
            let len = aac_frame_length(&track.config);
            (track.sample_rate, vec![len; track.samples.len()])
        }
        Codec::Opus => {
            let mut out = Vec::with_capacity(track.samples.len());
            for (i, sample) in track.samples.iter().enumerate() {
                tick(ctx, i, track.samples.len() as u64)?;
                match opus_samples(&sample.data) {
                    Some(n) => out.push(n),
                    None => return Ok(false),
                }
            }
            (48_000, out)
        }
        _ => return Ok(false),
    };
    let mut dts = 0u64;
    for (sample, dur) in track.samples.iter_mut().zip(durations) {
        sample.pts = dts;
        sample.cto = 0;
        sample.duration = dur;
        dts = dts.saturating_add(u64::from(dur));
    }
    track.timescale = rate;
    // AAC priming becomes an edit list again. Opus keeps its pre-skip in
    // dOps alone, as FFmpeg writes it.
    track.delay = if track.codec == Codec::Aac {
        u64::try_from(
            (u128::from(track.codec_delay_ns) * u128::from(rate) + 500_000_000) / 1_000_000_000,
        )
        .unwrap_or(0)
    } else {
        0
    };
    track.codec_delay_ns = 0;
    Ok(true)
}

/// Matroska gives presentation times in decode order. MP4 wants decode
/// times plus composition offsets: decode time `i` is the `i`-th smallest
/// presentation time, the offset is the difference plus the reorder delay
/// (so it is never negative), and the edit list hides that delay again.
fn rebuild_decode_times(ctx: &Ctx, track: &mut Track) -> Result<()> {
    let n = track.samples.len();
    if n == 0 {
        return Ok(());
    }
    let present: Vec<u64> = track.samples.iter().map(|s| s.pts).collect();
    let mut sorted = present.clone();
    sorted.sort_unstable();
    let base = sorted.first().copied().unwrap_or(0);
    let delay = present
        .iter()
        .zip(&sorted)
        .map(|(p, s)| s.saturating_sub(*p))
        .max()
        .unwrap_or(0);
    let fallback = track.default_duration;
    let mut last_duration = 0u32;
    for (i, sample) in track.samples.iter_mut().enumerate() {
        tick(ctx, i, n as u64)?;
        let here = sorted.get(i).copied().unwrap_or(base);
        let duration = match sorted.get(i + 1) {
            Some(next) => u32::try_from(next - here)
                .map_err(|_| corrupt("TIMESTAMP", "two frames are too far apart for MP4"))?,
            None if fallback > 0 => fallback,
            None if last_duration > 0 => last_duration,
            None => 1,
        };
        let offset = i128::from(present.get(i).copied().unwrap_or(here)) - i128::from(here)
            + i128::from(delay);
        sample.cto = i32::try_from(offset)
            .map_err(|_| corrupt("TIMESTAMP", "a frame is reordered too far for MP4"))?;
        sample.pts = here - base;
        sample.duration = duration;
        last_duration = duration;
    }
    track.delay = delay;
    track.codec_delay_ns = 0;
    Ok(())
}

// ---------------------------------------------------------------- bits

struct Bits<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Bits<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.pos / 8)?;
        let bit = (byte >> (7 - self.pos % 8)) & 1;
        self.pos += 1;
        Some(u32::from(bit))
    }

    fn bits(&mut self, n: u32) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n.min(32) {
            v = (v << 1) | self.bit()?;
        }
        Some(v)
    }
}

// ---------------------------------------------------------------- AAC

/// The `DecoderSpecificInfo` (AudioSpecificConfig) inside an `esds` box
/// payload (version and flags first, then the ES descriptor).
pub fn esds_to_asc(esds: &[u8]) -> Option<Vec<u8>> {
    let body = esds.get(4..)?;
    let (tag, start, end) = descriptor(body, 0)?;
    if tag != 0x03 {
        return None;
    }
    let flags = *body.get(start.checked_add(2)?)?;
    let mut at = start + 3;
    if flags & 0x80 != 0 {
        at += 2;
    }
    if flags & 0x40 != 0 {
        let url = usize::from(*body.get(at)?);
        at = at.checked_add(1 + url)?;
    }
    if flags & 0x20 != 0 {
        at += 2;
    }
    while at < end {
        let (tag, s, e) = descriptor(body, at)?;
        if tag == 0x04 {
            let mut inner = s.checked_add(13)?;
            while inner < e {
                let (t, s3, e3) = descriptor(body, inner)?;
                if t == 0x05 {
                    return body.get(s3..e3).map(<[u8]>::to_vec);
                }
                inner = e3;
            }
            return None;
        }
        at = e;
    }
    None
}

/// (tag, body start, body end) of the MPEG-4 descriptor at `at`. A length
/// that runs past the buffer is clamped to it, as players do.
fn descriptor(data: &[u8], at: usize) -> Option<(u8, usize, usize)> {
    let tag = *data.get(at)?;
    let mut len = 0usize;
    let mut i = at + 1;
    for _ in 0..4 {
        let b = *data.get(i)?;
        i += 1;
        len = (len << 7) | usize::from(b & 0x7F);
        if b & 0x80 == 0 {
            break;
        }
    }
    let end = i.checked_add(len)?.min(data.len());
    Some((tag, i, end))
}

fn put_descriptor(out: &mut Vec<u8>, tag: u8, body: &[u8]) -> Result<()> {
    let len = u32::try_from(body.len())
        .ok()
        .filter(|n| *n < (1 << 28))
        .ok_or_else(|| corrupt("AAC-CONFIG", "the AAC configuration is too large"))?;
    out.push(tag);
    out.push(0x80 | ((len >> 21) & 0x7F) as u8);
    out.push(0x80 | ((len >> 14) & 0x7F) as u8);
    out.push(0x80 | ((len >> 7) & 0x7F) as u8);
    out.push((len & 0x7F) as u8);
    out.extend_from_slice(body);
    Ok(())
}

/// An `esds` box payload around an AudioSpecificConfig, as FFmpeg writes it.
pub fn asc_to_esds(asc: &[u8]) -> Result<Vec<u8>> {
    let mut dsi = Vec::new();
    put_descriptor(&mut dsi, 0x05, asc)?;
    // objectTypeIndication 0x40 (MPEG-4 audio), streamType 5 (audio) << 2 | 1,
    // then buffer size (24 bits), max and average bit rate: unknown, 0.
    let mut dcd_body = vec![0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    dcd_body.extend_from_slice(&dsi);
    let mut es_body = vec![0, 1, 0];
    put_descriptor(&mut es_body, 0x04, &dcd_body)?;
    put_descriptor(&mut es_body, 0x06, &[0x02])?;
    let mut out = vec![0, 0, 0, 0];
    put_descriptor(&mut out, 0x03, &es_body)?;
    Ok(out)
}

/// Samples per AAC frame: 960 when the GASpecificConfig says so, else 1024.
fn aac_frame_length(asc: &[u8]) -> u32 {
    let mut r = Bits::new(asc);
    let read = |r: &mut Bits<'_>| -> Option<u32> {
        let mut aot = r.bits(5)?;
        if aot == 31 {
            aot = 32 + r.bits(6)?;
        }
        if r.bits(4)? == 15 {
            r.bits(24)?;
        }
        r.bits(4)?;
        if matches!(aot, 1..=4 | 6 | 7 | 17 | 19..=23) && r.bit()? == 1 {
            Some(960)
        } else {
            Some(1024)
        }
    };
    read(&mut r).unwrap_or(1024)
}

// ---------------------------------------------------------------- Opus

/// Samples (at 48 kHz) in one Opus packet, from its TOC byte (RFC 6716 3.1).
pub fn opus_samples(packet: &[u8]) -> Option<u32> {
    let toc = *packet.first()?;
    let config = usize::from(toc >> 3);
    let size: u32 = if config < 12 {
        [480, 960, 1920, 2880][config % 4]
    } else if config < 16 {
        [480, 960][config % 2]
    } else {
        [120, 240, 480, 960][config % 4]
    };
    let frames = match toc & 3 {
        0 => 1,
        1 | 2 => 2,
        _ => u32::from(*packet.get(1)? & 0x3F),
    };
    let total = size.checked_mul(frames)?;
    (total > 0 && total <= 5760).then_some(total)
}

// ---------------------------------------------------------------- VP9

/// A `vpcC` payload (version 1) for a VP9 track, read from the first
/// keyframe's uncompressed header. Falls back to profile 0, 8-bit 4:2:0
/// with a warning when no keyframe header can be read.
fn vpcc_for(ctx: &Ctx, track: &Track) -> Vec<u8> {
    let level = vp9_level(track.width, track.height);
    let found = track
        .samples
        .iter()
        .filter(|s| s.keyframe)
        .take(4)
        .find_map(|s: &Sample| vp9_header(&s.data));
    let header = found.unwrap_or_else(|| {
        ctx.warn(
            "W-VIDEO-VP9-CONFIG",
            "no VP9 keyframe header was readable; the MP4 says profile 0, 8-bit 4:2:0",
        );
        Vp9Header {
            profile: 0,
            bit_depth: 8,
            chroma: 0,
            full_range: 0,
            matrix: 2,
        }
    });
    vec![
        1,
        0,
        0,
        0,
        header.profile,
        level,
        (header.bit_depth << 4) | (header.chroma << 1) | header.full_range,
        2,
        2,
        header.matrix,
        0,
        0,
    ]
}

struct Vp9Header {
    profile: u8,
    bit_depth: u8,
    /// vpcC chromaSubsampling: 0 4:2:0, 2 4:2:2, 3 4:4:4.
    chroma: u8,
    full_range: u8,
    /// ISO/IEC 23091-2 MatrixCoefficients.
    matrix: u8,
}

fn vp9_header(frame: &[u8]) -> Option<Vp9Header> {
    let mut r = Bits::new(frame);
    if r.bits(2)? != 2 {
        return None;
    }
    let low = r.bit()?;
    let high = r.bit()?;
    let profile = (high << 1) | low;
    if profile == 3 {
        r.bit()?;
    }
    if r.bit()? == 1 {
        return None; // show_existing_frame
    }
    let frame_type = r.bit()?;
    r.bits(2)?; // show_frame, error_resilient_mode
    if frame_type != 0 || r.bits(24)? != 0x49_83_42 {
        return None;
    }
    let bit_depth = if profile >= 2 {
        if r.bit()? == 1 { 12 } else { 10 }
    } else {
        8
    };
    let space = r.bits(3)?;
    let odd_profile = profile == 1 || profile == 3;
    let (full_range, ss_x, ss_y) = if space != 7 {
        let range = r.bit()?;
        if odd_profile {
            (range, r.bit()?, r.bit()?)
        } else {
            (range, 1, 1)
        }
    } else if odd_profile {
        (1, 0, 0)
    } else {
        return None;
    };
    let chroma = match (ss_x, ss_y) {
        (1, 1) => 0,
        (1, 0) => 2,
        _ => 3,
    };
    let matrix = match space {
        1 => 5,
        2 => 1,
        3 => 6,
        4 => 7,
        5 => 9,
        7 => 0,
        _ => 2,
    };
    Some(Vp9Header {
        profile: u8::try_from(profile).ok()?,
        bit_depth,
        chroma,
        full_range: u8::try_from(full_range).ok()?,
        matrix,
    })
}

/// VP9 level from the luma picture size alone (Annex A, max picture size).
fn vp9_level(width: u32, height: u32) -> u8 {
    let size = u64::from(width).saturating_mul(u64::from(height));
    match size {
        0..=36_864 => 10,
        36_865..=73_728 => 11,
        73_729..=122_880 => 20,
        122_881..=245_760 => 21,
        245_761..=552_960 => 30,
        552_961..=983_040 => 31,
        983_041..=2_228_224 => 41,
        2_228_225..=8_912_896 => 51,
        _ => 62,
    }
}
