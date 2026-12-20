//! Container inspection: formats that share an outer container are told apart
//! by looking inside it, reading only headers and directories.

use crate::Hit;
use crate::read::{at, byte, find, slice, u16le, u32be, u32le, u64le};
use oxi_core::format::{self, FormatId};

/// Most central-directory entries read while detecting.
const MAX_ZIP_ENTRIES: usize = 50_000;

#[derive(Debug, Default)]
struct ZipFacts {
    content_types: bool,
    word: bool,
    xl: bool,
    ppt: bool,
    epub_container: bool,
    odf_manifest: bool,
    mimetype: Option<String>,
    entries: usize,
}

impl ZipFacts {
    fn note(&mut self, name: &[u8]) {
        self.entries += 1;
        match name {
            b"[Content_Types].xml" => self.content_types = true,
            b"META-INF/container.xml" => self.epub_container = true,
            b"META-INF/manifest.xml" => self.odf_manifest = true,
            n if n.starts_with(b"word/") => self.word = true,
            n if n.starts_with(b"xl/") => self.xl = true,
            n if n.starts_with(b"ppt/") => self.ppt = true,
            _ => {}
        }
    }

    fn verdict(&self, conclusive: bool) -> Hit {
        if let Some(mime) = &self.mimetype {
            let m = mime.trim();
            let odf = |kind: &str| {
                m == format!("application/vnd.oasis.opendocument.{kind}")
                    || m == format!("application/vnd.oasis.opendocument.{kind}-template")
            };
            if m == "application/epub+zip" {
                return Hit::new(format::EPUB, 1.0);
            }
            if odf("text") {
                return Hit::new(format::ODT, 1.0);
            }
            if odf("spreadsheet") {
                return Hit::new(format::ODS, 1.0);
            }
            if odf("presentation") {
                return Hit::new(format::ODP, 1.0);
            }
        }
        if self.content_types {
            // Prefer the part named by the main document folder.
            if self.word {
                return Hit::new(format::DOCX, 0.95);
            }
            if self.xl {
                return Hit::new(format::XLSX, 0.95);
            }
            if self.ppt {
                return Hit::new(format::PPTX, 0.95);
            }
        }
        if self.epub_container && self.mimetype.is_none() {
            return Hit::new(format::EPUB, 0.7);
        }
        if conclusive && !(self.content_types || self.odf_manifest) {
            Hit::new(format::ZIP, 0.95)
        } else {
            Hit::weak(format::ZIP, 0.7)
        }
    }
}

/// Inspect a ZIP: central directory first, local headers when the directory is
/// missing (a truncated file). Reads names and at most 128 bytes of a stored
/// `mimetype` entry; never decompresses.
pub fn zip(data: &[u8]) -> Hit {
    let mut facts = ZipFacts::default();
    if let Some(eocd) = find_eocd(data)
        && read_central(data, eocd, &mut facts)
    {
        return facts.verdict(true);
    }
    facts = ZipFacts::default();
    read_locals(data, &mut facts);
    facts.verdict(false)
}

fn find_eocd(data: &[u8]) -> Option<usize> {
    let last = data.len().checked_sub(22)?;
    let first = last.saturating_sub(65_535);
    (first..=last).rev().find(|&i| at(data, i, b"PK\x05\x06"))
}

