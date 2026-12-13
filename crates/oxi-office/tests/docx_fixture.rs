//! A hand-written minimal DOCX, as Word would write it: style inheritance with
//! document defaults, numbering, a merged-cell table, a footnote and a header.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::format::DOCX;
use oxi_core::ir::{Align, Block, Color, Doc, Inline, Resource};
use oxi_core::{Blob, Bytes, Ctx, Options, Registry, Value};
use std::io::{Cursor, Read, Write};
use std::sync::Arc;

const W: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"";

fn zip(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let o = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in entries {
        w.start_file(*name, o).unwrap();
        w.write_all(data.as_bytes()).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_office::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn decode(data: Vec<u8>) -> Doc {
    let ctx = ctx();
    let tool = ctx.registry.get("office.decode.docx").unwrap();
    tool.run(
        &ctx,
        vec![Value::Bytes(Blob::new(data, DOCX))],
        &Options::empty(),
    )
    .unwrap()
    .remove(0)
    .into_doc()
    .unwrap()
}

fn fixture() -> Vec<u8> {
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
</Relationships>"#;
    let styles = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles {W}>
<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/><w:rPr><w:i/><w:color w:val="0000FF"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
</w:styles>"#
    );
    let numbering = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering {W}>
<w:abstractNum w:abstractNumId="0">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/></w:lvl>
</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="4"/></w:lvlOverride></w:num>
</w:numbering>"#
    );
    let footnotes = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes {W}>
<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
<w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> The note text.</w:t></w:r></w:p></w:footnote>
</w:footnotes>"#
    );
    let header = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr {W}><w:p><w:r><w:t>Running head</w:t></w:r></w:p></w:hdr>"#
    );
    let cell = |text: &str, props: &str| {
        format!("<w:tc><w:tcPr>{props}</w:tcPr><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc>")
    };
    let table = format!(
        "<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"2000\"/></w:tblGrid>\
         <w:tr>{}{}</w:tr><w:tr>{}{}{}</w:tr></w:tbl>",
        cell("wide", "<w:gridSpan w:val=\"2\"/>"),
        cell("tall", "<w:vMerge w:val=\"restart\"/>"),
        cell("a", ""),
        cell("b", ""),
        "<w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>"
    );
    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document {W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Heading</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Derived"/></w:pPr><w:r><w:t>Inherited</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Plain with </w:t></w:r><w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr><w:t>strong</w:t></w:r><w:r><w:t xml:space="preserve"> and a note</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>first</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>nested</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>second</w:t></w:r></w:p>
{table}
<w:p><w:ins w:id="9" w:author="X"><w:r><w:t>Inserted</w:t></w:r></w:ins><w:del w:id="10" w:author="X"><w:r><w:delText>Deleted</w:delText></w:r></w:del></w:p>
<w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1080" w:bottom="1440" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:num="1"/></w:sectPr>
</w:body></w:document>"#
    );
    zip(&[
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", rels),
        ("word/document.xml", &document),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/styles.xml", &styles),
        ("word/numbering.xml", &numbering),
        ("word/footnotes.xml", &footnotes),
        ("word/header1.xml", &header),
    ])
}

