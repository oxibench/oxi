//! Text sniffing: encoding first, then structure.
//!
//! The order matters because formats nest: JSON is valid YAML, SVG and XHTML
//! are XML, and Markdown tables contain pipes. Strong, parse-based checks run
//! first (markup, JSON, NDJSON, TOML), heuristics after (CSV, Markdown, YAML),
//! and plain text is the fallback.

use crate::Hit;
use oxi_core::format::{self, FormatId};

/// Whether the data starts with a UTF-8, UTF-16 or UTF-32 byte-order mark.
pub fn has_bom(data: &[u8]) -> bool {
    data.starts_with(b"\xEF\xBB\xBF")
        || data.starts_with(b"\xFF\xFE")
        || data.starts_with(b"\xFE\xFF")
        || data.starts_with(b"\x00\x00\xFE\xFF")
}

/// Decode a text sample. `None` means the bytes are not text.
pub fn decode(data: &[u8]) -> Option<String> {
    if let Some(rest) = data.strip_prefix(b"\xEF\xBB\xBF") {
        return utf8_prefix(rest);
    }
    if data.starts_with(b"\xFF\xFE\x00\x00") || data.starts_with(b"\x00\x00\xFE\xFF") {
        let le = data.starts_with(b"\xFF\xFE");
        let body = data.get(4..)?;
        let mut s = String::new();
        for arr in body.as_chunks::<4>().0 {
            let v = if le {
                u32::from_le_bytes(*arr)
            } else {
                u32::from_be_bytes(*arr)
            };
            s.push(char::from_u32(v)?);
        }
        return plausible(s);
    }
    if data.starts_with(b"\xFF\xFE") || data.starts_with(b"\xFE\xFF") {
        let le = data.starts_with(b"\xFF\xFE");
        let units = data.get(2..)?.as_chunks::<2>().0.iter().map(|c| {
            if le {
                u16::from_le_bytes(*c)
            } else {
                u16::from_be_bytes(*c)
            }
        });
        let s: String = char::decode_utf16(units)
            .map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER))
            .collect();
        return plausible(s);
    }
    if data.contains(&0) {
        return None;
    }
    if let Some(s) = utf8_prefix(data) {
        return Some(s);
    }
    // Legacy 8-bit text (Latin-1, Windows-1252): accept when almost all bytes are
    // printable.
    let s: String = data.iter().map(|b| char::from(*b)).collect();
    plausible(s)
}

/// Valid UTF-8, allowing a character cut off by the end of the sample.
fn utf8_prefix(data: &[u8]) -> Option<String> {
    let s = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(e) if e.error_len().is_none() => {
            std::str::from_utf8(data.get(..e.valid_up_to())?).ok()?
        }
        Err(_) => return None,
    };
    plausible(s.to_string())
}

/// Text has few control characters besides whitespace.
fn plausible(s: String) -> Option<String> {
    let mut total = 0usize;
    let mut control = 0usize;
    for c in s.chars() {
        total += 1;
        if (c.is_control() && !matches!(c, '\t' | '\n' | '\r' | '\x0C' | '\x1B'))
            || c == char::REPLACEMENT_CHARACTER
        {
            control += 1;
        }
    }
    (control * 100 <= total).then_some(s)
}

/// Classify a text sample. `truncated` says the sample is a prefix of a larger file.
pub fn sniff_text(data: &[u8], truncated: bool) -> Option<Hit> {
    if data.is_empty() {
        return None;
    }
    let text = decode(data)?;
    Some(classify(&text, truncated))
}

