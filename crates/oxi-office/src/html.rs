//! HTML codec. Also reads and writes EPUB content documents.
//!
//! Reading uses a small tolerant tokenizer (tag soup is fine), checks nesting
//! depth against `ctx.limits`, skips scripts and styles, and never fetches a
//! remote resource: inline `data:` images are decoded, images given by a
//! relative path are read through `Ctx::resource` when the shell installed a
//! resolver (and, for EPUB, images inside the book are used). Writing produces one standalone page with images
//! embedded as `data:` URIs, page setup in `@page` CSS, and header, footer,
//! footnotes and fields marked with classes so the page reads back losslessly.

use crate::util::{self, num};
use crate::xml::{Element, Node, html_entity};
use oxi_core::ir::{
    Align, Block, Cell, Color, Doc, DocTable, Field, Flavor, Inline, Meta, ParaStyle, Resource,
    TextStyle,
};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

// ---------------------------------------------------------------- tokenizer

const VOID: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];
const RAW_SKIP: &[&str] = &["script", "style", "template", "noscript"];
const CLOSES_P: &[&str] = &[
    "p",
    "div",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "table",
    "pre",
    "blockquote",
    "hr",
    "section",
    "article",
    "header",
    "footer",
    "aside",
    "nav",
    "figure",
    "dl",
    "address",
    "form",
    "fieldset",
    "main",
    "details",
];

/// Parse HTML into a tree rooted at a synthetic `#document` element.
/// `script` and `style` contents are kept as text children only for `style`
/// (page CSS) and dropped for the others.
pub fn parse_html(ctx: &Ctx, text: &str) -> Result<Element> {
    let mut stack: Vec<Element> = vec![Element {
        name: "#document".into(),
        ..Element::default()
    }];
    let bytes = text.as_bytes();
    let mut i = 0usize;
    let mut steps = 0u64;
    let close_to = |stack: &mut Vec<Element>, depth: usize| {
        while stack.len() > depth.max(1) {
            if let Some(el) = stack.pop()
                && let Some(parent) = stack.last_mut()
            {
                parent.children.push(Node::Elem(el));
            }
        }
    };
    while i < bytes.len() {
        steps += 1;
        if steps.is_multiple_of(4096) {
            ctx.check_cancelled()?;
        }
        let rest = text.get(i..).unwrap_or("");
        if rest.starts_with("<!--") {
            i += rest.find("-->").map_or(rest.len(), |e| e + 3);
            continue;
        }
        if rest.starts_with("<!") || rest.starts_with("<?") {
            i += rest.find('>').map_or(rest.len(), |e| e + 1);
            continue;
        }
        if let Some(after) = rest.strip_prefix("</") {
            let end = after.find('>').unwrap_or(after.len());
            let name = after.get(..end).unwrap_or("").trim().to_ascii_lowercase();
            let name = name.rsplit(':').next().unwrap_or("").to_string();
            if let Some(pos) = stack.iter().rposition(|e| e.name == name) {
                // Pops the element at `pos` and everything opened inside it.
                close_to(&mut stack, pos);
            }
            i += 2 + end + 1;
            continue;
        }
        if rest.starts_with('<')
            && rest
                .as_bytes()
                .get(1)
                .is_some_and(|c| c.is_ascii_alphabetic())
        {
            let (el, consumed, self_closing) = parse_tag(rest);
            i += consumed;
            let name = el.name.clone();
            if RAW_SKIP.contains(&name.as_str()) && !self_closing {
                // Skip to the matching end tag; keep CSS text for page setup.
                let lower_rest = text.get(i..).unwrap_or("");
                let close = format!("</{name}");
                let end = find_ci(lower_rest, &close).unwrap_or(lower_rest.len());
                if name == "style"
                    && let Some(parent) = stack.last_mut()
                {
                    let mut st = el;
                    st.children
                        .push(Node::Text(lower_rest.get(..end).unwrap_or("").to_string()));
                    parent.children.push(Node::Elem(st));
                } else if name == "script"
                    && let Some(parent) = stack.last_mut()
                {
                    // Recorded (for probe) but its code is never kept.
                    parent.children.push(Node::Elem(el));
                }
                let tail = lower_rest.get(end..).unwrap_or("");
                i += end + tail.find('>').map_or(tail.len(), |e| e + 1);
                continue;
            }
            // Implied end tags.
            if CLOSES_P.contains(&name.as_str())
                && let Some(pos) = stack.iter().rposition(|e| e.name == "p")
                && !stack.iter().skip(pos).any(|e| is_container(&e.name))
            {
                close_to(&mut stack, pos);
            }
            let implied: Option<(&[&str], &[&str])> = match name.as_str() {
                "li" => Some((&["li"], &["ul", "ol"])),
                "td" | "th" => Some((&["td", "th"], &["tr", "table"])),
                "tr" => Some((&["tr"], &["table", "thead", "tbody", "tfoot"])),
                "thead" | "tbody" | "tfoot" => Some((&["thead", "tbody", "tfoot"], &["table"])),
                "dt" | "dd" => Some((&["dt", "dd"], &["dl"])),
                "option" => Some((&["option"], &["select"])),
                _ => None,
            };
            if let Some((same, scope)) = implied {
                let mut found = None;
                for (idx, e) in stack.iter().enumerate().rev() {
                    if scope.contains(&e.name.as_str()) {
                        break;
                    }
                    if same.contains(&e.name.as_str()) {
                        found = Some(idx);
                        break;
                    }
                }
                if let Some(pos) = found {
                    close_to(&mut stack, pos);
                }
            }
            if self_closing || VOID.contains(&name.as_str()) {
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(Node::Elem(el));
                }
            } else {
                ctx.limits
                    .check_depth(u32::try_from(stack.len()).unwrap_or(u32::MAX))?;
                stack.push(el);
            }
            continue;
        }
        // Text up to the next tag.
        let end = rest
            .char_indices()
            .skip(1)
            .find(|(_, c)| *c == '<')
            .map_or(rest.len(), |(p, _)| p);
        let raw = rest.get(..end).unwrap_or("");
        let decoded = decode_entities(raw);
        if let Some(parent) = stack.last_mut() {
            if let Some(Node::Text(prev)) = parent.children.last_mut() {
                prev.push_str(&decoded);
            } else {
                parent.children.push(Node::Text(decoded));
            }
        }
        i += end.max(1);
    }
    close_to(&mut stack, 1);
    stack
        .pop()
        .ok_or_else(|| OxiError::internal("html tree underflow"))
}

fn is_container(name: &str) -> bool {
    matches!(
        name,
        "td" | "th" | "li" | "blockquote" | "div" | "section" | "body" | "table"
    )
}

/// ASCII case-insensitive search. Scans in place: lowercasing the haystack
/// per call made documents with many `<script>`/`<style>` blocks quadratic.
fn find_ci(hay: &str, needle: &str) -> Option<usize> {
    let (h, n) = (hay.as_bytes(), needle.as_bytes());
    if n.is_empty() {
        return Some(0);
    }
    h.windows(n.len()).position(|w| w.eq_ignore_ascii_case(n))
}

/// Parse one start tag at the beginning of `s`. Returns the element, bytes consumed
/// and whether it was written `<x/>`.
fn parse_tag(s: &str) -> (Element, usize, bool) {
    let b = s.as_bytes();
    let mut i = 1usize;
    while b
        .get(i)
        .is_some_and(|c| !c.is_ascii_whitespace() && *c != b'>' && *c != b'/')
    {
        i += 1;
    }
    let raw_name = s.get(1..i).unwrap_or("").to_ascii_lowercase();
    let name = raw_name.rsplit(':').next().unwrap_or("").to_string();
    let mut attrs = Vec::new();
    let mut self_closing = false;
    loop {
        while b.get(i).is_some_and(u8::is_ascii_whitespace) {
            i += 1;
        }
        match b.get(i) {
            None => break,
            Some(b'>') => {
                i += 1;
                break;
            }
            Some(b'/') => {
                self_closing = true;
                i += 1;
                continue;
            }
            _ => {}
        }
        let start = i;
        while b
            .get(i)
            .is_some_and(|c| !c.is_ascii_whitespace() && *c != b'=' && *c != b'>' && *c != b'/')
        {
            i += 1;
        }
        let key = s.get(start..i).unwrap_or("").to_ascii_lowercase();
        while b.get(i).is_some_and(u8::is_ascii_whitespace) {
            i += 1;
        }
        let mut value = String::new();
        if b.get(i) == Some(&b'=') {
            i += 1;
            while b.get(i).is_some_and(u8::is_ascii_whitespace) {
                i += 1;
            }
            match b.get(i) {
                Some(&q) if q == b'"' || q == b'\'' => {
                    let vs = i + 1;
                    let mut j = vs;
                    while b.get(j).is_some_and(|c| *c != q) {
                        j += 1;
                    }
                    value = decode_entities(s.get(vs..j).unwrap_or(""));
                    i = (j + 1).min(b.len());
                }
                _ => {
                    let vs = i;
                    while b
                        .get(i)
                        .is_some_and(|c| !c.is_ascii_whitespace() && *c != b'>')
                    {
                        i += 1;
                    }
                    value = decode_entities(s.get(vs..i).unwrap_or(""));
                }
            }
        }
        if key.is_empty() {
            i += 1;
            continue;
        }
        self_closing = false;
        attrs.push((key, value));
    }
    (
        Element {
            name,
            attrs,
            children: Vec::new(),
        },
        i.min(s.len()).max(1),
        self_closing,
    )
}

