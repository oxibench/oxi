//! ISO BMFF (MP4, MOV, M4A) demuxer and muxer.
//!
//! Every box size is checked against its parent before the payload is touched.
//! A size is never used as an allocation length.

use crate::model::{Codec, Container, Load, Movie, Sample, Track, TrackKind};
use crate::util::{W, be_u16, be_u32, be_u64, corrupt, fcc, fourcc_at, truncated, unsupported};
use oxi_core::{Ctx, OxiError, Result};

struct BoxRef {
    typ: [u8; 4],
    payload_start: usize,
    payload_end: usize,
    end: usize,
}

fn box_size(typ: &[u8], at: usize, size: u64) -> OxiError {
    corrupt(
        "BOX-SIZE",
        format!("box {} claims {size} bytes, which does not fit", fcc(typ)),
    )
    .at_offset(at as u64)
}

fn read_box(file: &[u8], at: usize, limit: usize) -> Result<Option<BoxRef>> {
    if at >= limit {
        return Ok(None);
    }
    let avail = limit - at;
    if avail < 8 {
        return Err(truncated(at));
    }
    let size32 = be_u32(file, at)?;
    let typ = fourcc_at(file, at + 4)?;
    let (header, size) = if size32 == 1 {
        if avail < 16 {
            return Err(truncated(at));
        }
        let size = be_u64(file, at + 8)?;
        if size < 16 {
            return Err(box_size(&typ, at, size));
        }
        (16usize, size)
    } else if size32 == 0 {
        (8usize, u64::try_from(avail).unwrap_or(u64::MAX))
    } else if size32 < 8 {
        return Err(box_size(&typ, at, u64::from(size32)));
    } else {
        (8usize, u64::from(size32))
    };
    let size_us = usize::try_from(size).map_err(|_| box_size(&typ, at, size))?;
    if size_us > avail {
        return Err(box_size(&typ, at, size));
    }
    Ok(Some(BoxRef {
        typ,
        payload_start: at + header,
        payload_end: at + size_us,
        end: at + size_us,
    }))
}

fn payload<'a>(file: &'a [u8], b: &BoxRef) -> Result<&'a [u8]> {
    file.get(b.payload_start..b.payload_end)
        .ok_or_else(|| truncated(b.payload_start))
}

pub fn parse(ctx: &Ctx, file: &[u8], hint: Container, load: Load) -> Result<Movie> {
    ctx.limits
        .check_input(u64::try_from(file.len()).unwrap_or(u64::MAX))?;
    ctx.check_cancelled()?;
    let mut movie = Movie {
        container: hint,
        timescale: 1000,
        duration: 0,
        tracks: Vec::new(),
        tags: Vec::new(),
        gps: false,
        chapters: Vec::new(),
        cover: None,
    };
    let mut saw_moov = false;
    let mut at = 0usize;
    ctx.limits.check_depth(0)?;
    while at + 8 <= file.len() {
        let Some(b) = read_box(file, at, file.len())? else {
            break;
        };
        match &b.typ {
            b"ftyp" => movie.container = read_brand(file, &b, hint)?,
            b"moov" => {
                saw_moov = true;
                parse_moov(
                    ctx,
                    file,
                    b.payload_start,
                    b.payload_end,
                    1,
                    load,
                    &mut movie,
                )?;
            }
            b"moof" => {
                return Err(unsupported("FRAGMENTED", "fragmented MP4 is not supported"));
            }
            _ => {}
        }
        at = b.end;
    }
    if !saw_moov {
        return Err(corrupt("NO-MOOV", "the file has no moov box"));
    }
    if movie.tracks.is_empty() {
        return Err(corrupt("NO-TRACK", "the file has no tracks"));
    }
    Ok(movie)
}

fn read_brand(file: &[u8], b: &BoxRef, hint: Container) -> Result<Container> {
    let major = fourcc_at(file, b.payload_start)?;
    Ok(match &major {
        b"qt  " => Container::Mov,
        b"M4A " => Container::M4a,
        _ => {
            if matches!(hint, Container::Mov | Container::M4a) {
                hint
            } else {
                Container::Mp4
            }
        }
    })
}

fn parse_moov(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    load: Load,
    movie: &mut Movie,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    ctx.check_cancelled()?;
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        match &b.typ {
            b"mvhd" => parse_mvhd(file, &b, movie)?,
            b"trak" => {
                let track = parse_trak(ctx, file, b.payload_start, b.payload_end, depth + 1, load)?;
                movie.tracks.push(track);
            }
            b"moov" => {
                parse_moov(
                    ctx,
                    file,
                    b.payload_start,
                    b.payload_end,
                    depth + 1,
                    load,
                    movie,
                )?;
            }
            b"udta" => parse_udta(ctx, file, b.payload_start, b.payload_end, depth + 1, movie)?,
            _ => {}
        }
        at = b.end;
    }
    Ok(())
}

fn parse_mvhd(file: &[u8], b: &BoxRef, movie: &mut Movie) -> Result<()> {
    let p = payload(file, b)?;
    let version = *p.first().ok_or_else(|| truncated(b.payload_start))?;
    if version == 0 {
        movie.timescale = be_u32(p, 12)?;
        movie.duration = u64::from(be_u32(p, 16)?);
    } else {
        movie.timescale = be_u32(p, 20)?;
        movie.duration = be_u64(p, 24)?;
    }
    if movie.timescale == 0 {
        return Err(corrupt("TIMESCALE", "the movie timescale is 0"));
    }
    Ok(())
}

