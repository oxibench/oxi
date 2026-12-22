//! `office.strip`: drop author, title, subject, comments and revision metadata.
//!
//! OOXML and ODF packages keep their body and lose `docProps` / `meta.xml`.
//! HTML loses `<meta>` identity tags and the `<title>`. RTF is rewritten with
//! `strip_metadata` so the info group is omitted. Markdown and Typst have no
//! separate metadata part; they pass through.

use crate::container::{Container, ZipOut};
use oxi_core::format::{DOCX, EPUB, HTML, MARKDOWN, ODT, RTF, TYPST};
use oxi_core::ir::Meta;
use oxi_core::{Blob, Bytes, Ctx, Kind, Options, OxiError, Result, Role, Signature, Tool, Value};
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};

/// `office.strip`.
pub struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "office.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove author, title, subject, thumbnail and revision metadata from an office file; \
         comments in DOCX and ODT lose their author, date and text"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for v in inputs {
            ctx.check_cancelled()?;
            let blob = v.into_blob()?;
            let fmt = match blob.format {
                Some(f) => f,
                None => ctx.format_of(&blob)?,
            };
            let data = if fmt == DOCX || fmt == ODT || fmt == EPUB {
                strip_zip(ctx, &blob.data, fmt.as_str())?
            } else if fmt == HTML {
                strip_html(&blob.data)
            } else if fmt == RTF {
                strip_rtf(ctx, &blob.data)?
            } else if fmt == MARKDOWN || fmt == TYPST {
                blob.data.to_vec()
            } else {
                return Err(OxiError::unsupported(
                    "E-OFFICE-STRIP",
                    format!("metadata stripping is not available for {fmt} files"),
                ));
            };
            let mut stripped = Blob::new(data, fmt);
            if let Some(name) = blob.name {
                stripped = stripped.named(name);
            }
            out.push(Value::Bytes(stripped));
        }
        Ok(out)
    }
}

const EMPTY_CORE: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" \
xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" \
xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"/>";

const EMPTY_APP: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\">\
<Application>Oxibench</Application></Properties>";

const EMPTY_CUSTOM: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties\"/>";

/// ODF dates of comments and tracked changes.
const ODF_DATES: [&str; 2] = ["dc:date", "meta:date-string"];

const EMPTY_META: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
<office:document-meta xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
xmlns:meta=\"urn:oasis:names:tc:opendocument:xmlns:meta:1.0\"><office:meta>\
<meta:generator>Oxibench</meta:generator></office:meta></office:document-meta>";

/// Preview pictures of the first page, which keep showing what was there.
fn is_thumbnail(name: &str) -> bool {
    let n = name.trim_start_matches('/').to_ascii_lowercase();
    n.starts_with("docprops/thumbnail.") || n.starts_with("thumbnails/")
}

fn strip_zip(ctx: &Ctx, data: &Bytes, what: &str) -> Result<Vec<u8>> {
    let mut c = Container::open(ctx, data, what)?;
    let names = c.names().to_vec();
    let mut z = ZipOut::new();
    if names.iter().any(|n| n.eq_ignore_ascii_case("mimetype")) {
        let bytes = c.read(ctx, "mimetype")?.unwrap_or_default();
        z.add_stored("mimetype", &bytes)?;
    }
    for name in &names {
        if name.ends_with('/') || name.eq_ignore_ascii_case("mimetype") || is_thumbnail(name) {
            continue;
        }
        ctx.check_cancelled()?;
        let bytes = c.read(ctx, name)?.unwrap_or_default();
        let rewritten = rewrite_part(name, &bytes)?;
        z.add(name, &rewritten)?;
    }
    z.finish()
}