/// Decode HTML character references.
pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(pos) = rest.find('&') {
        out.push_str(rest.get(..pos).unwrap_or(""));
        let after = rest.get(pos + 1..).unwrap_or("");
        let end = after
            .find(|c: char| c == ';' || c.is_whitespace() || c == '&' || c == '<')
            .filter(|e| *e <= 32);
        let decoded = end.and_then(|e| {
            let name = after.get(..e)?;
            let ch = if let Some(num) = name.strip_prefix('#') {
                let v = if let Some(hex) = num.strip_prefix(['x', 'X']) {
                    u32::from_str_radix(hex, 16).ok()?
                } else {
                    num.parse::<u32>().ok()?
                };
                char::from_u32(v).unwrap_or('\u{FFFD}')
            } else {
                html_entity(name)?
            };
            let used = if after.get(e..e + 1) == Some(";") {
                e + 1
            } else {
                e
            };
            Some((ch, used))
        });
        match decoded {
            Some((ch, used)) => {
                out.push(ch);
                rest = after.get(used..).unwrap_or("");
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

// ---------------------------------------------------------------- local images

/// Whether an image source names a remote resource, which is never fetched.
pub(crate) fn is_remote_src(src: &str) -> bool {
    let l = src.trim().to_ascii_lowercase();
    ["http:", "https:", "ftp:", "//"]
        .iter()
        .any(|p| l.starts_with(p))
}

/// The image MIME type of `data` from its leading bytes: PNG, JPEG, GIF,
/// WebP, BMP or SVG, the types the renderers decode. `None` otherwise.
pub fn sniff_image(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP".as_slice()) {
        return Some("image/webp");
    }
    if data.starts_with(b"BM") && data.len() > 26 {
        return Some("image/bmp");
    }
    let head = data.get(..data.len().min(4096)).unwrap_or_default();
    let head = String::from_utf8_lossy(head).to_ascii_lowercase();
    let t = head.trim_start_matches('\u{feff}').trim_start();
    if t.starts_with('<') && t.contains("<svg") {
        return Some("image/svg+xml");
    }
    None
}

/// An image a document names by a local path, read through
/// [`Ctx::resource`] from the input file's directory. `Err` carries a warning
/// code and message when it cannot be embedded; the caller shows the alt text.
pub(crate) fn local_image(
    ctx: &Ctx,
    src: &str,
) -> std::result::Result<(String, Bytes), (&'static str, String)> {
    let shown: String = src.trim().chars().take(200).collect();
    if ctx.resources.is_none() {
        return Err((
            "W-OFFICE-LOCAL-IMAGE",
            "images given by a file path were not read (the input has no source directory, \
             or local resources are off); their alt text is shown"
                .to_string(),
        ));
    }
    match ctx.resource(src) {
        Ok(Some(data)) => match sniff_image(&data) {
            Some(mime) => Ok((mime.to_string(), data)),
            None => Err((
                "W-OFFICE-LOCAL-IMAGE-TYPE",
                format!(
                    "`{shown}` is not a PNG, JPEG, GIF, WebP, BMP or SVG image; its alt text is shown"
                ),
            )),
        },
        Ok(None) => Err((
            "W-OFFICE-LOCAL-IMAGE-MISSING",
            format!("image `{shown}` was not found next to the input; its alt text is shown"),
        )),
        Err(e) => Err((
            "W-OFFICE-LOCAL-IMAGE-REFUSED",
            format!(
                "image `{shown}` was not read: {}; its alt text is shown",
                e.message
            ),
        )),
    }
}

// ---------------------------------------------------------------- reader

/// Resolves an `img` source to a resource index.
pub type ImageResolver<'a> = dyn FnMut(&str, &str) -> Result<Option<usize>> + 'a;

/// Converts an HTML tree into blocks.
pub struct Converter<'a> {
    ctx: &'a Ctx,
    resolve: &'a mut ImageResolver<'a>,
    notes: HashMap<String, Element>,
    note_depth: u32,
    warned: BTreeSet<&'static str>,
    /// Header blocks found (`header.oxi-header`).
    pub header: Vec<Block>,
    /// Footer blocks found (`footer.oxi-footer`).
    pub footer: Vec<Block>,
    /// Rules from `<style>` blocks, in source order.
    sheet: Sheet,
    /// Text style inherited from an ancestor (`li { color }`, `div { color }`).
    text_base: TextStyle,
    /// Alignment inherited from an ancestor (`div { text-align }`, `<center>`).
    align_base: Align,
    steps: u64,
    /// Leave out `<nav>`: the page has a `<main>` or `<article>`, so its
    /// navigation is site chrome, as a browser's reader view treats it.
    drop_nav: bool,
}

/// HTML to `Doc`.
pub fn decode(ctx: &Ctx, data: &Bytes) -> Result<Doc> {
    let text = crate::txt::decode_bytes(ctx, data);
    let root = parse_html(ctx, &text)?;
    let mut resources: Vec<Resource> = Vec::new();
    let mut warned: BTreeSet<&'static str> = BTreeSet::new();
    let mut resolve = |src: &str, name: &str| -> Result<Option<usize>> {
        let (mime, data) = if let Some((mime, data)) = util::decode_data_uri(src) {
            if !mime.starts_with("image/") {
                return Ok(None);
            }
            (mime, Bytes::from(data))
        } else if is_remote_src(src) {
            if warned.insert("W-OFFICE-REMOTE-RESOURCE") {
                ctx.warn(
                    "W-OFFICE-REMOTE-RESOURCE",
                    "the page references images by URL; they were not fetched",
                );
            }
            return Ok(None);
        } else if src.trim().is_empty() || src.trim_start().starts_with("data:") {
            return Ok(None);
        } else {
            match local_image(ctx, src) {
                Ok(found) => found,
                Err((code, message)) => {
                    if warned.insert(code) {
                        ctx.warn(code, message);
                    }
                    return Ok(None);
                }
            }
        };
        let index = resources.len();
        let name = if name.is_empty() {
            format!("image{}.{}", index + 1, util::ext_for(&mime))
        } else {
            name.to_string()
        };
        resources.push(Resource { name, mime, data });
        Ok(Some(index))
    };
    let mut conv = Converter::new(ctx, &mut resolve);
    let mut doc = conv.document(&root)?;
    drop(conv);
    doc.resources = resources;
    doc.flavor = Flavor::Web;
    util::normalize_doc(&mut doc);
    Ok(doc)
}

/// Metadata and page setup from the `head`.
pub fn read_head(root: &Element, doc: &mut Doc) {
    let all = root.descendants();
    let mut meta = Meta::default();
    if let Some(t) = all.iter().find(|e| e.name == "title") {
        let t = t.text().trim().to_string();
        if !t.is_empty() {
            meta.title = Some(t);
        }
    }
    for m in all.iter().filter(|e| e.name == "meta") {
        let name = m.attr("name").unwrap_or_default().to_ascii_lowercase();
        let Some(content) = m.attr("content").map(str::to_string) else {
            continue;
        };
        match name.as_str() {
            "author" | "dc.creator" => meta.author = Some(content),
            "description" | "dc.subject" => meta.subject = Some(content),
            "keywords" => {
                meta.keywords = content
                    .split(',')
                    .map(|k| k.trim().to_string())
                    .filter(|k| !k.is_empty())
                    .collect();
            }
            "dcterms.created" => meta.created = Some(content),
            "dcterms.modified" => meta.modified = Some(content),
            _ => {}
        }
    }
    if let Some(lang) = all
        .iter()
        .find(|e| e.name == "html")
        .and_then(|h| h.attr("lang"))
    {
        meta.language = Some(lang.to_string());
    }
    doc.meta = meta;
    for st in all.iter().filter(|e| e.name == "style") {
        let css = st.text();
        if let Some(rule) = css_rule(&css, "@page") {
            for (k, v) in declarations(&rule) {
                match k.as_str() {
                    "size" => {
                        let parts: Vec<f32> = v
                            .split_whitespace()
                            .filter_map(util::parse_length_pt)
                            .collect();
                        if let [w, h] = parts[..] {
                            doc.page.width = w;
                            doc.page.height = h;
                        }
                    }
                    "margin" => {
                        let parts: Vec<f32> = v
                            .split_whitespace()
                            .filter_map(util::parse_length_pt)
                            .collect();
                        let (t, r, b, l) = match parts[..] {
                            [a] => (a, a, a, a),
                            [a, b] => (a, b, a, b),
                            [a, b, c] => (a, b, c, b),
                            [a, b, c, d] => (a, b, c, d),
                            _ => continue,
                        };
                        doc.page.margin_top = t;
                        doc.page.margin_right = r;
                        doc.page.margin_bottom = b;
                        doc.page.margin_left = l;
                    }
                    _ => {}
                }
            }
        }
        if let Some(rule) = css_rule(&css, "body") {
            for (k, v) in declarations(&rule) {
                if k == "column-count"
                    && let Ok(n) = v.trim().parse::<u8>()
                {
                    doc.page.columns = n.clamp(1, 16);
                }
            }
        }
    }
}

fn css_rule(css: &str, selector: &str) -> Option<String> {
    let mut rest = css;
    while let Some(pos) = rest.find(selector) {
        let before_ok = pos == 0
            || rest
                .get(..pos)
                .and_then(|b| b.chars().last())
                .is_some_and(|c| c.is_whitespace() || c == '}' || c == ';');
        let after = rest.get(pos + selector.len()..).unwrap_or("");
        let trimmed = after.trim_start();
        if before_ok && trimmed.starts_with('{') {
            let body = trimmed.get(1..).unwrap_or("");
            let end = body.find('}').unwrap_or(body.len());
            return Some(body.get(..end).unwrap_or("").to_string());
        }
        rest = after;
    }
    None
}

/// `key: value` pairs of a CSS declaration list, keys lowercased.
pub fn declarations(style: &str) -> Vec<(String, String)> {
    style
        .split(';')
        .filter_map(|d| {
            let (k, v) = d.split_once(':')?;
            Some((k.trim().to_ascii_lowercase(), v.trim().to_string()))
        })
        .collect()
}

fn has_class(e: &Element, class: &str) -> bool {
    e.attr("class")
        .is_some_and(|c| c.split_whitespace().any(|x| x == class))
}

fn has_class_ci(e: &Element, class: &str) -> bool {
    e.attr("class")
        .is_some_and(|c| c.split_whitespace().any(|x| x.eq_ignore_ascii_case(class)))
}

impl<'a> Converter<'a> {
    /// A converter using `resolve` for images.
    pub fn new(ctx: &'a Ctx, resolve: &'a mut ImageResolver<'a>) -> Self {
        Self {
            ctx,
            resolve,
            notes: HashMap::new(),
            note_depth: 0,
            warned: BTreeSet::new(),
            header: Vec::new(),
            footer: Vec::new(),
            sheet: Sheet::default(),
            text_base: TextStyle::default(),
            align_base: Align::Left,
            steps: 0,
            drop_nav: false,
        }
    }

    fn warn_once(&mut self, code: &'static str, msg: &str) {
        if self.warned.insert(code) {
            self.ctx.warn(code, msg);
        }
    }

    /// Convert a whole parsed page: head metadata, body, footnotes, header and footer.
    pub fn document(&mut self, root: &Element) -> Result<Doc> {
        self.sheet = load_sheet(root);
        self.drop_nav = root
            .descendants()
            .iter()
            .any(|e| matches!(e.name.as_str(), "main" | "article"));
        let mut doc = Doc::default();
        read_head(root, &mut doc);
        self.collect_notes(root);
        let body = root
            .descendants()
            .into_iter()
            .find(|e| e.name == "body")
            .cloned()
            .unwrap_or_else(|| root.clone());
        let mut blocks = Vec::new();
        self.container(&body, &mut blocks, false)?;
        doc.blocks = blocks;
        doc.header = std::mem::take(&mut self.header);
        doc.footer = std::mem::take(&mut self.footer);
        Ok(doc)
    }

    /// Convert the content of `body` (used for EPUB chapters).
    pub fn body_blocks(&mut self, root: &Element) -> Result<Vec<Block>> {
        self.sheet = load_sheet(root);
        self.collect_notes(root);
        let body = root
            .descendants()
            .into_iter()
            .find(|e| e.name == "body")
            .cloned()
            .unwrap_or_else(|| root.clone());
        let mut blocks = Vec::new();
        self.container(&body, &mut blocks, false)?;
        Ok(blocks)
    }

    fn collect_notes(&mut self, root: &Element) {
        for e in root.descendants() {
            let is_note_list = (e.name == "section" || e.name == "div" || e.name == "aside")
                && (has_class(e, "footnotes")
                    || e.attr("epub:type").is_some_and(|t| t.contains("footnotes")));
            if is_note_list {
                for li in e.descendants() {
                    if (li.name == "li" || li.name == "aside")
                        && let Some(id) = li.attr("id")
                    {
                        self.notes.insert(id.to_string(), li.clone());
                    }
                }
            }
        }
    }

    fn is_skipped(&self, e: &Element) -> bool {
        matches!(
            e.name.as_str(),
            "head"
                | "script"
                | "style"
                | "template"
                | "noscript"
                | "title"
                | "meta"
                | "link"
                | "button"
                | "input"
                | "select"
                | "textarea"
                | "iframe"
                | "object"
                | "embed"
                | "svg"
                | "math"
                | "canvas"
                | "video"
                | "audio"
        ) || has_class(e, "footnotes")
            || e.attr("epub:type").is_some_and(|t| t.contains("footnotes"))
            || e.attr("hidden").is_some()
            || (self.drop_nav && e.name == "nav")
    }

    /// Convert children of a block container into blocks.
    pub fn blocks(&mut self, parent: &Element, out: &mut Vec<Block>) -> Result<()> {
        let mut pending: Vec<Inline> = Vec::new();
        for child in &parent.children {
            self.steps += 1;
            if self.steps.is_multiple_of(256) {
                self.ctx.check_cancelled()?;
            }
            match child {
                Node::Text(t) => {
                    let base = self.text_base.clone();
                    push_text(&mut pending, t, &base, false);
                }
                Node::Elem(e) => {
                    if self.is_skipped(e) {
                        if e.name == "object" || e.name == "iframe" || e.name == "embed" {
                            self.warn_once(
                                "W-OFFICE-EMBED",
                                "embedded objects and frames were skipped",
                            );
                        }
                        continue;
                    }
                    if is_block(&e.name) {
                        flush_para(&mut pending, out, self.anon_style());
                        self.block(e, out)?;
                    } else {
                        let base = self.text_base.clone();
                        self.inline(e, &base, &mut pending)?;
                    }
                }
            }
        }
        flush_para(&mut pending, out, self.anon_style());
        Ok(())
    }

    /// Style of a paragraph made from loose text in a container.
    fn anon_style(&self) -> ParaStyle {
        ParaStyle {
            align: self.align_base,
            ..ParaStyle::default()
        }
    }

    /// Paragraph style of `e`: inherited alignment, then its own attributes and CSS.
    fn para_style(&self, e: &Element, decls: &[(String, String)]) -> ParaStyle {
        let mut p = self.anon_style();
        if let Some(a) = e.attr("align") {
            p.align = parse_align(a);
        }
        apply_para_decls(&mut p, decls);
        p
    }

    /// Convert the children of a block container (`div`, `section`, `body`, ...)
    /// with its inherited CSS (`color`, `font-*`, `text-align`) as their base,
    /// its `background-color` as a shared fill when `fill` is allowed, and its
    /// vertical margin and padding as spacing around its first and last child.
    fn container(&mut self, e: &Element, out: &mut Vec<Block>, fill: bool) -> Result<()> {
        let decls = self.merged_decls(e);
        let declared_bg = background_from(&decls);
        let bg = declared_bg.filter(|c| fill && is_visible_fill(c));
        let text_decls: Vec<(String, String)> = decls
            .iter()
            .filter(|(k, _)| !matches!(k.as_str(), "background-color" | "background"))
            .cloned()
            .collect();
        let mut base = self.text_base.clone();
        apply_css_decls(&mut base, &text_decls);
        if let Some(c) = bg {
            base.highlight = Some(c);
        } else if declared_bg.is_some()
            || decls
                .iter()
                .any(|(k, _)| matches!(k.as_str(), "background-color" | "background"))
        {
            // An explicit white or transparent background clears an outer dark fill
            // so dark text inside a nested light card is not painted dark-on-dark.
            base.highlight = None;
        }
        let mut align = self.align_base;
        if e.name == "center" {
            align = Align::Center;
        }
        if let Some(a) = e.attr("align") {
            align = parse_align(a);
        }
        if let Some((_, v)) = decls.iter().rev().find(|(k, _)| k == "text-align") {
            align = parse_align(v);
        }
        let saved_text = std::mem::replace(&mut self.text_base, base);
        let saved_align = std::mem::replace(&mut self.align_base, align);
        let start = out.len();
        let read = self.blocks(e, out);
        self.text_base = saved_text;
        self.align_base = saved_align;
        read?;
        // A filled box draws its padding as the fill's inset; otherwise
        // padding and margin both read as space around the content.
        let (top, bottom) = box_spacing(&decls, bg.is_none());
        if let Some(children) = out.get_mut(start..) {
            apply_vertical_space(children, top, bottom);
        }
        Ok(())
    }

    fn block(&mut self, e: &Element, out: &mut Vec<Block>) -> Result<()> {
        match e.name.as_str() {
            "p" | "dt" | "dd" | "address" | "figcaption" | "summary" | "caption" => {
                let decls = self.merged_decls(e);
                let mut style = self.para_style(e, &decls);
                if e.name == "dd" && style.indent_left == 0.0 {
                    // Browsers indent a definition by 40px.
                    style.indent_left = 30.0;
                }
                let mut text = self.text_base.clone();
                apply_css_decls(&mut text, &decls);
                let mut inl = Vec::new();
                if e.name == "summary" {
                    // The disclosure marker, shown open: the content prints.
                    inl.push(Inline::Text {
                        text: "\u{25BC} ".into(),
                        style: TextStyle {
                            size: Some(7.0),
                            ..text.clone()
                        },
                    });
                }
                for c in &e.children {
                    match c {
                        Node::Text(t) => push_text(&mut inl, t, &text, false),
                        Node::Elem(x) if self.is_skipped(x) => {}
                        Node::Elem(x) if is_block(&x.name) => {
                            flush_para(&mut inl, out, style.clone());
                            self.block(x, out)?;
                        }
                        Node::Elem(x) => self.inline(x, &text, &mut inl)?,
                    }
                }
                trim_inlines(&mut inl);
                if let Some(bg) = background_from(&decls) {
                    util::paint_highlight(&mut inl, bg);
                }
                if e.name == "p" || !inl.is_empty() {
                    out.push(Block::Para {
                        style,
                        inlines: inl,
                    });
                }
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let level = e
                    .name
                    .get(1..)
                    .and_then(|l| l.parse::<u8>().ok())
                    .unwrap_or(1);
                // Headings inherit the container's colour, font and fill, but
                // keep their heading-level size unless explicitly overridden.
                let decls = self.merged_decls(e);
                let mut text = self.text_base.clone();
                text.size = None;
                apply_css_decls(&mut text, &decls);
                let mut inl = Vec::new();
                self.inline_children(e, &text, &mut inl)?;
                trim_inlines(&mut inl);
                if let Some(bg) = background_from(&decls) {
                    util::paint_highlight(&mut inl, bg);
                }
                // The heading's ids (its own, and `<a name>` or `id` inside it, as Word's HTML
                // writes) for links to it; see `util::resolve_anchors`.
                for el in std::iter::once(e).chain(e.descendants()) {
                    for key in ["id", "name"] {
                        if (key == "id" || el.name == "a")
                            && let Some(id) = el.attr(key).map(str::trim).filter(|v| !v.is_empty())
                        {
                            inl.push(util::anchor_marker(id));
                        }
                    }
                }
                out.push(Block::Heading {
                    level,
                    inlines: inl,
                });
            }
            "ul" | "ol" => {
                let ordered = e.name == "ol";
                let start = e
                    .attr("start")
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .unwrap_or(1);
                let mut items = Vec::new();
                let list_decls = self.merged_decls(e);
                let mut list_base = self.text_base.clone();
                apply_css_decls(&mut list_base, &list_decls);
                for li in e.elems() {
                    if li.name != "li" {
                        continue;
                    }
                    let decls = self.merged_decls(li);
                    let mut base = list_base.clone();
                    apply_css_decls(&mut base, &decls);
                    let mut align = self.align_base;
                    for (k, v) in list_decls.iter().chain(&decls) {
                        if k == "text-align" {
                            align = parse_align(v);
                        }
                    }
                    let saved = std::mem::replace(&mut self.text_base, base);
                    let saved_align = std::mem::replace(&mut self.align_base, align);
                    let mut blocks = Vec::new();
                    let read = self.blocks(li, &mut blocks);
                    self.text_base = saved;
                    self.align_base = saved_align;
                    read?;
                    apply_item_margin(&decls, &mut blocks);
                    if let Some(bg) = background_from(&decls) {
                        paint_blocks(&mut blocks, bg);
                    }
                    items.push(blocks);
                }
                let style = list_style(e, &list_decls, ordered);
                out.push(Block::List {
                    ordered,
                    start,
                    items,
                    style,
                });
            }
            "dl" => self.blocks(e, out)?,
            "table" => {
                if let Some(cap) = e.child("caption") {
                    let mut caption = Vec::new();
                    self.block(cap, &mut caption)?;
                    for b in &mut caption {
                        if let Block::Para { style, .. } = b {
                            if style.align == Align::Left {
                                style.align = Align::Center;
                            }
                            style.keep_with_next = true;
                        }
                    }
                    out.extend(caption);
                }
                let t = self.table(e)?;
                out.push(Block::Table(t));
            }
            "pre" => {
                let code = e.child("code");
                let lang = code
                    .and_then(|c| c.attr("class"))
                    .and_then(|c| {
                        c.split_whitespace().find_map(|x| {
                            x.strip_prefix("language-")
                                .or_else(|| x.strip_prefix("lang-"))
                        })
                    })
                    .map(str::to_string);
                let mut text = e.text();
                if let Some(stripped) = text.strip_prefix('\n') {
                    text = stripped.to_string();
                }
                out.push(Block::Code { lang, text });
            }
            "blockquote" => {
                let mut inner = Vec::new();
                self.container(e, &mut inner, true)?;
                out.push(Block::Quote(inner));
            }
            "hr" => out.push(Block::Rule),
            "header" if has_class(e, "oxi-header") => {
                let mut inner = Vec::new();
                self.blocks(e, &mut inner)?;
                self.header = inner;
            }
            "footer" if has_class(e, "oxi-footer") => {
                let mut inner = Vec::new();
                self.blocks(e, &mut inner)?;
                self.footer = inner;
            }
            _ => {
                let style_attr = e.attr("style").unwrap_or_default().to_ascii_lowercase();
                let breaks = has_class(e, "page-break")
                    || style_attr.contains("page-break-after:always")
                    || style_attr.contains("page-break-after: always")
                    || style_attr.contains("break-after: page")
                    || style_attr.contains("break-after:page");
                if breaks && e.text().trim().is_empty() {
                    out.push(Block::PageBreak);
                } else {
                    // The page background of `body` / `html` is not a callout.
                    let fill = !matches!(e.name.as_str(), "body" | "html");
                    self.container(e, out, fill)?;
                }
            }
        }
        Ok(())
    }

    fn table(&mut self, t: &Element) -> Result<DocTable> {
        let mut widths = Vec::new();
        for cg in t.elems().filter(|e| e.name == "colgroup") {
            for col in cg.elems().filter(|e| e.name == "col") {
                let w = col
                    .attr("style")
                    .and_then(|s| {
                        declarations(s)
                            .into_iter()
                            .find(|(k, _)| k == "width")
                            .and_then(|(_, v)| util::parse_length_pt(&v))
                    })
                    .or_else(|| {
                        col.attr("width")
                            .and_then(|w| util::parse_length_pt(&format!("{w}px")))
                    });
                let span = col
                    .attr("span")
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(1)
                    .min(1000);
                if let Some(w) = w {
                    for _ in 0..span {
                        widths.push(w);
                    }
                }
            }
        }
        let mut rows = Vec::new();
        let mut header_rows = 0usize;
        let mut header_open = true;
        let mut handle_rows = |this: &mut Self,
                               sect: &Element,
                               is_head: bool,
                               rows: &mut Vec<Vec<Cell>>|
         -> Result<()> {
            for tr in sect.elems().filter(|e| e.name == "tr") {
                let mut row = Vec::new();
                for td in tr.elems().filter(|e| e.name == "td" || e.name == "th") {
                    let mut blocks = Vec::new();
                    // A header cell outside the header rows (a row label) is
                    // bold, as browsers draw it; header rows print bold anyway.
                    let th = td.name == "th" && !(is_head && header_open);
                    let saved = this.text_base.clone();
                    if th {
                        this.text_base.bold = true;
                    }
                    let read = this.blocks(td, &mut blocks);
                    this.text_base = saved;
                    read?;
                    let decls = this.merged_decls(td);
                    let get = |k: &str| {
                        decls
                            .iter()
                            .rev()
                            .find(|(n, _)| n == k)
                            .map(|(_, v)| v.clone())
                    };
                    let fill = get("background-color")
                        .or_else(|| get("background"))
                        .or_else(|| td.attr("bgcolor").map(str::to_string))
                        .and_then(|c| util::parse_css_color(&c));
                    let align = get("text-align")
                        .or_else(|| td.attr("align").map(str::to_string))
                        .map(|a| parse_align(&a))
                        .unwrap_or_default();
                    let span = |n: &str| {
                        td.attr(n)
                            .and_then(|v| v.trim().parse::<u32>().ok())
                            .unwrap_or(1)
                            .clamp(1, 1000)
                    };
                    row.push(Cell {
                        blocks,
                        col_span: span("colspan"),
                        row_span: span("rowspan"),
                        fill,
                        align,
                        borders: oxi_core::ir::CellBorders::default(),
                        ..Cell::default()
                    });
                }
                rows.push(row);
                if is_head && header_open {
                    header_rows += 1;
                } else {
                    header_open = false;
                }
            }
            Ok(())
        };
        for sect in t.elems() {
            match sect.name.as_str() {
                "thead" => handle_rows(self, sect, true, &mut rows)?,
                "tbody" | "tfoot" => handle_rows(self, sect, false, &mut rows)?,
                "tr" => {
                    let wrapper = Element {
                        name: "tbody".into(),
                        attrs: Vec::new(),
                        children: vec![Node::Elem(sect.clone())],
                    };
                    handle_rows(self, &wrapper, false, &mut rows)?;
                }
                _ => {}
            }
        }
        // A table that says it has no border prints without the default grid.
        let bare = t.attr("border").is_some_and(|b| b.trim() == "0")
            || self
                .merged_decls(t)
                .iter()
                .rev()
                .find(|(k, _)| k == "border")
                .is_some_and(|(_, v)| matches!(v.trim(), "none" | "0"));
        Ok(DocTable {
            widths,
            header_rows,
            rows,
            borders: bare.then(oxi_core::ir::TableBorders::default),
            ..DocTable::default()
        })
    }

    fn inline_children(
        &mut self,
        e: &Element,
        style: &TextStyle,
        out: &mut Vec<Inline>,
    ) -> Result<()> {
        for c in &e.children {
            match c {
                Node::Text(t) => push_text(out, t, style, false),
                Node::Elem(x) if self.is_skipped(x) => {}
                Node::Elem(x) => self.inline(x, style, out)?,
            }
        }
        Ok(())
    }

    fn inline(&mut self, e: &Element, style: &TextStyle, out: &mut Vec<Inline>) -> Result<()> {
        let mut s = style.clone();
        match e.name.as_str() {
            "br" => {
                trim_trailing(out);
                out.push(Inline::LineBreak);
                return Ok(());
            }
            "img" => {
                let src = e.attr("src").unwrap_or_default().to_string();
                let name = e.attr("data-name").unwrap_or_default().to_string();
                if let Some(index) = (self.resolve)(&src, &name)? {
                    let decls = self.merged_decls(e);
                    let dim = |k: &str| {
                        decls
                            .iter()
                            .rev()
                            .find(|(n, _)| n == k)
                            .and_then(|(_, v)| util::parse_length_pt(v))
                            .or_else(|| {
                                e.attr(k).and_then(|v| {
                                    let v = v.trim();
                                    if v.chars().all(|c| c.is_ascii_digit() || c == '.') {
                                        util::parse_length_pt(&format!("{v}px"))
                                    } else {
                                        util::parse_length_pt(v)
                                    }
                                })
                            })
                    };
                    out.push(Inline::Image {
                        resource: index,
                        alt: e.attr("alt").unwrap_or_default().to_string(),
                        width: dim("width"),
                        height: dim("height"),
                    });
                } else if let Some(alt) = e.attr("alt").filter(|a| !a.trim().is_empty()) {
                    // A browser shows the alt text of an image it cannot load.
                    push_text(out, alt, style, false);
                }
                return Ok(());
            }
            "a" => {
                if let Some(href) = e.attr("href") {
                    let target = href.strip_prefix('#').unwrap_or("");
                    let is_ref = has_class(e, "footnote-ref")
                        || e.attr("epub:type").is_some_and(|t| t.contains("noteref"))
                        || (!target.is_empty() && self.notes.contains_key(target));
                    if is_ref && let Some(note) = self.notes.get(target).cloned() {
                        if self.note_depth < 4 {
                            self.note_depth += 1;
                            let mut blocks = Vec::new();
                            let r = self.blocks(&note, &mut blocks);
                            self.note_depth -= 1;
                            r?;
                            out.push(Inline::Footnote(blocks));
                        }
                        return Ok(());
                    }
                    if has_class(e, "footnote-back") {
                        return Ok(());
                    }
                    let mut inner = Vec::new();
                    self.inline_children(e, style, &mut inner)?;
                    out.push(Inline::Link {
                        url: href.to_string(),
                        inlines: inner,
                    });
                    return Ok(());
                }
            }
            "sup" => {
                // A footnote reference wrapper is transparent.
                if has_class(e, "footnote-ref")
                    || e.elems()
                        .any(|a| a.name == "a" && has_class(a, "footnote-ref"))
                {
                    return self.inline_children(e, style, out);
                }
                s.superscript = true;
            }
            "span" if has_class(e, "oxi-field") => {
                match e.attr("data-field") {
                    Some("page-count") => out.push(Inline::Field(Field::PageCount)),
                    _ => out.push(Inline::Field(Field::PageNumber)),
                }
                return Ok(());
            }
            "b" | "strong" => s.bold = true,
            "i" | "em" | "cite" | "var" | "dfn" => s.italic = true,
            "u" | "ins" => s.underline = true,
            "s" | "strike" | "del" => s.strike = true,
            "sub" => s.subscript = true,
            "code" | "kbd" | "samp" | "tt" => s.code = true,
            "mark" => s.highlight = Some(Color::rgba8(255, 255, 0, 255)),
            "font" => {
                if let Some(f) = e.attr("face") {
                    s.font = f.split(',').next().map(|f| f.trim().to_string());
                }
                if let Some(c) = e.attr("color").and_then(util::parse_css_color) {
                    s.color = Some(c);
                }
            }
            _ => {}
        }
        let decls = self.merged_decls(e);
        apply_css_decls(&mut s, &decls);
        self.inline_children(e, &s, out)
    }

    /// Stylesheet rules that match `e`, then its inline `style`, later wins.
    fn merged_decls(&self, e: &Element) -> Vec<(String, String)> {
        let mut decls = Vec::new();
        for r in self.sheet.matching(e) {
            decls.extend(r.body.iter().cloned());
        }
        if let Some(st) = e.attr("style") {
            decls.extend(declarations(st));
        }
        decls
    }
}

fn is_block(name: &str) -> bool {
    matches!(
        name,
        "p" | "div"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "ul"
            | "ol"
            | "li"
            | "table"
            | "pre"
            | "blockquote"
            | "hr"
            | "section"
            | "article"
            | "header"
            | "footer"
            | "aside"
            | "nav"
            | "main"
            | "figure"
            | "figcaption"
            | "dl"
            | "dt"
            | "dd"
            | "address"
            | "center"
            | "form"
            | "fieldset"
            | "details"
            | "summary"
            | "body"
            | "html"
            | "caption"
    )
}

fn parse_align(a: &str) -> Align {
    match a.trim().to_ascii_lowercase().as_str() {
        "center" => Align::Center,
        "right" | "end" => Align::Right,
        "justify" => Align::Justify,
        _ => Align::Left,
    }
}

/// A container background worth drawing: not transparent, not page white.
fn is_visible_fill(c: &Color) -> bool {
    c.a > 0.05 && !(c.r > 0.97 && c.g > 0.97 && c.b > 0.97)
}

/// Vertical space a container's CSS puts before and after its content:
/// its margin, plus its padding when `with_padding`.
fn box_spacing(decls: &[(String, String)], with_padding: bool) -> (f32, f32) {
    let (mut mt, mut mb, mut pt, mut pb) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
    for (k, v) in decls {
        let len = || util::parse_length_pt(v).unwrap_or(0.0);
        match k.as_str() {
            "margin-top" => mt = len(),
            "margin-bottom" => mb = len(),
            "padding-top" => pt = len(),
            "padding-bottom" => pb = len(),
            "margin" => {
                if let Some((t, _, b, _)) = box_sides(v) {
                    mt = t;
                    mb = b;
                }
            }
            "padding" => {
                if let Some((t, _, b, _)) = box_sides(v) {
                    pt = t;
                    pb = b;
                }
            }
            _ => {}
        }
    }
    let clean = |v: f32| {
        if v.is_finite() {
            v.clamp(0.0, 720.0)
        } else {
            0.0
        }
    };
    if with_padding {
        (clean(mt) + clean(pt), clean(mb) + clean(pb))
    } else {
        (clean(mt), clean(mb))
    }
}

/// Widen the space before the first and after the last paragraph of `blocks`.
fn apply_vertical_space(blocks: &mut [Block], top: f32, bottom: f32) {
    if top > 0.0
        && let Some(Block::Para { style, .. }) = blocks.first_mut()
    {
        style.space_before = style.space_before.max(top);
    }
    if bottom > 0.0
        && let Some(Block::Para { style, .. }) = blocks.last_mut()
    {
        style.space_after = style.space_after.max(bottom);
    }
}

fn apply_para_decls(p: &mut ParaStyle, decls: &[(String, String)]) {
    for (k, v) in decls {
        let len = || util::parse_length_pt(v).unwrap_or(0.0);
        match k.as_str() {
            "text-align" => p.align = parse_align(v),
            "margin-left" | "padding-left" => p.indent_left = len(),
            "margin-right" | "padding-right" => p.indent_right = len(),
            "text-indent" => p.indent_first = len(),
            "margin-top" | "padding-top" => p.space_before = len(),
            "margin-bottom" | "padding-bottom" => p.space_after = len(),
            "margin" | "padding" => {
                if let Some((t, r, b, l)) = box_sides(v) {
                    p.space_before = t;
                    p.indent_right = r;
                    p.space_after = b;
                    p.indent_left = l;
                }
            }
            "line-height" => {
                let v = v.trim();
                p.line_height = if let Some(pc) = v.strip_suffix('%') {
                    pc.trim().parse::<f32>().ok().map(|x| x / 100.0)
                } else if let Ok(x) = v.parse::<f32>() {
                    Some(x)
                } else {
                    util::parse_length_pt(v).map(|pt| pt / (12.0 * 1.2))
                };
            }
            "page-break-before" | "break-before" => {
                p.page_break_before = matches!(v.as_str(), "always" | "page");
            }
            "page-break-after" | "break-after" => {
                p.keep_with_next = v == "avoid";
            }
            _ => {}
        }
    }
}

/// CSS `margin` / `padding` shorthand as top, right, bottom, left in points.
fn box_sides(v: &str) -> Option<(f32, f32, f32, f32)> {
    let parts: Vec<f32> = v
        .split_whitespace()
        .filter_map(util::parse_length_pt)
        .collect();
    match parts.as_slice() {
        [a] => Some((*a, *a, *a, *a)),
        [a, b] => Some((*a, *b, *a, *b)),
        [a, b, c] => Some((*a, *b, *c, *b)),
        [a, b, c, d, ..] => Some((*a, *b, *c, *d)),
        _ => None,
    }
}

fn background_from(decls: &[(String, String)]) -> Option<Color> {
    let raw = decls.iter().rev().find_map(|(k, v)| {
        matches!(k.as_str(), "background-color" | "background").then_some(v.as_str())
    })?;
    first_css_color(raw)
}

fn first_css_color(v: &str) -> Option<Color> {
    for tok in v.split(|c: char| c.is_whitespace() || c == ',') {
        if let Some(c) = util::parse_css_color(tok) {
            return Some(c);
        }
    }
    util::parse_css_color(v)
}

fn apply_item_margin(decls: &[(String, String)], blocks: &mut [Block]) {
    let mut p = ParaStyle::default();
    apply_para_decls(&mut p, decls);
    if let Some(Block::Para { style, .. }) = blocks.first_mut() {
        if p.space_before > 0.0 {
            style.space_before = style.space_before.max(p.space_before);
        }
        if p.indent_left > 0.0 {
            style.indent_left = style.indent_left.max(p.indent_left);
        }
    }
    if let Some(Block::Para { style, .. }) = blocks.last_mut()
        && p.space_after > 0.0
    {
        style.space_after = style.space_after.max(p.space_after);
    }
}

fn paint_blocks(blocks: &mut [Block], fill: Color) {
    for b in blocks {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                util::paint_highlight(inlines, fill);
            }
            Block::List { items, .. } => {
                for item in items {
                    paint_blocks(item, fill);
                }
            }
            Block::Quote(inner) => paint_blocks(inner, fill),
            _ => {}
        }
    }
}

