//! User-facing video tools.

use crate::decode;
use crate::encode::{self, Av1Job, encode_av1};
use crate::model::{Codec, Container, Load, Movie, TrackKind};
use crate::movie::{self, facts};
use crate::ogg;
use crate::util::{parse_time, usage};
use oxi_core::IrKind;
use oxi_core::format::GIF;
use oxi_core::ir::{Frame, PixelFormat, Raster};
use oxi_core::{
    Blob, Cost, Ctx, Kind, OptionSchema, Options, ProbeReport, Result, Role, Signature, Tool,
    ToolOptions, Value,
};

fn one_blob(inputs: &[Value]) -> Result<&Blob> {
    inputs
        .first()
        .ok_or_else(|| oxi_core::OxiError::internal("video tool called without input"))?
        .as_blob()
}

fn output_blob(data: Vec<u8>, container: Container, source: Option<&Blob>) -> Value {
    let mut blob = Blob::new(data, container.format());
    if let Some(src) = source {
        blob.name = src
            .stem()
            .map(|stem| format!("{stem}.{}", container.name()));
    }
    Value::Bytes(blob)
}

fn container_named(name: &str) -> Result<Container> {
    let id = oxi_core::FormatId::parse(name).ok_or_else(|| {
        usage("FORMAT", format!("unknown container `{name}`"))
            .with_hint("choose mp4, mov, webm or mkv")
    })?;
    Container::from_format(id).ok_or_else(|| {
        usage("FORMAT", format!("`{name}` is not a video container"))
            .with_hint("choose mp4, mov, webm or mkv")
    })
}

fn open_in(ctx: &Ctx, blob: &Blob, load: Load) -> Result<Movie> {
    movie::open(ctx, &blob.data, blob.format, load)
}

// ---------------------------------------------------------------- trim

#[derive(ToolOptions)]
struct TrimOpts {
    /// Start time, seconds or mm:ss
    #[opt(positional)]
    start: Option<String>,
    /// End time, seconds or mm:ss
    end: Option<String>,
    /// Length to keep, seconds or mm:ss
    duration: Option<String>,
}

pub struct Trim;

impl Tool for Trim {
    fn id(&self) -> &'static str {
        "video.trim"
    }
    fn summary(&self) -> &'static str {
        "Cut a video at keyframes; start, end and duration snap to keyframes"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        TrimOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = TrimOpts::from_options(opts)?;
        if o.start.is_none() && o.end.is_none() && o.duration.is_none() {
            return Err(
                usage("TRIM-NONE", "nothing to trim").with_hint("give start, end or duration")
            );
        }
        if o.end.is_some() && o.duration.is_some() {
            return Err(usage("TRIM-BOTH", "give either end or duration, not both"));
        }
        let blob = one_blob(&inputs)?;
        let movie = open_in(ctx, blob, Load::Samples)?;
        let start = o
            .start
            .as_deref()
            .map(parse_time)
            .transpose()?
            .unwrap_or(0.0);
        let end = if let Some(end) = o.end.as_deref() {
            parse_time(end)?
        } else if let Some(dur) = o.duration.as_deref() {
            start + parse_time(dur)?
        } else {
            movie.duration_secs()
        };
        let trimmed = movie::trim(ctx, &movie, start, end)?;
        let bytes = movie::mux(ctx, &trimmed)?;
        Ok(vec![output_blob(bytes, trimmed.container, Some(blob))])
    }
}

// ---------------------------------------------------------------- concat

pub struct Concat;

impl Tool for Concat {
    fn id(&self) -> &'static str {
        "video.concat"
    }
    fn summary(&self) -> &'static str {
        "Join videos that share codec parameters, without re-encoding"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform).many_in()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        if inputs.is_empty() {
            return Err(usage("CONCAT-EMPTY", "nothing to join"));
        }
        let mut movies = Vec::with_capacity(inputs.len());
        for value in &inputs {
            let blob = value.as_blob()?;
            movies.push(open_in(ctx, blob, Load::Samples)?);
        }
        let joined = movie::concat(&movies)?;
        let bytes = movie::mux(ctx, &joined)?;
        let source = inputs.first().and_then(|v| v.as_blob().ok());
        Ok(vec![output_blob(bytes, joined.container, source)])
    }
}