fn parse_trak(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    load: Load,
) -> Result<Track> {
    ctx.limits.check_depth(depth)?;
    let mut track = Track {
        id: 1,
        kind: TrackKind::Other,
        codec: Codec::Other,
        fourcc: [0; 4],
        config: Vec::new(),
        width: 0,
        height: 0,
        sample_rate: 0,
        channels: 0,
        timescale: 1000,
        samples: Vec::new(),
        sample_count: 0,
        default_duration: 0,
        duration_ticks: 0,
        delay: 0,
        codec_delay_ns: 0,
        rotation: 0,
        language: *b"und",
    };
    let mut stbl: Option<(usize, usize)> = None;
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        match &b.typ {
            b"tkhd" => parse_tkhd(file, &b, &mut track)?,
            b"edts" => {
                if let Some((es, ee)) = find_box(
                    ctx,
                    file,
                    b.payload_start,
                    b.payload_end,
                    depth + 1,
                    b"elst",
                )? {
                    track.delay = parse_elst(file, es, ee)?;
                }
            }
            b"mdia" => {
                stbl = parse_mdia(
                    ctx,
                    file,
                    b.payload_start,
                    b.payload_end,
                    depth + 1,
                    &mut track,
                )?;
            }
            b"trak" => {
                return parse_trak(ctx, file, b.payload_start, b.payload_end, depth + 1, load);
            }
            _ => {}
        }
        at = b.end;
    }
    let (ss, se) = stbl.ok_or_else(|| corrupt("NO-STBL", "a track has no sample table"))?;
    parse_stbl(ctx, file, ss, se, depth + 1, load, &mut track)?;
    if track.kind == TrackKind::Video {
        if track.width == 0 || track.height == 0 {
            return Err(corrupt(
                "DIMENSIONS",
                format!("video track is {}x{}", track.width, track.height),
            ));
        }
        // Demuxing allocates no frames: check one frame here. Decoders check
        // the span they actually decode.
        ctx.limits.check_pixels(track.width, track.height, 1)?;
    }
    if track.kind == TrackKind::Audio && (track.sample_rate == 0 || track.channels == 0) {
        return Err(corrupt(
            "AUDIO",
            format!(
                "audio track is {} Hz, {} channels",
                track.sample_rate, track.channels
            ),
        ));
    }
    Ok(track)
}

fn parse_tkhd(file: &[u8], b: &BoxRef, track: &mut Track) -> Result<()> {
    let p = payload(file, b)?;
    let version = *p.first().ok_or_else(|| truncated(b.payload_start))?;
    let matrix = if version == 0 {
        track.id = be_u32(p, 12)?;
        let w = be_u32(p, 76)?;
        let h = be_u32(p, 80)?;
        track.width = w >> 16;
        track.height = h >> 16;
        40
    } else {
        track.id = be_u32(p, 20)?;
        let w = be_u32(p, 88)?;
        let h = be_u32(p, 92)?;
        track.width = w >> 16;
        track.height = h >> 16;
        52
    };
    let a = be_u32(p, matrix)? as i32;
    let b = be_u32(p, matrix + 4)? as i32;
    let c = be_u32(p, matrix + 12)? as i32;
    let d = be_u32(p, matrix + 16)? as i32;
    track.rotation = rotation_of(a.signum(), b.signum(), c.signum(), d.signum());
    Ok(())
}

/// Degrees as FFmpeg reports them, from the signs of the 2x2 part of a
/// `tkhd` matrix. Anything that is not a plain quarter turn counts as 0.
fn rotation_of(a: i32, b: i32, c: i32, d: i32) -> u16 {
    match (a, b, c, d) {
        (0, -1, 1, 0) => 90,
        (-1, 0, 0, -1) => 180,
        (0, 1, -1, 0) => 270,
        _ => 0,
    }
}

/// The 3x3 `tkhd`/`mvhd` matrix for a rotation in FFmpeg degrees.
fn matrix_for(rotation: u16) -> [u32; 9] {
    const ONE: u32 = 0x0001_0000;
    const MINUS_ONE: u32 = 0xFFFF_0000;
    let (a, b, c, d) = match rotation {
        90 => (0, MINUS_ONE, ONE, 0),
        180 => (MINUS_ONE, 0, 0, MINUS_ONE),
        270 => (0, ONE, MINUS_ONE, 0),
        _ => (ONE, 0, 0, ONE),
    };
    [a, b, 0, c, d, 0, 0, 0, 0x4000_0000]
}

/// Media time of the first non-empty edit, or 0. Negative or absurd values
/// are ignored rather than trusted.
fn parse_elst(file: &[u8], start: usize, end: usize) -> Result<u64> {
    let p = file.get(start..end).ok_or_else(|| truncated(start))?;
    let version = *p.first().ok_or_else(|| truncated(start))?;
    let count = be_u32(p, 4)?;
    let width = if version == 1 { 20usize } else { 12usize };
    let mut at = 8usize;
    for _ in 0..count.min(64) {
        if at.saturating_add(width) > p.len() {
            break;
        }
        let media_time = if version == 1 {
            be_u64(p, at + 8)? as i64
        } else {
            i64::from(be_u32(p, at + 4)? as i32)
        };
        if media_time >= 0 {
            return Ok(u64::try_from(media_time).unwrap_or(0));
        }
        at += width;
    }
    Ok(0)
}

fn parse_mdia(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    track: &mut Track,
) -> Result<Option<(usize, usize)>> {
    ctx.limits.check_depth(depth)?;
    let mut stbl = None;
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        match &b.typ {
            b"mdhd" => parse_mdhd(file, &b, track)?,
            b"hdlr" => track.kind = parse_hdlr(file, &b)?,
            b"minf" => {
                stbl = find_box(
                    ctx,
                    file,
                    b.payload_start,
                    b.payload_end,
                    depth + 1,
                    b"stbl",
                )?;
            }
            _ => {}
        }
        at = b.end;
    }
    Ok(stbl)
}

fn parse_mdhd(file: &[u8], b: &BoxRef, track: &mut Track) -> Result<()> {
    let p = payload(file, b)?;
    let version = *p.first().ok_or_else(|| truncated(b.payload_start))?;
    let lang_at = if version == 0 { 20 } else { 32 };
    track.timescale = if version == 0 {
        be_u32(p, 12)?
    } else {
        be_u32(p, 20)?
    };
    if let Ok(packed) = be_u16(p, lang_at) {
        track.language = unpack_language(packed);
    }
    if track.timescale == 0 {
        return Err(corrupt("TIMESCALE", "a track timescale is 0"));
    }
    Ok(())
}

fn parse_hdlr(file: &[u8], b: &BoxRef) -> Result<TrackKind> {
    let typ = fourcc_at(file, b.payload_start + 8)?;
    Ok(match &typ {
        b"vide" => TrackKind::Video,
        b"soun" => TrackKind::Audio,
        _ => TrackKind::Other,
    })
}

fn find_box(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    want: &[u8; 4],
) -> Result<Option<(usize, usize)>> {
    ctx.limits.check_depth(depth)?;
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        if &b.typ == want {
            return Ok(Some((b.payload_start, b.payload_end)));
        }
        at = b.end;
    }
    Ok(None)
}

