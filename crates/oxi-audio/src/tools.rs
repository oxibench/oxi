//! User tools on `Audio`.

use crate::dsp::{self, Quality};
use crate::{CHUNK_FRAMES, audio_input, check_audio, check_pcm, tick};
use oxi_core::ir::{Audio, Data};
use oxi_core::{
    Ctx, IrKind, Kind, OptionSchema, Options, OxiError, Result, Role, Signature, Tool, ToolOptions,
    Value,
};

const AUDIO: Kind = Kind::Ir(IrKind::Audio);

fn one(audio: Audio) -> Vec<Value> {
    vec![audio.into()]
}

/// Keep frames `start..end` of `audio`.
fn slice(audio: Audio, start: usize, end: usize) -> Audio {
    let ch = usize::from(audio.channels);
    let (s, e) = (start.saturating_mul(ch), end.saturating_mul(ch));
    let samples = audio
        .samples
        .get(s..e.min(audio.samples.len()))
        .map(<[f32]>::to_vec)
        .unwrap_or_default();
    Audio { samples, ..audio }
}

// ---------------------------------------------------------------- trim

#[derive(ToolOptions)]
struct TrimOpts {
    /// Start time, seconds or mm:ss.mmm
    #[opt(positional)]
    start: Option<String>,
    /// End time, seconds or mm:ss.mmm
    end: Option<String>,
    /// Length to keep from the start, seconds or mm:ss.mmm
    duration: Option<String>,
}

/// `audio.trim`.
pub(crate) struct Trim;

impl Tool for Trim {
    fn id(&self) -> &'static str {
        "audio.trim"
    }
    fn summary(&self) -> &'static str {
        "Keep the part between a start and an end time"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO)
    }
    fn options(&self) -> &'static OptionSchema {
        TrimOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = TrimOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        if o.start.is_none() && o.end.is_none() && o.duration.is_none() {
            return Err(OxiError::usage("E-AUDIO-TRIM-NONE", "nothing to trim")
                .with_hint("give start, end or duration"));
        }
        if o.end.is_some() && o.duration.is_some() {
            return Err(OxiError::usage(
                "E-AUDIO-TRIM-BOTH",
                "give either end or duration, not both",
            ));
        }
        let rate = audio.sample_rate;
        let frames = audio.frames();
        let start = o
            .start
            .as_deref()
            .map(dsp::parse_time)
            .transpose()?
            .unwrap_or(0.0);
        let start_f = dsp::frames_at(start, rate);
        let end_f = match (o.end.as_deref(), o.duration.as_deref()) {
            (Some(e), _) => dsp::frames_at(dsp::parse_time(e)?, rate),
            (_, Some(d)) => dsp::frames_at(start + dsp::parse_time(d)?, rate),
            _ => frames,
        };
        if start_f >= frames {
            return Err(OxiError::usage(
                "E-AUDIO-TRIM-RANGE",
                format!(
                    "the start ({start:.3} s) is past the end of the audio ({:.3} s)",
                    audio.duration_secs()
                ),
            ));
        }
        if end_f <= start_f {
            return Err(OxiError::usage(
                "E-AUDIO-TRIM-RANGE",
                "the end must come after the start",
            ));
        }
        if end_f > frames {
            ctx.warn(
                "W-AUDIO-TRIM-END",
                format!(
                    "the end is past the audio's {:.3} s; trimming there",
                    audio.duration_secs()
                ),
            );
        }
        Ok(one(slice(audio, start_f, end_f.min(frames))))
    }
}

// ---------------------------------------------------------------- concat

/// `audio.concat`.
pub(crate) struct Concat;

