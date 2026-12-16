//! Matroska and WebM demuxer and muxer.
//!
//! Element sizes are bounds-checked against the parent and never used as an
//! allocation length. Master elements recurse only up to `Limits::max_depth`.

use crate::model::{Codec, Container, Load, Movie, Sample, Track, TrackKind};
use crate::util::{corrupt, ticks_to_ms, truncated, unsupported};
use oxi_core::{Ctx, Result};

const EBML: u64 = 0x1A45DFA3;
const DOCTYPE: u64 = 0x4282;
const SEGMENT: u64 = 0x18538067;
const INFO: u64 = 0x1549A966;
const TIMECODE_SCALE: u64 = 0x2AD7B1;
const DURATION: u64 = 0x4489;
const MUXING_APP: u64 = 0x4D80;
const WRITING_APP: u64 = 0x5741;
const TITLE: u64 = 0x7BA9;
const TRACKS: u64 = 0x1654AE6B;
const TRACK_ENTRY: u64 = 0xAE;
const TRACK_NUMBER: u64 = 0xD7;
const TRACK_UID: u64 = 0x73C5;
const TRACK_TYPE: u64 = 0x83;
const CODEC_ID: u64 = 0x86;
const CODEC_PRIVATE: u64 = 0x63A2;
const DEFAULT_DURATION: u64 = 0x23E383;
const VIDEO: u64 = 0xE0;
const PIXEL_WIDTH: u64 = 0xB0;
const PIXEL_HEIGHT: u64 = 0xBA;
const AUDIO: u64 = 0xE1;
const SAMPLING: u64 = 0xB5;
const CHANNELS: u64 = 0x9F;
const CLUSTER: u64 = 0x1F43B675;
const CLUSTER_TC: u64 = 0xE7;
const SIMPLE_BLOCK: u64 = 0xA3;
const BLOCK_GROUP: u64 = 0xA0;
const BLOCK: u64 = 0xA1;
const REFERENCE_BLOCK: u64 = 0xFB;
const TAGS: u64 = 0x1254C367;
const TAG: u64 = 0x7373;
const SIMPLE_TAG: u64 = 0x67C8;
const TAG_NAME: u64 = 0x45A3;
const TAG_STRING: u64 = 0x4487;
const CHAPTERS: u64 = 0x1043A770;
const EDITION: u64 = 0x45B9;
const CHAPTER_ATOM: u64 = 0xB6;
const CHAPTER_DISPLAY: u64 = 0x80;
const CHAP_STRING: u64 = 0x85;
const ATTACHMENTS: u64 = 0x1941A469;
const ATTACHED: u64 = 0x61A7;
const FILE_NAME: u64 = 0x466E;
const FILE_MIME: u64 = 0x4660;
const FILE_DATA: u64 = 0x465C;
const CUES: u64 = 0x1C53BB6B;
const CUE_POINT: u64 = 0xBB;
const CUE_TRACK_POS: u64 = 0xB7;
const CUE_CLUSTER_POS: u64 = 0xF1;
const LANGUAGE: u64 = 0x22B59C;
const PROJECTION: u64 = 0x7670;
const PROJECTION_ROLL: u64 = 0x7675;
const CODEC_DELAY: u64 = 0x56AA;
const SEEK_PRE_ROLL: u64 = 0x56BB;
const SEEK_HEAD: u64 = 0x114D9B74;

/// IDs that end an unknown-size Cluster: the EBML header, a Segment, or any
/// element that lives at the Segment's top level (Matroska spec, section 6.2).
fn ends_cluster(id: u64) -> bool {
    matches!(
        id,
        EBML | SEGMENT | SEEK_HEAD | INFO | TRACKS | CLUSTER | CUES | ATTACHMENTS | CHAPTERS | TAGS
    )
}

/// Where an unknown-size Cluster that starts its payload at `start` ends: at
/// the next top-level ID, or at `end`. Every child must have a known size;
/// the scan advances at least two bytes per element, so it terminates.
fn cluster_end(data: &[u8], start: usize, end: usize) -> Result<usize> {
    let mut at = start;
    while at + 2 <= end {
        let (id, _) = read_raw(data, at, end)?;
        if ends_cluster(id) {
            return Ok(at);
        }
        let child = read_element(data, at, end)?;
        if child.unknown {
            return Err(corrupt(
                "EBML",
                "an element inside an unknown-size cluster has an unknown size",
            )
            .at_offset(at as u64));
        }
        if child.end <= at {
            return Err(corrupt("EBML", "an element did not advance").at_offset(at as u64));
        }
        at = child.end;
    }
    Ok(end)
}

/// Timestamps seen per track while demuxing, to recover durations when the
/// file has no `Duration` and no `DefaultDuration` (live recordings).
#[derive(Clone, Copy)]
struct Timing {
    track: u32,
    first: u64,
    last: u64,
    /// The latest positive gap between consecutive timestamps, in ms.
    step: u64,
}

fn note_time(timing: &mut Vec<Timing>, track: u32, ms: u64) {
    if let Some(t) = timing.iter_mut().find(|t| t.track == track) {
        if ms > t.last {
            t.step = ms - t.last;
            t.last = ms;
        }
        t.first = t.first.min(ms);
    } else {
        timing.push(Timing {
            track,
            first: ms,
            last: ms,
            step: 0,
        });
    }
}

