//! JSON and NDJSON: a strict RFC 8259 parser of our own (so key order, the
//! int/float distinction, big numbers and nesting depth are all under our
//! control) and a writer.

use crate::model::{BigNumbers, DecodeCfg, EncodeCfg, Notes, ObjBuilder, float_text, line_col};
use oxi_core::ir::Data;
use oxi_core::{Ctx, OxiError, Result};

// ---------------------------------------------------------------- decoding

/// Decode one JSON document.
pub(crate) fn decode(ctx: &Ctx, bytes: &[u8], cfg: &DecodeCfg) -> Result<Data> {
    ctx.limits.check_input(bytes.len() as u64)?;
    let text = utf8(bytes, "JSON")?;
    let mut notes = Notes::default();
    let mut p = Parser::new(ctx, text.as_bytes(), cfg, &mut notes);
    p.skip_ws();
    if p.at_end() {
        return Err(OxiError::corrupt(
            "E-DATA-JSON-PARSE",
            "the JSON input is empty",
        ));
    }
    let value = p.value(0)?;
    p.skip_ws();
    if !p.at_end() {
        return Err(p.error("unexpected characters after the JSON value"));
    }
    notes.emit(ctx, "JSON");
    Ok(value)
}

/// Decode NDJSON: one JSON value per non-blank line, as an array.
pub(crate) fn decode_ndjson(ctx: &Ctx, bytes: &[u8], cfg: &DecodeCfg) -> Result<Data> {
    ctx.limits.check_input(bytes.len() as u64)?;
    let text = utf8(bytes, "NDJSON")?;
    let mut notes = Notes::default();
    let mut items = Vec::new();
    let total = text.len() as u64;
    let mut offset = 0usize;
    for (n, line) in text.split('\n').enumerate() {
        let line_start = offset;
        offset = offset.saturating_add(line.len() + 1);
        if n.is_multiple_of(1024) {
            ctx.check_cancelled()?;
            ctx.progress(line_start as u64, total, "byte");
        }
        if line.trim().is_empty() {
            continue;
        }
        let mut p = Parser::new(ctx, line.as_bytes(), cfg, &mut notes);
        let item = (|| {
            p.skip_ws();
            // The array holding the lines is nesting level 1.
            let v = p.value(1)?;
            p.skip_ws();
            if !p.at_end() {
                return Err(p.error("unexpected characters after the JSON value"));
            }
            Ok(v)
        })()
        .map_err(|e| {
            let msg = format!("line {}: {}", n + 1, e.message);
            let mut err = OxiError::new(e.kind, e.code.clone(), msg);
            err.hint = e.hint.clone();
            err.at_offset(line_start as u64)
        })?;
        items.push(item);
    }
    notes.emit(ctx, "NDJSON");
    Ok(Data::Array(items))
}

pub(crate) fn utf8<'a>(bytes: &'a [u8], what: &str) -> Result<&'a str> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    std::str::from_utf8(bytes).map_err(|e| {
        let code = format!("E-DATA-{}-ENCODING", what.to_ascii_uppercase());
        OxiError::corrupt(
            code,
            format!(
                "{what} input is not valid UTF-8 (first bad byte at offset {})",
                e.valid_up_to()
            ),
        )
        .with_hint("convert it first with text.encoding-convert")
        .at_offset(e.valid_up_to() as u64)
    })
}

struct Parser<'a> {
    ctx: &'a Ctx,
    s: &'a [u8],
    pos: usize,
    cfg: &'a DecodeCfg,
    notes: &'a mut Notes,
    nodes: u64,
}

impl<'a> Parser<'a> {
    fn new(ctx: &'a Ctx, s: &'a [u8], cfg: &'a DecodeCfg, notes: &'a mut Notes) -> Self {
        Self {
            ctx,
            s,
            pos: 0,
            cfg,
            notes,
            nodes: 0,
        }
    }

    fn at_end(&self) -> bool {
        self.pos >= self.s.len()
    }

    fn peek(&self) -> Option<u8> {
        self.s.get(self.pos).copied()
    }

    fn error(&self, msg: &str) -> OxiError {
        let (line, col) = line_col(self.s, self.pos);
        OxiError::corrupt(
            "E-DATA-JSON-PARSE",
            format!("invalid JSON at line {line}, column {col}: {msg}"),
        )
        .at_offset(self.pos as u64)
    }

    fn skip_ws(&mut self) {
        while let Some(b' ' | b'\t' | b'\n' | b'\r') = self.peek() {
            self.pos += 1;
        }
    }

