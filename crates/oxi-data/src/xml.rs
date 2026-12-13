//! XML: the mapping between XML and [`Data`](oxi_core::ir::Data).
//!
//! This mapping is stable; changing it is a breaking change.
//!
//! # XML to `Data`
//!
//! - The document becomes an object with one key, the root element's name.
//! - An element with no attributes and no child elements becomes `null` when it
//!   has no text (`<a/>`, `<a></a>`) and a string holding its text otherwise.
//!   Text is never converted to numbers or booleans.
//! - Any other element becomes an object, in this order:
//!   1. one `"@name"` key per attribute, holding its value as a string, in
//!      document order;
//!   2. one key per child element name, in order of first appearance. A name
//!      that appears more than once holds an array of the values in document
//!      order. (An element value is never itself an array, so an array always
//!      means repetition.)
//!   3. `"#text"` holding the element's text, when it has any. In an element
//!      with child elements, whitespace-only text runs are ignored and the
//!      other runs are joined.
//! - Names are kept exactly as written, prefixes included (`soap:Body`), and
//!   namespace declarations are ordinary attributes (`"@xmlns:soap"`).
//! - CDATA sections are text. Character references and the five predefined
//!   entities are resolved. Comments, processing instructions and the XML
//!   declaration are dropped.
//! - The DOCTYPE is skipped, never processed: no DTD is loaded, no entity it
//!   declares is defined, and a reference to any other entity (`&xxe;`) fails
//!   with `E-DATA-XML-ENTITY`. External entities are therefore never read and
//!   entity-expansion bombs cannot expand.
//! - Input must be UTF-8 (`E-DATA-XML-ENCODING` otherwise).
//!
//! What does not survive: comments, processing instructions, the DOCTYPE, the
//! interleaving of text with child elements (mixed content) and the order of
//! differently named children relative to each other when a name repeats
//! (`<a/><b/><a/>` becomes `{"a": [null, null], "b": null}`). The decoder is
//! marked lossy for that reason.
//!
//! # `Data` to XML
//!
//! The inverse of the above, so XML to `Data` to XML gives an equivalent document:
//!
//! - An object with exactly one key whose value is not an array is the root
//!   element. Anything else is wrapped in a root element named by the `root`
//!   option (default `root`).
//! - `"@name"` keys become attributes (their values must be scalars,
//!   `E-DATA-XML-ATTRIBUTE` otherwise) and `"#text"` becomes the text, written
//!   before the child elements.
//! - An array under a key becomes repeated elements with that name. An array
//!   inside an array, or at the root, becomes elements named by the `item`
//!   option (default `item`).
//! - `null` is an empty element; booleans and numbers are written as text, so
//!   types do not survive and the encoder is marked lossy.
//! - Keys that are not valid XML names are rewritten (invalid characters become
//!   `_`, a leading digit gets a `_` prefix) with warning `W-DATA-XML-NAME`.

use crate::model::{EncodeCfg, scalar_text};
use oxi_core::ir::Data;
use oxi_core::{Ctx, OxiError, Result};
use quick_xml::events::Event;
use quick_xml::reader::Reader;

// ---------------------------------------------------------------- decoding

struct Elem {
    name: String,
    attrs: Vec<(String, Data)>,
    children: Vec<(String, Data)>,
    text: String,
    /// Whether some non-whitespace text was seen (for elements with children).
    has_child: bool,
    runs: Vec<String>,
}

impl Elem {
    fn push_text(&mut self, s: &str) {
        match self.runs.last_mut() {
            Some(last) => last.push_str(s),
            None => self.runs.push(s.to_string()),
        }
    }
    fn break_run(&mut self) {
        if self.runs.last().is_some_and(|r| !r.is_empty()) {
            self.runs.push(String::new());
        }
    }
    fn finish(mut self) -> Data {
        if self.has_child {
            self.text = self
                .runs
                .iter()
                .filter(|r| !r.trim().is_empty())
                .map(String::as_str)
                .collect();
        } else {
            self.text = self.runs.concat();
        }
        if self.attrs.is_empty() && self.children.is_empty() {
            return if self.text.is_empty() {
                Data::Null
            } else {
                Data::String(self.text)
            };
        }
        let mut out = self.attrs;
        out.extend(self.children);
        if !self.text.is_empty() {
            out.push(("#text".into(), Data::String(self.text)));
        }
        Data::Object(out)
    }
}

