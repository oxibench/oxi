//! `pdf.validate` (structural checks) and `pdf.to-pdfa` (best-effort PDF/A-2b).

use crate::fonts;
use crate::image;
use crate::probe::{facts, pdfa_claim};
use crate::security::{remove_active_content, remove_attachments, set_xmp, xmp, xmp_packet};
use crate::util::{self, first_blob, get, get_dict, get_name, load, load_raw, pages, pdf_value};
use lopdf::{Dictionary, Document, Object, ObjectId, StringFormat};
use oxi_core::format::PDF;
use oxi_core::ir::Data;
use oxi_core::{Cost, Ctx, ErrorKind, IrKind, Kind, Result, Role, Signature, ToolOptions, Value};
use std::collections::BTreeSet;
use std::sync::Arc;

// ---------------------------------------------------------------- validate

pdf_tool! {
    /// `pdf.validate`: structural health check (not a veraPDF conformance check).
    Validate {
        id: "pdf.validate",
        summary: "Check a PDF's structure and its PDF/A claim (structural checks only; not veraPDF)",
        signature: Signature::new(Kind::Format(PDF), Kind::Ir(IrKind::Data), Role::Inspect),
        options: (),
        run: validate,
    }
}

#[derive(Default)]
struct Report {
    errors: Vec<String>,
    warnings: Vec<String>,
}

fn strings(list: Vec<String>) -> Data {
    Data::Array(list.into_iter().map(Data::String).collect())
}

/// References to objects that do not exist.
fn dangling(doc: &Document) -> usize {
    let mut missing = BTreeSet::new();
    for obj in doc.objects.values() {
        util::visit(obj, 0, &mut |o| {
            if let Object::Reference(id) = o
                && !doc.objects.contains_key(id)
            {
                missing.insert(*id);
            }
        });
    }
    missing.len()
}