    fn expect(&mut self, b: u8) -> Result<()> {
        if self.peek() == Some(b) {
            self.pos += 1;
            Ok(())
        } else {
            Err(self.error(&format!("expected `{}`", b as char)))
        }
    }

    /// Parse a value. `level` is the number of containers around it.
    fn value(&mut self, level: u32) -> Result<Data> {
        self.nodes += 1;
        if self.nodes.is_multiple_of(65_536) {
            self.ctx.check_cancelled()?;
        }
        match self.peek() {
            Some(b'{') => {
                self.ctx.limits.check_depth(level + 1)?;
                self.object(level + 1)
            }
            Some(b'[') => {
                self.ctx.limits.check_depth(level + 1)?;
                self.array(level + 1)
            }
            Some(b'"') => Ok(Data::String(self.string()?)),
            Some(b't') => self.literal("true", Data::Bool(true)),
            Some(b'f') => self.literal("false", Data::Bool(false)),
            Some(b'n') => self.literal("null", Data::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(_) => Err(self.error("expected a value")),
            None => Err(self.error("unexpected end of input")),
        }
    }

    fn literal(&mut self, word: &str, value: Data) -> Result<Data> {
        let end = self.pos + word.len();
        if self.s.get(self.pos..end) == Some(word.as_bytes()) {
            self.pos = end;
            Ok(value)
        } else {
            Err(self.error("expected a value"))
        }
    }

    fn object(&mut self, level: u32) -> Result<Data> {
        self.pos += 1; // `{`
        let mut obj = ObjBuilder::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(obj.finish());
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(self.error("expected a string key"));
            }
            let key = self.string()?;
            self.skip_ws();
            self.expect(b':')?;
            self.skip_ws();
            let value = self.value(level)?;
            obj.insert(key, value, self.cfg.duplicate_keys, self.notes)?;
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(obj.finish());
                }
                _ => return Err(self.error("expected `,` or `}`")),
            }
        }
    }

    fn array(&mut self, level: u32) -> Result<Data> {
        self.pos += 1; // `[`
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Data::Array(items));
        }
        loop {
            self.skip_ws();
            items.push(self.value(level)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Data::Array(items));
                }
                _ => return Err(self.error("expected `,` or `]`")),
            }
        }
    }

    fn string(&mut self) -> Result<String> {
        self.pos += 1; // opening quote
        let mut out = String::new();
        loop {
            let start = self.pos;
            while let Some(b) = self.peek() {
                if b == b'"' || b == b'\\' || b < 0x20 {
                    break;
                }
                self.pos += 1;
            }
            // The input is valid UTF-8 and we stopped on an ASCII byte, so this
            // slice falls on character boundaries.
            let chunk = self.s.get(start..self.pos).unwrap_or_default();
            out.push_str(std::str::from_utf8(chunk).map_err(|_| self.error("invalid UTF-8"))?);
            match self.peek() {
                Some(b'"') => {
                    self.pos += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.pos += 1;
                    self.escape(&mut out)?;
                }
                Some(_) => return Err(self.error("control character in string; escape it")),
                None => return Err(self.error("unterminated string")),
            }
        }
    }

    fn escape(&mut self, out: &mut String) -> Result<()> {
        let c = self
            .peek()
            .ok_or_else(|| self.error("unterminated escape"))?;
        self.pos += 1;
        match c {
            b'"' => out.push('"'),
            b'\\' => out.push('\\'),
            b'/' => out.push('/'),
            b'b' => out.push('\u{8}'),
            b'f' => out.push('\u{c}'),
            b'n' => out.push('\n'),
            b'r' => out.push('\r'),
            b't' => out.push('\t'),
            b'u' => {
                let hi = self.hex4()?;
                if (0xD800..0xDC00).contains(&hi) {
                    // A high surrogate must be followed by `\u` and a low surrogate.
                    if self.s.get(self.pos..self.pos + 2) == Some(b"\\u") {
                        let save = self.pos;
                        self.pos += 2;
                        let lo = self.hex4()?;
                        if (0xDC00..0xE000).contains(&lo) {
                            let cp = 0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00);
                            out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                            return Ok(());
                        }
                        self.pos = save;
                    }
                    self.notes.lone_surrogates += 1;
                    out.push('\u{FFFD}');
                } else if (0xDC00..0xE000).contains(&hi) {
                    self.notes.lone_surrogates += 1;
                    out.push('\u{FFFD}');
                } else {
                    out.push(char::from_u32(hi).unwrap_or('\u{FFFD}'));
                }
            }
            _ => {
                self.pos -= 1;
                return Err(self.error("invalid escape sequence"));
            }
        }
        Ok(())
    }

    fn hex4(&mut self) -> Result<u32> {
        let digits = self
            .s
            .get(self.pos..self.pos + 4)
            .ok_or_else(|| self.error("truncated \\u escape"))?;
        let text = std::str::from_utf8(digits).map_err(|_| self.error("invalid \\u escape"))?;
        let v = u32::from_str_radix(text, 16).map_err(|_| self.error("invalid \\u escape"))?;
        self.pos += 4;
        Ok(v)
    }

    fn number(&mut self) -> Result<Data> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => self.digits(),
            _ => return Err(self.error("invalid number")),
        }
        let mut is_float = false;
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.error("expected a digit after the decimal point"));
            }
            self.digits();
            is_float = true;
        }
        if let Some(b'e' | b'E') = self.peek() {
            self.pos += 1;
            if let Some(b'+' | b'-') = self.peek() {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.error("expected a digit in the exponent"));
            }
            self.digits();
            is_float = true;
        }
        let text = std::str::from_utf8(self.s.get(start..self.pos).unwrap_or_default())
            .map_err(|_| self.error("invalid number"))?;
        number_value(text, is_float, self.cfg.big_numbers, self.notes)
            .map_err(|e| e.at_offset(start as u64))
    }

    fn digits(&mut self) {
        while let Some(b'0'..=b'9') = self.peek() {
            self.pos += 1;
        }
    }
}