#[derive(Clone, Copy)]
struct El {
    id: u64,
    data_start: usize,
    data_end: usize,
    end: usize,
    unknown: bool,
}

fn element_size(at: usize, size: u64) -> oxi_core::OxiError {
    corrupt(
        "ELEMENT-SIZE",
        format!("an EBML element claims {size} bytes, which does not fit"),
    )
    .at_offset(at as u64)
}

fn read_raw(data: &[u8], pos: usize, end: usize) -> Result<(u64, usize)> {
    let first = *data.get(pos).ok_or_else(|| truncated(pos))?;
    if first == 0 {
        return Err(corrupt("EBML", "invalid EBML integer").at_offset(pos as u64));
    }
    let width = usize::try_from(first.leading_zeros()).unwrap_or(8) + 1;
    if width > 8 || pos.saturating_add(width) > end {
        return Err(element_size(pos, u64::from(width as u32)));
    }
    let mut raw = 0u64;
    for i in 0..width {
        raw = (raw << 8) | u64::from(data[pos + i]);
    }
    Ok((raw, width))
}

fn read_element(data: &[u8], pos: usize, end: usize) -> Result<El> {
    if pos >= end {
        return Err(truncated(pos));
    }
    let (id, id_len) = read_raw(data, pos, end)?;
    let size_at = pos + id_len;
    let (raw, size_len) = read_raw(data, size_at, end)?;
    let marker = 1u64 << (size_len.saturating_mul(7));
    let value = raw & marker.saturating_sub(1);
    let unknown = marker > 1 && value == marker - 1;
    let data_start = size_at + size_len;
    let data_end = if unknown && id == CLUSTER {
        // Live writers (browser MediaRecorder) leave cluster sizes unknown.
        cluster_end(data, data_start.min(end), end)?
    } else if unknown {
        end
    } else {
        let n = usize::try_from(value).map_err(|_| element_size(pos, value))?;
        let last = data_start
            .checked_add(n)
            .ok_or_else(|| element_size(pos, value))?;
        if last > end {
            return Err(element_size(pos, value));
        }
        last
    };
    if data_end < data_start {
        return Err(element_size(pos, value));
    }
    Ok(El {
        id,
        data_start,
        data_end,
        end: data_end,
        unknown,
    })
}

fn bytes<'a>(file: &'a [u8], el: &El) -> Result<&'a [u8]> {
    file.get(el.data_start..el.data_end)
        .ok_or_else(|| truncated(el.data_start))
}

fn uint_of(payload: &[u8]) -> Result<u64> {
    if payload.len() > 8 {
        return Err(corrupt("EBML", "an integer element is wider than 8 bytes"));
    }
    Ok(payload.iter().fold(0u64, |a, b| (a << 8) | u64::from(*b)))
}

fn float_of(payload: &[u8]) -> Result<f64> {
    if payload.len() == 8 {
        let mut b = [0u8; 8];
        b.copy_from_slice(payload);
        Ok(f64::from_be_bytes(b))
    } else if payload.len() == 4 {
        let mut b = [0u8; 4];
        b.copy_from_slice(payload);
        Ok(f64::from(f32::from_be_bytes(b)))
    } else {
        Err(corrupt("EBML", "a float element has the wrong width"))
    }
}

fn text_of(payload: &[u8]) -> String {
    String::from_utf8_lossy(payload)
        .trim_matches('\0')
        .to_string()
}

fn is_master(id: u64) -> bool {
    matches!(
        id,
        EBML | SEGMENT
            | INFO
            | TRACKS
            | TRACK_ENTRY
            | VIDEO
            | AUDIO
            | CLUSTER
            | BLOCK_GROUP
            | TAGS
            | TAG
            | SIMPLE_TAG
            | CHAPTERS
            | EDITION
            | CHAPTER_ATOM
            | CHAPTER_DISPLAY
            | ATTACHMENTS
            | ATTACHED
            | CUES
            | CUE_POINT
            | CUE_TRACK_POS
    )
}

pub fn parse(ctx: &Ctx, file: &[u8], hint: Container, load: Load) -> Result<Movie> {
    ctx.limits
        .check_input(u64::try_from(file.len()).unwrap_or(u64::MAX))?;
    ctx.check_cancelled()?;
    ctx.limits.check_depth(0)?;
    let mut movie = Movie {
        container: if hint.is_ebml() { hint } else { Container::Mkv },
        timescale: 1000,
        duration: 0,
        tracks: Vec::new(),
        tags: Vec::new(),
        gps: false,
        chapters: Vec::new(),
        cover: None,
    };
    let mut saw = false;
    let mut timing = Vec::new();
    let mut at = 0usize;
    while at + 2 <= file.len() {
        let el = read_element(file, at, file.len())?;
        if el.id == EBML {
            if let Some(kind) = doctype(ctx, file, &el, 1)? {
                movie.container = kind;
            }
        } else if el.id == SEGMENT {
            saw = true;
            walk_segment(ctx, file, &el, 1, load, &mut movie, &mut timing)?;
        } else if is_master(el.id) {
            // A master that contains itself still has to honour the depth limit.
            walk_nested(ctx, file, &el, 1)?;
        }
        if el.end <= at {
            return Err(corrupt("EBML", "an element did not advance").at_offset(at as u64));
        }
        at = el.end;
    }
    if !saw {
        return Err(corrupt("EBML", "the file has no Matroska segment"));
    }
    if movie.tracks.is_empty() {
        return Err(corrupt("NO-TRACK", "the file has no tracks"));
    }
    for track in &movie.tracks {
        check_track(ctx, track)?;
    }
    fill_timing(&mut movie, &timing);
    Ok(movie)
}