fn validate(ctx: &Ctx, inputs: Vec<Value>, _: ()) -> Result<Vec<Value>> {
    let blob = first_blob(inputs)?;
    let data = &blob.data;
    let mut r = Report::default();
    let tail = data.get(data.len().saturating_sub(1024)..).unwrap_or(data);
    if !tail.windows(5).any(|w| w == b"%%EOF") {
        r.errors
            .push("no %%EOF marker at the end: the file is truncated".into());
    }
    let doc = match load_raw(ctx, data) {
        Ok(d) => d,
        Err(e) if matches!(e.kind, ErrorKind::Corrupt) => {
            r.errors.push(e.message.clone());
            return Ok(vec![finish(r, Vec::new(), None)]);
        }
        Err(e) => return Err(e),
    };
    let mut info: Vec<(String, Data)> = vec![
        ("version".into(), Data::String(doc.version.clone())),
        ("encrypted".into(), Data::Bool(util::is_encrypted(&doc))),
    ];
    if doc.xref_recovery.is_some() {
        r.errors.push(
            "the cross-reference table is damaged; objects were found by scanning the file".into(),
        );
    }
    let readable = !doc.trailer.has(b"Encrypt") || doc.encryption_state.is_some();
    if !readable {
        r.warnings
            .push("encrypted and no password given: only unencrypted structure was checked".into());
    }
    match doc.catalog() {
        Ok(c) => {
            if get_name(&doc, c, b"Type") != Some(b"Catalog".as_slice()) {
                r.warnings.push("the catalog has no /Type /Catalog".into());
            }
        }
        Err(_) => r.errors.push("no document catalog (/Root)".into()),
    }
    let mut page_count = 0usize;
    match pages(ctx, &doc) {
        Ok(list) => {
            page_count = list.len();
            let claimed = doc
                .catalog()
                .ok()
                .and_then(|c| get_dict(&doc, c, b"Pages"))
                .and_then(|p| get(&doc, p, b"Count"))
                .and_then(|c| c.as_i64().ok());
            if claimed != Some(list.len() as i64) {
                r.errors.push(format!(
                    "the page tree says {} pages but has {}",
                    claimed.map_or("no count".to_string(), |c| c.to_string()),
                    list.len()
                ));
            }
            for (i, p) in list.iter().enumerate() {
                ctx.check_cancelled()?;
                ctx.progress((i + 1) as u64, list.len() as u64, "page");
                if p.inherited.media_box.is_none() {
                    r.errors.push(format!("page {} has no /MediaBox", i + 1));
                }
            }
        }
        Err(e) if e.kind == ErrorKind::Limit => return Err(e),
        Err(e) => r.errors.push(e.message.clone()),
    }
    info.push(("pages".into(), Data::Int(page_count as i64)));
    let missing = dangling(&doc);
    if missing > 0 {
        r.warnings.push(format!(
            "{missing} references point to objects that do not exist"
        ));
    }
    let f = facts(&doc);
    let unembedded: Vec<String> = f
        .fonts
        .iter()
        .filter(|(_, e)| !**e)
        .map(|(n, _)| n.clone())
        .collect();
    if !unembedded.is_empty() {
        r.warnings
            .push(format!("fonts not embedded: {}", unembedded.join(", ")));
    }
    if f.javascript {
        r.warnings.push("contains JavaScript".into());
    }
    let claim = if readable {
        xmp(ctx, &doc).as_deref().and_then(pdfa_claim)
    } else {
        None
    };
    let mut pdfa_issues = Vec::new();
    if let Some((part, conformance)) = &claim {
        if util::is_encrypted(&doc) {
            pdfa_issues.push("PDF/A forbids encryption".to_string());
        }
        if !unembedded.is_empty() {
            pdfa_issues.push("PDF/A requires every font to be embedded".to_string());
        }
        if f.javascript {
            pdfa_issues.push("PDF/A forbids JavaScript".to_string());
        }
        if f.attachments > 0 && part.as_str() != "3" {
            pdfa_issues.push(format!("PDF/A-{part} forbids embedded files"));
        }
        let has_intent = doc
            .catalog()
            .ok()
            .and_then(|c| util::get_array(&doc, c, b"OutputIntents"))
            .is_some_and(|a| !a.is_empty());
        if !has_intent {
            pdfa_issues.push("PDF/A requires an output intent".to_string());
        }
        if !doc.trailer.has(b"ID") {
            pdfa_issues.push("PDF/A requires a file identifier (/ID)".to_string());
        }
        if uses_lzw(&doc) {
            pdfa_issues.push("PDF/A forbids LZW compression".to_string());
        }
        info.push((
            "pdfa_claim".into(),
            Data::String(format!("PDF/A-{part}{}", conformance.to_ascii_lowercase())),
        ));
        for i in &pdfa_issues {
            r.errors.push(format!("PDF/A: {i}"));
        }
    }
    Ok(vec![finish(r, info, claim.map(|_| pdfa_issues.is_empty()))])
}

fn finish(r: Report, mut info: Vec<(String, Data)>, pdfa_ok: Option<bool>) -> Value {
    info.insert(0, ("valid".into(), Data::Bool(r.errors.is_empty())));
    info.push(("errors".into(), strings(r.errors)));
    info.push(("warnings".into(), strings(r.warnings)));
    if let Some(ok) = pdfa_ok {
        info.push(("pdfa_checks_passed".into(), Data::Bool(ok)));
    }
    info.push((
        "note".into(),
        Data::String(
            "structural checks only; this is not a full ISO 32000 or veraPDF conformance validation".into(),
        ),
    ));
    Value::Data(Arc::new(Data::Object(info)))
}

fn uses_lzw(doc: &Document) -> bool {
    doc.objects.values().any(|o| match o {
        Object::Stream(s) => image::filters(doc, &s.dict)
            .iter()
            .any(|f| f == b"LZWDecode"),
        _ => false,
    })
}

// ---------------------------------------------------------------- to-pdfa

/// Options for `pdf.to-pdfa`.
#[derive(ToolOptions, Debug)]
pub struct ToPdfaOpts {
    /// Fail instead of warning when a requirement cannot be met
    strict: bool,
}

pdf_tool! {
    /// `pdf.to-pdfa`: best-effort PDF/A-2b.
    ToPdfa {
        id: "pdf.to-pdfa",
        summary: "Convert to PDF/A-2b, best effort (embeds fonts, sRGB output intent, XMP; no veraPDF guarantee)",
        signature: Signature::transform(Kind::Format(PDF)),
        options: ToPdfaOpts,
        run: to_pdfa,
        cost: Cost { lossy: true, time: 20, memory: 0 },
    }
}