fn read_central(data: &[u8], eocd: usize, facts: &mut ZipFacts) -> bool {
    let (Some(count), Some(cd_size), Some(cd_off)) = (
        u16le(data, eocd + 10),
        u32le(data, eocd + 12),
        u32le(data, eocd + 16),
    ) else {
        return false;
    };
    let mut count = u64::from(count);
    let mut cd_off = u64::from(cd_off);
    let cd_size = u64::from(cd_size);
    // ZIP64: the real values live in the ZIP64 end record.
    if (count == 0xFFFF || cd_off == 0xFFFF_FFFF)
        && let Some(loc) = eocd.checked_sub(20)
        && at(data, loc, b"PK\x06\x07")
        && let Some(z64) = u64le(data, loc + 8).and_then(|o| usize::try_from(o).ok())
        && at(data, z64, b"PK\x06\x06")
    {
        count = u64le(data, z64 + 32).unwrap_or(count);
        cd_off = u64le(data, z64 + 48).unwrap_or(cd_off);
    }
    let mut pos = usize::try_from(cd_off).unwrap_or(usize::MAX);
    if !at(data, pos, b"PK\x01\x02") {
        // Data prepended to the archive (self-extractors) shifts every offset.
        match (eocd as u64)
            .checked_sub(cd_size)
            .and_then(|p| usize::try_from(p).ok())
        {
            Some(p) if at(data, p, b"PK\x01\x02") => pos = p,
            _ => return count == 0,
        }
    }
    let shift = pos as i128 - i128::from(cd_off);
    let limit = usize::try_from(count)
        .unwrap_or(usize::MAX)
        .min(MAX_ZIP_ENTRIES);
    for _ in 0..limit {
        if !at(data, pos, b"PK\x01\x02") {
            break;
        }
        let (Some(method), Some(csize), Some(nlen), Some(elen), Some(clen), Some(local)) = (
            u16le(data, pos + 10),
            u32le(data, pos + 20),
            u16le(data, pos + 28),
            u16le(data, pos + 30),
            u16le(data, pos + 32),
            u32le(data, pos + 42),
        ) else {
            break;
        };
        let Some(name) = slice(data, pos + 46, usize::from(nlen)) else {
            break;
        };
        facts.note(name);
        if name == b"mimetype" && method == 0 {
            let local = i128::from(local) + shift;
            if let Ok(local) = usize::try_from(local) {
                facts.mimetype = stored_content(data, local, csize);
            }
        }
        pos = pos.saturating_add(46 + usize::from(nlen) + usize::from(elen) + usize::from(clen));
    }
    facts.entries > 0 || count == 0
}

fn stored_content(data: &[u8], local: usize, size: u32) -> Option<String> {
    if !at(data, local, b"PK\x03\x04") || size > 128 {
        return None;
    }
    let nlen = usize::from(u16le(data, local + 26)?);
    let elen = usize::from(u16le(data, local + 28)?);
    let start = local
        .checked_add(30)?
        .checked_add(nlen)?
        .checked_add(elen)?;
    let body = slice(data, start, size as usize)?;
    std::str::from_utf8(body).ok().map(str::to_string)
}

fn read_locals(data: &[u8], facts: &mut ZipFacts) {
    let mut pos = 0usize;
    for _ in 0..MAX_ZIP_ENTRIES {
        if !at(data, pos, b"PK\x03\x04") {
            return;
        }
        let (Some(flags), Some(method), Some(csize), Some(nlen), Some(elen)) = (
            u16le(data, pos + 6),
            u16le(data, pos + 8),
            u32le(data, pos + 18),
            u16le(data, pos + 26),
            u16le(data, pos + 28),
        ) else {
            return;
        };
        let Some(name) = slice(data, pos + 30, usize::from(nlen)) else {
            return;
        };
        facts.note(name);
        if name == b"mimetype" && method == 0 {
            facts.mimetype = stored_content(data, pos, csize);
        }
        if flags & 0x0008 != 0 {
            // Sizes follow the data in a descriptor; the next header cannot be located.
            return;
        }
        pos = pos
            .saturating_add(30 + usize::from(nlen) + usize::from(elen))
            .saturating_add(csize as usize);
    }
}