// ---------------------------------------------------------------- extract-audio

pub struct ExtractAudio;

impl Tool for ExtractAudio {
    fn id(&self) -> &'static str {
        "video.extract-audio"
    }
    fn summary(&self) -> &'static str {
        "Demux the audio track to M4A, Ogg Opus or Ogg Vorbis"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(&inputs)?;
        let movie = open_in(ctx, blob, Load::Samples)?;
        let audio = movie
            .audio()
            .ok_or_else(|| usage("NO-AUDIO", "the file has no audio track"))?;
        let (bytes, container) = match audio.codec {
            Codec::Aac => {
                let mut out = Movie {
                    container: Container::M4a,
                    timescale: 1000,
                    duration: ticks_ms(audio),
                    tracks: vec![audio.clone()],
                    tags: if ctx.strip_metadata {
                        Vec::new()
                    } else {
                        movie.tags.clone()
                    },
                    gps: false,
                    chapters: Vec::new(),
                    cover: None,
                };
                out.tracks[0].id = 1;
                if movie.container.is_ebml() {
                    // Matroska holds a bare AudioSpecificConfig and
                    // millisecond timestamps; M4A wants esds and sample times.
                    if let Some(track) = out.tracks.first_mut() {
                        crate::crossmux::ebml_to_iso(ctx, track)?;
                    }
                }
                (movie::mux(ctx, &out)?, Container::M4a)
            }
            Codec::Opus => (ogg::write_opus(audio)?, Container::Mkv),
            Codec::Vorbis => (ogg::write_vorbis(audio)?, Container::Mkv),
            other => {
                return Err(crate::util::codec_unsupported(other.name()));
            }
        };
        // Opus and Vorbis are not video containers. Build the blob from the format directly.
        let format = match audio.codec {
            Codec::Aac => Container::M4a.format(),
            Codec::Opus => oxi_core::format::OPUS,
            Codec::Vorbis => oxi_core::format::OGG,
            _ => container.format(),
        };
        let mut out = Blob::new(bytes, format);
        out.name = blob.stem().map(|stem| {
            let ext = format.as_str();
            format!("{stem}.{ext}")
        });
        Ok(vec![Value::Bytes(out)])
    }
}

fn ticks_ms(track: &crate::model::Track) -> u64 {
    crate::util::ticks_to_ms(track.duration_ticks, track.timescale)
}

// ---------------------------------------------------------------- remux

#[derive(ToolOptions)]
struct RemuxOpts {
    /// Target container
    #[opt(required, choices = ["mp4", "mov", "webm", "mkv"])]
    format: String,
    /// Leave the sound out
    mute: bool,
}

pub struct Remux;

impl Tool for Remux {
    fn id(&self) -> &'static str {
        "video.remux"
    }
    fn summary(&self) -> &'static str {
        "Change the container (MP4, MOV, MKV or WebM) without re-encoding"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        RemuxOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = RemuxOpts::from_options(opts)?;
        let blob = one_blob(&inputs)?;
        let mut movie = open_in(ctx, blob, Load::Samples)?;
        if o.mute {
            movie::video_track(&movie)?;
            movie.tracks.retain(|t| t.kind != TrackKind::Audio);
        }
        let target = container_named(&o.format)?;
        let remuxed = movie::remux(ctx, &movie, target)?;
        let bytes = movie::mux(ctx, &remuxed)?;
        Ok(vec![output_blob(bytes, target, Some(blob))])
    }
}

// ---------------------------------------------------------------- replace-audio

pub struct ReplaceAudio;

impl Tool for ReplaceAudio {
    fn id(&self) -> &'static str {
        "video.replace-audio"
    }
    fn summary(&self) -> &'static str {
        "Put the sound of a second file under a video, without re-encoding either"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform).many_in()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let [picture, sound] = inputs.as_slice() else {
            return Err(usage(
                "REPLACE-AUDIO-INPUTS",
                "give two files: the video, then the file whose sound to use",
            ));
        };
        let picture = picture.as_blob()?;
        let sound = sound.as_blob()?;
        let movie = open_in(ctx, picture, Load::Samples)?;
        let audio = open_in(ctx, sound, Load::Samples)?;
        let joined = movie::replace_audio(ctx, &movie, &audio)?;
        let bytes = movie::mux(ctx, &joined)?;
        Ok(vec![output_blob(bytes, joined.container, Some(picture))])
    }
}