struct Tables {
    stts: Vec<(u32, u32)>,
    /// Composition offsets as (sample count, offset) runs; read as signed,
    /// as players do for version 0 too.
    ctts: Vec<(u32, u32)>,
    const_size: u32,
    sizes: Vec<u32>,
    count: u32,
    stsc: Vec<(u32, u32)>,
    offsets: Vec<u64>,
    sync: Option<Vec<u32>>,
}

fn parse_stbl(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    load: Load,
    track: &mut Track,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut tables = Tables {
        stts: Vec::new(),
        ctts: Vec::new(),
        const_size: 0,
        sizes: Vec::new(),
        count: 0,
        stsc: Vec::new(),
        offsets: Vec::new(),
        sync: None,
    };
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        match &b.typ {
            b"stsd" => parse_stsd(ctx, file, &b, depth + 1, track)?,
            b"stts" => tables.stts = parse_pairs(file, &b, 2)?,
            b"ctts" => tables.ctts = parse_pairs(file, &b, 2)?,
            b"stsc" => tables.stsc = parse_stsc(file, &b)?,
            b"stsz" => parse_stsz(file, &b, &mut tables)?,
            b"stz2" => {
                return Err(unsupported(
                    "SAMPLE-TABLE",
                    "compact sample sizes are not supported",
                ));
            }
            b"stco" => tables.offsets = parse_offsets(file, &b, false)?,
            b"co64" => tables.offsets = parse_offsets(file, &b, true)?,
            b"stss" => tables.sync = Some(parse_sync(file, &b)?),
            _ => {}
        }
        at = b.end;
    }
    if track.kind == TrackKind::Video && (track.width == 0 || track.height == 0) {
        return Err(corrupt(
            "DIMENSIONS",
            format!("video track is {}x{}", track.width, track.height),
        ));
    }
    if track.kind == TrackKind::Video {
        ctx.limits.check_pixels(track.width, track.height, 1)?;
    }
    materialize(ctx, file, load, &tables, track)
}

fn parse_stsd(ctx: &Ctx, file: &[u8], b: &BoxRef, depth: u32, track: &mut Track) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let count = be_u32(file, b.payload_start + 4)?;
    if count == 0 {
        return Err(corrupt("NO-STSD", "the sample description is empty"));
    }
    let entry_at = b.payload_start + 8;
    let Some(entry) = read_box(file, entry_at, b.payload_end)? else {
        return Err(truncated(entry_at));
    };
    track.codec = codec_of(&entry.typ);
    track.fourcc = entry.typ;
    if matches!(
        track.codec,
        Codec::Av1 | Codec::H264 | Codec::Hevc | Codec::Vp8 | Codec::Vp9
    ) {
        track.kind = TrackKind::Video;
    }
    if matches!(track.codec, Codec::Aac | Codec::Opus | Codec::Vorbis) {
        track.kind = TrackKind::Audio;
    }
    let body = payload(file, &entry)?;
    if track.kind == TrackKind::Video {
        let w = u32::from(be_u16(body, 24)?);
        let h = u32::from(be_u16(body, 26)?);
        if w != 0 {
            track.width = w;
        }
        if h != 0 {
            track.height = h;
        }
        if track.width == 0 || track.height == 0 {
            return Err(corrupt(
                "DIMENSIONS",
                format!("video track is {}x{}", track.width, track.height),
            ));
        }
        ctx.limits.check_pixels(track.width, track.height, 1)?;
        parse_codec_boxes(
            ctx,
            file,
            entry.payload_start + 78,
            entry.payload_end,
            depth + 1,
            track,
        )?;
    } else if track.kind == TrackKind::Audio {
        let version = be_u16(body, 8)?;
        let child = if version == 2 {
            // QuickTime sound description v2 (LPCM from iPhones and Macs):
            // rate is an f64 at 32, channels a u32 at 40, children at 64.
            track.sample_rate = f64_rate(be_u64(body, 32)?);
            track.channels = u16::try_from(be_u32(body, 40)?).unwrap_or(0);
            64
        } else {
            track.channels = be_u16(body, 16)?;
            let rate = be_u32(body, 24)?;
            track.sample_rate = rate >> 16;
            if version == 0 { 28 } else { 44 }
        };
        parse_codec_boxes(
            ctx,
            file,
            entry.payload_start + child,
            entry.payload_end,
            depth + 1,
            track,
        )?;
    }
    Ok(())
}

/// A QuickTime v2 sample rate (IEEE f64 bits) as whole Hz; 0 when absurd.
fn f64_rate(bits: u64) -> u32 {
    let rate = f64::from_bits(bits);
    if !(1.0..=10_000_000.0).contains(&rate) {
        return 0;
    }
    // In 1..=1e7 (NaN fails `contains`), so the cast is exact after rounding.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let hz = rate.round() as u32;
    hz
}

pub(crate) fn parse_codec_boxes(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    track: &mut Track,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    if start > end {
        return Err(truncated(start.min(file.len())));
    }
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        if matches!(
            &b.typ,
            b"av1C" | b"avcC" | b"hvcC" | b"esds" | b"dOps" | b"vpcC"
        ) {
            let raw = payload(file, &b)?.to_vec();
            track.config = if &b.typ == b"dOps" {
                dops_to_head(&raw)
            } else {
                raw
            };
        } else if &b.typ == b"wave" {
            // QuickTime sound descriptions (MOV from iPhones, ffmpeg) keep the
            // codec boxes (frma, esds) one level down, in a `wave` atom.
            parse_codec_boxes(ctx, file, b.payload_start, b.payload_end, depth + 1, track)?;
        }
        at = b.end;
    }
    Ok(())
}

/// `mdhd` packs three letters as 5-bit values offset by 0x60.
fn unpack_language(packed: u16) -> [u8; 3] {
    let letter = |shift: u16| -> u8 {
        let v = ((packed >> shift) & 0x1F) as u8;
        v.wrapping_add(0x60)
    };
    let code = [letter(10), letter(5), letter(0)];
    if code.iter().all(u8::is_ascii_lowercase) {
        code
    } else {
        *b"und"
    }
}

fn pack_language(code: [u8; 3]) -> u16 {
    if !code.iter().all(u8::is_ascii_lowercase) {
        return 0x55C4; // "und"
    }
    code.iter().fold(0u16, |acc, c| {
        (acc << 5) | u16::from(c.wrapping_sub(0x60) & 0x1F)
    })
}