fn add_child(children: &mut Vec<(String, Data)>, name: String, value: Data) {
    if let Some((_, existing)) = children.iter_mut().find(|(k, _)| *k == name) {
        match existing {
            Data::Array(items) => items.push(value),
            other => {
                let first = std::mem::take(other);
                *other = Data::Array(vec![first, value]);
            }
        }
    } else {
        children.push((name, value));
    }
}

fn parse_err(reader: &Reader<&[u8]>, e: impl std::fmt::Display) -> OxiError {
    OxiError::corrupt("E-DATA-XML-PARSE", format!("invalid XML: {e}"))
        .at_offset(reader.buffer_position())
}

fn entity_err(name: &str) -> OxiError {
    OxiError::corrupt(
        "E-DATA-XML-ENTITY",
        format!("reference to undefined entity `&{name};`"),
    )
    .with_hint("DTDs are never processed, so only the five predefined XML entities and character references are allowed")
}

/// Resolve `&name;` to text: character references and predefined entities only.
fn resolve_ref(name: &str) -> Result<String> {
    if let Some(num) = name.strip_prefix('#') {
        let cp = match num.strip_prefix('x') {
            Some(hex) => u32::from_str_radix(hex, 16).ok(),
            None => num.parse::<u32>().ok(),
        };
        return cp
            .and_then(char::from_u32)
            .map(String::from)
            .ok_or_else(|| {
                OxiError::corrupt(
                    "E-DATA-XML-PARSE",
                    format!("invalid character reference `&{name};`"),
                )
            });
    }
    Ok(match name {
        "lt" => "<",
        "gt" => ">",
        "amp" => "&",
        "apos" => "'",
        "quot" => "\"",
        other => return Err(entity_err(other)),
    }
    .to_string())
}

fn str_of(name: &str) -> Result<String> {
    Ok(name.to_string())
}

fn open(reader: &Reader<&[u8]>, e: &quick_xml::events::BytesStart<'_>) -> Result<Elem> {
    let name = str_of(e.name().as_ref())?;
    let mut attrs = Vec::new();
    for a in e.attributes() {
        let a = a.map_err(|err| parse_err(reader, err))?;
        let key = str_of(a.key.as_ref())?;
        let value = a
            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
            .map_err(|err| {
                let msg = err.to_string();
                if msg.contains("entity") || msg.contains("Entity") {
                    OxiError::corrupt("E-DATA-XML-ENTITY", format!("attribute `{key}`: {msg}"))
                        .with_hint("DTDs are never processed, so only the five predefined XML entities and character references are allowed")
                } else {
                    parse_err(reader, err)
                }
            })?;
        if attrs
            .iter()
            .any(|(k, _): &(String, Data)| k.get(1..) == Some(key.as_str()))
        {
            return Err(parse_err(reader, format!("duplicate attribute `{key}`")));
        }
        attrs.push((format!("@{key}"), Data::String(value.into_owned())));
    }
    Ok(Elem {
        name,
        attrs,
        children: Vec::new(),
        text: String::new(),
        has_child: false,
        runs: Vec::new(),
    })
}

