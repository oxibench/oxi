//! `oxi probe` for PPTX and ODP: structure, metadata and security flags,
//! read from the package without drawing anything.

use crate::opc::{self, ContentTypes};
use crate::xml;
use crate::zip::Zip;
use oxi_core::format::{ODP, PPTX};
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, FormatId, ProbeReport, Prober, Result};
use serde_json::json;
use std::collections::BTreeSet;

/// Prober for presentations.
pub struct SlidesProber;

impl Prober for SlidesProber {
    fn formats(&self) -> &'static [FormatId] {
        &[PPTX, ODP]
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let zip = Zip::open(blob.data.clone(), &ctx.limits)?;
        if !zip.unsafe_names.is_empty() {
            report.flag(flags::PATH_TRAVERSAL);
        }
        let (packed, unpacked) = zip.entries().iter().fold((0u64, 0u64), |(c, u), e| {
            (c.saturating_add(e.compressed), u.saturating_add(e.size))
        });
        if unpacked > (1 << 20) && unpacked / packed.max(1) > ctx.limits.max_ratio {
            report.flag(flags::ZIP_BOMB_RATIO);
        }
        let is_odp = report.format_id() == Some(ODP)
            || (zip.contains("content.xml") && !zip.contains("[Content_Types].xml"));
        if is_odp {
            probe_odp(ctx, &zip, report)
        } else {
            probe_pptx(ctx, &zip, report)
        }
    }
}