// ---------------------------------------------------------------- strip

pub struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "video.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove container metadata, GPS atoms, chapters and cover art"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(&inputs)?;
        let mut movie = open_in(ctx, blob, Load::Samples)?;
        movie::strip(&mut movie);
        let bytes = movie::mux(ctx, &movie)?;
        Ok(vec![output_blob(bytes, movie.container, Some(blob))])
    }
}

// ---------------------------------------------------------------- metadata

pub struct Metadata;

impl Tool for Metadata {
    fn id(&self) -> &'static str {
        "video.metadata"
    }
    fn summary(&self) -> &'static str {
        "Report duration, codecs, frame size, frame rate, audio and tags"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(&inputs)?;
        let movie = open_in(ctx, blob, Load::Header)?;
        Ok(vec![Value::from(facts(&movie))])
    }
}

// ---------------------------------------------------------------- frames

#[derive(ToolOptions)]
struct FramesOpts {
    /// Take every Nth frame
    #[opt(default = 1, range = 1..=1000000)]
    step: u32,
    /// Timestamps in seconds
    timestamps: Vec<f64>,
}

pub struct ExtractFrames;

impl Tool for ExtractFrames {
    fn id(&self) -> &'static str {
        "video.extract-frames"
    }
    fn summary(&self) -> &'static str {
        "Decode frames to rasters by step or by timestamp"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Raster), Role::Transform).many_out()
    }
    fn options(&self) -> &'static OptionSchema {
        FramesOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = FramesOpts::from_options(opts)?;
        let blob = one_blob(&inputs)?;
        let movie = open_in(ctx, blob, Load::Samples)?;
        let video = movie::video_track(&movie)?;
        let indices = if o.timestamps.is_empty() {
            decode::presentation_order(video)
                .into_iter()
                .step_by(o.step.max(1) as usize)
                .collect::<Vec<_>>()
        } else {
            o.timestamps
                .iter()
                .map(|t| nearest_frame(video, *t))
                .collect()
        };
        if indices.is_empty() {
            return Err(usage("EMPTY", "the video has no frames"));
        }
        let n = u32::try_from(indices.len()).unwrap_or(u32::MAX);
        if let Err(e) = ctx.limits.check_pixels(video.width, video.height, n) {
            return Err(usage(
                "FRAMES-TOO-MANY",
                format!(
                    "{n} frames of {}x{} are too many to keep at once ({})",
                    video.width, video.height, e.message
                ),
            )
            .with_hint(
                "Take fewer frames: a larger step, fewer times, or a shorter stretch of the video.",
            ));
        }
        // Decoded one keyframe group at a time, put back in the order asked for.
        let mut out: Vec<Option<Raster>> = vec![None; indices.len()];
        decode_by_group(ctx, video, &indices, |pos, raster| {
            if let Some(slot) = out.get_mut(pos) {
                *slot = Some(raster);
            }
            Ok(())
        })?;
        Ok(out.into_iter().flatten().map(Value::from).collect())
    }
}

/// The sample shown nearest `secs` after the first frame, by presentation
/// time (decode time plus composition offset).
fn nearest_frame(track: &crate::model::Track, secs: f64) -> usize {
    let ticks = if track.timescale == 0 {
        0
    } else {
        (secs.max(0.0) * f64::from(track.timescale)).round() as i64
    };
    let first = track
        .samples
        .iter()
        .map(crate::model::Sample::present)
        .min()
        .unwrap_or(0);
    let target = first.saturating_add(ticks);
    track
        .samples
        .iter()
        .enumerate()
        .min_by_key(|(i, s)| (s.present().abs_diff(target), *i))
        .map(|(i, _)| i)
        .unwrap_or(0)
}