fn codec_of(typ: &[u8; 4]) -> Codec {
    match typ {
        b"av01" => Codec::Av1,
        b"avc1" | b"avc3" => Codec::H264,
        b"hvc1" | b"hev1" => Codec::Hevc,
        b"vp08" => Codec::Vp8,
        b"vp09" => Codec::Vp9,
        b"mp4a" => Codec::Aac,
        b"Opus" => Codec::Opus,
        _ => Codec::Other,
    }
}

fn dops_to_head(dops: &[u8]) -> Vec<u8> {
    if dops.len() < 11 {
        return dops.to_vec();
    }
    let mut head = b"OpusHead".to_vec();
    // dOps is version 0; OpusHead is version 1 (RFC 7845).
    head.push(1);
    head.push(dops[1]);
    let pre = u16::from_be_bytes([dops[2], dops[3]]);
    head.extend_from_slice(&pre.to_le_bytes());
    let rate = u32::from_be_bytes([dops[4], dops[5], dops[6], dops[7]]);
    head.extend_from_slice(&rate.to_le_bytes());
    let gain = i16::from_be_bytes([dops[8], dops[9]]);
    head.extend_from_slice(&gain.to_le_bytes());
    head.extend_from_slice(&dops[10..]);
    head
}

pub fn head_to_dops(head: &[u8]) -> Vec<u8> {
    let rest = head.strip_prefix(b"OpusHead").unwrap_or(head);
    if rest.len() < 11 {
        return rest.to_vec();
    }
    let mut dops = Vec::with_capacity(rest.len());
    dops.push(0);
    dops.push(rest[1]);
    let pre = u16::from_le_bytes([rest[2], rest[3]]);
    dops.extend_from_slice(&pre.to_be_bytes());
    let rate = u32::from_le_bytes([rest[4], rest[5], rest[6], rest[7]]);
    dops.extend_from_slice(&rate.to_be_bytes());
    let gain = i16::from_le_bytes([rest[8], rest[9]]);
    dops.extend_from_slice(&gain.to_be_bytes());
    dops.extend_from_slice(&rest[10..]);
    dops
}

fn table_fits(start: usize, len: usize, end: usize) -> Result<()> {
    let last = start
        .checked_add(len)
        .ok_or_else(|| corrupt("SAMPLE-TABLE", "a sample table size overflows"))?;
    if last > end {
        Err(corrupt(
            "SAMPLE-TABLE",
            "a sample table extends past its box",
        ))
    } else {
        Ok(())
    }
}

fn parse_pairs(file: &[u8], b: &BoxRef, fields: usize) -> Result<Vec<(u32, u32)>> {
    let count = be_u32(file, b.payload_start + 4)? as usize;
    let bytes = count
        .checked_mul(fields.saturating_mul(4))
        .ok_or_else(|| corrupt("SAMPLE-TABLE", "the time-to-sample table is too large"))?;
    let table = b.payload_start + 8;
    table_fits(table, bytes, b.payload_end)?;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let at = table + i * fields * 4;
        out.push((be_u32(file, at)?, be_u32(file, at + 4)?));
    }
    Ok(out)
}

fn parse_stsc(file: &[u8], b: &BoxRef) -> Result<Vec<(u32, u32)>> {
    let count = be_u32(file, b.payload_start + 4)? as usize;
    let bytes = count
        .checked_mul(12)
        .ok_or_else(|| corrupt("SAMPLE-TABLE", "the sample-to-chunk table is too large"))?;
    let table = b.payload_start + 8;
    table_fits(table, bytes, b.payload_end)?;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let at = table + i * 12;
        out.push((be_u32(file, at)?, be_u32(file, at + 4)?));
    }
    Ok(out)
}

fn parse_stsz(file: &[u8], b: &BoxRef, tables: &mut Tables) -> Result<()> {
    tables.const_size = be_u32(file, b.payload_start + 4)?;
    tables.count = be_u32(file, b.payload_start + 8)?;
    if tables.const_size == 0 {
        let count = tables.count as usize;
        let bytes = count
            .checked_mul(4)
            .ok_or_else(|| corrupt("SAMPLE-TABLE", "the sample-size table is too large"))?;
        let table = b.payload_start + 12;
        table_fits(table, bytes, b.payload_end)?;
        tables.sizes = Vec::with_capacity(count);
        for i in 0..count {
            tables.sizes.push(be_u32(file, table + i * 4)?);
        }
    }
    Ok(())
}

fn parse_offsets(file: &[u8], b: &BoxRef, wide: bool) -> Result<Vec<u64>> {
    let count = be_u32(file, b.payload_start + 4)? as usize;
    let width = if wide { 8 } else { 4 };
    let bytes = count
        .checked_mul(width)
        .ok_or_else(|| corrupt("SAMPLE-TABLE", "the chunk-offset table is too large"))?;
    let table = b.payload_start + 8;
    table_fits(table, bytes, b.payload_end)?;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let at = table + i * width;
        let off = if wide {
            be_u64(file, at)?
        } else {
            u64::from(be_u32(file, at)?)
        };
        out.push(off);
    }
    Ok(out)
}

fn parse_sync(file: &[u8], b: &BoxRef) -> Result<Vec<u32>> {
    let count = be_u32(file, b.payload_start + 4)? as usize;
    let bytes = count
        .checked_mul(4)
        .ok_or_else(|| corrupt("SAMPLE-TABLE", "the sync-sample table is too large"))?;
    let table = b.payload_start + 8;
    table_fits(table, bytes, b.payload_end)?;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        out.push(be_u32(file, table + i * 4)?);
    }
    out.sort_unstable();
    Ok(out)
}

fn budget(ctx: &Ctx, count: u64, payload: u64) -> Result<()> {
    let overhead = count.saturating_mul(64).saturating_add(payload);
    if overhead > ctx.limits.max_decompressed_bytes {
        return Err(OxiError::limit(
            "decompressed",
            format!(
                "sample table is {overhead} bytes; the limit is {}",
                ctx.limits.max_decompressed_bytes
            ),
        ));
    }
    Ok(())
}

fn samples_per_chunk(stsc: &[(u32, u32)], chunk: u32) -> Result<u32> {
    let mut found = None;
    for (first, n) in stsc {
        if *first <= chunk {
            found = Some(*n);
        } else {
            break;
        }
    }
    found.ok_or_else(|| {
        corrupt(
            "SAMPLE-TABLE",
            format!("chunk {chunk} is missing from stsc"),
        )
    })
}

