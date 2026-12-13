//! Encoders: `Audio` to WAV, FLAC, Ogg Vorbis and Ogg Opus.
//!
//! MP3 and AAC encoders are deliberately absent: the spec keeps patent-encumbered
//! encoders out of the default build, so the planner reports `E-NO-ROUTE`.

use crate::{audio_input, dsp, tags, tick};
use oxi_core::format::{FLAC, FormatId, OGG, OPUS, WAV};
use oxi_core::ir::Audio;
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, Options, OxiError, ProbeReport, Result, Signature, Tool,
    ToolOptions, Value,
};

/// Quantise a sample in -1..=1 to a signed integer of `bits` bits.
///
/// Decoders map an integer `i` back to `i / 2^(bits-1)`, so a value that is already
/// on that grid survives a round trip exactly.
pub(crate) fn quantize(s: f32, bits: u32) -> i32 {
    let scale = f64::from(1u32 << (bits - 1));
    let v = (f64::from(if s.is_nan() { 0.0 } else { s }) * scale).round();
    v.clamp(-scale, scale - 1.0) as i32
}

/// Bits to encode with: the requested depth, else the source depth rounded up to 16 or 24.
fn depth(requested: Option<&str>, source: Option<u16>) -> u32 {
    match requested {
        Some("16") => 16,
        Some("24") => 24,
        Some("32") => 32,
        Some(_) => 32,
        None => match source {
            Some(b) if b <= 16 => 16,
            Some(b) if b <= 24 => 24,
            Some(_) => 32,
            None => 16,
        },
    }
}

/// A deterministic Ogg serial number derived from the stream's shape.
fn ogg_serial(audio: &Audio) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    let bytes = audio
        .sample_rate
        .to_le_bytes()
        .into_iter()
        .chain(audio.channels.to_le_bytes())
        .chain((audio.samples.len() as u64).to_le_bytes());
    for b in bytes {
        h ^= u32::from(b);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

fn out(data: Vec<u8>, format: FormatId) -> Vec<Value> {
    vec![Blob::new(data, format).into()]
}

/// Write the audio's tags into an encoded file, unless metadata is being stripped.
fn with_tags(ctx: &Ctx, audio: &Audio, data: Vec<u8>) -> Result<Vec<u8>> {
    let pairs = tags::writable(&audio.tags);
    if ctx.strip_metadata || pairs.is_empty() {
        return Ok(data);
    }
    tags::apply(data, &pairs, false)
}

// ---------------------------------------------------------------- WAV

#[derive(ToolOptions)]
struct WavOpts {
    /// Sample format: 16, 24 or 32-bit integer PCM, or 32-bit float; default: the source depth
    #[opt(choices = ["16", "24", "32", "float"])]
    bits: Option<String>,
}

/// `audio.encode.wav`.
pub(crate) struct EncodeWav;

impl Tool for EncodeWav {
    fn id(&self) -> &'static str {
        "audio.encode.wav"
    }
    fn summary(&self) -> &'static str {
        "Encode PCM samples as a WAV file"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Audio, WAV)
    }
    fn options(&self) -> &'static OptionSchema {
        WavOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = WavOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        // A 32-bit source is float in practice, and float keeps the IR exactly.
        let float = match o.bits.as_deref() {
            Some("float") => true,
            Some(_) => false,
            None => audio.source_bits.is_some_and(|b| b > 24),
        };
        let bits = if float {
            32
        } else {
            depth(o.bits.as_deref(), audio.source_bits)
        };
        let data = write_wav(ctx, &audio, bits, float)?;
        Ok(out(with_tags(ctx, &audio, data)?, WAV))
    }
}