#[derive(ToolOptions)]
struct ThumbOpts {
    /// Time offset in seconds
    #[opt(default = 0.0)]
    time: f64,
}

pub struct Thumbnail;

impl Tool for Thumbnail {
    fn id(&self) -> &'static str {
        "video.thumbnail"
    }
    fn summary(&self) -> &'static str {
        "Decode one raster frame at a time offset"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Raster), Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        ThumbOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ThumbOpts::from_options(opts)?;
        let blob = one_blob(&inputs)?;
        let movie = open_in(ctx, blob, Load::Samples)?;
        let video = movie::video_track(&movie)?;
        if video.samples.is_empty() {
            return Err(usage("EMPTY", "the video has no frames"));
        }
        let index = nearest_frame(video, o.time);
        let frames = decode::decode_indices(ctx, video, &[index])?;
        let frame = frames
            .into_iter()
            .next()
            .ok_or_else(|| usage("EMPTY", "the decoder returned no frame"))?;
        Ok(vec![frame.into()])
    }
}

// ---------------------------------------------------------------- from frames / gif

#[derive(ToolOptions)]
struct FromFramesOpts {
    /// Frames per second
    #[opt(required, range = 1.0..=240.0)]
    fps: f64,
    /// Output container
    #[opt(default = "mp4", choices = ["mp4", "mov", "webm", "mkv"])]
    format: String,
}

pub struct FromFrames;

impl Tool for FromFrames {
    fn id(&self) -> &'static str {
        "video.from-frames"
    }
    fn summary(&self) -> &'static str {
        "Encode rasters as an AV1 video"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Raster), Kind::Any, Role::Transform).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        FromFramesOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = FromFramesOpts::from_options(opts)?;
        let mut frames = Vec::new();
        let mut format = None;
        let mut width = 0u32;
        let mut height = 0u32;
        for value in inputs {
            let raster = value.into_raster()?;
            if width == 0 {
                width = raster.width;
                height = raster.height;
                format = Some(raster.format);
            } else if raster.width != width
                || raster.height != height
                || Some(raster.format) != format
            {
                return Err(usage(
                    "FRAMES",
                    "every frame must have the same dimensions and pixel format",
                ));
            }
            frames.extend(raster.frames);
        }
        let format = format.ok_or_else(|| usage("EMPTY", "there are no frames"))?;
        let container = container_named(&o.format)?;
        let ticks = ((1000.0 / o.fps).round() as u32).max(1);
        let durations = vec![ticks; frames.len()];
        let encoded = encode_av1(
            ctx,
            Av1Job {
                frames: &frames,
                width,
                height,
                format,
                timescale: 1000,
                durations: &durations,
                key_interval: 12,
            },
        )?;
        let movie = av1_movie(encoded.track, container);
        let bytes = movie::mux(ctx, &movie)?;
        Ok(vec![output_blob(bytes, container, None)])
    }
}

#[derive(ToolOptions)]
struct FromGifOpts {
    /// Output container
    #[opt(default = "mp4", choices = ["mp4", "mov", "webm", "mkv"])]
    format: String,
}

pub struct FromGif;

impl Tool for FromGif {
    fn id(&self) -> &'static str {
        "video.from-gif"
    }
    fn summary(&self) -> &'static str {
        "Encode an animated GIF as an AV1 video"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Format(GIF), Kind::Any, Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        FromGifOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = FromGifOpts::from_options(opts)?;
        let blob = one_blob(&inputs)?;
        let container = container_named(&o.format)?;
        let bytes = gif_to_video(ctx, blob, container)?;
        Ok(vec![output_blob(bytes, container, Some(blob))])
    }
}

pub struct GifMp4;

impl Tool for GifMp4 {
    fn id(&self) -> &'static str {
        "video.convert.gif-mp4"
    }
    fn summary(&self) -> &'static str {
        "Convert an animated GIF to an AV1 MP4"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Format(GIF),
            Kind::Format(oxi_core::format::MP4),
            Role::Convert,
        )
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(&inputs)?;
        let bytes = gif_to_video(ctx, blob, Container::Mp4)?;
        Ok(vec![output_blob(bytes, Container::Mp4, Some(blob))])
    }
}

