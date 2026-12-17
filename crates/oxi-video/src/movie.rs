//! Open, mux, trim, concat, strip and remux.

use crate::crossmux;
use crate::ebml;
use crate::isobmff;
use crate::model::{Codec, Container, Load, Movie, Track, TrackKind, same_parameters};
use crate::util::{scale_ticks, ticks_to_ms, unsupported, usage};
use oxi_core::format::FormatId;
use oxi_core::ir::Data;
use oxi_core::{Ctx, Result};

pub fn open(ctx: &Ctx, data: &[u8], format: Option<FormatId>, load: Load) -> Result<Movie> {
    let hinted = format.and_then(Container::from_format);
    let container = hinted.or_else(|| sniff(data)).ok_or_else(|| {
        usage(
            "FORMAT",
            "the input is not an MP4, MOV, WebM or Matroska file",
        )
    })?;
    if container.is_iso() {
        isobmff::parse(ctx, data, container, load)
    } else {
        ebml::parse(ctx, data, container, load)
    }
}

pub fn sniff(data: &[u8]) -> Option<Container> {
    if data.len() >= 8 && data.get(4..8) == Some(b"ftyp") {
        return Some(match data.get(8..12) {
            Some(b"qt  ") => Container::Mov,
            Some(b"M4A ") => Container::M4a,
            _ => Container::Mp4,
        });
    }
    if data.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        let webm = data.windows(4).any(|w| w == b"webm");
        return Some(if webm {
            Container::Webm
        } else {
            Container::Mkv
        });
    }
    None
}

pub fn mux(ctx: &Ctx, movie: &Movie) -> Result<Vec<u8>> {
    if movie.container.is_iso() {
        isobmff::write(ctx, movie)
    } else {
        ebml::write(ctx, movie)
    }
}

pub fn video_track(movie: &Movie) -> Result<&Track> {
    movie
        .video()
        .ok_or_else(|| usage("NO-VIDEO", "the file has no video track"))
}

/// Snap `[start, end)` to video keyframes. Times are seconds.
pub fn trim(ctx: &Ctx, movie: &Movie, start: f64, end: f64) -> Result<Movie> {
    let video = video_track(movie)?;
    if end <= start {
        return Err(usage("TRIM-RANGE", "the end must come after the start"));
    }
    let (from, to, snapped_start, snapped_end) = snap(video, start, end)?;
    if from != time_index(video, start) || to != time_index(video, end) {
        ctx.warn(
            "W-VIDEO-KEYFRAME",
            "the cut snapped to keyframes so the output stays decodable",
        );
    }
    let mut out = movie.clone();
    for track in &mut out.tracks {
        if track.kind == TrackKind::Other {
            continue;
        }
        let (lo, hi) = if track.kind == TrackKind::Video {
            (from, to)
        } else {
            audio_range(track, snapped_start, snapped_end)
        };
        if hi <= lo || lo >= track.samples.len() {
            track.samples.clear();
            track.sample_count = 0;
            track.duration_ticks = 0;
            continue;
        }
        let hi = hi.min(track.samples.len());
        let base = track.samples.get(lo).map(|s| s.pts).unwrap_or(0);
        let mut kept = track.samples.split_off(lo);
        kept.truncate(hi - lo);
        for sample in &mut kept {
            sample.pts = sample.pts.saturating_sub(base);
        }
        track.duration_ticks = kept.iter().map(|s| u64::from(s.duration)).sum();
        track.sample_count = u32::try_from(kept.len()).unwrap_or(u32::MAX);
        track.samples = kept;
    }
    let ms = out
        .tracks
        .iter()
        .map(|t| ticks_to_ms(t.duration_ticks, t.timescale))
        .max()
        .unwrap_or(0);
    out.timescale = 1000;
    out.duration = ms;
    Ok(out)
}

fn time_index(track: &Track, secs: f64) -> usize {
    let ticks = secs_to_ticks(secs, track.timescale);
    track
        .samples
        .iter()
        .position(|s| s.pts >= ticks)
        .unwrap_or(track.samples.len())
}

fn secs_to_ticks(secs: f64, timescale: u32) -> u64 {
    if !secs.is_finite() || secs <= 0.0 || timescale == 0 {
        0
    } else {
        (secs * f64::from(timescale)).round() as u64
    }
}