/// s15Fixed16 big-endian.
fn s15(v: f64) -> [u8; 4] {
    ((v * 65536.0).round() as i32).to_be_bytes()
}

fn xyz_tag(x: f64, y: f64, z: f64) -> Vec<u8> {
    let mut t = b"XYZ \0\0\0\0".to_vec();
    t.extend_from_slice(&s15(x));
    t.extend_from_slice(&s15(y));
    t.extend_from_slice(&s15(z));
    t
}

/// A small ICC v2 display profile for sRGB (D50-adapted primaries, sRGB
/// tone curve sampled at 1024 points). Built in code, no data files.
pub(crate) fn srgb_icc() -> Vec<u8> {
    let mut desc = b"desc\0\0\0\0".to_vec();
    let name = b"sRGB IEC61966-2.1\0";
    desc.extend_from_slice(&(name.len() as u32).to_be_bytes());
    desc.extend_from_slice(name);
    desc.extend_from_slice(&[0u8; 4 + 4 + 2 + 1 + 67]);
    let mut curve = b"curv\0\0\0\0".to_vec();
    let n = 1024u32;
    curve.extend_from_slice(&n.to_be_bytes());
    for i in 0..n {
        let v = f64::from(i) / f64::from(n - 1);
        let lin = if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        };
        curve.extend_from_slice(&((lin * 65535.0).round() as u16).to_be_bytes());
    }
    let mut cprt = b"text\0\0\0\0".to_vec();
    cprt.extend_from_slice(b"No copyright, use freely\0");
    let tags: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"desc", desc),
        (b"wtpt", xyz_tag(0.9642, 1.0, 0.8249)),
        (b"rXYZ", xyz_tag(0.4361, 0.2225, 0.0139)),
        (b"gXYZ", xyz_tag(0.3851, 0.7169, 0.0971)),
        (b"bXYZ", xyz_tag(0.1431, 0.0606, 0.7141)),
        (b"rTRC", curve.clone()),
        (b"gTRC", curve.clone()),
        (b"bTRC", curve),
        (b"cprt", cprt),
    ];
    let table_len = 4 + tags.len() * 12;
    let mut offset = 128 + table_len;
    let mut table = (tags.len() as u32).to_be_bytes().to_vec();
    let mut body = Vec::new();
    for (sig, data) in &tags {
        while !(offset + body.len()).is_multiple_of(4) {
            body.push(0);
        }
        let at = offset + body.len();
        table.extend_from_slice(*sig);
        table.extend_from_slice(&(at as u32).to_be_bytes());
        table.extend_from_slice(&(data.len() as u32).to_be_bytes());
        body.extend_from_slice(data);
    }
    offset += body.len();
    let mut out = Vec::with_capacity(offset);
    out.extend_from_slice(&(offset as u32).to_be_bytes());
    out.extend_from_slice(&[0; 4]); // preferred CMM
    out.extend_from_slice(&[2, 0x10, 0, 0]); // version 2.1
    out.extend_from_slice(b"mntrRGB XYZ ");
    out.extend_from_slice(&[0x07, 0xE0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0]); // 2016-01-01
    out.extend_from_slice(b"acsp");
    out.extend_from_slice(&[0; 4 + 4 + 4 + 4 + 8 + 4]); // platform .. intent
    out.extend_from_slice(&s15(0.9642));
    out.extend_from_slice(&s15(1.0));
    out.extend_from_slice(&s15(0.8249));
    out.extend_from_slice(&[0; 4 + 16 + 28]); // creator, id, reserved
    out.extend_from_slice(&table);
    out.extend_from_slice(&body);
    out
}