/// Live recordings carry no `Duration` and no `DefaultDuration`: derive
/// sample durations from timestamp gaps and the movie duration from the last
/// block. Files that state them keep their values.
fn fill_timing(movie: &mut Movie, timing: &[Timing]) {
    let mut end_ms = 0u64;
    for track in &mut movie.tracks {
        let Some(t) = timing.iter().find(|t| t.track == track.id) else {
            continue;
        };
        if track.default_duration == 0 {
            // Matroska blocks are 1 ms ticks here (`timescale` 1000).
            let step = t.step.max(1);
            if track.samples.is_empty() {
                track.duration_ticks = t.last.saturating_sub(t.first).saturating_add(step);
            } else {
                gap_durations(track, step);
                track.duration_ticks = track.samples.iter().map(|s| u64::from(s.duration)).sum();
            }
        }
        let tail = if track.default_duration == 0 {
            t.step.max(1)
        } else {
            u64::from(track.default_duration)
        };
        end_ms = end_ms.max(t.last.saturating_add(tail));
    }
    if movie.duration == 0 {
        movie.duration = end_ms;
    }
}

/// Each sample lasts until the next one in presentation order; the last one
/// gets `step`.
fn gap_durations(track: &mut Track, step: u64) {
    let mut order: Vec<usize> = (0..track.samples.len()).collect();
    order.sort_by_key(|&i| track.samples.get(i).map_or(0, |s| s.pts));
    let clamp = |d: u64| u32::try_from(d.max(1)).unwrap_or(u32::MAX);
    let mut prev_gap = step;
    for pair in order.windows(2) {
        let (Some(&a), Some(&b)) = (pair.first(), pair.get(1)) else {
            continue;
        };
        let pa = track.samples.get(a).map_or(0, |s| s.pts);
        let pb = track.samples.get(b).map_or(0, |s| s.pts);
        let gap = pb.saturating_sub(pa);
        let gap = if gap == 0 { prev_gap } else { gap };
        prev_gap = gap;
        if let Some(s) = track.samples.get_mut(a) {
            s.duration = clamp(gap);
        }
    }
    if let Some(&last) = order.last()
        && let Some(s) = track.samples.get_mut(last)
    {
        s.duration = clamp(step);
    }
}

fn walk_nested(ctx: &Ctx, file: &[u8], el: &El, depth: u32) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    ctx.check_cancelled()?;
    if !is_master(el.id) {
        return Ok(());
    }
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == el.id || is_master(child.id) {
            walk_nested(ctx, file, &child, depth + 1)?;
        }
        if child.end <= at {
            return Err(corrupt("EBML", "an element did not advance"));
        }
        at = child.end;
    }
    Ok(())
}

fn doctype(ctx: &Ctx, file: &[u8], el: &El, depth: u32) -> Result<Option<Container>> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    let mut kind = None;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == DOCTYPE {
            let text = text_of(bytes(file, &child)?);
            kind = Some(if text.eq_ignore_ascii_case("webm") {
                Container::Webm
            } else {
                Container::Mkv
            });
        } else if child.id == EBML {
            walk_nested(ctx, file, &child, depth + 1)?;
        }
        at = child.end;
    }
    Ok(kind)
}

fn walk_segment(
    ctx: &Ctx,
    file: &[u8],
    el: &El,
    depth: u32,
    load: Load,
    movie: &mut Movie,
    timing: &mut Vec<Timing>,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    ctx.check_cancelled()?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        match child.id {
            SEGMENT => walk_segment(ctx, file, &child, depth + 1, load, movie, timing)?,
            INFO => walk_info(ctx, file, &child, depth + 1, movie)?,
            TRACKS => walk_tracks(ctx, file, &child, depth + 1, movie)?,
            CLUSTER => walk_cluster(ctx, file, &child, depth + 1, load, movie, timing)?,
            TAGS => walk_tags(ctx, file, &child, depth + 1, movie)?,
            CHAPTERS => walk_chapters(ctx, file, &child, depth + 1, movie)?,
            ATTACHMENTS => walk_attachments(ctx, file, &child, depth + 1, movie)?,
            CUES => walk_cues(ctx, file, &child, depth + 1)?,
            _ => {
                if is_master(child.id) {
                    walk_nested(ctx, file, &child, depth + 1)?;
                }
            }
        }
        if child.end <= at {
            return Err(corrupt("EBML", "an element did not advance"));
        }
        at = child.end;
    }
    Ok(())
}

fn walk_info(ctx: &Ctx, file: &[u8], el: &El, depth: u32, movie: &mut Movie) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        let payload = bytes(file, &child)?;
        if child.id == DURATION {
            let ms = float_of(payload)?;
            if ms.is_finite() && ms >= 0.0 {
                movie.duration = ms.round() as u64;
            }
        } else if child.id == TITLE {
            let title = text_of(payload);
            if !title.is_empty() {
                movie.tags.push(("title".into(), title));
            }
        } else if child.id == INFO {
            walk_info(ctx, file, &child, depth + 1, movie)?;
        }
        at = child.end;
    }
    Ok(())
}

