//! Word 97-2003 (`.doc`): a file written by LibreOffice (an independent
//! writer), then damaged copies of it, which must be errors and never panics.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{Align, Block, Doc, Inline, NumberFormat};
use oxi_core::{Blob, Ctx, FormatId, Options, OxiError, ProbeReport, Registry, Value};
use std::sync::Arc;

const RICH: &[u8] = include_bytes!("fixtures/rich.doc");
const DOC: FormatId = FormatId("doc");

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_office::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn decode(data: &[u8]) -> Result<Doc, OxiError> {
    let ctx = ctx();
    let tool = ctx.registry.get("office.decode.doc").unwrap();
    let out = tool.run(
        &ctx,
        vec![Value::Bytes(Blob::new(data.to_vec(), DOC))],
        &Options::empty(),
    )?;
    out.into_iter().next().unwrap().into_doc()
}

fn text(inlines: &[Inline]) -> String {
    inlines
        .iter()
        .map(|i| match i {
            Inline::Text { text, .. } => text.clone(),
            Inline::Link { inlines, .. } => text(inlines),
            _ => String::new(),
        })
        .collect()
}

fn find_run<'a>(doc: &'a Doc, word: &str) -> &'a oxi_core::ir::TextStyle {
    for b in &doc.blocks {
        if let Block::Para { inlines, .. } = b {
            for i in inlines {
                if let Inline::Text { text, style } = i
                    && text.contains(word)
                {
                    return style;
                }
            }
        }
    }
    panic!("no run with {word}");
}

/// Where the Word FIB starts in the file (the WordDocument stream).
fn fib_at(data: &[u8]) -> usize {
    // The stream starts on a sector boundary with the Word signature.
    (512..data.len())
        .step_by(512)
        .find(|&i| data[i..i + 2] == [0xEC, 0xA5])
        .unwrap()
}

#[test]
fn libreoffice_doc_keeps_structure_formatting_and_metadata() {
    let doc = decode(RICH).unwrap();
    assert_eq!(doc.meta.title.as_deref(), Some("Rich Test"));
    assert_eq!(doc.meta.author.as_deref(), Some("Ann Lee"));
    let kinds: Vec<&str> = doc
        .blocks
        .iter()
        .map(|b| match b {
            Block::Heading { .. } => "h",
            Block::Para { .. } => "p",
            Block::List { .. } => "list",
            Block::Table(_) => "table",
            Block::PageBreak => "break",
            _ => "other",
        })
        .collect();
    assert_eq!(
        kinds,
        ["h", "p", "h", "list", "list", "p", "table", "p"],
        "{:#?}",
        doc.blocks
    );
    let Block::Heading { level: 1, inlines } = &doc.blocks[0] else {
        panic!()
    };
    assert_eq!(text(inlines), "Main Title");
    assert!(find_run(&doc, "bold").bold);
    assert!(find_run(&doc, "italic").italic);
    assert!(find_run(&doc, "under").underline);
    let red = find_run(&doc, "red").color.unwrap();
    assert!(red.r > 0.7 && red.g < 0.1 && red.b < 0.1, "{red:?}");
    assert_eq!(find_run(&doc, "mono").font.as_deref(), Some("Courier New"));
    // Sub- and superscript digits.
    let Block::Para { inlines, .. } = &doc.blocks[1] else {
        panic!()
    };
    let scripts: Vec<(bool, bool)> = inlines
        .iter()
        .filter_map(|i| match i {
            Inline::Text { text, style } if text == "2" => {
                Some((style.subscript, style.superscript))
            }
            _ => None,
        })
        .collect();
    assert_eq!(scripts, [(true, false), (false, true)]);
    // A bulleted list with a nested list in its second item, then a numbered one.
    let Block::List {
        ordered: false,
        items,
        ..
    } = &doc.blocks[3]
    else {
        panic!("{:?}", doc.blocks[3])
    };
    assert_eq!(items.len(), 3);
    assert!(matches!(items[1].last(), Some(Block::List { items, .. }) if items.len() == 1));
    let Block::List {
        ordered: true,
        items,
        style,
        start,
    } = &doc.blocks[4]
    else {
        panic!("{:?}", doc.blocks[4])
    };
    assert_eq!(
        (items.len(), style.format, *start),
        (3, NumberFormat::Decimal, 1)
    );
    // A centred paragraph with a hyperlink around exactly its text.
    let Block::Para { style, inlines } = &doc.blocks[5] else {
        panic!()
    };
    assert_eq!(style.align, Align::Center);
    let link = inlines
        .iter()
        .find_map(|i| match i {
            Inline::Link { url, inlines } => Some((url.as_str(), text(inlines))),
            _ => None,
        })
        .unwrap();
    assert_eq!(link, ("https://example.com/x", "a link".to_string()));
    assert_eq!(text(inlines), "Centred a link here.");
    // The 2x2 table.
    let Block::Table(t) = &doc.blocks[6] else {
        panic!()
    };
    let cells: Vec<Vec<String>> = t
        .rows
        .iter()
        .map(|r| {
            r.iter()
                .map(|c| match c.blocks.first() {
                    Some(Block::Para { inlines, .. }) => text(inlines),
                    _ => String::new(),
                })
                .collect()
        })
        .collect();
    assert_eq!(cells, [["h1", "h2"], ["a", "b"]]);
    let Block::Para { style, .. } = &doc.blocks[7] else {
        panic!()
    };
    assert!(style.page_break_before);
}