/// Classify decoded text.
pub fn classify(text: &str, truncated: bool) -> Hit {
    let t = text.trim_start_matches(['\u{FEFF}', ' ', '\t', '\r', '\n']);
    if t.is_empty() {
        return Hit::new(format::TXT, 0.5);
    }
    if t.starts_with("{\\rtf") {
        return Hit::new(format::RTF, 1.0);
    }
    if t.starts_with("-----BEGIN AGE ENCRYPTED FILE-----") {
        return Hit::new(format::AGE, 1.0);
    }
    if t.starts_with('<')
        && let Some(hit) = markup(t)
    {
        return hit;
    }
    if t.starts_with(['{', '['])
        && let Some(hit) = json(t, truncated)
    {
        return hit;
    }
    if t.starts_with("%YAML") {
        return Hit::new(format::YAML, 0.95);
    }
    if let Some(rest) = t.strip_prefix("---")
        && (rest.starts_with(['\n', '\r']) || rest.trim().is_empty())
    {
        return front_matter(rest);
    }
    let lines: Vec<&str> = complete_lines(t, truncated);
    if is_toml(&lines) {
        return Hit::new(format::TOML, 0.8);
    }
    let md = markdown_score(&lines);
    if md >= 2 {
        return Hit::new(format::MARKDOWN, 0.8);
    }
    if let Some(hit) = delimited(&lines) {
        return hit;
    }
    if is_yaml(&lines) {
        return Hit::new(format::YAML, 0.65);
    }
    if is_typst(&lines) {
        return Hit::new(format::TYPST, 0.6);
    }
    if md == 1 {
        return Hit::new(format::MARKDOWN, 0.55);
    }
    Hit::new(format::TXT, 0.5)
}

/// Lines of the sample, dropping a final line cut off by truncation.
fn complete_lines(t: &str, truncated: bool) -> Vec<&str> {
    let mut lines: Vec<&str> = t.lines().take(200).collect();
    if truncated && lines.len() > 1 && !t.ends_with('\n') && lines.len() < 200 {
        lines.pop();
    }
    lines
}

/// `---` at the start: YAML, or Markdown with YAML front matter.
fn front_matter(rest: &str) -> Hit {
    let after = rest
        .find("\n---")
        .and_then(|i| rest.get(i + 4..))
        .map(|s| s.trim_start_matches(['-', '\r']).trim_start_matches('\n'));
    match after {
        Some(body) if !body.trim().is_empty() => {
            let lines: Vec<&str> = body.lines().take(200).collect();
            if is_yaml(&lines) && markdown_score(&lines) == 0 {
                Hit::new(format::YAML, 0.85)
            } else {
                Hit::new(format::MARKDOWN, 0.75)
            }
        }
        _ => Hit::new(format::YAML, 0.85),
    }
}

/// XML, SVG or HTML from the first element and doctype.
fn markup(t: &str) -> Option<Hit> {
    let lower: String = t
        .chars()
        .take(4096)
        .collect::<String>()
        .to_ascii_lowercase();
    let mut rest = lower.as_str();
    let mut has_decl = false;
    let mut doctype: Option<String> = None;
    loop {
        rest = rest.trim_start();
        if let Some(r) = rest.strip_prefix("<?") {
            has_decl |= r.starts_with("xml");
            rest = r.split_once("?>").map_or("", |(_, after)| after);
        } else if let Some(r) = rest.strip_prefix("<!--") {
            rest = r.split_once("-->").map_or("", |(_, after)| after);
        } else if let Some(r) = rest.strip_prefix("<!doctype") {
            let (decl, after) = r.split_once('>').unwrap_or((r, ""));
            doctype = Some(decl.trim().to_string());
            rest = after;
        } else {
            break;
        }
    }
    if let Some(d) = &doctype {
        if d.starts_with("html") {
            return Some(Hit::new(format::HTML, 0.95));
        }
        if d.starts_with("svg") {
            return Some(Hit::new(format::SVG, 0.95));
        }
    }
    let name: String = rest
        .strip_prefix('<')
        .map(|r| {
            r.chars()
                .take_while(|c| c.is_alphanumeric() || matches!(c, ':' | '-' | '_' | '.'))
                .collect()
        })
        .unwrap_or_default();
    let local = name.rsplit(':').next().unwrap_or(&name);
    if local == "svg" {
        return Some(Hit::new(format::SVG, 0.95));
    }
    if local == "html" {
        return Some(Hit::new(format::HTML, 0.95));
    }
    const HTML_ROOTS: &[&str] = &[
        "head", "body", "div", "p", "table", "meta", "title", "script", "style", "link", "span",
        "h1", "h2", "h3", "ul", "ol", "a", "img", "br", "section", "article", "main", "header",
        "nav", "form",
    ];
    if !has_decl && HTML_ROOTS.contains(&local) {
        return Some(Hit::new(format::HTML, 0.7));
    }
    if name.is_empty() || !name.starts_with(|c: char| c.is_alphabetic() || c == '_') {
        return None;
    }
    if lower.contains("<html") || lower.contains("<body") {
        return Some(Hit::new(format::HTML, 0.75));
    }
    Some(Hit::new(format::XML, if has_decl { 0.95 } else { 0.85 }))
}

