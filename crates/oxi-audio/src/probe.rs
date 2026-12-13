//! The audio prober: stream properties and tags from headers, no audio decoded.

use crate::aac::AacConfig;
use crate::tags;
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use oxi_core::format::{AAC, FLAC, FormatId, M4A, MP3, OGG, OPUS, WAV};
use oxi_core::{Blob, Bytes, Ctx, ProbeReport, Prober, Result};
use serde_json::{Map, Value as Json, json};
use std::io::Cursor;
use symphonia::core::codecs::CodecParameters;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::codecs::audio::well_known::CODEC_ID_AAC;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

/// Prober for every audio format.
pub(crate) struct AudioProber;

/// Codec of a WAV file from its `fmt ` chunk, such as `pcm_s16le` or `pcm_f32le`.
fn wav_codec(data: &[u8]) -> Option<String> {
    let mut pos = 12usize;
    while let Some(head) = data.get(pos..pos + 8) {
        let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
        if &head[..4] == b"fmt " {
            let fmt = data.get(pos + 8..pos + 8 + len.min(40))?;
            let tag = u16::from_le_bytes([*fmt.first()?, *fmt.get(1)?]);
            let bits = u16::from_le_bytes([*fmt.get(14)?, *fmt.get(15)?]);
            let tag = if tag == 0xFFFE {
                u16::from_le_bytes([*fmt.get(24)?, *fmt.get(25)?])
            } else {
                tag
            };
            return Some(match (tag, bits) {
                (1, 8) => "pcm_u8".to_string(),
                (1, b) => format!("pcm_s{b}le"),
                (3, b) => format!("pcm_f{b}le"),
                (6, _) => "pcm_alaw".to_string(),
                (7, _) => "pcm_mulaw".to_string(),
                (t, _) => format!("wav_format_{t:#06x}"),
            });
        }
        pos = pos.checked_add(8)?.checked_add(len)?.checked_add(len & 1)?;
    }
    None
}

fn codec(format: FormatId, file_type: FileType, data: &[u8]) -> String {
    match file_type {
        FileType::Opus => "opus".into(),
        FileType::Vorbis => "vorbis".into(),
        FileType::Speex => "speex".into(),
        FileType::Flac => "flac".into(),
        FileType::Mpeg => "mp3".into(),
        FileType::Aac => "aac".into(),
        FileType::Wav => wav_codec(data).unwrap_or_else(|| "pcm".into()),
        FileType::Mp4 => {
            let mut cur = Cursor::new(data);
            let parsed = lofty::mp4::Mp4File::read_from(
                &mut cur,
                lofty::config::ParseOptions::new().read_tags(false),
            );
            match parsed.ok().and_then(|f| f.properties().codec()) {
                Some(lofty::mp4::Mp4Codec::AAC) => "aac".into(),
                Some(lofty::mp4::Mp4Codec::ALAC) => "alac".into(),
                Some(lofty::mp4::Mp4Codec::MP3) => "mp3".into(),
                Some(lofty::mp4::Mp4Codec::FLAC) => "flac".into(),
                _ => "unknown".into(),
            }
        }
        _ => format.as_str().into(),
    }
}

fn is_rf64(data: &[u8]) -> bool {
    data.starts_with(b"RF64") || data.starts_with(b"BW64")
}

/// The AAC configuration of an ADTS stream or the first audio track of an
/// MP4. SBR and PS may be signalled only inside the audio (always so in
/// ADTS), so the first packets are decoded to find the output rate and
/// channels.
fn aac_config(data: &Bytes) -> Option<AacConfig> {
    let mss = MediaSourceStream::new(Box::new(Cursor::new(data.clone())), Default::default());
    let mut hint = Hint::new();
    hint.with_extension(if AacConfig::from_adts(data).is_some() {
        "aac"
    } else {
        "m4a"
    });
    let mut reader = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .ok()?;
    let track = reader.default_track(TrackType::Audio)?;
    let track_id = track.id;
    let Some(CodecParameters::Audio(params)) = track.codec_params.clone() else {
        return None;
    };
    if params.codec != CODEC_ID_AAC {
        return None;
    }
    let mut config = match &params.extra_data {
        Some(asc) => AacConfig::parse(asc)?,
        None => AacConfig::from_adts(data)?,
    };
    if !config.supported() {
        return Some(config);
    }
    let mut decoder = crate::aac::codecs()
        .make_audio_decoder(&params, &AudioDecoderOptions::default())
        .ok()?;
    // SBR and PS appear in the first frames that carry audio; a few suffice.
    for _ in 0..8 {
        let Ok(Some(packet)) = reader.next_packet() else {
            break;
        };
        if packet.track_id != track_id {
            continue;
        }
        let Ok(buf) = decoder.decode(&packet) else {
            continue;
        };
        let (rate, channels) = (buf.spec().rate(), buf.spec().channels().count());
        if channels == 0 || rate == 0 {
            continue;
        }
        if !config.sbr && rate >= config.core_rate.saturating_mul(2) {
            config.sbr = true;
            config.ext_rate = Some(rate);
        }
        if config.sbr && config.channel_config == 1 && channels == 2 {
            config.ps = true;
        }
        break;
    }
    Some(config)
}

impl Prober for AudioProber {
    fn formats(&self) -> &'static [FormatId] {
        &[WAV, FLAC, OGG, OPUS, MP3, AAC, M4A]
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        ctx.limits.check_input(blob.data.len() as u64)?;
        let format = report.format_id().or(blob.format).unwrap_or(WAV);
        // The same header repairs the decoder applies (odd PCM widths, mu-law
        // without cbSize), so a file that converts also probes.
        let fixed = if format == WAV {
            crate::decode::wav_compat(&ctx.limits, &blob.data)?
        } else {
            None
        };
        let file = tags::tagged(fixed.as_deref().unwrap_or(&blob.data), true)?;
        let props = file.properties();
        let mut tag_map = Map::new();
        let mut cover = false;
        for (k, v) in tags::read_from(&file) {
            if k == tags::COVER_ART {
                cover = true;
            } else {
                tag_map.insert(k, Json::String(v));
            }
        }
        let duration = props.duration().as_secs_f64();
        let mut details = json!({
            "codec": codec(format, file.file_type(), &blob.data),
            "duration": (duration * 1000.0).round() / 1000.0,
            "sample_rate": props.sample_rate(),
            "channels": props.channels(),
            "bits_per_sample": props.bit_depth(),
            "bitrate": props.audio_bitrate().or(props.overall_bitrate()).map(|k| u64::from(k) * 1000),
            "tags": tag_map,
            "cover_art": cover,
        });
        if let Some(obj) = details.as_object_mut() {
            if fixed.is_some() && is_rf64(&blob.data) {
                obj.insert("container".into(), json!("rf64"));
            }
            // lofty reports the AAC core of HE-AAC: half the rate, and mono for v2.
            if matches!(format, AAC | M4A)
                && let Some(c) = aac_config(&blob.data)
            {
                obj.insert("profile".into(), json!(c.profile()));
                obj.insert("sample_rate".into(), json!(c.output_rate()));
                if let Some(ch) = c.output_channels() {
                    obj.insert("channels".into(), json!(ch));
                }
                if !c.supported() {
                    obj.insert("decodable".into(), json!(false));
                }
            }
            obj.retain(|_, v| !v.is_null());
        }
        report.set_details("audio", details);
        Ok(())
    }
}
