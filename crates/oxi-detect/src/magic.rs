//! The signature table: magic bytes for every binary format in
//! [`oxi_core::format`], plus dispatch into [`container`](crate::container)
//! inspection for formats that share an outer container.
//!
//! Text formats (JSON, YAML, CSV, HTML, ...) have no magic and are left to
//! [`text`](crate::text), except RTF and armored age, which do.

use crate::Hit;
use crate::container;
use crate::read::{at, byte, find, u16be, u16le, u32le};
use oxi_core::format::{self, FormatId};

/// One fixed signature at a fixed offset.
#[derive(Debug, Clone, Copy)]
pub struct Signature {
    /// Byte offset of the signature.
    pub offset: usize,
    /// The bytes.
    pub bytes: &'static [u8],
    /// Format they identify.
    pub format: FormatId,
    /// Confidence when they match.
    pub confidence: f32,
}

const fn sig(offset: usize, bytes: &'static [u8], format: FormatId, confidence: f32) -> Signature {
    Signature {
        offset,
        bytes,
        format,
        confidence,
    }
}

/// Signatures that identify a format on their own. Formats needing a structural
/// check (BMP, ICO, TrueType, MP3, AAC, TAR) or container inspection are handled in
/// [`sniff_binary`].
pub static SIGNATURES: &[Signature] = &[
    sig(0, b"%PDF-", format::PDF, 1.0),
    sig(0, b"\x89PNG\r\n\x1a\n", format::PNG, 1.0),
    sig(0, b"\xFF\xD8\xFF", format::JPEG, 0.95),
    sig(0, b"GIF87a", format::GIF, 1.0),
    sig(0, b"GIF89a", format::GIF, 1.0),
    sig(0, b"II*\x00", format::TIFF, 0.9),
    sig(0, b"MM\x00*", format::TIFF, 0.9),
    sig(0, b"II+\x00", format::TIFF, 0.9),
    sig(0, b"MM\x00+", format::TIFF, 0.9),
    sig(0, b"qoif", format::QOI, 0.95),
    sig(0, b"{\\rtf", format::RTF, 1.0),
    sig(0, b"fLaC", format::FLAC, 1.0),
    sig(0, b"ADIF", format::AAC, 0.9),
    sig(0, b"\xFD7zXZ\x00", format::XZ, 1.0),
    sig(0, b"\x28\xB5\x2F\xFD", format::ZSTD, 0.95),
    sig(0, b"7z\xBC\xAF\x27\x1C", format::SEVENZ, 1.0),
    sig(0, b"Rar!\x1a\x07\x00", format::RAR, 1.0),
    sig(0, b"Rar!\x1a\x07\x01\x00", format::RAR, 1.0),
    sig(0, b"OTTO", format::OTF, 0.95),
    sig(0, b"ttcf", format::TTF, 0.9),
    sig(0, b"wOFF", format::WOFF, 0.95),
    sig(0, b"wOF2", format::WOFF2, 0.95),
    sig(0, b"age-encryption.org/v1\n", format::AGE, 1.0),
    sig(0, b"-----BEGIN AGE ENCRYPTED FILE-----", format::AGE, 1.0),
];

