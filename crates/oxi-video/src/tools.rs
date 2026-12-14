//! User-facing video tools.

use crate::decode;
use crate::encode::{self, Av1Job, encode_av1};
use crate::model::{Codec, Container, Load, Movie};
use crate::movie::{self, facts};
use crate::ogg;
use crate::util::{parse_time, usage};
use oxi_core::IrKind;
use oxi_core::format::GIF;
use oxi_core::ir::{PixelFormat, Raster};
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
        let movie = open_in(ctx, blob, Load::Samples)?;
        let target = container_named(&o.format)?;
        let remuxed = movie::remux(ctx, &movie, target)?;
        let bytes = movie::mux(ctx, &remuxed)?;
        Ok(vec![output_blob(bytes, target, Some(blob))])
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
        let frames = decode::decode_indices(ctx, video, &indices)?;
        Ok(frames.into_iter().map(Value::from).collect())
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

pub struct ToGif;

impl Tool for ToGif {
    fn id(&self) -> &'static str {
        "video.to-gif"
    }
    fn summary(&self) -> &'static str {
        "Decode a video and encode it as an animated GIF"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(GIF), Role::Transform)
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(&inputs)?;
        let movie = open_in(ctx, blob, Load::Samples)?;
        let video = movie::video_track(&movie)?;
        let indices = decode::presentation_order(video);
        let frames = decode::decode_indices(ctx, video, &indices)?;
        let raster = stack_rasters(frames)?;
        let mut out = ctx.to_format(raster.into(), GIF)?;
        out.name = blob.stem().map(|stem| format!("{stem}.gif"));
        Ok(vec![Value::Bytes(out)])
    }
}

fn stack_rasters(frames: Vec<Raster>) -> Result<Raster> {
    let first = frames
        .first()
        .ok_or_else(|| usage("EMPTY", "the video has no frames"))?;
    let mut stacked = Raster {
        width: first.width,
        height: first.height,
        format: PixelFormat::Rgb8,
        color: first.color,
        icc: None,
        exif: None,
        xmp: None,
        dpi: None,
        frames: Vec::new(),
        loop_count: 0,
    };
    for raster in frames {
        stacked.frames.extend(raster.frames);
    }
    Ok(stacked)
}