/// ISO base media file format (`ftyp` box): MP4, MOV, M4A, HEIC, AVIF.
pub fn bmff(data: &[u8]) -> Option<Hit> {
    let size = u32be(data, 0)? as usize;
    let major = slice(data, 8, 4)?;
    let end = size.clamp(16, 256).min(data.len());
    let mut brands: Vec<&[u8]> = vec![major];
    let mut off = 16;
    while off + 4 <= end {
        if let Some(b) = slice(data, off, 4) {
            brands.push(b);
        }
        off += 4;
    }
    let has = |set: &[&[u8]]| brands.iter().any(|b| set.contains(b));
    let classify = |b: &[u8]| -> Option<(FormatId, f32)> {
        Some(match b {
            b"avif" | b"avis" => (format::AVIF, 1.0),
            b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx" => (format::HEIC, 1.0),
            b"qt  " => (format::MOV, 1.0),
            b"M4A " | b"M4B " | b"M4P " | b"F4A " | b"F4B " => (format::M4A, 1.0),
            b"M4V " | b"M4VH" | b"M4VP" | b"f4v " => (format::MP4, 0.95),
            _ => return None,
        })
    };
    if let Some((f, c)) = classify(major) {
        return Some(Hit::new(f, c));
    }
    if major == b"mif1" || major == b"msf1" {
        // Generic HEIF: the compatible brands say which codec.
        if has(&[b"avif", b"avis"]) {
            return Some(Hit::new(format::AVIF, 0.95));
        }
        return Some(Hit::weak(format::HEIC, 0.8));
    }
    for b in brands.iter().skip(1) {
        if let Some((f, c)) = classify(b) {
            return Some(Hit::new(f, c * 0.9));
        }
    }
    if has(&[
        b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"dash",
        b"mmp4", b"3gp4", b"3gp5", b"3gp6", b"3g2a", b"MSNV",
    ]) {
        return Some(Hit::weak(format::MP4, 0.85));
    }
    None
}

/// QuickTime files from before `ftyp` existed start with a `moov`, `mdat`, `wide`
/// or `free` atom.
pub fn legacy_quicktime(data: &[u8]) -> Option<Hit> {
    let size = u32be(data, 0)?;
    let kind = slice(data, 4, 4)?;
    let known = matches!(
        kind,
        b"moov" | b"mdat" | b"wide" | b"free" | b"skip" | b"pnot"
    );
    // A plausible atom size: at least the header, or 1 for a 64-bit size.
    (known && (size == 1 || size >= 8)).then(|| Hit::new(format::MOV, 0.5))
}

/// RIFF forms: WAVE and WEBP.
pub fn riff(data: &[u8]) -> Option<Hit> {
    let form = slice(data, 8, 4)?;
    match form {
        b"WAVE" => Some(Hit::new(format::WAV, 1.0)),
        b"WEBP" if at(data, 0, b"RIFF") => Some(Hit::new(format::WEBP, 1.0)),
        _ => None,
    }
}

/// Read an EBML variable-length integer. With `keep_marker` the length marker
/// bit stays in (element ids); without it the value is returned (sizes).
fn vint(data: &[u8], pos: usize, keep_marker: bool) -> Option<(u64, usize)> {
    let first = byte(data, pos)?;
    let len = first.leading_zeros() as usize + 1;
    if len > 8 {
        return None;
    }
    let mut value = if keep_marker {
        u64::from(first)
    } else {
        u64::from(first) & (0xFFu64 >> len)
    };
    for i in 1..len {
        value = (value << 8) | u64::from(byte(data, pos + i)?);
    }
    Some((value, len))
}