fn walk_tracks(ctx: &Ctx, file: &[u8], el: &El, depth: u32, movie: &mut Movie) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == TRACK_ENTRY {
            movie.tracks.push(walk_entry(ctx, file, &child, depth + 1)?);
        } else if child.id == TRACKS {
            walk_tracks(ctx, file, &child, depth + 1, movie)?;
        }
        at = child.end;
    }
    Ok(())
}

fn walk_entry(ctx: &Ctx, file: &[u8], el: &El, depth: u32) -> Result<Track> {
    ctx.limits.check_depth(depth)?;
    let mut track = Track {
        id: 1,
        kind: TrackKind::Other,
        codec: Codec::Other,
        fourcc: [0; 4],
        config: Vec::new(),
        width: 0,
        height: 0,
        sample_rate: 0,
        channels: 0,
        timescale: 1000,
        samples: Vec::new(),
        sample_count: 0,
        default_duration: 0,
        duration_ticks: 0,
        delay: 0,
        codec_delay_ns: 0,
        rotation: 0,
        language: *b"und",
    };
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        let payload = bytes(file, &child)?;
        match child.id {
            TRACK_NUMBER => track.id = u32::try_from(uint_of(payload)?).unwrap_or(u32::MAX),
            TRACK_TYPE => {
                track.kind = match uint_of(payload)? {
                    1 => TrackKind::Video,
                    2 => TrackKind::Audio,
                    _ => TrackKind::Other,
                }
            }
            CODEC_ID => track.codec = codec_from_id(&text_of(payload)),
            CODEC_PRIVATE => track.config = payload.to_vec(),
            CODEC_DELAY => track.codec_delay_ns = uint_of(payload)?,
            LANGUAGE => {
                let text = text_of(payload);
                if let Ok(code) = <[u8; 3]>::try_from(text.as_bytes())
                    && code.iter().all(u8::is_ascii_lowercase)
                {
                    track.language = code;
                }
            }
            DEFAULT_DURATION => {
                let ns = uint_of(payload)?;
                track.default_duration = u32::try_from(ns / 1_000_000).unwrap_or(u32::MAX);
            }
            VIDEO => read_video(ctx, file, &child, depth + 1, &mut track)?,
            AUDIO => read_audio(ctx, file, &child, depth + 1, &mut track)?,
            TRACK_ENTRY => return walk_entry(ctx, file, &child, depth + 1),
            _ => {}
        }
        at = child.end;
    }
    Ok(track)
}

fn read_video(ctx: &Ctx, file: &[u8], el: &El, depth: u32, track: &mut Track) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    track.kind = TrackKind::Video;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == PIXEL_WIDTH {
            track.width = dim(bytes(file, &child)?)?;
        } else if child.id == PIXEL_HEIGHT {
            track.height = dim(bytes(file, &child)?)?;
        } else if child.id == PROJECTION {
            read_projection(ctx, file, &child, depth + 1, track)?;
        } else if child.id == VIDEO {
            read_video(ctx, file, &child, depth + 1, track)?;
        }
        at = child.end;
    }
    Ok(())
}

fn read_projection(ctx: &Ctx, file: &[u8], el: &El, depth: u32, track: &mut Track) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == PROJECTION_ROLL {
            track.rotation = rotation_of_roll(float_of(bytes(file, &child)?)?);
        }
        at = child.end;
    }
    Ok(())
}

/// FFmpeg writes its display rotation as the projection roll in degrees.
fn rotation_of_roll(roll: f64) -> u16 {
    if !roll.is_finite() || roll.abs() > 3600.0 {
        return 0;
    }
    // |roll| <= 3600, so the cast is exact after rounding.
    #[allow(clippy::cast_possible_truncation)]
    let degrees = (roll.round() as i32).rem_euclid(360);
    match degrees {
        90 => 90,
        180 => 180,
        270 => 270,
        _ => 0,
    }
}

fn dim(payload: &[u8]) -> Result<u32> {
    let n = uint_of(payload)?;
    u32::try_from(n).map_err(|_| {
        oxi_core::OxiError::limit(
            "pixels",
            format!("a video dimension of {n} pixels exceeds the pixel limit"),
        )
    })
}

fn read_audio(ctx: &Ctx, file: &[u8], el: &El, depth: u32, track: &mut Track) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    track.kind = TrackKind::Audio;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        let payload = bytes(file, &child)?;
        if child.id == SAMPLING {
            let rate = float_of(payload)?;
            if rate.is_finite() && rate > 0.0 && rate < f64::from(u32::MAX) {
                track.sample_rate = rate.round() as u32;
            }
        } else if child.id == CHANNELS {
            track.channels = u16::try_from(uint_of(payload)?).unwrap_or(u16::MAX);
        } else if child.id == AUDIO {
            read_audio(ctx, file, &child, depth + 1, track)?;
        }
        at = child.end;
    }
    Ok(())
}

fn codec_from_id(id: &str) -> Codec {
    match id {
        "V_AV1" => Codec::Av1,
        "V_VP8" => Codec::Vp8,
        "V_VP9" => Codec::Vp9,
        "V_MPEG4/ISO/AVC" => Codec::H264,
        "V_MPEGH/ISO/HEVC" => Codec::Hevc,
        "A_AAC" | "A_AAC/MPEG4/LC" => Codec::Aac,
        "A_OPUS" => Codec::Opus,
        "A_VORBIS" => Codec::Vorbis,
        _ => Codec::Other,
    }
}

