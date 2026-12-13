//! Shared plumbing: loading and saving with limits and passwords, the page
//! tree walker, resource and content helpers, and option parsing.

use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId, Stream};
use oxi_core::format::PDF;
use oxi_core::{Blob, Ctx, OxiError, Result, Value};
use std::collections::BTreeSet;
use std::panic::{AssertUnwindSafe, catch_unwind};

/// Largest single stream we decode, whatever the global limit says.
const STREAM_CAP: u64 = 256 << 20;

/// A corrupt-input error with code `E-PDF-<reason>`.
pub(crate) fn corrupt(reason: &str, message: impl Into<String>) -> OxiError {
    OxiError::corrupt(format!("E-PDF-{reason}"), message)
}

/// A usage error with code `E-PDF-<reason>`.
pub(crate) fn usage(reason: &str, message: impl Into<String>) -> OxiError {
    OxiError::usage(format!("E-PDF-{reason}"), message)
}

/// Internal failure while writing.
pub(crate) fn write_err(e: impl std::fmt::Display) -> OxiError {
    OxiError::internal(format!("writing the PDF failed: {e}"))
}

/// The password error for an encrypted input, given whether a password was tried.
pub(crate) fn password_error(tried: bool) -> OxiError {
    if tried {
        OxiError::password(
            "E-PDF-PASSWORD-WRONG",
            "the password does not open this PDF",
        )
    } else {
        OxiError::password("E-PDF-ENCRYPTED", "the PDF is password-protected")
    }
}

/// Run a closure from a third-party parser, turning a panic into `E-PDF-PARSE`.
/// Defence in depth only: our own code never panics on input.
pub(crate) fn guarded<T>(what: &str, f: impl FnOnce() -> T) -> Result<T> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|_| {
        corrupt(
            "PARSE",
            format!("the PDF parser failed while {what}; the file is damaged"),
        )
    })
}

/// Bytes of the single input value.
pub(crate) fn first_blob(inputs: Vec<Value>) -> Result<Blob> {
    inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("tool called without input"))?
        .into_blob()
}

/// Largest decoded size of one stream under the context's limits.
pub(crate) fn stream_limit(ctx: &Ctx) -> usize {
    usize::try_from(ctx.limits.max_decompressed_bytes.min(STREAM_CAP)).unwrap_or(usize::MAX)
}

/// Whether the bytes start like a PDF (a `%PDF-` header in the first KiB).
pub(crate) fn looks_like_pdf(data: &[u8]) -> bool {
    let head = data.get(..data.len().min(1024)).unwrap_or(data);
    head.windows(5).any(|w| w == b"%PDF-")
}

/// Parse a PDF, decrypting it with `ctx.password` when needed.
///
/// The returned document is decrypted in memory and carries no `/Encrypt`
/// entry, so saving it writes plain text. Fails with `E-PDF-ENCRYPTED` when a
/// password is needed and none was given, and `E-PDF-PASSWORD-WRONG` when the
/// given one does not open the file. Never tries to guess or break a password.
pub(crate) fn load(ctx: &Ctx, data: &[u8]) -> Result<Document> {
    let mut doc = load_raw(ctx, data)?;
    if doc.trailer.has(b"Encrypt") && doc.encryption_state.is_none() {
        return Err(password_error(ctx.password.is_some()));
    }
    if is_encrypted(&doc) {
        if let Ok(Object::Reference(id)) = doc.trailer.get(b"Encrypt") {
            let id = *id;
            doc.objects.remove(&id);
        }
        doc.trailer.remove(b"Encrypt");
        // Without the state lopdf writes plain objects.
        doc.encryption_state = None;
        doc.prune_objects();
        ctx.warn(
            "W-PDF-DECRYPTED",
            "the input was encrypted; the output is written without encryption (use pdf.protect to encrypt it again)",
        );
    }
    if doc.catalog().is_err() {
        return Err(corrupt(
            "NO-CATALOG",
            "the PDF has no document catalog (/Root); it is truncated or damaged",
        ));
    }
    // Every tool gets the same page-tree checks (cycles, depth, page limit),
    // even those that never look at pages.
    pages(ctx, &doc)?;
    Ok(doc)
}

/// Whether the file was encrypted: lopdf drops `/Encrypt` from the trailer
/// once it has decrypted the objects with the password, and keeps the state.
pub(crate) fn is_encrypted(doc: &Document) -> bool {
    doc.trailer.has(b"Encrypt") || doc.encryption_state.is_some()
}

