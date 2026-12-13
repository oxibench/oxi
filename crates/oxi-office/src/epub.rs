//! EPUB codec.
//!
//! Reading follows `META-INF/container.xml` to the package document, reads
//! metadata, and converts every spine document in order (a page break between
//! documents). Images are loaded from inside the book only; remote resources
//! are never fetched. Writing produces EPUB 3 with one XHTML document per
//! page-break-separated chunk, a navigation document, and images as files.

use crate::container::{Container, ZipOut, resolve_path};
use crate::html::{self, Converter, WriteOpts};
use crate::util;
use crate::xml::{self, Writer};
use oxi_core::ir::{Block, Doc, Resource};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::collections::HashMap;

/// EPUB to `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let mut c = Container::open(ctx, data, "EPUB")?;
    let container = c.require(ctx, "META-INF/container.xml", "EPUB")?;
    let root = xml::parse(ctx, &container, "META-INF/container.xml")?;
    let opf_path = root
        .descendants()
        .into_iter()
        .find(|e| e.local() == "rootfile")
        .and_then(|e| e.attr("full-path"))
        .map(|p| p.trim_start_matches('/').to_string())
        .ok_or_else(|| {
            OxiError::corrupt(
                "E-OFFICE-EPUB",
                "the EPUB container names no package document",
            )
        })?;
    let opf_data = c.require(ctx, &opf_path, "EPUB")?;
    let opf = xml::parse(ctx, &opf_data, &opf_path)?;

    let mut doc = Doc::default();
    if let Some(md) = opf.elems().find(|e| e.local() == "metadata") {
        let text = |name: &str| {
            md.elems()
                .find(|e| e.name == name)
                .map(|e| e.text().trim().to_string())
                .filter(|s| !s.is_empty())
        };
        doc.meta.title = text("dc:title");
        doc.meta.author = text("dc:creator");
        doc.meta.language = text("dc:language");
        doc.meta.subject = text("dc:description").or_else(|| text("dc:subject"));
        doc.meta.created = text("dc:date");
    }
    let manifest: HashMap<String, (String, String)> = opf
        .elems()
        .find(|e| e.local() == "manifest")
        .map(|m| {
            m.elems()
                .filter(|e| e.local() == "item")
                .filter_map(|e| {
                    Some((
                        e.attr("id")?.to_string(),
                        (
                            e.attr("href")?.to_string(),
                            e.attr("media-type").unwrap_or_default().to_string(),
                        ),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let spine: Vec<String> = opf
        .elems()
        .find(|e| e.local() == "spine")
        .map(|s| {
            s.elems()
                .filter(|e| e.local() == "itemref")
                .filter(|e| e.attr("linear") != Some("no"))
                .filter_map(|e| e.attr("idref").map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    ctx.limits.check_pages(spine.len() as u64)?;

    let mut resources: Vec<Resource> = Vec::new();
    let mut by_path: HashMap<String, usize> = HashMap::new();
    let mut first = true;
    let total = spine.len() as u64;
    for (n, idref) in spine.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(n as u64, total, "file");
        let Some((href, mime)) = manifest.get(idref) else {
            continue;
        };
        if !(mime.contains("html") || mime.is_empty()) {
            continue;
        }
        let Some(path) = resolve_path(&opf_path, href) else {
            continue;
        };
        let Some(bytes) = c.read(ctx, &path)? else {
            continue;
        };
        let text = crate::txt::decode_bytes(ctx, &bytes);
        let tree = html::parse_html(ctx, &text)?;
        let mut warned = false;
        let chapter_path = path.clone();
        let blocks = {
            let c_ref = &mut c;
            let res = &mut resources;
            let seen = &mut by_path;
            let mut resolve = |src: &str, _name: &str| -> Result<Option<usize>> {
                if let Some((mime, data)) = util::decode_data_uri(src) {
                    let index = res.len();
                    res.push(Resource {
                        name: format!("image{}.{}", index + 1, util::ext_for(&mime)),
                        mime,
                        data: Bytes::from(data),
                    });
                    return Ok(Some(index));
                }
                if src.contains("://") || src.starts_with("//") {
                    if !warned {
                        warned = true;
                        ctx.warn(
                            "W-OFFICE-REMOTE-RESOURCE",
                            "the book references remote images; they were not fetched",
                        );
                    }
                    return Ok(None);
                }
                let Some(p) = resolve_path(&chapter_path, src) else {
                    return Ok(None);
                };
                if let Some(i) = seen.get(&p) {
                    return Ok(Some(*i));
                }
                let Some(data) = c_ref.read(ctx, &p)? else {
                    return Ok(None);
                };
                let index = res.len();
                let name = util::basename(&p).to_string();
                res.push(Resource {
                    mime: util::mime_for(&name).to_string(),
                    name,
                    data: Bytes::from(data),
                });
                seen.insert(p, index);
                Ok(Some(index))
            };
            let mut conv = Converter::new(ctx, &mut resolve);
            conv.body_blocks(&tree)?
        };
        if !first {
            doc.blocks.push(Block::PageBreak);
        }
        first = false;
        doc.blocks.extend(blocks);
    }
    doc.resources = resources;
    util::normalize_doc(&mut doc);
    Ok(doc)
}

/// `Doc` to EPUB 3.
pub fn encode(ctx: &Ctx, doc: &Doc) -> Result<Vec<u8>> {
    crate::util::warn_light_text(ctx, doc);
    let names = crate::docx::write::unique_names(&doc.resources);
    let mut chapters: Vec<Vec<Block>> = vec![Vec::new()];
    for b in &doc.blocks {
        if matches!(b, Block::PageBreak) {
            chapters.push(Vec::new());
        } else if let Some(last) = chapters.last_mut() {
            last.push(b.clone());
        }
    }
    let title = doc
        .meta
        .title
        .clone()
        .unwrap_or_else(|| "Untitled".to_string());
    let opts = WriteOpts {
        inline_images: false,
        image_prefix: "images/",
        page_furniture: false,
        xhtml: true,
    };
    let mut z = ZipOut::new();
    z.add_stored("mimetype", b"application/epub+zip")?;
    z.add(
        "META-INF/container.xml",
        b"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles><rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles></container>",
    )?;
    let mut nav_items = Vec::new();
    for (i, ch) in chapters.iter().enumerate() {
        ctx.check_cancelled()?;
        let page = html::page(doc, ch, &names, &opts, Some(&title));
        z.add(&format!("OEBPS/chapter{}.xhtml", i + 1), page.as_bytes())?;
        let label = ch
            .iter()
            .find_map(|b| match b {
                Block::Heading { inlines, .. } => Some(util::inline_text(inlines)),
                _ => None,
            })
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Part {}", i + 1));
        nav_items.push((format!("chapter{}.xhtml", i + 1), label));
    }
    for (r, name) in doc.resources.iter().zip(&names) {
        z.add(&format!("OEBPS/images/{name}"), &r.data)?;
    }
    // Navigation document.
    let mut nav = Writer::default();
    nav.raw("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE html>\n<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\"><head><meta charset=\"utf-8\"/>");
    nav.leaf("title", &[], &title);
    nav.raw("</head><body><nav epub:type=\"toc\" id=\"toc\"><ol>");
    for (href, label) in &nav_items {
        nav.raw("<li>");
        nav.leaf("a", &[("href", href)], label);
        nav.raw("</li>");
    }
    nav.raw("</ol></nav></body></html>");
    z.add("OEBPS/nav.xhtml", nav.out.as_bytes())?;

    // Package document.
    let ident = format!(
        "urn:oxibench:{:016x}",
        util::fnv64(format!("{title}\u{0}{}", doc.plain_text()).as_bytes())
    );
    let modified = doc
        .meta
        .modified
        .clone()
        .filter(|m| m.len() >= 20 && !ctx.strip_metadata)
        .unwrap_or_else(|| util::iso8601(ctx.now_epoch));
    let mut opf = Writer::with_decl();
    opf.open(
        "package",
        &[
            ("xmlns", "http://www.idpf.org/2007/opf"),
            ("version", "3.0"),
            ("unique-identifier", "bookid"),
        ],
    );
    opf.open(
        "metadata",
        &[("xmlns:dc", "http://purl.org/dc/elements/1.1/")],
    );
    opf.leaf("dc:identifier", &[("id", "bookid")], &ident);
    opf.leaf("dc:title", &[], &title);
    opf.leaf(
        "dc:language",
        &[],
        doc.meta.language.as_deref().unwrap_or("en"),
    );
    if !ctx.strip_metadata {
        if let Some(a) = &doc.meta.author {
            opf.leaf("dc:creator", &[], a);
        }
        if let Some(s) = &doc.meta.subject {
            opf.leaf("dc:description", &[], s);
        }
    }
    opf.leaf("meta", &[("property", "dcterms:modified")], &modified);
    opf.close("metadata");
    opf.open("manifest", &[]);
    opf.empty(
        "item",
        &[
            ("id", "nav"),
            ("href", "nav.xhtml"),
            ("media-type", "application/xhtml+xml"),
            ("properties", "nav"),
        ],
    );
    for i in 0..chapters.len() {
        let id = format!("c{}", i + 1);
        let href = format!("chapter{}.xhtml", i + 1);
        opf.empty(
            "item",
            &[
                ("id", &id),
                ("href", &href),
                ("media-type", "application/xhtml+xml"),
            ],
        );
    }
    for (i, (r, name)) in doc.resources.iter().zip(&names).enumerate() {
        let id = format!("img{}", i + 1);
        let href = format!("images/{name}");
        opf.empty(
            "item",
            &[("id", &id), ("href", &href), ("media-type", &r.mime)],
        );
    }
    opf.close("manifest");
    opf.open("spine", &[]);
    for i in 0..chapters.len() {
        opf.empty("itemref", &[("idref", &format!("c{}", i + 1))]);
    }
    opf.close("spine");
    opf.close("package");
    z.add("OEBPS/content.opf", opf.out.as_bytes())?;
    z.finish()
}
