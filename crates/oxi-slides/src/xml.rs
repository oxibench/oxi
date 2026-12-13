//! A light element tree built from `quick-xml` events.
//!
//! The parser streams events, keeps an explicit stack (no recursion), enforces
//! `ctx.limits.max_depth`, refuses DTDs and unknown entities (so external
//! entities can never be resolved), and keeps mixed content in order.

use oxi_core::{Limits, OxiError, Result};
use quick_xml::events::Event;
use quick_xml::{Reader, XmlVersion};

/// Hard cap on nesting regardless of the configured limit, so tree walkers
/// that recurse can never exhaust the stack.
const HARD_DEPTH_CAP: u32 = 256;

/// One child of an element.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum XChild {
    El(XNode),
    Text(String),
}

/// An element with its qualified name, attributes and children.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct XNode {
    /// Qualified name as written, such as `p:sp`.
    pub name: String,
    /// Attributes as written, namespace declarations included.
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XChild>,
}

fn local_of(q: &str) -> &str {
    q.rsplit_once(':').map_or(q, |(_, l)| l)
}

impl XNode {
    /// A new empty element.
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            ..Self::default()
        }
    }

    /// The local name (`sp` for `p:sp`).
    pub fn local(&self) -> &str {
        local_of(&self.name)
    }

    /// Whether the local name is `local`.
    pub fn is(&self, local: &str) -> bool {
        self.local() == local
    }

    /// Attribute by local name, ignoring its prefix (namespace declarations excluded).
    pub fn attr(&self, local: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| !k.starts_with("xmlns") && local_of(k) == local)
            .map(|(_, v)| v.as_str())
    }

    /// Prefixed attribute by local name (`r:id` but not `id`).
    pub fn attr_ns(&self, local: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| !k.starts_with("xmlns") && k.contains(':') && local_of(k) == local)
            .map(|(_, v)| v.as_str())
    }

    /// Attribute by exact qualified name.
    pub fn attr_q(&self, qname: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == qname)
            .map(|(_, v)| v.as_str())
    }

    /// Set or replace an attribute by exact qualified name.
    pub fn set_attr(&mut self, qname: &str, value: impl Into<String>) {
        let value = value.into();
        if let Some(slot) = self.attrs.iter_mut().find(|(k, _)| k == qname) {
            slot.1 = value;
        } else {
            self.attrs.push((qname.to_string(), value));
        }
    }

    /// Attribute parsed as a number.
    pub fn attr_f(&self, local: &str) -> Option<f64> {
        self.attr(local)?
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
    }

    /// Attribute parsed as an integer.
    pub fn attr_i(&self, local: &str) -> Option<i64> {
        self.attr(local)?.trim().parse::<i64>().ok()
    }

    /// Boolean attribute (`1`, `true`, `on`).
    pub fn attr_bool(&self, local: &str) -> Option<bool> {
        self.attr(local)
            .map(|v| matches!(v.trim(), "1" | "true" | "on"))
    }

    /// Child elements in order.
    pub fn elements(&self) -> impl DoubleEndedIterator<Item = &XNode> {
        self.children.iter().filter_map(|c| match c {
            XChild::El(e) => Some(e),
            XChild::Text(_) => None,
        })
    }

    /// Mutable child elements in order.
    pub fn elements_mut(&mut self) -> impl Iterator<Item = &mut XNode> {
        self.children.iter_mut().filter_map(|c| match c {
            XChild::El(e) => Some(e),
            XChild::Text(_) => None,
        })
    }

    /// First child element with this local name.
    pub fn child(&self, local: &str) -> Option<&XNode> {
        self.elements().find(|e| e.is(local))
    }

    /// First child element with this local name, mutably.
    pub fn child_mut(&mut self, local: &str) -> Option<&mut XNode> {
        self.elements_mut().find(|e| e.is(local))
    }

    /// All child elements with this local name.
    pub fn children_named<'a>(&'a self, local: &'a str) -> impl Iterator<Item = &'a XNode> + 'a {
        self.elements().filter(move |e| e.is(local))
    }

    /// Follow a path of local names.
    pub fn path(&self, path: &[&str]) -> Option<&XNode> {
        let mut node = self;
        for p in path {
            node = node.child(p)?;
        }
        Some(node)
    }

    /// First descendant (depth-first, self excluded) with this local name.
    pub fn find(&self, local: &str) -> Option<&XNode> {
        let mut stack: Vec<&XNode> = self.elements().collect::<Vec<_>>();
        stack.reverse();
        while let Some(n) = stack.pop() {
            if n.is(local) {
                return Some(n);
            }
            let mut kids: Vec<&XNode> = n.elements().collect();
            kids.reverse();
            stack.extend(kids);
        }
        None
    }

    /// All descendants with this local name, in document order.
    pub fn find_all(&self, local: &str) -> Vec<&XNode> {
        let mut out = Vec::new();
        let mut stack: Vec<&XNode> = self.elements().collect::<Vec<_>>();
        stack.reverse();
        while let Some(n) = stack.pop() {
            if n.is(local) {
                out.push(n);
            }
            let mut kids: Vec<&XNode> = n.elements().collect();
            kids.reverse();
            stack.extend(kids);
        }
        out
    }

    /// Concatenated text of all descendants.
    pub fn text(&self) -> String {
        let mut out = String::new();
        let mut stack: Vec<&XChild> = self.children.iter().rev().collect();
        while let Some(c) = stack.pop() {
            match c {
                XChild::Text(t) => out.push_str(t),
                XChild::El(e) => stack.extend(e.children.iter().rev()),
            }
        }
        out
    }

    /// Serialize with an XML declaration.
    pub fn to_document(&self) -> String {
        let mut out =
            String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n");
        self.write_to(&mut out);
        out
    }

    fn write_to(&self, out: &mut String) {
        enum Step<'a> {
            Open(&'a XNode),
            Close(&'a XNode),
            Text(&'a str),
        }
        let mut stack = vec![Step::Open(self)];
        while let Some(step) = stack.pop() {
            match step {
                Step::Text(t) => escape_into(out, t, false),
                Step::Close(n) => {
                    out.push_str("</");
                    out.push_str(&n.name);
                    out.push('>');
                }
                Step::Open(n) => {
                    out.push('<');
                    out.push_str(&n.name);
                    for (k, v) in &n.attrs {
                        out.push(' ');
                        out.push_str(k);
                        out.push_str("=\"");
                        escape_into(out, v, true);
                        out.push('"');
                    }
                    if n.children.is_empty() {
                        out.push_str("/>");
                        continue;
                    }
                    out.push('>');
                    stack.push(Step::Close(n));
                    for c in n.children.iter().rev() {
                        stack.push(match c {
                            XChild::El(e) => Step::Open(e),
                            XChild::Text(t) => Step::Text(t),
                        });
                    }
                }
            }
        }
    }
}

/// Escape text for XML content or attribute values.
pub(crate) fn escape_into(out: &mut String, s: &str, attr: bool) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attr => out.push_str("&quot;"),
            '\n' if attr => out.push_str("&#10;"),
            '\r' => out.push_str("&#13;"),
            '\t' if attr => out.push_str("&#9;"),
            c => out.push(c),
        }
    }
}

