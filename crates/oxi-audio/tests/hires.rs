//! RF64/BW64 and float WAV, FLAC above 96 kHz, and AAC profiles (HE-AAC, HE-AAC v2,
//! and the ones that are refused by name).
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::format::WAV;
use oxi_core::{Blob, Kind, Value};
use serde_json::json;

// ---------------------------------------------------------------- generators

/// A `fmt ` chunk body: plain (16 bytes) or WAVE_FORMAT_EXTENSIBLE (40 bytes).
fn fmt_body(
    tag: u16,
    channels: u16,
    rate: u32,
    bits: u16,
    align: u16,
    ext_sub: Option<u16>,
) -> Vec<u8> {
    let mut f = Vec::new();
    f.extend_from_slice(&(if ext_sub.is_some() { 0xFFFE } else { tag }).to_le_bytes());
    f.extend_from_slice(&channels.to_le_bytes());
    f.extend_from_slice(&rate.to_le_bytes());
    f.extend_from_slice(&(rate * u32::from(align)).to_le_bytes());
    f.extend_from_slice(&align.to_le_bytes());
    f.extend_from_slice(&bits.to_le_bytes());
    if let Some(sub) = ext_sub {
        f.extend_from_slice(&22u16.to_le_bytes());
        f.extend_from_slice(&bits.to_le_bytes()); // valid bits
        f.extend_from_slice(&(if channels == 2 { 3u32 } else { 0 }).to_le_bytes());
        f.extend_from_slice(&sub.to_le_bytes());
        f.extend_from_slice(&[
            0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71,
        ]);
    }
    f
}

fn chunk(out: &mut Vec<u8>, id: &[u8; 4], size: u32, body: &[u8]) {
    out.extend_from_slice(id);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(body);
    if body.len() % 2 == 1 {
        out.push(0);
    }
}

fn riff(fmt: &[u8], data: &[u8]) -> Vec<u8> {
    let mut out = b"RIFF\0\0\0\0WAVE".to_vec();
    chunk(&mut out, b"fmt ", fmt.len() as u32, fmt);
    chunk(&mut out, b"data", data.len() as u32, data);
    let len = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&len.to_le_bytes());
    out
}

/// What the ds64 chunk of a generated RF64 file says.
struct Ds64 {
    magic: &'static [u8; 4],
    riff_size: u64,
    data_size: u64,
    sample_count: u64,
}

