//! A small, hardened XML tree built from quick-xml's streaming reader.
//!
//! - Document type declarations are rejected outright, so no DTD is ever read
//!   and no external or internal entity is ever expanded (billion laughs, XXE).
//! - Only the five predefined entities and character references are resolved.
//! - Nesting depth is checked against `ctx.limits.check_depth` on every element.
//! - Namespace prefixes are rewritten to canonical ones by namespace URI, so
//!   `w:p` means WordprocessingML whatever prefix the producer chose.

use oxi_core::{Ctx, OxiError, Result};
use quick_xml::events::Event;
use quick_xml::reader::Reader;

/// One XML element.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Element {
    /// Canonical qualified name, such as `w:p` or `text:span`.
    pub name: String,
    /// Attributes with canonical qualified names, in document order.
    pub attrs: Vec<(String, String)>,
    /// Child nodes.
    pub children: Vec<Node>,
}

/// A child node.
#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    /// Element.
    Elem(Element),
    /// Character data (text or CDATA), entities resolved.
    Text(String),
}

const NAMESPACES: &[(&str, &str)] = &[
    (
        "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "w",
    ),
    ("http://purl.oclc.org/ooxml/wordprocessingml/main", "w"),
    (
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "r",
    ),
    (
        "http://purl.oclc.org/ooxml/officeDocument/relationships",
        "r",
    ),
    (
        "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
        "wp",
    ),
    ("http://schemas.openxmlformats.org/drawingml/2006/main", "a"),
    (
        "http://schemas.openxmlformats.org/drawingml/2006/picture",
        "pic",
    ),
    ("urn:schemas-microsoft-com:vml", "v"),
    ("urn:schemas-microsoft-com:office:office", "o"),
    (
        "http://schemas.openxmlformats.org/markup-compatibility/2006",
        "mc",
    ),
    (
        "http://schemas.openxmlformats.org/package/2006/relationships",
        "pr",
    ),
    (
        "http://schemas.openxmlformats.org/package/2006/content-types",
        "ct",
    ),
    (
        "http://schemas.openxmlformats.org/officeDocument/2006/math",
        "m",
    ),
    (
        "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
        "cp",
    ),
    ("http://purl.org/dc/elements/1.1/", "dc"),
    ("http://purl.org/dc/terms/", "dcterms"),
    (
        "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties",
        "ep",
    ),
    ("urn:oasis:names:tc:opendocument:xmlns:office:1.0", "office"),
    ("urn:oasis:names:tc:opendocument:xmlns:text:1.0", "text"),
    ("urn:oasis:names:tc:opendocument:xmlns:style:1.0", "style"),
    ("urn:oasis:names:tc:opendocument:xmlns:table:1.0", "table"),
    ("urn:oasis:names:tc:opendocument:xmlns:drawing:1.0", "draw"),
    (
        "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0",
        "fo",
    ),
    (
        "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0",
        "svg",
    ),
    ("urn:oasis:names:tc:opendocument:xmlns:meta:1.0", "meta"),
    (
        "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0",
        "manifest",
    ),
    ("urn:oasis:names:tc:opendocument:xmlns:script:1.0", "script"),
    ("http://www.w3.org/1999/xlink", "xlink"),
    ("http://www.idpf.org/2007/opf", "opf"),
    (
        "urn:oasis:names:tc:opendocument:xmlns:container",
        "container",
    ),
    ("http://www.w3.org/1999/xhtml", ""),
    ("http://www.idpf.org/2007/ops", "epub"),
    ("http://www.w3.org/XML/1998/namespace", "xml"),
];