impl Tool for Concat {
    fn id(&self) -> &'static str {
        "audio.concat"
    }
    fn summary(&self) -> &'static str {
        "Join several audio inputs end to end, matching the first one's rate and channels"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO).many_in()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let mut iter = inputs.into_iter();
        let mut out = iter
            .next()
            .ok_or_else(|| OxiError::usage("E-AUDIO-CONCAT-EMPTY", "nothing to join"))?
            .into_audio()?;
        check_audio(&out)?;
        for (i, value) in iter.enumerate() {
            ctx.check_cancelled()?;
            let next = value.into_audio()?;
            check_audio(&next)?;
            let mut samples = next.samples;
            if next.channels != out.channels {
                ctx.warn(
                    "W-AUDIO-REMIXED",
                    format!(
                        "input {} has {} channels; remixed to {}",
                        i + 2,
                        next.channels,
                        out.channels
                    ),
                );
                samples = dsp::remix(&samples, next.channels, out.channels);
            }
            if next.sample_rate != out.sample_rate {
                ctx.warn(
                    "W-AUDIO-RESAMPLED",
                    format!(
                        "input {} is at {} Hz; resampled to {} Hz",
                        i + 2,
                        next.sample_rate,
                        out.sample_rate
                    ),
                );
                samples = dsp::resample(
                    ctx,
                    &samples,
                    out.channels,
                    next.sample_rate,
                    out.sample_rate,
                    Quality::High,
                )?;
            }
            check_pcm(ctx, out.samples.len().saturating_add(samples.len()))?;
            out.samples.extend_from_slice(&samples);
            out.source_bits = match (out.source_bits, next.source_bits) {
                (Some(a), Some(b)) => Some(a.max(b)),
                _ => None,
            };
        }
        Ok(one(out))
    }
}

// ---------------------------------------------------------------- loudness

/// `audio.loudness`.
pub(crate) struct Loudness;

fn finite(v: f64) -> Data {
    if v.is_finite() {
        Data::Float((v * 100.0).round() / 100.0)
    } else {
        Data::Null
    }
}

impl Tool for Loudness {
    fn id(&self) -> &'static str {
        "audio.loudness"
    }
    fn summary(&self) -> &'static str {
        "Measure EBU R128 integrated loudness, loudness range and true peak"
    }
    fn signature(&self) -> Signature {
        Signature::new(AUDIO, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let audio = audio_input(inputs)?;
        let l = dsp::measure(ctx, &audio)?;
        if !l.integrated.is_finite() {
            ctx.warn(
                "W-AUDIO-SILENT",
                "the audio is too quiet or too short to measure integrated loudness",
            );
        }
        Ok(vec![
            Data::Object(vec![
                ("integrated_lufs".into(), finite(l.integrated)),
                ("loudness_range_lu".into(), finite(l.range)),
                ("true_peak_dbtp".into(), finite(l.true_peak_db)),
                ("sample_peak_dbfs".into(), finite(l.sample_peak_db)),
                ("duration_secs".into(), finite(audio.duration_secs())),
                (
                    "sample_rate".into(),
                    Data::Int(i64::from(audio.sample_rate)),
                ),
                ("channels".into(), Data::Int(i64::from(audio.channels))),
            ])
            .into(),
        ])
    }
}

// ---------------------------------------------------------------- normalize

#[derive(ToolOptions)]
struct NormalizeOpts {
    /// Target integrated loudness in LUFS
    #[opt(positional, default = -16.0, range = -70.0..=0.0)]
    target: f64,
    /// True-peak ceiling in dBTP; the gain is lowered to stay below it
    #[opt(default = -1.0, range = -30.0..=0.0)]
    true_peak: f64,
}

/// `audio.normalize`.
pub(crate) struct Normalize;

impl Tool for Normalize {
    fn id(&self) -> &'static str {
        "audio.normalize"
    }
    fn summary(&self) -> &'static str {
        "Set EBU R128 integrated loudness to a target, under a true-peak ceiling"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO)
    }
    fn options(&self) -> &'static OptionSchema {
        NormalizeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = NormalizeOpts::from_options(opts)?;
        let mut audio = audio_input(inputs)?;
        let l = dsp::measure(ctx, &audio)?;
        if !l.integrated.is_finite() {
            ctx.warn(
                "W-AUDIO-SILENT",
                "the audio is too quiet or too short to measure; it is left unchanged",
            );
            return Ok(one(audio));
        }
        let mut gain_db = o.target - l.integrated;
        if l.true_peak_db + gain_db > o.true_peak {
            gain_db = o.true_peak - l.true_peak_db;
            ctx.warn(
                "W-AUDIO-PEAK-LIMITED",
                format!(
                    "the true-peak ceiling of {:.1} dBTP limits the loudness to {:.1} LUFS",
                    o.true_peak,
                    l.integrated + gain_db
                ),
            );
        }
        dsp::apply_gain(ctx, &mut audio, dsp::db_to_gain(gain_db) as f32)?;
        Ok(one(audio))
    }
}

// ---------------------------------------------------------------- resample