/// Parse without the encryption checks. An encrypted file opened without the
/// right password comes back with its trailer but no readable objects.
pub(crate) fn load_raw(ctx: &Ctx, data: &[u8]) -> Result<Document> {
    ctx.limits.check_input(data.len() as u64)?;
    if !looks_like_pdf(data) {
        return Err(corrupt("NOT-PDF", "the input has no %PDF- header")
            .with_hint("check that the file is really a PDF; `oxi probe` shows what it is"));
    }
    let options = LoadOptions {
        password: ctx.password.clone(),
        strict: false,
        max_decompressed_size: Some(stream_limit(ctx)),
        ..LoadOptions::default()
    };
    let loaded = guarded("reading the file", || {
        Document::load_mem_with_options(data, options)
    })?;
    match loaded {
        Ok(doc) => Ok(doc),
        Err(lopdf::Error::InvalidPassword) | Err(lopdf::Error::Decryption(_)) => {
            Err(password_error(ctx.password.is_some()))
        }
        Err(e) => Err(corrupt("PARSE", format!("could not parse the PDF: {e}"))
            .with_hint("the file may be truncated or damaged; try `oxi pdf validate` on it")),
    }
}

/// Load the first input value as a PDF document.
pub(crate) fn load_input(ctx: &Ctx, inputs: Vec<Value>) -> Result<(Document, Option<String>)> {
    let blob = first_blob(inputs)?;
    let doc = load(ctx, &blob.data)?;
    Ok((doc, blob.name))
}

/// Serialize a document. Honours `ctx.strip_metadata`. Output is byte-identical
/// for identical input: lopdf writes objects in id order and we never add
/// timestamps or random ids here.
pub(crate) fn save(ctx: &Ctx, doc: &mut Document) -> Result<Vec<u8>> {
    if ctx.strip_metadata {
        doc.trailer.remove(b"Info");
        if let Ok(cat) = doc.catalog_mut() {
            cat.remove(b"Metadata");
        }
        doc.prune_objects();
    }
    let mut out = Vec::new();
    guarded("writing the file", || doc.save_to(&mut out))?.map_err(write_err)?;
    Ok(out)
}

/// A PDF output value.
pub(crate) fn pdf_value(data: Vec<u8>, name: Option<String>) -> Value {
    let blob = Blob::new(data, PDF);
    Value::Bytes(match name {
        Some(n) => blob.named(n),
        None => blob,
    })
}

/// Save and wrap as the single output of a tool.
pub(crate) fn output(ctx: &Ctx, doc: &mut Document, name: Option<String>) -> Result<Vec<Value>> {
    Ok(vec![pdf_value(save(ctx, doc)?, name)])
}

// ---------------------------------------------------------------- object helpers

/// Follow references (bounded) to the object they name.
pub(crate) fn resolve<'a>(doc: &'a Document, mut obj: &'a Object) -> Option<&'a Object> {
    for _ in 0..32 {
        match obj {
            Object::Reference(id) => obj = doc.objects.get(id)?,
            other => return Some(other),
        }
    }
    None
}

/// The dictionary an object is or names (stream dictionaries included).
pub(crate) fn dict_of<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match resolve(doc, obj)? {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

/// `dict[key]`, resolved.
pub(crate) fn get<'a>(doc: &'a Document, dict: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    resolve(doc, dict.get(key).ok()?)
}

/// `dict[key]` as a dictionary.
pub(crate) fn get_dict<'a>(
    doc: &'a Document,
    dict: &'a Dictionary,
    key: &[u8],
) -> Option<&'a Dictionary> {
    dict_of(doc, dict.get(key).ok()?)
}

/// `dict[key]` as an array.
pub(crate) fn get_array<'a>(
    doc: &'a Document,
    dict: &'a Dictionary,
    key: &[u8],
) -> Option<&'a [Object]> {
    match get(doc, dict, key)? {
        Object::Array(a) => Some(a),
        _ => None,
    }
}

/// `dict[key]` as a name.
pub(crate) fn get_name<'a>(
    doc: &'a Document,
    dict: &'a Dictionary,
    key: &[u8],
) -> Option<&'a [u8]> {
    match get(doc, dict, key)? {
        Object::Name(n) => Some(n),
        _ => None,
    }
}

