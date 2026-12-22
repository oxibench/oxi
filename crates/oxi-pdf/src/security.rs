//! Security and metadata tools: protect, unlock, metadata, set-metadata, strip.

use crate::util::{self, get, load_input, output, text_of, usage};
use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::{Dictionary, Document, EncryptionState, EncryptionVersion, Object, Permissions};
use oxi_core::format::PDF;
use oxi_core::ir::Data;
use oxi_core::{Ctx, IrKind, Kind, OxiError, Result, Role, Signature, ToolOptions, Value};
use std::collections::BTreeMap;
use std::sync::Arc;

const PDF_KIND: Kind = Kind::Format(PDF);

// ---------------------------------------------------------------- protect

/// Options for `pdf.protect`.
#[derive(ToolOptions, Debug)]
pub struct ProtectOpts {
    /// Password needed to open the file (default: the run's --password)
    user_password: Option<String>,
    /// Password that lifts the restrictions (default: the user password; with any
    /// --no-* limit, a random one that nobody knows)
    owner_password: Option<String>,
    /// Forbid printing
    no_print: bool,
    /// Forbid copying text and images
    no_copy: bool,
    /// Forbid editing, annotating and filling forms
    no_modify: bool,
}

pdf_tool! {
    /// `pdf.protect`: AES-256 encryption.
    Protect {
        id: "pdf.protect",
        summary: "Encrypt with AES-256 (PDF 2.0 security handler, revision 6) and a password",
        signature: Signature::transform(PDF_KIND),
        options: ProtectOpts,
        run: protect,
    }
}

fn random_bytes() -> Result<[u8; 32]> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| {
        OxiError::internal(format!("the system random number generator failed: {e}"))
    })?;
    Ok(bytes)
}

fn random_password() -> Result<String> {
    Ok(random_bytes()?.iter().map(|b| format!("{b:02x}")).collect())
}

fn protect(ctx: &Ctx, inputs: Vec<Value>, o: ProtectOpts) -> Result<Vec<Value>> {
    let user = o
        .user_password
        .clone()
        .or_else(|| ctx.password.clone())
        .ok_or_else(|| {
            usage("PASSWORD-REQUIRED", "no password to encrypt with")
                .with_hint("pass --user-password, or --password")
        })?;
    // The input itself may be encrypted with the same password; open it with ctx.password.
    let (mut doc, name) = load_input(ctx, inputs)?;
    let mut perms = Permissions::all();
    if o.no_print {
        perms.remove(Permissions::PRINTABLE | Permissions::PRINTABLE_IN_HIGH_QUALITY);
    }
    if o.no_copy {
        perms.remove(Permissions::COPYABLE | Permissions::COPYABLE_FOR_ACCESSIBILITY);
    }
    if o.no_modify {
        perms.remove(
            Permissions::MODIFIABLE
                | Permissions::ANNOTABLE
                | Permissions::FILLABLE
                | Permissions::ASSEMBLABLE,
        );
    }
    let key = random_bytes()?;
    let limited = o.no_print || o.no_copy || o.no_modify;
    let owner = match o.owner_password.clone() {
        Some(owner) => owner,
        // Whoever knows the owner password is not bound by the limits, so it
        // must not be the password handed out to open the file.
        None if limited => {
            ctx.warn(
                "W-PDF-OWNER-RANDOM",
                "no owner password was given, so a random one was used: nobody can lift the limits later",
            );
            random_password()?
        }
        None => user.clone(),
    };
    let filter: Arc<dyn CryptFilter> = Arc::new(Aes256CryptFilter);
    let version = EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: &owner,
        user_password: &user,
        permissions: perms,
    };
    let state = util::guarded("encrypting", || EncryptionState::try_from(version))?
        .map_err(|e| usage("PASSWORD", format!("the password cannot be used: {e}")))?;
    if doc.version.as_str() < "1.7" {
        doc.version = "1.7".into();
    }
    if !doc.trailer.has(b"ID") {
        let id = Object::String(
            util::fingerprint(&key).to_vec(),
            lopdf::StringFormat::Hexadecimal,
        );
        doc.trailer.set("ID", vec![id.clone(), id]);
    }
    if ctx.strip_metadata {
        doc.trailer.remove(b"Info");
        if let Ok(c) = doc.catalog_mut() {
            c.remove(b"Metadata");
        }
        doc.prune_objects();
    }
    util::guarded("encrypting", || doc.encrypt(&state))?
        .map_err(|e| OxiError::internal(format!("encryption failed: {e}")))?;
    if ctx.deterministic {
        ctx.warn(
            "W-PDF-NONDETERMINISTIC",
            "encryption uses a fresh random key and salts, so encrypted output differs between runs",
        );
    }
    let mut out = Vec::new();
    util::guarded("writing the file", || doc.save_to(&mut out))?.map_err(util::write_err)?;
    Ok(vec![util::pdf_value(out, name)])
}