fn materialize(
    ctx: &Ctx,
    file: &[u8],
    load: Load,
    tables: &Tables,
    track: &mut Track,
) -> Result<()> {
    let count = tables.count;
    if count == 0 {
        track.sample_count = 0;
        return Ok(());
    }
    let mut described = 0u64;
    let chunks = tables.offsets.len() as u32;
    for (i, (first, spc)) in tables.stsc.iter().enumerate() {
        let next = tables
            .stsc
            .get(i + 1)
            .map(|(n, _)| *n)
            .unwrap_or(chunks.saturating_add(1));
        if *first == 0 || next < *first {
            return Err(corrupt("SAMPLE-TABLE", "stsc chunk ranges are not ordered"));
        }
        let span = u64::from(next - first);
        described = described.saturating_add(span.saturating_mul(u64::from(*spc)));
    }
    if tables.stsc.is_empty() || described != u64::from(count) {
        return Err(corrupt(
            "SAMPLE-TABLE",
            "the sample-to-chunk table does not match the sample count",
        ));
    }
    let mut payload = 0u64;
    let mut cursor_check = 0u32;
    for (ci, &off) in tables.offsets.iter().enumerate() {
        let spc = samples_per_chunk(&tables.stsc, (ci as u32) + 1)?;
        let mut cursor = off;
        for _ in 0..spc {
            if cursor_check >= count {
                break;
            }
            let size = sample_size(tables, cursor_check)?;
            let end = cursor.checked_add(u64::from(size)).ok_or_else(|| {
                corrupt("SAMPLE-RANGE", "a sample offset overflows").at_offset(cursor)
            })?;
            if end > file.len() as u64 {
                return Err(corrupt(
                    "SAMPLE-RANGE",
                    format!("sample {cursor_check} points outside the file"),
                )
                .at_offset(cursor));
            }
            payload = payload.saturating_add(u64::from(size));
            cursor = end;
            cursor_check = cursor_check.saturating_add(1);
        }
    }
    if cursor_check != count {
        return Err(corrupt(
            "SAMPLE-TABLE",
            "the chunk offsets do not cover every sample",
        ));
    }
    budget(ctx, u64::from(count), payload)?;
    track.sample_count = count;
    track.default_duration = tables.stts.first().map(|(_, d)| *d).unwrap_or(0);
    if load == Load::Header {
        track.duration_ticks = duration_of(&tables.stts, count)?;
        return Ok(());
    }
    let mut samples = Vec::with_capacity(count as usize);
    let mut index = 0u32;
    let mut run = 0usize;
    let mut left = tables.stts.first().map(|(n, _)| *n).unwrap_or(0);
    let mut dts = 0u64;
    // Composition offsets: a sample past the end of `ctts` gets 0.
    let mut cto_runs = tables.ctts.iter();
    let mut cto_left = 0u32;
    let mut cto_value = 0i32;
    for (ci, &off) in tables.offsets.iter().enumerate() {
        let spc = samples_per_chunk(&tables.stsc, (ci as u32) + 1)?;
        let mut cursor = off;
        for _ in 0..spc {
            if index >= count {
                break;
            }
            if index.is_multiple_of(32) {
                ctx.check_cancelled()?;
                ctx.progress(u64::from(index), u64::from(count), "frame");
            }
            while left == 0 {
                run += 1;
                left = tables
                    .stts
                    .get(run)
                    .map(|(n, _)| *n)
                    .ok_or_else(|| corrupt("SAMPLE-TABLE", "stts ran out of samples"))?;
            }
            let delta = tables.stts.get(run).map(|(_, d)| *d).unwrap_or(0);
            left -= 1;
            let size = sample_size(tables, index)?;
            let start = usize::try_from(cursor).unwrap_or(usize::MAX);
            let end = start.saturating_add(size as usize);
            let data = file
                .get(start..end)
                .ok_or_else(|| {
                    corrupt("SAMPLE-RANGE", "a sample points outside the file").at_offset(cursor)
                })?
                .to_vec();
            let key = match &tables.sync {
                None => true,
                Some(list) => list.binary_search(&(index + 1)).is_ok(),
            };
            while cto_left == 0 {
                match cto_runs.next() {
                    Some(&(n, v)) => {
                        cto_left = n;
                        cto_value = v as i32;
                    }
                    None => {
                        cto_left = u32::MAX;
                        cto_value = 0;
                    }
                }
            }
            cto_left -= 1;
            samples.push(Sample {
                data,
                duration: delta,
                pts: dts,
                cto: cto_value,
                keyframe: key,
            });
            dts = dts.saturating_add(u64::from(delta));
            cursor = cursor.saturating_add(u64::from(size));
            index += 1;
        }
    }
    track.duration_ticks = dts;
    track.samples = samples;
    ctx.progress(u64::from(count), u64::from(count), "frame");
    Ok(())
}

fn sample_size(tables: &Tables, index: u32) -> Result<u32> {
    if tables.const_size > 0 {
        Ok(tables.const_size)
    } else {
        tables
            .sizes
            .get(index as usize)
            .copied()
            .ok_or_else(|| corrupt("SAMPLE-TABLE", format!("sample {index} has no size")))
    }
}

fn duration_of(stts: &[(u32, u32)], count: u32) -> Result<u64> {
    let mut left = count;
    let mut total = 0u64;
    for (n, delta) in stts {
        let take = (*n).min(left);
        total = total.saturating_add(u64::from(take).saturating_mul(u64::from(*delta)));
        left -= take;
        if left == 0 {
            break;
        }
    }
    if left != 0 {
        return Err(corrupt("SAMPLE-TABLE", "stts does not cover every sample"));
    }
    Ok(total)
}

fn parse_udta(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    movie: &mut Movie,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        match &b.typ {
            b"meta" => {
                let child = b.payload_start.saturating_add(4);
                if child < b.payload_end {
                    parse_meta(ctx, file, child, b.payload_end, depth + 1, movie)?;
                }
            }
            b"chpl" => parse_chpl(file, &b, movie)?,
            [0xa9, b'x', b'y', b'z'] => {
                movie.gps = true;
                if let Ok(text) = std::str::from_utf8(payload(file, &b)?) {
                    movie
                        .tags
                        .push(("location".into(), text.trim_matches('\0').into()));
                }
            }
            _ => {}
        }
        at = b.end;
    }
    Ok(())
}