fn codec_id(codec: Codec) -> &'static str {
    match codec {
        Codec::Av1 => "V_AV1",
        Codec::Vp8 => "V_VP8",
        Codec::Vp9 => "V_VP9",
        Codec::H264 => "V_MPEG4/ISO/AVC",
        Codec::Hevc => "V_MPEGH/ISO/HEVC",
        Codec::Aac => "A_AAC",
        Codec::Opus => "A_OPUS",
        Codec::Vorbis => "A_VORBIS",
        Codec::Other => "V_UNKNOWN",
    }
}

fn check_track(ctx: &Ctx, track: &Track) -> Result<()> {
    if track.kind == TrackKind::Video {
        if track.width == 0 || track.height == 0 {
            return Err(corrupt(
                "DIMENSIONS",
                format!("video track is {}x{}", track.width, track.height),
            ));
        }
        // Demuxing allocates no frames; decoders check the span they decode.
        ctx.limits.check_pixels(track.width, track.height, 1)?;
    }
    if track.kind == TrackKind::Audio && (track.sample_rate == 0 || track.channels == 0) {
        return Err(corrupt(
            "AUDIO",
            format!(
                "audio track is {} Hz, {} channels",
                track.sample_rate, track.channels
            ),
        ));
    }
    Ok(())
}

fn walk_cluster(
    ctx: &Ctx,
    file: &[u8],
    el: &El,
    depth: u32,
    load: Load,
    movie: &mut Movie,
    timing: &mut Vec<Timing>,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut cluster_ms = 0u64;
    let mut at = el.data_start;
    let mut seen = 0u64;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == CLUSTER_TC {
            cluster_ms = uint_of(bytes(file, &child)?)?;
        } else if child.id == SIMPLE_BLOCK {
            push_block(ctx, file, &child, cluster_ms, movie, load, timing, None)?;
            seen += 1;
        } else if child.id == BLOCK_GROUP {
            push_group(
                ctx,
                file,
                &child,
                depth + 1,
                cluster_ms,
                load,
                movie,
                timing,
            )?;
            seen += 1;
        } else if child.id == CLUSTER {
            walk_cluster(ctx, file, &child, depth + 1, load, movie, timing)?;
        }
        if seen.is_multiple_of(32) {
            ctx.check_cancelled()?;
        }
        at = child.end;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn push_group(
    ctx: &Ctx,
    file: &[u8],
    el: &El,
    depth: u32,
    cluster_ms: u64,
    load: Load,
    movie: &mut Movie,
    timing: &mut Vec<Timing>,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    let mut blocks = Vec::new();
    let mut referenced = false;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == BLOCK || child.id == SIMPLE_BLOCK {
            blocks.push(child);
        } else if child.id == REFERENCE_BLOCK {
            referenced = true;
        }
        at = child.end;
    }
    // A Block has no keyframe flag: it is a keyframe when the group names
    // no ReferenceBlock (Chrome's MediaRecorder writes video this way).
    for block in &blocks {
        let key = (block.id == BLOCK).then_some(!referenced);
        push_block(ctx, file, block, cluster_ms, movie, load, timing, key)?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn push_block(
    ctx: &Ctx,
    file: &[u8],
    el: &El,
    cluster_ms: u64,
    movie: &mut Movie,
    load: Load,
    timing: &mut Vec<Timing>,
    group_key: Option<bool>,
) -> Result<()> {
    let payload = bytes(file, el)?;
    let (track_no, rel, flag_key, data) = split_block(payload)?;
    let key = group_key.unwrap_or(flag_key);
    let track = movie
        .tracks
        .iter_mut()
        .find(|t| u64::from(t.id) == track_no)
        .ok_or_else(|| corrupt("TRACK", format!("block refers to missing track {track_no}")))?;
    // Blocks are stored in decode order with presentation timestamps, so a
    // B-frame can sit before its cluster's timestamp: the offset is signed.
    let ms = i64::try_from(cluster_ms)
        .unwrap_or(i64::MAX)
        .saturating_add(i64::from(rel));
    let ms = u64::try_from(ms).unwrap_or(0);
    note_time(timing, track.id, ms);
    let pts = ms.saturating_mul(u64::from(track.timescale.max(1))) / 1000;
    let dur = track.default_duration.max(1);
    if load == Load::Samples {
        budget_one(ctx, data.len())?;
        track.samples.push(Sample {
            data: data.to_vec(),
            duration: dur,
            pts,
            cto: 0,
            keyframe: key,
        });
    }
    track.sample_count = track.sample_count.saturating_add(1);
    track.duration_ticks = track.duration_ticks.saturating_add(u64::from(dur));
    Ok(())
}

fn budget_one(ctx: &Ctx, len: usize) -> Result<()> {
    let n = u64::try_from(len).unwrap_or(u64::MAX);
    if n > ctx.limits.max_decompressed_bytes {
        return Err(oxi_core::OxiError::limit(
            "decompressed",
            "a block is larger than the decompressed-byte limit",
        ));
    }
    Ok(())
}

fn split_block(payload: &[u8]) -> Result<(u64, i16, bool, &[u8])> {
    let (track, width) = read_raw(payload, 0, payload.len())?;
    let marker = 1u64 << (width.saturating_mul(7));
    let track_no = track & marker.saturating_sub(1);
    if payload.len() < width + 3 {
        return Err(truncated(0));
    }
    let tc = i16::from_be_bytes([payload[width], payload[width + 1]]);
    let flags = payload[width + 2];
    let lace = (flags >> 1) & 0x03;
    if lace != 0 {
        return Err(unsupported(
            "LACING",
            "laced Matroska blocks are not supported",
        ));
    }
    let key = flags & 0x80 != 0;
    let data = payload.get(width + 3..).ok_or_else(|| truncated(width))?;
    Ok((track_no, tc, key, data))
}

fn walk_tags(ctx: &Ctx, file: &[u8], el: &El, depth: u32, movie: &mut Movie) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == TAG || child.id == SIMPLE_TAG {
            read_simple_tag(ctx, file, &child, depth + 1, movie)?;
        } else if child.id == TAGS {
            walk_tags(ctx, file, &child, depth + 1, movie)?;
        }
        at = child.end;
    }
    Ok(())
}

