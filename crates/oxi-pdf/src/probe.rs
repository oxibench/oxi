//! The PDF prober: structure only, no page content is decoded.

use crate::util::{self, get, get_array, get_dict, get_name, load_raw, resolve};
use lopdf::{Dictionary, Document, Object};
use oxi_core::format::PDF;
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, FormatId, ProbeReport, Prober, Result};
use serde_json::{Value as Json, json};
use std::collections::BTreeMap;

/// Fills the `pdf` section of a probe report.
pub struct PdfProber;

/// Facts gathered from the object graph.
#[derive(Debug, Default)]
pub(crate) struct Facts {
    pub javascript: bool,
    pub external: bool,
    pub attachments: usize,
    pub signatures: usize,
    pub fonts: BTreeMap<String, bool>,
}

/// One pass over every object.
pub(crate) fn facts(doc: &Document) -> Facts {
    let mut f = Facts::default();
    for obj in doc.objects.values() {
        let d = match obj {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &s.dict,
            _ => continue,
        };
        scan_dict(doc, d, &mut f, 0);
    }
    f
}

fn scan_dict(doc: &Document, d: &Dictionary, f: &mut Facts, depth: u32) {
    if depth > 32 {
        return;
    }
    if d.has(b"JS") {
        f.javascript = true;
    }
    match d.get(b"S").ok().and_then(|o| o.as_name().ok()) {
        Some(b"JavaScript") => f.javascript = true,
        Some(b"URI" | b"GoToR" | b"Launch" | b"SubmitForm" | b"ImportData" | b"GoToE") => {
            f.external = true
        }
        _ => {}
    }
    if get_name(doc, d, b"FS") == Some(b"URL".as_slice()) {
        f.external = true;
    }
    let ty = d.get(b"Type").ok().and_then(|o| o.as_name().ok());
    if matches!(ty, Some(b"Filespec")) && d.has(b"EF") {
        f.attachments += 1;
    }
    if matches!(ty, Some(b"Sig"))
        || d.get(b"FT").ok().and_then(|o| o.as_name().ok()) == Some(b"Sig") && d.has(b"V")
    {
        f.signatures += 1;
    }
    if matches!(ty, Some(b"FontDescriptor")) {
        let name = d
            .get(b"FontName")
            .ok()
            .and_then(|o| o.as_name().ok())
            .map(|n| String::from_utf8_lossy(n).into_owned())
            .unwrap_or_default();
        let embedded = d.has(b"FontFile") || d.has(b"FontFile2") || d.has(b"FontFile3");
        if !name.is_empty() {
            let e = f.fonts.entry(name).or_insert(false);
            *e |= embedded;
        }
    }
    if matches!(ty, Some(b"Font"))
        && matches!(
            d.get(b"Subtype").ok().and_then(|o| o.as_name().ok()),
            Some(b"Type1" | b"TrueType")
        )
        && let Some(base) = d.get(b"BaseFont").ok().and_then(|o| o.as_name().ok())
        && !d.has(b"FontDescriptor")
    {
        f.fonts
            .entry(String::from_utf8_lossy(base).into_owned())
            .or_insert(false);
    }
    // Inline dictionaries (actions, additional actions) inside this one.
    for (_, v) in d.iter() {
        if let Object::Dictionary(inner) = v {
            scan_dict(doc, inner, f, depth + 1);
        }
    }
}

/// `(part, conformance)` from an XMP packet.
pub(crate) fn pdfa_claim(xmp: &str) -> Option<(String, String)> {
    let grab = |key: &str| -> Option<String> {
        if let Some(pos) = xmp.find(&format!("{key}>")) {
            let rest = xmp.get(pos + key.len() + 1..)?;
            let end = rest.find('<')?;
            return rest.get(..end).map(|s| s.trim().to_string());
        }
        let pos = xmp.find(&format!("{key}=\""))?;
        let rest = xmp.get(pos + key.len() + 2..)?;
        let end = rest.find('"')?;
        rest.get(..end).map(|s| s.trim().to_string())
    };
    let part = grab("pdfaid:part")?;
    Some((part, grab("pdfaid:conformance").unwrap_or_default()))
}

