//! Decoders: every audio format to `Audio`.

use crate::{check_pcm, tags, tick};
use oxi_core::format::FormatId;
use oxi_core::ir::Audio;
use oxi_core::{
    Bytes, Cost, Ctx, IrKind, Options, OxiError, ProbeReport, Result, Signature, Tool, Value,
};
use std::io::Cursor;
use symphonia::core::codecs::CodecParameters;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

/// `audio.decode.<format>`.
pub(crate) struct Decode(pub &'static str, pub FormatId);

impl Tool for Decode {
    fn id(&self) -> &'static str {
        self.0
    }
    fn summary(&self) -> &'static str {
        "Decode an audio file to PCM samples"
    }
    fn signature(&self) -> Signature {
        Signature::decode(self.1, IrKind::Audio)
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = inputs
            .into_iter()
            .next()
            .ok_or_else(|| OxiError::internal("decoder called without input"))?
            .into_blob()?;
        let audio = decode_audio(ctx, &blob.data, self.1)?;
        Ok(vec![audio.into()])
    }
}

/// Decode any supported audio file. Tags are read unless `ctx.strip_metadata` is set.
pub(crate) fn decode_audio(ctx: &Ctx, data: &Bytes, format: FormatId) -> Result<Audio> {
    ctx.limits.check_input(data.len() as u64)?;
    let mut audio = if is_ogg_opus(data) {
        decode_opus(ctx, data)?
    } else if format == oxi_core::format::OPUS {
        return Err(OxiError::corrupt(
            "E-AUDIO-CORRUPT",
            "the file is not an Ogg Opus stream",
        ));
    } else {
        decode_symphonia(ctx, data, format)?
    };
    for s in &mut audio.samples {
        // The IR promises -1..=1; lossy decoders overshoot slightly near full scale.
        *s = if s.is_nan() { 0.0 } else { s.clamp(-1.0, 1.0) };
    }
    if !ctx.strip_metadata {
        match tags::read(data) {
            Ok(t) => audio.tags = t,
            Err(e) => ctx.warn(
                "W-AUDIO-TAGS",
                format!("tags could not be read: {}", e.message),
            ),
        }
    }
    Ok(audio)
}

/// Whether the bytes are an Ogg stream whose first packet is an `OpusHead`.
pub(crate) fn is_ogg_opus(data: &[u8]) -> bool {
    let head = data.get(..data.len().min(128)).unwrap_or_default();
    data.starts_with(b"OggS") && find(head, b"OpusHead")
}