// ---------------------------------------------------------------- unlock

pdf_tool! {
    /// `pdf.unlock`: remove encryption with the known password.
    Unlock {
        id: "pdf.unlock",
        summary: "Remove encryption using the password you supply (never cracks passwords)",
        signature: Signature::transform(PDF_KIND),
        options: (),
        run: unlock,
    }
}

fn unlock(ctx: &Ctx, inputs: Vec<Value>, _: ()) -> Result<Vec<Value>> {
    let blob = util::first_blob(inputs)?;
    let raw = util::load_raw(ctx, &blob.data)?;
    if !util::is_encrypted(&raw) {
        // Same structural checks as every other tool, then copy as is.
        util::load(ctx, &blob.data)?;
        ctx.warn(
            "W-PDF-NOT-ENCRYPTED",
            "the PDF is not encrypted; it was copied unchanged",
        );
        return Ok(vec![Value::Bytes(blob)]);
    }
    let mut doc = util::load(ctx, &blob.data)?;
    output(ctx, &mut doc, blob.name)
}

// ---------------------------------------------------------------- metadata

pdf_tool! {
    /// `pdf.metadata`: read document metadata.
    Metadata {
        id: "pdf.metadata",
        summary: "Read document metadata (title, author, dates, XMP)",
        signature: Signature::new(PDF_KIND, Kind::Ir(IrKind::Data), Role::Inspect),
        options: (),
        run: metadata,
    }
}

const INFO_KEYS: [(&str, &[u8]); 8] = [
    ("title", b"Title"),
    ("author", b"Author"),
    ("subject", b"Subject"),
    ("keywords", b"Keywords"),
    ("creator", b"Creator"),
    ("producer", b"Producer"),
    ("created", b"CreationDate"),
    ("modified", b"ModDate"),
];

/// Info dictionary fields as `(key, value)` in a fixed order.
pub(crate) fn info_fields(doc: &Document) -> Vec<(String, String)> {
    let Some(info) = doc
        .trailer
        .get(b"Info")
        .ok()
        .and_then(|o| util::dict_of(doc, o))
    else {
        return Vec::new();
    };
    INFO_KEYS
        .iter()
        .filter_map(|(k, key)| {
            let v = text_of(doc, info.get(key).ok()?)?;
            let v = if k.starts_with("created") || k.starts_with("modified") {
                util::pdf_date_to_iso(&v).unwrap_or(v)
            } else {
                v
            };
            Some(((*k).to_string(), v))
        })
        .collect()
}

/// The XMP packet, if any.
pub(crate) fn xmp(ctx: &Ctx, doc: &Document) -> Option<String> {
    let cat = doc.catalog().ok()?;
    let Some(Object::Stream(s)) = get(doc, cat, b"Metadata") else {
        return None;
    };
    let data = util::stream_data(ctx, s).ok()?;
    Some(String::from_utf8_lossy(&data).into_owned())
}

fn metadata(ctx: &Ctx, inputs: Vec<Value>, _: ()) -> Result<Vec<Value>> {
    let (doc, _) = load_input(ctx, inputs)?;
    let pages = util::pages(ctx, &doc)?;
    let mut fields: Vec<(String, Data)> = info_fields(&doc)
        .into_iter()
        .map(|(k, v)| (k, Data::String(v)))
        .collect();
    fields.push(("version".into(), Data::String(doc.version.clone())));
    fields.push(("pages".into(), Data::Int(pages.len() as i64)));
    let lang = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Lang").ok())
        .and_then(|o| text_of(&doc, o));
    if let Some(lang) = lang {
        fields.push(("language".into(), Data::String(lang)));
    }
    fields.push((
        "xmp".into(),
        xmp(ctx, &doc).map_or(Data::Null, Data::String),
    ));
    Ok(vec![Value::Data(Arc::new(Data::Object(fields)))])
}

