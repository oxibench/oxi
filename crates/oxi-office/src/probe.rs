//! The office prober: structure, metadata and security flags for DOCX, ODT,
//! RTF, EPUB, HTML and Markdown. Reads only what it needs; never decodes
//! images and never fetches anything.

use crate::container::Container;
use crate::xml::{self, Element};
use oxi_core::format::{DOCX, EPUB, FormatId, HTML, MARKDOWN, ODT, RTF};
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, ProbeReport, Prober, Result};
use serde_json::{Map, Value as Json, json};

/// Most external targets listed in a report.
const MAX_LISTED: usize = 50;

/// Prober for the office family.
pub struct OfficeProber;

impl Prober for OfficeProber {
    fn formats(&self) -> &'static [FormatId] {
        &[DOCX, ODT, RTF, EPUB, HTML, MARKDOWN, crate::doc::DOC]
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let format = report.format_id().or(blob.format);
        let mut d = Map::new();
        let result = match format {
            Some(f) if f == DOCX => probe_docx(ctx, blob, report, &mut d),
            Some(f) if f == ODT => probe_odt(ctx, blob, report, &mut d),
            Some(f) if f == EPUB => probe_epub(ctx, blob, report, &mut d),
            Some(f) if f == RTF => probe_rtf(ctx, blob, report, &mut d),
            Some(f) if f == HTML => probe_html(ctx, blob, report, &mut d),
            Some(f) if f == MARKDOWN => probe_markdown(ctx, blob, report, &mut d),
            Some(f) if f == crate::doc::DOC => probe_doc(ctx, blob, report, &mut d),
            _ => Ok(()),
        };
        if let Err(e) = result {
            if e.code == "E-OFFICE-PATH-TRAVERSAL" {
                report.flag(flags::PATH_TRAVERSAL);
                d.insert(
                    "refused".into(),
                    json!("an entry name escapes the container"),
                );
            } else if e.code == "E-LIMIT-RATIO" || e.code == "E-LIMIT-DECOMPRESSED" {
                report.flag(flags::ZIP_BOMB_RATIO);
                d.insert("refused".into(), json!(e.message));
            } else {
                return Err(e);
            }
        }
        report.set_details("office", Json::Object(d));
        Ok(())
    }
}

fn set_opt(d: &mut Map<String, Json>, key: &str, v: Option<impl Into<Json>>) {
    if let Some(v) = v {
        d.insert(key.to_string(), v.into());
    }
}

fn is_remote(url: &str) -> bool {
    let l = url.trim().to_ascii_lowercase();
    l.starts_with("http:")
        || l.starts_with("https:")
        || l.starts_with("ftp:")
        || l.starts_with("//")
        || l.starts_with("file:")
        || l.starts_with("\\\\")
        || l.starts_with("smb:")
}