/// One simple selector from a `<style>` block.
struct CssRule {
    spec: u16,
    sel: Sel,
    /// Index of the rule body, shared by every selector of one rule.
    body_id: usize,
    body: Arc<Vec<(String, String)>>,
}

/// Selectors kept from all `<style>` blocks. Real stylesheets stay far below.
const MAX_CSS_SELECTORS: usize = 20_000;
/// Declarations kept across all rule bodies.
const MAX_CSS_DECLS: usize = 50_000;

enum Sel {
    Tag(String),
    Class(String),
    Id(String),
    TagClass(String, String),
}

impl CssRule {
    fn matches(&self, e: &Element) -> bool {
        let name = e.name.to_ascii_lowercase();
        match &self.sel {
            Sel::Tag(t) => name == *t,
            Sel::Class(c) => has_class_ci(e, c),
            Sel::Id(id) => e.attr("id").is_some_and(|v| v.eq_ignore_ascii_case(id)),
            Sel::TagClass(t, c) => name == *t && has_class_ci(e, c),
        }
    }
}

/// Stylesheet rules with an index by tag, class and id, so each element is
/// checked against only the rules that can match it. A linear scan of every
/// rule for every element made large saved web pages take minutes.
#[derive(Default)]
struct Sheet {
    rules: Vec<CssRule>,
    by_tag: HashMap<String, Vec<usize>>,
    by_class: HashMap<String, Vec<usize>>,
    by_id: HashMap<String, Vec<usize>>,
}