/// A number from an integer or real object.
pub(crate) fn num(obj: &Object) -> Option<f32> {
    match obj {
        Object::Integer(i) => Some(*i as f32),
        Object::Real(r) => Some(*r as f32),
        _ => None,
    }
}

/// `dict[key]` as a number.
pub(crate) fn get_num(doc: &Document, dict: &Dictionary, key: &[u8]) -> Option<f32> {
    num(get(doc, dict, key)?)
}

/// Decode a text string (PDFDocEncoding or UTF-16BE).
pub(crate) fn text_of(doc: &Document, obj: &Object) -> Option<String> {
    let obj = resolve(doc, obj)?;
    match obj {
        Object::String(bytes, _) => Some(decode_text_bytes(bytes)),
        Object::Name(n) => Some(String::from_utf8_lossy(n).into_owned()),
        _ => None,
    }
}

/// Decode bytes of a PDF text string.
pub(crate) fn decode_text_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes
            .get(2..)
            .unwrap_or_default()
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(bytes.get(3..).unwrap_or_default()).into_owned()
    } else {
        // PDFDocEncoding agrees with Latin-1 for printable characters.
        bytes.iter().map(|&b| char::from(b)).collect()
    }
}

/// Encode a text string: PDFDocEncoding when it is plain Latin-1, else UTF-16BE.
pub(crate) fn text_string(s: &str) -> Object {
    if s.chars()
        .all(|c| (' '..='~').contains(&c) || ('\u{a0}'..='\u{ff}').contains(&c))
    {
        Object::String(
            s.chars().map(|c| c as u32 as u8).collect(),
            lopdf::StringFormat::Literal,
        )
    } else {
        let mut bytes = vec![0xFE, 0xFF];
        for unit in s.encode_utf16() {
            bytes.extend_from_slice(&unit.to_be_bytes());
        }
        Object::String(bytes, lopdf::StringFormat::Hexadecimal)
    }
}

/// A PDF real number.
pub(crate) fn real(v: f32) -> Object {
    Object::Real(f64::from(v))
}

/// Decoded data of a stream, bounded by the limits.
pub(crate) fn stream_data(ctx: &Ctx, stream: &Stream) -> Result<Vec<u8>> {
    let has_filter = stream
        .dict
        .get(b"Filter")
        .map(|f| !matches!(f, Object::Array(a) if a.is_empty()))
        .unwrap_or(false);
    if !has_filter {
        return Ok(stream.content.clone());
    }
    let limit = stream_limit(ctx);
    let data = guarded("decompressing a stream", || {
        stream.decompressed_content_with_limit(limit)
    })?
    .map_err(|e| corrupt("STREAM", format!("a stream could not be decoded: {e}")))?;
    ctx.limits
        .check_decompressed(data.len() as u64, stream.content.len() as u64)?;
    Ok(data)
}

/// A Flate-compressed stream.
pub(crate) fn compressed_stream(dict: Dictionary, data: Vec<u8>) -> Stream {
    let mut s = Stream::new(dict, data);
    // `compress` only fails on an I/O error writing to a Vec; keep it plain then.
    let _ = s.compress();
    s
}

/// Walk every object depth-first, applying `f` to each. Bounded depth.
pub(crate) fn visit_mut(obj: &mut Object, depth: u32, f: &mut dyn FnMut(&mut Object)) {
    if depth > 128 {
        return;
    }
    f(obj);
    match obj {
        Object::Array(a) => a.iter_mut().for_each(|o| visit_mut(o, depth + 1, f)),
        Object::Dictionary(d) => d.iter_mut().for_each(|(_, o)| visit_mut(o, depth + 1, f)),
        Object::Stream(s) => s
            .dict
            .iter_mut()
            .for_each(|(_, o)| visit_mut(o, depth + 1, f)),
        _ => {}
    }
}

/// Visit every object read-only.
pub(crate) fn visit(obj: &Object, depth: u32, f: &mut dyn FnMut(&Object)) {
    if depth > 128 {
        return;
    }
    f(obj);
    match obj {
        Object::Array(a) => a.iter().for_each(|o| visit(o, depth + 1, f)),
        Object::Dictionary(d) => d.iter().for_each(|(_, o)| visit(o, depth + 1, f)),
        Object::Stream(s) => s.dict.iter().for_each(|(_, o)| visit(o, depth + 1, f)),
        _ => {}
    }
}