fn rf64(fmt: &[u8], data: &[u8], ds: &Ds64) -> Vec<u8> {
    let mut out = ds.magic.to_vec();
    out.extend_from_slice(&u32::MAX.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    let mut body = Vec::new();
    body.extend_from_slice(&ds.riff_size.to_le_bytes());
    body.extend_from_slice(&ds.data_size.to_le_bytes());
    body.extend_from_slice(&ds.sample_count.to_le_bytes());
    body.extend_from_slice(&0u32.to_le_bytes()); // table length
    chunk(&mut out, b"ds64", body.len() as u32, &body);
    chunk(&mut out, b"fmt ", fmt.len() as u32, fmt);
    chunk(&mut out, b"data", u32::MAX, data);
    out
}

fn good_ds(fmt_align: u16, data: &[u8], magic: &'static [u8; 4]) -> Ds64 {
    Ds64 {
        magic,
        riff_size: data.len() as u64 + 100,
        data_size: data.len() as u64,
        sample_count: (data.len() / usize::from(fmt_align)) as u64,
    }
}

/// A stereo ramp of `frames` 16-bit samples.
fn pcm16(frames: usize) -> (Vec<u8>, Vec<f32>) {
    let mut bytes = Vec::new();
    let mut want = Vec::new();
    for i in 0..frames {
        for ch in 0..2i32 {
            let v = ((i as i32 * 37 + ch * 1000) % 30000 - 15000) as i16;
            bytes.extend_from_slice(&v.to_le_bytes());
            want.push(f32::from(v) / 32768.0);
        }
    }
    (bytes, want)
}

/// `frames` of stereo f64 samples that f32 holds exactly.
fn float64(frames: usize) -> (Vec<u8>, Vec<f32>) {
    let mut bytes = Vec::new();
    let mut want = Vec::new();
    for i in 0..frames {
        for ch in 0..2 {
            let v = ((i % 64) as f64 - 32.0) / 64.0 * if ch == 0 { 1.0 } else { 0.5 };
            bytes.extend_from_slice(&v.to_le_bytes());
            want.push(v as f32);
        }
    }
    (bytes, want)
}

fn float32(frames: usize) -> (Vec<u8>, Vec<f32>) {
    let (_, want) = float64(frames);
    let bytes = want.iter().flat_map(|v| v.to_le_bytes()).collect();
    (bytes, want)
}

fn wav(data: Vec<u8>) -> Value {
    Blob::new(data, WAV).into()
}

// ---------------------------------------------------------------- RF64 / BW64

#[test]
fn rf64_pcm_decodes_exactly_and_probes() {
    let ctx = ctx();
    let (data, want) = pcm16(4800);
    let fmt = fmt_body(1, 2, 48_000, 16, 4, None);
    let file = rf64(&fmt, &data, &good_ds(4, &data, b"RF64"));
    let a = decode_bytes(&ctx, file.clone(), "wav").unwrap();
    assert_eq!(
        (a.sample_rate, a.channels, a.source_bits),
        (48_000, 2, Some(16))
    );
    assert_eq!(a.samples, want);
    let p = probe(&ctx, file, "wav").unwrap();
    assert_eq!(p["container"], "rf64");
    assert_eq!(p["channels"], 2);
    assert_eq!(p["sample_rate"], 48_000);
    assert_eq!(p["duration"], 0.1);
    assert_eq!(p["codec"], "pcm_s16le");
}

#[test]
fn bw64_float64_decodes_and_probes() {
    let ctx = ctx();
    let (data, want) = float64(2400);
    let fmt = fmt_body(3, 2, 48_000, 64, 16, None);
    let file = rf64(&fmt, &data, &good_ds(16, &data, b"BW64"));
    let a = decode_bytes(&ctx, file.clone(), "wav").unwrap();
    assert_eq!(a.samples, want);
    assert_eq!(a.source_bits, Some(64));
    let p = probe(&ctx, file, "wav").unwrap();
    assert_eq!(p["duration"], 0.05);
    assert_eq!(p["codec"], "pcm_f64le");
}

#[test]
fn rf64_with_a_sample_count_of_zero_still_decodes() {
    // The sample count stands in for the fact chunk, which PCM may omit.
    let ctx = ctx();
    let (data, want) = pcm16(100);
    let fmt = fmt_body(1, 2, 8_000, 16, 4, None);
    let mut ds = good_ds(4, &data, b"RF64");
    ds.sample_count = 0;
    let a = decode_bytes(&ctx, rf64(&fmt, &data, &ds), "wav").unwrap();
    assert_eq!(a.samples, want);
}

#[test]
fn rf64_converts_and_trims_through_the_planner() {
    let ctx = ctx();
    let (data, want) = pcm16(48_000);
    let fmt = fmt_body(1, 2, 48_000, 16, 4, None);
    let file = rf64(&fmt, &data, &good_ds(4, &data, b"RF64"));
    // rf64 -> PCM -> wav gives a plain RIFF file. (wav -> wav through the
    // planner is the identity: the bytes are passed through unchanged.)
    let a = decode_bytes(&ctx, file.clone(), "wav").unwrap();
    let out = encode(&ctx, &a, "wav", json!({})).unwrap();
    assert!(out.data.starts_with(b"RIFF"));
    assert_eq!(
        decode_bytes(&ctx, out.data.to_vec(), "wav")
            .unwrap()
            .samples,
        want
    );
    // rf64 -> flac through the planner.
    let flac = ctx
        .convert(wav(file.clone()), Kind::Format(oxi_core::format::FLAC))
        .unwrap()
        .into_blob()
        .unwrap();
    assert_eq!(
        decode_bytes(&ctx, flac.data.to_vec(), "flac")
            .unwrap()
            .samples,
        want
    );
    // Trim.
    let a = decode_bytes(&ctx, file, "wav").unwrap();
    let t = run_audio(
        &ctx,
        "audio.trim",
        a,
        json!({"start": "0.25", "end": "0.5"}),
    )
    .unwrap();
    assert_eq!(t.samples, want[24_000..48_000].to_vec());
}

// ---------------------------------------------------------------- float WAV

#[test]
fn ieee_float64_wav_decodes_and_probes() {
    let ctx = ctx();
    let (data, want) = float64(4410);
    let file = riff(&fmt_body(3, 2, 44_100, 64, 16, None), &data);
    let a = decode_bytes(&ctx, file.clone(), "wav").unwrap();
    assert_eq!(a.samples, want);
    assert_eq!(a.source_bits, Some(64));
    let p = probe(&ctx, file, "wav").unwrap();
    assert_eq!(p["codec"], "pcm_f64le");
    assert_eq!(p["bits_per_sample"], 64);
    assert_eq!(p["duration"], 0.1);
    // Re-encoded as float WAV, nothing is lost (the values fit f32).
    let back = encode(&ctx, &a, "wav", json!({})).unwrap();
    assert_eq!(
        decode_bytes(&ctx, back.data.to_vec(), "wav")
            .unwrap()
            .samples,
        want
    );
}

#[test]
fn extensible_float_wav_decodes_at_32_and_64_bits() {
    let ctx = ctx();
    let (data, want) = float64(1000);
    let file = riff(&fmt_body(3, 2, 96_000, 64, 16, Some(3)), &data);
    let a = decode_bytes(&ctx, file.clone(), "wav").unwrap();
    assert_eq!(a.samples, want);
    assert_eq!(probe(&ctx, file, "wav").unwrap()["codec"], "pcm_f64le");

    let (data, want) = float32(1000);
    let file = riff(&fmt_body(3, 2, 96_000, 32, 8, Some(3)), &data);
    let a = decode_bytes(&ctx, file.clone(), "wav").unwrap();
    assert_eq!(a.samples, want);
    assert_eq!(a.source_bits, Some(32));
    assert_eq!(probe(&ctx, file, "wav").unwrap()["codec"], "pcm_f32le");
}

// ---------------------------------------------------------------- hostile WAV

fn decode_and_probe_err(data: Vec<u8>) -> (String, String) {
    let ctx = ctx();
    let d = decode_bytes(&ctx, data.clone(), "wav").unwrap_err();
    let p = probe(&ctx, data, "wav").unwrap_err();
    (d.code.clone(), p.code.clone())
}

#[test]
fn ds64_sizes_past_the_end_of_the_file_are_refused() {
    let (data, _) = pcm16(100);
    let fmt = fmt_body(1, 2, 8_000, 16, 4, None);
    let mut ds = good_ds(4, &data, b"RF64");
    ds.data_size = 1 << 40;
    ds.riff_size = 1 << 41;
    let (d, p) = decode_and_probe_err(rf64(&fmt, &data, &ds));
    assert_eq!(
        (d.as_str(), p.as_str()),
        ("E-AUDIO-TRUNCATED", "E-AUDIO-TRUNCATED")
    );
    ds.data_size = u64::MAX;
    let (d, _) = decode_and_probe_err(rf64(&fmt, &data, &ds));
    assert_eq!(d, "E-AUDIO-TRUNCATED");
}

#[test]
fn ds64_sample_counts_of_zero_audio_or_u64_max_are_refused() {
    let (data, _) = pcm16(100);
    let fmt = fmt_body(1, 2, 8_000, 16, 4, None);
    let mut ds = good_ds(4, &data, b"RF64");
    ds.sample_count = u64::MAX;
    let (d, p) = decode_and_probe_err(rf64(&fmt, &data, &ds));
    assert_eq!((d.as_str(), p.as_str()), ("E-AUDIO-RF64", "E-AUDIO-RF64"));
    // No audio at all: data size and sample count 0.
    let ds = Ds64 {
        magic: b"RF64",
        riff_size: 0,
        data_size: 0,
        sample_count: 0,
    };
    let (d, _) = decode_and_probe_err(rf64(&fmt, &[], &ds));
    assert_eq!(d, "E-AUDIO-EMPTY");
}

#[test]
fn truncated_or_missing_ds64_is_refused() {
    let (data, _) = pcm16(100);
    let fmt = fmt_body(1, 2, 8_000, 16, 4, None);
    let full = rf64(&fmt, &data, &good_ds(4, &data, b"RF64"));
    // Cut inside the ds64 chunk, and at every byte of the header.
    for cut in [13, 16, 19, 20, 30, 40, 47] {
        let (d, p) = decode_and_probe_err(full[..cut].to_vec());
        assert!(d.starts_with("E-AUDIO"), "{cut}: {d}");
        assert!(p.starts_with("E-AUDIO"), "{cut}: {p}");
    }
    // A ds64 chunk that declares fewer than 28 bytes.
    let mut short = full.clone();
    short[16..20].copy_from_slice(&8u32.to_le_bytes());
    assert_eq!(decode_and_probe_err(short).0, "E-AUDIO-RF64");
    // No ds64 at all.
    let mut none = full;
    none[12..16].copy_from_slice(b"JUNK");
    assert_eq!(decode_and_probe_err(none).0, "E-AUDIO-RF64");
}

#[test]
fn fmt_bits_that_do_not_match_the_block_align_are_refused() {
    let (data, _) = pcm16(100);
    // 16-bit stereo needs 4-byte frames.
    let bad = fmt_body(1, 2, 8_000, 16, 6, None);
    let (d, p) = decode_and_probe_err(riff(&bad, &data));
    assert_eq!(
        (d.as_str(), p.as_str()),
        ("E-AUDIO-WAV-FMT", "E-AUDIO-WAV-FMT")
    );
    // 64-bit float claiming 4-byte frames, in RIFF and in RF64.
    let bad = fmt_body(3, 1, 8_000, 64, 4, None);
    assert_eq!(decode_and_probe_err(riff(&bad, &data)).0, "E-AUDIO-WAV-FMT");
    let ds = good_ds(4, &data, b"RF64");
    assert_eq!(
        decode_and_probe_err(rf64(&bad, &data, &ds)).0,
        "E-AUDIO-WAV-FMT"
    );
    // Extensible with a zero block align.
    let bad = fmt_body(3, 2, 8_000, 32, 0, Some(3));
    assert_eq!(decode_and_probe_err(riff(&bad, &data)).0, "E-AUDIO-WAV-FMT");
}

#[test]
fn rf64_respects_the_decompressed_limit() {
    let mut ctx = ctx();
    ctx.limits.max_decompressed_bytes = 1000;
    let (data, _) = pcm16(1000);
    let fmt = fmt_body(1, 2, 8_000, 16, 4, None);
    let file = rf64(&fmt, &data, &good_ds(4, &data, b"RF64"));
    let err = decode_bytes(&ctx, file, "wav").unwrap_err();
    assert_eq!(err.code, "E-LIMIT-DECOMPRESSED");
}

// ---------------------------------------------------------------- FLAC above 96 kHz

const CRC8: u8 = 0x07;

fn crc8(data: &[u8]) -> u8 {
    let mut c = 0u8;
    for &b in data {
        c ^= b;
        for _ in 0..8 {
            c = if c & 0x80 != 0 {
                (c << 1) ^ CRC8
            } else {
                c << 1
            };
        }
    }
    c
}

fn crc16(data: &[u8]) -> u16 {
    let mut c = 0u16;
    for &b in data {
        c ^= u16::from(b) << 8;
        for _ in 0..8 {
            c = if c & 0x8000 != 0 {
                (c << 1) ^ 0x8005
            } else {
                c << 1
            };
        }
    }
    c
}

/// A FLAC stream of 24-bit stereo verbatim subframes, built by hand (not by
/// flacenc). `rate_code` is the frame header's sample-rate code: 3 for
/// 192 kHz, 0 for "from STREAMINFO".
fn verbatim_flac(rate: u32, rate_code: u8, samples: &[[i32; 2]]) -> Vec<u8> {
    const BLOCK: usize = 1024;
    let mut out = b"fLaC".to_vec();
    out.extend_from_slice(&[0x80, 0, 0, 34]);
    let total = samples.len() as u64;
    out.extend_from_slice(&(BLOCK as u16).to_be_bytes());
    out.extend_from_slice(&(BLOCK as u16).to_be_bytes());
    out.extend_from_slice(&[0; 6]); // frame sizes unknown
    // rate (20) | channels-1 (3) | bps-1 (5) | total samples (36)
    let packed: u64 = (u64::from(rate) << 44) | (1 << 41) | (23 << 36) | total;
    out.extend_from_slice(&packed.to_be_bytes());
    out.extend_from_slice(&[0; 16]); // MD5 unknown
    for (n, block) in samples.chunks(BLOCK).enumerate() {
        let start = out.len();
        out.extend_from_slice(&[0xFF, 0xF8, 0x70 | rate_code, 0x1C]);
        assert!(n < 128);
        out.push(n as u8);
        out.extend_from_slice(&((block.len() - 1) as u16).to_be_bytes());
        let c = crc8(&out[start..]);
        out.push(c);
        for ch in 0..2 {
            out.push(0x02); // verbatim, no wasted bits
            for s in block {
                out.extend_from_slice(&s[ch].to_be_bytes()[1..]);
            }
        }
        let c = crc16(&out[start..]);
        out.extend_from_slice(&c.to_be_bytes());
    }
    out
}

fn ramp24(frames: usize) -> (Vec<[i32; 2]>, Vec<f32>) {
    let mut s = Vec::new();
    let mut want = Vec::new();
    for i in 0..frames {
        let l = ((i as i32 * 4099) % 8_000_000) - 4_000_000;
        let r = -l / 3;
        s.push([l, r]);
        want.push(l as f32 / 8_388_608.0);
        want.push(r as f32 / 8_388_608.0);
    }
    (s, want)
}

#[test]
fn hand_built_192khz_24bit_flac_decodes_exactly_and_converts_to_wav() {
    let ctx = ctx();
    let (s, want) = ramp24(5000);
    let file = verbatim_flac(192_000, 3, &s);
    assert!(file.len() < 100_000);
    let a = decode_bytes(&ctx, file.clone(), "flac").unwrap();
    assert_eq!(
        (a.sample_rate, a.channels, a.source_bits),
        (192_000, 2, Some(24))
    );
    assert_eq!(a.samples, want);
    let p = probe(&ctx, file.clone(), "flac").unwrap();
    assert_eq!(p["sample_rate"], 192_000);
    assert_eq!(p["bits_per_sample"], 24);
    assert!((p["duration"].as_f64().unwrap() - 5000.0 / 192_000.0).abs() < 0.002);
    // flac -> wav through the planner keeps 24 bits and every sample.
    let out = ctx
        .convert(
            Blob::new(file, oxi_core::format::FLAC).into(),
            Kind::Format(WAV),
        )
        .unwrap()
        .into_blob()
        .unwrap();
    let back = decode_bytes(&ctx, out.data.to_vec(), "wav").unwrap();
    assert_eq!((back.sample_rate, back.source_bits), (192_000, Some(24)));
    assert_eq!(back.samples, want);
}

#[test]
fn flac_whose_frames_take_the_rate_from_streaminfo_decodes() {
    let ctx = ctx();
    let (s, want) = ramp24(2000);
    let a = decode_bytes(&ctx, verbatim_flac(352_800, 0, &s), "flac").unwrap();
    assert_eq!(a.sample_rate, 352_800);
    assert_eq!(a.samples, want);
}

#[test]
fn flac_encodes_above_96khz_losslessly() {
    let ctx = ctx();
    for rate in [176_400, 192_000, 384_000] {
        let mut a = sine(1000.0, rate, 0.05, 0.5, 2);
        a.source_bits = Some(24);
        a.samples = on_grid(&a, 24);
        let blob = encode(&ctx, &a, "flac", json!({})).unwrap();
        let back = decode_bytes(&ctx, blob.data.to_vec(), "flac").unwrap();
        assert_eq!(back.sample_rate, rate);
        assert_eq!(back.source_bits, Some(24));
        assert_eq!(back.samples, a.samples, "{rate} Hz");
        let p = probe(&ctx, blob.data.to_vec(), "flac").unwrap();
        assert_eq!(p["sample_rate"], rate);
    }
}

#[test]
fn trimming_a_192khz_flac_writes_flac_again() {
    let ctx = ctx();
    let (s, want) = ramp24(9600);
    let a = decode_bytes(&ctx, verbatim_flac(192_000, 3, &s), "flac").unwrap();
    let t = run_audio(
        &ctx,
        "audio.trim",
        a,
        json!({"start": "0.01", "end": "0.04"}),
    )
    .unwrap();
    let blob = encode(&ctx, &t, "flac", json!({})).unwrap();
    let back = decode_bytes(&ctx, blob.data.to_vec(), "flac").unwrap();
    assert_eq!(back.samples, want[2 * 1920..2 * 7680].to_vec());
}

#[test]
fn flac_rates_beyond_the_format_are_refused() {
    let ctx = ctx();
    let a = oxi_core::ir::Audio {
        sample_rate: 700_000,
        channels: 1,
        samples: vec![0.0; 100],
        tags: Vec::new(),
        source_bits: Some(16),
    };
    let err = encode(&ctx, &a, "flac", json!({})).unwrap_err();
    assert_eq!(err.code, "E-AUDIO-FLAC-RATE");
    assert!(err.hint.is_some());
}

// ---------------------------------------------------------------- AAC profiles

/// The span between the first and last loud frame: MP4 edit lists (encoder
/// priming and padding) are not applied, so the decoded audio has silence
/// at both ends.
fn audible(a: &oxi_core::ir::Audio) -> oxi_core::ir::Audio {
    let ch = usize::from(a.channels);
    let loud = |f: &[f32]| f.iter().any(|s| s.abs() > 0.05);
    let frames: Vec<&[f32]> = a.samples.chunks(ch).collect();
    let first = frames.iter().position(|f| loud(f)).unwrap();
    let last = frames.iter().rposition(|f| loud(f)).unwrap();
    let mut out = a.clone();
    out.samples = a.samples[first * ch..(last + 1) * ch].to_vec();
    out
}

#[test]
fn he_aac_m4a_decodes_at_the_sbr_rate() {
    let ctx = ctx();
    let a = decode_bytes(&ctx, fixture("sine-he.m4a"), "m4a").unwrap();
    // The AAC core runs at 16 kHz; SBR doubles it.
    assert_eq!((a.sample_rate, a.channels), (32_000, 2));
    let f = frequency(&audible(&a), 0);
    assert!((f - 1000.0).abs() < 5.0, "{f}");
    let p = probe(&ctx, fixture("sine-he.m4a"), "m4a").unwrap();
    assert_eq!(p["profile"], "HE-AAC (SBR)");
    assert_eq!(p["sample_rate"], 32_000);
    assert_eq!(p["channels"], 2);
    assert!(p["duration"].as_f64().unwrap() > 0.4);
}

#[test]
fn he_aac_v2_decodes_to_stereo() {
    let ctx = ctx();
    let a = decode_bytes(&ctx, fixture("sine-hev2.m4a"), "m4a").unwrap();
    // A 22.05 kHz mono core; SBR and parametric stereo restore 44.1 kHz stereo.
    assert_eq!((a.sample_rate, a.channels), (44_100, 2));
    let left: Vec<f32> = a.samples.iter().step_by(2).copied().collect();
    let right: Vec<f32> = a.samples.iter().skip(1).step_by(2).copied().collect();
    let ratio = rms(&left) / rms(&right);
    let f = frequency(&audible(&a), 1);
    assert!((f - 1000.0).abs() < 5.0, "{f}");
    // The source is -6 dBFS left, -12 dBFS right.
    assert!((1.4..2.8).contains(&ratio), "{ratio}");
    let p = probe(&ctx, fixture("sine-hev2.m4a"), "m4a").unwrap();
    assert_eq!(p["profile"], "HE-AAC v2 (parametric stereo)");
    assert_eq!(
        (p["sample_rate"].as_u64(), p["channels"].as_u64()),
        (Some(44_100), Some(2))
    );
}

#[test]
fn he_aac_adts_with_implicit_sbr_decodes_and_probes() {
    let ctx = ctx();
    let a = decode_bytes(&ctx, fixture("sine-he.aac"), "aac").unwrap();
    assert_eq!((a.sample_rate, a.channels), (32_000, 2));
    let p = probe(&ctx, fixture("sine-he.aac"), "aac").unwrap();
    assert_eq!(p["profile"], "HE-AAC (SBR)");
    assert_eq!(p["sample_rate"], 32_000);
}

#[test]
fn aac_lc_still_decodes_and_names_its_profile() {
    let ctx = ctx();
    let a = decode_bytes(&ctx, fixture("sine.m4a"), "m4a").unwrap();
    assert_eq!((a.sample_rate, a.channels), (44_100, 2));
    assert_eq!(
        probe(&ctx, fixture("sine.m4a"), "m4a").unwrap()["profile"],
        "AAC-LC"
    );
}

/// `sine.m4a` with the first two bytes of its AudioSpecificConfig replaced.
fn m4a_with_asc(b0: u8, b1: u8) -> Vec<u8> {
    let mut d = fixture("sine.m4a");
    let at = d
        .windows(7)
        .position(|w| w == [0x05, 0x80, 0x80, 0x80, 0x05, 0x12, 0x10])
        .unwrap()
        + 5;
    d[at] = b0;
    d[at + 1] = b1;
    d
}

#[test]
fn unsupported_aac_profiles_are_named_exactly() {
    let ctx = ctx();
    for (b0, b1, name) in [
        (0x0A, 0x10, "AAC Main"),
        (0x22, 0x10, "AAC LTP"),
        (0x1A, 0x10, "AAC SSR"),
        (0x12, 0x14, "AAC-LC with 960-sample frames"),
    ] {
        let file = m4a_with_asc(b0, b1);
        let err = decode_bytes(&ctx, file.clone(), "m4a").unwrap_err();
        assert_eq!(err.code, "E-AUDIO-AAC-PROFILE", "{name}");
        assert_eq!(err.exit_code(), 3, "{name}");
        assert!(err.message.starts_with(name), "{}", err.message);
        assert!(err.hint.as_deref().unwrap().contains(name));
        let p = probe(&ctx, file, "m4a").unwrap();
        assert_eq!(p["profile"], name);
        assert_eq!(p["decodable"], false);
    }
}

#[test]
fn adts_main_profile_is_named() {
    let ctx = ctx();
    let mut d = fixture("sine.aac");
    // Rewrite the profile bits of every ADTS header (AAC-LC -> Main).
    let mut pos = 0;
    while pos + 7 <= d.len() && d[pos] == 0xFF {
        d[pos + 2] &= 0x3F;
        let len = (usize::from(d[pos + 3] & 3) << 11)
            | (usize::from(d[pos + 4]) << 3)
            | usize::from(d[pos + 5] >> 5);
        pos += len.max(7);
    }
    let err = decode_bytes(&ctx, d, "aac").unwrap_err();
    assert_eq!(err.code, "E-AUDIO-AAC-PROFILE");
    assert!(err.message.starts_with("AAC Main"), "{}", err.message);
}

#[test]
fn hostile_aac_configs_return_errors() {
    let ctx = ctx();
    for (b0, b1) in [(0xFF, 0xFF), (0xF8, 0x00), (0x00, 0x00), (0x17, 0x80)] {
        let file = m4a_with_asc(b0, b1);
        assert!(
            decode_bytes(&ctx, file.clone(), "m4a").is_err(),
            "{b0:#x} {b1:#x}"
        );
        let _ = probe(&ctx, file, "m4a");
    }
}

/// An RF64 file with a `JUNK` chunk before `fmt ` whose size is 0xFFFFFFFF;
/// `listed` says whether the ds64 table gives its real size.
fn rf64_with_table(fmt: &[u8], data: &[u8], listed: bool) -> Vec<u8> {
    let junk = vec![0u8; 10];
    let mut out = b"RF64".to_vec();
    out.extend_from_slice(&u32::MAX.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    let mut body = Vec::new();
    body.extend_from_slice(&(data.len() as u64 + 100).to_le_bytes());
    body.extend_from_slice(&(data.len() as u64).to_le_bytes());
    body.extend_from_slice(&0u64.to_le_bytes());
    body.extend_from_slice(&1u32.to_le_bytes());
    body.extend_from_slice(if listed { b"JUNK" } else { b"bext" });
    body.extend_from_slice(&(junk.len() as u64).to_le_bytes());
    chunk(&mut out, b"ds64", body.len() as u32, &body);
    chunk(&mut out, b"JUNK", u32::MAX, &junk);
    chunk(&mut out, b"fmt ", fmt.len() as u32, fmt);
    chunk(&mut out, b"data", u32::MAX, data);
    out
}

#[test]
fn rf64_chunk_sizes_come_from_the_ds64_table() {
    let ctx = ctx();
    let (data, want) = pcm16(100);
    let fmt = fmt_body(1, 2, 8_000, 16, 4, None);
    let a = decode_bytes(&ctx, rf64_with_table(&fmt, &data, true), "wav").unwrap();
    assert_eq!(a.samples, want);
    // Not in the table: a clear error, not a walk off the end.
    let err = decode_bytes(&ctx, rf64_with_table(&fmt, &data, false), "wav").unwrap_err();
    assert!(err.message.contains("ds64 table"), "{err:?}");
}