#[derive(ToolOptions)]
struct ResampleOpts {
    /// New sample rate in Hz
    #[opt(positional, range = 1000..=768000)]
    rate: u32,
    /// Filter quality
    #[opt(default = "high", choices = ["fast", "medium", "high"])]
    quality: String,
}

/// `audio.resample`.
pub(crate) struct Resample;

impl Tool for Resample {
    fn id(&self) -> &'static str {
        "audio.resample"
    }
    fn summary(&self) -> &'static str {
        "Change the sample rate with a windowed-sinc filter"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO)
    }
    fn options(&self) -> &'static OptionSchema {
        ResampleOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ResampleOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        let samples = dsp::resample(
            ctx,
            &audio.samples,
            audio.channels,
            audio.sample_rate,
            o.rate,
            Quality::parse(&o.quality),
        )?;
        Ok(one(Audio {
            samples,
            sample_rate: o.rate,
            ..audio
        }))
    }
}

// ---------------------------------------------------------------- channels

#[derive(ToolOptions)]
struct ChannelsOpts {
    /// mono (downmix), stereo (upmix or downmix), swap (left and right) or select
    #[opt(positional, choices = ["mono", "stereo", "swap", "select"])]
    mode: String,
    /// Channels to keep for `select`, numbered from 1, in output order
    pick: Vec<u32>,
}

/// `audio.channels`.
pub(crate) struct Channels;

impl Tool for Channels {
    fn id(&self) -> &'static str {
        "audio.channels"
    }
    fn summary(&self) -> &'static str {
        "Downmix to mono, mix to stereo, swap left and right, or select channels"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO)
    }
    fn options(&self) -> &'static OptionSchema {
        ChannelsOpts::schema()
    }
    fn run(&self, _ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ChannelsOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        let ch = usize::from(audio.channels);
        let (channels, samples) = match o.mode.as_str() {
            "mono" => (1, dsp::remix(&audio.samples, audio.channels, 1)),
            "stereo" => (2, dsp::remix(&audio.samples, audio.channels, 2)),
            "swap" => {
                if ch != 2 {
                    return Err(OxiError::usage(
                        "E-AUDIO-CHANNELS",
                        format!("swap needs stereo audio, not {ch} channels"),
                    ));
                }
                let mut s = audio.samples;
                for frame in s.as_chunks_mut::<2>().0 {
                    frame.swap(0, 1);
                }
                (2, s)
            }
            _ => {
                if o.pick.is_empty() {
                    return Err(OxiError::usage(
                        "E-AUDIO-CHANNELS",
                        "select needs the channels to keep",
                    )
                    .with_hint("for example pick=2, or pick=2;1"));
                }
                let mut idx = Vec::with_capacity(o.pick.len());
                for &p in &o.pick {
                    let i = (p as usize)
                        .checked_sub(1)
                        .filter(|i| *i < ch)
                        .ok_or_else(|| {
                            OxiError::usage(
                                "E-AUDIO-CHANNELS",
                                format!("there is no channel {p}; the audio has {ch}"),
                            )
                        })?;
                    idx.push(i);
                }
                let out_ch = u16::try_from(idx.len())
                    .map_err(|_| OxiError::usage("E-AUDIO-CHANNELS", "too many channels"))?;
                let mut s = Vec::with_capacity(audio.frames() * idx.len());
                for frame in audio.samples.chunks_exact(ch) {
                    s.extend(idx.iter().map(|&i| frame.get(i).copied().unwrap_or(0.0)));
                }
                (out_ch, s)
            }
        };
        Ok(one(Audio {
            channels,
            samples,
            ..audio
        }))
    }
}

// ---------------------------------------------------------------- fade

#[derive(ToolOptions)]
struct FadeOpts {
    /// Fade-in length, seconds or mm:ss.mmm
    #[opt(alias = "in")]
    fade_in: Option<String>,
    /// Fade-out length, seconds or mm:ss.mmm
    #[opt(alias = "out")]
    fade_out: Option<String>,
    /// Gain curve
    #[opt(default = "linear", choices = ["linear", "equal-power"])]
    curve: String,
}

/// `audio.fade`.
pub(crate) struct Fade;

/// Gain at position `t` (0 silent .. 1 full) of a fade.
fn curve(t: f64, equal_power: bool) -> f32 {
    let t = t.clamp(0.0, 1.0);
    (if equal_power {
        (t * std::f64::consts::FRAC_PI_2).sin()
    } else {
        t
    }) as f32
}

