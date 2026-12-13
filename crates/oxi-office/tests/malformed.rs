//! Malformed and hostile inputs must give an `OxiError`, never a panic.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::format::{DOCX, EPUB, FormatId, HTML, MARKDOWN, ODT, RTF, TXT};
use oxi_core::{Blob, Ctx, Options, OxiError, Registry, Value};
use std::io::{Cursor, Write};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_office::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn decode(id: &str, format: FormatId, data: Vec<u8>) -> Result<(), OxiError> {
    let ctx = ctx();
    let tool = ctx.registry.get(id).unwrap();
    tool.run(
        &ctx,
        vec![Value::Bytes(Blob::new(data, format))],
        &Options::empty(),
    )
    .map(|_| ())
}

fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let o = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in entries {
        w.start_file(*name, o).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

const RELS: &[u8] = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;

fn docx_with(document: &[u8]) -> Vec<u8> {
    zip_bytes(&[("_rels/.rels", RELS), ("word/document.xml", document)])
}

fn code(r: Result<(), OxiError>) -> String {
    r.expect_err("expected an error").code.clone()
}

const ZIP_FORMATS: [(&str, FormatId); 3] = [
    ("office.decode.docx", DOCX),
    ("office.decode.odt", ODT),
    ("office.decode.epub", EPUB),
];

#[test]
fn not_a_zip() {
    for (id, f) in ZIP_FORMATS {
        assert_eq!(
            code(decode(id, f, b"PK but not really".to_vec())),
            "E-OFFICE-NOT-ZIP",
            "{id}"
        );
        assert_eq!(code(decode(id, f, Vec::new())), "E-OFFICE-NOT-ZIP", "{id}");
    }
}

#[test]
fn missing_main_part() {
    let data = zip_bytes(&[("_rels/.rels", RELS)]);
    assert_eq!(
        code(decode("office.decode.docx", DOCX, data.clone())),
        "E-OFFICE-MISSING-PART"
    );
    assert_eq!(
        code(decode("office.decode.odt", ODT, data.clone())),
        "E-OFFICE-MISSING-PART"
    );
    assert_eq!(
        code(decode("office.decode.epub", EPUB, data)),
        "E-OFFICE-MISSING-PART"
    );
}

#[test]
fn truncated_xml() {
    let doc = br#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>cut he"#;
    assert_eq!(
        code(decode("office.decode.docx", DOCX, docx_with(doc))),
        "E-OFFICE-XML"
    );
    let content = br#"<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:body><office:te"#;
    let odt = zip_bytes(&[
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        ("content.xml", content),
    ]);
    assert_eq!(code(decode("office.decode.odt", ODT, odt)), "E-OFFICE-XML");
    // A truncated ZIP.
    let good = docx_with(b"<w:document/>");
    let cut = good.get(..good.len() / 2).unwrap().to_vec();
    assert!(decode("office.decode.docx", DOCX, cut).is_err());
}

#[test]
fn deep_nesting() {
    let mut doc = String::from(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
    );
    doc.push_str(&"<w:sdt>".repeat(10_000));
    doc.push_str(&"</w:sdt>".repeat(10_000));
    doc.push_str("</w:document>");
    assert_eq!(
        code(decode(
            "office.decode.docx",
            DOCX,
            docx_with(doc.as_bytes())
        )),
        "E-LIMIT-DEPTH"
    );

    let html = format!("<html><body>{}x</body></html>", "<div>".repeat(10_000));
    assert_eq!(
        code(decode("office.decode.html", HTML, html.into_bytes())),
        "E-LIMIT-DEPTH"
    );

    let md = format!("{}x\n", "> ".repeat(10_000));
    assert_eq!(
        code(decode("office.decode.markdown", MARKDOWN, md.into_bytes())),
        "E-LIMIT-DEPTH"
    );

    let rtf = format!("{{\\rtf1 {}x{}}}", "{".repeat(10_000), "}".repeat(10_000));
    assert_eq!(
        code(decode("office.decode.rtf", RTF, rtf.into_bytes())),
        "E-LIMIT-DEPTH"
    );
}

#[test]
fn zip_bomb_entry() {
    // 20 MB of zeros compresses to about 20 KB: a ratio near 1000:1.
    let zeros = vec![b' '; 20 << 20];
    for (id, f, name) in [
        ("office.decode.docx", DOCX, "word/document.xml"),
        ("office.decode.odt", ODT, "content.xml"),
    ] {
        let data = zip_bytes(&[("_rels/.rels", RELS), (name, &zeros)]);
        let c = code(decode(id, f, data));
        assert!(
            c == "E-LIMIT-RATIO" || c == "E-LIMIT-DECOMPRESSED",
            "{id}: {c}"
        );
    }
}

#[test]
fn entity_expansion_bomb() {
    let bomb = br#"<?xml version="1.0"?>
<!DOCTYPE lolz [
 <!ENTITY lol "lol">
 <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
 <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
 <!ENTITY lol4 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">
]>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&lol4;</w:t></w:r></w:p></w:body></w:document>"#;
    assert_eq!(
        code(decode("office.decode.docx", DOCX, docx_with(bomb))),
        "E-OFFICE-DTD"
    );
    // An external entity without a DTD is undefined and refused too.
    let xxe = br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>"#;
    assert_eq!(
        code(decode("office.decode.docx", DOCX, docx_with(xxe))),
        "E-OFFICE-ENTITY"
    );
}

#[test]
fn path_traversal_entry() {
    for (id, f) in ZIP_FORMATS {
        let data = zip_bytes(&[("_rels/.rels", RELS), ("../../x", b"evil")]);
        assert_eq!(code(decode(id, f, data)), "E-OFFICE-PATH-TRAVERSAL", "{id}");
        let data = zip_bytes(&[("/etc/passwd", b"evil")]);
        assert_eq!(code(decode(id, f, data)), "E-OFFICE-PATH-TRAVERSAL", "{id}");
    }
}

#[test]
fn garbage_never_panics() {
    // Deterministic pseudo-random bytes through every decoder.
    let mut seed: u64 = 0x2545_F491_4F6C_DD1D;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let decoders = [
        ("office.decode.docx", DOCX),
        ("office.decode.odt", ODT),
        ("office.decode.epub", EPUB),
        ("office.decode.rtf", RTF),
        ("office.decode.html", HTML),
        ("office.decode.markdown", MARKDOWN),
        ("office.decode.txt", TXT),
    ];
    for round in 0..40 {
        let len = (next() % 4096) as usize;
        let mut data: Vec<u8> = (0..len).map(|_| (next() & 0xFF) as u8).collect();
        if round % 4 == 0 {
            data.splice(0..0, b"{\\rtf1 ".iter().copied());
        }
        if round % 4 == 1 {
            data.splice(0..0, b"<html><body><table><tr><td>".iter().copied());
        }
        for (id, f) in decoders {
            let _ = decode(id, f, data.clone());
        }
    }
    // A valid DOCX with flipped bytes.
    let good = docx_with(b"<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>hi</w:t></w:r></w:p></w:body></w:document>");
    for i in (0..good.len()).step_by(7) {
        let mut bad = good.clone();
        if let Some(b) = bad.get_mut(i) {
            *b ^= 0x5A;
        }
        let _ = decode("office.decode.docx", DOCX, bad);
    }
}