/// Serialise `audio` as a RIFF/WAVE file.
pub(crate) fn write_wav(ctx: &Ctx, audio: &Audio, bits: u32, float: bool) -> Result<Vec<u8>> {
    let ch = audio.channels;
    let bytes_per_sample = bits / 8;
    let block_align = u32::from(ch) * bytes_per_sample;
    let data_len = (audio.samples.len() as u64).saturating_mul(u64::from(bytes_per_sample));
    let extensible = ch > 2;
    let fmt_len: u32 = if extensible { 40 } else { 16 };
    let header_len = 12 + 8 + u64::from(fmt_len) + 8;
    let riff_len = header_len - 8 + data_len + (data_len & 1);
    let riff_len = u32::try_from(riff_len).map_err(|_| {
        OxiError::unsupported(
            "E-AUDIO-WAV-TOO-LARGE",
            "the audio is larger than the 4 GB a WAV file can hold",
        )
        .with_hint("encode to FLAC instead")
    })?;
    let byte_rate =
        u32::try_from(u64::from(audio.sample_rate) * u64::from(block_align)).map_err(|_| {
            OxiError::unsupported(
                "E-AUDIO-WAV-TOO-LARGE",
                "the byte rate overflows WAV's header",
            )
        })?;
    let format_tag: u16 = if float { 3 } else { 1 };

    let mut w = Vec::with_capacity(usize::try_from(header_len + data_len + 1).unwrap_or(0));
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&riff_len.to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&fmt_len.to_le_bytes());
    w.extend_from_slice(&(if extensible { 0xFFFE } else { format_tag }).to_le_bytes());
    w.extend_from_slice(&ch.to_le_bytes());
    w.extend_from_slice(&audio.sample_rate.to_le_bytes());
    w.extend_from_slice(&byte_rate.to_le_bytes());
    w.extend_from_slice(&(block_align as u16).to_le_bytes());
    w.extend_from_slice(&(bits as u16).to_le_bytes());
    if extensible {
        w.extend_from_slice(&22u16.to_le_bytes());
        w.extend_from_slice(&(bits as u16).to_le_bytes());
        // Speaker mask: the first `ch` positions in WAVEFORMATEXTENSIBLE order.
        let mask: u32 = if ch >= 18 { 0x3_FFFF } else { (1u32 << ch) - 1 };
        w.extend_from_slice(&mask.to_le_bytes());
        w.extend_from_slice(&format_tag.to_le_bytes());
        w.extend_from_slice(&[
            0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71,
        ]);
    }
    w.extend_from_slice(b"data");
    w.extend_from_slice(&(data_len as u32).to_le_bytes());
    let frames = audio.frames();
    for (i, chunk) in audio
        .samples
        .chunks(crate::CHUNK_FRAMES * usize::from(ch.max(1)))
        .enumerate()
    {
        tick(ctx, i * crate::CHUNK_FRAMES, frames)?;
        for &s in chunk {
            if float {
                w.extend_from_slice(&s.to_le_bytes());
            } else {
                let q = quantize(s, bits).to_le_bytes();
                w.extend_from_slice(q.get(..bytes_per_sample as usize).unwrap_or_default());
            }
        }
    }
    if data_len & 1 == 1 {
        w.push(0);
    }
    Ok(w)
}

// ---------------------------------------------------------------- FLAC

#[derive(ToolOptions)]
struct FlacOpts {
    /// Bits per sample, 16 or 24; default: the source depth
    #[opt(choices = ["16", "24"])]
    bits: Option<String>,
}

/// `audio.encode.flac`.
pub(crate) struct EncodeFlac;

/// A `flacenc` source over interleaved integers that checks cancellation per block.
struct FlacSource<'a> {
    inner: flacenc::source::MemSource,
    ctx: &'a Ctx,
    done: usize,
    total: usize,
}

