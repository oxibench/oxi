//! `sheet.strip`: drop author, title and revision metadata from a workbook.
//!
//! Cell values are copied unchanged. `docProps/core.xml` (XLSX) and `meta.xml`
//! (ODS) are replaced with empty property parts. CSV, TSV and Parquet have no
//! document-property part and pass through.

use crate::zipio::{Package, PackageWriter};
use oxi_core::format::{CSV, ODS, PARQUET, TSV, XLSX};
use oxi_core::{Blob, Bytes, Ctx, Kind, Options, OxiError, Result, Role, Signature, Tool, Value};
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};

/// `sheet.strip`.
pub struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "sheet.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove author, title, thumbnail and revision metadata from a spreadsheet; \
         comments keep their text and lose their author and date"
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
            let data = if fmt == XLSX || fmt == ODS {
                strip_zip(ctx, &blob.data)?
            } else if fmt == CSV || fmt == TSV || fmt == PARQUET {
                blob.data.to_vec()
            } else {
                return Err(OxiError::unsupported(
                    "E-SHEET-STRIP",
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

/// ODF elements holding an author's name (comments, tracked changes, fields).
const ODF_AUTHORS: [&str; 6] = [
    "creator",
    "creator-initials",
    "sender-initials",
    "initial-creator",
    "author-name",
    "author-initials",
];

/// ODF dates of comments and tracked changes.
const ODF_DATES: [&str; 2] = ["dc:date", "meta:date-string"];

const EMPTY_META: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
<office:document-meta xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
xmlns:meta=\"urn:oasis:names:tc:opendocument:xmlns:meta:1.0\"><office:meta>\
<meta:generator>Oxibench</meta:generator></office:meta></office:document-meta>";

/// Preview pictures of the first page, which keep showing what was there.
fn is_thumbnail(name: &str) -> bool {
    let n = name.trim_start_matches('/').to_ascii_lowercase();
    n.starts_with("docprops/thumbnail.") || n.starts_with("thumbnails/")
}

fn strip_zip(ctx: &Ctx, data: &Bytes) -> Result<Vec<u8>> {
    let mut pkg = Package::open(ctx, data)?;
    let names = pkg.names().to_vec();
    let mut w = PackageWriter::new();
    if names.iter().any(|n| n.eq_ignore_ascii_case("mimetype")) {
        let bytes = pkg.read(ctx, "mimetype")?.unwrap_or_default();
        w.add("mimetype", &bytes, true)?;
    }
    for name in &names {
        if name.ends_with('/') || name.eq_ignore_ascii_case("mimetype") || is_thumbnail(name) {
            continue;
        }
        ctx.check_cancelled()?;
        let bytes = pkg.read(ctx, name)?.unwrap_or_default();
        let rewritten = rewrite(name, &bytes)?;
        w.add(name, &rewritten, false)?;
    }
    w.finish()
}

fn rewrite(name: &str, data: &[u8]) -> Result<Vec<u8>> {
    let n = name.trim_start_matches('/').to_ascii_lowercase();
    let fixed = match n.as_str() {
        "docprops/core.xml" => Some(EMPTY_CORE),
        "docprops/app.xml" => Some(EMPTY_APP),
        "docprops/custom.xml" => Some(EMPTY_CUSTOM),
        "meta.xml" => Some(EMPTY_META),
        _ => None,
    };
    if let Some(part) = fixed {
        return Ok(part.as_bytes().to_vec());
    }
    let xl = n.starts_with("xl/") && n.ends_with(".xml");
    let attrs = |attrs| Scrub {
        attrs,
        ..Scrub::default()
    };
    let what = match n.as_str() {
        "_rels/.rels" => Scrub {
            no_match: Some(("Target", "docprops/thumbnail.")),
            ..Scrub::default()
        },
        "[content_types].xml" => Scrub {
            no_match: Some(("PartName", "docprops/thumbnail.")),
            ..Scrub::default()
        },
        "meta-inf/manifest.xml" => Scrub {
            no_match: Some(("full-path", "thumbnails/")),
            ..Scrub::default()
        },
        "content.xml" | "styles.xml" => Scrub {
            texts: &ODF_AUTHORS,
            no_elems: &ODF_DATES,
            ..Scrub::default()
        },
        // Who shares the file, and the folder it was last saved in.
        "xl/workbook.xml" => attrs(&["userName", "url"]),
        _ if xl && n.starts_with("xl/persons/") => attrs(&["displayName", "userId"]),
        "xl/revisions/usernames.xml" => attrs(&["name"]),
        _ if xl && n.starts_with("xl/revisions/") => attrs(&["userName"]),
        _ if xl && n.starts_with("xl/threadedcomments/") => Scrub {
            no_attrs: &["dT"],
            ..Scrub::default()
        },
        _ if xl && n.contains("comment") => Scrub {
            texts: &["author"],
            ..Scrub::default()
        },
        _ => return Ok(data.to_vec()),
    };
    let (out, dropped) = blank(data, &what)?;
    if what.texts != ["author"] {
        return Ok(out);
    }
    // Excel also opens each note with its author's name as a text run.
    let mut out = String::from_utf8_lossy(&out).into_owned();
    for author in dropped.iter().filter(|a| !a.trim().is_empty()) {
        out = out.replace(&format!(">{author}:<"), "><");
    }
    Ok(out.into_bytes())
}

/// What to scrub from one part. Attribute names and `texts` ignore prefixes.
#[derive(Default)]
struct Scrub<'a> {
    /// Attributes to empty.
    attrs: &'a [&'a str],
    /// Elements whose text is emptied.
    texts: &'a [&'a str],
    /// Attributes to remove, such as dates, which may not be empty.
    no_attrs: &'a [&'a str],
    /// Elements to remove, by full name.
    no_elems: &'a [&'a str],
    /// Elements to remove when this attribute starts with this (lower case).
    no_match: Option<(&'a str, &'a str)>,
}