/// Embed a bundled TrueType face for simple fonts that only name a font.
/// Returns the names of fonts that stayed unembedded.
fn embed_fonts(doc: &mut Document) -> Vec<String> {
    let mut left = Vec::new();
    let ids: Vec<ObjectId> = doc
        .objects
        .iter()
        .filter(|(_, o)| {
            o.as_dict().is_ok_and(|d| {
                d.get(b"Type").and_then(Object::as_name).ok() == Some(b"Font".as_slice())
            })
        })
        .map(|(id, _)| *id)
        .collect();
    for id in ids {
        let Ok(d) = doc.get_dictionary(id) else {
            continue;
        };
        let subtype = get_name(doc, d, b"Subtype").unwrap_or_default().to_vec();
        let base = get_name(doc, d, b"BaseFont")
            .map(|b| String::from_utf8_lossy(b).into_owned())
            .unwrap_or_default();
        let embedded = get_dict(doc, d, b"FontDescriptor")
            .is_some_and(|fd| fd.has(b"FontFile") || fd.has(b"FontFile2") || fd.has(b"FontFile3"));
        let simple_encoding = match d.get(b"Encoding") {
            Err(_) => true,
            Ok(Object::Name(n)) => {
                n.as_slice() == b"WinAnsiEncoding" || n.as_slice() == b"StandardEncoding"
            }
            Ok(_) => false,
        };
        match subtype.as_slice() {
            b"Type3" => continue,
            b"Type1" | b"TrueType" | b"MMType1" if !embedded => {}
            _ => {
                let missing = if subtype.as_slice() == b"Type0" {
                    !type0_embedded(doc, id)
                } else {
                    !embedded
                };
                if missing {
                    left.push(base);
                }
                continue;
            }
        }
        let lower = base.to_ascii_lowercase();
        if lower.contains("symbol") || lower.contains("dingbat") || !simple_encoding {
            left.push(base);
            continue;
        }
        let Some((desc, widths, name)) = fonts::bundled_truetype(doc, &base) else {
            left.push(base);
            continue;
        };
        if let Ok(d) = doc.get_dictionary_mut(id) {
            d.set("Subtype", Object::Name(b"TrueType".to_vec()));
            d.set("BaseFont", Object::Name(name.into_bytes()));
            d.set("FirstChar", 32);
            d.set("LastChar", 255);
            d.set("Widths", widths);
            d.set("FontDescriptor", desc);
            d.set("Encoding", Object::Name(b"WinAnsiEncoding".to_vec()));
        }
    }
    left.sort();
    left.dedup();
    left
}

fn type0_embedded(doc: &Document, id: ObjectId) -> bool {
    let Ok(d) = doc.get_dictionary(id) else {
        return false;
    };
    util::get_array(doc, d, b"DescendantFonts")
        .and_then(|a| a.first())
        .and_then(|o| util::dict_of(doc, o))
        .and_then(|cid| get_dict(doc, cid, b"FontDescriptor"))
        .is_some_and(|fd| fd.has(b"FontFile2") || fd.has(b"FontFile3") || fd.has(b"FontFile"))
        // The glyphless OCR font draws nothing (render mode 3).
        || get_name(doc, d, b"BaseFont") == Some(b"GlyphLessFont".as_slice())
}