impl Sheet {
    fn new(rules: Vec<CssRule>) -> Self {
        let mut sheet = Self::default();
        for (i, r) in rules.iter().enumerate() {
            let (map, key) = match &r.sel {
                Sel::Tag(t) => (&mut sheet.by_tag, t),
                Sel::Class(c) | Sel::TagClass(_, c) => (&mut sheet.by_class, c),
                Sel::Id(id) => (&mut sheet.by_id, id),
            };
            map.entry(key.clone()).or_default().push(i);
        }
        sheet.rules = rules;
        sheet
    }

    /// Rules matching `e`, by specificity, then source order.
    fn matching(&self, e: &Element) -> Vec<&CssRule> {
        if self.rules.is_empty() {
            return Vec::new();
        }
        let mut idx: Vec<usize> = Vec::new();
        let mut take = |map: &HashMap<String, Vec<usize>>, key: &str| {
            if let Some(v) = map.get(key) {
                idx.extend_from_slice(v);
            }
        };
        take(&self.by_tag, &e.name.to_ascii_lowercase());
        if let Some(classes) = e.attr("class") {
            for c in classes.split_whitespace() {
                take(&self.by_class, &c.to_ascii_lowercase());
            }
        }
        if let Some(id) = e.attr("id") {
            take(&self.by_id, &id.to_ascii_lowercase());
        }
        idx.sort_unstable();
        idx.dedup();
        let mut rules: Vec<&CssRule> = idx
            .into_iter()
            .filter_map(|i| self.rules.get(i))
            .filter(|r| r.matches(e))
            .collect();
        rules.sort_by_key(|r| r.spec);
        // One body listed under several matching selectors (`p, p, p {..}`)
        // applies once, at its last (highest) position.
        let mut seen = std::collections::HashSet::new();
        let mut unique: Vec<&CssRule> = rules
            .into_iter()
            .rev()
            .filter(|r| seen.insert(r.body_id))
            .collect();
        unique.reverse();
        unique
    }
}