fn find(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// Map a symphonia error to an `OxiError` with a stable code.
pub(crate) fn sym_err(e: SymError) -> OxiError {
    match e {
        SymError::IoError(io) if io.kind() == std::io::ErrorKind::UnexpectedEof => {
            OxiError::corrupt(
                "E-AUDIO-TRUNCATED",
                "the file ends in the middle of its audio",
            )
            .with_source(io)
        }
        SymError::IoError(io) => {
            OxiError::corrupt("E-AUDIO-READ", format!("could not read the audio: {io}"))
                .with_source(io)
        }
        SymError::DecodeError(msg) => {
            OxiError::corrupt("E-AUDIO-CORRUPT", format!("malformed audio: {msg}"))
        }
        SymError::Unsupported(msg) => OxiError::unsupported(
            "E-AUDIO-CODEC-UNSUPPORTED",
            format!("unsupported audio feature: {msg}"),
        ),
        SymError::LimitError(msg) => {
            OxiError::limit("audio", format!("the decoder refused the stream: {msg}"))
        }
        SymError::ResetRequired => OxiError::unsupported(
            "E-AUDIO-STREAM-CHANGE",
            "the stream changes its parameters mid-way, which is not supported",
        ),
        _ => OxiError::corrupt("E-AUDIO-CORRUPT", format!("the stream cannot be read: {e}")),
    }
}

/// Rewrite two valid WAV header variants that symphonia rejects, or `None`
/// when the file needs no change:
///
/// - integer PCM whose `wBitsPerSample` is not a whole byte (12 or 20 bits in
///   a 16- or 24-bit container): the samples are left-justified, so reading
///   them at the container width gives the same values;
/// - A-law or mu-law with a 16-byte `fmt ` chunk (no `cbSize`), as Python's
///   and many telephony writers produce, or one with trailing extra bytes:
///   the chunk is rewritten as 18 bytes with `cbSize = 0`.
pub(crate) fn wav_compat(data: &[u8]) -> Option<Vec<u8>> {
    if data.get(..4)? != b"RIFF" || data.get(8..12)? != b"WAVE" {
        return None;
    }
    let mut pos = 12usize;
    while let Some(head) = data.get(pos..pos.checked_add(8)?) {
        let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
        if &head[..4] != b"fmt " {
            let len = usize::try_from(len).ok()?;
            pos = pos.checked_add(8)?.checked_add(len)?.checked_add(len & 1)?;
            continue;
        }
        let fmt = pos + 8;
        let field = |at: usize| -> Option<u16> {
            let b = data.get(fmt + at..fmt + at + 2)?;
            Some(u16::from_le_bytes([b[0], b[1]]))
        };
        let (tag, channels, align, bits) = (field(0)?, field(2)?, field(12)?, field(14)?);
        if tag == 1 && len >= 16 && (1..32).contains(&bits) && bits % 8 != 0 {
            let container = bits.div_ceil(8);
            if channels == 0 || channels.checked_mul(container)? != align {
                return None;
            }
            let mut out = data.to_vec();
            out.get_mut(fmt + 14..fmt + 16)?
                .copy_from_slice(&(container * 8).to_le_bytes());
            return Some(out);
        }
        if matches!(tag, 6 | 7) && len != 18 && len >= 16 {
            // Rebuild the chunk as exactly 18 bytes (`cbSize = 0`); extra
            // bytes after the basic fields carry nothing for these codecs.
            let old_len = usize::try_from(len).ok()?;
            let after = fmt.checked_add(old_len)?.checked_add(old_len & 1)?;
            let rest = data.get(after.min(data.len())..)?;
            let riff = u32::from_le_bytes(data.get(4..8)?.try_into().ok()?);
            let riff = i64::from(riff) + 18 - i64::try_from(old_len + (old_len & 1)).ok()?;
            let mut out = Vec::with_capacity(data.len().checked_add(2)?);
            out.extend_from_slice(b"RIFF");
            out.extend_from_slice(&u32::try_from(riff.max(4)).ok()?.to_le_bytes());
            out.extend_from_slice(data.get(8..pos + 4)?);
            out.extend_from_slice(&18u32.to_le_bytes());
            out.extend_from_slice(data.get(fmt..fmt + 16)?);
            out.extend_from_slice(&[0, 0]);
            out.extend_from_slice(rest);
            return Some(out);
        }
        return None;
    }
    None
}

fn decode_symphonia(ctx: &Ctx, data: &Bytes, format: FormatId) -> Result<Audio> {
    let fixed = if format == oxi_core::format::WAV {
        wav_compat(data).map(Bytes::from)
    } else {
        None
    };
    let data = fixed.as_ref().unwrap_or(data);
    let mss = MediaSourceStream::new(Box::new(Cursor::new(data.clone())), Default::default());
    let mut hint = Hint::new();
    hint.with_extension(format.extension());
    let mut reader = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|e| match e {
            SymError::IoError(_) | SymError::DecodeError(_) | SymError::LimitError(_) => sym_err(e),
            _ => OxiError::corrupt(
                "E-AUDIO-UNRECOGNISED",
                format!("no {format} audio stream was found in the file"),
            ),
        })?;
    let track = reader
        .default_track(TrackType::Audio)
        .ok_or_else(|| OxiError::corrupt("E-AUDIO-NO-TRACK", "the file has no audio track"))?;
    let Some(CodecParameters::Audio(params)) = track.codec_params.clone() else {
        return Err(OxiError::corrupt(
            "E-AUDIO-NO-TRACK",
            "the audio track has no codec parameters",
        ));
    };
    let track_id = track.id;
    let declared = track.num_frames;
    let codecs = symphonia::default::get_codecs();
    let codec_name = codecs
        .get_audio_decoder(params.codec)
        .map_or("", |d| d.codec.info.short_name);
    let lossless_container = codec_name == "flac" || codec_name.starts_with("pcm");
    let mut decoder = codecs
        .make_audio_decoder(&params, &AudioDecoderOptions::default().verify(true))
        .map_err(sym_err)?;

    let mut samples: Vec<f32> = Vec::new();
    let mut scratch: Vec<f32> = Vec::new();
    let mut rate = params.sample_rate.unwrap_or(0);
    let mut channels = params.channels.as_ref().map_or(0, |c| c.count());
    let mut frames: u64 = 0;
    let mut last_tick: u64 = 0;
    let total = declared.and_then(|n| usize::try_from(n).ok()).unwrap_or(0);
    loop {
        let packet = match reader.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(e) => return Err(sym_err(e)),
        };
        if packet.track_id != track_id {
            continue;
        }
        let buf = decoder.decode(&packet).map_err(sym_err)?;
        let spec_ch = buf.spec().channels().count();
        if spec_ch == 0 {
            continue;
        }
        if channels != spec_ch || rate != buf.spec().rate() {
            if frames > 0 {
                return Err(sym_err(SymError::ResetRequired));
            }
            channels = spec_ch;
            rate = buf.spec().rate();
        }
        check_pcm(ctx, samples.len().saturating_add(buf.samples_interleaved()))?;
        buf.copy_to_vec_interleaved::<f32>(&mut scratch);
        samples.extend_from_slice(&scratch);
        frames = frames.saturating_add(buf.frames() as u64);
        if frames - last_tick >= crate::CHUNK_FRAMES as u64 {
            last_tick = frames;
            tick(ctx, frames as usize, total)?;
        }
    }
    ctx.check_cancelled()?;
    if decoder.finalize().verify_ok == Some(false) {
        return Err(OxiError::corrupt(
            "E-AUDIO-CHECKSUM",
            "the decoded audio does not match the checksum stored in the file",
        ));
    }
    if lossless_container && declared.is_some_and(|n| frames < n) {
        return Err(OxiError::corrupt(
            "E-AUDIO-TRUNCATED",
            format!(
                "the file declares {} frames but holds only {frames}",
                declared.unwrap_or(0)
            ),
        ));
    }
    if frames == 0 && declared != Some(0) {
        return Err(OxiError::corrupt(
            "E-AUDIO-EMPTY",
            "no audio could be decoded from the file",
        ));
    }
    let channels = u16::try_from(channels)
        .ok()
        .filter(|c| *c > 0)
        .ok_or_else(|| OxiError::corrupt("E-AUDIO-INVALID", "the stream has no channels"))?;
    if rate == 0 {
        return Err(OxiError::corrupt(
            "E-AUDIO-INVALID",
            "the stream has no sample rate",
        ));
    }
    let source_bits = if lossless_container {
        use symphonia::core::audio::sample::SampleFormat;
        params
            .bits_per_sample
            .and_then(|b| u16::try_from(b).ok())
            .or(match params.sample_format {
                Some(SampleFormat::F32 | SampleFormat::F64) => Some(32),
                _ => None,
            })
            .or_else(|| codec_name.starts_with("pcm_f").then_some(32))
    } else {
        None
    };
    Ok(Audio {
        sample_rate: rate,
        channels,
        samples,
        tags: Vec::new(),
        source_bits,
    })
}