fn parse_meta(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    movie: &mut Movie,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        if &b.typ == b"ilst" {
            parse_ilst(ctx, file, b.payload_start, b.payload_end, depth + 1, movie)?;
        }
        at = b.end;
    }
    Ok(())
}

fn parse_ilst(
    ctx: &Ctx,
    file: &[u8],
    start: usize,
    end: usize,
    depth: u32,
    movie: &mut Movie,
) -> Result<()> {
    ctx.limits.check_depth(depth)?;
    let mut at = start;
    while at + 8 <= end {
        let Some(b) = read_box(file, at, end)? else {
            break;
        };
        if &b.typ == b"covr" {
            if let Some(data) = first_data(file, &b)? {
                movie.cover = Some(data);
            }
        } else if let Some(name) = tag_name(&b.typ)
            && let Some(data) = first_data(file, &b)?
        {
            if name == "location" {
                movie.gps = true;
            }
            if let Ok(text) = String::from_utf8(data) {
                movie.tags.push((name.into(), text));
            }
        }
        at = b.end;
    }
    Ok(())
}

fn first_data(file: &[u8], parent: &BoxRef) -> Result<Option<Vec<u8>>> {
    let mut at = parent.payload_start;
    while at + 8 <= parent.payload_end {
        let Some(b) = read_box(file, at, parent.payload_end)? else {
            break;
        };
        if &b.typ == b"data" {
            let raw = payload(file, &b)?;
            let body = if raw.len() >= 8 { &raw[8..] } else { raw };
            return Ok(Some(body.to_vec()));
        }
        at = b.end;
    }
    Ok(None)
}

fn tag_name(typ: &[u8; 4]) -> Option<&'static str> {
    match typ {
        b"\xa9nam" | b"name" => Some("title"),
        b"\xa9ART" => Some("artist"),
        b"\xa9alb" => Some("album"),
        b"\xa9cmt" | b"desc" => Some("comment"),
        b"\xa9day" => Some("date"),
        [0xa9, b'x', b'y', b'z'] => Some("location"),
        _ => None,
    }
}

/// Tag names the MP4 muxer has an iTunes atom for.
pub fn known_tag(name: &str) -> bool {
    tag_fourcc(name) != *b"----"
}

fn tag_fourcc(name: &str) -> [u8; 4] {
    match name {
        "title" => *b"\xa9nam",
        "artist" => *b"\xa9ART",
        "album" => *b"\xa9alb",
        "comment" => *b"\xa9cmt",
        "date" => *b"\xa9day",
        "location" => [0xa9, b'x', b'y', b'z'],
        _ => *b"----",
    }
}

fn parse_chpl(file: &[u8], b: &BoxRef, movie: &mut Movie) -> Result<()> {
    let p = payload(file, b)?;
    if p.len() < 4 {
        movie.chapters.push("chapter".into());
        return Ok(());
    }
    let count = be_u32(p, 0)? as usize;
    let mut at = 4usize;
    for _ in 0..count {
        if at + 2 > p.len() {
            break;
        }
        let len = usize::from(be_u16(p, at)?);
        at += 2;
        let end = at.saturating_add(len).min(p.len());
        if let Ok(text) = std::str::from_utf8(&p[at..end]) {
            movie.chapters.push(text.to_string());
        }
        at = end;
    }
    if movie.chapters.is_empty() {
        movie.chapters.push("chapter".into());
    }
    Ok(())
}

fn mp4_time(ctx: &Ctx) -> u32 {
    let unix = u64::try_from(ctx.now_epoch).unwrap_or(0);
    let mp4 = unix.saturating_add(2_082_844_800);
    u32::try_from(mp4).unwrap_or(u32::MAX)
}

fn fourcc_of(codec: Codec) -> [u8; 4] {
    match codec {
        Codec::Av1 => *b"av01",
        Codec::H264 => *b"avc1",
        Codec::Hevc => *b"hvc1",
        Codec::Vp8 => *b"vp08",
        Codec::Vp9 => *b"vp09",
        Codec::Aac => *b"mp4a",
        Codec::Opus => *b"Opus",
        Codec::Vorbis | Codec::Other => *b"mp4a",
    }
}

pub fn write(ctx: &Ctx, movie: &Movie) -> Result<Vec<u8>> {
    ctx.check_cancelled()?;
    let mut w = W::new();
    write_ftyp(&mut w, movie.container)?;
    let mdat_size_at = w.data.len();
    w.u32(0);
    w.fourcc(b"mdat");
    let data_at = w.data.len();
    let mut layouts = Vec::new();
    for track in &movie.tracks {
        if !writable(track) {
            continue;
        }
        let mut offsets = Vec::with_capacity(track.samples.len());
        for sample in &track.samples {
            offsets.push(w.data.len());
            w.bytes(&sample.data);
        }
        layouts.push(offsets);
    }
    let mdat_size = u32::try_from(w.data.len() - mdat_size_at)
        .map_err(|_| corrupt("BOX-SIZE", "the media data exceeds 4 GiB"))?;
    if let Some(slot) = w.data.get_mut(mdat_size_at..mdat_size_at + 4) {
        slot.copy_from_slice(&mdat_size.to_be_bytes());
    }
    let _ = data_at;
    w.with_box(b"moov", |w| write_moov(ctx, w, movie, &layouts))?;
    Ok(w.data)
}

/// Tracks the muxer can describe: audio or video with a codec it has a
/// sample entry for. Metadata, timecode, text and unknown codecs are skipped
/// rather than written under a wrong fourcc.
fn writable(track: &Track) -> bool {
    track.kind != TrackKind::Other && track.codec != Codec::Other
}

fn write_ftyp(w: &mut W, container: Container) -> Result<()> {
    w.with_box(b"ftyp", |w| {
        let (major, compat): (&[u8; 4], &[&[u8; 4]]) = match container {
            Container::Mov => (b"qt  ", &[b"qt  "]),
            Container::M4a => (b"M4A ", &[b"M4A ", b"mp42", b"isom"]),
            _ => (b"isom", &[b"isom", b"iso2", b"mp41", b"av01"]),
        };
        w.fourcc(major);
        w.u32(0);
        for brand in compat {
            w.fourcc(brand);
        }
        Ok(())
    })
}