pub struct GifWebm;

impl Tool for GifWebm {
    fn id(&self) -> &'static str {
        "video.convert.gif-webm"
    }
    fn summary(&self) -> &'static str {
        "Convert an animated GIF to an AV1 WebM"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Format(GIF),
            Kind::Format(oxi_core::format::WEBM),
            Role::Convert,
        )
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(&inputs)?;
        let bytes = gif_to_video(ctx, blob, Container::Webm)?;
        Ok(vec![output_blob(bytes, Container::Webm, Some(blob))])
    }
}

fn gif_to_video(ctx: &Ctx, blob: &Blob, container: Container) -> Result<Vec<u8>> {
    let value = ctx.to_ir(Value::Bytes(blob.clone()), IrKind::Raster)?;
    let raster = value.into_raster()?;
    let (timescale, durations) = encode::raster_frames(&raster)?;
    let encoded = encode_av1(
        ctx,
        Av1Job {
            frames: &raster.frames,
            width: raster.width,
            height: raster.height,
            format: raster.format,
            timescale,
            durations: &durations,
            key_interval: 12,
        },
    )?;
    let movie = av1_movie(encoded.track, container);
    movie::mux(ctx, &movie)
}

fn av1_movie(track: crate::model::Track, container: Container) -> Movie {
    let duration = crate::util::ticks_to_ms(track.duration_ticks, track.timescale);
    Movie {
        container,
        timescale: 1000,
        duration,
        tracks: vec![track],
        tags: Vec::new(),
        gps: false,
        chapters: Vec::new(),
        cover: None,
    }
}

#[derive(ToolOptions)]
struct GifOpts {
    /// Start time, seconds or mm:ss (the GIF starts exactly here, not at a keyframe)
    start: Option<String>,
    /// Length to keep, seconds or mm:ss (default: to the end)
    duration: Option<String>,
    /// Frames per second in the GIF (fewer frames, smaller file)
    #[opt(default = 15, range = 1..=50)]
    fps: u32,
    /// Largest width in pixels; the video is never enlarged (0 keeps its size)
    #[opt(default = 480, range = 0..=8192)]
    width: u32,
}

pub struct ToGif;

impl Tool for ToGif {
    fn id(&self) -> &'static str {
        "video.to-gif"
    }
    fn summary(&self) -> &'static str {
        "Decode a video and encode it as an animated GIF, scaled to a GIF-sized width and frame rate"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(GIF), Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        GifOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = GifOpts::from_options(opts)?;
        let blob = one_blob(&inputs)?;
        let movie = open_in(ctx, blob, Load::Samples)?;
        let video = movie::video_track(&movie)?;
        let (out_w, out_h) = gif_size(video.width, video.height, o.width);

        // Frames on an fps grid of presentation times; each keeps the time until the next one.
        let start = o
            .start
            .as_deref()
            .map(parse_time)
            .transpose()?
            .unwrap_or(0.0);
        let length = o.duration.as_deref().map(parse_time).transpose()?;
        if length.is_some_and(|l| l <= 0.0) {
            return Err(usage("TIME", "the GIF length must be more than 0 seconds"));
        }
        let picked = gif_frames(video, o.fps, start, length);
        if picked.is_empty() {
            return Err(usage("TIME", format!("the video ends before {start} s"))
                .with_hint("Pick a start time inside the video."));
        }
        let n = u32::try_from(picked.len()).unwrap_or(u32::MAX);
        if let Err(e) = ctx.limits.check_pixels(out_w, out_h, n) {
            return Err(usage(
                "GIF-TOO-BIG",
                format!(
                    "a GIF of {n} frames at {out_w}x{out_h} is too large to make here ({})",
                    e.message
                ),
            )
            .with_hint(
                "Use a shorter stretch of the video, a lower frame rate or a smaller width.",
            ));
        }

        // Decode one keyframe group at a time and shrink the kept frames at once, so a long
        // or large video never holds more than one group of full-size frames.
        let indices: Vec<usize> = picked.iter().map(|&(i, _)| i).collect();
        let mut frames: Vec<Frame> = Vec::with_capacity(picked.len());
        decode_by_group(ctx, video, &indices, |pos, raster| {
            let delay_ms = picked.get(pos).map_or(100, |&(_, d)| d);
            if let Some(frame) = raster.frames.into_iter().next() {
                let data = scale_rgb(&frame.data, video.width, video.height, out_w, out_h)?;
                frames.push(Frame { data, delay_ms });
            }
            Ok(())
        })?;
        if frames.is_empty() {
            return Err(usage("EMPTY", "the video has no frames"));
        }
        let raster = Raster {
            width: out_w,
            height: out_h,
            format: PixelFormat::Rgb8,
            color: oxi_core::ir::ColorSpace::Srgb,
            icc: None,
            exif: None,
            xmp: None,
            dpi: None,
            frames,
            loop_count: 0,
        };
        let mut out = ctx.to_format(raster.into(), GIF)?;
        out.name = blob.stem().map(|stem| format!("{stem}.gif"));
        Ok(vec![Value::Bytes(out)])
    }
}