/// Matroska and WebM: the EBML header's DocType.
pub fn ebml(data: &[u8]) -> Hit {
    let parsed = (|| {
        let (_, idlen) = vint(data, 0, true)?;
        let (size, slen) = vint(data, idlen, false)?;
        let start = idlen + slen;
        let end = start
            .saturating_add(usize::try_from(size).ok()?.min(4096))
            .min(data.len());
        let mut pos = start;
        while pos < end {
            let (id, il) = vint(data, pos, true)?;
            let (sz, sl) = vint(data, pos + il, false)?;
            let body = pos + il + sl;
            let sz = usize::try_from(sz).ok()?;
            if id == 0x4282 {
                let doc = slice(data, body, sz.min(32))?;
                let doc: Vec<u8> = doc.iter().copied().take_while(|b| *b != 0).collect();
                return Some(doc);
            }
            pos = body.checked_add(sz)?;
        }
        None
    })();
    match parsed.as_deref() {
        Some(b"webm") => Hit::new(format::WEBM, 1.0),
        Some(b"matroska") => Hit::new(format::MKV, 1.0),
        _ => {
            let head = data.get(..256).unwrap_or(data);
            if find(head, b"webm").is_some() {
                Hit::weak(format::WEBM, 0.7)
            } else {
                Hit::weak(format::MKV, 0.7)
            }
        }
    }
}

/// Ogg: Opus streams carry `OpusHead` in the first packet; everything else is
/// reported as Ogg.
pub fn ogg(data: &[u8]) -> Hit {
    let first_packet = byte(data, 26).map(|nsegs| 27 + usize::from(nsegs));
    match first_packet {
        Some(p) if at(data, p, b"OpusHead") => Hit::new(format::OPUS, 1.0),
        Some(p) if at(data, p, b"\x01vorbis") => Hit::new(format::OGG, 1.0),
        _ => Hit::new(format::OGG, 0.9),
    }
}

/// gzip: inflate at most the first 512 bytes to see whether a TAR is inside.
pub fn gzip(data: &[u8]) -> Hit {
    match gzip_head(data) {
        Some(head) if at(&head, 257, b"ustar") => Hit::new(format::TGZ, 0.95),
        Some(head) if tar_checksum_ok(&head) => Hit::new(format::TGZ, 0.8),
        _ => Hit::new(format::GZ, 0.95),
    }
}

fn gzip_head(data: &[u8]) -> Option<Vec<u8>> {
    use miniz_oxide::inflate::core::{DecompressorOxide, decompress, inflate_flags};
    let flags = byte(data, 3)?;
    let mut pos = 10usize;
    if flags & 0x04 != 0 {
        pos = pos.checked_add(2 + usize::from(u16le(data, pos)?))?;
    }
    for bit in [0x08u8, 0x10] {
        if flags & bit != 0 {
            let rest = data.get(pos..)?;
            pos = pos.checked_add(rest.iter().position(|b| *b == 0)? + 1)?;
        }
    }
    if flags & 0x02 != 0 {
        pos = pos.checked_add(2)?;
    }
    let input = data.get(pos..)?;
    let input = input.get(..64 * 1024).unwrap_or(input);
    let mut out = vec![0u8; 512];
    let mut d = Box::<DecompressorOxide>::default();
    let (_, _, n) = decompress(
        &mut d,
        input,
        &mut out,
        0,
        inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF
            | inflate_flags::TINFL_FLAG_HAS_MORE_INPUT,
    );
    out.truncate(n);
    Some(out)
}

/// Whether the first 512 bytes are a TAR header with a valid checksum (old v7
/// archives have no `ustar` magic).
pub fn tar_checksum_ok(data: &[u8]) -> bool {
    let Some(h) = data.get(..512) else {
        return false;
    };
    if h.first().is_none_or(|b| *b == 0) {
        return false;
    }
    let Some(field) = h.get(148..156) else {
        return false;
    };
    let text: String = field
        .iter()
        .map(|b| *b as char)
        .filter(|c| c.is_ascii_digit())
        .collect();
    if text.is_empty() || field.iter().any(|b| !matches!(b, b'0'..=b'7' | b' ' | 0)) {
        return false;
    }
    let Ok(stored) = u32::from_str_radix(&text, 8) else {
        return false;
    };
    let sum: u32 = h
        .iter()
        .enumerate()
        .map(|(i, b)| {
            if (148..156).contains(&i) {
                32
            } else {
                u32::from(*b)
            }
        })
        .sum();
    sum == stored
}