// ---------------------------------------------------------------- set-metadata

/// Options for `pdf.set-metadata`.
#[derive(ToolOptions, Debug)]
pub struct SetMetadataOpts {
    /// Document title
    title: Option<String>,
    /// Author
    author: Option<String>,
    /// Subject
    subject: Option<String>,
    /// Keywords
    keywords: Option<String>,
    /// Creating application
    creator: Option<String>,
    /// Producing application
    producer: Option<String>,
    /// Remove every existing field first
    clear: bool,
}

pdf_tool! {
    /// `pdf.set-metadata`: write document metadata.
    SetMetadata {
        id: "pdf.set-metadata",
        summary: "Set document metadata (Info dictionary, mirrored into XMP when present)",
        signature: Signature::transform(PDF_KIND),
        options: SetMetadataOpts,
        run: set_metadata,
    }
}

fn set_metadata(ctx: &Ctx, inputs: Vec<Value>, o: SetMetadataOpts) -> Result<Vec<Value>> {
    let (mut doc, name) = load_input(ctx, inputs)?;
    let mut info = if o.clear {
        Dictionary::new()
    } else {
        doc.trailer
            .get(b"Info")
            .ok()
            .and_then(|i| util::dict_of(&doc, i))
            .cloned()
            .unwrap_or_default()
    };
    for (key, value) in [
        ("Title", &o.title),
        ("Author", &o.author),
        ("Subject", &o.subject),
        ("Keywords", &o.keywords),
        ("Creator", &o.creator),
        ("Producer", &o.producer),
    ] {
        if let Some(v) = value {
            info.set(key, util::text_string(v));
        }
    }
    info.set("ModDate", util::text_string(&util::pdf_date(ctx.now_epoch)));
    let id = doc.add_object(info);
    doc.trailer.set("Info", Object::Reference(id));
    if xmp(ctx, &doc).is_some() {
        let packet = xmp_packet(&doc, None);
        set_xmp(&mut doc, packet);
    }
    doc.prune_objects();
    output(ctx, &mut doc, name)
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// An XMP packet mirroring the Info dictionary, optionally with a PDF/A id.
pub(crate) fn xmp_packet(doc: &Document, pdfa: Option<(u8, &str)>) -> String {
    let fields: BTreeMap<String, String> = info_fields(doc).into_iter().collect();
    let mut body = String::new();
    if let Some(t) = fields.get("title") {
        body.push_str(&format!(
            "<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></dc:title>\n",
            xml_escape(t)
        ));
    }
    if let Some(a) = fields.get("author") {
        body.push_str(&format!(
            "<dc:creator><rdf:Seq><rdf:li>{}</rdf:li></rdf:Seq></dc:creator>\n",
            xml_escape(a)
        ));
    }
    if let Some(s) = fields.get("subject") {
        body.push_str(&format!(
            "<dc:description><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></dc:description>\n",
            xml_escape(s)
        ));
    }
    if let Some(k) = fields.get("keywords") {
        body.push_str(&format!("<pdf:Keywords>{}</pdf:Keywords>\n", xml_escape(k)));
    }
    if let Some(p) = fields.get("producer") {
        body.push_str(&format!("<pdf:Producer>{}</pdf:Producer>\n", xml_escape(p)));
    }
    if let Some(c) = fields.get("creator") {
        body.push_str(&format!(
            "<xmp:CreatorTool>{}</xmp:CreatorTool>\n",
            xml_escape(c)
        ));
    }
    if let Some(c) = fields.get("created") {
        body.push_str(&format!(
            "<xmp:CreateDate>{}</xmp:CreateDate>\n",
            xml_escape(c)
        ));
    }
    if let Some(m) = fields.get("modified") {
        body.push_str(&format!(
            "<xmp:ModifyDate>{}</xmp:ModifyDate>\n",
            xml_escape(m)
        ));
    }
    if let Some((part, conformance)) = pdfa {
        body.push_str(&format!(
            "<pdfaid:part>{part}</pdfaid:part>\n<pdfaid:conformance>{conformance}</pdfaid:conformance>\n"
        ));
    }
    format!(
        "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n\
         <x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\n\
         <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n\
         <rdf:Description rdf:about=\"\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" \
         xmlns:pdf=\"http://ns.adobe.com/pdf/1.3/\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" \
         xmlns:pdfaid=\"http://www.aiim.org/pdfa/ns/id/\">\n{body}</rdf:Description>\n\
         </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end=\"w\"?>"
    )
}

/// Store an XMP packet as the catalog's uncompressed metadata stream.
pub(crate) fn set_xmp(doc: &mut Document, packet: String) {
    let mut d = Dictionary::new();
    d.set("Type", Object::Name(b"Metadata".to_vec()));
    d.set("Subtype", Object::Name(b"XML".to_vec()));
    let id = doc.add_object(lopdf::Stream::new(d, packet.into_bytes()));
    if let Ok(c) = doc.catalog_mut() {
        c.set("Metadata", Object::Reference(id));
    }
}

// ---------------------------------------------------------------- strip

/// Options for `pdf.strip`.
#[derive(ToolOptions, Debug)]
pub struct StripOpts {
    /// Keep the Info dictionary and XMP metadata
    keep_metadata: bool,
}

pdf_tool! {
    /// `pdf.strip`: remove metadata, scripts, attachments and hidden data.
    Strip {
        id: "pdf.strip",
        summary: "Remove metadata, XMP, JavaScript and actions, attachments, thumbnails and other hidden data",
        signature: Signature::transform(PDF_KIND),
        options: StripOpts,
        run: strip,
    }
}

/// Remove active content: JavaScript, launch and other actions, additional
/// actions, XFA. Returns how many things were removed.
pub(crate) fn remove_active_content(doc: &mut Document) -> usize {
    let mut removed = 0usize;
    let risky = |d: &Dictionary| {
        matches!(
            d.get(b"S").and_then(Object::as_name).ok(),
            Some(
                b"JavaScript"
                    | b"Launch"
                    | b"ImportData"
                    | b"SubmitForm"
                    | b"Rendition"
                    | b"Sound"
                    | b"Movie"
                    | b"RichMediaExecute"
                    | b"GoToE"
                    | b"GoToR"
            )
        ) || d.has(b"JS")
    };
    let ids: Vec<_> = doc.objects.keys().copied().collect();
    // Action dictionaries that are separate objects.
    let mut action_ids = std::collections::BTreeSet::new();
    for id in &ids {
        if let Some(Object::Dictionary(d)) = doc.objects.get(id)
            && risky(d)
        {
            action_ids.insert(*id);
        }
    }
    for id in &ids {
        let Some(obj) = doc.objects.get_mut(id) else {
            continue;
        };
        let dict = match obj {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &mut s.dict,
            _ => continue,
        };
        for key in [b"AA".as_slice(), b"JS"] {
            if dict.remove(key).is_some() {
                removed += 1;
            }
        }
        for key in [b"A".as_slice(), b"OpenAction", b"Next"] {
            let drop = match dict.get(key) {
                Ok(Object::Dictionary(a)) => risky(a),
                Ok(Object::Reference(r)) => action_ids.contains(r),
                _ => false,
            };
            if drop {
                dict.remove(key);
                removed += 1;
            }
        }
        if dict.get(b"S").and_then(Object::as_name).ok() == Some(b"JavaScript".as_slice()) {
            dict.remove(b"JS");
        }
    }
    if let Ok(cat) = doc.catalog_mut() {
        for key in [b"AA".as_slice(), b"JavaScript"] {
            if cat.remove(key).is_some() {
                removed += 1;
            }
        }
    }
    // Document-level JavaScript name tree and XFA forms.
    if let Some(names_id) = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Names").ok())
        .and_then(|o| o.as_reference().ok())
    {
        if let Ok(n) = doc.get_dictionary_mut(names_id)
            && n.remove(b"JavaScript").is_some()
        {
            removed += 1;
        }
    } else if let Ok(cat) = doc.catalog_mut()
        && let Ok(Object::Dictionary(n)) = cat.get_mut(b"Names")
        && n.remove(b"JavaScript").is_some()
    {
        removed += 1;
    }
    let af_ref = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .and_then(|o| o.as_reference().ok());
    match af_ref {
        Some(id) => {
            if let Ok(af) = doc.get_dictionary_mut(id)
                && af.remove(b"XFA").is_some()
            {
                removed += 1;
            }
        }
        None => {
            if let Ok(cat) = doc.catalog_mut()
                && let Ok(Object::Dictionary(af)) = cat.get_mut(b"AcroForm")
                && af.remove(b"XFA").is_some()
            {
                removed += 1;
            }
        }
    }
    removed
}

/// Remove embedded files (name tree, file attachment annotations, collections).
pub(crate) fn remove_attachments(doc: &mut Document) -> usize {
    let mut removed = 0;
    let names = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Names").ok())
        .cloned();
    match names {
        Some(Object::Reference(id)) => {
            if let Ok(n) = doc.get_dictionary_mut(id)
                && n.remove(b"EmbeddedFiles").is_some()
            {
                removed += 1;
            }
        }
        Some(Object::Dictionary(_)) => {
            if let Ok(cat) = doc.catalog_mut()
                && let Ok(Object::Dictionary(n)) = cat.get_mut(b"Names")
                && n.remove(b"EmbeddedFiles").is_some()
            {
                removed += 1;
            }
        }
        _ => {}
    }
    if let Ok(cat) = doc.catalog_mut() {
        cat.remove(b"Collection");
        cat.remove(b"AF");
    }
    // File attachment annotations: drop them from every Annots array.
    let attachment_ids: std::collections::BTreeSet<_> = doc
        .objects
        .iter()
        .filter(|(_, o)| {
            matches!(o, Object::Dictionary(d) if d.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"FileAttachment".as_slice()))
        })
        .map(|(id, _)| *id)
        .collect();
    if !attachment_ids.is_empty() {
        removed += attachment_ids.len();
        util::drop_refs(doc, &attachment_ids);
    }
    removed
}