impl Element {
    /// Attribute value by canonical name.
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
    /// Child elements.
    pub fn elems(&self) -> impl Iterator<Item = &Element> {
        self.children.iter().filter_map(|n| match n {
            Node::Elem(e) => Some(e),
            Node::Text(_) => None,
        })
    }
    /// First child element with this name.
    pub fn child(&self, name: &str) -> Option<&Element> {
        self.elems().find(|e| e.name == name)
    }
    /// All child elements with this name.
    pub fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Element> {
        self.elems().filter(move |e| e.name == name)
    }
    /// Concatenated text of this element and its descendants.
    pub fn text(&self) -> String {
        let mut out = String::new();
        self.collect_text(&mut out);
        out
    }
    fn collect_text(&self, out: &mut String) {
        for c in &self.children {
            match c {
                Node::Text(t) => out.push_str(t),
                Node::Elem(e) => e.collect_text(out),
            }
        }
    }
    /// Depth-first search for the first descendant with this name.
    pub fn find(&self, name: &str) -> Option<&Element> {
        for e in self.elems() {
            if e.name == name {
                return Some(e);
            }
            if let Some(f) = e.find(name) {
                return Some(f);
            }
        }
        None
    }
    /// Visit every descendant element (pre-order), iteratively.
    pub fn descendants(&self) -> Vec<&Element> {
        let mut out = Vec::new();
        let mut stack: Vec<&Element> = self.elems().collect();
        stack.reverse();
        while let Some(e) = stack.pop() {
            out.push(e);
            let mut kids: Vec<&Element> = e.elems().collect();
            kids.reverse();
            stack.extend(kids);
        }
        out
    }
    /// The local part of the name (after the prefix).
    pub fn local(&self) -> &str {
        self.name.rsplit(':').next().unwrap_or(&self.name)
    }
}

fn canonical_prefix(uri: &str) -> Option<&'static str> {
    NAMESPACES.iter().find(|(u, _)| *u == uri).map(|(_, p)| *p)
}

fn xml_err(code: &str, e: impl std::fmt::Display) -> OxiError {
    OxiError::corrupt(code, format!("malformed XML: {e}"))
}

/// Parse an XML document into its root element.
///
/// `what` names the part (for error messages). Fails with `E-OFFICE-XML` on
/// malformed input, `E-OFFICE-DTD` on any document type declaration and
/// `E-LIMIT-DEPTH` when nesting is too deep.
pub fn parse(ctx: &Ctx, data: &[u8], what: &str) -> Result<Element> {
    parse_with(ctx, data, what, false)
}