#[test]
fn doc_converts_on_and_strips_metadata_when_asked() {
    // Through the planner's own codecs: DOC -> DOCX -> Doc keeps the text.
    let ctx = ctx();
    let doc = decode(RICH).unwrap();
    let enc = ctx.registry.get("office.encode.docx").unwrap();
    let out = enc
        .run(&ctx, vec![Value::from(doc)], &Options::empty())
        .unwrap();
    let docx = out.into_iter().next().unwrap().into_blob().unwrap();
    let back = ctx
        .registry
        .get("office.decode.docx")
        .unwrap()
        .run(&ctx, vec![Value::Bytes(docx)], &Options::empty())
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .into_doc()
        .unwrap();
    assert_eq!(back.meta.title.as_deref(), Some("Rich Test"));
    assert!(matches!(&back.blocks[6], Block::Table(t) if t.rows.len() == 2));
    // With strip_metadata the title and author are not read at all.
    let mut strict = ctx.clone();
    strict.strip_metadata = true;
    let tool = strict.registry.get("office.decode.doc").unwrap();
    let doc = tool
        .run(
            &strict,
            vec![Value::Bytes(Blob::new(RICH.to_vec(), DOC))],
            &Options::empty(),
        )
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .into_doc()
        .unwrap();
    assert_eq!((doc.meta.title, doc.meta.author), (None, None));
}

#[test]
fn doc_probe_reports_title_author_and_no_macros() {
    let ctx = ctx();
    let mut report = ProbeReport::new(
        oxi_core::Detection {
            format: DOC,
            confidence: 1.0,
            ext_mismatch: false,
        },
        RICH.len() as u64,
    );
    ctx.registry
        .prober_for(DOC)
        .unwrap()
        .probe(&ctx, &Blob::new(RICH.to_vec(), DOC), &mut report)
        .unwrap();
    let json = serde_json::to_value(&report).unwrap();
    let office = &json["office"];
    assert_eq!(office["title"], "Rich Test", "{json}");
    assert_eq!(office["author"], "Ann Lee");
    assert_eq!(office["macros"], false);
}

#[test]
fn encrypted_old_and_foreign_doc_files_get_plain_errors() {
    let at = fib_at(RICH);
    let mut enc = RICH.to_vec();
    enc[at + 0x0B] |= 0x01; // fEncrypted
    let e = decode(&enc).unwrap_err();
    assert_eq!(e.code, "E-OFFICE-DOC-ENCRYPTED");
    assert_eq!(e.kind, oxi_core::ErrorKind::Password);

    let mut old = RICH.to_vec();
    old[at + 2] = 0x65; // nFib of Word 6.0
    old[at + 3] = 0x00;
    assert_eq!(decode(&old).unwrap_err().code, "E-OFFICE-DOC-OLD");

    // A compound file without a WordDocument stream (an Excel or PowerPoint file).
    let mut foreign = RICH.to_vec();
    let name: Vec<u8> = "WordDocument".bytes().flat_map(|b| [b, 0]).collect();
    let i = foreign.windows(name.len()).position(|w| w == name).unwrap();
    foreign[i + 22] = b'X';
    assert_eq!(decode(&foreign).unwrap_err().code, "E-OFFICE-DOC-NOT-WORD");

    assert_eq!(
        decode(b"{\\rtf1 not a doc}").unwrap_err().code,
        "E-OFFICE-DOC-NOT-OLE"
    );
}

#[test]
fn damaged_doc_files_are_errors_not_panics() {
    // Cut at every 97th byte.
    for cut in (0..RICH.len()).step_by(97) {
        let _ = decode(&RICH[..cut]);
    }
    // Deterministic byte noise over the whole file, and over the FIB and tables.
    let mut seed = 0x2545_F491_4F6C_DD1Du64;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let at = fib_at(RICH);
    for round in 0..400 {
        let mut d = RICH.to_vec();
        for _ in 0..1 + round % 8 {
            let r = next() as usize;
            let i = if round % 2 == 0 {
                r % d.len()
            } else {
                at + r % 1024.min(d.len() - at)
            };
            d[i] = (next() & 0xFF) as u8;
        }
        let _ = decode(&d);
    }
    // Lengths that claim far more than the file holds.
    let mut big = RICH.to_vec();
    big[at + 0x4C..at + 0x50].copy_from_slice(&u32::MAX.to_le_bytes()); // ccpText
    assert!(decode(&big).is_err());
}