impl flacenc::source::Source for FlacSource<'_> {
    fn channels(&self) -> usize {
        self.inner.channels()
    }
    fn bits_per_sample(&self) -> usize {
        self.inner.bits_per_sample()
    }
    fn sample_rate(&self) -> usize {
        self.inner.sample_rate()
    }
    fn read_samples<F: flacenc::source::Fill>(
        &mut self,
        block_size: usize,
        dest: &mut F,
    ) -> std::result::Result<usize, flacenc::error::SourceError> {
        if self.done % crate::CHUNK_FRAMES < block_size {
            if self.ctx.check_cancelled().is_err() {
                return Err(flacenc::error::SourceError::from_io_error(
                    std::io::Error::other("cancelled"),
                ));
            }
            self.ctx
                .progress(self.done as u64, self.total as u64, "frame");
        }
        let n = self.inner.read_samples(block_size, dest)?;
        self.done += n;
        Ok(n)
    }
    fn len_hint(&self) -> Option<usize> {
        self.inner.len_hint()
    }
}

impl Tool for EncodeFlac {
    fn id(&self) -> &'static str {
        "audio.encode.flac"
    }
    fn summary(&self) -> &'static str {
        "Encode PCM samples as a FLAC file"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Audio, FLAC)
    }
    fn options(&self) -> &'static OptionSchema {
        FlacOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        use flacenc::component::BitRepr;
        use flacenc::error::Verify;
        let o = FlacOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        if !(1..=8).contains(&audio.channels) {
            return Err(OxiError::unsupported(
                "E-AUDIO-FLAC-CHANNELS",
                format!("FLAC holds 1 to 8 channels, not {}", audio.channels),
            )
            .with_hint("reduce the channel count with audio.channels first"));
        }
        // FLAC's STREAMINFO holds up to 655350 Hz; flacenc writes 88.2, 176.4
        // and 192 kHz with their own frame-header codes and other rates as
        // immediate values.
        if audio.sample_rate > 655_350 {
            return Err(OxiError::unsupported(
                "E-AUDIO-FLAC-RATE",
                format!(
                    "FLAC stores at most 655350 Hz, not {} Hz",
                    audio.sample_rate
                ),
            )
            .with_hint("resample with audio.resample first, or write WAV"));
        }
        let bits = match depth(o.bits.as_deref(), audio.source_bits) {
            32 => {
                ctx.warn(
                    "W-AUDIO-DEPTH",
                    "FLAC stores at most 24 bits per sample; the audio is written at 24 bits",
                );
                24
            }
            b => b,
        };
        let ints: Vec<i32> = audio.samples.iter().map(|&s| quantize(s, bits)).collect();
        let config = flacenc::config::Encoder::default()
            .into_verified()
            .map_err(|(_, e)| OxiError::internal(format!("FLAC encoder configuration: {e:?}")))?;
        // flacenc's STREAMINFO check stops at 96 kHz (the FLAC subset); above
        // it, encode at 96 kHz and give the frames and STREAMINFO the real rate.
        let high_rate = audio.sample_rate > FLACENC_MAX_RATE;
        let encode_rate = audio.sample_rate.min(FLACENC_MAX_RATE);
        let source = FlacSource {
            inner: flacenc::source::MemSource::from_samples(
                &ints,
                usize::from(audio.channels),
                bits as usize,
                encode_rate as usize,
            ),
            ctx,
            done: 0,
            total: audio.frames(),
        };
        let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size)
            .map_err(|e| {
                ctx.check_cancelled()
                    .err()
                    .unwrap_or_else(|| OxiError::internal(format!("FLAC encoding failed: {e:?}")))
            })?;
        let stream = if high_rate {
            with_rate(&stream, audio.sample_rate, bits as usize)?
        } else {
            stream
        };
        let mut sink = flacenc::bitsink::ByteSink::new();
        stream
            .write(&mut sink)
            .map_err(|e| OxiError::internal(format!("FLAC writing failed: {e:?}")))?;
        let mut data = sink.as_slice().to_vec();
        if high_rate {
            set_streaminfo_rate(&mut data, audio.sample_rate);
        }
        fix_min_block_size(&mut data);
        Ok(out(with_tags(ctx, &audio, data)?, FLAC))
    }
}

/// The highest rate flacenc's `StreamInfo` accepts.
const FLACENC_MAX_RATE: u32 = 96_000;