fn snap(track: &Track, start: f64, end: f64) -> Result<(usize, usize, f64, f64)> {
    if track.samples.is_empty() {
        return Err(usage("TRIM-RANGE", "the video has no samples"));
    }
    let start_ticks = secs_to_ticks(start, track.timescale);
    let end_ticks = secs_to_ticks(end, track.timescale);
    let mut from = None;
    for (i, sample) in track.samples.iter().enumerate() {
        if sample.keyframe && sample.pts <= start_ticks {
            from = Some(i);
        }
    }
    let from = from.ok_or_else(|| {
        usage(
            "TRIM-KEYFRAME",
            "there is no keyframe at or before the start",
        )
    })?;
    let to = track
        .samples
        .iter()
        .enumerate()
        .find(|(i, s)| s.keyframe && s.pts >= end_ticks && *i > from)
        .map(|(i, _)| i)
        .unwrap_or(track.samples.len());
    if to <= from {
        return Err(usage("TRIM-RANGE", "the keyframe-aligned range is empty"));
    }
    let start_s = track.samples[from].pts as f64 / f64::from(track.timescale.max(1));
    let end_ticks_out = if to < track.samples.len() {
        track.samples[to].pts
    } else {
        track.samples[from].pts + track.duration_ticks.saturating_sub(track.samples[from].pts)
    };
    let end_s = end_ticks_out as f64 / f64::from(track.timescale.max(1));
    Ok((from, to, start_s, end_s))
}

fn audio_range(track: &Track, start: f64, end: f64) -> (usize, usize) {
    let lo = secs_to_ticks(start, track.timescale);
    let hi = secs_to_ticks(end, track.timescale);
    let from = track
        .samples
        .iter()
        .position(|s| s.pts >= lo)
        .unwrap_or(track.samples.len());
    let to = track
        .samples
        .iter()
        .position(|s| s.pts >= hi)
        .unwrap_or(track.samples.len());
    (from, to.max(from))
}

pub fn concat(movies: &[Movie]) -> Result<Movie> {
    let first = movies
        .first()
        .ok_or_else(|| usage("CONCAT-EMPTY", "nothing to join"))?;
    let mut out = first.clone();
    for (n, next) in movies.iter().enumerate().skip(1) {
        if next.tracks.len() != out.tracks.len() {
            return Err(concat_err(n + 1, "the files have different tracks"));
        }
        for (dst, src) in out.tracks.iter_mut().zip(next.tracks.iter()) {
            if !same_parameters(dst, src) {
                return Err(concat_err(
                    n + 1,
                    &format!(
                        "track {} is {} {}x{} versus {} {}x{}",
                        dst.id,
                        dst.codec.name(),
                        dst.width,
                        dst.height,
                        src.codec.name(),
                        src.width,
                        src.height
                    ),
                ));
            }
            let shift = dst.duration_ticks;
            for sample in &src.samples {
                let mut sample = sample.clone();
                if src.timescale != dst.timescale {
                    sample.pts = scale_ticks(sample.pts, src.timescale, dst.timescale);
                    sample.duration = u32::try_from(scale_ticks(
                        u64::from(sample.duration),
                        src.timescale,
                        dst.timescale,
                    ))
                    .unwrap_or(u32::MAX)
                    .max(1);
                }
                sample.pts = sample.pts.saturating_add(shift);
                dst.duration_ticks = dst
                    .duration_ticks
                    .saturating_add(u64::from(sample.duration));
                dst.samples.push(sample);
            }
            dst.sample_count = u32::try_from(dst.samples.len()).unwrap_or(u32::MAX);
        }
    }
    let ms = out
        .tracks
        .iter()
        .map(|t| ticks_to_ms(t.duration_ticks, t.timescale))
        .max()
        .unwrap_or(0);
    out.timescale = 1000;
    out.duration = ms;
    Ok(out)
}

fn concat_err(index: usize, detail: &str) -> oxi_core::OxiError {
    usage(
        "CONCAT-PARAMS",
        format!("input {index} does not share codec parameters: {detail}"),
    )
    .with_hint("concat only joins files with the same codecs, frame size and codec configuration")
}