/// Decode an XML document with the mapping documented in this module.
pub(crate) fn decode(ctx: &Ctx, bytes: &[u8]) -> Result<Data> {
    ctx.limits.check_input(bytes.len() as u64)?;
    let text = crate::json::utf8(bytes, "XML")?;
    let mut reader = Reader::from_str(text);
    {
        let cfg = reader.config_mut();
        cfg.trim_text(false);
        cfg.expand_empty_elements = false;
        cfg.check_end_names = true;
    }
    let mut stack: Vec<Elem> = Vec::new();
    let mut root: Option<Data> = None;
    let mut events: u64 = 0;
    let mut saw_dtd = false;
    loop {
        events += 1;
        if events.is_multiple_of(65_536) {
            ctx.check_cancelled()?;
            ctx.progress(reader.buffer_position(), text.len() as u64, "byte");
        }
        let event = reader.read_event().map_err(|e| parse_err(&reader, e))?;
        match event {
            Event::Start(_) | Event::Empty(_) if root.is_some() => {
                return Err(parse_err(&reader, "more than one root element"));
            }
            Event::Start(e) => {
                ctx.limits.check_depth(stack.len() as u32 + 1)?;
                let elem = open(&reader, &e)?;
                if let Some(parent) = stack.last_mut() {
                    parent.has_child = true;
                    parent.break_run();
                }
                stack.push(elem);
            }
            Event::Empty(e) => {
                ctx.limits.check_depth(stack.len() as u32 + 1)?;
                let elem = open(&reader, &e)?;
                close(&mut stack, &mut root, elem);
            }
            Event::End(_) => {
                let elem = stack
                    .pop()
                    .ok_or_else(|| parse_err(&reader, "closing tag without an opening tag"))?;
                close(&mut stack, &mut root, elem);
            }
            Event::Text(t) => {
                let s = t.xml10_content();
                match stack.last_mut() {
                    Some(top) => top.push_text(&s),
                    None if s.trim().is_empty() => {}
                    None => return Err(parse_err(&reader, "text outside the root element")),
                }
            }
            Event::CData(c) => {
                let s = c.xml10_content();
                match stack.last_mut() {
                    Some(top) => top.push_text(&s),
                    None => return Err(parse_err(&reader, "CDATA outside the root element")),
                }
            }
            Event::GeneralRef(r) => {
                let name = r.into_inner();
                let s = resolve_ref(&name)?;
                match stack.last_mut() {
                    Some(top) => top.push_text(&s),
                    None => {
                        return Err(parse_err(
                            &reader,
                            "entity reference outside the root element",
                        ));
                    }
                }
            }
            Event::DocType(_) => saw_dtd = true,
            Event::Comment(_) | Event::PI(_) | Event::Decl(_) => {}
            Event::Eof => break,
        }
    }
    if !stack.is_empty() {
        return Err(parse_err(
            &reader,
            "unexpected end of input: unclosed element",
        ));
    }
    if saw_dtd {
        ctx.warn(
            "W-DATA-XML-DTD",
            "the document type declaration (DTD) was ignored; its entities are not expanded",
        );
    }
    root.ok_or_else(|| {
        OxiError::corrupt("E-DATA-XML-PARSE", "the XML document has no root element")
    })
}

fn close(stack: &mut [Elem], root: &mut Option<Data>, elem: Elem) {
    let name = elem.name.clone();
    let value = elem.finish();
    match stack.last_mut() {
        Some(parent) => {
            parent.has_child = true;
            parent.break_run();
            add_child(&mut parent.children, name, value);
        }
        None => *root = Some(Data::Object(vec![(name, value)])),
    }
}

// ---------------------------------------------------------------- probing

/// What the prober reports about an XML file, without resolving entities.
pub(crate) struct XmlScan {
    pub root: Option<String>,
    pub elements: u64,
    pub max_depth: u32,
    pub has_dtd: bool,
    pub external_refs: bool,
    pub entity_declarations: u64,
}