/// Insert an object under a fresh id.
pub(crate) fn add(doc: &mut Document, obj: impl Into<Object>) -> ObjectId {
    doc.add_object(obj)
}

// ---------------------------------------------------------------- page tree

/// Page attributes that may be inherited from ancestors in the page tree.
#[derive(Debug, Clone, Default)]
pub(crate) struct Inherited {
    pub resources: Option<Object>,
    pub media_box: Option<Object>,
    pub crop_box: Option<Object>,
    pub rotate: Option<Object>,
}

impl Inherited {
    fn merge(&self, d: &Dictionary) -> Self {
        let pick =
            |key: &[u8], old: &Option<Object>| d.get(key).ok().cloned().or_else(|| old.clone());
        Self {
            resources: pick(b"Resources", &self.resources),
            media_box: pick(b"MediaBox", &self.media_box),
            crop_box: pick(b"CropBox", &self.crop_box),
            rotate: pick(b"Rotate", &self.rotate),
        }
    }
}

/// One page and the attributes it inherits.
#[derive(Debug, Clone)]
pub(crate) struct PageRef {
    pub id: ObjectId,
    pub inherited: Inherited,
}

/// The pages in order.
///
/// Walks the page tree iteratively: a node seen twice (a cycle or a shared
/// subtree) fails with `E-PDF-PAGE-TREE`, deep trees fail with
/// `E-LIMIT-DEPTH`, and a claimed or real page count over the limit fails with
/// `E-LIMIT-PAGES` before the walk allocates per page.
pub(crate) fn pages(ctx: &Ctx, doc: &Document) -> Result<Vec<PageRef>> {
    let root = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Pages").ok())
        .and_then(|o| o.as_reference().ok())
        .ok_or_else(|| corrupt("NO-PAGES", "the document has no page tree"))?;
    if let Some(count) = doc
        .get_dictionary(root)
        .ok()
        .and_then(|d| get_num(doc, d, b"Count"))
        && count > 0.0
    {
        ctx.limits.check_pages(count as u64)?;
    }
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    let mut stack = vec![(root, 0u32, Inherited::default())];
    while let Some((id, depth, inherited)) = stack.pop() {
        ctx.limits.check_depth(depth)?;
        if !seen.insert(id) {
            return Err(corrupt(
                "PAGE-TREE",
                format!(
                    "the page tree refers to object {} {} more than once (a cycle)",
                    id.0, id.1
                ),
            ));
        }
        let Ok(dict) = doc.get_dictionary(id) else {
            ctx.warn(
                "W-PDF-PAGE-MISSING",
                format!("page tree node {} {} is missing; skipped", id.0, id.1),
            );
            continue;
        };
        let inherited = inherited.merge(dict);
        let kind = dict.get(b"Type").and_then(Object::as_name).ok();
        let is_node = kind == Some(b"Pages".as_slice()) || (kind.is_none() && dict.has(b"Kids"));
        if is_node {
            let kids = get_array(doc, dict, b"Kids").unwrap_or_default();
            ctx.limits
                .check_pages((out.len() as u64).saturating_add(kids.len() as u64 / 2))?;
            for kid in kids.iter().rev() {
                if let Ok(kid) = kid.as_reference() {
                    stack.push((kid, depth.saturating_add(1), inherited.clone()));
                }
            }
        } else {
            out.push(PageRef { id, inherited });
            ctx.limits.check_pages(out.len() as u64)?;
        }
    }
    if out.is_empty() {
        return Err(corrupt("NO-PAGES", "the document has no pages"));
    }
    Ok(out)
}

/// Copy inherited attributes onto each page so pages can be moved freely.
pub(crate) fn flatten_inherited(doc: &mut Document, pages: &[PageRef]) {
    for p in pages {
        if let Ok(dict) = doc.get_dictionary_mut(p.id) {
            for (key, value) in [
                (b"Resources".as_slice(), &p.inherited.resources),
                (b"MediaBox", &p.inherited.media_box),
                (b"CropBox", &p.inherited.crop_box),
                (b"Rotate", &p.inherited.rotate),
            ] {
                if !dict.has(key)
                    && let Some(v) = value
                {
                    dict.set(key.to_vec(), v.clone());
                }
            }
            if !dict.has(b"MediaBox") {
                dict.set("MediaBox", vec![0.into(), 0.into(), 612.into(), 792.into()]);
            }
        }
    }
}

