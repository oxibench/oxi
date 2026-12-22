//! Links to headings (a table of contents) jump in every format the office family writes,
//! and list number formats and bullet shapes survive DOCX and ODT, nested lists included.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{Block, Doc, Inline, ListStyle, NumberFormat};
use oxi_core::{Blob, Bytes, Ctx, FormatId, Options, Registry, Value};
use oxi_office::container::Container;
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_office::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn encode(fmt: &str, doc: &Doc) -> Vec<u8> {
    let ctx = ctx();
    let tool = ctx.registry.get(&format!("office.encode.{fmt}")).unwrap();
    let out = tool
        .run(&ctx, vec![Value::from(doc.clone())], &Options::empty())
        .unwrap();
    out.into_iter()
        .next()
        .unwrap()
        .into_blob()
        .unwrap()
        .data
        .to_vec()
}

fn decode(fmt: &str, data: Vec<u8>) -> Doc {
    let ctx = ctx();
    let tool = ctx.registry.get(&format!("office.decode.{fmt}")).unwrap();
    let out = tool
        .run(
            &ctx,
            vec![Value::Bytes(Blob::new(data, FormatId(fmt_id(fmt))))],
            &Options::empty(),
        )
        .unwrap();
    out.into_iter().next().unwrap().into_doc().unwrap()
}

fn fmt_id(fmt: &str) -> &'static str {
    match fmt {
        "html" => "html",
        "docx" => "docx",
        "odt" => "odt",
        "markdown" => "markdown",
        _ => panic!("{fmt}"),
    }
}

fn part(zip: &[u8], name: &str) -> String {
    let ctx = ctx();
    let mut c = Container::open(&ctx, &Bytes::from(zip.to_vec()), "test").unwrap();
    String::from_utf8(c.read(&ctx, name).unwrap().unwrap()).unwrap()
}

