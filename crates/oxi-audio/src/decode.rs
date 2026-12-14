//! Decoders: every audio format to `Audio`.

use crate::aac::AacConfig;
use crate::{check_pcm, tags, tick};
use oxi_core::format::FormatId;
use oxi_core::ir::Audio;
use oxi_core::{
    Bytes, Cost, Ctx, IrKind, Limits, Options, OxiError, ProbeReport, Result, Signature, Tool,
    Value,
};
use std::io::Cursor;
use symphonia::core::codecs::CodecParameters;
use symphonia::core::codecs::audio::well_known::CODEC_ID_AAC;
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoderOptions};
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

/// Rewrite valid WAV header variants that symphonia and lofty reject, or
/// `None` when the file needs no change:
///
/// - RF64 and BW64 (EBU Tech 3306, ITU-R BS.2088): the 64-bit sizes of the
///   `ds64` chunk are checked against the file and written back as a plain
///   RIFF header, with `ds64` renamed `JUNK`;
/// - integer PCM whose `wBitsPerSample` is not a whole byte (12 or 20 bits in
///   a 16- or 24-bit container): the samples are left-justified, so reading
///   them at the container width gives the same values;
/// - A-law or mu-law with a 16-byte `fmt ` chunk (no `cbSize`), as Python's
///   and many telephony writers produce, or one with trailing extra bytes:
///   the chunk is rewritten as 18 bytes with `cbSize = 0`.
///
/// A PCM or float `fmt ` chunk whose block align does not match its channels
/// and bits is an error.
pub(crate) fn wav_compat(limits: &Limits, data: &[u8]) -> Result<Option<Vec<u8>>> {
    let rf64 = rf64_to_riff(limits, data)?;
    let riff = rf64.as_deref().unwrap_or(data);
    Ok(fmt_compat(riff)?.or(rf64))
}