/// Replace the page tree with a flat one listing `ids` in order, drop
/// references to pages no longer listed, and prune unreachable objects.
pub(crate) fn set_page_tree(doc: &mut Document, all: &[PageRef], ids: &[ObjectId]) -> Result<()> {
    flatten_inherited(doc, all);
    let kept: BTreeSet<ObjectId> = ids.iter().copied().collect();
    let removed: BTreeSet<ObjectId> = all
        .iter()
        .map(|p| p.id)
        .filter(|id| !kept.contains(id))
        .collect();
    let root = doc.new_object_id();
    for id in ids {
        if let Ok(d) = doc.get_dictionary_mut(*id) {
            d.set("Parent", Object::Reference(root));
            d.set("Type", Object::Name(b"Page".to_vec()));
        }
    }
    let mut pages = Dictionary::new();
    pages.set("Type", Object::Name(b"Pages".to_vec()));
    pages.set(
        "Kids",
        ids.iter()
            .map(|id| Object::Reference(*id))
            .collect::<Vec<_>>(),
    );
    pages.set("Count", ids.len() as i64);
    doc.objects.insert(root, Object::Dictionary(pages));
    if !removed.is_empty() {
        drop_refs(doc, &removed);
        if let Ok(cat) = doc.catalog_mut() {
            // A structure tree or page labels describing removed pages are wrong now.
            cat.remove(b"StructTreeRoot");
            cat.remove(b"PageLabels");
            cat.remove(b"MarkInfo");
        }
    }
    doc.catalog_mut()
        .map_err(|_| corrupt("NO-CATALOG", "the document has no catalog"))?
        .set("Pages", Object::Reference(root));
    doc.prune_objects();
    Ok(())
}

/// Replace every reference to one of `ids` with null.
pub(crate) fn drop_refs(doc: &mut Document, ids: &BTreeSet<ObjectId>) {
    let mut f = |o: &mut Object| {
        if let Object::Reference(r) = o
            && ids.contains(r)
        {
            *o = Object::Null;
        }
    };
    for obj in doc.objects.values_mut() {
        visit_mut(obj, 0, &mut f);
    }
    let mut trailer = Object::Dictionary(std::mem::take(&mut doc.trailer));
    visit_mut(&mut trailer, 0, &mut f);
    if let Object::Dictionary(t) = trailer {
        doc.trailer = t;
    }
}

/// A rectangle `[x0, y0, x1, y1]` with `x0 <= x1` and `y0 <= y1`.
pub(crate) type Rect = [f32; 4];

/// Normalize a rectangle object.
pub(crate) fn rect_of(doc: &Document, obj: Option<&Object>) -> Option<Rect> {
    let arr = match resolve(doc, obj?)? {
        Object::Array(a) => a,
        _ => return None,
    };
    let v: Vec<f32> = arr
        .iter()
        .filter_map(|o| resolve(doc, o).and_then(num))
        .collect();
    let (a, b, c, d) = (*v.first()?, *v.get(1)?, *v.get(2)?, *v.get(3)?);
    if ![a, b, c, d].iter().all(|x| x.is_finite()) {
        return None;
    }
    Some([a.min(c), b.min(d), a.max(c), b.max(d)])
}

/// The visible box of a page (CropBox within MediaBox) and its rotation.
pub(crate) fn page_geometry(doc: &Document, page: &PageRef) -> (Rect, i64) {
    let dict = doc.get_dictionary(page.id).ok();
    let own = |k: &[u8]| dict.and_then(|d| d.get(k).ok());
    let media = rect_of(doc, own(b"MediaBox").or(page.inherited.media_box.as_ref()))
        .filter(|r| r[2] - r[0] > 0.0 && r[3] - r[1] > 0.0)
        .unwrap_or([0.0, 0.0, 612.0, 792.0]);
    let crop = rect_of(doc, own(b"CropBox").or(page.inherited.crop_box.as_ref()))
        .map(|c| intersect(c, media))
        .filter(|r| r[2] - r[0] > 0.0 && r[3] - r[1] > 0.0)
        .unwrap_or(media);
    let rotate = own(b"Rotate")
        .or(page.inherited.rotate.as_ref())
        .and_then(|o| resolve(doc, o))
        .and_then(|o| o.as_i64().ok())
        .unwrap_or(0)
        .rem_euclid(360);
    (crop, rotate)
}