fn write_moov(ctx: &Ctx, w: &mut W, movie: &Movie, layouts: &[Vec<usize>]) -> Result<()> {
    let created = mp4_time(ctx);
    let timescale = 1000u32;
    let duration_ms = movie
        .tracks
        .iter()
        .map(|t| crate::util::ticks_to_ms(track_ticks(t), t.timescale))
        .max()
        .unwrap_or(0);
    full(w, b"mvhd", 0, 0, |w| {
        w.u32(created);
        w.u32(created);
        w.u32(timescale);
        w.u32(u32::try_from(duration_ms).unwrap_or(u32::MAX));
        w.u32(0x0001_0000);
        w.u16(0x0100);
        w.zeros(10);
        write_matrix(w);
        w.zeros(24);
        w.u32(
            u32::try_from(movie.tracks.len())
                .unwrap_or(1)
                .saturating_add(1),
        );
        Ok(())
    })?;
    let mut layout_i = 0usize;
    for track in &movie.tracks {
        if !writable(track) {
            continue;
        }
        let offsets = layouts.get(layout_i).cloned().unwrap_or_default();
        layout_i += 1;
        w.with_box(b"trak", |w| write_trak(w, track, created, &offsets))?;
    }
    if !ctx.strip_metadata
        && (movie.gps
            || !movie.tags.is_empty()
            || !movie.chapters.is_empty()
            || movie.cover.is_some())
    {
        write_udta(w, movie)?;
    }
    Ok(())
}

fn track_ticks(track: &Track) -> u64 {
    if track.samples.is_empty() {
        track.duration_ticks
    } else {
        track.samples.iter().map(|s| u64::from(s.duration)).sum()
    }
}

fn write_matrix(w: &mut W) {
    for v in [0x0001_0000u32, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000] {
        w.u32(v);
    }
}

fn full(
    w: &mut W,
    typ: &[u8; 4],
    version: u8,
    flags: u32,
    body: impl FnOnce(&mut W) -> Result<()>,
) -> Result<()> {
    w.with_box(typ, |w| {
        w.u32((u32::from(version) << 24) | (flags & 0x00FF_FFFF));
        body(w)
    })
}

fn write_trak(w: &mut W, track: &Track, created: u32, offsets: &[usize]) -> Result<()> {
    let ticks = track_ticks(track);
    let ticks32 = u32::try_from(ticks).unwrap_or(u32::MAX);
    full(w, b"tkhd", 0, 7, |w| {
        w.u32(created);
        w.u32(created);
        w.u32(track.id.max(1));
        w.u32(0);
        w.u32(ticks32);
        w.zeros(8);
        w.u16(0);
        w.u16(0);
        w.u16(if track.kind == TrackKind::Audio {
            0x0100
        } else {
            0
        });
        w.u16(0);
        for v in matrix_for(track.rotation) {
            w.u32(v);
        }
        w.u32(track.width << 16);
        w.u32(track.height << 16);
        Ok(())
    })?;
    if track.delay > 0 {
        // One edit: start presenting at `delay`, as FFmpeg writes for
        // B-frame video. The segment duration is in the movie timescale (ms).
        let media = u32::try_from(track.delay).map_err(|_| {
            corrupt(
                "SAMPLE-TABLE",
                "the presentation delay does not fit an edit list",
            )
        })?;
        // Video: the whole track, as FFmpeg writes it for B-frames. Audio:
        // what is left once the priming is skipped.
        let shown_ticks = if track.kind == TrackKind::Audio {
            ticks.saturating_sub(track.delay)
        } else {
            ticks
        };
        let shown = crate::util::ticks_to_ms(shown_ticks, track.timescale);
        w.with_box(b"edts", |w| {
            full(w, b"elst", 0, 0, |w| {
                w.u32(1);
                w.u32(u32::try_from(shown).unwrap_or(u32::MAX));
                w.u32(media);
                w.u32(0x0001_0000);
                Ok(())
            })
        })?;
    }
    w.with_box(b"mdia", |w| {
        full(w, b"mdhd", 0, 0, |w| {
            w.u32(created);
            w.u32(created);
            w.u32(track.timescale.max(1));
            w.u32(ticks32);
            w.u16(pack_language(track.language));
            w.u16(0);
            Ok(())
        })?;
        let (handler, name) = if track.kind == TrackKind::Audio {
            (b"soun", "SoundHandler")
        } else {
            (b"vide", "VideoHandler")
        };
        full(w, b"hdlr", 0, 0, |w| {
            w.u32(0);
            w.fourcc(handler);
            w.zeros(12);
            w.bytes(name.as_bytes());
            w.u8(0);
            Ok(())
        })?;
        w.with_box(b"minf", |w| {
            if track.kind == TrackKind::Audio {
                full(w, b"smhd", 0, 0, |w| {
                    w.u16(0);
                    w.u16(0);
                    Ok(())
                })?;
            } else {
                full(w, b"vmhd", 0, 1, |w| {
                    w.u16(0);
                    w.u16(0);
                    w.u16(0);
                    w.u16(0);
                    Ok(())
                })?;
            }
            write_dinf(w)?;
            write_stbl(w, track, offsets)
        })
    })
}

fn write_dinf(w: &mut W) -> Result<()> {
    w.with_box(b"dinf", |w| {
        full(w, b"dref", 0, 0, |w| {
            w.u32(1);
            full(w, b"url ", 0, 1, |_| Ok(()))
        })
    })
}

fn write_stbl(w: &mut W, track: &Track, offsets: &[usize]) -> Result<()> {
    w.with_box(b"stbl", |w| {
        full(w, b"stsd", 0, 0, |w| {
            w.u32(1);
            write_sample_entry(w, track)
        })?;
        write_stts(w, track)?;
        write_ctts(w, track)?;
        full(w, b"stsc", 0, 0, |w| {
            w.u32(if track.samples.is_empty() { 0 } else { 1 });
            if !track.samples.is_empty() {
                // One sample per chunk; `stco` stores one offset per sample.
                w.u32(1);
                w.u32(1);
                w.u32(1);
            }
            Ok(())
        })?;
        full(w, b"stsz", 0, 0, |w| {
            w.u32(0);
            w.u32(u32::try_from(track.samples.len()).unwrap_or(u32::MAX));
            for sample in &track.samples {
                w.u32(u32::try_from(sample.data.len()).unwrap_or(u32::MAX));
            }
            Ok(())
        })?;
        full(w, b"stco", 0, 0, |w| {
            w.u32(u32::try_from(offsets.len()).unwrap_or(u32::MAX));
            for off in offsets {
                w.u32(u32::try_from(*off).unwrap_or(u32::MAX));
            }
            Ok(())
        })?;
        full(w, b"stss", 0, 0, |w| {
            let keys: Vec<u32> = track
                .samples
                .iter()
                .enumerate()
                .filter(|(_, s)| s.keyframe)
                .map(|(i, _)| u32::try_from(i + 1).unwrap_or(u32::MAX))
                .collect();
            w.u32(u32::try_from(keys.len()).unwrap_or(u32::MAX));
            for k in keys {
                w.u32(k);
            }
            Ok(())
        })
    })
}