/// Turn number text into `Int`, `Float`, or apply the big-number policy.
pub(crate) fn number_value(
    text: &str,
    is_float: bool,
    policy: BigNumbers,
    notes: &mut Notes,
) -> Result<Data> {
    if !is_float && let Ok(i) = text.parse::<i64>() {
        return Ok(Data::Int(i));
    }
    let f = text.parse::<f64>().unwrap_or(f64::NAN);
    if is_float && fits_f64(text, f) {
        return Ok(Data::Float(f));
    }
    notes.big_numbers += 1;
    match policy {
        BigNumbers::String => Ok(Data::String(text.to_string())),
        BigNumbers::Float => Ok(Data::Float(f)),
        BigNumbers::Error => Err(OxiError::corrupt(
            "E-DATA-BIG-NUMBER",
            format!("number {text} cannot be held exactly by a 64-bit integer or float"),
        )
        .with_hint("use big_numbers=string to keep its digits, or big_numbers=float to round it")),
    }
}

/// Whether a decimal is within `f64` range and precision: finite, not a nonzero
/// value flushed to zero, and either at most 17 significant digits or exactly
/// the shortest form of the parsed float.
fn fits_f64(text: &str, f: f64) -> bool {
    if !f.is_finite() {
        return false;
    }
    let (digits, exp) = canonical(text);
    if digits.is_empty() {
        return true; // zero
    }
    if f == 0.0 {
        return false; // underflow
    }
    if digits.len() <= 17 {
        return true;
    }
    canonical(&format!("{f:e}")) == (digits, exp)
}

