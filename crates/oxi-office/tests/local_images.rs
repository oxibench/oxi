//! Images named by a local relative path are read through `Ctx::resource`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::{Bytes, Ctx, Event, OxiError, Registry, Reporter, ResourceResolver, Result};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

const PNG: &[u8] = &[
    0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, b'I', b'H', b'D', b'R', 0, 0, 0,
    1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
];

/// Serves a fixed map; records every path asked for.
struct MapResolver {
    files: HashMap<&'static str, Vec<u8>>,
    asked: Mutex<Vec<String>>,
}

impl ResourceResolver for MapResolver {
    fn resolve(&self, relative: &str) -> Result<Option<Bytes>> {
        self.asked.lock().unwrap().push(relative.to_string());
        if relative == "refused.png" {
            return Err(OxiError::usage("E-RESOURCE-OUTSIDE", "outside"));
        }
        Ok(self.files.get(relative).map(|d| Bytes::from(d.clone())))
    }
}

#[derive(Default)]
struct Warnings(Mutex<Vec<String>>);
impl Reporter for Warnings {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, .. } = event {
            self.0.lock().unwrap().push(code);
        }
    }
}

fn setup(with_resolver: bool) -> (Ctx, Arc<MapResolver>, Arc<Warnings>) {
    let mut ctx = Ctx::new(Arc::new(Registry::new()));
    let resolver = Arc::new(MapResolver {
        files: HashMap::from([
            ("img/a.png", PNG.to_vec()),
            ("notes.txt", b"secret text".to_vec()),
            (
                "pic.svg",
                b"<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec(),
            ),
        ]),
        asked: Mutex::new(Vec::new()),
    });
    if with_resolver {
        ctx.resources = Some(resolver.clone());
    }
    let warnings = Arc::new(Warnings::default());
    ctx.reporter = warnings.clone();
    (ctx, resolver, warnings)
}

fn warned(w: &Warnings, code: &str) -> bool {
    w.0.lock().unwrap().iter().any(|c| c == code)
}

#[test]
fn markdown_embeds_relative_image() {
    let (ctx, _, w) = setup(true);
    let doc =
        oxi_office::markdown::decode(&ctx, &Bytes::from_static(b"![logo](img/a.png)\n")).unwrap();
    assert_eq!(doc.resources.len(), 1);
    assert_eq!(doc.resources[0].mime, "image/png");
    assert!(w.0.lock().unwrap().is_empty());
}

#[test]
fn html_embeds_relative_img_and_svg() {
    let (ctx, _, _) = setup(true);
    let html = b"<p><img src=\"img/a.png\" alt=\"a\"><img src=\"./pic.svg\"></p>";
    let doc = oxi_office::html::decode(&ctx, &Bytes::from_static(html)).unwrap();
    let mimes: Vec<_> = doc.resources.iter().map(|r| r.mime.as_str()).collect();
    assert_eq!(mimes, ["image/png", "image/svg+xml"]);
}

#[test]
fn markdown_raw_html_img_is_resolved_too() {
    let (ctx, _, _) = setup(true);
    let md = b"<p align=\"center\"><img src=\"img/a.png\" alt=\"logo\"></p>\n";
    let doc = oxi_office::markdown::decode(&ctx, &Bytes::from_static(md)).unwrap();
    assert_eq!(doc.resources.len(), 1);
}

#[test]
fn non_image_file_is_not_embedded() {
    let (ctx, _, w) = setup(true);
    let doc =
        oxi_office::markdown::decode(&ctx, &Bytes::from_static(b"![x](notes.txt)\n")).unwrap();
    assert!(doc.resources.is_empty());
    assert!(warned(&w, "W-OFFICE-LOCAL-IMAGE-TYPE"));
}

#[test]
fn traversal_never_reaches_the_resolver() {
    let (ctx, r, w) = setup(true);
    let md = b"![a](../a.png) ![b](%2e%2e/b.png) ![c](/etc/passwd) ![d](file:///etc/passwd) ![e](C:/x.png)\n";
    let doc = oxi_office::markdown::decode(&ctx, &Bytes::from_static(md)).unwrap();
    assert!(doc.resources.is_empty());
    assert!(r.asked.lock().unwrap().is_empty());
    assert!(warned(&w, "W-OFFICE-LOCAL-IMAGE-REFUSED"));
}

#[test]
fn remote_urls_are_not_resolved() {
    let (ctx, r, w) = setup(true);
    let md = b"![a](https://example.com/a.png) ![b](//host/b.png) ![c](http://x/c.png)\n";
    let doc = oxi_office::markdown::decode(&ctx, &Bytes::from_static(md)).unwrap();
    assert!(doc.resources.is_empty());
    assert!(r.asked.lock().unwrap().is_empty());
    assert!(warned(&w, "W-OFFICE-REMOTE-RESOURCE"));
    let html = b"<img src=\"https://example.com/a.png\" alt=\"a\">";
    let doc = oxi_office::html::decode(&ctx, &Bytes::from_static(html)).unwrap();
    assert!(doc.resources.is_empty());
    assert!(r.asked.lock().unwrap().is_empty());
}

#[test]
fn missing_and_refused_files_keep_alt_text() {
    let (ctx, _, w) = setup(true);
    let md = b"![gone](img/none.png) ![no](refused.png)\n";
    let doc = oxi_office::markdown::decode(&ctx, &Bytes::from_static(md)).unwrap();
    assert!(doc.resources.is_empty());
    assert!(warned(&w, "W-OFFICE-LOCAL-IMAGE-MISSING"));
    assert!(warned(&w, "W-OFFICE-LOCAL-IMAGE-REFUSED"));
    let text = format!("{:?}", doc.blocks);
    assert!(text.contains("gone") && text.contains("no"));
}

#[test]
fn without_resolver_behaviour_is_unchanged() {
    let (ctx, r, w) = setup(false);
    let doc =
        oxi_office::markdown::decode(&ctx, &Bytes::from_static(b"![logo](img/a.png)\n")).unwrap();
    assert!(doc.resources.is_empty());
    assert!(r.asked.lock().unwrap().is_empty());
    assert!(warned(&w, "W-OFFICE-LOCAL-IMAGE"));
    assert!(format!("{:?}", doc.blocks).contains("logo"));
}

#[test]
fn oversized_image_is_refused_by_limits() {
    let (mut ctx, _, w) = setup(true);
    ctx.limits.max_input_bytes = 8;
    let doc =
        oxi_office::markdown::decode(&ctx, &Bytes::from_static(b"![a](img/a.png)\n")).unwrap();
    assert!(doc.resources.is_empty());
    assert!(warned(&w, "W-OFFICE-LOCAL-IMAGE-REFUSED"));
}

#[test]
fn sniffing_accepts_only_renderable_images() {
    use oxi_office::html::sniff_image;
    assert_eq!(sniff_image(PNG), Some("image/png"));
    assert_eq!(sniff_image(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
    assert_eq!(sniff_image(b"GIF89a...."), Some("image/gif"));
    assert_eq!(sniff_image(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
    assert_eq!(sniff_image(b"<svg xmlns='x'/>"), Some("image/svg+xml"));
    assert_eq!(sniff_image(b"%PDF-1.7"), None);
    assert_eq!(sniff_image(b"<html><body>"), None);
    assert_eq!(sniff_image(b""), None);
}