/// A copy of `stream` whose frame headers carry `rate`. Frame headers code
/// 176.4 and 192 kHz directly and other rates as immediate values; flacenc
/// computes their CRCs when it writes them.
fn with_rate(
    stream: &flacenc::component::Stream,
    rate: u32,
    bits: usize,
) -> Result<flacenc::component::Stream> {
    use flacenc::component::{Frame, FrameHeader, FrameOffset, Stream};
    let err = |e: flacenc::error::VerifyError| {
        OxiError::internal(format!("FLAC frame header at {rate} Hz: {e:?}"))
    };
    let info = stream.stream_info();
    let mut out = Stream::new(
        FLACENC_MAX_RATE as usize,
        info.channels(),
        info.bits_per_sample(),
    )
    .map_err(err)?;
    out.stream_info_mut().set_md5_digest(info.md5_digest());
    for n in 0..stream.frame_count() {
        let Some(frame) = stream.frame(n) else {
            break;
        };
        let block = frame.block_size();
        let (header, subframes) = frame.clone().into_parts();
        let number = u32::try_from(n).map_err(|_| OxiError::internal("too many FLAC frames"))?;
        let header = FrameHeader::new(
            block,
            header.channel_assignment().clone(),
            bits,
            rate as usize,
            FrameOffset::Frame(number),
        )
        .map_err(err)?;
        out.add_frame(Frame::new(header, subframes.into_iter()).map_err(err)?);
    }
    Ok(out)
}

/// Write `rate` into the 20-bit sample-rate field of STREAMINFO (bytes 18 to
/// 20 of the file; the block has no checksum).
fn set_streaminfo_rate(data: &mut [u8], rate: u32) {
    if let Some([a, b, c]) = data
        .get_mut(18..21)
        .and_then(|s| <&mut [u8; 3]>::try_from(s).ok())
    {
        *a = (rate >> 12) as u8;
        *b = (rate >> 4) as u8;
        *c = (((rate & 0x0F) as u8) << 4) | (*c & 0x0F);
    }
}

/// flacenc stores the last block's length as STREAMINFO's minimum block size, but
/// the FLAC format excludes the last block from that field. Decoders (symphonia
/// among them) read `min != max` as a variable-blocksize stream and then reject
/// the fixed-blocksize frame numbers. Every block but the last has the maximum
/// length here, so the minimum is the maximum.
fn fix_min_block_size(data: &mut [u8]) {
    if data.starts_with(b"fLaC")
        && data.get(4).is_some_and(|b| b & 0x7F == 0)
        && let Some([lo0, lo1, hi0, hi1]) = data
            .get_mut(8..12)
            .and_then(|s| <&mut [u8; 4]>::try_from(s).ok())
    {
        *lo0 = *hi0;
        *lo1 = *hi1;
    }
}

// ---------------------------------------------------------------- Ogg Vorbis

#[derive(ToolOptions)]
struct VorbisOpts {
    /// Quality from -1 (smallest) to 10 (best), as in oggenc's -q
    #[opt(default = 5, range = -1..=10)]
    quality: f64,
}

/// `audio.encode.ogg`.
pub(crate) struct EncodeVorbis;

/// Reorder WAV/SMPTE channel order to Vorbis order (Vorbis I section 4.3.9).
fn vorbis_order(ch: usize) -> Vec<usize> {
    match ch {
        3 => vec![0, 2, 1],
        5 => vec![0, 2, 1, 3, 4],
        6 => vec![0, 2, 1, 4, 5, 3],
        7 => vec![0, 2, 1, 5, 6, 4, 3],
        8 => vec![0, 2, 1, 6, 7, 4, 5, 3],
        n => (0..n).collect(),
    }
}

/// Vorbis comment field names for our canonical tag keys.
pub(crate) fn vorbis_field(key: &str) -> Option<&'static str> {
    Some(match key {
        "title" => "TITLE",
        "artist" => "ARTIST",
        "album" => "ALBUM",
        "track" => "TRACKNUMBER",
        "year" => "DATE",
        "genre" => "GENRE",
        "comment" => "COMMENT",
        _ => return None,
    })
}