/// Intersection of two rectangles (may be empty).
pub(crate) fn intersect(a: Rect, b: Rect) -> Rect {
    [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ]
}

/// The page's resource dictionary, resolved (own or inherited).
pub(crate) fn page_resources<'a>(doc: &'a Document, page: &'a PageRef) -> Option<&'a Dictionary> {
    let dict = doc.get_dictionary(page.id).ok()?;
    match dict.get(b"Resources") {
        Ok(o) => dict_of(doc, o),
        Err(_) => dict_of(doc, page.inherited.resources.as_ref()?),
    }
}

/// Concatenated, decoded content of a page.
pub(crate) fn page_content(ctx: &Ctx, doc: &Document, page_id: ObjectId) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let Ok(dict) = doc.get_dictionary(page_id) else {
        return Ok(out);
    };
    let streams: Vec<&Object> = match dict.get(b"Contents").ok().and_then(|o| resolve(doc, o)) {
        Some(Object::Array(a)) => a.iter().collect(),
        Some(o @ Object::Stream(_)) => vec![o],
        _ => Vec::new(),
    };
    for s in streams {
        if let Some(Object::Stream(stream)) = resolve(doc, s) {
            let data = stream_data(ctx, stream)?;
            out.extend_from_slice(&data);
            out.push(b'\n');
            ctx.limits
                .check_decompressed(out.len() as u64, (out.len() as u64 / 100).max(1 << 20))?;
        }
    }
    Ok(out)
}

/// Replace a page's content with one new compressed stream.
pub(crate) fn set_page_content(doc: &mut Document, page_id: ObjectId, data: Vec<u8>) -> Result<()> {
    let id = add(doc, compressed_stream(Dictionary::new(), data));
    doc.get_dictionary_mut(page_id)
        .map_err(|_| corrupt("PAGE", "a page object is missing"))?
        .set("Contents", Object::Reference(id));
    Ok(())
}

/// Wrap the existing content in `q`/`Q` and append `extra` after it, so the
/// new drawing starts from a clean graphics state.
pub(crate) fn append_content(doc: &mut Document, page_id: ObjectId, extra: Vec<u8>) -> Result<()> {
    let existing: Vec<Object> = {
        let dict = doc
            .get_dictionary(page_id)
            .map_err(|_| corrupt("PAGE", "a page object is missing"))?;
        match dict.get(b"Contents") {
            Ok(Object::Reference(id)) => match doc.objects.get(id) {
                Some(Object::Array(a)) => a.clone(),
                _ => vec![Object::Reference(*id)],
            },
            Ok(Object::Array(a)) => a.clone(),
            _ => Vec::new(),
        }
    };
    let pre = add(doc, Stream::new(Dictionary::new(), b"q\n".to_vec()));
    let mut post = b"\nQ\n".to_vec();
    post.extend_from_slice(&extra);
    let post = add(doc, compressed_stream(Dictionary::new(), post));
    let mut list = vec![Object::Reference(pre)];
    list.extend(existing);
    list.push(Object::Reference(post));
    doc.get_dictionary_mut(page_id)
        .map_err(|_| corrupt("PAGE", "a page object is missing"))?
        .set("Contents", list);
    Ok(())
}

/// Give the page its own resource dictionary (and its own copy of the
/// `category` sub-dictionary), so changes do not leak into other pages.
/// Returns nothing; afterwards `doc.get_dictionary_mut(page)` holds them inline.
pub(crate) fn privatize_resources(
    doc: &mut Document,
    page: &PageRef,
    category: &[u8],
) -> Result<()> {
    let mut res = page_resources(doc, page).cloned().unwrap_or_default();
    let sub = res
        .get(category)
        .ok()
        .and_then(|o| dict_of(doc, o))
        .cloned()
        .unwrap_or_default();
    res.set(category.to_vec(), Object::Dictionary(sub));
    doc.get_dictionary_mut(page.id)
        .map_err(|_| corrupt("PAGE", "a page object is missing"))?
        .set("Resources", Object::Dictionary(res));
    Ok(())
}