/// ID3-tagged audio: skip the tag and look at the first frame.
pub fn id3(data: &[u8]) -> Hit {
    let size = slice(data, 6, 4).map(|s| {
        s.iter()
            .fold(0usize, |acc, b| (acc << 7) | usize::from(b & 0x7F))
    });
    let footer = byte(data, 5).is_some_and(|f| f & 0x10 != 0);
    if let Some(size) = size {
        let frame = 10 + size + if footer { 10 } else { 0 };
        if is_adts(data, frame) {
            return Hit::new(format::AAC, 0.9);
        }
    }
    Hit::new(format::MP3, 0.9)
}

fn is_mp3_frame(data: &[u8], pos: usize) -> bool {
    let (Some(b0), Some(b1), Some(b2)) =
        (byte(data, pos), byte(data, pos + 1), byte(data, pos + 2))
    else {
        return false;
    };
    b0 == 0xFF
        && b1 & 0xE0 == 0xE0
        && (b1 >> 3) & 0x03 != 0x01
        && (b1 >> 1) & 0x03 != 0x00
        && b2 >> 4 != 0x0F
        && b2 >> 4 != 0x00
        && (b2 >> 2) & 0x03 != 0x03
}

fn is_adts(data: &[u8], pos: usize) -> bool {
    let (Some(b0), Some(b1), Some(b2)) =
        (byte(data, pos), byte(data, pos + 1), byte(data, pos + 2))
    else {
        return false;
    };
    b0 == 0xFF && b1 & 0xF6 == 0xF0 && (b2 >> 2) & 0x0F < 13
}

/// Raw MPEG audio without an ID3 tag: MP3 frame sync or AAC ADTS.
pub fn mpeg_audio(data: &[u8]) -> Option<Hit> {
    if is_adts(data, 0) {
        let len = match (byte(data, 3), byte(data, 4), byte(data, 5)) {
            (Some(a), Some(b), Some(c)) => {
                Some((usize::from(a & 0x03) << 11) | (usize::from(b) << 3) | usize::from(c >> 5))
            }
            _ => None,
        };
        let confirmed = len.is_some_and(|l| l > 7 && is_adts(data, l));
        return Some(Hit::new(format::AAC, if confirmed { 0.9 } else { 0.6 }));
    }
    if is_mp3_frame(data, 0) {
        return Some(Hit::new(format::MP3, 0.6));
    }
    None
}

/// OLE2 compound files (Excel, Word and PowerPoint 97–2003, and the encrypted
/// wrapper of password-protected Office 2007+ files): told apart by the names
/// of their directory entries. Directory sectors start at multiples of the
/// sector size after the 512-byte header, so every entry sits on a 128-byte
/// boundary; the scan reads only those slots and checks the stored name length.
pub fn ole2(data: &[u8]) -> Option<Hit> {
    // UTF-16LE name, its byte length with the terminator, and the verdict.
    const NAMES: &[(&str, FormatId)] = &[
        ("Workbook", crate::extra::XLS),
        ("Book", crate::extra::XLS),
        ("WordDocument", crate::extra::DOC),
        ("PowerPoint Document", crate::extra::PPT),
    ];
    let mut off = 512usize;
    while off.checked_add(128)? <= data.len() {
        let len = usize::from(u16le(data, off + 64)?);
        // Object type at +66: 1 storage, 2 stream, 5 root.
        if byte(data, off + 66) == Some(2) && (4..=64).contains(&len) {
            let name = slice(data, off, len.saturating_sub(2))?;
            for (want, format) in NAMES {
                if name.len() == want.len() * 2
                    && name
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .zip(want.bytes())
                        .all(|(c, b)| *c == [b, 0])
                {
                    return Some(Hit::new(*format, 0.95));
                }
            }
        }
        off += 128;
    }
    None
}