impl Prober for PdfProber {
    fn formats(&self) -> &'static [FormatId] {
        &[PDF]
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let doc = load_raw(ctx, &blob.data)?;
        let encrypted = util::is_encrypted(&doc);
        let readable = !encrypted || doc.encryption_state.is_some();
        let header = header_version(&blob.data).unwrap_or_else(|| doc.version.clone());
        let catalog = doc.catalog().ok();
        let version = catalog
            .and_then(|c| get_name(&doc, c, b"Version"))
            .map(|v| String::from_utf8_lossy(v).into_owned())
            .filter(|v| v.as_str() > header.as_str())
            .unwrap_or(header);
        let count = catalog
            .and_then(|c| get_dict(&doc, c, b"Pages"))
            .and_then(|p| get(&doc, p, b"Count"))
            .and_then(|c| c.as_i64().ok())
            .unwrap_or(0);
        if count > 0 {
            ctx.limits.check_pages(count as u64)?;
        }
        // Page sizes, from the page tree only.
        let mut sizes: Vec<Json> = Vec::new();
        let mut page_count = count.max(0) as usize;
        match util::pages(ctx, &doc) {
            Ok(list) => {
                page_count = list.len();
                let mut seen: Vec<(i64, i64)> = Vec::new();
                for p in &list {
                    let (b, rot) = util::page_geometry(&doc, p);
                    let (mut w, mut h) =
                        ((b[2] - b[0]).round() as i64, (b[3] - b[1]).round() as i64);
                    if rot == 90 || rot == 270 {
                        std::mem::swap(&mut w, &mut h);
                    }
                    if !seen.contains(&(w, h)) && seen.len() < 16 {
                        seen.push((w, h));
                        sizes.push(json!({"width": w, "height": h}));
                    }
                }
            }
            Err(e) if e.kind == oxi_core::ErrorKind::Limit => return Err(e),
            Err(_) if readable => {
                return Err(util::corrupt("PAGE-TREE", "the page tree is damaged"));
            }
            Err(_) => {}
        }
        let acro = catalog.and_then(|c| get_dict(&doc, c, b"AcroForm"));
        let form_fields = acro
            .and_then(|a| get_array(&doc, a, b"Fields"))
            .map_or(0, <[Object]>::len);
        let xfa = acro.is_some_and(|a| a.has(b"XFA"));
        let f = facts(&doc);
        let names_js = catalog
            .and_then(|c| get_dict(&doc, c, b"Names"))
            .is_some_and(|n| n.has(b"JavaScript"));
        let open_js = catalog
            .and_then(|c| c.get(b"OpenAction").ok())
            .and_then(|o| util::dict_of(&doc, o))
            .is_some_and(|a| get_name(&doc, a, b"S") == Some(b"JavaScript".as_slice()));
        let javascript = f.javascript || names_js || open_js;
        let embedded_names = catalog
            .and_then(|c| get_dict(&doc, c, b"Names"))
            .is_some_and(|n| n.has(b"EmbeddedFiles"));
        let attachments = f.attachments.max(usize::from(embedded_names));
        let xmp = if readable {
            crate::security::xmp(ctx, &doc)
        } else {
            None
        };
        let pdfa = xmp.as_deref().and_then(pdfa_claim);
        let info = if readable {
            crate::security::info_fields(&doc)
        } else {
            Vec::new()
        };
        let title = info
            .iter()
            .find(|(k, _)| k == "title")
            .map(|(_, v)| v.clone());
        let fonts: Vec<Json> = f
            .fonts
            .iter()
            .take(200)
            .map(|(name, embedded)| json!({"name": name, "embedded": embedded}))
            .collect();
        let tagged = catalog
            .and_then(|c| get_dict(&doc, c, b"MarkInfo"))
            .and_then(|m| get(&doc, m, b"Marked"))
            .and_then(|m| m.as_bool().ok())
            .unwrap_or(false);
        let mut details = json!({
            "version": version,
            "pages": page_count,
            "page_sizes": sizes,
            "encrypted": encrypted,
            "forms": {"fields": form_fields, "xfa": xfa},
            "signatures": f.signatures,
            "fonts": fonts,
            "embedded_fonts": f.fonts.values().filter(|e| **e).count(),
            "javascript": javascript,
            "attachments": attachments,
            "pdfa": pdfa.as_ref().map(|(p, c)| format!("{p}{}", c.to_ascii_lowercase())),
            "linearized": doc.linearization.is_some() || is_linearized(&blob.data),
            "tagged": tagged,
            "xref_recovered": doc.xref_recovery.is_some(),
        });
        if let (Some(t), Some(obj)) = (title, details.as_object_mut())
            && !ctx.strip_metadata
        {
            obj.insert("title".into(), Json::String(t));
        }
        if encrypted {
            if let (Some(obj), Some(filter)) = (
                details.as_object_mut(),
                doc.trailer
                    .get(b"Encrypt")
                    .ok()
                    .and_then(|e| resolve(&doc, e))
                    .and_then(|e| e.as_dict().ok())
                    .map(|e| encryption_name(&doc, e)),
            ) {
                obj.insert("encryption".into(), Json::String(filter));
            }
            report.flag(flags::ENCRYPTED);
        }
        report.set_details("pdf", details);
        if javascript {
            report.flag(flags::JAVASCRIPT);
        }
        if attachments > 0 {
            report.flag(flags::EMBEDDED_FILES);
        }
        if f.external {
            report.flag(flags::EXTERNAL_REFS);
        }
        Ok(())
    }
}

