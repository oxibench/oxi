//! Oxibench: Audio family.
//!
//! Codecs between the audio formats and [`oxi_core::ir::Audio`] (interleaved `f32`
//! PCM), user tools on that IR, tag tools that edit encoded files in place, and a
//! header-only prober.
//!
//! - Decoding: `symphonia` (WAV including RF64/BW64, FLAC, Ogg Vorbis, MP3, and
//!   the ADTS and MP4 containers), `aac-decoder-symphonia` (AAC-LC, HE-AAC and
//!   HE-AAC v2) and `opus-pure` (Ogg Opus), all pure Rust.
//! - Encoding: our own WAV writer, `flacenc` (FLAC), `vorbis-enc` (Ogg Vorbis),
//!   `opus-pure` (Ogg Opus) and `rusty_mp3` (MP3, MPEG-1/2/2.5 Layer III, CBR and
//!   VBR). AAC has no encoder, so the planner answers `E-NO-ROUTE` for it.
//! - Tags: `lofty`. Loudness: `ebur128`. Resampling, mixing and drawing are our own.

#![forbid(unsafe_code)]

mod aac;
mod decode;
mod dsp;
mod encode;
mod mp3;
mod probe;
mod tags;
mod tools;
mod waveform;

use oxi_core::format::{AAC, FLAC, M4A, MP3, OGG, OPUS, WAV};
use oxi_core::ir::Audio;
use oxi_core::{Ctx, OxiError, Registry, Result, Value};

/// Register this crate's tools, probers and detectors.
pub fn register(reg: &mut Registry) {
    reg.add(decode::Decode("audio.decode.wav", WAV));
    reg.add(decode::Decode("audio.decode.flac", FLAC));
    reg.add(decode::Decode("audio.decode.ogg", OGG));
    reg.add(decode::Decode("audio.decode.opus", OPUS));
    reg.add(decode::Decode("audio.decode.mp3", MP3));
    reg.add(decode::Decode("audio.decode.aac", AAC));
    reg.add(decode::Decode("audio.decode.m4a", M4A));

    reg.add(encode::EncodeWav);
    reg.add(encode::EncodeFlac);
    reg.add(encode::EncodeVorbis);
    reg.add(encode::EncodeOpus);
    reg.add(mp3::EncodeMp3);

    reg.add(tools::Trim);
    reg.add(tools::Concat);
    reg.add(tools::Normalize);
    reg.add(tools::Loudness);
    reg.add(tools::Resample);
    reg.add(tools::Channels);
    reg.add(tools::Fade);
    reg.add(tools::Gain);
    reg.add(tools::SilenceTrim);
    reg.add(tags::TagsTool);
    reg.add(tags::SetTags);
    reg.add(tags::Strip);
    reg.add(waveform::Waveform);

    reg.add_prober(probe::AudioProber);
}

/// Audio frames processed between two cancellation checks and progress events.
pub(crate) const CHUNK_FRAMES: usize = 1 << 15;

/// Take the single `Audio` input of a tool and check that it is consistent.
pub(crate) fn audio_input(inputs: Vec<Value>) -> Result<Audio> {
    let audio = inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("audio tool called without input"))?
        .into_audio()?;
    check_audio(&audio)?;
    Ok(audio)
}

/// Reject an `Audio` value whose fields disagree with each other.
pub(crate) fn check_audio(audio: &Audio) -> Result<()> {
    if audio.channels == 0 || audio.sample_rate == 0 {
        return Err(OxiError::corrupt(
            "E-AUDIO-INVALID",
            format!(
                "audio has {} channels at {} Hz",
                audio.channels, audio.sample_rate
            ),
        ));
    }
    if !audio
        .samples
        .len()
        .is_multiple_of(usize::from(audio.channels))
    {
        return Err(OxiError::corrupt(
            "E-AUDIO-INVALID",
            "the sample count is not a multiple of the channel count",
        ));
    }
    Ok(())
}

/// Fail with `E-LIMIT-DECOMPRESSED` when `samples` decoded `f32` samples exceed the limit.
///
/// Audio has no limit of its own in `Limits`, so decoded PCM counts against
/// `max_decompressed_bytes`. The ratio check of `Limits::check_decompressed` is not
/// used: a low-bitrate Opus file legitimately expands more than 100:1.
pub(crate) fn check_pcm(ctx: &Ctx, samples: usize) -> Result<()> {
    let bytes = (samples as u64).saturating_mul(4);
    if bytes > ctx.limits.max_decompressed_bytes {
        return Err(OxiError::limit(
            "decompressed",
            format!(
                "decoded audio exceeds the limit of {} bytes",
                ctx.limits.max_decompressed_bytes
            ),
        ));
    }
    Ok(())
}

/// Report progress and check cancellation once per chunk of a long loop.
pub(crate) fn tick(ctx: &Ctx, done: usize, total: usize) -> Result<()> {
    ctx.check_cancelled()?;
    ctx.progress(done as u64, total as u64, "frame");
    Ok(())
}