/// Add `obj` to the page's resources under `category` with a fresh name
/// starting with `prefix`; returns the name.
pub(crate) fn add_resource(
    doc: &mut Document,
    page: &PageRef,
    category: &[u8],
    prefix: &str,
    obj: Object,
) -> Result<Vec<u8>> {
    privatize_resources(doc, page, category)?;
    let dict = doc
        .get_dictionary_mut(page.id)
        .map_err(|_| corrupt("PAGE", "a page object is missing"))?;
    let res = dict
        .get_mut(b"Resources")
        .and_then(Object::as_dict_mut)
        .map_err(|_| OxiError::internal("resources were not privatized"))?;
    let sub = res
        .get_mut(category)
        .and_then(Object::as_dict_mut)
        .map_err(|_| OxiError::internal("resources were not privatized"))?;
    let mut n = 1u32;
    let name = loop {
        let candidate = format!("{prefix}{n}").into_bytes();
        if !sub.has(&candidate) {
            break candidate;
        }
        n = n.saturating_add(1);
    };
    sub.set(name.clone(), obj);
    Ok(name)
}

// ---------------------------------------------------------------- options

/// Parse a 1-based page selection such as `1-3,5,8-` against `count` pages.
/// `None` or an empty string selects every page. Returns 0-based indices in
/// the given order.
pub(crate) fn parse_pages(spec: Option<&str>, count: usize) -> Result<Vec<usize>> {
    let Some(spec) = spec.map(str::trim).filter(|s| !s.is_empty() && *s != "all") else {
        return Ok((0..count).collect());
    };
    let bad = |part: &str| {
        usage(
            "PAGE-RANGE",
            format!("`{part}` is not a valid page selection for a {count}-page document"),
        )
        .with_hint("use page numbers and ranges such as 1-3,5,8- (pages start at 1)")
    };
    let number = |s: &str, part: &str| -> Result<usize> {
        let s = s.trim();
        if s == "last" || s == "z" {
            return Ok(count);
        }
        let n: usize = s.parse().map_err(|_| bad(part))?;
        if n == 0 || n > count {
            return Err(bad(part));
        }
        Ok(n)
    };
    let mut out = Vec::new();
    for part in spec
        .split([',', ';'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        if let Some((a, b)) = part.split_once('-') {
            let a = if a.trim().is_empty() {
                1
            } else {
                number(a, part)?
            };
            let b = if b.trim().is_empty() {
                count
            } else {
                number(b, part)?
            };
            if a <= b {
                out.extend((a..=b).map(|n| n - 1));
            } else {
                out.extend((b..=a).rev().map(|n| n - 1));
            }
        } else {
            out.push(number(part, part)? - 1);
        }
    }
    if out.is_empty() {
        return Err(bad(spec));
    }
    Ok(out)
}

/// Parse comma-separated numbers.
pub(crate) fn parse_numbers(s: &str, what: &str) -> Result<Vec<f32>> {
    s.split([',', ' ', ';'])
        .filter(|p| !p.trim().is_empty())
        .map(|p| {
            p.trim()
                .parse::<f32>()
                .ok()
                .filter(|v| v.is_finite())
                .ok_or_else(|| usage("OPTION", format!("`{s}` is not a valid {what}")))
        })
        .collect()
}

/// Parse `x,y,w,h` into a rectangle.
pub(crate) fn parse_rect(s: &str) -> Result<Rect> {
    let v = parse_numbers(s, "rectangle (x,y,w,h in points)")?;
    match v.as_slice() {
        [x, y, w, h] if *w > 0.0 && *h > 0.0 => Ok([*x, *y, x + w, y + h]),
        _ => Err(usage(
            "OPTION",
            format!("`{s}` is not a rectangle; give x,y,w,h in points with positive w and h"),
        )),
    }
}

/// Parse a color `#rrggbb`, `r,g,b` (0-1) or a few names into RGB 0-1.
pub(crate) fn parse_color(s: &str) -> Result<[f32; 3]> {
    let s = s.trim();
    let named = match s.to_ascii_lowercase().as_str() {
        "black" => Some([0.0, 0.0, 0.0]),
        "white" => Some([1.0, 1.0, 1.0]),
        "red" => Some([0.8, 0.0, 0.0]),
        "green" => Some([0.0, 0.6, 0.0]),
        "blue" => Some([0.0, 0.0, 0.8]),
        "gray" | "grey" => Some([0.5, 0.5, 0.5]),
        "yellow" => Some([1.0, 0.9, 0.0]),
        _ => None,
    };
    if let Some(c) = named {
        return Ok(c);
    }
    if let Some(hex) = s.strip_prefix('#')
        && hex.len() == 6
        && let Ok(v) = u32::from_str_radix(hex, 16)
    {
        let ch = |shift: u32| ((v >> shift) & 0xFF) as f32 / 255.0;
        return Ok([ch(16), ch(8), ch(0)]);
    }
    match parse_numbers(s, "color")?.as_slice() {
        [r, g, b] if [r, g, b].iter().all(|c| (0.0..=1.0).contains(*c)) => Ok([*r, *g, *b]),
        _ => Err(usage(
            "OPTION",
            format!("`{s}` is not a color; use #rrggbb, r,g,b in 0..1, or a name"),
        )),
    }
}

/// Format a number compactly for content streams.
pub(crate) fn fmt_num(v: f32) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" { "0".into() } else { s.to_string() }
}