fn to_pdfa(ctx: &Ctx, inputs: Vec<Value>, o: ToPdfaOpts) -> Result<Vec<Value>> {
    let blob = first_blob(inputs)?;
    let mut doc = load(ctx, &blob.data)?;
    let all = pages(ctx, &doc)?;
    let mut problems: Vec<String> = Vec::new();
    if remove_active_content(&mut doc) > 0 {
        ctx.warn(
            "W-PDF-PDFA-ACTIVE",
            "JavaScript and other actions were removed (PDF/A forbids them)",
        );
    }
    if remove_attachments(&mut doc) > 0 {
        ctx.warn(
            "W-PDF-PDFA-ATTACHMENTS",
            "embedded files were removed (PDF/A-2b forbids non-PDF/A attachments)",
        );
    }
    // LZW is forbidden: re-encode with Flate.
    let lzw: Vec<ObjectId> = doc
        .objects
        .iter()
        .filter(|(_, o)| matches!(o, Object::Stream(s) if image::filters(&doc, &s.dict).iter().any(|f| f == b"LZWDecode")))
        .map(|(id, _)| *id)
        .collect();
    for id in lzw {
        let Some(Object::Stream(s)) = doc.objects.get(&id) else {
            continue;
        };
        match util::stream_data(ctx, s) {
            Ok(data) => {
                let mut dict = s.dict.clone();
                dict.remove(b"Filter");
                dict.remove(b"DecodeParms");
                dict.remove(b"Length");
                doc.objects
                    .insert(id, Object::Stream(util::compressed_stream(dict, data)));
            }
            Err(_) => problems.push("an LZW stream could not be decoded".into()),
        }
    }
    let unembedded = embed_fonts(&mut doc);
    if !unembedded.is_empty() {
        problems.push(format!(
            "fonts could not be embedded: {}",
            unembedded.join(", ")
        ));
    }
    // Annotations must print and must not be hidden.
    for (k, p) in all.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, all.len() as u64, "page");
        let annots: Vec<Object> = doc
            .get_dictionary(p.id)
            .ok()
            .and_then(|d| util::get_array(&doc, d, b"Annots"))
            .map(<[Object]>::to_vec)
            .unwrap_or_default();
        for a in annots {
            let Ok(id) = a.as_reference() else { continue };
            let Ok(d) = doc.get_dictionary_mut(id) else {
                continue;
            };
            let flags = d.get(b"F").and_then(Object::as_i64).unwrap_or(0);
            d.set("F", (flags | 4) & !(1 | 2 | 32));
            let sub = d
                .get(b"Subtype")
                .and_then(Object::as_name)
                .unwrap_or_default()
                .to_vec();
            if !d.has(b"AP") && sub != b"Popup" && sub != b"Link" {
                problems.push("some annotations have no appearance stream".into());
            }
        }
    }
    let af_id = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .and_then(|o| o.as_reference().ok());
    if let Some(id) = af_id {
        if let Ok(af) = doc.get_dictionary_mut(id) {
            af.remove(b"NeedAppearances");
        }
    } else if let Ok(c) = doc.catalog_mut()
        && let Ok(Object::Dictionary(af)) = c.get_mut(b"AcroForm")
    {
        af.remove(b"NeedAppearances");
    }
    // Output intent with an sRGB profile.
    let mut icc = Dictionary::new();
    icc.set("N", 3);
    let icc_id = doc.add_object(util::compressed_stream(icc, srgb_icc()));
    let mut intent = Dictionary::new();
    intent.set("Type", Object::Name(b"OutputIntent".to_vec()));
    intent.set("S", Object::Name(b"GTS_PDFA1".to_vec()));
    intent.set(
        "OutputConditionIdentifier",
        Object::string_literal("sRGB IEC61966-2.1"),
    );
    intent.set("Info", Object::string_literal("sRGB IEC61966-2.1"));
    intent.set("DestOutputProfile", Object::Reference(icc_id));
    let intent_id = doc.add_object(intent);
    if ctx.strip_metadata {
        doc.trailer.remove(b"Info");
    }
    let packet = xmp_packet(&doc, Some((2, "B")));
    set_xmp(&mut doc, packet);
    if let Ok(c) = doc.catalog_mut() {
        c.set("OutputIntents", vec![Object::Reference(intent_id)]);
        c.remove(b"Perms");
        c.remove(b"Requirements");
    }
    let id = util::fingerprint(&blob.data).to_vec();
    doc.trailer.set(
        "ID",
        vec![
            Object::String(id.clone(), StringFormat::Hexadecimal),
            Object::String(id, StringFormat::Hexadecimal),
        ],
    );
    doc.version = "1.7".into();
    doc.prune_objects();
    problems.dedup();
    if !problems.is_empty() {
        let msg = format!(
            "the output may not conform to PDF/A-2b: {}",
            problems.join("; ")
        );
        if o.strict {
            return Err(util::corrupt("PDFA", msg)
                .with_hint("run without --strict to get a best-effort file"));
        }
        ctx.warn("W-PDF-PDFA-INCOMPLETE", msg);
    }
    ctx.warn(
        "W-PDF-PDFA-UNVERIFIED",
        "PDF/A-2b conversion is best effort and not verified; check the result with veraPDF before archiving",
    );
    let mut out = Vec::new();
    util::guarded("writing the file", || doc.save_to(&mut out))?.map_err(util::write_err)?;
    Ok(vec![pdf_value(out, blob.name)])
}

#[cfg(test)]
mod tests {
    use super::srgb_icc;

    #[test]
    fn icc_profile_is_well_formed() {
        let p = srgb_icc();
        assert_eq!(
            u32::from_be_bytes([p[0], p[1], p[2], p[3]]) as usize,
            p.len()
        );
        assert_eq!(&p[36..40], b"acsp");
        assert_eq!(&p[12..16], b"mntr");
    }
}