/// Significant digits without leading or trailing zeros, and the decimal
/// exponent of the first digit. `"0.00120e3"` gives `("12", 0)`.
fn canonical(text: &str) -> (String, i64) {
    let t = text.trim_start_matches(['-', '+']);
    let (mantissa, exp) = match t.find(['e', 'E']) {
        Some(i) => (
            t.get(..i).unwrap_or(t),
            t.get(i + 1..)
                .and_then(|e| e.parse::<i64>().ok())
                .unwrap_or(0),
        ),
        None => (t, 0),
    };
    let (int, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let all: String = int.chars().chain(frac.chars()).collect();
    let lead = all.len() - all.trim_start_matches('0').len();
    let trimmed = all
        .trim_start_matches('0')
        .trim_end_matches('0')
        .to_string();
    // Position of the first significant digit relative to the decimal point.
    let first_exp = int.len() as i64 - lead as i64 - 1 + exp;
    (trimmed, first_exp)
}

// ---------------------------------------------------------------- encoding

/// Encode one JSON document.
pub(crate) fn encode(ctx: &Ctx, d: &Data, cfg: &EncodeCfg) -> Result<Vec<u8>> {
    crate::model::check_data_depth(ctx, d)?;
    let mut notes = Notes::default();
    let mut out = String::new();
    write_value(&mut out, d, cfg, 0, &mut notes);
    if cfg.indent > 0 {
        out.push('\n');
    }
    notes.emit(ctx, "JSON");
    Ok(out.into_bytes())
}

/// Encode NDJSON: one compact line per array item.
pub(crate) fn encode_ndjson(ctx: &Ctx, d: &Data, cfg: &EncodeCfg) -> Result<Vec<u8>> {
    crate::model::check_data_depth(ctx, d)?;
    let single;
    let items = match d {
        Data::Array(items) => items.as_slice(),
        other => {
            ctx.warn(
                "W-DATA-NDJSON-SINGLE",
                format!(
                    "the data is a single {}, written as one NDJSON line",
                    crate::model::type_name(other)
                ),
            );
            single = [other.clone()];
            &single[..]
        }
    };
    let compact = EncodeCfg {
        indent: 0,
        ..cfg.clone()
    };
    let mut notes = Notes::default();
    let mut out = String::new();
    for (i, item) in items.iter().enumerate() {
        if i.is_multiple_of(4096) {
            ctx.check_cancelled()?;
        }
        write_value(&mut out, item, &compact, 0, &mut notes);
        out.push('\n');
    }
    notes.emit(ctx, "NDJSON");
    Ok(out.into_bytes())
}

/// Compact JSON text of a value, used for reports and JSON-encoded table cells.
pub(crate) fn to_compact(d: &Data) -> String {
    let mut out = String::new();
    write_value(
        &mut out,
        d,
        &EncodeCfg {
            indent: 0,
            ..EncodeCfg::default()
        },
        0,
        &mut Notes::default(),
    );
    out
}

fn newline(out: &mut String, cfg: &EncodeCfg, level: usize) {
    if cfg.indent > 0 {
        out.push('\n');
        for _ in 0..cfg.indent.saturating_mul(level) {
            out.push(' ');
        }
    }
}

pub(crate) fn write_value(
    out: &mut String,
    d: &Data,
    cfg: &EncodeCfg,
    level: usize,
    notes: &mut Notes,
) {
    match d {
        Data::Null => out.push_str("null"),
        Data::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Data::Int(i) => out.push_str(&i.to_string()),
        Data::Float(f) => {
            if f.is_finite() {
                out.push_str(&float_text(*f));
            } else {
                notes.nonfinite += 1;
                out.push_str("null");
            }
        }
        Data::String(s) => write_string(out, s, cfg.ascii),
        Data::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(out, cfg, level + 1);
                write_value(out, item, cfg, level + 1, notes);
            }
            newline(out, cfg, level);
            out.push(']');
        }
        Data::Object(entries) => {
            if entries.is_empty() {
                out.push_str("{}");
                return;
            }
            let mut order: Vec<&(String, Data)> = entries.iter().collect();
            if cfg.sort_keys {
                order.sort_by(|a, b| a.0.cmp(&b.0));
            }
            out.push('{');
            for (i, (k, v)) in order.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(out, cfg, level + 1);
                write_string(out, k, cfg.ascii);
                out.push(':');
                if cfg.indent > 0 {
                    out.push(' ');
                }
                write_value(out, v, cfg, level + 1, notes);
            }
            newline(out, cfg, level);
            out.push('}');
        }
    }
}

fn write_string(out: &mut String, s: &str, ascii: bool) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c if ascii && !c.is_ascii() => {
                let mut buf = [0u16; 2];
                for unit in c.encode_utf16(&mut buf) {
                    out.push_str(&format!("\\u{unit:04x}"));
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn canonical_forms() {
        assert_eq!(canonical("0.00120e3"), ("12".into(), 0));
        assert_eq!(canonical("1e300"), ("1".into(), 300));
        assert_eq!(canonical("123.45"), ("12345".into(), 2));
        assert_eq!(canonical("0.1"), ("1".into(), -1));
        assert_eq!(canonical(&format!("{:e}", 0.1f64)), ("1".into(), -1));
    }

    #[test]
    fn float_fit() {
        assert!(fits_f64("0.1", 0.1));
        assert!(fits_f64("0.10000000000000001", 0.1));
        assert!(!fits_f64(
            "3.14159265358979323846264338327950288",
            std::f64::consts::PI
        ));
        assert!(!fits_f64("1e400", f64::INFINITY));
        assert!(!fits_f64("1e-400", 0.0));
        assert!(fits_f64("0.0e10", 0.0));
        assert!(fits_f64("1.000000000000000000000000", 1.0));
    }
}
