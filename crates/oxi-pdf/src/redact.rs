//! What `pdf.redact` removes besides page content: annotations, form values,
//! hidden text copies and document strings.

use crate::content::{fields, overlaps};
use crate::util::{self, PageRef, Rect, get_array, get_name, resolve};
use crate::{interp, layout};
use lopdf::{Dictionary, Document, Object, ObjectId};
use oxi_core::{Ctx, Result};
use std::collections::BTreeSet;

/// The text without its secret parts, or `None` when it holds none.
pub(crate) type Cut<'a> = &'a dyn Fn(&str) -> Option<String>;

/// Properties that copy text for screen readers and copy-and-paste.
pub(crate) const COPIES: [&[u8]; 3] = [b"ActualText", b"Alt", b"E"];
/// Keys of a form field that hold, or list, its value.
const VALUE_KEYS: [&[u8]; 5] = [b"V", b"DV", b"RV", b"I", b"Opt"];
/// Keys of any dictionary whose strings a reader can show.
const TEXT_KEYS: [&[u8]; 22] = [
    b"Title",
    b"Subject",
    b"Author",
    b"Keywords",
    b"Creator",
    b"Producer",
    b"Contents",
    b"RC",
    b"Subj",
    b"T",
    b"TU",
    b"TM",
    b"URI",
    b"Desc",
    b"F",
    b"UF",
    b"P",
    b"Name",
    b"Reason",
    b"Location",
    b"Opt",
    // Layer (optional content) group labels.
    b"Order",
];

/// The strings in a value. References inside containers are not followed.
fn strings(ctx: &Ctx, doc: &Document, obj: &Object, depth: u32, out: &mut Vec<String>) {
    if depth > 4 {
        return;
    }
    let child = |o: &Object, out: &mut Vec<String>| {
        if !matches!(o, Object::Reference(_)) {
            strings(ctx, doc, o, depth + 1, out);
        }
    };
    match resolve(doc, obj) {
        Some(Object::String(b, _)) => out.push(util::decode_text_bytes(b)),
        Some(Object::Name(n)) => out.push(String::from_utf8_lossy(n).into_owned()),
        Some(Object::Array(a)) => a.iter().for_each(|o| child(o, out)),
        Some(Object::Dictionary(d)) => d.iter().for_each(|(_, o)| child(o, out)),
        Some(Object::Stream(s)) => {
            if let Ok(data) = util::stream_data(ctx, s) {
                out.push(util::decode_text_bytes(&data));
            }
        }
        _ => {}
    }
}

fn holds(ctx: &Ctx, doc: &Document, dict: &Dictionary, keys: &[&[u8]], cut: Cut) -> bool {
    let mut found = Vec::new();
    for key in keys {
        if let Ok(o) = dict.get(key) {
            strings(ctx, doc, o, 0, &mut found);
        }
    }
    found.iter().any(|s| cut(s).is_some())
}

/// Whether text drawn by any of an annotation's appearances matches: a stamp
/// can show words that none of its strings hold.
fn appearance_matches(ctx: &Ctx, doc: &Document, annot: &Dictionary, cut: Cut) -> bool {
    let Some(ap) = annot.get(b"AP").ok().and_then(|o| util::dict_of(doc, o)) else {
        return false;
    };
    let draws_match = |o: &Object| {
        let Some(Object::Stream(s)) = resolve(doc, o) else {
            return false;
        };
        let resources = s
            .dict
            .get(b"Resources")
            .ok()
            .and_then(|r| util::dict_of(doc, r));
        // A stream that cannot be read draws nothing in a viewer either.
        let Ok(scan) = util::stream_data(ctx, s)
            .and_then(|data| interp::parse_ops(&data))
            .and_then(|ops| interp::scan(ctx, doc, &ops, resources, true))
        else {
            return false;
        };
        let all: Vec<usize> = (0..scan.glyphs.len()).collect();
        layout::segments(&scan.glyphs, &all)
            .iter()
            .any(|seg| cut(&seg.text).is_some())
    };
    // Each of N, R and D is a stream or a dictionary of states.
    ap.iter().any(|(_, o)| match resolve(doc, o) {
        Some(Object::Dictionary(states)) => states.iter().any(|(_, o)| draws_match(o)),
        _ => draws_match(o),
    })
}