/// Detect binary formats and containers. `None` means "no binary signature":
/// the caller then tries text sniffing.
pub fn sniff_binary(data: &[u8]) -> Option<Hit> {
    // Containers first: their outer magic is shared by several formats.
    if at(data, 0, b"PK\x03\x04") || at(data, 0, b"PK\x05\x06") || at(data, 0, b"PK\x07\x08") {
        return Some(container::zip(data));
    }
    if at(data, 4, b"ftyp")
        && let Some(hit) = container::bmff(data)
    {
        return Some(hit);
    }
    if (at(data, 0, b"RIFF") || at(data, 0, b"RF64") || at(data, 0, b"BW64"))
        && let Some(hit) = container::riff(data)
    {
        return Some(hit);
    }
    if at(data, 0, b"\x1A\x45\xDF\xA3") {
        return Some(container::ebml(data));
    }
    if at(data, 0, b"OggS") {
        return Some(container::ogg(data));
    }
    if at(data, 0, b"\x1F\x8B\x08") {
        return Some(container::gzip(data));
    }
    if at(data, 0, b"ID3") {
        return Some(container::id3(data));
    }
    if at(data, 0, b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1")
        && let Some(hit) = container::ole2(data)
    {
        return Some(hit);
    }
    if at(data, 0, b"8BPS") && u16be(data, 4) == Some(1) {
        return Some(Hit::new(crate::extra::PSD, 0.95));
    }
    for s in SIGNATURES {
        if at(data, s.offset, s.bytes) {
            return Some(Hit::new(s.format, s.confidence));
        }
    }
    if let Some(off) = find(data.get(..1024).unwrap_or(data), b"%PDF-")
        && off > 0
        && pdf_prefix_ok(data.get(..off).unwrap_or_default())
    {
        return Some(Hit::new(format::PDF, 0.85));
    }
    if at(data, 0, b"BZh") && byte(data, 3).is_some_and(|b| (b'1'..=b'9').contains(&b)) {
        let strong =
            at(data, 4, b"\x31\x41\x59\x26\x53\x59") || at(data, 4, b"\x17\x72\x45\x38\x50\x90");
        return Some(Hit::new(format::BZ2, if strong { 0.95 } else { 0.6 }));
    }
    if at(data, 0, b"PAR1") {
        // Parquet starts and ends with PAR1; a cut-off file only has the head.
        let tail = data.len() >= 8 && at(data, data.len() - 4, b"PAR1");
        return Some(Hit::new(format::PARQUET, if tail { 1.0 } else { 0.8 }));
    }
    if at(data, 257, b"ustar") {
        return Some(Hit::new(format::TAR, 0.95));
    }
    if let Some(hit) = structural(data) {
        return Some(hit);
    }
    if container::tar_checksum_ok(data) {
        return Some(Hit::new(format::TAR, 0.8));
    }
    if let Some(hit) = container::legacy_quicktime(data) {
        return Some(hit);
    }
    None
}

/// Junk before `%PDF-` is tolerated only if it is binary or blank, so a text
/// file that merely mentions `%PDF-` is not called a PDF.
fn pdf_prefix_ok(prefix: &[u8]) -> bool {
    prefix.iter().all(u8::is_ascii_whitespace) || prefix.iter().any(|b| *b == 0 || *b >= 0x80)
}

/// Formats whose magic is short enough to need a sanity check of the header.
fn structural(data: &[u8]) -> Option<Hit> {
    // BMP: "BM", reserved words zero, a known DIB header size.
    if at(data, 0, b"BM")
        && u32le(data, 6) == Some(0)
        && u32le(data, 14).is_some_and(|n| matches!(n, 12 | 16 | 40 | 52 | 56 | 64 | 108 | 124))
    {
        return Some(Hit::new(format::BMP, 0.9));
    }
    // ICO: reserved 0, type 1, 1..=255 images, first entry's reserved byte 0.
    if at(data, 0, b"\x00\x00\x01\x00")
        && u16le(data, 4).is_some_and(|n| (1..=255).contains(&n))
        && byte(data, 9) == Some(0)
        && u32le(data, 18).is_some_and(|off| off >= 22)
    {
        return Some(Hit::new(format::ICO, 0.7));
    }
    // TrueType: version 1.0 or 'true', then a plausible table count.
    if (at(data, 0, b"\x00\x01\x00\x00") || at(data, 0, b"true"))
        && u16be(data, 4).is_some_and(|n| (1..=64).contains(&n))
    {
        return Some(Hit::new(format::TTF, 0.85));
    }
    container::mpeg_audio(data)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn every_signature_detects_itself() {
        for s in SIGNATURES {
            let mut data = vec![0u8; s.offset];
            data.extend_from_slice(s.bytes);
            data.extend_from_slice(&[0u8; 32]);
            let hit = sniff_binary(&data).unwrap();
            assert_eq!(hit.format, s.format, "{:?}", s.bytes);
        }
    }

    /// An OLE2 header and one directory slot holding a stream named `name`.
    fn ole(name: &str) -> Vec<u8> {
        let mut d = vec![0u8; 1024];
        d[..8].copy_from_slice(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
        let utf16: Vec<u8> = name.bytes().flat_map(|b| [b, 0]).collect();
        d[512 + 128..512 + 128 + utf16.len()].copy_from_slice(&utf16);
        let len = (utf16.len() + 2) as u16;
        d[512 + 128 + 64..512 + 128 + 66].copy_from_slice(&len.to_le_bytes());
        d[512 + 128 + 66] = 2;
        d
    }

    #[test]
    fn office_97_files_are_told_apart_by_their_streams() {
        assert_eq!(
            sniff_binary(&ole("Workbook")).unwrap().format,
            crate::extra::XLS
        );
        assert_eq!(
            sniff_binary(&ole("Book")).unwrap().format,
            crate::extra::XLS
        );
        assert_eq!(
            sniff_binary(&ole("WordDocument")).unwrap().format,
            crate::extra::DOC
        );
        assert_eq!(
            sniff_binary(&ole("PowerPoint Document")).unwrap().format,
            crate::extra::PPT
        );
        // A compound file with none of those streams is not claimed as Office.
        let other = sniff_binary(&ole("Contents")).map(|h| h.format);
        assert!(!matches!(other, Some(f) if f == crate::extra::XLS || f == crate::extra::DOC));
        // Cut short and hostile lengths never panic.
        let mut bad = ole("Workbook");
        bad[512 + 128 + 64] = 0xFF;
        bad[512 + 128 + 65] = 0xFF;
        let _ = sniff_binary(&bad);
        let _ = sniff_binary(&ole("Workbook")[..600]);
    }

    #[test]
    fn photoshop_files_are_detected_and_psb_is_not() {
        let mut psd = b"8BPS\x00\x01".to_vec();
        psd.extend_from_slice(&[0u8; 40]);
        assert_eq!(sniff_binary(&psd).unwrap().format, crate::extra::PSD);
        psd[5] = 2;
        assert!(sniff_binary(&psd).is_none_or(|h| h.format != crate::extra::PSD));
        assert_eq!(
            crate::extra::from_file_name("Holiday.PSD").map(|f| f.0),
            Some("psd")
        );
        assert_eq!(
            crate::extra::from_file_name("a.ppm").map(|f| f.0),
            Some("pnm")
        );
        assert_eq!(
            crate::extra::from_file_name("a.tga").map(|f| f.0),
            Some("tga")
        );
        assert_eq!(
            crate::extra::from_file_name("a.xls").map(|f| f.0),
            Some("xls")
        );
    }

    #[test]
    fn pdf_with_junk_prefix() {
        let mut d = vec![0u8, 1, 2, 3];
        d.extend_from_slice(b"%PDF-1.7\n");
        assert_eq!(sniff_binary(&d).unwrap().format, format::PDF);
        assert!(sniff_binary(b"I like %PDF-1.7 files").is_none());
    }
}