/// Like [`parse`], but tolerant of HTML-style unmatched end tags (used for XHTML).
pub fn parse_with(ctx: &Ctx, data: &[u8], what: &str, lenient: bool) -> Result<Element> {
    let text = decode_text(data).map_err(|e| e.in_file(what.to_string()))?;
    let mut reader = Reader::from_str(&text);
    {
        let cfg = reader.config_mut();
        cfg.check_end_names = !lenient;
        cfg.allow_unmatched_ends = lenient;
        cfg.expand_empty_elements = false;
        cfg.trim_text_start = false;
        cfg.trim_text_end = false;
    }
    // Stack of open elements, with their namespace scopes.
    let mut stack: Vec<(Element, Vec<(String, String)>)> = vec![(Element::default(), Vec::new())];
    let mut scopes: Vec<(String, String)> = Vec::new(); // (prefix, uri), innermost last
    let mut events = 0u64;
    loop {
        let ev = reader
            .read_event()
            .map_err(|e| xml_err("E-OFFICE-XML", e).in_file(what.to_string()))?;
        events += 1;
        if events.is_multiple_of(4096) {
            ctx.check_cancelled()?;
        }
        match ev {
            Event::Start(start) => {
                let depth = u32::try_from(stack.len()).unwrap_or(u32::MAX);
                ctx.limits.check_depth(depth)?;
                let (el, decls) = open_element(&start, &mut scopes, what)?;
                stack.push((el, decls));
            }
            Event::Empty(start) => {
                let depth = u32::try_from(stack.len()).unwrap_or(u32::MAX);
                ctx.limits.check_depth(depth)?;
                let (el, decls) = open_element(&start, &mut scopes, what)?;
                for _ in 0..decls.len() {
                    scopes.pop();
                }
                if let Some((parent, _)) = stack.last_mut() {
                    parent.children.push(Node::Elem(el));
                }
            }
            Event::End(_) => {
                if stack.len() <= 1 {
                    if lenient {
                        continue;
                    }
                    return Err(xml_err("E-OFFICE-XML", "unexpected end tag").in_file(what));
                }
                if let Some((el, decls)) = stack.pop() {
                    for _ in 0..decls.len() {
                        scopes.pop();
                    }
                    if let Some((parent, _)) = stack.last_mut() {
                        parent.children.push(Node::Elem(el));
                    }
                }
            }
            Event::Text(t) => {
                let s = t.xml10_content();
                push_text(&mut stack, &s);
            }
            Event::CData(c) => {
                let s = c.into_inner().into_owned();
                push_text(&mut stack, &s);
            }
            Event::GeneralRef(r) => {
                let ch = match r.resolve_char_ref() {
                    Ok(Some(c)) => c.to_string(),
                    Ok(None) => {
                        let name = r.xml10_content();
                        match &*name {
                            "lt" => "<".into(),
                            "gt" => ">".into(),
                            "amp" => "&".into(),
                            "quot" => "\"".into(),
                            "apos" => "'".into(),
                            other if lenient => html_entity(other)
                                .map(|c| c.to_string())
                                .unwrap_or_default(),
                            other => {
                                return Err(OxiError::corrupt(
                                    "E-OFFICE-ENTITY",
                                    format!("undefined entity `&{other};`"),
                                )
                                .in_file(what.to_string()));
                            }
                        }
                    }
                    Err(e) => return Err(xml_err("E-OFFICE-XML", e).in_file(what.to_string())),
                };
                push_text(&mut stack, &ch);
            }
            Event::DocType(_) => {
                if lenient {
                    // XHTML commonly carries `<!DOCTYPE html>`; it is skipped, never read.
                    continue;
                }
                return Err(OxiError::corrupt(
                    "E-OFFICE-DTD",
                    "document type declarations are not allowed in office XML",
                )
                .with_hint("the file may be crafted to expand entities; it was not processed")
                .in_file(what.to_string()));
            }
            Event::Eof => break,
            Event::Decl(_) | Event::PI(_) | Event::Comment(_) => {}
        }
    }
    if stack.len() != 1 {
        if !lenient {
            return Err(xml_err(
                "E-OFFICE-XML",
                "unexpected end of document (unclosed elements)",
            )
            .in_file(what.to_string()));
        }
        while stack.len() > 1 {
            if let Some((el, _)) = stack.pop()
                && let Some((parent, _)) = stack.last_mut()
            {
                parent.children.push(Node::Elem(el));
            }
        }
    }
    let (doc, _) = stack
        .pop()
        .ok_or_else(|| xml_err("E-OFFICE-XML", "empty document"))?;
    doc.children
        .into_iter()
        .find_map(|n| match n {
            Node::Elem(e) => Some(e),
            Node::Text(_) => None,
        })
        .ok_or_else(|| xml_err("E-OFFICE-XML", "no root element").in_file(what.to_string()))
}

fn push_text(stack: &mut [(Element, Vec<(String, String)>)], s: &str) {
    if s.is_empty() {
        return;
    }
    if let Some((el, _)) = stack.last_mut() {
        if let Some(Node::Text(prev)) = el.children.last_mut() {
            prev.push_str(s);
        } else {
            el.children.push(Node::Text(s.to_string()));
        }
    }
}