/// JSON or NDJSON, parsing the sample.
fn json(t: &str, truncated: bool) -> Option<Hit> {
    use serde::de::IgnoredAny;
    match serde_json::from_str::<IgnoredAny>(t) {
        Ok(_) => return Some(Hit::new(format::JSON, 0.95)),
        Err(e) if e.is_eof() && truncated => return Some(Hit::new(format::JSON, 0.75)),
        Err(_) => {}
    }
    let lines: Vec<&str> = complete_lines(t, truncated)
        .into_iter()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let ok = lines.len() >= 2
        && lines
            .iter()
            .all(|l| l.starts_with(['{', '[']) && serde_json::from_str::<IgnoredAny>(l).is_ok());
    ok.then(|| Hit::new(format::NDJSON, 0.9))
}

fn is_bare_key(k: &str) -> bool {
    !k.is_empty()
        && k.split('.').all(|part| {
            let part = part.trim();
            (part.len() >= 2 && part.starts_with('"') && part.ends_with('"'))
                || (!part.is_empty()
                    && part
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
        })
}

fn is_toml(lines: &[&str]) -> bool {
    let mut kv = 0usize;
    let mut headers = 0usize;
    let mut other = 0usize;
    let mut total = 0usize;
    let mut open: Option<&str> = None;
    for raw in lines {
        let line = raw.trim();
        if let Some(close) = open {
            if line.contains(close) {
                open = None;
            }
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        total += 1;
        if line.starts_with('[') && line.ends_with(']') {
            let inner = line.trim_start_matches('[').trim_end_matches(']');
            if is_bare_key(inner) {
                headers += 1;
                continue;
            }
        }
        if let Some((k, v)) = line.split_once('=') {
            let v = v.trim();
            let value_ok = v.starts_with(['"', '\'', '[', '{', '-', '+'])
                || v.starts_with(|c: char| c.is_ascii_digit())
                || ["true", "false", "inf", "nan"]
                    .iter()
                    .any(|w| v.starts_with(w));
            if is_bare_key(k.trim()) && value_ok && !k.ends_with(['!', '<', '>']) {
                kv += 1;
                if v.starts_with("\"\"\"") && v.matches("\"\"\"").count() == 1 {
                    open = Some("\"\"\"");
                } else if v.starts_with('[') && !v.contains(']') {
                    open = Some("]");
                }
                continue;
            }
        }
        other += 1;
    }
    total > 0 && other * 10 <= total && kv >= 1 && (headers >= 1 || kv >= 2)
}

/// Count of distinct strong Markdown markers.
fn markdown_score(lines: &[&str]) -> usize {
    let mut heading = false;
    let mut fence = false;
    let mut table = false;
    let mut link = false;
    let mut list = 0usize;
    let mut quote = false;
    let mut emphasis = false;
    for l in lines {
        let t = l.trim_start();
        let hashes = t.chars().take_while(|c| *c == '#').count();
        if (1..=6).contains(&hashes) && t.get(hashes..).is_some_and(|r| r.starts_with(' ')) {
            heading = true;
        }
        if t.starts_with("```") || t.starts_with("~~~") {
            fence = true;
        }
        if t.starts_with('|') && t.contains("---") {
            table = true;
        }
        if t.contains("](") && t.contains('[') {
            link = true;
        }
        if t.starts_with("- ") || t.starts_with("* ") || t.starts_with("+ ") {
            list += 1;
        }
        if t.starts_with("> ") {
            quote = true;
        }
        if t.contains("**") || t.contains("__") || t.contains('`') {
            emphasis = true;
        }
    }
    let strong = [heading, fence, table, link].iter().filter(|b| **b).count();
    if strong == 0 {
        return 0;
    }
    strong + usize::from(list >= 2) + usize::from(quote) + usize::from(emphasis)
}

/// Field count of a delimited line, honouring double quotes.
fn fields(line: &str, delim: char) -> usize {
    let mut n = 1;
    let mut quoted = false;
    for c in line.chars() {
        if c == '"' {
            quoted = !quoted;
        } else if c == delim && !quoted {
            n += 1;
        }
    }
    n
}

/// CSV or TSV: every line has the same number (at least two) of fields.
fn delimited(lines: &[&str]) -> Option<Hit> {
    let rows: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|l| !l.trim().is_empty())
        .take(50)
        .collect();
    if rows.len() < 2 {
        return None;
    }
    let mut best: Option<(char, usize)> = None;
    for delim in ['\t', ',', ';', '|'] {
        let first = fields(rows.first()?, delim);
        if first >= 2
            && rows.iter().all(|r| fields(r, delim) == first)
            && best.is_none_or(|(_, n)| first > n)
        {
            best = Some((delim, first));
        }
    }
    match best? {
        ('\t', _) => Some(Hit::new(format::TSV, 0.8)),
        (',', _) => Some(Hit::new(format::CSV, 0.75)),
        _ => Some(Hit::new(format::CSV, 0.6)),
    }
}

fn is_yaml(lines: &[&str]) -> bool {
    let mut keys = 0usize;
    let mut total = 0usize;
    let mut bad = 0usize;
    let mut nested = false;
    let mut block = false;
    for raw in lines {
        let line = raw.trim_end();
        let t = line.trim_start();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        total += 1;
        let indented = line.len() > t.len();
        if block && indented {
            continue;
        }
        block = false;
        let item = t.strip_prefix("- ").unwrap_or(t);
        if t == "-" || (t.starts_with("- ") && !item.contains(": ")) {
            nested |= indented;
            continue;
        }
        let is_key = item.split_once(':').is_some_and(|(k, v)| {
            let k = k.trim();
            !k.is_empty()
                && !k.contains("  ")
                && (k.starts_with(['"', '\''])
                    || k.chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | ' ' | '/')))
                && (v.is_empty() || v.starts_with(' '))
        });
        if is_key {
            keys += 1;
            nested |= indented;
            let v = item.split_once(':').map_or("", |(_, v)| v.trim());
            block = v.is_empty() || v.starts_with('|') || v.starts_with('>');
        } else if !indented {
            bad += 1;
        }
    }
    total > 0 && keys >= 2 && bad * 10 <= total && (nested || keys * 2 >= total)
}

fn is_typst(lines: &[&str]) -> bool {
    lines.iter().any(|l| {
        let t = l.trim_start();
        ["#set ", "#let ", "#show ", "#import ", "#include "]
            .iter()
            .any(|p| t.starts_with(p))
    })
}

/// Formats this module can produce.
pub const TEXT_OUTPUTS: &[FormatId] = &[
    format::TXT,
    format::RTF,
    format::AGE,
    format::HTML,
    format::SVG,
    format::XML,
    format::JSON,
    format::NDJSON,
    format::YAML,
    format::TOML,
    format::CSV,
    format::TSV,
    format::MARKDOWN,
    format::TYPST,
];