/// Escape a string for XML.
pub(crate) fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    escape_into(&mut out, s, true);
    out
}

fn bad(part: &str, msg: impl std::fmt::Display) -> OxiError {
    OxiError::corrupt(
        "E-SLIDES-XML",
        format!("`{part}` is not well-formed XML: {msg}"),
    )
    .in_file(part)
}

/// Decode bytes as UTF-8 (BOM stripped) or UTF-16 with a BOM.
fn decode_text(data: &[u8], part: &str) -> Result<String> {
    if let Some(rest) = data.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8(rest.to_vec()).map_err(|e| bad(part, e));
    }
    let utf16 = |rest: &[u8], le: bool| -> Result<String> {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| {
                if le {
                    u16::from_le_bytes(c)
                } else {
                    u16::from_be_bytes(c)
                }
            })
            .collect();
        String::from_utf16(&units).map_err(|e| bad(part, e))
    };
    if let Some(rest) = data.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true);
    }
    if let Some(rest) = data.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false);
    }
    String::from_utf8(data.to_vec()).map_err(|e| bad(part, e))
}

fn predefined(name: &str) -> Option<char> {
    Some(match name {
        "lt" => '<',
        "gt" => '>',
        "amp" => '&',
        "apos" => '\'',
        "quot" => '"',
        _ => return None,
    })
}