impl Tool for Fade {
    fn id(&self) -> &'static str {
        "audio.fade"
    }
    fn summary(&self) -> &'static str {
        "Fade in at the start and out at the end, linear or equal-power"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO)
    }
    fn options(&self) -> &'static OptionSchema {
        FadeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = FadeOpts::from_options(opts)?;
        let mut audio = audio_input(inputs)?;
        if o.fade_in.is_none() && o.fade_out.is_none() {
            return Err(OxiError::usage("E-AUDIO-FADE-NONE", "no fade given")
                .with_hint("give fade_in (in) and/or fade_out (out)"));
        }
        let eq = o.curve == "equal-power";
        let frames = audio.frames();
        let ch = usize::from(audio.channels);
        let len = |s: &Option<String>| -> Result<usize> {
            let n = s
                .as_deref()
                .map(dsp::parse_time)
                .transpose()?
                .map_or(0, |t| dsp::frames_at(t, audio.sample_rate));
            if n > frames {
                ctx.warn(
                    "W-AUDIO-FADE-LONG",
                    "a fade is longer than the audio; it spans all of it",
                );
            }
            Ok(n.min(frames))
        };
        let (fin, fout) = (len(&o.fade_in)?, len(&o.fade_out)?);
        for (f, frame) in audio.samples.chunks_exact_mut(ch).enumerate() {
            if f % CHUNK_FRAMES == 0 {
                tick(ctx, f, frames)?;
            }
            let mut g = 1.0f32;
            if f < fin {
                g *= curve(f as f64 / fin as f64, eq);
            }
            let from_end = frames - f;
            if from_end <= fout {
                g *= curve((from_end - 1) as f64 / fout as f64, eq);
            }
            if g != 1.0 {
                frame.iter_mut().for_each(|s| *s *= g);
            }
        }
        Ok(one(audio))
    }
}

// ---------------------------------------------------------------- gain

#[derive(ToolOptions)]
struct GainOpts {
    /// Gain in decibels; negative values make the audio quieter
    #[opt(positional, range = -120.0..=60.0)]
    db: f64,
}

/// `audio.gain`.
pub(crate) struct Gain;

impl Tool for Gain {
    fn id(&self) -> &'static str {
        "audio.gain"
    }
    fn summary(&self) -> &'static str {
        "Change the level by a number of decibels"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO)
    }
    fn options(&self) -> &'static OptionSchema {
        GainOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = GainOpts::from_options(opts)?;
        let mut audio = audio_input(inputs)?;
        let clipped = dsp::apply_gain(ctx, &mut audio, dsp::db_to_gain(o.db) as f32)?;
        if clipped > 0 {
            ctx.warn(
                "W-AUDIO-CLIPPED",
                format!("{clipped} samples exceeded full scale and were clipped"),
            );
        }
        Ok(one(audio))
    }
}

// ---------------------------------------------------------------- silence-trim

#[derive(ToolOptions)]
struct SilenceOpts {
    /// Level in dBFS below which a sample counts as silence
    #[opt(positional, default = -50.0, range = -120.0..=0.0)]
    threshold: f64,
}

/// `audio.silence-trim`.
pub(crate) struct SilenceTrim;

impl Tool for SilenceTrim {
    fn id(&self) -> &'static str {
        "audio.silence-trim"
    }
    fn summary(&self) -> &'static str {
        "Remove leading and trailing silence below a threshold"
    }
    fn signature(&self) -> Signature {
        Signature::transform(AUDIO)
    }
    fn options(&self) -> &'static OptionSchema {
        SilenceOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = SilenceOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        let thr = dsp::db_to_gain(o.threshold) as f32;
        let ch = usize::from(audio.channels);
        let loud = |frame: &[f32]| frame.iter().any(|s| s.abs() > thr);
        let first = audio.samples.chunks_exact(ch).position(loud);
        let last = audio.samples.chunks_exact(ch).rposition(loud);
        ctx.check_cancelled()?;
        let (start, end) = match (first, last) {
            (Some(a), Some(b)) => (a, b + 1),
            _ => {
                ctx.warn(
                    "W-AUDIO-ALL-SILENT",
                    "the whole audio is below the threshold",
                );
                (0, 0)
            }
        };
        Ok(one(slice(audio, start, end)))
    }
}