/// Every link URL in the document, in order.
fn links(doc: &Doc) -> Vec<String> {
    fn inl(list: &[Inline], out: &mut Vec<String>) {
        for i in list {
            if let Inline::Link { url, inlines } = i {
                out.push(url.clone());
                inl(inlines, out);
            }
        }
    }
    fn blocks(list: &[Block], out: &mut Vec<String>) {
        for b in list {
            match b {
                Block::Para { inlines, .. } | Block::Heading { inlines, .. } => inl(inlines, out),
                Block::List { items, .. } => items.iter().for_each(|i| blocks(i, out)),
                Block::Quote(inner) => blocks(inner, out),
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    blocks(&doc.blocks, &mut out);
    out
}

const TOC: &str = r##"<html><body>
<p><a href="#intro">Introduction</a></p>
<p><a href="#s2">Second part</a></p>
<p><a href="#_Toc9">Word anchor</a></p>
<p><a href="#Again|outline">Again</a></p>
<p><a href="#nowhere">Elsewhere</a></p>
<h2 id="intro">Introduction</h2><p>One.</p>
<h2 id="s2">Second part</h2><p>Two.</p>
<h3><a name="_Toc9"></a>Word &amp; anchor</h3>
<h2>Again</h2><h2>Again</h2>
</body></html>"##;

const WANT: [&str; 5] = [
    "#introduction",
    "#second-part",
    "#word-anchor",
    "#again",
    "#nowhere",
];

#[test]
fn html_links_to_heading_ids_become_slugs() {
    let doc = decode("html", TOC.as_bytes().to_vec());
    assert_eq!(links(&doc), WANT);
    // No marker is left in the headings.
    let Block::Heading { inlines, .. } = &doc.blocks[10] else {
        panic!("{:?}", doc.blocks[10])
    };
    assert!(
        inlines
            .iter()
            .all(|i| !oxi_office::util::is_anchor_marker(i))
    );
    let html = String::from_utf8(encode("html", &doc)).unwrap();
    assert!(html.contains(r#"<h2 id="introduction">"#), "{html}");
    assert!(html.contains(r##"<a href="#second-part">"##), "{html}");
    // A repeated heading gets a numbered slug.
    assert!(html.contains(r#"<h2 id="again-1">"#), "{html}");
}

#[test]
fn docx_writes_heading_bookmarks_and_reads_them_back() {
    let doc = decode("html", TOC.as_bytes().to_vec());
    let docx = encode("docx", &doc);
    let xml = part(&docx, "word/document.xml");
    let name = oxi_office::util::docx_bookmark("introduction");
    assert!(name.len() <= 40 && name.starts_with('_'), "{name}");
    assert!(
        xml.contains(&format!(r#"<w:bookmarkStart w:id="0" w:name="{name}"/>"#)),
        "{xml}"
    );
    assert!(xml.contains(r#"<w:bookmarkEnd w:id="0"/>"#), "{xml}");
    assert!(
        xml.contains(&format!(r#"w:anchor="{name}""#)),
        "the contents link points at the bookmark: {xml}"
    );
    let back = decode("docx", docx);
    assert_eq!(links(&back), WANT);
}

#[test]
fn odt_writes_heading_bookmarks_and_reads_them_back() {
    let doc = decode("html", TOC.as_bytes().to_vec());
    let odt = encode("odt", &doc);
    let xml = part(&odt, "content.xml");
    assert!(
        xml.contains(r#"<text:bookmark text:name="introduction"/>"#),
        "{xml}"
    );
    assert!(xml.contains(r##"xlink:href="#second-part""##), "{xml}");
    let back = decode("odt", odt);
    assert_eq!(links(&back), WANT);
}

#[test]
fn markdown_links_match_the_heading_slugs() {
    let doc = decode("html", TOC.as_bytes().to_vec());
    let md = String::from_utf8(encode("markdown", &doc)).unwrap();
    assert!(md.contains("](#introduction)"), "{md}");
    let back = decode("markdown", md.into_bytes());
    assert_eq!(links(&back), WANT);
}

#[test]
fn hostile_anchor_ids_are_escaped_and_bounded() {
    let long = "x".repeat(5000);
    let html = format!(
        r##"<h1 id="a&quot;&lt;b>{long}">T"&lt;</h1><h1 id="">Empty</h1><h1>{long} {long}</h1><p><a href="#a&quot;&lt;b>{long}">l</a></p><p><a href="#%ZZ%">bad escape</a></p>"##
    );
    let doc = decode("html", html.into_bytes());
    let l = links(&doc);
    assert_eq!(l[0], "#t", "quotes and markup are not slug characters");
    assert_eq!(l[1], "#%ZZ%");
    for fmt in ["docx", "odt", "html"] {
        let out = encode(fmt, &doc);
        let back = decode(fmt, out);
        assert_eq!(links(&back)[0], "#t", "{fmt}");
    }
    let Block::Heading { inlines, .. } = &doc.blocks[2] else {
        panic!()
    };
    let slug = oxi_office::util::slug(&oxi_office::util::inline_text(inlines));
    assert_eq!(slug.chars().count(), 60);
    assert_eq!(oxi_office::util::slug("  !!  "), "section");
}

fn list(ordered: bool, style: ListStyle, nested: Option<Block>) -> Block {
    let mut item = vec![Block::Para {
        style: Default::default(),
        inlines: vec![Inline::Text {
            text: "item".into(),
            style: Default::default(),
        }],
    }];
    item.extend(nested);
    Block::List {
        ordered,
        start: 1,
        items: vec![item],
        style,
    }
}

/// The list styles of a list tree, outermost first.
fn styles(b: &Block) -> Vec<(bool, ListStyle)> {
    let mut out = Vec::new();
    let mut cur = Some(b);
    while let Some(Block::List {
        ordered,
        items,
        style,
        ..
    }) = cur
    {
        out.push((*ordered, style.clone()));
        cur = items
            .first()
            .and_then(|i| i.iter().find(|b| matches!(b, Block::List { .. })));
    }
    out
}

fn bullet(b: &str) -> ListStyle {
    ListStyle {
        bullet: b.into(),
        ..ListStyle::default()
    }
}

fn numbered(format: NumberFormat, label: &str) -> ListStyle {
    ListStyle {
        format,
        label: label.into(),
        ..ListStyle::default()
    }
}

#[test]
fn nested_bullet_shapes_and_number_formats_survive_docx_and_odt() {
    // A square outer list holding a filled (disc) list: the nested disc is not the default
    // for its depth (◦), so it must be kept.
    let bullets = list(
        false,
        bullet("\u{25AA}"),
        Some(list(false, bullet("\u{2022}"), None)),
    );
    let numbers = list(
        true,
        numbered(NumberFormat::UpperRoman, "(%1)"),
        Some(list(
            true,
            numbered(NumberFormat::LowerLetter, ""),
            Some(list(
                true,
                numbered(NumberFormat::Decimal, "%1.%2.%3."),
                None,
            )),
        )),
    );
    let doc = Doc {
        blocks: vec![bullets.clone(), numbers.clone()],
        ..Doc::default()
    };
    for fmt in ["docx", "odt"] {
        let back = decode(fmt, encode(fmt, &doc));
        let lists: Vec<&Block> = back
            .blocks
            .iter()
            .filter(|b| matches!(b, Block::List { .. }))
            .collect();
        assert_eq!(lists.len(), 2, "{fmt}: {:?}", back.blocks);
        assert_eq!(styles(lists[0]), styles(&bullets), "{fmt}: bullets");
        assert_eq!(styles(lists[1]), styles(&numbers), "{fmt}: numbers");
    }
    // ODT: each level's format and bullet are written, not the per-level defaults.
    let xml = part(&encode("odt", &doc), "content.xml");
    assert!(xml.contains(r#"text:bullet-char="▪""#), "{xml}");
    assert!(
        xml.contains(r#"style:num-format="I" style:num-prefix="(" style:num-suffix=")""#),
        "{xml}"
    );
    assert!(xml.contains(r#"text:display-levels="3""#), "{xml}");
}

#[test]
fn html_disc_on_a_nested_list_is_kept() {
    let html = r#"<ul style="list-style-type: square"><li>a<ul style="list-style-type: disc"><li>b</li></ul></li></ul>"#;
    let doc = decode("html", html.as_bytes().to_vec());
    let want = vec![(false, bullet("\u{25AA}")), (false, bullet("\u{2022}"))];
    assert_eq!(styles(&doc.blocks[0]), want);
    let back = decode("docx", encode("docx", &doc));
    let out = String::from_utf8(encode("html", &back)).unwrap();
    assert!(out.contains("list-style-type: square"), "{out}");
    assert!(out.contains("list-style-type: disc"), "{out}");
}

#[test]
fn malformed_bookmarks_are_ignored() {
    // A DOCX whose heading has a nameless bookmark and a bookmark end without a start.
    let doc = decode(
        "html",
        b"<h1>Title</h1><p><a href=\"#title\">t</a></p>".to_vec(),
    );
    let docx = encode("docx", &doc);
    let ctx = ctx();
    let mut c = Container::open(&ctx, &Bytes::from(docx.clone()), "t").unwrap();
    let mut z = oxi_office::container::ZipOut::new();
    for name in c.names().to_vec() {
        let mut data = c.read(&ctx, &name).unwrap().unwrap();
        if name == "word/document.xml" {
            let s = String::from_utf8(data)
                .unwrap()
                .replace("w:name=\"", "w:nam=\"")
                .replace(
                    "<w:bookmarkEnd w:id=\"0\"/>",
                    "<w:bookmarkEnd/><w:bookmarkStart/>",
                );
            data = s.into_bytes();
        }
        z.add(&name, &data).unwrap();
    }
    let broken = z.finish().unwrap();
    let back = decode("docx", broken);
    // The link stays as written; the heading is read without a marker.
    assert_eq!(links(&back).len(), 1);
    assert!(matches!(back.blocks[0], Block::Heading { .. }));
}