/// Remove document scripts: the JavaScript name tree and the code of
/// JavaScript actions. Returns whether there was any.
fn javascript(doc: &mut Document) -> bool {
    let mut found = false;
    for obj in doc.objects.values_mut() {
        util::visit_mut(obj, 0, &mut |o| {
            if let Object::Dictionary(d) = o
                && d.has(b"S")
            {
                found |= d.remove(b"JS").is_some();
            }
        });
    }
    let names = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Names").and_then(Object::as_reference).ok());
    let names = match names {
        Some(id) => doc.get_dictionary_mut(id).ok(),
        None => doc
            .catalog_mut()
            .ok()
            .and_then(|c| c.get_mut(b"Names").and_then(Object::as_dict_mut).ok()),
    };
    found | names.is_some_and(|n| n.remove(b"JavaScript").is_some())
}

/// `id` and its `Parent`s, nearest first.
fn chain(doc: &Document, id: ObjectId) -> Vec<ObjectId> {
    let mut out = vec![id];
    let mut at = id;
    while out.len() < 32 {
        let parent = doc
            .get_dictionary(at)
            .ok()
            .and_then(|d| d.get(b"Parent").ok())
            .and_then(|p| p.as_reference().ok());
        match parent {
            Some(p) if !out.contains(&p) => {
                out.push(p);
                at = p;
            }
            _ => break,
        }
    }
    out
}

fn value_matches(ctx: &Ctx, doc: &Document, field: ObjectId, cut: Cut) -> bool {
    chain(doc, field).iter().any(|id| {
        doc.get_dictionary(*id)
            .is_ok_and(|d| holds(ctx, doc, d, &[b"V", b"DV", b"RV"], cut))
    })
}

/// Remove a field's value from the field, its parents and every widget that
/// shows it. Run once every page has been matched against the values.
pub(crate) fn wipe_field(doc: &mut Document, field: ObjectId) {
    let up = chain(doc, field);
    let button = up.iter().find_map(|id| {
        let d = doc.get_dictionary(*id).ok()?;
        get_name(doc, d, b"FT")
    }) == Some(b"Btn".as_slice());
    let widgets: Vec<ObjectId> = doc
        .get_dictionary(field)
        .ok()
        .and_then(|d| get_array(doc, d, b"Kids"))
        .unwrap_or_default()
        .iter()
        .filter_map(|k| k.as_reference().ok())
        .filter(|k| doc.get_dictionary(*k).is_ok_and(|d| !d.has(b"T")))
        .chain([field])
        .collect();
    for id in up.iter().chain(&widgets) {
        if let Ok(d) = doc.get_dictionary_mut(*id) {
            for key in VALUE_KEYS {
                d.remove(key);
            }
        }
    }
    for id in &widgets {
        let Ok(d) = doc.get_dictionary_mut(*id) else {
            continue;
        };
        if button {
            if d.has(b"AS") {
                d.set("AS", Object::Name(b"Off".to_vec()));
            }
        } else {
            // The appearance is a picture of the value.
            d.remove(b"AP");
        }
    }
}