fn load_sheet(root: &Element) -> Sheet {
    let mut acc = SheetAcc::default();
    for st in root.descendants() {
        if st.name == "style" {
            parse_sheet_into(&st.text(), &mut acc);
        }
    }
    Sheet::new(acc.rules)
}

/// Rules gathered so far, with the shared caps on selectors and declarations.
#[derive(Default)]
struct SheetAcc {
    rules: Vec<CssRule>,
    bodies: usize,
    decls: usize,
}

fn strip_css_comments(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut rest = css;
    while let Some(start) = rest.find("/*") {
        out.push_str(&rest[..start]);
        rest = rest.get(start + 2..).unwrap_or("");
        let end = rest.find("*/").map_or(rest.len(), |i| i + 2);
        rest = rest.get(end..).unwrap_or("");
    }
    out.push_str(rest);
    out
}

/// Parse one stylesheet into `acc`. Each rule body is parsed once and shared
/// by its selectors; rules past the caps are dropped.
fn parse_sheet_into(css: &str, acc: &mut SheetAcc) {
    let css = strip_css_comments(css);
    let mut rest = css.as_str();
    while let Some(start) = rest.find('{') {
        let sel = rest[..start].trim();
        rest = rest.get(start + 1..).unwrap_or("");
        let end = rest.find('}').unwrap_or(rest.len());
        let body = rest.get(..end).unwrap_or("");
        rest = rest.get(end + 1..).unwrap_or("");
        if sel.is_empty() || sel.starts_with('@') {
            continue;
        }
        let decls = declarations(body);
        if acc.decls.saturating_add(decls.len()) > MAX_CSS_DECLS {
            return;
        }
        acc.decls += decls.len();
        let body = Arc::new(decls);
        let body_id = acc.bodies;
        acc.bodies += 1;
        for part in sel.split(',') {
            if acc.rules.len() >= MAX_CSS_SELECTORS {
                return;
            }
            if let Some((spec, sel)) = simple_selector(part) {
                acc.rules.push(CssRule {
                    spec,
                    sel,
                    body_id,
                    body: Arc::clone(&body),
                });
            }
        }
    }
}

/// The subject of `sel` (the last compound), ignoring combinators and pseudos.
fn simple_selector(sel: &str) -> Option<(u16, Sel)> {
    let subject = sel.rsplit([' ', '\t', '\n', '>', '+', '~']).next()?.trim();
    let subject = subject.split(':').next()?.trim();
    if subject.is_empty() || subject == "*" || subject.contains('[') {
        return None;
    }
    if let Some(id) = subject.strip_prefix('#') {
        return ident(id).map(|id| (100, Sel::Id(id)));
    }
    if let Some(class) = subject.strip_prefix('.') {
        return ident(class).map(|c| (10, Sel::Class(c)));
    }
    if let Some((tag, class)) = subject.split_once('.') {
        let tag = ident(tag)?;
        let class = ident(class.split('.').next().unwrap_or(""))?;
        return Some((11, Sel::TagClass(tag, class)));
    }
    ident(subject).map(|t| (1, Sel::Tag(t)))
}

fn ident(s: &str) -> Option<String> {
    if s.is_empty()
        || !s
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(s.to_ascii_lowercase())
}

/// Number format or bullet of a list from `type` and `list-style-type`.
fn list_style(e: &Element, decls: &[(String, String)], ordered: bool) -> oxi_core::ir::ListStyle {
    use oxi_core::ir::{ListStyle, NumberFormat};
    let mut kind: Option<String> = e.attr("type").map(|t| t.trim().to_string());
    for (k, v) in decls {
        if (k == "list-style-type" || k == "list-style")
            && let Some(word) = v.split_whitespace().find(|w| {
                !matches!(w.to_ascii_lowercase().as_str(), "inside" | "outside") && !w.contains('(')
            })
        {
            kind = Some(word.to_string());
        }
    }
    let Some(kind) = kind else {
        return ListStyle::default();
    };
    if ordered {
        let format = match kind.as_str() {
            "i" | "lower-roman" => NumberFormat::LowerRoman,
            "I" | "upper-roman" => NumberFormat::UpperRoman,
            "a" | "lower-alpha" | "lower-latin" => NumberFormat::LowerLetter,
            "A" | "upper-alpha" | "upper-latin" => NumberFormat::UpperLetter,
            "decimal-leading-zero" => NumberFormat::DecimalZero,
            "none" => NumberFormat::None,
            _ => NumberFormat::Decimal,
        };
        ListStyle {
            format,
            ..ListStyle::default()
        }
    } else {
        let bullet = match kind.to_ascii_lowercase().as_str() {
            // Explicit, so a filled bullet on a nested list (whose own default is ◦) stays filled.
            "disc" => "\u{2022}",
            "circle" => "\u{25E6}",
            "square" => "\u{25AA}",
            "none" => "\u{200B}",
            _ => "",
        };
        ListStyle {
            bullet: bullet.to_string(),
            ..ListStyle::default()
        }
    }
}