fn probe_pptx(ctx: &Ctx, zip: &Zip, report: &mut ProbeReport) -> Result<()> {
    let parse = |name: &str| -> Result<Option<xml::XNode>> {
        match zip.read(name)? {
            Some(b) => xml::parse(&b, name, &ctx.limits).map(Some),
            None => Ok(None),
        }
    };
    let ct = parse("[Content_Types].xml")?
        .map(|x| ContentTypes::parse(&x))
        .unwrap_or_default();
    let mut traversal = false;
    let mut external = 0usize;
    let mut hyperlinks = 0usize;
    let mut external_targets = BTreeSet::new();
    let mut embedded = 0usize;
    for e in zip.entries() {
        if !e.name.ends_with(".rels") {
            continue;
        }
        let Some(x) = parse(&e.name)? else { continue };
        let source = match e.name.rsplit_once("_rels/") {
            Some((prefix, file)) => format!("{prefix}{}", file.trim_end_matches(".rels")),
            None => String::new(),
        };
        let (rels, bad) = opc::parse_rels(&x, source.trim_end_matches('/'), false)?;
        traversal |= !bad.is_empty();
        for r in rels.0 {
            if opc::type_is(&r.typ, "oleObject") || opc::type_is(&r.typ, "package") {
                embedded += 1;
            }
            if !r.external {
                continue;
            }
            if opc::type_is(&r.typ, "hyperlink") {
                hyperlinks += 1;
            } else {
                external += 1;
                if external_targets.len() < 20 {
                    external_targets.insert(r.target);
                }
            }
        }
    }
    if traversal {
        report.flag(flags::PATH_TRAVERSAL);
    }
    let macros = zip
        .entries()
        .iter()
        .any(|e| e.name.to_ascii_lowercase().ends_with("vbaproject.bin"))
        || ct
            .overrides
            .iter()
            .chain(ct.defaults.iter())
            .any(|(_, t)| t.contains("macroEnabled") || t.contains("vbaProject"));
    let embeddings = zip
        .entries()
        .iter()
        .filter(|e| e.name.starts_with("ppt/embeddings/"))
        .count()
        .max(embedded);
    if macros {
        report.flag(flags::MACROS);
    }
    if external > 0 {
        report.flag(flags::EXTERNAL_REFS);
    }
    if embeddings > 0 {
        report.flag(flags::EMBEDDED_FILES);
    }
    let count = |prefix: &str| {
        zip.entries()
            .iter()
            .filter(|e| e.name.starts_with(prefix) && e.name.ends_with(".xml"))
            .count()
    };
    let media = zip
        .entries()
        .iter()
        .filter(|e| e.name.starts_with("ppt/media/"))
        .count();

    let root = match parse("_rels/.rels")? {
        Some(x) => opc::parse_rels(&x, "", false)?.0,
        None => opc::Rels::default(),
    };
    let pres = root
        .first("officeDocument")
        .unwrap_or("ppt/presentation.xml")
        .to_string();
    let pres_xml = parse(&pres)?.ok_or_else(|| {
        oxi_core::OxiError::corrupt(
            "E-SLIDES-NO-PRESENTATION",
            "the package has no presentation part (ppt/presentation.xml)",
        )
    })?;
    let slides = pres_xml
        .child("sldIdLst")
        .map_or(0, |l| l.children_named("sldId").count());
    let size = pres_xml.child("sldSz").map(|s| {
        json!({
            "width": s.attr_f("cx").map(|v| (v / 12_700.0 * 100.0).round() / 100.0),
            "height": s.attr_f("cy").map(|v| (v / 12_700.0 * 100.0).round() / 100.0),
            "type": s.attr("type"),
        })
    });
    let core = parse(root.first("core-properties").unwrap_or("docProps/core.xml"))?;
    let core_get = |k: &str| {
        core.as_ref()
            .and_then(|c| c.child(k))
            .map(|n| n.text().trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let app = parse(
        root.first("extended-properties")
            .unwrap_or("docProps/app.xml"),
    )?;
    let app_get = |k: &str| {
        app.as_ref()
            .and_then(|c| c.child(k))
            .map(|n| n.text().trim().to_string())
            .filter(|s| !s.is_empty())
    };
    report.set_details(
        "slides",
        json!({
            "slides": slides,
            "slide_size": size,
            "title": core_get("title"),
            "author": core_get("creator"),
            "last_modified_by": core_get("lastModifiedBy"),
            "created": core_get("created"),
            "modified": core_get("modified"),
            "application": app_get("Application"),
            "company": app_get("Company"),
            "masters": count("ppt/slideMasters/"),
            "layouts": count("ppt/slideLayouts/"),
            "notes_slides": count("ppt/notesSlides/"),
            "media": media,
            "macros": macros,
            "external_links": external,
            "external_targets": external_targets.into_iter().collect::<Vec<_>>(),
            "hyperlinks": hyperlinks,
            "embedded_objects": embeddings,
        }),
    );
    Ok(())
}

fn is_external(href: &str) -> bool {
    let h = href.trim();
    h.contains("://") || h.starts_with('/') || h.starts_with("../") || h.starts_with("file:")
}

fn probe_odp(ctx: &Ctx, zip: &Zip, report: &mut ProbeReport) -> Result<()> {
    let parse = |name: &str| -> Result<Option<xml::XNode>> {
        match zip.read(name)? {
            Some(b) => xml::parse(&b, name, &ctx.limits).map(Some),
            None => Ok(None),
        }
    };
    let content = parse("content.xml")?.ok_or_else(|| {
        oxi_core::OxiError::corrupt("E-SLIDES-NO-CONTENT", "the package has no content.xml")
    })?;
    let styles = parse("styles.xml")?;
    let pages: Vec<&xml::XNode> = content
        .path(&["body", "presentation"])
        .map(|p| p.children_named("page").collect())
        .unwrap_or_default();
    let mut external = 0usize;
    let mut hyperlinks = 0usize;
    let mut targets = BTreeSet::new();
    for root in std::iter::once(&content).chain(styles.as_ref()) {
        for n in root
            .find_all("image")
            .into_iter()
            .chain(root.find_all("object"))
            .chain(root.find_all("object-ole"))
            .chain(root.find_all("plugin"))
        {
            if let Some(h) = n.attr_q("xlink:href")
                && is_external(h)
            {
                external += 1;
                if targets.len() < 20 {
                    targets.insert(h.to_string());
                }
            }
        }
        hyperlinks += root
            .find_all("a")
            .iter()
            .filter(|a| a.attr_q("xlink:href").is_some_and(is_external))
            .count();
    }
    let macros = zip.entries().iter().any(|e| {
        (e.name.starts_with("Basic/") || e.name.starts_with("Scripts/"))
            && !e.name.ends_with("script-lc.xml")
            && !e.name.ends_with("dialog-lc.xml")
    }) || content
        .find("event-listeners")
        .is_some_and(|l| l.elements().next().is_some());
    let objects: BTreeSet<&str> = zip
        .entries()
        .iter()
        .filter(|e| e.name.starts_with("Object ") || e.name.ends_with(".bin"))
        .filter_map(|e| e.name.split('/').next())
        .collect();
    if macros {
        report.flag(flags::MACROS);
    }
    if external > 0 {
        report.flag(flags::EXTERNAL_REFS);
    }
    if !objects.is_empty() {
        report.flag(flags::EMBEDDED_FILES);
    }
    let meta = parse("meta.xml")?;
    let meta_get = |k: &str| {
        meta.as_ref()
            .and_then(|m| m.child("meta"))
            .and_then(|m| m.child(k))
            .map(|n| n.text().trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let size = styles.as_ref().and_then(|s| {
        let layout = s.path(&["automatic-styles"])?.children_named("page-layout").next()?;
        let p = layout.child("page-layout-properties")?;
        Some(json!({
            "width": p.attr_q("fo:page-width").and_then(crate::odp::length).map(|v| (v * 100.0).round() / 100.0),
            "height": p.attr_q("fo:page-height").and_then(crate::odp::length).map(|v| (v * 100.0).round() / 100.0),
        }))
    });
    let notes = pages
        .iter()
        .filter(|p| {
            p.child("notes")
                .is_some_and(|n| !n.text().trim().is_empty())
        })
        .count();
    report.set_details(
        "slides",
        json!({
            "slides": pages.len(),
            "slide_size": size,
            "title": meta_get("title"),
            "author": meta_get("initial-creator").or_else(|| meta_get("creator")),
            "last_modified_by": meta_get("creator"),
            "created": meta_get("creation-date"),
            "modified": meta_get("date"),
            "application": meta_get("generator"),
            "notes_slides": notes,
            "media": zip.entries().iter().filter(|e| e.name.starts_with("Pictures/")).count(),
            "macros": macros,
            "external_links": external,
            "external_targets": targets.into_iter().collect::<Vec<_>>(),
            "hyperlinks": hyperlinks,
            "embedded_objects": objects.len(),
        }),
    );
    Ok(())
}