fn le16(data: &[u8], at: usize) -> Option<u16> {
    let b = data.get(at..at.checked_add(2)?)?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

fn le32(data: &[u8], at: usize) -> Option<u32> {
    let b = data.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn le64(data: &[u8], at: usize) -> Option<u64> {
    let b = data.get(at..at.checked_add(8)?)?;
    let mut a = [0u8; 8];
    a.copy_from_slice(b);
    Some(u64::from_le_bytes(a))
}

fn rf64_err(msg: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-AUDIO-RF64", msg)
}

/// The `fmt ` fields `(tag, channels, block_align, bits)` of a chunk at `body`.
fn fmt_fields(data: &[u8], body: usize) -> Option<(u16, u16, u16, u16)> {
    Some((
        le16(data, body)?,
        le16(data, body + 2)?,
        le16(data, body + 12)?,
        le16(data, body + 14)?,
    ))
}

/// Turn an RF64/BW64 file into the equivalent RIFF file, or `None` when it is
/// not one.
/// The 64-bit size of chunk `id` from the ds64 table (EBU Tech 3306: a
/// `tableLength` at ds64 offset 24, then 12-byte `{id, size}` entries).
fn ds64_table_size(data: &[u8], ds_len: usize, id: &[u8]) -> Option<u64> {
    let count = usize::try_from(le32(data, 44)?).ok()?;
    let end = 20usize.checked_add(ds_len)?;
    (0..count.min(1024))
        .map(|i| 48 + i * 12)
        .take_while(|at| at + 12 <= end)
        .find(|&at| data.get(at..at + 4) == Some(id))
        .and_then(|at| le64(data, at + 4))
}

fn rf64_to_riff(limits: &Limits, data: &[u8]) -> Result<Option<Vec<u8>>> {
    let magic = data.get(..4);
    if !(magic == Some(b"RF64") || magic == Some(b"BW64")) || data.get(8..12) != Some(b"WAVE") {
        return Ok(None);
    }
    // EBU Tech 3306: `ds64` is the first chunk, at least 28 bytes.
    if data.get(12..16) != Some(b"ds64") {
        return Err(rf64_err("the RF64 file has no ds64 chunk after its header"));
    }
    let ds_len = le32(data, 16).ok_or_else(|| rf64_err("the ds64 chunk is truncated"))?;
    let ds_len = usize::try_from(ds_len).map_err(|_| rf64_err("the ds64 chunk is too large"))?;
    if ds_len < 28 || 20usize.saturating_add(ds_len) > data.len() {
        return Err(rf64_err(format!(
            "the ds64 chunk is truncated: it declares {ds_len} bytes, needs at least 28, \
             and the file holds {}",
            data.len().saturating_sub(20)
        )));
    }
    let data_size = le64(data, 28).ok_or_else(|| rf64_err("the ds64 chunk is truncated"))?;
    let sample_count = le64(data, 36).ok_or_else(|| rf64_err("the ds64 chunk is truncated"))?;

    // Walk the chunks; sizes of 0xFFFFFFFF come from ds64.
    let mut pos = 20 + ds_len + (ds_len & 1);
    let mut block_align: Option<u16> = None;
    let mut fmt_seen = false;
    let mut data_at = None;
    // Chunks whose 32-bit size said "see ds64", with their real size.
    let mut table_sized: Vec<(usize, u64)> = Vec::new();
    while let (Some(id), Some(len)) = (
        pos.checked_add(4).and_then(|end| data.get(pos..end)),
        pos.checked_add(4).and_then(|at| le32(data, at)),
    ) {
        let body = pos + 8;
        if id == b"data" {
            data_at = Some(pos);
            break;
        }
        if id == b"fmt " {
            fmt_seen = true;
            block_align = fmt_fields(data, body).map(|f| f.2);
        }
        // A size of 0xFFFFFFFF means "see the ds64 table".
        let len = if len == u32::MAX {
            let real = ds64_table_size(data, ds_len, id)
                .ok_or_else(|| rf64_err("a chunk's 64-bit size is missing from the ds64 table"))?;
            table_sized.push((pos, real));
            real
        } else {
            u64::from(len)
        };
        let len = usize::try_from(len).map_err(|_| rf64_err("a chunk is too large"))?;
        pos = body
            .checked_add(len)
            .and_then(|p| p.checked_add(len & 1))
            .ok_or_else(|| rf64_err("a chunk size overflows"))?;
    }
    let Some(data_at) = data_at else {
        return Err(OxiError::corrupt(
            "E-AUDIO-NO-TRACK",
            "the RF64 file has no data chunk",
        ));
    };
    if !fmt_seen {
        return Err(rf64_err("the RF64 file has no fmt chunk before its data"));
    }
    let header_size = le32(data, data_at + 4).unwrap_or(0);
    let data_size = if header_size == u32::MAX {
        data_size
    } else {
        u64::from(header_size)
    };
    let available = (data.len() - (data_at + 8)) as u64;
    if data_size == 0 {
        return Err(OxiError::corrupt(
            "E-AUDIO-EMPTY",
            "the RF64 data chunk holds no audio",
        ));
    }
    if data_size > available {
        return Err(OxiError::corrupt(
            "E-AUDIO-TRUNCATED",
            format!(
                "the ds64 chunk declares {data_size} bytes of audio but the file holds only \
                 {available}"
            ),
        ));
    }
    let align = u64::from(block_align.unwrap_or(0));
    if align == 0 {
        return Err(OxiError::corrupt(
            "E-AUDIO-WAV-FMT",
            "the fmt chunk has a block align of 0",
        ));
    }
    let frames = data_size / align;
    // A sample count of 0 is allowed for PCM (the fact chunk is optional).
    if sample_count != 0 && sample_count > frames {
        return Err(rf64_err(format!(
            "the ds64 chunk declares {sample_count} sample frames, but its {data_size} data \
             bytes hold only {frames}"
        )));
    }
    // Every byte of the data chunk becomes at most four bytes of f32 per
    // sample (8-bit PCM is the worst case).
    limits.check_decompressed(data_size.saturating_mul(4), data.len() as u64)?;
    let data_size = u32::try_from(data_size).map_err(|_| {
        OxiError::unsupported(
            "E-AUDIO-RF64-SIZE",
            "RF64 audio of 4 GiB or more cannot be decoded in memory",
        )
        .with_hint("split the recording into shorter files first")
    })?;
    let riff_len = u32::try_from(data.len() - 8).map_err(|_| {
        OxiError::unsupported(
            "E-AUDIO-RF64-SIZE",
            "RF64 files of 4 GiB or more cannot be decoded in memory",
        )
    })?;
    let mut out = data.to_vec();
    let mut put = |at: usize, bytes: &[u8]| {
        if let Some(dst) = out.get_mut(at..at + bytes.len()) {
            dst.copy_from_slice(bytes);
        }
    };
    put(0, b"RIFF");
    put(4, &riff_len.to_le_bytes());
    put(12, b"JUNK");
    put(data_at + 4, &data_size.to_le_bytes());
    for (at, real) in table_sized {
        // The whole file is under 4 GiB here, so each chunk fits 32 bits.
        let real = u32::try_from(real).map_err(|_| rf64_err("a chunk is too large"))?;
        put(at + 4, &real.to_le_bytes());
    }
    Ok(Some(out))
}

fn fmt_compat(data: &[u8]) -> Result<Option<Vec<u8>>> {
    if data.get(..4) != Some(b"RIFF") || data.get(8..12) != Some(b"WAVE") {
        return Ok(None);
    }
    let mut pos = 12usize;
    while let Some(head) = data.get(pos..pos.saturating_add(8)) {
        let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
        if &head[..4] != b"fmt " {
            let Ok(len) = usize::try_from(len) else {
                return Ok(None);
            };
            match pos
                .checked_add(8)
                .and_then(|p| p.checked_add(len))
                .and_then(|p| p.checked_add(len & 1))
            {
                Some(p) => pos = p,
                None => return Ok(None),
            }
            continue;
        }
        let fmt = pos + 8;
        let Some((tag, channels, align, bits)) = fmt_fields(data, fmt) else {
            return Ok(None);
        };
        if matches!(tag, 1 | 3 | 0xFFFE) && len >= 16 {
            let container = u32::from(bits.div_ceil(8));
            let expected = u32::from(channels).saturating_mul(container);
            if channels == 0 || bits == 0 || expected != u32::from(align) {
                return Err(OxiError::corrupt(
                    "E-AUDIO-WAV-FMT",
                    format!(
                        "the fmt chunk declares {channels} channels of {bits}-bit samples, \
                         which need {expected}-byte frames, but its block align is {align}"
                    ),
                ));
            }
        }
        if tag == 1 && len >= 16 && (1..32).contains(&bits) && bits % 8 != 0 {
            let mut out = data.to_vec();
            if let Some(dst) = out.get_mut(fmt + 14..fmt + 16) {
                dst.copy_from_slice(&(bits.div_ceil(8) * 8).to_le_bytes());
            }
            return Ok(Some(out));
        }
        if matches!(tag, 6 | 7) && len != 18 && len >= 16 {
            return Ok(rebuild_law_fmt(data, pos, len));
        }
        return Ok(None);
    }
    Ok(None)
}

/// Rebuild an A-law or mu-law `fmt ` chunk at `pos` as exactly 18 bytes
/// (`cbSize = 0`); extra bytes after the basic fields carry nothing for these
/// codecs.
fn rebuild_law_fmt(data: &[u8], pos: usize, len: u32) -> Option<Vec<u8>> {
    let fmt = pos + 8;
    let old_len = usize::try_from(len).ok()?;
    let after = fmt.checked_add(old_len)?.checked_add(old_len & 1)?;
    let rest = data.get(after.min(data.len())..)?;
    let riff = le32(data, 4)?;
    let riff = i64::from(riff) + 18 - i64::try_from(old_len + (old_len & 1)).ok()?;
    let mut out = Vec::with_capacity(data.len().checked_add(2)?);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&u32::try_from(riff.max(4)).ok()?.to_le_bytes());
    out.extend_from_slice(data.get(8..pos + 4)?);
    out.extend_from_slice(&18u32.to_le_bytes());
    out.extend_from_slice(data.get(fmt..fmt + 16)?);
    out.extend_from_slice(&[0, 0]);
    out.extend_from_slice(rest);
    Some(out)
}

/// The AAC profile of a track, from its `AudioSpecificConfig` or ADTS header.
fn aac_config(params: &AudioCodecParameters, data: &[u8]) -> Option<AacConfig> {
    if params.codec != CODEC_ID_AAC {
        return None;
    }
    match &params.extra_data {
        Some(asc) => AacConfig::parse(asc),
        None => AacConfig::from_adts(data),
    }
}

fn decode_symphonia(ctx: &Ctx, data: &Bytes, format: FormatId) -> Result<Audio> {
    let fixed = if format == oxi_core::format::WAV || data.starts_with(b"RF64") {
        wav_compat(&ctx.limits, data)?.map(Bytes::from)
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
    let aac = aac_config(&params, data);
    if let Some(c) = aac.as_ref().filter(|c| !c.supported()) {
        return Err(c.unsupported());
    }
    // Name the profile in any other refusal of the AAC decoder.
    let sym_err = |e: SymError| match (&aac, e) {
        (Some(c), SymError::Unsupported(msg)) => OxiError::unsupported(
            "E-AUDIO-CODEC-UNSUPPORTED",
            format!(
                "this {} stream uses a feature that is not supported: {msg}",
                c.profile()
            ),
        ),
        (_, e) => sym_err(e),
    };
    let codecs = crate::aac::codecs();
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
                Some(SampleFormat::F32) => Some(32),
                Some(SampleFormat::F64) => Some(64),
                _ => None,
            })
            .or_else(|| codec_name.starts_with("pcm_f64").then_some(64))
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
