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

/// `office.strip`.
pub struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "office.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove author, title, subject, comments and revision metadata from an office file"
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

const EMPTY_COMMENTS: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<w:comments xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"/>";

const EMPTY_META: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
<office:document-meta xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
xmlns:meta=\"urn:oasis:names:tc:opendocument:xmlns:meta:1.0\"><office:meta>\
<meta:generator>Oxibench</meta:generator></office:meta></office:document-meta>";

fn strip_zip(ctx: &Ctx, data: &Bytes, what: &str) -> Result<Vec<u8>> {
    let mut c = Container::open(ctx, data, what)?;
    let names = c.names().to_vec();
    let mut z = ZipOut::new();
    if names.iter().any(|n| n.eq_ignore_ascii_case("mimetype")) {
        let bytes = c.read(ctx, "mimetype")?.unwrap_or_default();
        z.add_stored("mimetype", &bytes)?;
    }
    for name in &names {
        if name.ends_with('/') || name.eq_ignore_ascii_case("mimetype") {
            continue;
        }
        ctx.check_cancelled()?;
        let bytes = c.read(ctx, name)?.unwrap_or_default();
        let rewritten = rewrite_part(name, &bytes);
        z.add(name, &rewritten)?;
    }
    z.finish()
}

fn rewrite_part(name: &str, data: &[u8]) -> Vec<u8> {
    let n = name.trim_start_matches('/').to_ascii_lowercase();
    if n == "docprops/core.xml" {
        return EMPTY_CORE.as_bytes().to_vec();
    }
    if n == "docprops/app.xml" {
        return EMPTY_APP.as_bytes().to_vec();
    }
    if n == "docprops/custom.xml" {
        return EMPTY_CUSTOM.as_bytes().to_vec();
    }
    if n == "word/comments.xml" {
        return EMPTY_COMMENTS.as_bytes().to_vec();
    }
    if n == "meta.xml" {
        return EMPTY_META.as_bytes().to_vec();
    }
    if n.ends_with(".opf") {
        let Ok(text) = std::str::from_utf8(data) else {
            return data.to_vec();
        };
        return drop_elements(
            text,
            &[
                "creator",
                "contributor",
                "publisher",
                "description",
                "subject",
            ],
        )
        .into_bytes();
    }
    data.to_vec()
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