fn vorbis_err(e: vorbis_enc::Error) -> OxiError {
    match e {
        vorbis_enc::Error::Unsupported => OxiError::unsupported(
            "E-AUDIO-VORBIS-UNSUPPORTED",
            "the Vorbis encoder has no setup for this sample rate, channel count and quality",
        )
        .with_hint("resample to 44100 or 48000 Hz with audio.resample, or change the quality"),
        other => OxiError::internal(format!("Vorbis encoding failed: {other}")),
    }
}

impl Tool for EncodeVorbis {
    fn id(&self) -> &'static str {
        "audio.encode.ogg"
    }
    fn summary(&self) -> &'static str {
        "Encode PCM samples as an Ogg Vorbis file"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Audio, OGG)
    }
    fn options(&self) -> &'static OptionSchema {
        VorbisOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        use std::num::{NonZeroU8, NonZeroU32};
        let o = VorbisOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        let channels = u8::try_from(audio.channels)
            .ok()
            .and_then(NonZeroU8::new)
            .ok_or_else(|| {
                OxiError::unsupported(
                    "E-AUDIO-VORBIS-UNSUPPORTED",
                    format!("Vorbis holds at most 255 channels, not {}", audio.channels),
                )
            })?;
        let rate = NonZeroU32::new(audio.sample_rate)
            .ok_or_else(|| OxiError::corrupt("E-AUDIO-INVALID", "the sample rate is zero"))?;
        let mut builder = vorbis_enc::EncoderBuilder::new(rate, channels, Vec::new())
            .bitrate_management_strategy(vorbis_enc::BitrateManagementStrategy::QualityVbr {
                target_quality: (o.quality / 10.0) as f32,
            })
            .stream_serial(ogg_serial(&audio) as i32);
        if !ctx.strip_metadata {
            for (k, v) in tags::writable(&audio.tags) {
                if let Some(field) = vorbis_field(&k) {
                    builder = builder.comment_tag(field, v);
                }
            }
        }
        let mut enc = builder.build().map_err(vorbis_err)?;
        let ch = usize::from(audio.channels);
        let order = vorbis_order(ch);
        let frames = audio.frames();
        let mut planar: Vec<Vec<f32>> = vec![Vec::with_capacity(crate::CHUNK_FRAMES); ch];
        for (i, chunk) in audio.samples.chunks(crate::CHUNK_FRAMES * ch).enumerate() {
            tick(ctx, i * crate::CHUNK_FRAMES, frames)?;
            for plane in &mut planar {
                plane.clear();
            }
            for frame in chunk.chunks_exact(ch) {
                for (plane, &src) in planar.iter_mut().zip(&order) {
                    plane.push(frame.get(src).copied().unwrap_or(0.0));
                }
            }
            enc.encode_audio_block(planar.iter()).map_err(vorbis_err)?;
        }
        let data = enc.finish().map_err(vorbis_err)?;
        Ok(out(data, OGG))
    }
}

// ---------------------------------------------------------------- Ogg Opus

#[derive(ToolOptions)]
struct OpusOpts {
    /// Target bitrate in kbit/s
    #[opt(default = 96, range = 6..=510)]
    bitrate: u32,
}

/// `audio.encode.opus`.
pub(crate) struct EncodeOpus;

fn opus_enc_err(e: opus_pure::Error) -> OxiError {
    OxiError::internal(format!("Opus encoding failed: {e}"))
}