fn rewrite_part(name: &str, data: &[u8]) -> Result<Vec<u8>> {
    let n = name.trim_start_matches('/').to_ascii_lowercase();
    let fixed = match n.as_str() {
        "docprops/core.xml" => Some(EMPTY_CORE),
        "docprops/app.xml" => Some(EMPTY_APP),
        "docprops/custom.xml" => Some(EMPTY_CUSTOM),
        "meta.xml" => Some(EMPTY_META),
        _ => None,
    };
    if let Some(part) = fixed {
        return Ok(part.as_bytes().to_vec());
    }
    if n.ends_with(".opf") {
        let Ok(text) = std::str::from_utf8(data) else {
            return Ok(data.to_vec());
        };
        return Ok(drop_elements(
            text,
            &[
                "creator",
                "contributor",
                "publisher",
                "description",
                "subject",
            ],
        )
        .into_bytes());
    }
    let what = match n.as_str() {
        "_rels/.rels" => Scrub {
            no_match: Some(("Target", "docprops/thumbnail.")),
            ..Scrub::default()
        },
        "[content_types].xml" => Scrub {
            no_match: Some(("PartName", "docprops/thumbnail.")),
            ..Scrub::default()
        },
        "meta-inf/manifest.xml" => Scrub {
            no_match: Some(("full-path", "thumbnails/")),
            ..Scrub::default()
        },
        // ODT comments lose their text, as DOCX comments do.
        "content.xml" | "styles.xml" => Scrub {
            texts: &[
                "creator",
                "creator-initials",
                "sender-initials",
                "initial-creator",
                "author-name",
                "author-initials",
                "annotation",
            ],
            no_elems: &ODF_DATES,
            ..Scrub::default()
        },
        _ if n.starts_with("word/") && n.ends_with(".xml") => Scrub {
            attrs: &["author", "initials", "userId"],
            // Comment text goes, as before; the comments stay so that the
            // marks in the body still have something to point at.
            texts: if n.starts_with("word/comments") {
                &["t", "delText", "instrText"]
            } else {
                &[]
            },
            no_attrs: &["date", "dateUtc"],
            ..Scrub::default()
        },
        _ => return Ok(data.to_vec()),
    };
    blank(data, &what)
}

/// What to scrub from one part. Attribute names and `texts` ignore prefixes.
#[derive(Default)]
struct Scrub<'a> {
    /// Attributes to empty.
    attrs: &'a [&'a str],
    /// Elements whose text is emptied.
    texts: &'a [&'a str],
    /// Attributes to remove, such as dates, which may not be empty.
    no_attrs: &'a [&'a str],
    /// Elements to remove, by full name.
    no_elems: &'a [&'a str],
    /// Elements to remove when this attribute starts with this (lower case).
    no_match: Option<(&'a str, &'a str)>,
}

/// Apply `what` to an XML part. The rest is written back as read, so ids and
/// the links between parts survive.
fn blank(data: &[u8], what: &Scrub) -> Result<Vec<u8>> {
    let bad = |e: &dyn std::fmt::Display| {
        OxiError::corrupt(
            "E-OFFICE-STRIP-XML",
            format!("cannot remove names from a damaged part: {e}"),
        )
    };
    let gone = |e: &BytesStart<'_>| -> Result<bool> {
        if what.no_elems.contains(&e.name().as_ref()) {
            return Ok(true);
        }
        let Some((key, prefix)) = what.no_match else {
            return Ok(false);
        };
        for a in e.attributes() {
            let a = a.map_err(|e| bad(&e))?;
            let value = a.value.trim_start_matches('/').to_ascii_lowercase();
            if a.key.local_name().as_ref() == key && value.starts_with(prefix) {
                return Ok(true);
            }
        }
        Ok(false)
    };
    let scrub = |e: BytesStart<'_>| -> Result<BytesStart<'static>> {
        let mut new = BytesStart::new(e.name().as_ref().to_string());
        let mut hit = false;
        for a in e.attributes() {
            let a = a.map_err(|e| bad(&e))?;
            let key = a.key.local_name();
            if what.no_attrs.contains(&key.as_ref()) {
                hit = true;
            } else if what.attrs.contains(&key.as_ref()) {
                new.push_attribute((a.key.as_ref(), ""));
                hit = true;
            } else {
                new.push_attribute(a);
            }
        }
        Ok(if hit { new } else { e.into_owned() })
    };
    let xml = std::str::from_utf8(data).map_err(|e| bad(&e))?;
    let mut reader = Reader::from_str(xml);
    let mut out = Writer::new(Vec::new());
    let mut inside = 0u32;
    // Depth inside an element that is being removed.
    let mut skip = 0u32;
    loop {
        let event = match reader.read_event().map_err(|e| bad(&e))? {
            Event::Eof => break,
            Event::Start(e) if skip > 0 || gone(&e)? => {
                skip = skip.saturating_add(1);
                continue;
            }
            Event::End(_) if skip > 0 => {
                skip -= 1;
                continue;
            }
            _ if skip > 0 => continue,
            Event::Empty(e) if gone(&e)? => continue,
            Event::Start(e) => {
                if inside > 0 || what.texts.contains(&e.local_name().as_ref()) {
                    inside = inside.saturating_add(1);
                }
                Event::Start(scrub(e)?)
            }
            Event::Empty(e) => Event::Empty(scrub(e)?),
            Event::End(e) => {
                inside = inside.saturating_sub(1);
                Event::End(e)
            }
            Event::Text(_) | Event::CData(_) | Event::GeneralRef(_) if inside > 0 => continue,
            other => other,
        };
        out.write_event(event).map_err(|e| bad(&e))?;
    }
    Ok(out.into_inner())
}