pub fn strip(movie: &mut Movie) {
    movie.tags.clear();
    movie.gps = false;
    movie.chapters.clear();
    movie.cover = None;
}

/// Copy the streams into another container without re-encoding. Inside a
/// family (MP4/MOV, MKV/WebM) the samples copy as they are; across families
/// the codec configuration and the timing model are converted
/// (`crossmux`). A video codec the target cannot hold is refused; an audio or
/// data track the target cannot hold is dropped with a warning while some
/// video is still written.
pub fn remux(ctx: &Ctx, movie: &Movie, target: Container) -> Result<Movie> {
    if target == Container::M4a {
        return Err(usage("REMUX-PAIR", "remux writes MP4, MOV, MKV or WebM")
            .with_hint("use video.extract-audio for an M4A file"));
    }
    let keeps_video = movie
        .tracks
        .iter()
        .any(|t| t.kind == TrackKind::Video && t.codec != Codec::Other && t.codec.legal_in(target));
    for track in &movie.tracks {
        let known = track.kind != TrackKind::Other && track.codec != Codec::Other;
        if known
            && !track.codec.legal_in(target)
            && (track.kind == TrackKind::Video || !keeps_video)
        {
            return Err(refuse(track, target));
        }
    }
    let mut out = movie.clone();
    out.container = target;
    // (label, is a data track, count) in first-seen order, so warnings are
    // deterministic.
    let mut dropped: Vec<(String, bool, usize)> = Vec::new();
    out.tracks.retain(|track| {
        let data = track.kind == TrackKind::Other;
        if !data && track.codec.legal_in(target) {
            return true;
        }
        let label = track.codec_label();
        match dropped
            .iter_mut()
            .find(|(l, d, _)| *l == label && *d == data)
        {
            Some(entry) => entry.2 += 1,
            None => dropped.push((label, data, 1)),
        }
        false
    });
    if out.tracks.is_empty() {
        let what = dropped
            .iter()
            .map(|(label, _, _)| label.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let what = if what.is_empty() { "none" } else { &what };
        return Err(unsupported(
            "CODEC-ILLEGAL",
            format!(
                "no audio or video track can be carried in {} (codecs: {what})",
                target.name()
            ),
        )
        .with_hint("pick a container that allows this codec"));
    }
    for (label, data, count) in &dropped {
        let plural = if *count == 1 { "" } else { "s" };
        let reason = if *data {
            format!(
                "{} has no place for this metadata, timecode or text track",
                target.name()
            )
        } else {
            format!("codec {label} is not legal in {}", target.name())
        };
        ctx.warn(
            "W-VIDEO-TRACK-DROPPED",
            format!("dropped {count} {label} track{plural}: {reason}"),
        );
    }
    if movie.container.is_iso() && target.is_ebml() {
        for track in &mut out.tracks {
            crossmux::iso_to_ebml(ctx, track)?;
        }
    } else if movie.container.is_ebml() && target.is_iso() {
        for track in &mut out.tracks {
            crossmux::ebml_to_iso(ctx, track)?;
        }
        // The MP4 muxer writes only the iTunes tags it knows by name.
        out.tags.retain(|(name, _)| isobmff::known_tag(name));
    }
    Ok(out)
}

/// The picture of `picture` with the sound of `sound`, both copied as they
/// are. The picture's own audio tracks are dropped; the sound is cut where
/// the picture ends and converted to the picture's container family
/// (`crossmux`). A sound codec the picture's container cannot hold is refused.
pub fn replace_audio(ctx: &Ctx, picture: &Movie, sound: &Movie) -> Result<Movie> {
    video_track(picture)?;
    let target = picture.container;
    let mut audio: Vec<Track> = sound
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Audio)
        .cloned()
        .collect();
    if audio.is_empty() {
        return Err(usage(
            "NO-AUDIO",
            "the file to take the sound from has no audio track",
        ));
    }
    if let Some(bad) = audio.iter().find(|t| !t.codec.legal_in(target)) {
        return Err(refuse(bad, target));
    }
    let length = picture.duration_secs();
    for track in &mut audio {
        if sound.container.is_iso() && target.is_ebml() {
            crossmux::iso_to_ebml(ctx, track)?;
        } else if sound.container.is_ebml() && target.is_iso() {
            crossmux::ebml_to_iso(ctx, track)?;
        }
        cut_after(track, length);
    }
    audio.retain(|t| !t.samples.is_empty());
    if audio.is_empty() {
        return Err(usage("NO-AUDIO", "the sound starts after the video ends"));
    }
    let mut out = picture.clone();
    out.tracks.retain(|t| t.kind != TrackKind::Audio);
    let mut next = out.tracks.iter().map(|t| t.id).max().unwrap_or(0);
    for mut track in audio {
        next = next.saturating_add(1);
        track.id = next;
        out.tracks.push(track);
    }
    // A re-encoded picture carries no tags; keep the original's (title,
    // date), unless metadata is being stripped.
    if out.tags.is_empty() && !ctx.strip_metadata && sound.container.is_iso() == target.is_iso() {
        out.tags = sound.tags.clone();
    }
    Ok(out)
}