fn read_simple_tag(ctx: &Ctx, file: &[u8], el: &El, depth: u32, movie: &mut Movie) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut name = String::new();
    let mut value = String::new();
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == TAG_NAME {
            name = text_of(bytes(file, &child)?);
        } else if child.id == TAG_STRING {
            value = text_of(bytes(file, &child)?);
        } else if child.id == SIMPLE_TAG {
            read_simple_tag(ctx, file, &child, depth + 1, movie)?;
        }
        at = child.end;
    }
    if !name.is_empty() {
        if name.eq_ignore_ascii_case("gps")
            || name.eq_ignore_ascii_case("location")
            || name.eq_ignore_ascii_case("gpsposition")
        {
            movie.gps = true;
        }
        movie.tags.push((name.to_ascii_lowercase(), value));
    }
    Ok(())
}

fn walk_chapters(ctx: &Ctx, file: &[u8], el: &El, depth: u32, movie: &mut Movie) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == CHAP_STRING {
            movie.chapters.push(text_of(bytes(file, &child)?));
        } else if is_master(child.id) {
            walk_chapters(ctx, file, &child, depth + 1, movie)?;
        }
        at = child.end;
    }
    Ok(())
}

fn walk_attachments(ctx: &Ctx, file: &[u8], el: &El, depth: u32, movie: &mut Movie) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == ATTACHED || child.id == ATTACHMENTS {
            read_attached(ctx, file, &child, depth + 1, movie)?;
        }
        at = child.end;
    }
    Ok(())
}

fn read_attached(ctx: &Ctx, file: &[u8], el: &El, depth: u32, movie: &mut Movie) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut name = String::new();
    let mut mime = String::new();
    let mut data = Vec::new();
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        let payload = bytes(file, &child)?;
        if child.id == FILE_NAME {
            name = text_of(payload);
        } else if child.id == FILE_MIME {
            mime = text_of(payload);
        } else if child.id == FILE_DATA {
            budget_one(ctx, payload.len())?;
            data = payload.to_vec();
        } else if child.id == ATTACHED {
            read_attached(ctx, file, &child, depth + 1, movie)?;
        }
        at = child.end;
    }
    if mime.starts_with("image/") || name.to_ascii_lowercase().contains("cover") {
        movie.cover = Some(data);
    }
    Ok(())
}

fn walk_cues(ctx: &Ctx, file: &[u8], el: &El, depth: u32) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = el.data_start;
    while at + 2 <= el.data_end {
        let child = read_element(file, at, el.data_end)?;
        if child.id == CUE_CLUSTER_POS {
            let pos = uint_of(bytes(file, &child)?)?;
            if pos > file.len() as u64 {
                return Err(corrupt("SAMPLE-RANGE", "a cue points outside the file").at_offset(pos));
            }
        } else if is_master(child.id) {
            walk_cues(ctx, file, &child, depth + 1)?;
        }
        at = child.end;
    }
    Ok(())
}

fn write_vint(out: &mut Vec<u8>, value: u64) {
    let width = if value < 0x7F {
        1
    } else if value < 0x3FFF {
        2
    } else if value < 0x1F_FFFF {
        3
    } else if value < 0x0FFF_FFFF {
        4
    } else if value < 0x07_FFFF_FFFF {
        5
    } else if value < 0x0003_FFFF_FFFF_FFFF {
        6
    } else {
        7
    };
    let marker = 1u64 << (width * 7);
    let raw = value | marker;
    for i in (0..width).rev() {
        out.push((raw >> (i * 8)) as u8);
    }
}

fn el(id: &[u8], payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(id.len() + payload.len() + 8);
    out.extend_from_slice(id);
    write_vint(&mut out, payload.len() as u64);
    out.extend_from_slice(payload);
    out
}

fn uint_el(id: &[u8], value: u64) -> Vec<u8> {
    let mut body = Vec::new();
    if value == 0 {
        body.push(0);
    } else {
        let mut tmp = value;
        let mut bytes = [0u8; 8];
        let mut n = 0usize;
        while tmp > 0 {
            bytes[n] = (tmp & 0xFF) as u8;
            tmp >>= 8;
            n += 1;
        }
        for i in (0..n).rev() {
            body.push(bytes[i]);
        }
    }
    el(id, &body)
}

fn float_el(id: &[u8], value: f64) -> Vec<u8> {
    el(id, &value.to_be_bytes())
}

fn str_el(id: &[u8], text: &str) -> Vec<u8> {
    el(id, text.as_bytes())
}