/// Output size: at most `max_w` wide (0 = no limit), never enlarged, aspect kept.
fn gif_size(w: u32, h: u32, max_w: u32) -> (u32, u32) {
    if max_w == 0 || w <= max_w || w == 0 {
        return (w.max(1), h.max(1));
    }
    let oh = (u64::from(h) * u64::from(max_w) + u64::from(w) / 2) / u64::from(w);
    (max_w, u32::try_from(oh).unwrap_or(u32::MAX).max(1))
}

/// (sample index, delay in ms) of the frames to keep, in presentation order: frames on screen
/// between `start` and `start + length` seconds, at most `fps` a second.
pub(crate) fn gif_frames(
    track: &crate::model::Track,
    fps: u32,
    start: f64,
    length: Option<f64>,
) -> Vec<(usize, u32)> {
    let ts = f64::from(track.timescale.max(1));
    let order = decode::presentation_order(track);
    let span = |i: usize| {
        track.samples.get(i).map(|s| {
            (
                s.present() as f64,
                s.present() as f64 + f64::from(s.duration),
            )
        })
    };
    let t0 = order
        .iter()
        .filter_map(|&i| span(i))
        .map(|(t, _)| t)
        .fold(f64::INFINITY, f64::min);
    if !t0.is_finite() {
        return Vec::new();
    }
    let from = t0 + start * ts;
    let to = length.map_or(f64::INFINITY, |l| from + l * ts);
    let step = ts / f64::from(fps.max(1));
    // Frames on screen inside the window, in presentation order.
    let mut shown: Vec<(usize, f64)> = Vec::new();
    let mut end = from;
    for i in order {
        let Some((t, until)) = span(i) else { continue };
        if until <= from || t >= to {
            continue;
        }
        end = end.max(until.min(to));
        shown.push((i, t.max(from)));
    }
    // Sample the frame on screen at each tick of the GIF clock; a frame seen at several ticks is
    // kept once and stays until the next kept frame (or the window end).
    let mut kept: Vec<(usize, f64)> = Vec::new();
    let mut tick = from;
    let mut k = 0usize;
    while tick < end && k < shown.len() {
        while shown.get(k + 1).is_some_and(|&(_, at)| at <= tick + 0.5) {
            k += 1;
        }
        if let Some(&(i, at)) = shown.get(k)
            && kept.last().is_none_or(|&(last, _)| last != i)
        {
            kept.push((i, at));
        }
        // Skip the ticks that would see the same frame again (a hostile file can hold an hours-long
        // frame; stepping through it tick by tick would never end).
        match shown.get(k + 1) {
            Some(&(_, at)) if at > tick + step => {
                tick = from + ((at - 0.5 - from) / step).ceil() * step;
            }
            Some(_) => tick += step,
            None => break,
        }
    }
    // GIF delays are whole hundredths of a second: round the frame boundaries, not each delay, so the
    // rounding never adds up (15 fps is 70, 60, 70 ms… and 10 s stays 10 s). Browsers show delays under
    // 20 ms as 100 ms, so none is shorter.
    let cs = |ticks: f64| ((ticks - from).max(0.0) * 100.0 / ts).round();
    let mut out = Vec::with_capacity(kept.len());
    for (k, &(i, at)) in kept.iter().enumerate() {
        let until = kept.get(k + 1).map_or(end, |&(_, n)| n);
        let delay = (cs(until) - cs(at)) * 10.0;
        out.push((i, delay.clamp(20.0, f64::from(u32::MAX)) as u32));
    }
    out
}