fn encryption_name(doc: &Document, e: &Dictionary) -> String {
    let v = get(doc, e, b"V").and_then(|o| o.as_i64().ok()).unwrap_or(0);
    let r = get(doc, e, b"R").and_then(|o| o.as_i64().ok()).unwrap_or(0);
    match (v, r) {
        (5, _) => "AES-256".into(),
        (4, _) => "AES-128 or RC4-128".into(),
        (2, _) => "RC4-40 to 128".into(),
        (1, _) => "RC4-40".into(),
        _ => format!("V{v} R{r}"),
    }
}

/// The version in the `%PDF-x.y` header.
fn header_version(data: &[u8]) -> Option<String> {
    let head = data.get(..data.len().min(1024))?;
    let pos = head.windows(5).position(|w| w == b"%PDF-")?;
    let rest = head.get(pos + 5..)?;
    let v: String = rest
        .iter()
        .take_while(|b| b.is_ascii_digit() || **b == b'.')
        .map(|b| char::from(*b))
        .collect();
    (!v.is_empty()).then_some(v)
}

/// A `/Linearized` dictionary within the first KiB.
fn is_linearized(data: &[u8]) -> bool {
    let head = data.get(..data.len().min(1024)).unwrap_or(data);
    head.windows(11).any(|w| w == b"/Linearized")
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn reads_pdfa_claims_in_both_forms() {
        let a = "<pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>";
        assert_eq!(pdfa_claim(a).unwrap(), ("2".into(), "B".into()));
        let b = r#"<rdf:Description pdfaid:part="1" pdfaid:conformance="A"/>"#;
        assert_eq!(pdfa_claim(b).unwrap(), ("1".into(), "A".into()));
        assert!(pdfa_claim("<x/>").is_none());
    }

    #[test]
    fn header_version_reads_the_header() {
        assert_eq!(header_version(b"%PDF-1.7\n").as_deref(), Some("1.7"));
        assert_eq!(header_version(b"junk"), None);
    }
}