fn open_element(
    start: &quick_xml::events::BytesStart<'_>,
    scopes: &mut Vec<(String, String)>,
    what: &str,
) -> Result<(Element, Vec<(String, String)>)> {
    let mut decls = Vec::new();
    let mut raw_attrs = Vec::new();
    for a in start.attributes().with_checks(false) {
        let a = a.map_err(|e| xml_err("E-OFFICE-XML", e).in_file(what.to_string()))?;
        let key = a.key.as_ref().to_string();
        let value = a
            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
            .map_err(|e| {
                OxiError::corrupt("E-OFFICE-ENTITY", format!("bad attribute value: {e}"))
                    .in_file(what.to_string())
            })?
            .into_owned();
        if key == "xmlns" {
            decls.push((String::new(), value));
        } else if let Some(p) = key.strip_prefix("xmlns:") {
            decls.push((p.to_string(), value));
        } else {
            raw_attrs.push((key, value));
        }
    }
    for d in &decls {
        scopes.push(d.clone());
    }
    let resolve = |qname: &str, is_attr: bool| -> String {
        let (prefix, local) = match qname.split_once(':') {
            Some((p, l)) => (p, l),
            None => ("", qname),
        };
        if prefix == "xml" {
            return format!("xml:{local}");
        }
        if prefix.is_empty() && is_attr {
            return local.to_string();
        }
        let uri = scopes
            .iter()
            .rev()
            .find(|(p, _)| p == prefix)
            .map(|(_, u)| u.as_str());
        match uri.and_then(canonical_prefix) {
            Some("") => local.to_string(),
            Some(c) => format!("{c}:{local}"),
            None if prefix.is_empty() => local.to_string(),
            None => format!("{prefix}:{local}"),
        }
    };
    let name = resolve(start.name().as_ref(), false);
    let attrs = raw_attrs
        .into_iter()
        .map(|(k, v)| (resolve(&k, true), v))
        .collect();
    Ok((
        Element {
            name,
            attrs,
            children: Vec::new(),
        },
        decls,
    ))
}

/// Decode XML bytes to text: UTF-8 (with or without BOM) or UTF-16 with BOM.
pub fn decode_text(data: &[u8]) -> Result<String> {
    if let Some(rest) = data.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8(rest.to_vec())
            .map_err(|_| OxiError::corrupt("E-OFFICE-ENCODING", "invalid UTF-8 text"));
    }
    let utf16 = |rest: &[u8], le: bool| -> Result<String> {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| {
                let pair = [
                    c.first().copied().unwrap_or(0),
                    c.get(1).copied().unwrap_or(0),
                ];
                if le {
                    u16::from_le_bytes(pair)
                } else {
                    u16::from_be_bytes(pair)
                }
            })
            .collect();
        String::from_utf16(&units)
            .map_err(|_| OxiError::corrupt("E-OFFICE-ENCODING", "invalid UTF-16 text"))
    };
    if let Some(rest) = data.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true);
    }
    if let Some(rest) = data.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false);
    }
    String::from_utf8(data.to_vec())
        .map_err(|_| OxiError::corrupt("E-OFFICE-ENCODING", "invalid UTF-8 text"))
}

/// The common named HTML entities (used for lenient XHTML parsing).
pub fn html_entity(name: &str) -> Option<char> {
    Some(match name {
        "nbsp" => '\u{a0}',
        "copy" => '©',
        "reg" => '®',
        "trade" => '™',
        "mdash" => '—',
        "ndash" => '–',
        "hellip" => '…',
        "lsquo" => '‘',
        "rsquo" => '’',
        "ldquo" => '“',
        "rdquo" => '”',
        "laquo" => '«',
        "raquo" => '»',
        "bull" => '•',
        "middot" => '·',
        "deg" => '°',
        "euro" => '€',
        "pound" => '£',
        "yen" => '¥',
        "cent" => '¢',
        "sect" => '§',
        "para" => '¶',
        "times" => '×',
        "divide" => '÷',
        "shy" => '\u{ad}',
        "ensp" => '\u{2002}',
        "emsp" => '\u{2003}',
        "thinsp" => '\u{2009}',
        "zwj" => '\u{200d}',
        "zwnj" => '\u{200c}',
        "lt" => '<',
        "gt" => '>',
        "amp" => '&',
        "quot" => '"',
        "apos" => '\'',
        "larr" => '←',
        "rarr" => '→',
        "uarr" => '↑',
        "darr" => '↓',
        "frac12" => '½',
        "frac14" => '¼',
        "frac34" => '¾',
        "plusmn" => '±',
        "micro" => 'µ',
        "iexcl" => '¡',
        "iquest" => '¿',
        "auml" => 'ä',
        "ouml" => 'ö',
        "uuml" => 'ü',
        "Auml" => 'Ä',
        "Ouml" => 'Ö',
        "Uuml" => 'Ü',
        "szlig" => 'ß',
        "eacute" => 'é',
        "egrave" => 'è',
        "aacute" => 'á',
        "agrave" => 'à',
        "ccedil" => 'ç',
        "ntilde" => 'ñ',
        _ => return None,
    })
}