/// PDF date string from seconds since the epoch (UTC).
pub(crate) fn pdf_date(epoch: i64) -> String {
    let (y, mo, d, h, mi, s) = civil(epoch);
    format!("D:{y:04}{mo:02}{d:02}{h:02}{mi:02}{s:02}Z")
}

/// RFC 3339 date from seconds since the epoch (UTC).
pub(crate) fn iso_date(epoch: i64) -> String {
    let (y, mo, d, h, mi, s) = civil(epoch);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
}

/// Convert a PDF date (`D:YYYYMMDDHHmmSS...`) to RFC 3339, best effort.
pub(crate) fn pdf_date_to_iso(s: &str) -> Option<String> {
    let s = s.strip_prefix("D:").unwrap_or(s);
    let digits: String = s.chars().take_while(char::is_ascii_digit).collect();
    if digits.len() < 4 {
        return None;
    }
    let part = |a: usize, b: usize, def: &str| digits.get(a..b).unwrap_or(def).to_string();
    Some(format!(
        "{}-{}-{}T{}:{}:{}Z",
        part(0, 4, "1970"),
        part(4, 6, "01"),
        part(6, 8, "01"),
        part(8, 10, "00"),
        part(10, 12, "00"),
        part(12, 14, "00")
    ))
}

fn civil(epoch: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = epoch.div_euclid(86_400);
    let secs = epoch.rem_euclid(86_400);
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = if m <= 2 { y + 1 } else { y };
    (
        y,
        m,
        d,
        (secs / 3600) as u32,
        ((secs % 3600) / 60) as u32,
        (secs % 60) as u32,
    )
}

/// A stable 128-bit fingerprint (two FNV-1a passes), for `/ID` entries.
pub(crate) fn fingerprint(data: &[u8]) -> [u8; 16] {
    let mut a: u64 = 0xcbf2_9ce4_8422_2325;
    let mut b: u64 = 0x84222325_cbf29ce4;
    for &byte in data {
        a = (a ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3);
        b = (b ^ u64::from(byte.rotate_left(3))).wrapping_mul(0x100_0000_01b3);
    }
    let mut out = [0u8; 16];
    out[..8].copy_from_slice(&a.to_be_bytes());
    out[8..].copy_from_slice(&b.to_be_bytes());
    out
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn page_ranges() {
        assert_eq!(parse_pages(Some("1-3,5"), 6).unwrap(), vec![0, 1, 2, 4]);
        assert_eq!(parse_pages(Some("5-"), 6).unwrap(), vec![4, 5]);
        assert_eq!(parse_pages(Some("3-1"), 6).unwrap(), vec![2, 1, 0]);
        assert_eq!(parse_pages(None, 2).unwrap(), vec![0, 1]);
        assert_eq!(
            parse_pages(Some("7"), 6).unwrap_err().code,
            "E-PDF-PAGE-RANGE"
        );
        assert!(parse_pages(Some("x"), 6).is_err());
    }

    #[test]
    fn dates() {
        assert_eq!(pdf_date(0), "D:19700101000000Z");
        assert_eq!(iso_date(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(
            pdf_date_to_iso("D:20240102030405+01'00").unwrap(),
            "2024-01-02T03:04:05Z"
        );
    }

    #[test]
    fn numbers_and_colors() {
        assert_eq!(fmt_num(1.5), "1.5");
        assert_eq!(fmt_num(2.0), "2");
        assert_eq!(parse_color("#ff0000").unwrap(), [1.0, 0.0, 0.0]);
        assert!(parse_color("nope").is_err());
        assert_eq!(parse_rect("1,2,3,4").unwrap(), [1.0, 2.0, 4.0, 6.0]);
    }
}
