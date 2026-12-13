use super::*;
use oxi_core::format::*;
use proptest::prelude::*;

// ------------------------------------------------------------ fixture builders

/// A minimal ZIP with stored entries and a central directory.
fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        let mut local = Vec::new();
        local.extend_from_slice(b"PK\x03\x04");
        local.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // version, flags, method, time, date
        local.extend_from_slice(&0u32.to_le_bytes()); // crc (unchecked)
        local.extend_from_slice(&(data.len() as u32).to_le_bytes());
        local.extend_from_slice(&(data.len() as u32).to_le_bytes());
        local.extend_from_slice(&(name.len() as u16).to_le_bytes());
        local.extend_from_slice(&0u16.to_le_bytes());
        local.extend_from_slice(name.as_bytes());
        local.extend_from_slice(data);
        out.extend_from_slice(&local);

        central.extend_from_slice(b"PK\x01\x02");
        central.extend_from_slice(&[20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let cd_off = out.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(b"PK\x05\x06\x00\x00\x00\x00");
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn ooxml(dir: &str) -> Vec<u8> {
    zip(&[
        ("[Content_Types].xml", b"<Types/>"),
        ("_rels/.rels", b"<Relationships/>"),
        (dir, b"<x/>"),
    ])
}

fn odf(mime: &str) -> Vec<u8> {
    zip(&[
        ("mimetype", mime.as_bytes()),
        ("META-INF/manifest.xml", b"<manifest/>"),
        ("content.xml", b"<doc/>"),
    ])
}

fn ftyp(major: &[u8; 4], compat: &[&[u8; 4]]) -> Vec<u8> {
    let size = 16 + 4 * compat.len() as u32;
    let mut v = size.to_be_bytes().to_vec();
    v.extend_from_slice(b"ftyp");
    v.extend_from_slice(major);
    v.extend_from_slice(&[0, 0, 0, 0]);
    for c in compat {
        v.extend_from_slice(*c);
    }
    v.extend_from_slice(&[0, 0, 0, 8, b'f', b'r', b'e', b'e']);
    v
}

fn tar(ustar: bool) -> Vec<u8> {
    let mut h = vec![0u8; 512];
    h[..9].copy_from_slice(b"hello.txt");
    h[100..107].copy_from_slice(b"0000644");
    h[124..135].copy_from_slice(b"00000000005");
    h[156] = b'0';
    if ustar {
        h[257..263].copy_from_slice(b"ustar\0");
        h[263..265].copy_from_slice(b"00");
    }
    h[148..156].copy_from_slice(b"        ");
    let sum: u32 = h.iter().map(|b| u32::from(*b)).sum();
    let field = format!("{sum:06o}\0 ");
    h[148..156].copy_from_slice(field.as_bytes());
    h.extend_from_slice(b"hello");
    h.resize(2048, 0);
    h
}

fn gzip(payload: &[u8]) -> Vec<u8> {
    let mut v = vec![0x1F, 0x8B, 0x08, 0x08, 0, 0, 0, 0, 0, 3];
    v.extend_from_slice(b"x.tar\0");
    v.extend_from_slice(&miniz_oxide::deflate::compress_to_vec(payload, 6));
    v.extend_from_slice(&[0; 8]);
    v
}

fn ebml(doctype: &[u8]) -> Vec<u8> {
    let mut body = vec![0x42, 0x86, 0x81, 0x01]; // EBMLVersion 1
    body.extend_from_slice(&[0x42, 0x82, 0x80 | doctype.len() as u8]);
    body.extend_from_slice(doctype);
    let mut v = vec![0x1A, 0x45, 0xDF, 0xA3, 0x80 | body.len() as u8];
    v.extend_from_slice(&body);
    v.extend_from_slice(&[0x18, 0x53, 0x80, 0x67, 0x80]);
    v
}

fn riff(form: &[u8; 4]) -> Vec<u8> {
    let mut v = b"RIFF".to_vec();
    v.extend_from_slice(&100u32.to_le_bytes());
    v.extend_from_slice(form);
    v.extend_from_slice(&[0; 32]);
    v
}

fn ogg(packet: &[u8]) -> Vec<u8> {
    let mut v = b"OggS\x00\x02".to_vec();
    v.extend_from_slice(&[0; 20]);
    v.push(1);
    v.push(packet.len() as u8);
    v.extend_from_slice(packet);
    v
}

fn fmt(data: &[u8], name: Option<&str>) -> FormatId {
    detect(data, name)
        .map(|d| d.format)
        .unwrap_or(FormatId("none"))
}

// ------------------------------------------------------------ binary formats

#[test]
fn containers_resolve_to_office_formats() {
    assert_eq!(fmt(&ooxml("word/document.xml"), None), DOCX);
    assert_eq!(fmt(&ooxml("xl/workbook.xml"), None), XLSX);
    assert_eq!(fmt(&ooxml("ppt/presentation.xml"), None), PPTX);
    assert_eq!(
        fmt(&odf("application/vnd.oasis.opendocument.text"), None),
        ODT
    );
    assert_eq!(
        fmt(&odf("application/vnd.oasis.opendocument.spreadsheet"), None),
        ODS
    );
    assert_eq!(
        fmt(
            &odf("application/vnd.oasis.opendocument.presentation"),
            None
        ),
        ODP
    );
    assert_eq!(fmt(&odf("application/epub+zip"), None), EPUB);
    assert_eq!(fmt(&zip(&[("a.txt", b"hi")]), None), ZIP);
    assert_eq!(fmt(&zip(&[]), None), ZIP);
}

#[test]
fn truncated_zip_uses_local_headers_and_extension() {
    let full = odf("application/vnd.oasis.opendocument.text");
    // Cut before the central directory: the stored mimetype still decides.
    assert_eq!(fmt(&full[..80], None), ODT);
    let docx = ooxml("word/document.xml");
    let cut = &docx[..60];
    assert_eq!(fmt(cut, None), ZIP);
    let d = detect(cut, Some("report.docx")).unwrap();
    assert_eq!(d.format, DOCX);
    assert!(!d.ext_mismatch);
    // A complete, plain ZIP named .docx is a mismatch.
    let d = detect(&zip(&[("a.txt", b"hi")]), Some("report.docx")).unwrap();
    assert_eq!(d.format, ZIP);
    assert!(d.ext_mismatch);
}

#[test]
fn iso_bmff_brands() {
    assert_eq!(fmt(&ftyp(b"isom", &[b"isom", b"mp41"]), None), MP4);
    assert_eq!(fmt(&ftyp(b"qt  ", &[b"qt  "]), None), MOV);
    assert_eq!(fmt(&ftyp(b"M4A ", &[b"M4A ", b"isom"]), None), M4A);
    assert_eq!(fmt(&ftyp(b"heic", &[b"mif1", b"heic"]), None), HEIC);
    assert_eq!(fmt(&ftyp(b"avif", &[b"mif1", b"avif"]), None), AVIF);
    assert_eq!(fmt(&ftyp(b"mif1", &[b"mif1", b"avif"]), None), AVIF);
    assert_eq!(fmt(&ftyp(b"mif1", &[b"mif1", b"heic"]), None), HEIC);
    // Generic brand plus a specific extension.
    assert_eq!(fmt(&ftyp(b"isom", &[b"isom"]), Some("song.m4a")), M4A);
}

#[test]
fn riff_matroska_ogg_tar_gzip() {
    assert_eq!(fmt(&riff(b"WAVE"), None), WAV);
    assert_eq!(fmt(&riff(b"WEBP"), None), WEBP);
    assert_eq!(fmt(&riff(b"AVI "), None), FormatId("none"));
    assert_eq!(fmt(&ebml(b"webm"), None), WEBM);
    assert_eq!(fmt(&ebml(b"matroska"), None), MKV);
    assert_eq!(fmt(&ogg(b"OpusHead\x01\x02"), None), OPUS);
    assert_eq!(fmt(&ogg(b"\x01vorbis\x00\x00"), None), OGG);
    assert_eq!(fmt(&tar(true), None), TAR);
    assert_eq!(fmt(&tar(false), None), TAR);
    assert_eq!(fmt(&gzip(&tar(true)), None), TGZ);
    assert_eq!(fmt(&gzip(b"just some text"), None), GZ);
    assert_eq!(fmt(&gzip(b"just some text"), Some("a.tgz")), TGZ);
}

#[test]
fn simple_magic() {
    let cases: &[(&[u8], FormatId)] = &[
        (b"%PDF-1.7\n%\xE2\xE3\n", PDF),
        (b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR", PNG),
        (b"\xFF\xD8\xFF\xE0\0\x10JFIF", JPEG),
        (b"GIF89a\x01\x00\x01\x00", GIF),
        (b"II*\x00\x08\x00\x00\x00", TIFF),
        (b"qoif\0\0\0\x01\0\0\0\x01\x04\x00", QOI),
        (b"fLaC\0\0\0\x22", FLAC),
        (b"\xFD7zXZ\x00\x00\x04", XZ),
        (b"\x28\xB5\x2F\xFD\x24\x05", ZSTD),
        (b"7z\xBC\xAF\x27\x1C\x00\x04", SEVENZ),
        (b"Rar!\x1a\x07\x01\x00", RAR),
        (b"BZh91AY&SY", BZ2),
        (b"OTTO\x00\x0A", OTF),
        (b"wOFF\x00\x01\x00\x00", WOFF),
        (b"wOF2\x00\x01\x00\x00", WOFF2),
        (b"\x00\x01\x00\x00\x00\x0A\x00\x80", TTF),
        (b"age-encryption.org/v1\n-> X25519 abc\n", AGE),
        (b"{\\rtf1\\ansi hello}", RTF),
        (b"ID3\x03\x00\x00\x00\x00\x00\x00\xFF\xFB\x90\x00", MP3),
        (b"\xFF\xFB\x90\x64\x00\x00", MP3),
        (b"PAR1\x15\x00\x15\x00PAR1", PARQUET),
    ];
    for (data, want) in cases {
        let got = fmt(data, None);
        assert_eq!(got, *want, "{:?}", &data[..data.len().min(8)]);
    }
    let mut bmp = b"BM".to_vec();
    bmp.extend_from_slice(&[0x46, 0, 0, 0, 0, 0, 0, 0, 0x36, 0, 0, 0, 40, 0, 0, 0]);
    assert_eq!(fmt(&bmp, None), BMP);
    let mut ico = vec![0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0];
    ico.extend_from_slice(&[0x68, 4, 0, 0, 22, 0, 0, 0]);
    assert_eq!(fmt(&ico, None), ICO);
}

#[test]
fn parquet_head_and_tail() {
    let d = detect(b"PAR1\x15\x00\x15", None).unwrap();
    assert_eq!(d.format, PARQUET);
    assert!(d.confidence < 0.9);
    let d = detect(b"PAR1\x15\x00\x15PAR1", Some("t.parquet")).unwrap();
    assert!(d.confidence >= 0.99);
}

// ------------------------------------------------------------ text formats

#[test]
fn text_formats() {
    let cases: &[(&str, FormatId)] = &[
        ("{\"a\": 1, \"b\": [true, null]}", JSON),
        ("[1, 2, 3]\n", JSON),
        ("{\"a\":1}\n{\"a\":2}\n{\"a\":3}\n", NDJSON),
        ("name: oxi\nversion: 1\ndeps:\n  - a\n  - b\n", YAML),
        ("%YAML 1.2\n---\na: 1\n", YAML),
        ("---\na: 1\nb: 2\n", YAML),
        ("[package]\nname = \"oxi\"\nversion = \"0.1.0\"\n", TOML),
        ("title = \"x\"\ncount = 3\n", TOML),
        ("<?xml version=\"1.0\"?>\n<root><a/></root>", XML),
        ("<note><to>x</to></note>", XML),
        (
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><rect/></svg>",
            SVG,
        ),
        ("<?xml version=\"1.0\"?>\n<!-- c -->\n<svg></svg>", SVG),
        ("<!DOCTYPE html>\n<html><body>hi</body></html>", HTML),
        ("<html><head></head></html>", HTML),
        ("<div>fragment</div>", HTML),
        ("a,b,c\n1,2,3\n4,5,6\n", CSV),
        ("a\tb\tc\n1\t2\t3\n", TSV),
        ("\"x, y\",2\n\"z\",3\n", CSV),
        (
            "# Title\n\nSome *text* with a [link](http://x).\n\n- a\n- b\n",
            MARKDOWN,
        ),
        (
            "---\ntitle: Post\n---\n# Heading\n\nBody with [a link](x).\n",
            MARKDOWN,
        ),
        ("#set page(width: 10cm)\n= Hello\nSome text.\n", TYPST),
        ("Just some plain words.\nNothing special here.\n", TXT),
        ("{\\rtf1 hi}", RTF),
        ("-----BEGIN AGE ENCRYPTED FILE-----\nYWdl\n", AGE),
    ];
    for (text, want) in cases {
        assert_eq!(fmt(text.as_bytes(), None), *want, "{text:?}");
    }
}

#[test]
fn encodings() {
    let mut utf16 = vec![0xFF, 0xFE];
    for u in "{\"a\": 1}".encode_utf16() {
        utf16.extend_from_slice(&u.to_le_bytes());
    }
    assert_eq!(fmt(&utf16, None), JSON);
    let mut bom8 = b"\xEF\xBB\xBF".to_vec();
    bom8.extend_from_slice(b"a,b\n1,2\n");
    assert_eq!(fmt(&bom8, None), CSV);
    assert_eq!(fmt(b"caf\xE9 cr\xE8me br\xFBl\xE9e\n", None), TXT);
    assert_eq!(fmt(b"\x00\x01\x02\x03binary\x00", None), FormatId("none"));
}

#[test]
fn truncated_json_sample() {
    let mut big = String::from("{\"items\": [");
    while big.len() < TEXT_SAMPLE + 100 {
        big.push_str("{\"k\": \"value\"},");
    }
    big.push_str("{}]}");
    let d = detect(big.as_bytes(), None).unwrap();
    assert_eq!(d.format, JSON);
}

// ------------------------------------------------------------ extension

#[test]
fn extension_is_only_a_tie_breaker() {
    // Content wins, mismatch flagged.
    let d = detect(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR", Some("photo.jpg")).unwrap();
    assert_eq!(d.format, PNG);
    assert!(d.ext_mismatch);
    // Agreement raises confidence, no flag.
    let d = detect(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR", Some("photo.png")).unwrap();
    assert_eq!(d.format, PNG);
    assert!(!d.ext_mismatch);
    assert!(d.confidence >= 0.99);
    // Weak text verdicts defer to a text extension.
    let d = detect(b"a,b\n1,2\n", Some("notes.md")).unwrap();
    assert_eq!(d.format, MARKDOWN);
    assert!(!d.ext_mismatch);
    let d = detect(b"hello world\n", Some("data.csv")).unwrap();
    assert_eq!(d.format, CSV);
    // JSON in a .yaml file is fine; JSON in a .csv file is a mismatch.
    assert_eq!(fmt(b"{\"a\": 1}", Some("x.yaml")), YAML);
    let d = detect(b"{\"a\": 1}", Some("x.csv")).unwrap();
    assert_eq!(d.format, JSON);
    assert!(d.ext_mismatch);
    // Text in a .txt file keeps the sniffed format.
    assert_eq!(fmt(b"{\"a\": 1}", Some("x.txt")), JSON);
    // Unknown content falls back to the name with low confidence.
    let d = detect(b"\x00\x01\x02\x03", Some("a.mp3")).unwrap();
    assert_eq!(d.format, MP3);
    assert!(d.confidence < 0.5);
    assert!(detect(b"\x00\x01\x02\x03", Some("a.unknownext")).is_none());
    assert!(detect(b"", None).is_none());
    assert_eq!(fmt(b"", Some("empty.txt")), TXT);
    // Paths are reduced to file names.
    assert_eq!(fmt(b"\x00\x01", Some("dir.pdf/file.mp3")), MP3);
}

#[test]
fn registers_a_detector() {
    let mut reg = Registry::new();
    register(&mut reg);
    let d = reg.detect(b"%PDF-1.4", Some("x.bin")).unwrap();
    assert_eq!(d.format, PDF);
}

// ------------------------------------------------------------ hostile input

fn fixtures() -> Vec<Vec<u8>> {
    vec![
        ooxml("word/document.xml"),
        odf("application/vnd.oasis.opendocument.text"),
        ftyp(b"isom", &[b"isom", b"mp41"]),
        tar(true),
        gzip(&tar(true)),
        ebml(b"webm"),
        riff(b"WAVE"),
        ogg(b"OpusHead"),
        b"{\"a\": [1, 2, {\"b\": null}]}".to_vec(),
        b"ID3\x04\x00\x10\x7F\x7F\x7F\x7F".to_vec(),
    ]
}

#[test]
fn every_truncation_of_every_fixture_is_safe() {
    for f in fixtures() {
        for n in 0..=f.len() {
            let _ = detect(&f[..n], Some("x.docx"));
            let _ = detect(&f[..n], None);
        }
    }
}

#[test]
fn hostile_zip_directories() {
    // EOCD claiming 65535 entries at a bogus offset.
    let mut z = b"PK\x03\x04".to_vec();
    z.extend_from_slice(&[0xFF; 40]);
    z.extend_from_slice(b"PK\x05\x06\0\0\0\0\xFF\xFF\xFF\xFF\xFF\xFF\xFF\xFF\xFF\xFF\xFF\xFF\0\0");
    assert_eq!(fmt(&z, None), ZIP);
    // A central entry whose name length runs past the end.
    let mut good = zip(&[("a.txt", b"x")]);
    let cd = good.len() - 22 - 51;
    good[cd + 28] = 0xFF;
    good[cd + 29] = 0xFF;
    assert_eq!(fmt(&good, None), ZIP);
    // EBML with a size that overflows.
    let e = [
        0x1A, 0x45, 0xDF, 0xA3, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x42, 0x82,
    ];
    assert_eq!(fmt(&e, None), MKV);
    // gzip with every optional header flag and nothing after it.
    assert_eq!(fmt(b"\x1F\x8B\x08\xFF\0\0\0\0\0\x03\xFF\xFF", None), GZ);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    #[test]
    fn random_bytes_never_panic(data in proptest::collection::vec(any::<u8>(), 0..2048), name in "[a-z]{0,6}(\\.[a-z0-9]{1,5}){0,2}") {
        let _ = detect(&data, Some(&name));
        let _ = detect(&data, None);
    }

    #[test]
    fn random_tails_on_magic_never_panic(prefix in 0usize..10, tail in proptest::collection::vec(any::<u8>(), 0..600)) {
        let f = fixtures();
        let mut data = f[prefix % f.len()].get(..12).unwrap_or_default().to_vec();
        data.extend_from_slice(&tail);
        let _ = detect(&data, None);
    }

    #[test]
    fn random_text_never_panics(s in "\\PC{0,400}") {
        let _ = detect(s.as_bytes(), Some("x.md"));
    }
}
