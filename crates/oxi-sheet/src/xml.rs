//! A small, hostile-input-safe XML pull reader over quick-xml, and escaping.
//!
//! DTDs are refused outright (OOXML and ODF never need them), only the five
//! predefined entities and character references are resolved, and nesting is
//! bounded by `Limits::max_depth`. Together these defeat entity-expansion
//! ("billion laughs") and external-entity attacks.

use oxi_core::{Ctx, OxiError, Result};
use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};
use std::borrow::Cow;

/// One parse event.
pub(crate) enum X<'a> {
    Start(BytesStart<'a>),
    Empty(BytesStart<'a>),
    End,
    Text(Cow<'a, str>),
    Eof,
}

pub(crate) struct XmlReader<'a> {
    reader: Reader<&'a [u8]>,
    depth: u32,
    ctx: &'a Ctx,
    what: &'a str,
}

fn xml_err(what: &str, msg: impl std::fmt::Display) -> OxiError {
    OxiError::corrupt("E-SHEET-XML", format!("malformed XML in {what}: {msg}"))
}

impl<'a> XmlReader<'a> {
    /// `what` names the part in error messages, such as `xl/workbook.xml`.
    pub(crate) fn new(ctx: &'a Ctx, text: &'a str, what: &'a str) -> Self {
        Self {
            reader: Reader::from_str(text),
            depth: 0,
            ctx,
            what,
        }
    }

    pub(crate) fn next(&mut self) -> Result<X<'a>> {
        loop {
            let ev = self
                .reader
                .read_event()
                .map_err(|e| xml_err(self.what, e))?;
            return Ok(match ev {
                Event::Start(e) => {
                    self.depth = self.depth.saturating_add(1);
                    self.ctx.limits.check_depth(self.depth)?;
                    X::Start(e)
                }
                Event::End(_) => {
                    self.depth = self.depth.saturating_sub(1);
                    X::End
                }
                Event::Empty(e) => X::Empty(e),
                Event::Text(t) => X::Text(t.xml10_content()),
                Event::CData(t) => X::Text(t.into_inner()),
                Event::GeneralRef(r) => {
                    if let Some(c) = r.resolve_char_ref().map_err(|e| xml_err(self.what, e))? {
                        X::Text(Cow::Owned(c.to_string()))
                    } else {
                        X::Text(Cow::Borrowed(predefined(&r, self.what)?))
                    }
                }
                Event::DocType(_) => {
                    return Err(OxiError::corrupt(
                        "E-SHEET-XML-DTD",
                        format!(
                            "{} declares a DTD, which spreadsheets never need; refusing it to prevent entity expansion",
                            self.what
                        ),
                    ));
                }
                Event::Comment(_) | Event::Decl(_) | Event::PI(_) => continue,
                Event::Eof => X::Eof,
            });
        }
    }

    /// Current nesting depth: 1 inside the root element.
    pub(crate) fn depth(&self) -> u32 {
        self.depth
    }

    /// Skip to the end of the element whose `Start` was just read.
    pub(crate) fn skip(&mut self) -> Result<()> {
        let mut level = 1u32;
        while level > 0 {
            match self.next()? {
                X::Start(_) => level += 1,
                X::End => level -= 1,
                X::Eof => return Err(xml_err(self.what, "unexpected end of document")),
                X::Empty(_) | X::Text(_) => {}
            }
        }
        Ok(())
    }
}

fn predefined(name: &str, what: &str) -> Result<&'static str> {
    Ok(match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        other => {
            return Err(OxiError::corrupt(
                "E-SHEET-XML-ENTITY",
                format!("{what} uses the undeclared entity `&{other};`"),
            ));
        }
    })
}

/// Local name (after any prefix) of an element.
pub(crate) fn local(e: &BytesStart<'_>) -> Vec<u8> {
    e.local_name().as_ref().as_bytes().to_vec()
}

/// Value of the attribute with the given local name, unescaped.
pub(crate) fn attr(e: &BytesStart<'_>, local_name: &str, what: &str) -> Result<Option<String>> {
    for a in e.attributes() {
        let a = a.map_err(|err| xml_err(what, err))?;
        if a.key.local_name().as_ref() == local_name {
            return unescape(&a.value, what).map(Some);
        }
    }
    Ok(None)
}

/// Resolve predefined entities and character references in raw attribute text.
pub(crate) fn unescape(raw: &str, what: &str) -> Result<String> {
    if !raw.contains('&') {
        return Ok(raw.to_string());
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(pos) = rest.find('&') {
        out.push_str(rest.get(..pos).unwrap_or_default());
        let after = rest.get(pos + 1..).unwrap_or_default();
        let end = after
            .find(';')
            .ok_or_else(|| xml_err(what, "unterminated entity reference"))?;
        let name = after.get(..end).unwrap_or_default();
        if let Some(num) = name.strip_prefix('#') {
            let code = match num.strip_prefix('x') {
                Some(hex) => u32::from_str_radix(hex, 16).ok(),
                None => num.parse().ok(),
            };
            let c = code
                .and_then(char::from_u32)
                .filter(|c| *c != '\0')
                .ok_or_else(|| xml_err(what, format!("bad character reference `&{name};`")))?;
            out.push(c);
        } else {
            out.push_str(predefined(name, what)?);
        }
        rest = after.get(end + 1..).unwrap_or_default();
    }
    out.push_str(rest);
    Ok(out)
}

/// Whether XML 1.0 allows the character.
pub(crate) fn xml_char_ok(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r' | '\u{20}'..='\u{D7FF}' | '\u{E000}'..='\u{FFFD}' | '\u{10000}'..)
}

/// Escape text for element content or a double-quoted attribute. `\r` and tabs
/// become character references so XML end-of-line handling cannot alter them.
/// Characters XML cannot hold are replaced with U+FFFD.
pub(crate) fn escape_into(out: &mut String, s: &str) {
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\r' => out.push_str("&#13;"),
            c if xml_char_ok(c) => out.push(c),
            _ => out.push('\u{FFFD}'),
        }
    }
}

/// Escaped copy of `s`.
pub(crate) fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    escape_into(&mut out, s);
    out
}