/// Remove the annotations under a box, and those whose text matches. Boxes are
/// added over visible matches, and the fields whose value must go are put in
/// `wipe`. Returns how many annotations went.
pub(crate) fn annotations(
    ctx: &Ctx,
    doc: &mut Document,
    page: &PageRef,
    boxes: &mut Vec<Rect>,
    cut: Option<Cut>,
    wipe: &mut BTreeSet<ObjectId>,
) -> usize {
    let annots: Vec<Object> = doc
        .get_dictionary(page.id)
        .ok()
        .and_then(|d| get_array(doc, d, b"Annots"))
        .map(<[Object]>::to_vec)
        .unwrap_or_default();
    let mut keep = Vec::new();
    let mut gone: BTreeSet<ObjectId> = BTreeSet::new();
    let mut covers = Vec::new();
    let mut removed = 0;
    for a in annots {
        let Some(d) = util::dict_of(doc, &a).cloned() else {
            continue;
        };
        let rect = util::rect_of(doc, d.get(b"Rect").ok());
        let subtype = get_name(doc, &d, b"Subtype").unwrap_or_default().to_vec();
        let widget = subtype == b"Widget";
        // A widget without a name of its own belongs to its parent field.
        let field = match (d.has(b"T"), d.get(b"Parent").and_then(Object::as_reference)) {
            (false, Ok(parent)) => Some(parent),
            _ => a.as_reference().ok(),
        };
        let under = rect.is_some_and(|r| boxes.iter().any(|b| overlaps(b, &r)));
        let drawn = cut.is_some_and(|cut| appearance_matches(ctx, doc, &d, cut));
        let matched = drawn
            || cut.is_some_and(|cut| {
                holds(
                    ctx,
                    doc,
                    &d,
                    &[b"Contents", b"RC", b"Subj", b"T", b"TU", b"A"],
                    cut,
                ) || widget
                    && (holds(ctx, doc, &d, &[b"V", b"DV", b"RV"], cut)
                        || field.is_some_and(|f| value_matches(ctx, doc, f, cut)))
            });
        if !under && !matched {
            keep.push(a);
            continue;
        }
        if !under && (drawn || widget || subtype == b"FreeText") {
            covers.extend(rect);
        }
        if widget && let Some(f) = field {
            // The parents too: a merged widget is gone before the wipe.
            wipe.extend(chain(doc, f));
            ctx.warn(
                "W-PDF-REDACT-FIELD",
                "a form field under a redaction was removed with its value",
            );
        }
        if let Ok(id) = a.as_reference() {
            gone.insert(id);
        }
        removed += 1;
    }
    if removed > 0 {
        if let Ok(d) = doc.get_dictionary_mut(page.id) {
            d.set("Annots", keep);
        }
        // Popups, replies and the form tree must not keep them alive.
        forget(doc, &gone);
    }
    boxes.extend(covers);
    removed
}

/// Delete objects and every reference to them.
pub(crate) fn forget(doc: &mut Document, ids: &BTreeSet<ObjectId>) {
    if ids.is_empty() {
        return;
    }
    for id in ids {
        doc.objects.remove(id);
    }
    util::drop_refs(doc, ids);
}

/// Fields with a matching value, shown on a redacted page or not.
pub(crate) fn matching_fields(ctx: &Ctx, doc: &Document, cut: Cut) -> Result<Vec<ObjectId>> {
    let mut out = Vec::new();
    for f in fields(ctx, doc)? {
        ctx.check_cancelled()?;
        if value_matches(ctx, doc, f.id, cut) {
            out.push(f.id);
        }
    }
    Ok(out)
}

/// Remove `Properties` text copies, keeping the property lists themselves.
fn property_lists(doc: &mut Document) {
    let strip = |d: &mut Dictionary| {
        for key in COPIES {
            d.remove(key);
        }
    };
    let mut lists: Vec<ObjectId> = Vec::new();
    let mut entries: Vec<ObjectId> = Vec::new();
    let clean = |list: &mut Dictionary, entries: &mut Vec<ObjectId>| {
        for (_, v) in list.iter_mut() {
            match v {
                Object::Dictionary(d) => strip(d),
                Object::Reference(id) => entries.push(*id),
                _ => {}
            }
        }
    };
    for obj in doc.objects.values_mut() {
        util::visit_mut(obj, 0, &mut |o| {
            if let Object::Dictionary(d) = o {
                match d.get_mut(b"Properties") {
                    Ok(Object::Dictionary(list)) => clean(list, &mut entries),
                    Ok(Object::Reference(id)) => lists.push(*id),
                    _ => {}
                }
            }
        });
    }
    for id in lists {
        if let Ok(list) = doc.get_dictionary_mut(id) {
            clean(list, &mut entries);
        }
    }
    for id in entries {
        if let Ok(d) = doc.get_dictionary_mut(id) {
            strip(d);
        }
    }
}

fn cut_string(o: &mut Object, cut: Cut) -> bool {
    match o {
        Object::String(bytes, _) => match cut(&util::decode_text_bytes(bytes)) {
            Some(clean) => {
                *o = util::text_string(&clean);
                true
            }
            None => false,
        },
        Object::Array(a) => a.iter_mut().fold(false, |hit, o| cut_string(o, cut) | hit),
        _ => false,
    }
}