/// Scan structure only. Entity references are counted, never resolved.
pub(crate) fn scan(ctx: &Ctx, bytes: &[u8]) -> Result<XmlScan> {
    let text = crate::json::utf8(bytes, "XML")?;
    let mut reader = Reader::from_str(text);
    reader.config_mut().check_end_names = true;
    let mut out = XmlScan {
        root: None,
        elements: 0,
        max_depth: 0,
        has_dtd: false,
        external_refs: false,
        entity_declarations: 0,
    };
    let mut depth: u32 = 0;
    loop {
        let event = reader.read_event().map_err(|e| parse_err(&reader, e))?;
        let is_start = matches!(event, Event::Start(_));
        match event {
            Event::Start(e) | Event::Empty(e) => {
                out.elements += 1;
                if out.elements.is_multiple_of(65_536) {
                    ctx.check_cancelled()?;
                }
                let name = str_of(e.name().as_ref())?;
                if name.ends_with(":include") || name == "include" {
                    let has_href = e.attributes().flatten().any(|a| a.key.as_ref() == "href");
                    if has_href {
                        out.external_refs = true;
                    }
                }
                if out.root.is_none() {
                    out.root = Some(name);
                }
                let here = depth + 1;
                ctx.limits.check_depth(here)?;
                out.max_depth = out.max_depth.max(here);
                if is_start {
                    depth = here;
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(d) => {
                out.has_dtd = true;
                let body = d.into_inner();
                out.entity_declarations += body.matches("<!ENTITY").count() as u64;
                // An external DTD subset or any external entity declaration.
                if body.contains("SYSTEM") || body.contains("PUBLIC") {
                    out.external_refs = true;
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- encoding

struct Writer<'a> {
    out: String,
    cfg: &'a EncodeCfg,
    renamed: u64,
}

/// Encode with the mapping documented in this module.
pub(crate) fn encode(ctx: &Ctx, d: &Data, cfg: &EncodeCfg) -> Result<Vec<u8>> {
    crate::model::check_data_depth(ctx, d)?;
    let mut w = Writer {
        out: String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"),
        cfg,
        renamed: 0,
    };
    match d {
        Data::Object(entries)
            if entries.len() == 1
                && entries.first().is_some_and(|(k, v)| {
                    !matches!(v, Data::Array(_)) && !k.starts_with(['@', '#'])
                }) =>
        {
            if let Some((k, v)) = entries.first() {
                w.element(k, v, 0, true)?;
            }
        }
        Data::Array(items) => {
            let root = w.name(&cfg.root);
            if items.is_empty() {
                w.out.push_str(&format!("<{root}/>"));
            } else {
                let item = cfg.item.clone();
                w.out.push_str(&format!("<{root}>"));
                w.indent(1, true);
                w.element(&item, d, 1, true)?;
                w.indent(0, true);
                w.out.push_str(&format!("</{root}>"));
            }
        }
        other => {
            let root = cfg.root.clone();
            w.element(&root, other, 0, true)?;
        }
    }
    if cfg.indent > 0 {
        w.out.push('\n');
    }
    if w.renamed > 0 {
        ctx.warn(
            "W-DATA-XML-NAME",
            format!(
                "{} key(s) were not valid XML names and were rewritten",
                w.renamed
            ),
        );
    }
    Ok(w.out.into_bytes())
}

impl Writer<'_> {
    fn indent(&mut self, level: usize, pretty: bool) {
        if pretty && self.cfg.indent > 0 {
            self.out.push('\n');
            for _ in 0..self.cfg.indent.saturating_mul(level) {
                self.out.push(' ');
            }
        }
    }

    fn name(&mut self, key: &str) -> String {
        let fixed = xml_name(key);
        if fixed != key {
            self.renamed += 1;
        }
        fixed
    }

    /// Write `value` as one element named `key` (or several, for arrays).
    /// `pretty` is false inside mixed content, where indentation would add text.
    fn element(&mut self, key: &str, value: &Data, level: usize, pretty: bool) -> Result<()> {
        if let Data::Array(items) = value {
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    self.indent(level, pretty);
                }
                if let Data::Array(_) = item {
                    // Arrays of arrays: one element per inner array, items inside.
                    let name = self.name(key);
                    let item_name = self.cfg.item.clone();
                    self.out.push('<');
                    self.out.push_str(&name);
                    if matches!(item, Data::Array(a) if a.is_empty()) {
                        self.out.push_str("/>");
                        continue;
                    }
                    self.out.push('>');
                    self.indent(level + 1, pretty);
                    self.element(&item_name, item, level + 1, pretty)?;
                    self.indent(level, pretty);
                    self.out.push_str("</");
                    self.out.push_str(&name);
                    self.out.push('>');
                } else {
                    self.element(key, item, level, pretty)?;
                }
            }
            return Ok(());
        }
        let name = self.name(key);
        self.out.push('<');
        self.out.push_str(&name);
        let Data::Object(entries) = value else {
            let t = scalar_text(value).unwrap_or_default();
            if t.is_empty() {
                self.out.push_str("/>");
            } else {
                self.out.push('>');
                escape_text(&mut self.out, &t);
                self.out.push_str("</");
                self.out.push_str(&name);
                self.out.push('>');
            }
            return Ok(());
        };
        let mut order: Vec<&(String, Data)> = entries.iter().collect();
        if self.cfg.sort_keys {
            order.sort_by(|a, b| a.0.cmp(&b.0));
        }
        let mut text: Option<String> = None;
        let mut children: Vec<&(String, Data)> = Vec::new();
        for entry in order {
            let (k, v) = entry;
            if let Some(attr) = k.strip_prefix('@') {
                let val = scalar_text(v).ok_or_else(|| {
                    OxiError::corrupt(
                        "E-DATA-XML-ATTRIBUTE",
                        format!("attribute `{attr}` must hold a scalar, not an array or object"),
                    )
                })?;
                let attr = self.name(attr);
                self.out.push(' ');
                self.out.push_str(&attr);
                self.out.push_str("=\"");
                escape_attr(&mut self.out, &val);
                self.out.push('"');
            } else if k == "#text" {
                text = Some(scalar_text(v).ok_or_else(|| {
                    OxiError::corrupt(
                        "E-DATA-XML-TEXT",
                        "`#text` must hold a scalar, not an array or object",
                    )
                })?);
            } else {
                children.push(entry);
            }
        }
        let text = text.filter(|t| !t.is_empty());
        if text.is_none() && children.is_empty() {
            self.out.push_str("/>");
            return Ok(());
        }
        self.out.push('>');
        // Mixed content is written without indentation, which would change the text.
        let inner_pretty = pretty && text.is_none();
        if let Some(t) = &text {
            escape_text(&mut self.out, t);
        }
        for (k, v) in children {
            self.indent(level + 1, inner_pretty);
            self.element(k, v, level + 1, inner_pretty)?;
        }
        self.indent(level, inner_pretty);
        self.out.push_str("</");
        self.out.push_str(&name);
        self.out.push('>');
        Ok(())
    }
}

fn escape_text(out: &mut String, s: &str) {
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\r' => out.push_str("&#13;"),
            c => out.push(c),
        }
    }
}

fn escape_attr(out: &mut String, s: &str) {
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '"' => out.push_str("&quot;"),
            '\n' => out.push_str("&#10;"),
            '\r' => out.push_str("&#13;"),
            '\t' => out.push_str("&#9;"),
            c => out.push(c),
        }
    }
}

fn name_start(c: char) -> bool {
    c.is_alphabetic() || c == '_' || c == ':'
}

fn name_char(c: char) -> bool {
    name_start(c) || c.is_alphanumeric() || matches!(c, '-' | '.' | '\u{B7}')
}

/// A valid XML name for `key`: invalid characters become `_`, and a name that
/// does not start with a letter, `_` or `:` gets a `_` prefix.
pub(crate) fn xml_name(key: &str) -> String {
    let mut out: String = key
        .chars()
        .map(|c| if name_char(c) { c } else { '_' })
        .collect();
    if !out.chars().next().is_some_and(name_start) {
        out.insert(0, '_');
    }
    out
}