fn id_bytes(id: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut tmp = id;
    let mut raw = [0u8; 8];
    let mut n = 0usize;
    while tmp > 0 {
        raw[n] = (tmp & 0xFF) as u8;
        tmp >>= 8;
        n += 1;
    }
    for i in (0..n).rev() {
        bytes.push(raw[i]);
    }
    bytes
}

pub fn write(ctx: &Ctx, movie: &Movie) -> Result<Vec<u8>> {
    ctx.check_cancelled()?;
    let mut out = Vec::new();
    let doc = if movie.container == Container::Webm {
        "webm"
    } else {
        "matroska"
    };
    let header = {
        let mut p = Vec::new();
        p.extend(uint_el(&id_bytes(0x4286), 1));
        p.extend(uint_el(&id_bytes(0x42F7), 1));
        p.extend(uint_el(&id_bytes(0x42F2), 4));
        p.extend(uint_el(&id_bytes(0x42F3), 8));
        p.extend(str_el(&id_bytes(DOCTYPE), doc));
        p.extend(uint_el(&id_bytes(0x4287), 4));
        p.extend(uint_el(&id_bytes(0x4285), 2));
        el(&id_bytes(EBML), &p)
    };
    out.extend(header);
    let mut segment = Vec::new();
    segment.extend(write_info(movie));
    segment.extend(write_tracks(movie)?);
    if !ctx.strip_metadata {
        segment.extend(write_tags(movie));
        segment.extend(write_chapters(movie));
        segment.extend(write_cover(movie)?);
    }
    segment.extend(write_clusters(ctx, movie)?);
    out.extend(el(&id_bytes(SEGMENT), &segment));
    Ok(out)
}

fn write_info(movie: &Movie) -> Vec<u8> {
    let ms = movie
        .tracks
        .iter()
        .map(|t| ticks_to_ms(track_ticks(t), t.timescale))
        .max()
        .unwrap_or(movie.duration);
    let mut p = Vec::new();
    p.extend(uint_el(&id_bytes(TIMECODE_SCALE), 1_000_000));
    p.extend(float_el(&id_bytes(DURATION), ms as f64));
    p.extend(str_el(&id_bytes(MUXING_APP), "oxibench"));
    p.extend(str_el(&id_bytes(WRITING_APP), "oxibench"));
    if let Some((_, title)) = movie.tags.iter().find(|(k, _)| k == "title") {
        p.extend(str_el(&id_bytes(TITLE), title));
    }
    el(&id_bytes(INFO), &p)
}

fn track_ticks(track: &Track) -> u64 {
    if track.samples.is_empty() {
        track.duration_ticks
    } else {
        track.samples.iter().map(|s| u64::from(s.duration)).sum()
    }
}

fn write_tracks(movie: &Movie) -> Result<Vec<u8>> {
    let mut p = Vec::new();
    for track in &movie.tracks {
        if track.kind == TrackKind::Other {
            continue;
        }
        p.extend(write_entry(track)?);
    }
    Ok(el(&id_bytes(TRACKS), &p))
}

fn write_entry(track: &Track) -> Result<Vec<u8>> {
    let mut p = Vec::new();
    p.extend(uint_el(&id_bytes(TRACK_NUMBER), u64::from(track.id.max(1))));
    p.extend(uint_el(&id_bytes(TRACK_UID), u64::from(track.id.max(1))));
    let kind = if track.kind == TrackKind::Audio { 2 } else { 1 };
    p.extend(uint_el(&id_bytes(TRACK_TYPE), kind));
    p.extend(str_el(&id_bytes(CODEC_ID), codec_id(track.codec)));
    if !track.config.is_empty() {
        p.extend(el(&id_bytes(CODEC_PRIVATE), &track.config));
    }
    let ns = u64::from(track.default_duration.max(1)).saturating_mul(1_000_000_000)
        / u64::from(track.timescale.max(1));
    if ns > 0 {
        p.extend(uint_el(&id_bytes(DEFAULT_DURATION), ns));
    }
    if let Ok(lang) = std::str::from_utf8(&track.language)
        && track.language.iter().all(u8::is_ascii_lowercase)
    {
        p.extend(str_el(&id_bytes(LANGUAGE), lang));
    }
    let mut codec_delay = track.codec_delay_ns;
    if track.codec == Codec::Opus {
        // OpusHead bytes 10..12: pre-skip in 48 kHz samples, little-endian.
        if codec_delay == 0
            && let Some(pre) = track.config.get(10..12)
        {
            let pre = u64::from(u16::from_le_bytes([pre[0], pre[1]]));
            codec_delay = pre.saturating_mul(1_000_000_000) / 48_000;
        }
        p.extend(uint_el(&id_bytes(SEEK_PRE_ROLL), 80_000_000));
    }
    if codec_delay > 0 && track.kind == TrackKind::Audio {
        p.extend(uint_el(&id_bytes(CODEC_DELAY), codec_delay));
    }
    if track.kind == TrackKind::Video {
        let mut v = Vec::new();
        v.extend(uint_el(&id_bytes(PIXEL_WIDTH), u64::from(track.width)));
        v.extend(uint_el(&id_bytes(PIXEL_HEIGHT), u64::from(track.height)));
        let roll = match track.rotation {
            90 => 90.0,
            180 => 180.0,
            270 => -90.0,
            _ => 0.0,
        };
        if roll != 0.0 {
            let pose = float_el(&id_bytes(PROJECTION_ROLL), roll);
            v.extend(el(&id_bytes(PROJECTION), &pose));
        }
        p.extend(el(&id_bytes(VIDEO), &v));
    } else {
        let mut a = Vec::new();
        a.extend(float_el(
            &id_bytes(SAMPLING),
            f64::from(track.sample_rate.max(1)),
        ));
        a.extend(uint_el(
            &id_bytes(CHANNELS),
            u64::from(track.channels.max(1)),
        ));
        p.extend(el(&id_bytes(AUDIO), &a));
    }
    Ok(el(&id_bytes(TRACK_ENTRY), &p))
}