fn apply_css_decls(s: &mut TextStyle, decls: &[(String, String)]) {
    for (k, v) in decls {
        let lv = v.to_ascii_lowercase();
        match k.as_str() {
            "font-weight" => {
                s.bold =
                    lv == "bold" || lv == "bolder" || lv.parse::<u32>().is_ok_and(|w| w >= 600);
            }
            "font-style" => s.italic = lv == "italic" || lv == "oblique",
            "text-decoration" | "text-decoration-line" => {
                if lv.contains("underline") {
                    s.underline = true;
                }
                if lv.contains("line-through") {
                    s.strike = true;
                }
            }
            "vertical-align" => match lv.as_str() {
                "super" => s.superscript = true,
                "sub" => s.subscript = true,
                _ => {}
            },
            "font-variant" | "font-variant-caps" => s.small_caps = lv.contains("small-caps"),
            "letter-spacing" => {
                s.letter_spacing = util::parse_length_pt(v)
                    .filter(|v| v.is_finite() && v.abs() >= 0.05)
                    .map(|v| v.clamp(-100.0, 100.0));
            }
            "font-family" => s.font = css_font_family(v),
            "font-size" => {
                if let Some(pt) = util::parse_length_pt(v) {
                    s.size = Some(pt);
                }
            }
            "color" => {
                if let Some(c) = first_css_color(v) {
                    s.color = Some(c);
                }
            }
            "background-color" | "background" => {
                if let Some(c) = first_css_color(v) {
                    s.highlight = Some(c);
                }
            }
            _ => {}
        }
    }
}

/// The first usable family of a CSS `font-family` list. Browser aliases
/// for the system UI font (`-apple-system`, `system-ui`) are skipped, and the
/// generic `serif` / `sans-serif` mean the document's body font.
fn css_font_family(v: &str) -> Option<String> {
    for f in v.split(',') {
        let f = f.trim().trim_matches(['"', '\'']).trim();
        let l = f.to_ascii_lowercase();
        if f.is_empty()
            || l.starts_with('-')
            || l.starts_with("ui-")
            || matches!(
                l.as_str(),
                "blinkmacsystemfont" | "system-ui" | "inherit" | "initial" | "unset" | "emoji"
            )
        {
            continue;
        }
        if matches!(l.as_str(), "serif" | "sans-serif" | "cursive" | "fantasy") {
            return None;
        }
        return Some(f.to_string());
    }
    None
}

/// Append text with HTML whitespace collapsing.
fn push_text(out: &mut Vec<Inline>, t: &str, style: &TextStyle, pre: bool) {
    let mut text = String::with_capacity(t.len());
    if pre {
        text.push_str(t);
    } else {
        let mut prev_space = match out.last() {
            Some(Inline::Text { text, .. }) => text.ends_with(' '),
            Some(Inline::LineBreak) | None => true,
            _ => false,
        };
        for ch in t.chars() {
            if matches!(ch, ' ' | '\t' | '\n' | '\r' | '\u{c}') {
                if !prev_space {
                    text.push(' ');
                }
                prev_space = true;
            } else {
                text.push(ch);
                prev_space = false;
            }
        }
    }
    if text.is_empty() {
        return;
    }
    out.push(Inline::Text {
        text,
        style: style.clone(),
    });
}

fn trim_trailing(out: &mut [Inline]) {
    if let Some(Inline::Text { text, .. }) = out.last_mut() {
        let t = text.trim_end_matches(' ').to_string();
        *text = t;
    }
}

fn trim_inlines(list: &mut Vec<Inline>) {
    if let Some(Inline::Text { text, .. }) = list.first_mut() {
        let t = text.trim_start_matches(' ').to_string();
        *text = t;
    }
    trim_trailing(list);
    util::normalize_inlines(list);
}

fn flush_para(pending: &mut Vec<Inline>, out: &mut Vec<Block>, style: ParaStyle) {
    trim_inlines(pending);
    let blank = pending
        .iter()
        .all(|i| matches!(i, Inline::Text { text, .. } if text.trim().is_empty()));
    if !blank {
        out.push(Block::Para {
            style,
            inlines: std::mem::take(pending),
        });
    }
    pending.clear();
}

// ---------------------------------------------------------------- writer

/// How the writer treats images and page furniture.
#[derive(Debug, Clone, Copy)]
pub struct WriteOpts<'a> {
    /// Embed images as `data:` URIs; otherwise reference `prefix + name`.
    pub inline_images: bool,
    /// Path prefix for image references when not inlined.
    pub image_prefix: &'a str,
    /// Write `@page` CSS, header and footer.
    pub page_furniture: bool,
    /// XHTML serialization (EPUB).
    pub xhtml: bool,
}

/// `Doc` to a standalone HTML page.
pub fn encode(ctx: &Ctx, doc: &Doc) -> Result<Vec<u8>> {
    util::warn_light_text(ctx, doc);
    let names = crate::docx::write::unique_names(&doc.resources);
    let opts = WriteOpts {
        inline_images: true,
        image_prefix: "",
        page_furniture: true,
        xhtml: false,
    };
    Ok(page(doc, &doc.blocks, &names, &opts, doc.meta.title.as_deref()).into_bytes())
}

/// Serialize one page holding `blocks` (all of `doc.blocks`, or one EPUB chapter).
pub fn page(
    doc: &Doc,
    blocks: &[Block],
    names: &[String],
    opts: &WriteOpts<'_>,
    title: Option<&str>,
) -> String {
    let mut w = HtmlOut {
        doc,
        names,
        opts: *opts,
        notes: Vec::new(),
        out: String::new(),
        anchors: util::HeadingAnchors::new(doc),
    };
    let m = &doc.meta;
    if opts.xhtml {
        w.out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE html>\n<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\"");
    } else {
        w.out.push_str("<!DOCTYPE html>\n<html");
    }
    if let Some(l) = &m.language {
        w.out.push_str(&format!(" lang=\"{}\"", esc(l)));
    }
    w.out.push_str(">\n<head>\n<meta charset=\"utf-8\"");
    w.out.push_str(if opts.xhtml { "/>\n" } else { ">\n" });
    w.out
        .push_str(&format!("<title>{}</title>\n", esc(title.unwrap_or(""))));
    let meta_tag = |w: &mut HtmlOut<'_>, name: &str, v: &str| {
        let close = if w.opts.xhtml { "/>" } else { ">" };
        w.out.push_str(&format!(
            "<meta name=\"{name}\" content=\"{}\"{close}\n",
            esc(v)
        ));
    };
    if let Some(a) = &m.author {
        meta_tag(&mut w, "author", a);
    }
    if let Some(s) = &m.subject {
        meta_tag(&mut w, "description", s);
    }
    if !m.keywords.is_empty() {
        meta_tag(&mut w, "keywords", &m.keywords.join(", "));
    }
    if let Some(c) = &m.created {
        meta_tag(&mut w, "dcterms.created", c);
    }
    if let Some(c) = &m.modified {
        meta_tag(&mut w, "dcterms.modified", c);
    }
    w.out.push_str("<style>\n");
    if opts.page_furniture {
        let p = &doc.page;
        w.out.push_str(&format!(
            "@page {{ size: {}pt {}pt; margin: {}pt {}pt {}pt {}pt; }}\n",
            num(p.width),
            num(p.height),
            num(p.margin_top),
            num(p.margin_right),
            num(p.margin_bottom),
            num(p.margin_left)
        ));
        if p.columns > 1 {
            w.out
                .push_str(&format!("body {{ column-count: {}; }}\n", p.columns));
        }
    }
    w.out.push_str("p, li p { margin: 0; }\ntable { border-collapse: collapse; }\ntd, th { border: 1px solid #999; padding: 2pt 4pt; vertical-align: top; }\npre { background: #f4f4f4; padding: 4pt; }\n</style>\n</head>\n<body>\n");
    if opts.page_furniture && !doc.header.is_empty() {
        w.out.push_str("<header class=\"oxi-header\">\n");
        w.blocks(&doc.header);
        w.out.push_str("</header>\n");
    }
    w.blocks(blocks);
    // Footnotes, including notes inside notes, numbered in order of appearance.
    if !w.notes.is_empty() {
        let attr = if opts.xhtml {
            " epub:type=\"footnotes\""
        } else {
            ""
        };
        w.out
            .push_str(&format!("<section class=\"footnotes\"{attr}>\n<ol>\n"));
        let mut i = 0;
        while i < w.notes.len() {
            let note = w.notes.get(i).cloned().unwrap_or_default();
            w.out.push_str(&format!("<li id=\"fn{}\">", i + 1));
            w.blocks(&note);
            w.out.push_str("</li>\n");
            i += 1;
        }
        w.out.push_str("</ol>\n</section>\n");
    }
    if opts.page_furniture && !doc.footer.is_empty() {
        w.out.push_str("<footer class=\"oxi-footer\">\n");
        w.blocks(&doc.footer);
        w.out.push_str("</footer>\n");
    }
    w.out.push_str("</body>\n</html>\n");
    w.out
}

fn esc(s: &str) -> String {
    util::xml_escape(s)
}

struct HtmlOut<'a> {
    doc: &'a Doc,
    names: &'a [String],
    opts: WriteOpts<'a>,
    notes: Vec<Vec<Block>>,
    out: String,
    anchors: util::HeadingAnchors,
}