/// A tiny XML writer that produces deterministic output.
#[derive(Default)]
pub struct Writer {
    /// The XML text so far.
    pub out: String,
}

impl Writer {
    /// A writer with the standard XML declaration.
    pub fn with_decl() -> Self {
        Self {
            out: "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n".into(),
        }
    }
    /// `<name a="v" ...>`
    pub fn open(&mut self, name: &str, attrs: &[(&str, &str)]) {
        self.out.push('<');
        self.out.push_str(name);
        self.attrs(attrs);
        self.out.push('>');
    }
    /// `<name a="v" .../>`
    pub fn empty(&mut self, name: &str, attrs: &[(&str, &str)]) {
        self.out.push('<');
        self.out.push_str(name);
        self.attrs(attrs);
        self.out.push_str("/>");
    }
    /// `</name>`
    pub fn close(&mut self, name: &str) {
        self.out.push_str("</");
        self.out.push_str(name);
        self.out.push('>');
    }
    /// Escaped text.
    pub fn text(&mut self, t: &str) {
        self.out.push_str(&crate::util::xml_escape(t));
    }
    /// `<name>text</name>`
    pub fn leaf(&mut self, name: &str, attrs: &[(&str, &str)], t: &str) {
        self.open(name, attrs);
        self.text(t);
        self.close(name);
    }
    /// Raw markup.
    pub fn raw(&mut self, s: &str) {
        self.out.push_str(s);
    }
    fn attrs(&mut self, attrs: &[(&str, &str)]) {
        for (k, v) in attrs {
            self.out.push(' ');
            self.out.push_str(k);
            self.out.push_str("=\"");
            self.out.push_str(&crate::util::xml_escape(v));
            self.out.push('"');
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    #[test]
    fn canonical_prefixes() {
        let x = br#"<x:document xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><x:p x:val="1">a &amp; b&#33;</x:p></x:document>"#;
        let root = parse(&ctx(), x, "t").unwrap();
        assert_eq!(root.name, "w:document");
        let p = root.child("w:p").unwrap();
        assert_eq!(p.attr("w:val"), Some("1"));
        assert_eq!(p.text(), "a & b!");
    }

    #[test]
    fn rejects_doctype_and_depth() {
        let bomb = br#"<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><a>&lol2;</a>"#;
        assert_eq!(parse(&ctx(), bomb, "t").unwrap_err().code, "E-OFFICE-DTD");
        let deep = format!("{}{}", "<a>".repeat(10_000), "</a>".repeat(10_000));
        assert_eq!(
            parse(&ctx(), deep.as_bytes(), "t").unwrap_err().code,
            "E-LIMIT-DEPTH"
        );
        assert_eq!(
            parse(&ctx(), b"<a><b></a>", "t").unwrap_err().code,
            "E-OFFICE-XML"
        );
        assert_eq!(
            parse(&ctx(), b"<a>&undefined;</a>", "t").unwrap_err().code,
            "E-OFFICE-ENTITY"
        );
    }
}