/// Drop the samples shown at or after `secs` (presentation time).
fn cut_after(track: &mut Track, secs: f64) {
    if track.timescale == 0 || !secs.is_finite() || secs <= 0.0 {
        return;
    }
    let delay = i64::try_from(track.delay).unwrap_or(i64::MAX);
    // `as` saturates for out-of-range floats; the clip length is bounded anyway.
    let limit = ((secs * f64::from(track.timescale)).ceil() as i64).saturating_add(delay);
    track.samples.retain(|s| s.present() < limit);
    track.sample_count = u32::try_from(track.samples.len()).unwrap_or(u32::MAX);
    track.duration_ticks = track
        .samples
        .iter()
        .fold(0u64, |sum, s| sum.saturating_add(u64::from(s.duration)));
}

fn refuse(track: &Track, target: Container) -> oxi_core::OxiError {
    let what = if track.kind == TrackKind::Video {
        "video"
    } else {
        "audio"
    };
    let holds = match target {
        Container::Webm => "WebM holds only VP8, VP9 or AV1 video with Opus or Vorbis audio",
        Container::Mp4 => "MP4 holds H.264, HEVC, AV1 or VP9 video with AAC or Opus audio",
        _ => "MOV holds H.264, HEVC or AV1 video with AAC or Opus audio",
    };
    let instead = if target == Container::Mkv {
        "pick a container that allows this codec".to_string()
    } else {
        format!(
            "{holds}; convert to MKV instead, which keeps {} as it is",
            track.codec.display()
        )
    };
    unsupported(
        "REMUX-CODEC",
        format!(
            "{} {what} cannot go into {} without re-encoding",
            track.codec.display(),
            target.name()
        ),
    )
    .with_hint(instead)
}

pub fn facts(movie: &Movie) -> Data {
    let video = movie.video();
    let audio = movie.audio();
    let mut tags = Vec::new();
    for (k, v) in &movie.tags {
        tags.push((k.clone(), Data::String(v.clone())));
    }
    Data::Object(vec![
        (
            "duration".into(),
            Data::Float(round3(movie.duration_secs())),
        ),
        (
            "video_codec".into(),
            video
                .map(|t| Data::String(t.codec.name().into()))
                .unwrap_or(Data::Null),
        ),
        (
            "width".into(),
            Data::Int(i64::from(video.map(|t| t.width).unwrap_or(0))),
        ),
        (
            "height".into(),
            Data::Int(i64::from(video.map(|t| t.height).unwrap_or(0))),
        ),
        (
            "frame_rate".into(),
            Data::Float(round3(video.map(|t| t.frame_rate()).unwrap_or(0.0))),
        ),
        (
            "frame_count".into(),
            Data::Int(i64::from(video.map(|t| t.sample_count).unwrap_or(0))),
        ),
        (
            "audio_codec".into(),
            audio
                .map(|t| Data::String(t.codec.name().into()))
                .unwrap_or(Data::Null),
        ),
        (
            "sample_rate".into(),
            Data::Int(i64::from(audio.map(|t| t.sample_rate).unwrap_or(0))),
        ),
        (
            "channels".into(),
            Data::Int(i64::from(audio.map(|t| t.channels).unwrap_or(0))),
        ),
        ("tags".into(), Data::Object(tags)),
        ("gps".into(), Data::Bool(movie.gps)),
    ])
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}