fn is_comment(d: &Dictionary) -> bool {
    matches!(
        d.get(b"Subtype").and_then(Object::as_name),
        Ok(b"Text"
            | b"FreeText"
            | b"Line"
            | b"Square"
            | b"Circle"
            | b"Polygon"
            | b"PolyLine"
            | b"Highlight"
            | b"Underline"
            | b"Squiggly"
            | b"StrikeOut"
            | b"Stamp"
            | b"Caret"
            | b"Ink")
    ) && d.has(b"Rect")
}

fn strip(ctx: &Ctx, inputs: Vec<Value>, o: StripOpts) -> Result<Vec<Value>> {
    let (mut doc, name) = load_input(ctx, inputs)?;
    let pages = util::pages(ctx, &doc)?;
    let mut removed = remove_active_content(&mut doc) + remove_attachments(&mut doc);
    if !o.keep_metadata && doc.trailer.remove(b"Info").is_some() {
        removed += 1;
    }
    // `AF` on a page or annotation would keep an attached file alive.
    let keys: &[&[u8]] = if o.keep_metadata {
        &[b"AF", b"PieceInfo", b"Thumb", b"LastModified"]
    } else {
        &[b"AF", b"Metadata", b"PieceInfo", b"Thumb", b"LastModified"]
    };
    let catalog_xmp = if o.keep_metadata {
        doc.catalog()
            .ok()
            .and_then(|c| c.get(b"Metadata").ok())
            .cloned()
    } else {
        None
    };
    for (k, obj) in doc.objects.values_mut().enumerate() {
        if k % 1024 == 0 {
            ctx.check_cancelled()?;
        }
        let dict = match obj {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &mut s.dict,
            _ => continue,
        };
        for key in keys {
            if dict.remove(key).is_some() {
                removed += 1;
            }
        }
        // A comment's `T` is its author; on a form widget it is the field name.
        if !o.keep_metadata && is_comment(dict) && dict.remove(b"T").is_some() {
            removed += 1;
        }
    }
    if let Some(x) = catalog_xmp
        && let Ok(c) = doc.catalog_mut()
    {
        c.set("Metadata", x);
    }
    if !o.keep_metadata {
        // The file ID can identify the producing system.
        doc.trailer.remove(b"ID");
    }
    doc.prune_objects();
    ctx.progress(pages.len() as u64, pages.len() as u64, "page");
    if removed > 0 {
        ctx.warn(
            "W-PDF-STRIPPED",
            format!("removed {removed} metadata, script, attachment or hidden-data entries"),
        );
    }
    output(ctx, &mut doc, name)
}