#[test]
fn reads_hand_written_docx() {
    let doc = decode(fixture());

    // Page setup from sectPr.
    assert_eq!((doc.page.width, doc.page.height), (612.0, 792.0));
    assert_eq!((doc.page.margin_left, doc.page.margin_top), (54.0, 72.0));

    // Header.
    let Some(Block::Para { inlines, .. }) = doc.header.first() else {
        panic!("{:?}", doc.header)
    };
    assert!(matches!(&inlines[0], Inline::Text { text, .. } if text == "Running head"));

    let mut blocks = doc.blocks.iter();

    // Heading from the heading style.
    assert!(matches!(
        blocks.next(),
        Some(Block::Heading { level: 1, .. })
    ));

    // Style inheritance: Derived <- Base <- Normal <- docDefaults.
    let Some(Block::Para { style, inlines }) = blocks.next() else {
        panic!()
    };
    assert_eq!(style.align, Align::Center, "jc inherited from Base");
    assert_eq!(style.space_after, 8.0, "spacing from pPrDefault");
    let Inline::Text { text, style: ts } = &inlines[0] else {
        panic!()
    };
    assert_eq!(text, "Inherited");
    assert!(ts.bold, "bold inherited from Base");
    assert!(ts.italic, "italic from Derived");
    assert_eq!(ts.size, Some(12.0), "size from rPrDefault");
    assert_eq!(
        ts.color,
        Some(oxi_core::ir::Color::rgba8(0, 0, 255, 255)),
        "Derived overrides Base's colour"
    );

    // Character style and footnote.
    let Some(Block::Para { inlines, .. }) = blocks.next() else {
        panic!()
    };
    assert!(
        inlines
            .iter()
            .any(|i| matches!(i, Inline::Text { text, style } if text == "strong" && style.bold))
    );
    let note = inlines
        .iter()
        .find_map(|i| match i {
            Inline::Footnote(b) => Some(b),
            _ => None,
        })
        .expect("footnote");
    let Block::Para {
        inlines: note_inl, ..
    } = &note[0]
    else {
        panic!()
    };
    let note_text: String = note_inl
        .iter()
        .filter_map(|i| match i {
            Inline::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(note_text.trim(), "The note text.");

    // Numbering expanded to a nested list with the start override.
    let Some(Block::List {
        ordered: true,
        start: 4,
        items,
        ..
    }) = blocks.next()
    else {
        panic!("{:#?}", doc.blocks)
    };
    assert_eq!(items.len(), 2);
    assert!(
        matches!(items[0].get(1), Some(Block::List { ordered: false, items, .. }) if items.len() == 1)
    );

    // Table with gridSpan and vMerge.
    let Some(Block::Table(t)) = blocks.next() else {
        panic!("{:#?}", doc.blocks)
    };
    assert_eq!(t.widths, vec![100.0, 100.0, 100.0]);
    assert_eq!(t.rows.len(), 2);
    assert_eq!(t.rows[0].len(), 2);
    assert_eq!(t.rows[0][0].col_span, 2);
    assert_eq!(t.rows[0][1].row_span, 2);
    assert_eq!(t.rows[1].len(), 2, "the covered cell is omitted");

    // Tracked changes read as accepted.
    let Some(Block::Para { inlines, .. }) = blocks.next() else {
        panic!()
    };
    assert_eq!(inlines.len(), 1);
    assert!(matches!(&inlines[0], Inline::Text { text, .. } if text == "Inserted"));
}

#[test]
fn paragraph_shading_round_trips_and_images_are_embedded() {
    let document = format!(
        r#"<?xml version="1.0"?><w:document {W}><w:body>
<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="1A1A2E"/></w:pPr><w:r><w:rPr><w:color w:val="FFFFFF"/></w:rPr><w:t>Night</w:t></w:r></w:p>
</w:body></w:document>"#
    );
    let packed = zip(&[
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
        ),
        ("word/document.xml", &document),
    ]);
    let mut doc = decode(packed);
    let Block::Para { inlines, .. } = &doc.blocks[0] else {
        panic!("{:?}", doc.blocks);
    };
    let Inline::Text { text, style } = &inlines[0] else {
        panic!("{inlines:?}");
    };
    assert_eq!(text, "Night");
    assert_eq!(style.color, Some(Color::WHITE));
    assert_eq!(style.highlight, Some(Color::rgba8(0x1A, 0x1A, 0x2E, 255)));

    doc.blocks.push(Block::Para {
        style: oxi_core::ir::ParaStyle::default(),
        inlines: vec![Inline::Image {
            resource: 0,
            alt: "pic".into(),
            width: Some(30.0),
            height: Some(15.0),
        }],
    });
    doc.resources.push(Resource {
        name: "pic.png".into(),
        mime: "image/png".into(),
        data: Bytes::from(vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    });
    let c = ctx();
    let bytes = oxi_office::docx::write::encode(&c, &doc).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut document = String::new();
    archive
        .by_name("word/document.xml")
        .unwrap()
        .read_to_string(&mut document)
        .unwrap();
    assert!(document.contains("w:fill=\"1A1A2E\""), "{document}");
    assert!(document.contains("w:color w:val=\"FFFFFF\"") || document.contains("w:val=\"FFFFFF\""));
    assert!(document.contains("cx=\"381000\""), "{document}");
    assert!(archive.by_name("word/media/pic.png").is_ok());
    let mut types = String::new();
    archive
        .by_name("[Content_Types].xml")
        .unwrap()
        .read_to_string(&mut types)
        .unwrap();
    assert!(types.contains("image/png"), "{types}");
    let mut rels = String::new();
    archive
        .by_name("word/_rels/document.xml.rels")
        .unwrap()
        .read_to_string(&mut rels)
        .unwrap();
    assert!(rels.contains("media/pic.png"), "{rels}");

    let html = String::from_utf8(oxi_office::html::encode(&c, &doc).unwrap()).unwrap();
    assert!(html.contains("background-color: #1A1A2E"), "{html}");
    assert!(
        html.contains("color: #FFFFFF") || html.contains("color: #ffffff"),
        "{html}"
    );
}