fn write_tags(movie: &Movie) -> Vec<u8> {
    if movie.tags.is_empty() && !movie.gps {
        return Vec::new();
    }
    let mut tags = Vec::new();
    for (name, value) in &movie.tags {
        tags.extend(one_tag(name, value));
    }
    if movie.gps
        && !movie
            .tags
            .iter()
            .any(|(k, _)| k == "location" || k == "gps")
    {
        tags.extend(one_tag("GPS", "+00.0000+000.0000"));
    }
    el(&id_bytes(TAGS), &tags)
}

fn one_tag(name: &str, value: &str) -> Vec<u8> {
    let mut simple = Vec::new();
    simple.extend(str_el(&id_bytes(TAG_NAME), name));
    simple.extend(str_el(&id_bytes(TAG_STRING), value));
    let simple = el(&id_bytes(SIMPLE_TAG), &simple);
    el(&id_bytes(TAG), &simple)
}

fn write_chapters(movie: &Movie) -> Vec<u8> {
    if movie.chapters.is_empty() {
        return Vec::new();
    }
    let mut edition = Vec::new();
    for title in &movie.chapters {
        let display = el(&id_bytes(CHAP_STRING), title.as_bytes());
        let display = el(&id_bytes(CHAPTER_DISPLAY), &display);
        edition.extend(el(&id_bytes(CHAPTER_ATOM), &display));
    }
    let edition = el(&id_bytes(EDITION), &edition);
    el(&id_bytes(CHAPTERS), &edition)
}

fn write_cover(movie: &Movie) -> Result<Vec<u8>> {
    let Some(cover) = &movie.cover else {
        return Ok(Vec::new());
    };
    let mut file = Vec::new();
    file.extend(str_el(&id_bytes(FILE_NAME), "cover.jpg"));
    file.extend(str_el(&id_bytes(FILE_MIME), "image/jpeg"));
    file.extend(el(&id_bytes(FILE_DATA), cover));
    let file = el(&id_bytes(ATTACHED), &file);
    Ok(el(&id_bytes(ATTACHMENTS), &file))
}

/// One block waiting to be written.
struct Pending<'a> {
    /// Interleaving key: the running maximum of the track's presentation
    /// times, so it never decreases within a track.
    order: u64,
    ms: u64,
    track: u32,
    key: bool,
    video: bool,
    data: &'a [u8],
}

fn write_clusters(ctx: &Ctx, movie: &Movie) -> Result<Vec<u8>> {
    let mut blocks: Vec<Pending<'_>> = Vec::new();
    for track in &movie.tracks {
        if track.kind == TrackKind::Other {
            continue;
        }
        let mut order = 0u64;
        for (i, sample) in track.samples.iter().enumerate() {
            if i % 32 == 0 {
                ctx.check_cancelled()?;
                ctx.progress(i as u64, track.samples.len() as u64, "frame");
            }
            // Matroska block timestamps are presentation times; samples
            // stay in the track's decode order.
            let present = u64::try_from(sample.present()).unwrap_or(0);
            let ms = ticks_to_ms(present, track.timescale);
            order = order.max(ms);
            blocks.push(Pending {
                order,
                ms,
                track: track.id.max(1),
                key: sample.keyframe,
                video: track.kind == TrackKind::Video,
                data: &sample.data,
            });
        }
    }
    // Stable: blocks of one track keep their decode order.
    blocks.sort_by_key(|b| b.order);
    let mut out = Vec::new();
    let mut index = 0usize;
    while let Some(first) = blocks.get(index) {
        let cluster_ms = first.ms;
        let mut body = uint_el(&id_bytes(CLUSTER_TC), cluster_ms);
        let mut count = 0usize;
        while let Some(block) = blocks.get(index) {
            let rel = i128::from(block.ms) - i128::from(cluster_ms);
            let fits = i16::try_from(rel)
                .ok()
                .filter(|r| r.unsigned_abs() <= 30_000);
            let span = block.order.saturating_sub(first.order);
            let new_gop = block.video && block.key && span >= 1000;
            let Some(rel) = fits.filter(|_| count == 0 || !new_gop) else {
                if count == 0 {
                    return Err(corrupt("TIMESTAMP", "a block timestamp does not fit"));
                }
                break;
            };
            body.extend(simple_block(block.track, rel, block.key, block.data));
            index += 1;
            count += 1;
        }
        out.extend(el(&id_bytes(CLUSTER), &body));
    }
    Ok(out)
}

fn simple_block(track: u32, rel: i16, key: bool, data: &[u8]) -> Vec<u8> {
    let mut payload = Vec::new();
    write_vint(&mut payload, u64::from(track));
    payload.extend_from_slice(&rel.to_be_bytes());
    payload.push(if key { 0x80 } else { 0 });
    payload.extend_from_slice(data);
    el(&id_bytes(SIMPLE_BLOCK), &payload)
}