impl HtmlOut<'_> {
    fn void(&self, tag: &str) -> String {
        if self.opts.xhtml {
            format!("<{tag}/>")
        } else {
            format!("<{tag}>")
        }
    }

    fn blocks(&mut self, blocks: &[Block]) {
        for b in blocks {
            self.block(b);
        }
    }

    fn block(&mut self, b: &Block) {
        match b {
            Block::Para { style, inlines } => {
                let mut css = para_css(style);
                if let Some(fill) = util::shared_highlight(inlines) {
                    if !css.is_empty() {
                        css.push_str("; ");
                    }
                    css.push_str(&format!(
                        "background-color: #{}; padding: 4pt 6pt",
                        util::color_hex(&fill)
                    ));
                }
                if css.is_empty() {
                    self.out.push_str("<p>");
                } else {
                    self.out.push_str(&format!("<p style=\"{}\">", esc(&css)));
                }
                self.inlines(inlines);
                self.out.push_str("</p>\n");
            }
            Block::Heading { level, inlines } => {
                let l = level.clamp(&1, &6);
                match self.anchors.get(b) {
                    Some(id) => self.out.push_str(&format!("<h{l} id=\"{}\">", esc(id))),
                    None => self.out.push_str(&format!("<h{l}>")),
                }
                self.inlines(inlines);
                self.out.push_str(&format!("</h{l}>\n"));
            }
            Block::List {
                ordered,
                start,
                items,
                style,
            } => {
                use oxi_core::ir::NumberFormat;
                if *ordered {
                    let mut attrs = String::new();
                    if *start != 1 {
                        attrs.push_str(&format!(" start=\"{start}\""));
                    }
                    match style.format {
                        NumberFormat::Decimal => {}
                        NumberFormat::LowerRoman => attrs.push_str(" type=\"i\""),
                        NumberFormat::UpperRoman => attrs.push_str(" type=\"I\""),
                        NumberFormat::LowerLetter => attrs.push_str(" type=\"a\""),
                        NumberFormat::UpperLetter => attrs.push_str(" type=\"A\""),
                        NumberFormat::DecimalZero => {
                            attrs.push_str(" style=\"list-style-type: decimal-leading-zero\"");
                        }
                        NumberFormat::None => attrs.push_str(" style=\"list-style-type: none\""),
                    }
                    self.out.push_str(&format!("<ol{attrs}>\n"));
                } else {
                    match style.bullet.as_str() {
                        "\u{2022}" => self.out.push_str("<ul style=\"list-style-type: disc\">\n"),
                        "\u{25E6}" => self.out.push_str("<ul style=\"list-style-type: circle\">\n"),
                        "\u{25AA}" => self.out.push_str("<ul style=\"list-style-type: square\">\n"),
                        _ => self.out.push_str("<ul>\n"),
                    }
                }
                for item in items {
                    self.out.push_str("<li>");
                    self.blocks(item);
                    self.out.push_str("</li>\n");
                }
                self.out
                    .push_str(if *ordered { "</ol>\n" } else { "</ul>\n" });
            }
            Block::Table(t) => self.table(t),
            Block::Code { lang, text } => {
                match lang {
                    Some(l) => self
                        .out
                        .push_str(&format!("<pre><code class=\"language-{}\">", esc(l))),
                    None => self.out.push_str("<pre><code>"),
                }
                // A leading newline after <pre> is dropped by HTML parsers; keep it.
                if text.starts_with('\n') {
                    self.out.push('\n');
                }
                self.out.push_str(&esc(text));
                self.out.push_str("</code></pre>\n");
            }
            Block::Quote(inner) => {
                self.out.push_str("<blockquote>\n");
                self.blocks(inner);
                self.out.push_str("</blockquote>\n");
            }
            Block::Rule => {
                let hr = self.void("hr");
                self.out.push_str(&hr);
                self.out.push('\n');
            }
            Block::PageBreak => self.out.push_str(
                "<div class=\"page-break\" style=\"break-after: page; page-break-after: always\"></div>\n",
            ),
        }
    }

    fn table(&mut self, t: &DocTable) {
        self.out.push_str("<table>\n");
        if !t.widths.is_empty() {
            self.out.push_str("<colgroup>");
            for w in &t.widths {
                self.out
                    .push_str(&format!("<col style=\"width: {}pt\"", num(*w)));
                self.out.push_str(if self.opts.xhtml { "/>" } else { ">" });
            }
            self.out.push_str("</colgroup>\n");
        }
        let (head, body) = t.rows.split_at(t.header_rows.min(t.rows.len()));
        for (rows, tag, cell_tag) in [(head, "thead", "th"), (body, "tbody", "td")] {
            if rows.is_empty() {
                continue;
            }
            self.out.push_str(&format!("<{tag}>\n"));
            for row in rows {
                self.out.push_str("<tr>");
                for c in row {
                    let mut attrs = String::new();
                    if c.col_span > 1 {
                        attrs.push_str(&format!(" colspan=\"{}\"", c.col_span));
                    }
                    if c.row_span > 1 {
                        attrs.push_str(&format!(" rowspan=\"{}\"", c.row_span));
                    }
                    let mut css = String::new();
                    if let Some(f) = &c.fill {
                        css.push_str(&format!("background-color: #{}; ", util::color_hex(f)));
                    }
                    if c.align != Align::Left {
                        css.push_str(&format!("text-align: {}; ", align_css(c.align)));
                    }
                    if !css.is_empty() {
                        attrs.push_str(&format!(" style=\"{}\"", css.trim_end()));
                    }
                    self.out.push_str(&format!("<{cell_tag}{attrs}>"));
                    self.blocks(&c.blocks);
                    self.out.push_str(&format!("</{cell_tag}>"));
                }
                self.out.push_str("</tr>\n");
            }
            self.out.push_str(&format!("</{tag}>\n"));
        }
        self.out.push_str("</table>\n");
    }

    fn inlines(&mut self, list: &[Inline]) {
        for i in list {
            self.inline(i);
        }
    }

    fn inline(&mut self, i: &Inline) {
        match i {
            Inline::Text { text, style } => {
                let (open, close) = style_tags(style);
                self.out.push_str(&open);
                self.out.push_str(&esc(text));
                self.out.push_str(&close);
            }
            Inline::Link { url, inlines } => {
                self.out.push_str(&format!("<a href=\"{}\">", esc(url)));
                self.inlines(inlines);
                self.out.push_str("</a>");
            }
            Inline::Image {
                resource,
                alt,
                width,
                height,
            } => {
                let Some(res) = self.doc.resources.get(*resource) else {
                    return;
                };
                let name = self.names.get(*resource).cloned().unwrap_or_default();
                let src = if self.opts.inline_images {
                    format!(
                        "data:{};base64,{}",
                        res.mime,
                        util::base64_encode(&res.data)
                    )
                } else {
                    format!("{}{}", self.opts.image_prefix, name)
                };
                let mut css = String::new();
                if let Some(w) = width {
                    css.push_str(&format!("width: {}pt; ", num(*w)));
                }
                if let Some(h) = height {
                    css.push_str(&format!("height: {}pt; ", num(*h)));
                }
                self.out.push_str(&format!(
                    "<img src=\"{}\" alt=\"{}\" data-name=\"{}\"",
                    esc(&src),
                    esc(alt),
                    esc(&res.name)
                ));
                if !css.is_empty() {
                    self.out.push_str(&format!(" style=\"{}\"", css.trim_end()));
                }
                self.out.push_str(if self.opts.xhtml { "/>" } else { ">" });
            }
            Inline::Footnote(blocks) => {
                self.notes.push(blocks.clone());
                let n = self.notes.len();
                let epub = if self.opts.xhtml {
                    " epub:type=\"noteref\""
                } else {
                    ""
                };
                self.out.push_str(&format!(
                    "<sup><a class=\"footnote-ref\" href=\"#fn{n}\" id=\"fnref{n}\"{epub}>{n}</a></sup>"
                ));
            }
            Inline::LineBreak => {
                let br = self.void("br");
                self.out.push_str(&br);
            }
            Inline::Field(f) => {
                let (kind, shown) = match f {
                    Field::PageNumber => ("page-number", "#"),
                    Field::PageCount => ("page-count", "#"),
                };
                self.out.push_str(&format!(
                    "<span class=\"oxi-field\" data-field=\"{kind}\">{shown}</span>"
                ));
            }
        }
    }
}

fn align_css(a: Align) -> &'static str {
    match a {
        Align::Left => "left",
        Align::Center => "center",
        Align::Right => "right",
        Align::Justify => "justify",
    }
}

fn para_css(p: &ParaStyle) -> String {
    let mut css = Vec::new();
    if p.align != Align::Left {
        css.push(format!("text-align: {}", align_css(p.align)));
    }
    let len = |css: &mut Vec<String>, k: &str, v: f32| {
        if v != 0.0 {
            css.push(format!("{k}: {}pt", num(v)));
        }
    };
    len(&mut css, "margin-left", p.indent_left);
    len(&mut css, "margin-right", p.indent_right);
    len(&mut css, "text-indent", p.indent_first);
    len(&mut css, "margin-top", p.space_before);
    len(&mut css, "margin-bottom", p.space_after);
    if let Some(l) = p.line_height {
        css.push(format!("line-height: {}", num(l)));
    }
    if p.page_break_before {
        css.push("break-before: page".into());
    }
    if p.keep_with_next {
        css.push("break-after: avoid".into());
    }
    css.join("; ")
}