/// Apply `what` to an XML part. The rest is written back as read, so ids and
/// the links between parts survive. Also returns the text of each element emptied.
fn blank(data: &[u8], what: &Scrub) -> Result<(Vec<u8>, Vec<String>)> {
    let bad = |e: &dyn std::fmt::Display| {
        OxiError::corrupt(
            "E-SHEET-STRIP-XML",
            format!("cannot remove names from a damaged part: {e}"),
        )
    };
    let gone = |e: &BytesStart<'_>| -> Result<bool> {
        if what.no_elems.contains(&e.name().as_ref()) {
            return Ok(true);
        }
        let Some((key, prefix)) = what.no_match else {
            return Ok(false);
        };
        for a in e.attributes() {
            let a = a.map_err(|e| bad(&e))?;
            let value = a.value.trim_start_matches('/').to_ascii_lowercase();
            if a.key.local_name().as_ref() == key && value.starts_with(prefix) {
                return Ok(true);
            }
        }
        Ok(false)
    };
    let scrub = |e: BytesStart<'_>| -> Result<BytesStart<'static>> {
        let mut new = BytesStart::new(e.name().as_ref().to_string());
        let mut hit = false;
        for a in e.attributes() {
            let a = a.map_err(|e| bad(&e))?;
            let key = a.key.local_name();
            if what.no_attrs.contains(&key.as_ref()) {
                hit = true;
            } else if what.attrs.contains(&key.as_ref()) {
                new.push_attribute((a.key.as_ref(), ""));
                hit = true;
            } else {
                new.push_attribute(a);
            }
        }
        Ok(if hit { new } else { e.into_owned() })
    };
    let xml = std::str::from_utf8(data).map_err(|e| bad(&e))?;
    let mut reader = Reader::from_str(xml);
    let mut out = Writer::new(Vec::new());
    let mut dropped: Vec<String> = Vec::new();
    let mut inside = 0u32;
    // Depth inside an element that is being removed.
    let mut skip = 0u32;
    loop {
        let event = match reader.read_event().map_err(|e| bad(&e))? {
            Event::Eof => break,
            Event::Start(e) if skip > 0 || gone(&e)? => {
                skip = skip.saturating_add(1);
                continue;
            }
            Event::End(_) if skip > 0 => {
                skip -= 1;
                continue;
            }
            _ if skip > 0 => continue,
            Event::Empty(e) if gone(&e)? => continue,
            Event::Start(e) => {
                if inside == 0 && what.texts.contains(&e.local_name().as_ref()) {
                    dropped.push(String::new());
                    inside = 1;
                } else if inside > 0 {
                    inside = inside.saturating_add(1);
                }
                Event::Start(scrub(e)?)
            }
            Event::Empty(e) => Event::Empty(scrub(e)?),
            Event::End(e) => {
                inside = inside.saturating_sub(1);
                Event::End(e)
            }
            Event::Text(t) if inside > 0 => {
                if let Some(last) = dropped.last_mut() {
                    last.push_str(&t);
                }
                continue;
            }
            Event::GeneralRef(r) if inside > 0 => {
                if let Some(last) = dropped.last_mut() {
                    last.push_str(&format!("&{};", &*r));
                }
                continue;
            }
            Event::CData(_) if inside > 0 => continue,
            other => other,
        };
        out.write_event(event).map_err(|e| bad(&e))?;
    }
    Ok((out.into_inner(), dropped))
}