fn write_sample_entry(w: &mut W, track: &Track) -> Result<()> {
    let typ = fourcc_of(track.codec);
    w.with_box(&typ, |w| {
        w.zeros(6);
        w.u16(1);
        if track.kind == TrackKind::Audio {
            w.u16(0);
            w.u16(0);
            w.u32(0);
            w.u16(track.channels.max(1));
            w.u16(16);
            w.u16(0);
            w.u16(0);
            // 16.16 fixed point; rates above 65535 Hz do not fit and read as 0.
            let rate = track.sample_rate.max(1);
            w.u32(if rate <= 0xFFFF { rate << 16 } else { 0 });
            write_audio_config(w, track)?;
        } else {
            w.u16(0);
            w.u16(0);
            w.zeros(12);
            w.u16(u16::try_from(track.width).unwrap_or(u16::MAX));
            w.u16(u16::try_from(track.height).unwrap_or(u16::MAX));
            w.u32(0x0048_0000);
            w.u32(0x0048_0000);
            w.u32(0);
            w.u16(1);
            w.zeros(32);
            w.u16(0x0018);
            w.u16(0xFFFF);
            write_video_config(w, track)?;
        }
        Ok(())
    })
}

fn write_video_config(w: &mut W, track: &Track) -> Result<()> {
    let typ = match track.codec {
        Codec::Av1 => *b"av1C",
        Codec::H264 => *b"avcC",
        Codec::Hevc => *b"hvcC",
        Codec::Vp9 => *b"vpcC",
        _ => return Ok(()),
    };
    if track.config.is_empty() && track.codec != Codec::Vp8 {
        return Ok(());
    }
    if track.codec == Codec::Vp8 {
        return Ok(());
    }
    w.with_box(&typ, |w| {
        w.bytes(&track.config);
        Ok(())
    })
}

fn write_audio_config(w: &mut W, track: &Track) -> Result<()> {
    match track.codec {
        Codec::Opus => {
            let dops = head_to_dops(&track.config);
            w.with_box(b"dOps", |w| {
                w.bytes(&dops);
                Ok(())
            })?;
        }
        Codec::Aac if !track.config.is_empty() => {
            w.with_box(b"esds", |w| {
                w.bytes(&track.config);
                Ok(())
            })?;
        }
        _ => {}
    }
    Ok(())
}

fn write_stts(w: &mut W, track: &Track) -> Result<()> {
    let mut runs: Vec<(u32, u32)> = Vec::new();
    for sample in &track.samples {
        if let Some(last) = runs.last_mut()
            && last.1 == sample.duration
        {
            last.0 = last.0.saturating_add(1);
        } else {
            runs.push((1, sample.duration));
        }
    }
    full(w, b"stts", 0, 0, |w| {
        w.u32(u32::try_from(runs.len()).unwrap_or(u32::MAX));
        for (n, delta) in runs {
            w.u32(n);
            w.u32(delta);
        }
        Ok(())
    })
}

/// Composition offsets, only when some sample has one (B-frames).
fn write_ctts(w: &mut W, track: &Track) -> Result<()> {
    if track.samples.iter().all(|s| s.cto == 0) {
        return Ok(());
    }
    let mut runs: Vec<(u32, i32)> = Vec::new();
    for sample in &track.samples {
        if let Some(last) = runs.last_mut()
            && last.1 == sample.cto
        {
            last.0 = last.0.saturating_add(1);
        } else {
            runs.push((1, sample.cto));
        }
    }
    let version = u8::from(runs.iter().any(|(_, v)| *v < 0));
    full(w, b"ctts", version, 0, |w| {
        w.u32(u32::try_from(runs.len()).unwrap_or(u32::MAX));
        for (n, offset) in runs {
            w.u32(n);
            w.u32(offset as u32);
        }
        Ok(())
    })
}

fn write_udta(w: &mut W, movie: &Movie) -> Result<()> {
    w.with_box(b"udta", |w| {
        if !movie.chapters.is_empty() {
            w.with_box(b"chpl", |w| {
                w.u32(u32::try_from(movie.chapters.len()).unwrap_or(0));
                for chapter in &movie.chapters {
                    let bytes = chapter.as_bytes();
                    let len = u16::try_from(bytes.len()).unwrap_or(u16::MAX);
                    w.u16(len);
                    w.bytes(&bytes[..usize::from(len)]);
                }
                Ok(())
            })?;
        }
        w.with_box(b"meta", |w| {
            w.u32(0);
            full(w, b"hdlr", 0, 0, |w| {
                w.u32(0);
                w.fourcc(b"mdir");
                w.fourcc(b"appl");
                w.zeros(8);
                w.u8(0);
                Ok(())
            })?;
            w.with_box(b"ilst", |w| {
                for (name, value) in &movie.tags {
                    write_ilst_text(w, &tag_fourcc(name), value.as_bytes())?;
                }
                if movie.gps && !movie.tags.iter().any(|(k, _)| k == "location") {
                    write_ilst_text(w, &[0xa9, b'x', b'y', b'z'], b"+00.0000+000.0000/")?;
                }
                if let Some(cover) = &movie.cover {
                    w.with_box(b"covr", |w| write_data(w, 0, cover))
                } else {
                    Ok(())
                }
            })
        })
    })
}

fn write_ilst_text(w: &mut W, typ: &[u8; 4], text: &[u8]) -> Result<()> {
    w.with_box(typ, |w| write_data(w, 1, text))
}

fn write_data(w: &mut W, kind: u32, bytes: &[u8]) -> Result<()> {
    w.with_box(b"data", |w| {
        w.u32(kind);
        w.u32(0);
        w.bytes(bytes);
        Ok(())
    })
}