fn style_tags(s: &TextStyle) -> (String, String) {
    let mut open = String::new();
    let mut close = Vec::new();
    let mut css = Vec::new();
    if let Some(f) = &s.font {
        css.push(format!(
            "font-family: '{}'",
            f.replace(['\'', '"', ';'], "")
        ));
    }
    if let Some(sz) = s.size {
        css.push(format!("font-size: {}pt", num(sz)));
    }
    if let Some(c) = &s.color {
        let ink = util::darken_if_illegible(Some(c), s.highlight.as_ref()).unwrap_or(*c);
        css.push(format!("color: #{}", util::color_hex(&ink)));
    }
    if let Some(c) = &s.highlight {
        css.push(format!("background-color: #{}", util::color_hex(c)));
    }
    if s.small_caps {
        css.push("font-variant: small-caps".into());
    }
    if let Some(ls) = s.letter_spacing.filter(|v| v.is_finite()) {
        css.push(format!("letter-spacing: {}pt", num(ls)));
    }
    if !css.is_empty() {
        open.push_str(&format!("<span style=\"{}\">", esc(&css.join("; "))));
        close.push("</span>");
    }
    for (on, tag) in [
        (s.bold, "strong"),
        (s.italic, "em"),
        (s.underline, "u"),
        (s.strike, "s"),
        (s.superscript, "sup"),
        (s.subscript && !s.superscript, "sub"),
        (s.code, "code"),
    ] {
        if on {
            open.push_str(&format!("<{tag}>"));
            close.push(match tag {
                "strong" => "</strong>",
                "em" => "</em>",
                "u" => "</u>",
                "s" => "</s>",
                "sup" => "</sup>",
                "sub" => "</sub>",
                _ => "</code>",
            });
        }
    }
    close.reverse();
    (open, close.concat())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    #[test]
    fn tag_soup() {
        let html = "<p>One <b>two<p>three<ul><li>a<li>b</ul><table><tr><td>x<td>y</table>";
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        assert_eq!(d.plain_text(), "One two\nthree\na\nb\nx\ny\n");
    }

    #[test]
    fn remote_images_are_not_fetched() {
        let html =
            r#"<p><img src="http://example.com/x.png" alt="x">hi<script>alert(1)</script></p>"#;
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        assert!(d.resources.is_empty());
        // The alt text stands in for the image, as a browser shows it.
        assert_eq!(d.plain_text(), "xhi\n");
    }

    #[test]
    fn pages_are_flagged_for_browser_printing() {
        let d = decode(&ctx(), &Bytes::from("<p>x</p>")).unwrap();
        assert_eq!(d.flavor, Flavor::Web);
    }

    #[test]
    fn table_captions_print_above_the_table() {
        let html = "<table><caption>Prices</caption><tr><td>a</td></tr></table>";
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        let Block::Para { style, inlines } = &d.blocks[0] else {
            panic!("{:?}", d.blocks)
        };
        assert_eq!(style.align, Align::Center);
        assert!(style.keep_with_next);
        assert!(matches!(&inlines[0], Inline::Text { text, .. } if text == "Prices"));
        assert!(matches!(d.blocks[1], Block::Table(_)));
        assert_eq!(d.plain_text(), "Prices\na\n");
    }

    #[test]
    fn navigation_is_left_out_of_articles() {
        let article =
            "<nav><a href='/'>Home</a></nav><main><p>Body</p></main><footer><p>Foot</p></footer>";
        let d = decode(&ctx(), &Bytes::from(article)).unwrap();
        assert_eq!(d.plain_text(), "Body\nFoot\n");
        // A page that is only navigation keeps it.
        let d = decode(&ctx(), &Bytes::from("<nav><a href='/'>Home</a></nav>")).unwrap();
        assert_eq!(d.plain_text(), "Home\n");
    }

    #[test]
    fn row_header_cells_are_bold() {
        let html = "<table><thead><tr><th>Name</th><th>Qty</th></tr></thead><tbody><tr><th>Apples</th><td>3</td></tr></tbody></table>";
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        let Block::Table(t) = &d.blocks[0] else {
            panic!()
        };
        assert_eq!(t.header_rows, 1);
        let bold = |c: &Cell| {
            matches!(&c.blocks[0], Block::Para { inlines, .. }
                if matches!(&inlines[0], Inline::Text { style, .. } if style.bold))
        };
        // Header rows print bold through the renderer; the model stays plain.
        assert!(!bold(&t.rows[0][0]));
        assert!(bold(&t.rows[1][0]));
        assert!(!bold(&t.rows[1][1]));
    }

    #[test]
    fn details_and_definitions_print_open_and_indented() {
        let html = "<details><summary>More</summary><p>Inside</p></details><dl><dt>Term</dt><dd>Meaning</dd></dl>";
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        assert_eq!(d.plain_text(), "\u{25BC} More\nInside\nTerm\nMeaning\n");
        let dd = d.blocks.last().unwrap();
        assert!(matches!(dd, Block::Para { style, .. } if style.indent_left > 0.0));
    }

    #[test]
    fn hostile_tables_stay_bounded() {
        let wide = format!(
            "<table><tr>{}</tr></table>",
            "<td colspan=99999>x".repeat(10_000)
        );
        let d = decode(&ctx(), &Bytes::from(wide)).unwrap();
        let Block::Table(t) = &d.blocks[0] else {
            panic!()
        };
        assert_eq!(t.rows[0].len(), 10_000);
        assert!(t.rows[0].iter().all(|c| c.col_span <= 1000));
        let broken = "<table><caption><table><caption>x";
        assert!(decode(&ctx(), &Bytes::from(broken)).is_ok());
    }

    #[test]
    fn deep_nesting_is_rejected() {
        let html = "<div>".repeat(10_000);
        assert_eq!(
            decode(&ctx(), &Bytes::from(html)).unwrap_err().code,
            "E-LIMIT-DEPTH"
        );
    }

    #[test]
    fn repeated_selectors_do_not_multiply_rule_bodies() {
        // `p,p,...{color:red;...}`: 20k selectors on a 10k-declaration body
        // used 4+ GB and minutes. Bodies are now shared and capped.
        let html = format!(
            "<style>{}{{{}}}</style><body><p>x</p><p class=a>y</p></body>",
            vec!["p"; 20_000].join(","),
            "color:red;".repeat(10_000)
        );
        let start = std::time::Instant::now();
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        assert!(start.elapsed() < std::time::Duration::from_secs(10));
        assert_eq!(d.plain_text(), "x\ny\n");
    }

    #[test]
    fn shared_rule_bodies_still_style_text() {
        let html = "<style>h9, .big, p { font-weight: bold }</style><p>t</p>";
        let mut acc = SheetAcc::default();
        parse_sheet_into("h9, .big, p { font-weight: bold }", &mut acc);
        assert_eq!(acc.rules.len(), 3);
        assert_eq!(acc.bodies, 1);
        assert!(decode(&ctx(), &Bytes::from(html)).is_ok());
    }

    #[test]
    fn many_script_blocks_parse_in_linear_time() {
        // Each <script> used to lowercase the rest of the document; 40k
        // blocks in ~2 MB took minutes. Now it is one pass.
        let mut html = String::from("<html><body>");
        for i in 0..40_000 {
            html.push_str("<SCRIPT>var x = 1;</Script><p>t</p>");
            if i % 1000 == 0 {
                html.push_str("<style>p { color: red }</STYLE>");
            }
        }
        html.push_str("<p>end</p></body></html>");
        let start = std::time::Instant::now();
        let root = parse_html(&ctx(), &html).unwrap();
        assert!(start.elapsed() < std::time::Duration::from_secs(20));
        assert!(!root.children.is_empty());
        assert_eq!(find_ci("abc</ScRiPt>", "</script"), Some(3));
        assert_eq!(find_ci("é</STYLE", "</style"), Some(2));
        assert_eq!(find_ci("abc", "</style"), None);
    }

    #[test]
    fn entities() {
        assert_eq!(
            decode_entities("a &amp; b &#x41;&#66; &nbsp;&bogus; &"),
            "a & b AB \u{a0}&bogus; &"
        );
    }

    #[test]
    fn stylesheet_merges_with_inline_style() {
        let html = r#"<html><head><style>
            p.note { color: #ffffff; background-color: #1a1a2e; font-weight: bold; text-align: center; }
            #two { font-style: italic; font-size: 14pt; }
            li { margin-bottom: 10pt; }
        </style></head><body>
            <p class="note" style="font-size: 18pt">Night</p>
            <p id="two">Leaned</p>
            <ul><li>One</li><li>Two</li></ul>
        </body></html>"#;
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        let Block::Para { style, inlines } = &d.blocks[0] else {
            panic!("{:?}", d.blocks);
        };
        assert_eq!(style.align, Align::Center);
        let Inline::Text { text, style: ts } = &inlines[0] else {
            panic!("{inlines:?}");
        };
        assert_eq!(text.trim(), "Night");
        assert!(ts.bold);
        assert_eq!(ts.size, Some(18.0));
        assert_eq!(ts.color, Some(Color::WHITE));
        assert_eq!(ts.highlight, Some(Color::rgba8(0x1A, 0x1A, 0x2E, 255)));
        let Block::Para { inlines, .. } = &d.blocks[1] else {
            panic!("{:?}", d.blocks);
        };
        let Inline::Text { style: ts, .. } = &inlines[0] else {
            panic!("{inlines:?}");
        };
        assert!(ts.italic);
        assert_eq!(ts.size, Some(14.0));
        let Block::List { items, .. } = &d.blocks[2] else {
            panic!("{:?}", d.blocks);
        };
        let Block::Para { style, .. } = &items[0][0] else {
            panic!("{:?}", items[0]);
        };
        assert!(style.space_after >= 9.0, "{}", style.space_after);
    }
    #[test]
    fn large_stylesheet_on_many_elements_is_indexed() {
        // Saved web pages carry thousands of rules and tens of thousands of
        // elements; checking every rule against every element took minutes.
        let mut html = String::from("<html><head><style>");
        for i in 0..4000 {
            html.push_str(&format!(
                ".c{i} {{ color: #00ff00 }} #i{i} {{ font-size: 9pt }}\n"
            ));
        }
        html.push_str("P.Hit { font-weight: bold } p { font-style: italic }</style></head><body>");
        for i in 0..15_000 {
            html.push_str(&format!("<p class=\"x{i} c3\">t</p>"));
        }
        html.push_str("<p class=\"hit\" id=\"I7\">last</p></body></html>");
        let start = std::time::Instant::now();
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        assert!(start.elapsed() < std::time::Duration::from_secs(30));
        assert_eq!(d.blocks.len(), 15_001);
        let style_of = |b: &Block| {
            let Block::Para { inlines, .. } = b else {
                panic!("{b:?}");
            };
            let Inline::Text { style, .. } = &inlines[0] else {
                panic!("{inlines:?}");
            };
            style.clone()
        };
        let first = style_of(&d.blocks[0]);
        assert_eq!(first.color, Some(Color::rgba8(0, 255, 0, 255)));
        assert!(first.italic && !first.bold);
        // Tag.class and id rules match case-insensitively, as before.
        let last = style_of(&d.blocks[15_000]);
        assert!(last.bold && last.italic);
        assert_eq!(last.size, Some(9.0));
    }

    fn fill_of(inlines: &[Inline]) -> Option<Color> {
        util::shared_highlight(inlines)
    }

    fn ink_of(inlines: &[Inline]) -> Option<Color> {
        inlines.iter().find_map(|i| match i {
            Inline::Text { style, .. } => style.color,
            _ => None,
        })
    }

    #[test]
    fn container_css_cascades_into_child_blocks() {
        let html = r#"<html><head><style>
            body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #ffffff; }
            .hdr { background-color: #1c1f24; color: #ffffff; padding: 14px; text-align: center; }
            .note { background: #fff4d6; color: #5a4500; margin-top: 12pt; margin-bottom: 9pt; }
        </style></head><body>
            <div class="hdr"><h1>Banner</h1><p>Subtitle</p></div>
            <div style="background-color:#1c1f24; color:#f27842; font-family: Georgia"><h2>Orange</h2></div>
            <div class="note"><p>Note</p></div>
            <section style="color: #224488"><h3 style="color: #aa0000">Own</h3><ul><li>Item</li></ul>Loose</section>
            <p>One</p><p>Two</p>
        </body></html>"#;
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        let dark = Color::rgba8(0x1C, 0x1F, 0x24, 255);
        let b = &d.blocks;
        let Block::Heading { inlines, .. } = &b[0] else {
            panic!("{b:?}")
        };
        assert_eq!(fill_of(inlines), Some(dark));
        assert_eq!(ink_of(inlines), Some(Color::WHITE));
        let Block::Para { style, inlines } = &b[1] else {
            panic!("{b:?}")
        };
        assert_eq!(fill_of(inlines), Some(dark));
        assert_eq!(ink_of(inlines), Some(Color::WHITE));
        assert_eq!(style.align, Align::Center);
        // The fill draws the padding as its inset, so it is not spacing.
        assert_eq!(style.space_after, 0.0);
        let Block::Heading { inlines, .. } = &b[2] else {
            panic!("{b:?}")
        };
        assert_eq!(fill_of(inlines), Some(dark));
        assert_eq!(ink_of(inlines), Some(Color::rgba8(0xF2, 0x78, 0x42, 255)));
        let Inline::Text { style: ts, .. } = &inlines[0] else {
            panic!("{inlines:?}")
        };
        assert_eq!(ts.font.as_deref(), Some("Georgia"));
        let Block::Para { style, inlines } = &b[3] else {
            panic!("{b:?}")
        };
        assert_eq!(fill_of(inlines), Some(Color::rgba8(0xFF, 0xF4, 0xD6, 255)));
        assert_eq!(style.space_before, 12.0);
        assert_eq!(style.space_after, 9.0);
        // A child's own colour wins over the container's.
        let Block::Heading { inlines, .. } = &b[4] else {
            panic!("{b:?}")
        };
        assert_eq!(ink_of(inlines), Some(Color::rgba8(0xAA, 0, 0, 255)));
        let Block::List { items, .. } = &b[5] else {
            panic!("{b:?}")
        };
        let Block::Para { inlines, .. } = &items[0][0] else {
            panic!("{items:?}")
        };
        assert_eq!(ink_of(inlines), Some(Color::rgba8(0x22, 0x44, 0x88, 255)));
        let Block::Para { inlines, .. } = &b[6] else {
            panic!("{b:?}")
        };
        assert_eq!(ink_of(inlines), Some(Color::rgba8(0x22, 0x44, 0x88, 255)));
        // White page background and system font aliases are not carried down.
        let Block::Para { inlines, .. } = &b[7] else {
            panic!("{b:?}")
        };
        assert_eq!(fill_of(inlines), None);
        let Inline::Text { style: ts, .. } = &inlines[0] else {
            panic!("{inlines:?}")
        };
        assert_eq!(ts.font, None);
        assert_eq!(b.len(), 9, "{b:?}");
    }

    #[test]
    fn hostile_container_css_is_harmless() {
        let html = r#"<div style="background: url(x) ; color: ; padding: -5px NaNpx 1e30px; margin: auto; text-align: \"><h1 style="font-family: ,,,">X</h1><p style="padding-top: 1e39pt">Y</p></div>"#;
        let d = decode(&ctx(), &Bytes::from(html)).unwrap();
        assert_eq!(d.plain_text(), "X\nY\n");
        for b in &d.blocks {
            if let Block::Para { style, .. } = b {
                assert!(!style.space_before.is_nan() && style.space_before >= 0.0);
                assert!(!style.space_after.is_nan() && style.space_after >= 0.0);
            }
        }
        assert_eq!(
            css_font_family("-apple-system, system-ui, 'Inter', sans-serif").as_deref(),
            Some("Inter")
        );
        assert_eq!(css_font_family("sans-serif"), None);
        assert_eq!(css_font_family(""), None);
    }
}