/// Take the secret out of titles, bookmarks, document info and XMP.
fn document_strings(ctx: &Ctx, doc: &mut Document, cut: Cut) -> bool {
    let mut changed = false;
    let mut scrub = |d: &mut Dictionary, all: bool| {
        // A signature's `Contents` is binary.
        if d.has(b"ByteRange") {
            return;
        }
        for (key, v) in d.iter_mut() {
            if all || TEXT_KEYS.contains(&key.as_slice()) {
                changed |= cut_string(v, cut);
            }
        }
    };
    let info = doc.trailer.get(b"Info").and_then(Object::as_reference).ok();
    for (id, obj) in &mut doc.objects {
        if let Object::Stream(s) = obj {
            scrub(&mut s.dict, false);
        }
        let all = info == Some(*id);
        util::visit_mut(obj, 0, &mut |o| {
            if let Object::Dictionary(d) = o {
                scrub(d, all);
            }
        });
    }
    if let Ok(Object::Dictionary(d)) = doc.trailer.get_mut(b"Info") {
        scrub(d, true);
    }
    let xmp: BTreeSet<ObjectId> = doc
        .objects
        .iter()
        .filter(|(_, o)| {
            let Object::Stream(s) = o else { return false };
            if s.dict.get(b"Type").and_then(Object::as_name).ok() != Some(b"Metadata".as_slice()) {
                return false;
            }
            // Unreadable XMP cannot be shown to be clean.
            util::stream_data(ctx, s).map_or(true, |data| {
                let text = util::decode_text_bytes(&data)
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&quot;", "\"")
                    .replace("&apos;", "'")
                    .replace("&amp;", "&");
                // XMP is UTF-8; `decode_text_bytes` reads it as Latin-1.
                cut(&text).is_some() || cut(&String::from_utf8_lossy(&data)).is_some()
            })
        })
        .map(|(id, _)| *id)
        .collect();
    changed |= !xmp.is_empty();
    forget(doc, &xmp);
    changed
}

/// The document-wide copies of page text: XFA, the structure tree, property
/// lists, thumbnails and private application data, and with `cut` the strings.
pub(crate) fn copies(ctx: &Ctx, doc: &mut Document, cut: Option<Cut>) {
    let mut xfa = false;
    let acroform = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").and_then(Object::as_reference).ok());
    if let Some(id) = acroform {
        if let Ok(af) = doc.get_dictionary_mut(id) {
            xfa = af.remove(b"XFA").is_some();
        }
    } else if let Ok(Object::Dictionary(af)) =
        doc.catalog_mut().and_then(|c| c.get_mut(b"AcroForm"))
    {
        xfa = af.remove(b"XFA").is_some();
    }
    if xfa {
        ctx.warn(
            "W-PDF-REDACT-XFA",
            "the XFA form data was removed: it holds a second copy of the form's values",
        );
    }
    let tagged = doc.catalog_mut().is_ok_and(|c| {
        c.remove(b"NeedsRendering");
        c.remove(b"MarkInfo");
        c.remove(b"StructTreeRoot").is_some()
    });
    if tagged {
        ctx.warn(
            "W-PDF-REDACT-TAGS",
            "the accessibility tags were removed: they can hold copies of the redacted text",
        );
    }
    for obj in doc.objects.values_mut() {
        let dict = match obj {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &mut s.dict,
            _ => continue,
        };
        // `SE` would keep the structure tree alive.
        for key in [b"SE".as_slice(), b"Thumb", b"PieceInfo"] {
            dict.remove(key);
        }
    }
    if javascript(doc) {
        ctx.warn(
            "W-PDF-REDACT-SCRIPTS",
            "the document's JavaScript was removed: it can hold copies of the redacted text",
        );
    }
    property_lists(doc);
    if let Some(cut) = cut
        && document_strings(ctx, doc, cut)
    {
        ctx.warn(
            "W-PDF-REDACT-META",
            "the text was also removed from the title, bookmarks or other document data",
        );
    }
}