impl Tool for EncodeOpus {
    fn id(&self) -> &'static str {
        "audio.encode.opus"
    }
    fn summary(&self) -> &'static str {
        "Encode PCM samples as an Ogg Opus file"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Audio, OPUS)
    }
    fn options(&self) -> &'static OptionSchema {
        OpusOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        use opus_pure::{
            Application, MAX_PACKET_BYTES, OggOpusWriter, OpusEncoder, OpusHead, OpusTags,
        };
        let o = OpusOpts::from_options(opts)?;
        let audio = audio_input(inputs)?;
        let ch = usize::from(audio.channels);
        if !(1..=2).contains(&ch) {
            return Err(OxiError::unsupported(
                "E-AUDIO-OPUS-CHANNELS",
                format!("Opus encoding supports mono and stereo, not {ch} channels"),
            )
            .with_hint("downmix first with audio.channels:stereo"));
        }
        let (rate, pcm) = if [8_000, 12_000, 16_000, 24_000, 48_000].contains(&audio.sample_rate) {
            (
                audio.sample_rate,
                std::borrow::Cow::Borrowed(&audio.samples),
            )
        } else {
            ctx.warn(
                "W-AUDIO-RESAMPLED",
                format!(
                    "Opus cannot code {} Hz; the audio is resampled to 48000 Hz",
                    audio.sample_rate
                ),
            );
            let r = dsp::resample(
                ctx,
                &audio.samples,
                audio.channels,
                audio.sample_rate,
                48_000,
                dsp::Quality::High,
            )?;
            (48_000, std::borrow::Cow::Owned(r))
        };
        let irate = rate as i32;
        let mut encoder = OpusEncoder::new(irate, ch, Application::Audio).map_err(opus_enc_err)?;
        encoder.bitrate_bps = (o.bitrate as i32).saturating_mul(1000);
        let head = OpusHead::for_encoder(&encoder, audio.sample_rate);
        let mut tags_block = OpusTags::new();
        if !ctx.strip_metadata {
            for (k, v) in tags::writable(&audio.tags) {
                if let Some(field) = vorbis_field(&k) {
                    tags_block.push(field, &v).map_err(opus_enc_err)?;
                }
            }
        }
        let frame = (rate / 50) as usize;
        let ticks = (48_000 / rate) as u64;
        let total = pcm.len() / ch;
        let pre_skip = u64::from(head.pre_skip);
        let frames = (total + (pre_skip as usize).div_ceil(ticks as usize)).div_ceil(frame);
        let final_granule = pre_skip + total as u64 * ticks;
        let mut writer =
            OggOpusWriter::with_serial(Vec::new(), head, tags_block, ogg_serial(&audio))
                .map_err(opus_enc_err)?;
        let mut packet = vec![0u8; MAX_PACKET_BYTES];
        let per_frame = frame * ch;
        let mut block = vec![0.0f32; per_frame];
        for i in 0..frames {
            if (i * frame) % crate::CHUNK_FRAMES < frame {
                tick(ctx, i * frame, total)?;
            }
            let start = (i * per_frame).min(pcm.len());
            let end = (start + per_frame).min(pcm.len());
            block.fill(0.0);
            if let (Some(dst), Some(src)) = (block.get_mut(..end - start), pcm.get(start..end)) {
                dst.copy_from_slice(src);
            }
            let n = encoder
                .encode(&block, frame, &mut packet)
                .map_err(opus_enc_err)?;
            let bytes = packet.get(..n).unwrap_or_default();
            if i + 1 == frames {
                let granule = u64::try_from(writer.granule()).unwrap_or(0);
                let duration = u32::try_from(final_granule.saturating_sub(granule)).unwrap_or(0);
                writer
                    .write_packet_with_duration(bytes, duration)
                    .map_err(opus_enc_err)?;
            } else {
                writer.write_packet(bytes).map_err(opus_enc_err)?;
            }
        }
        let data = writer.finish().map_err(opus_enc_err)?;
        Ok(out(data, OPUS))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn quantize_is_exact_on_the_grid() {
        for i in [-32768i32, -1, 0, 1, 12345, 32767] {
            assert_eq!(quantize(i as f32 / 32768.0, 16), i);
        }
        assert_eq!(quantize(1.0, 16), 32767);
        assert_eq!(quantize(-1.5, 24), -(1 << 23));
        assert_eq!(quantize(f32::NAN, 16), 0);
    }
}