fn opus_err(e: opus_pure::Error) -> OxiError {
    match e {
        opus_pure::Error::Io(io) if io.kind() == std::io::ErrorKind::UnexpectedEof => {
            OxiError::corrupt(
                "E-AUDIO-TRUNCATED",
                "the file ends in the middle of its audio",
            )
            .with_source(io)
        }
        opus_pure::Error::InvalidArgument(msg) => OxiError::unsupported(
            "E-AUDIO-CODEC-UNSUPPORTED",
            format!("unsupported Opus stream: {msg}"),
        ),
        other => OxiError::corrupt("E-AUDIO-CORRUPT", format!("malformed Opus stream: {other}"))
            .with_source(other),
    }
}

/// Opus always decodes at 48 kHz, the rate every Opus stream is coded at internally.
const OPUS_RATE: i32 = 48_000;

fn decode_opus(ctx: &Ctx, data: &Bytes) -> Result<Audio> {
    let mut reader = opus_pure::OggOpusReader::new(Cursor::new(data.as_ref())).map_err(opus_err)?;
    let head = reader.head().clone();
    let channels = usize::from(head.channel_count);
    if head.mapping_family != 0 || !(1..=2).contains(&channels) {
        return Err(OxiError::unsupported(
            "E-AUDIO-OPUS-CHANNELS",
            format!(
                "Opus streams with {channels} channels (mapping family {}) are not supported",
                head.mapping_family
            ),
        )
        .with_hint("only mono and stereo Opus files can be decoded"));
    }
    let mut decoder = head.decoder(OPUS_RATE).map_err(opus_err)?;
    let mut trim = opus_pure::Trim::new(&head, OPUS_RATE, channels).map_err(opus_err)?;
    let mut block = vec![0.0f32; opus_pure::MAX_PACKET_SAMPLES * channels];
    let mut samples: Vec<f32> = Vec::new();
    let mut last_tick = 0usize;
    while let Some(packet) = reader.read_packet().map_err(opus_err)? {
        let n = decoder
            .decode(&packet.data, opus_pure::MAX_PACKET_SAMPLES, &mut block)
            .map_err(opus_err)?;
        let len = n.saturating_mul(channels).min(block.len());
        let kept = trim.keep(&packet, block.get(..len).unwrap_or_default());
        check_pcm(ctx, samples.len().saturating_add(kept.len()))?;
        samples.extend_from_slice(kept);
        let frames = samples.len() / channels;
        if frames - last_tick >= crate::CHUNK_FRAMES {
            last_tick = frames;
            tick(ctx, frames, 0)?;
        }
    }
    ctx.check_cancelled()?;
    if samples.is_empty() {
        return Err(OxiError::corrupt(
            "E-AUDIO-EMPTY",
            "no audio could be decoded from the file",
        ));
    }
    Ok(Audio {
        sample_rate: OPUS_RATE as u32,
        channels: u16::from(head.channel_count),
        samples,
        tags: Vec::new(),
        source_bits: None,
    })
}