fn child_text(e: &Element, name: &str) -> Option<String> {
    e.elems()
        .find(|c| c.name == name || c.local() == name)
        .map(|c| c.text().trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Page count recorded in a DOCX (`docProps/app.xml`) or ODT (`meta.xml`), if any.
pub fn recorded_pages(ctx: &Ctx, format: FormatId, data: &oxi_core::Bytes) -> Option<u64> {
    let mut c = Container::open(ctx, data, "office").ok()?;
    if format == DOCX {
        let app = c.read(ctx, "docProps/app.xml").ok()??;
        let root = xml::parse(ctx, &app, "docProps/app.xml").ok()?;
        child_text(&root, "Pages")?.parse().ok()
    } else if format == ODT {
        let meta = c.read(ctx, "meta.xml").ok()??;
        let root = xml::parse(ctx, &meta, "meta.xml").ok()?;
        root.find("meta:document-statistic")?
            .attr("meta:page-count")?
            .parse()
            .ok()
    } else {
        None
    }
}

fn probe_docx(
    ctx: &Ctx,
    blob: &Blob,
    report: &mut ProbeReport,
    d: &mut Map<String, Json>,
) -> Result<()> {
    if blob.data.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
        report.flag(flags::ENCRYPTED);
        d.insert("container".into(), json!("ole"));
        return Ok(());
    }
    let mut c = Container::open(ctx, &blob.data, "DOCX")?;
    let names: Vec<String> = c.names().to_vec();
    let lower: Vec<String> = names.iter().map(|n| n.to_ascii_lowercase()).collect();
    let macros = lower
        .iter()
        .any(|n| n.ends_with("vbaproject.bin") || n.ends_with("vbadata.xml"));
    let ct = c.read(ctx, "[Content_Types].xml")?.unwrap_or_default();
    let macro_enabled = String::from_utf8_lossy(&ct)
        .to_ascii_lowercase()
        .contains("macroenabled");
    if macros || macro_enabled {
        report.flag(flags::MACROS);
    }
    d.insert("macros".into(), json!(macros || macro_enabled));

    let embedded: Vec<&String> = names
        .iter()
        .filter(|n| n.to_ascii_lowercase().starts_with("word/embeddings/"))
        .collect();
    if !embedded.is_empty() {
        report.flag(flags::EMBEDDED_FILES);
    }
    d.insert("embedded_objects".into(), json!(embedded.len()));
    d.insert(
        "images".into(),
        json!(
            names
                .iter()
                .filter(|n| n.starts_with("word/media/"))
                .count()
        ),
    );

    // External relationships in every part.
    let mut hyperlinks = 0u64;
    let mut refs: Vec<Json> = Vec::new();
    let mut ref_count = 0u64;
    for name in names.iter().filter(|n| n.ends_with(".rels")) {
        ctx.check_cancelled()?;
        let Some(data) = c.read(ctx, name)? else {
            continue;
        };
        let root = xml::parse(ctx, &data, name)?;
        for r in root.elems().filter(|e| e.local() == "Relationship") {
            if !r
                .attr("TargetMode")
                .is_some_and(|m| m.eq_ignore_ascii_case("external"))
            {
                continue;
            }
            let kind = r
                .attr("Type")
                .unwrap_or_default()
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_string();
            if kind == "hyperlink" {
                hyperlinks += 1;
                continue;
            }
            ref_count += 1;
            if refs.len() < MAX_LISTED {
                refs.push(json!({"kind": kind, "target": r.attr("Target").unwrap_or_default()}));
            }
        }
    }
    if ref_count > 0 {
        report.flag(flags::EXTERNAL_REFS);
    }
    d.insert("hyperlinks".into(), json!(hyperlinks));
    d.insert("external_refs".into(), json!(ref_count));
    if !refs.is_empty() {
        d.insert("external_targets".into(), Json::Array(refs));
    }

    if let Some(app) = c.read(ctx, "docProps/app.xml")? {
        let root = xml::parse(ctx, &app, "docProps/app.xml")?;
        set_opt(
            d,
            "pages",
            child_text(&root, "Pages").and_then(|p| p.parse::<u64>().ok()),
        );
        set_opt(
            d,
            "words",
            child_text(&root, "Words").and_then(|p| p.parse::<u64>().ok()),
        );
        set_opt(d, "application", child_text(&root, "Application"));
        set_opt(d, "template", child_text(&root, "Template"));
    }
    if let Some(core) = c.read(ctx, "docProps/core.xml")? {
        let root = xml::parse(ctx, &core, "docProps/core.xml")?;
        set_opt(d, "title", child_text(&root, "dc:title"));
        set_opt(d, "author", child_text(&root, "dc:creator"));
        set_opt(d, "last_modified_by", child_text(&root, "lastModifiedBy"));
        set_opt(d, "created", child_text(&root, "dcterms:created"));
        set_opt(d, "modified", child_text(&root, "dcterms:modified"));
    }
    let main = crate::docx::read::main_part(ctx, &mut c)?;
    d.insert("main_part".into(), json!(main));
    d.insert(
        "tracked_changes".into(),
        json!(
            c.read(ctx, &main)?
                .is_some_and(|x| { contains(&x, b"<w:ins ") || contains(&x, b"<w:del ") })
        ),
    );
    Ok(())
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}

fn probe_odt(
    ctx: &Ctx,
    blob: &Blob,
    report: &mut ProbeReport,
    d: &mut Map<String, Json>,
) -> Result<()> {
    let mut c = Container::open(ctx, &blob.data, "ODT")?;
    let names: Vec<String> = c.names().to_vec();
    let macros = names.iter().any(|n| {
        let l = n.to_ascii_lowercase();
        (l.starts_with("basic/") || l.starts_with("scripts/"))
            && !l.ends_with('/')
            && !l.ends_with("script-lc.xml")
            && !l.ends_with("dialog-lc.xml")
    });
    let content = c.read(ctx, "content.xml")?.unwrap_or_default();
    let event_scripts = contains(&content, b"script:event-listener");
    if macros || event_scripts {
        report.flag(flags::MACROS);
    }
    d.insert("macros".into(), json!(macros || event_scripts));
    let objects = names
        .iter()
        .filter(|n| {
            n.starts_with("Object ") && n.ends_with("content.xml")
                || n.ends_with(".ole")
                || n.ends_with(".bin")
        })
        .count();
    if objects > 0 {
        report.flag(flags::EMBEDDED_FILES);
    }
    d.insert("embedded_objects".into(), json!(objects));
    d.insert(
        "images".into(),
        json!(names.iter().filter(|n| n.starts_with("Pictures/")).count()),
    );
    if !content.is_empty() {
        let root = xml::parse(ctx, &content, "content.xml")?;
        let mut hyperlinks = 0u64;
        let mut ext = 0u64;
        let mut refs = Vec::new();
        for e in root.descendants() {
            let Some(href) = e.attr("xlink:href") else {
                continue;
            };
            if e.name == "text:a" || e.name == "draw:a" {
                hyperlinks += 1;
            } else if is_remote(href) {
                ext += 1;
                if refs.len() < MAX_LISTED {
                    refs.push(json!({"kind": e.local(), "target": href}));
                }
            }
        }
        if ext > 0 {
            report.flag(flags::EXTERNAL_REFS);
        }
        d.insert("hyperlinks".into(), json!(hyperlinks));
        d.insert("external_refs".into(), json!(ext));
        if !refs.is_empty() {
            d.insert("external_targets".into(), Json::Array(refs));
        }
    }
    if let Some(meta) = c.read(ctx, "meta.xml")? {
        let root = xml::parse(ctx, &meta, "meta.xml")?;
        if let Some(m) = root.child("office:meta") {
            if let Some(s) = m.child("meta:document-statistic") {
                let n = |a: &str| s.attr(a).and_then(|v| v.parse::<u64>().ok());
                set_opt(d, "pages", n("meta:page-count"));
                set_opt(d, "words", n("meta:word-count"));
            }
            set_opt(d, "title", child_text(m, "dc:title"));
            set_opt(d, "author", child_text(m, "meta:initial-creator"));
            set_opt(d, "last_modified_by", child_text(m, "dc:creator"));
            set_opt(d, "application", child_text(m, "meta:generator"));
            set_opt(d, "created", child_text(m, "meta:creation-date"));
            set_opt(d, "modified", child_text(m, "dc:date"));
        }
    }
    Ok(())
}

fn probe_epub(
    ctx: &Ctx,
    blob: &Blob,
    report: &mut ProbeReport,
    d: &mut Map<String, Json>,
) -> Result<()> {
    let mut c = Container::open(ctx, &blob.data, "EPUB")?;
    let container = c.require(ctx, "META-INF/container.xml", "EPUB")?;
    let root = xml::parse(ctx, &container, "META-INF/container.xml")?;
    let opf_path = root
        .descendants()
        .into_iter()
        .find(|e| e.local() == "rootfile")
        .and_then(|e| e.attr("full-path"))
        .map(|p| p.trim_start_matches('/').to_string());
    d.insert(
        "encrypted_resources".into(),
        json!(c.has("META-INF/encryption.xml")),
    );
    if c.has("META-INF/encryption.xml") {
        report.flag(flags::ENCRYPTED);
    }
    let Some(opf_path) = opf_path else {
        return Ok(());
    };
    let opf_data = c.require(ctx, &opf_path, "EPUB")?;
    let opf = xml::parse(ctx, &opf_data, &opf_path)?;
    if let Some(md) = opf.elems().find(|e| e.local() == "metadata") {
        set_opt(d, "title", child_text(md, "dc:title"));
        set_opt(d, "author", child_text(md, "dc:creator"));
        set_opt(d, "language", child_text(md, "dc:language"));
        set_opt(d, "publisher", child_text(md, "dc:publisher"));
    }
    let items: Vec<&Element> = opf
        .elems()
        .find(|e| e.local() == "manifest")
        .map(|m| m.elems().filter(|e| e.local() == "item").collect())
        .unwrap_or_default();
    let mut scripted = false;
    let mut remote = Vec::new();
    let mut images = 0u64;
    let mut other = 0u64;
    for it in &items {
        let mt = it.attr("media-type").unwrap_or_default();
        let href = it.attr("href").unwrap_or_default();
        if it
            .attr("properties")
            .is_some_and(|p| p.split_whitespace().any(|x| x == "scripted"))
            || mt.contains("javascript")
        {
            scripted = true;
        }
        if is_remote(href) && remote.len() < MAX_LISTED {
            remote.push(json!(href));
        }
        if mt.starts_with("image/") {
            images += 1;
        } else if !(mt.contains("html")
            || mt.contains("css")
            || mt.contains("font")
            || mt.contains("ncx")
            || mt.contains("smil")
            || mt.starts_with("audio/")
            || mt.starts_with("video/")
            || mt.contains("javascript"))
        {
            other += 1;
        }
    }
    if scripted {
        report.flag(flags::JAVASCRIPT);
    }
    if !remote.is_empty() {
        report.flag(flags::EXTERNAL_REFS);
        d.insert("external_targets".into(), Json::Array(remote.clone()));
    }
    if other > 0 {
        report.flag(flags::EMBEDDED_FILES);
    }
    let spine = opf
        .elems()
        .find(|e| e.local() == "spine")
        .map_or(0, |s| s.elems().filter(|e| e.local() == "itemref").count());
    d.insert("chapters".into(), json!(spine));
    d.insert("images".into(), json!(images));
    d.insert("scripted".into(), json!(scripted));
    d.insert("external_refs".into(), json!(remote.len()));
    d.insert("embedded_objects".into(), json!(other));
    d.insert("macros".into(), json!(false));
    Ok(())
}

fn probe_rtf(
    ctx: &Ctx,
    blob: &Blob,
    report: &mut ProbeReport,
    d: &mut Map<String, Json>,
) -> Result<()> {
    let info = crate::rtf::probe_info(ctx, &blob.data)?;
    if info.objects > 0 {
        report.flag(flags::EMBEDDED_FILES);
    }
    if info.linked > 0 {
        report.flag(flags::EXTERNAL_REFS);
    }
    set_opt(d, "pages", info.pages);
    set_opt(d, "title", info.title);
    set_opt(d, "author", info.author);
    set_opt(d, "last_modified_by", info.operator);
    d.insert("embedded_objects".into(), json!(info.objects));
    d.insert("external_refs".into(), json!(info.linked));
    d.insert("hyperlinks".into(), json!(info.hyperlinks));
    d.insert("images".into(), json!(info.pictures));
    d.insert("macros".into(), json!(false));
    Ok(())
}

fn probe_doc(
    ctx: &Ctx,
    blob: &Blob,
    report: &mut ProbeReport,
    d: &mut Map<String, Json>,
) -> Result<()> {
    let (meta, macros, encrypted) = crate::doc::probe_info(ctx, &blob.data)?;
    if macros {
        report.flag(flags::MACROS);
    }
    if encrypted {
        report.flag(flags::ENCRYPTED);
    }
    set_opt(d, "title", meta.title);
    set_opt(d, "author", meta.author);
    set_opt(d, "subject", meta.subject);
    d.insert("macros".into(), json!(macros));
    d.insert("encrypted".into(), json!(encrypted));
    Ok(())
}

fn probe_html(
    ctx: &Ctx,
    blob: &Blob,
    report: &mut ProbeReport,
    d: &mut Map<String, Json>,
) -> Result<()> {
    let text = crate::txt::decode_bytes(ctx, &blob.data);
    let root = crate::html::parse_html(ctx, &text)?;
    let mut scripts = 0u64;
    let mut handlers = 0u64;
    let mut hyperlinks = 0u64;
    let mut images = 0u64;
    let mut embedded = 0u64;
    let mut refs = Vec::new();
    let mut ref_count = 0u64;
    let mut title = None;
    let mut author = None;
    for e in root.descendants() {
        let tag = e.name.to_ascii_lowercase();
        if e.attrs
            .iter()
            .any(|(k, _)| k.to_ascii_lowercase().starts_with("on"))
        {
            handlers += 1;
        }
        if e.attrs.iter().any(|(_, v)| {
            v.trim_start()
                .to_ascii_lowercase()
                .starts_with("javascript:")
        }) {
            handlers += 1;
        }
        match tag.as_str() {
            "script" => scripts += 1,
            "title" if title.is_none() => {
                title = Some(e.text().trim().to_string()).filter(|s| !s.is_empty())
            }
            "meta" => {
                if e.attr("name")
                    .is_some_and(|n| n.eq_ignore_ascii_case("author"))
                {
                    author = e.attr("content").map(str::to_string);
                }
            }
            "a" if e.attr("href").is_some() => hyperlinks += 1,
            "object" | "embed" | "applet" => embedded += 1,
            _ => {}
        }
        if tag == "img" {
            images += 1;
        }
        let src = match tag.as_str() {
            "img" | "script" | "iframe" | "frame" | "audio" | "video" | "source" | "embed"
            | "input" | "track" => e.attr("src"),
            "link" => e.attr("href"),
            "object" => e.attr("data"),
            _ => None,
        };
        if let Some(src) = src.filter(|s| is_remote(s)) {
            ref_count += 1;
            if refs.len() < MAX_LISTED {
                refs.push(json!({"kind": tag, "target": src}));
            }
        }
    }
    if scripts > 0 || handlers > 0 {
        report.flag(flags::JAVASCRIPT);
    }
    if ref_count > 0 {
        report.flag(flags::EXTERNAL_REFS);
    }
    if embedded > 0 {
        report.flag(flags::EMBEDDED_FILES);
    }
    set_opt(d, "title", title);
    set_opt(d, "author", author);
    d.insert("scripts".into(), json!(scripts));
    d.insert("event_handlers".into(), json!(handlers));
    d.insert("hyperlinks".into(), json!(hyperlinks));
    d.insert("images".into(), json!(images));
    d.insert("embedded_objects".into(), json!(embedded));
    d.insert("external_refs".into(), json!(ref_count));
    if !refs.is_empty() {
        d.insert("external_targets".into(), Json::Array(refs));
    }
    d.insert("macros".into(), json!(false));
    Ok(())
}

fn probe_markdown(
    ctx: &Ctx,
    blob: &Blob,
    report: &mut ProbeReport,
    d: &mut Map<String, Json>,
) -> Result<()> {
    let doc = crate::markdown::decode(ctx, &blob.data)?;
    let text = crate::txt::decode_bytes(ctx, &blob.data).to_ascii_lowercase();
    let scripts = text.matches("<script").count();
    if scripts > 0 {
        report.flag(flags::JAVASCRIPT);
    }
    // Remote images are dropped by the decoder; count them in the source.
    let mut remote = 0u64;
    let mut links = 0u64;
    let mut rest = text.as_str();
    while let Some(i) = rest.find("](") {
        let after = rest.get(i + 2..).unwrap_or_default();
        let is_image = rest.get(..i).is_some_and(|b| {
            b.rfind("![")
                .is_some_and(|s| !b.get(s..).unwrap_or_default().contains(']'))
        });
        if is_image && is_remote(after) {
            remote += 1;
        } else if !is_image {
            links += 1;
        }
        rest = after;
    }
    if remote > 0 {
        report.flag(flags::EXTERNAL_REFS);
    }
    let stats = crate::tools::doc_stats(&doc, None);
    set_opt(d, "title", doc.meta.title.clone());
    set_opt(d, "author", doc.meta.author.clone());
    d.insert("words".into(), stats["words"].clone());
    d.insert("headings".into(), stats["headings"].clone());
    d.insert("hyperlinks".into(), json!(links));
    d.insert("images".into(), json!(doc.resources.len()));
    d.insert("external_refs".into(), json!(remote));
    d.insert("scripts".into(), json!(scripts));
    d.insert("embedded_objects".into(), json!(0));
    d.insert("macros".into(), json!(false));
    Ok(())
}

/// Helpers for tests elsewhere in the crate.
#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
pub mod tests_support {
    use std::io::{Cursor, Read, Write};

    /// Re-pack a ZIP, replacing or adding entries.
    pub fn repack(zip_bytes: &[u8], replace: &[(&str, &[u8])]) -> Vec<u8> {
        let mut a = zip::ZipArchive::new(Cursor::new(zip_bytes.to_vec())).unwrap();
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for i in 0..a.len() {
            let mut f = a.by_index(i).unwrap();
            let name = f.name().unwrap().to_string();
            if replace.iter().any(|(n, _)| *n == name) {
                continue;
            }
            let mut buf = Vec::new();
            f.read_to_end(&mut buf).unwrap();
            w.start_file(name, opts).unwrap();
            w.write_all(&buf).unwrap();
        }
        for (n, data) in replace {
            w.start_file(*n, opts).unwrap();
            w.write_all(data).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    /// A DOCX with `Pages` recorded in `docProps/app.xml`.
    pub fn with_app_pages(docx: &[u8], pages: u64) -> Vec<u8> {
        let app = format!(
            "<?xml version=\"1.0\"?><Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\"><Application>Test</Application><Pages>{pages}</Pages></Properties>"
        );
        repack(docx, &[("docProps/app.xml", app.as_bytes())])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::{Bytes, Detection, Registry};
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    fn run(format: FormatId, data: Vec<u8>) -> Result<ProbeReport> {
        let blob = Blob::new(data, format);
        let mut report = ProbeReport::new(
            Detection {
                format,
                confidence: 1.0,
                ext_mismatch: false,
            },
            blob.data.len() as u64,
        );
        OfficeProber.probe(&ctx(), &blob, &mut report)?;
        Ok(report)
    }

    fn sample_docx() -> Vec<u8> {
        let doc = oxi_core::ir::Doc {
            meta: oxi_core::ir::Meta {
                author: Some("Ada".into()),
                ..Default::default()
            },
            ..Default::default()
        };
        crate::docx::write::encode(&ctx(), &doc).unwrap()
    }

    #[test]
    fn docx_flags_macros_embeds_and_external_template() {
        let base = sample_docx();
        let rels = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="http://evil.example/t.dotm" TargetMode="External"/></Relationships>"#;
        let data = tests_support::repack(
            &base,
            &[
                ("word/vbaProject.bin", b"x"),
                ("word/embeddings/oleObject1.bin", b"y"),
                ("word/_rels/settings.xml.rels", rels),
            ],
        );
        let r = run(DOCX, data).unwrap();
        for f in [flags::MACROS, flags::EMBEDDED_FILES, flags::EXTERNAL_REFS] {
            assert!(r.flags.iter().any(|x| x == f), "missing {f}: {:?}", r.flags);
        }
        let d = &r.details["office"];
        assert_eq!(d["author"], json!("Ada"));
        assert_eq!(d["external_refs"], json!(1));
    }

    #[test]
    fn clean_docx_has_no_flags_and_pages_when_recorded() {
        let data = tests_support::with_app_pages(&sample_docx(), 3);
        let r = run(DOCX, data).unwrap();
        assert!(r.flags.is_empty(), "{:?}", r.flags);
        assert_eq!(r.details["office"]["pages"], json!(3));
        assert_eq!(
            recorded_pages(
                &ctx(),
                DOCX,
                &Bytes::from(tests_support::with_app_pages(&sample_docx(), 9))
            ),
            Some(9)
        );
    }

    #[test]
    fn odt_reports_metadata() {
        let doc = oxi_core::ir::Doc {
            meta: oxi_core::ir::Meta {
                author: Some("Grace".into()),
                title: Some("T".into()),
                ..Default::default()
            },
            ..Default::default()
        };
        let data = crate::odt::encode(&ctx(), &doc).unwrap();
        let data = tests_support::repack(&data, &[("Basic/Standard/Module1.xml", b"<x/>")]);
        let r = run(ODT, data).unwrap();
        assert_eq!(r.details["office"]["author"], json!("Grace"));
        assert!(r.flags.iter().any(|f| f == flags::MACROS));
    }

    #[test]
    fn rtf_html_markdown_flags() {
        let rtf = br"{\rtf1{\info{\author Bob}{\nofpages4}}{\object\objemb{\*\objdata 00}}{\field{\*\fldinst INCLUDEPICTURE http://x/y.png}{\fldrslt}}}".to_vec();
        let r = run(RTF, rtf).unwrap();
        assert_eq!(r.details["office"]["pages"], json!(4));
        assert_eq!(r.details["office"]["author"], json!("Bob"));
        assert!(r.flags.iter().any(|f| f == flags::EMBEDDED_FILES));
        assert!(r.flags.iter().any(|f| f == flags::EXTERNAL_REFS));

        let html = b"<html><head><title>Hi</title><script>x()</script></head><body><img src='https://e.x/a.png'><object data='a.swf'></object></body></html>".to_vec();
        let r = run(HTML, html).unwrap();
        for f in [
            flags::JAVASCRIPT,
            flags::EXTERNAL_REFS,
            flags::EMBEDDED_FILES,
        ] {
            assert!(r.flags.iter().any(|x| x == f), "missing {f}");
        }
        assert_eq!(r.details["office"]["title"], json!("Hi"));

        let md = b"# T\n\n![x](https://e.x/a.png) [link](https://e.x)\n".to_vec();
        let r = run(MARKDOWN, md).unwrap();
        assert!(r.flags.iter().any(|f| f == flags::EXTERNAL_REFS));
        assert_eq!(r.details["office"]["hyperlinks"], json!(1));
    }

    #[test]
    fn malformed_inputs() {
        assert!(run(DOCX, b"not a zip".to_vec()).is_err());
        assert!(run(RTF, b"plain".to_vec()).is_err());
        // An encrypted (OLE) document is reported, not refused.
        let r = run(DOCX, vec![0xD0, 0xCF, 0x11, 0xE0, 0, 0]).unwrap();
        assert!(r.flags.iter().any(|f| f == flags::ENCRYPTED));
        // A traversal entry is flagged.
        let evil = tests_support::repack(&sample_docx(), &[("../../x", b"x")]);
        let r = run(DOCX, evil).unwrap();
        assert!(r.flags.iter().any(|f| f == flags::PATH_TRAVERSAL));
    }
}