/// Decode the samples at `indices` one keyframe group at a time, so a long video never holds more
/// than one group of full-size frames, calling `each(position in indices, frame)`. Checks for
/// cancellation and reports progress per group.
fn decode_by_group(
    ctx: &Ctx,
    track: &crate::model::Track,
    indices: &[usize],
    mut each: impl FnMut(usize, Raster) -> Result<()>,
) -> Result<()> {
    let mut key_of = Vec::with_capacity(track.samples.len());
    let mut key = 0usize;
    for (i, s) in track.samples.iter().enumerate() {
        if s.keyframe {
            key = i;
        }
        key_of.push(key);
    }
    // Groups in the order their first frame is asked for; positions keep the caller's order.
    let mut groups: Vec<(usize, Vec<usize>)> = Vec::new();
    let mut slot: std::collections::BTreeMap<usize, usize> = std::collections::BTreeMap::new();
    for (pos, &i) in indices.iter().enumerate() {
        let k = key_of.get(i).copied().unwrap_or(0);
        let g = *slot.entry(k).or_insert_with(|| {
            groups.push((k, Vec::new()));
            groups.len() - 1
        });
        if let Some((_, list)) = groups.get_mut(g) {
            list.push(pos);
        }
    }
    let total = indices.len() as u64;
    let mut done = 0u64;
    for (_, positions) in &groups {
        ctx.check_cancelled()?;
        let wanted: Vec<usize> = positions
            .iter()
            .filter_map(|&p| indices.get(p).copied())
            .collect();
        let decoded = decode::decode_indices(ctx, track, &wanted)?;
        for (raster, &pos) in decoded.into_iter().zip(positions) {
            each(pos, raster)?;
            done += 1;
        }
        ctx.progress(done, total, "frame");
    }
    Ok(())
}

/// Area-average downscale of packed RGB; returns the input unchanged at the same size.
fn scale_rgb(src: &[u8], sw: u32, sh: u32, dw: u32, dh: u32) -> Result<Vec<u8>> {
    let (sw, sh, dw, dh) = (sw as usize, sh as usize, dw as usize, dh as usize);
    let need = sw
        .checked_mul(sh)
        .and_then(|p| p.checked_mul(3))
        .unwrap_or(usize::MAX);
    if src.len() < need {
        return Err(crate::util::corrupt(
            "DECODE",
            "a decoded frame is shorter than its size",
        ));
    }
    if sw == dw && sh == dh {
        return Ok(src.get(..need).unwrap_or(src).to_vec());
    }
    let mut out = vec![0u8; dw * dh * 3];
    for y in 0..dh {
        let y0 = y * sh / dh;
        let y1 = ((y + 1) * sh / dh).max(y0 + 1).min(sh);
        for x in 0..dw {
            let x0 = x * sw / dw;
            let x1 = ((x + 1) * sw / dw).max(x0 + 1).min(sw);
            let mut acc = [0u32; 3];
            let mut n = 0u32;
            for sy in y0..y1 {
                let row = sy * sw * 3;
                for sx in x0..x1 {
                    let p = row + sx * 3;
                    if let Some(px) = src.get(p..p + 3) {
                        acc[0] += u32::from(px[0]);
                        acc[1] += u32::from(px[1]);
                        acc[2] += u32::from(px[2]);
                        n += 1;
                    }
                }
            }
            let n = n.max(1);
            let o = (y * dw + x) * 3;
            if let Some(dst) = out.get_mut(o..o + 3) {
                for c in 0..3 {
                    dst[c] = u8::try_from((acc[c] + n / 2) / n).unwrap_or(255);
                }
            }
        }
    }
    Ok(out)
}