fn strip_rtf(ctx: &Ctx, data: &Bytes) -> Result<Vec<u8>> {
    let mut doc = crate::rtf::decode(ctx, data)?;
    doc.meta = Meta::default();
    let mut c = ctx.clone();
    c.strip_metadata = true;
    crate::rtf::encode(&c, &doc)
}

fn strip_html(data: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(data);
    let without_meta = drop_meta_tags(&text);
    empty_title(&without_meta).into_bytes()
}

const META_NAMES: &[&str] = &[
    "author",
    "description",
    "keywords",
    "generator",
    "application-name",
    "dc.creator",
    "dc.subject",
    "dcterms.created",
    "dcterms.modified",
];

fn drop_meta_tags(html: &str) -> String {
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let rest = html.get(i..).unwrap_or("");
            let lower = rest
                .get(..rest.len().min(16))
                .unwrap_or("")
                .to_ascii_lowercase();
            if lower.starts_with("<meta")
                && let Some(end) = rest.find('>')
            {
                let tag = rest.get(..=end).unwrap_or("");
                if meta_is_identity(tag) {
                    i += end + 1;
                    continue;
                }
            }
        }
        let ch = html[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn meta_is_identity(tag: &str) -> bool {
    let lower = tag.to_ascii_lowercase();
    META_NAMES.iter().any(|n| {
        lower.contains(&format!("name=\"{n}\""))
            || lower.contains(&format!("name='{n}'"))
            || lower.contains(&format!("property=\"{n}\""))
            || lower.contains(&format!("property='{n}'"))
    })
}

fn empty_title(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let Some(start) = lower.find("<title") else {
        return html.to_string();
    };
    let Some(open_end) = html[start..].find('>') else {
        return html.to_string();
    };
    let content = start + open_end + 1;
    let Some(close) = lower[content..].find("</title>") else {
        return html.to_string();
    };
    let mut out = String::with_capacity(html.len());
    out.push_str(&html[..content]);
    out.push_str(&html[content + close..]);
    out
}

/// Remove elements whose local name is in `locals`, including the matching close tag.
fn drop_elements(xml: &str, locals: &[&str]) -> String {
    let bytes = xml.as_bytes();
    let mut out = String::with_capacity(xml.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<'
            && bytes
                .get(i + 1)
                .is_some_and(|c| !matches!(c, b'/' | b'!' | b'?'))
            && let Some(skip) = skip_element(xml, i, locals)
        {
            i = skip;
            continue;
        }
        let ch = xml[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn skip_element(xml: &str, start: usize, locals: &[&str]) -> Option<usize> {
    let bytes = xml.as_bytes();
    let name_end = bytes
        .get(start + 1..)?
        .iter()
        .position(|c| matches!(c, b' ' | b'\t' | b'\n' | b'\r' | b'/' | b'>'))?;
    let raw = xml.get(start + 1..start + 1 + name_end)?;
    let local = raw.rsplit(':').next().unwrap_or(raw);
    if !locals.iter().any(|n| local.eq_ignore_ascii_case(n)) {
        return None;
    }
    let gt = bytes[start..].iter().position(|c| *c == b'>')? + start;
    if gt > start && bytes.get(gt - 1) == Some(&b'/') {
        return Some(gt + 1);
    }
    find_close(xml, gt + 1, local)
}

fn find_close(xml: &str, from: usize, local: &str) -> Option<usize> {
    let bytes = xml.as_bytes();
    let mut i = from;
    let mut depth = 1i32;
    while i < bytes.len() {
        if bytes[i] == b'<' && bytes.get(i + 1) == Some(&b'/') {
            let name_start = i + 2;
            let name_end = bytes
                .get(name_start..)?
                .iter()
                .position(|c| matches!(c, b' ' | b'\t' | b'>'))?;
            let raw = xml.get(name_start..name_start + name_end)?;
            let loc = raw.rsplit(':').next().unwrap_or(raw);
            if loc.eq_ignore_ascii_case(local) {
                depth -= 1;
                if depth == 0 {
                    let gt = bytes[i..].iter().position(|c| *c == b'>')? + i;
                    return Some(gt + 1);
                }
            }
        } else if bytes[i] == b'<'
            && bytes
                .get(i + 1)
                .is_some_and(|c| !matches!(c, b'/' | b'!' | b'?'))
        {
            let name_start = i + 1;
            let name_end = bytes
                .get(name_start..)?
                .iter()
                .position(|c| matches!(c, b' ' | b'\t' | b'\n' | b'/' | b'>'))?;
            let raw = xml.get(name_start..name_start + name_end)?;
            let loc = raw.rsplit(':').next().unwrap_or(raw);
            let gt = bytes[i..].iter().position(|c| *c == b'>')? + i;
            let self_close = gt > i && bytes.get(gt - 1) == Some(&b'/');
            if loc.eq_ignore_ascii_case(local) && !self_close {
                depth += 1;
            }
            i = gt + 1;
            continue;
        }
        i += 1;
    }
    None
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use oxi_core::ir::{Block, Doc, Inline, ParaStyle};
    use std::sync::Arc;

    fn ctx() -> Ctx {
        let mut reg = Registry::new();
        crate::register(&mut reg);
        Ctx::new(Arc::new(reg))
    }

    fn run(blob: Blob) -> Result<Blob> {
        let c = ctx();
        let tool = c.registry.get("office.strip").unwrap();
        let out = tool.run(&c, vec![Value::Bytes(blob)], &Options::empty())?;
        out.into_iter().next().unwrap().into_blob()
    }

    fn authored() -> Doc {
        Doc {
            meta: Meta {
                title: Some("Secret Title".into()),
                author: Some("Secret Author".into()),
                subject: Some("Secret Subject".into()),
                ..Meta::default()
            },
            blocks: vec![Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::plain("Hello body")],
            }],
            ..Doc::default()
        }
    }

    #[test]
    fn docx_strip_drops_author_and_keeps_text() {
        let c = ctx();
        let bytes = crate::docx::write::encode(&c, &authored()).unwrap();
        let out = run(Blob::new(bytes, DOCX).named("sample.docx")).unwrap();
        let doc = crate::docx::read::decode(&c, &out.data).unwrap();
        assert!(doc.meta.author.is_none());
        assert!(doc.meta.title.is_none());
        assert!(doc.plain_text().contains("Hello body"));
        assert!(!String::from_utf8_lossy(&out.data).contains("Secret Author"));
    }

    fn parts(data: Vec<u8>) -> Vec<(String, String)> {
        let c = ctx();
        let mut z = Container::open(&c, &Bytes::from(data), "docx").unwrap();
        let names = z.names().to_vec();
        names
            .into_iter()
            .map(|n| {
                let bytes = z.read(&c, &n).unwrap().unwrap();
                (n, String::from_utf8(bytes).unwrap())
            })
            .collect()
    }

    #[test]
    fn docx_strip_blanks_names_on_comments_and_tracked_changes() {
        let c = ctx();
        let plain = crate::docx::write::encode(&c, &authored()).unwrap();
        let mut z = ZipOut::new();
        for (name, text) in parts(plain) {
            let text = text.replace(
                "</w:body>",
                r#"<w:p><w:ins w:id="7" w:author="Mallory"><w:r><w:t>Added</w:t></w:r></w:ins></w:p></w:body>"#,
            );
            z.add(&name, text.as_bytes()).unwrap();
        }
        for (name, text) in [
            (
                "word/comments.xml",
                r#"<w:comments xmlns:w="w"><w:comment w:id="0" w:date="2031-05-06T07:08:09Z" w:author="Mallory" w:initials="MAL"><w:p><w:r><w:t>Private note</w:t></w:r></w:p></w:comment></w:comments>"#,
            ),
            (
                "word/people.xml",
                r#"<w15:people xmlns:w15="w"><w15:person w15:author="Mallory"><w15:presenceInfo w15:providerId="AD" w15:userId="S::mallory@example.com"/></w15:person></w15:people>"#,
            ),
            (
                "word/header9.xml",
                r#"<w:hdr xmlns:w="w"><w:p><w:del w:id="8" w:author="Mallory"/></w:p></w:hdr>"#,
            ),
        ] {
            z.add(name, text.as_bytes()).unwrap();
        }
        let out = run(Blob::new(z.finish().unwrap(), DOCX)).unwrap();
        let all = parts(out.data.to_vec());
        for (name, text) in &all {
            for secret in ["Mallory", "mallory@", "MAL\"", "Private note", "2031"] {
                assert!(!text.contains(secret), "{name}: {text}");
            }
        }
        let part = |n: &str| &all.iter().find(|(name, _)| name == n).unwrap().1;
        assert!(part("word/comments.xml").contains(r#"w:id="0""#));
        assert!(part("word/header9.xml").contains(r#"w:id="8""#));
        let doc = crate::docx::read::decode(&c, &out.data).unwrap();
        assert!(doc.plain_text().contains("Added"));
    }

    #[test]
    fn strip_removes_thumbnails_and_odt_comment_text() {
        let mut z = ZipOut::new();
        for (name, text) in [
            ("docProps/thumbnail.jpeg", "PIXELS"),
            ("Thumbnails/thumbnail.png", "PIXELS"),
            (
                "_rels/.rels",
                r#"<Relationships xmlns="r"><Relationship Id="rId1" Type="officeDocument" Target="word/document.xml"/><Relationship Id="rId9" Type="thumbnail" Target="/docProps/thumbnail.jpeg"/></Relationships>"#,
            ),
            (
                "[Content_Types].xml",
                r#"<Types xmlns="t"><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/docProps/thumbnail.jpeg" ContentType="image/jpeg"/></Types>"#,
            ),
            (
                "META-INF/manifest.xml",
                r#"<manifest:manifest xmlns:manifest="m"><manifest:file-entry manifest:full-path="content.xml"/><manifest:file-entry manifest:full-path="Thumbnails/thumbnail.png" manifest:media-type="image/png"/><manifest:file-entry manifest:full-path="Thumbnails/"><x/></manifest:file-entry></manifest:manifest>"#,
            ),
            (
                "content.xml",
                r#"<office:document-content xmlns:office="o" xmlns:dc="d" xmlns:text="t"><text:date>Kept date</text:date><office:annotation><dc:creator>Mallory</dc:creator><dc:date>2031-05-06T07:08:09</dc:date><text:p>Note body</text:p></office:annotation><text:author-name>Mallory</text:author-name></office:document-content>"#,
            ),
        ] {
            z.add(name, text.as_bytes()).unwrap();
        }
        let out = run(Blob::new(z.finish().unwrap(), ODT)).unwrap();
        let all = parts(out.data.to_vec());
        for (name, text) in &all {
            for secret in ["humbnail", "PIXELS", "Mallory", "2031", "Note body"] {
                assert!(
                    !name.contains(secret) && !text.contains(secret),
                    "{name}: {text}"
                );
            }
        }
        let part = |n: &str| &all.iter().find(|(name, _)| name == n).unwrap().1;
        assert!(part("_rels/.rels").contains("word/document.xml"));
        assert!(part("META-INF/manifest.xml").contains("content.xml"));
        assert!(part("content.xml").contains("Kept date"));
        assert!(part("content.xml").contains("<office:annotation>"));
    }

    #[test]
    fn strip_refuses_a_part_it_cannot_read() {
        let mut z = ZipOut::new();
        z.add("word/people.xml", b"<a w:author='Mallory'></b>")
            .unwrap();
        let err = run(Blob::new(z.finish().unwrap(), DOCX)).unwrap_err();
        assert_eq!(err.code, "E-OFFICE-STRIP-XML");
    }

    #[test]
    fn html_strip_drops_meta_and_title() {
        let html = b"<html><head><title>Secret Title</title>\
<meta name=\"author\" content=\"Secret Author\"><meta name=\"description\" content=\"Secret Subject\"></head>\
<body><p>Hello body</p></body></html>";
        let out = run(Blob::new(html.to_vec(), HTML)).unwrap();
        let text = String::from_utf8(out.data.to_vec()).unwrap();
        assert!(!text.to_ascii_lowercase().contains("secret author"));
        assert!(!text.contains("Secret Title"));
        assert!(text.contains("Hello body"));
        let c = ctx();
        let doc = crate::html::decode(&c, &out.data).unwrap();
        assert!(doc.meta.author.is_none());
        assert!(doc.plain_text().contains("Hello body"));
    }

    #[test]
    fn garbage_docx_is_rejected() {
        let err = run(Blob::new(b"this is not a zip".to_vec(), DOCX)).unwrap_err();
        assert!(err.code.starts_with("E-OFFICE-"), "{}", err.code);
    }
}