/// Parse a part into its root element.
pub(crate) fn parse(data: &[u8], part: &str, limits: &Limits) -> Result<XNode> {
    let text = decode_text(data, part)?;
    let mut reader = Reader::from_str(&text);
    reader.config_mut().check_end_names = true;
    let max_depth = limits.max_depth.min(HARD_DEPTH_CAP);
    let mut stack: Vec<XNode> = Vec::new();
    let mut root: Option<XNode> = None;

    let open = |e: &quick_xml::events::BytesStart<'_>| -> Result<XNode> {
        let mut node = XNode::new(e.name().as_ref().to_string());
        for a in e.attributes() {
            let a = a.map_err(|err| bad(part, err))?;
            let v = a
                .normalized_value(XmlVersion::Implicit1_0)
                .map_err(|err| bad(part, err))?;
            node.attrs
                .push((a.key.as_ref().to_string(), v.into_owned()));
        }
        Ok(node)
    };
    let push_text = |stack: &mut Vec<XNode>, t: &str| {
        if let Some(top) = stack.last_mut() {
            if let Some(XChild::Text(prev)) = top.children.last_mut() {
                prev.push_str(t);
            } else {
                top.children.push(XChild::Text(t.to_string()));
            }
        }
    };
    let depth_check = |depth: usize| -> Result<()> {
        let depth = u32::try_from(depth).unwrap_or(u32::MAX);
        limits.check_depth(depth)?;
        if depth > max_depth {
            return Err(OxiError::limit(
                "depth",
                format!("nesting depth {depth} exceeds the limit of {max_depth}"),
            ));
        }
        Ok(())
    };

    loop {
        let ev = reader.read_event().map_err(|e| bad(part, e))?;
        match ev {
            Event::Start(e) => {
                depth_check(stack.len() + 1)?;
                stack.push(open(&e)?);
            }
            Event::Empty(e) => {
                depth_check(stack.len() + 1)?;
                let node = open(&e)?;
                match stack.last_mut() {
                    Some(top) => top.children.push(XChild::El(node)),
                    None if root.is_none() => root = Some(node),
                    None => return Err(bad(part, "more than one root element")),
                }
            }
            Event::End(_) => {
                let node = stack.pop().ok_or_else(|| bad(part, "unexpected end tag"))?;
                match stack.last_mut() {
                    Some(top) => top.children.push(XChild::El(node)),
                    None if root.is_none() => root = Some(node),
                    None => return Err(bad(part, "more than one root element")),
                }
            }
            Event::Text(t) => {
                if !stack.is_empty() {
                    push_text(&mut stack, &t.xml10_content());
                }
            }
            Event::CData(t) => {
                if !stack.is_empty() {
                    push_text(&mut stack, &t.into_inner());
                }
            }
            Event::GeneralRef(r) => {
                let ch = match r.resolve_char_ref().map_err(|e| bad(part, e))? {
                    Some(c) => c,
                    None => predefined(&r.into_inner()).ok_or_else(|| {
                        OxiError::corrupt(
                            "E-SLIDES-XML-ENTITY",
                            format!(
                                "`{part}` uses an undeclared entity; entities are never expanded"
                            ),
                        )
                    })?,
                };
                let mut buf = [0u8; 4];
                push_text(&mut stack, ch.encode_utf8(&mut buf));
            }
            Event::DocType(_) => {
                return Err(OxiError::corrupt(
                    "E-SLIDES-XML-DTD",
                    format!("`{part}` declares a DTD; DTDs and external entities are refused"),
                )
                .in_file(part));
            }
            Event::Eof => break,
            Event::Comment(_) | Event::Decl(_) | Event::PI(_) => {}
        }
    }
    if !stack.is_empty() {
        return Err(bad(part, "unexpected end of document"));
    }
    root.ok_or_else(|| bad(part, "no root element"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn parses_mixed_content_and_entities() {
        let x = parse(
            br#"<?xml version="1.0"?><a:r xmlns:a="u" k="1&amp;2"><a:t>x &lt; y&#65;</a:t><b/>tail</a:r>"#,
            "t.xml",
            &Limits::default(),
        )
        .unwrap();
        assert_eq!(x.local(), "r");
        assert_eq!(x.attr("k"), Some("1&2"));
        assert_eq!(x.child("t").unwrap().text(), "x < yA");
        assert_eq!(x.text(), "x < yAtail");
        let again = parse(x.to_document().as_bytes(), "t.xml", &Limits::default()).unwrap();
        assert_eq!(again, x);
    }

    #[test]
    fn refuses_dtd_and_depth() {
        let e = parse(
            br#"<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>"#,
            "t.xml",
            &Limits::default(),
        )
        .unwrap_err();
        assert_eq!(e.code, "E-SLIDES-XML-DTD");
        let deep = "<a>".repeat(10_000) + &"</a>".repeat(10_000);
        let e = parse(deep.as_bytes(), "d.xml", &Limits::default()).unwrap_err();
        assert_eq!(e.code, "E-LIMIT-DEPTH");
    }

    #[test]
    fn rejects_unbalanced() {
        assert!(parse(b"<a><b></a>", "t.xml", &Limits::default()).is_err());
        assert!(parse(b"<a>", "t.xml", &Limits::default()).is_err());
        assert!(parse(b"", "t.xml", &Limits::default()).is_err());
    }
}
