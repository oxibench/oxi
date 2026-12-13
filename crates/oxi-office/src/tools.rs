//! User tools of the office family.
//!
//! * `office.extract-text`: a document to plain text.
//! * `office.extract-images`: every embedded image, one output per image.
//! * `office.find-replace`: text or regex replacement across runs, keeping formatting.
//! * `office.merge`: several documents into one.
//! * `office.compare`: a structured diff of two documents (`Role::Inspect`).
//! * `office.compare-markup`: the same comparison as a marked-up document.
//! * `office.template-fill`: fill `{{placeholders}}` and repeat table rows from JSON.
//! * `office.stats`: words, characters, paragraphs and recorded pages.
//!
//! # Template design (`office.template-fill`)
//!
//! Inputs: the template (any format with a `Doc` decoder) and, optionally, a
//! second input holding JSON. The JSON may instead be given with the `data`
//! option; giving both is a usage error.
//!
//! * `{{name}}` is replaced by `data.name`. Dotted paths reach into objects and
//!   arrays: `{{customer.address.city}}`, `{{items.0.sku}}`. Spaces inside the
//!   braces are ignored. Placeholders may be split across formatting runs; the
//!   replacement takes the formatting of the run where `{{` starts.
//! * Strings are inserted as is, numbers and booleans as JSON text, `null` as
//!   nothing, objects and arrays as compact JSON.
//! * A table row whose placeholders start with the name of a top-level array,
//!   such as `{{items.sku}}`, is repeated once per element of that array, with
//!   `items.sku` read from the current element. `{{items.#}}` is the 1-based
//!   row number. An empty array removes the row.
//! * Unknown placeholders follow `missing`: `keep` (default) leaves them,
//!   `empty` removes them, `error` fails with `E-OFFICE-TEMPLATE-MISSING`.

use crate::util;
use oxi_core::format::{FormatId, TXT};
use oxi_core::ir::{Block, Color, Data, Doc, Inline, ParaStyle, TextStyle};
use oxi_core::{
    Blob, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, Registry, Result, Role, Signature,
    Tool, ToolOptions, Value,
};
use regex::{Captures, Regex, RegexBuilder};
use serde_json::{Value as Json, json};
use similar::{Algorithm, DiffTag, capture_diff_slices};

/// Register every office user tool.
pub fn register(reg: &mut Registry) {
    reg.add(ExtractText);
    reg.add(ExtractImages);
    reg.add(FindReplace);
    reg.add(Merge);
    reg.add(Compare);
    reg.add(CompareMarkup);
    reg.add(TemplateFill);
    reg.add(Stats);
}

// ---------------------------------------------------------------- extract-text

struct ExtractText;

impl Tool for ExtractText {
    fn id(&self) -> &'static str {
        "office.extract-text"
    }
    fn summary(&self) -> &'static str {
        "Extract the text of a document, with footnotes listed at the end"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Doc), Kind::Format(TXT), Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        for v in inputs {
            ctx.check_cancelled()?;
            let doc = v.as_doc()?;
            let bytes = crate::txt::encode(ctx, doc)?;
            out.push(Value::Bytes(Blob::new(bytes, TXT)));
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- extract-images

struct ExtractImages;

impl Tool for ExtractImages {
    fn id(&self) -> &'static str {
        "office.extract-images"
    }
    fn summary(&self) -> &'static str {
        "Save every image embedded in a document, one file per image"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Doc), Kind::Any, Role::Transform).many_out()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        for v in inputs {
            let doc = v.as_doc()?;
            let names = crate::docx::write::unique_names(&doc.resources);
            let total = doc.resources.len() as u64;
            for (i, (r, name)) in doc.resources.iter().zip(names).enumerate() {
                ctx.check_cancelled()?;
                let blob = match FormatId::from_extension(util::ext_for(&r.mime)) {
                    Some(f) => Blob::new(r.data.clone(), f),
                    None => Blob::unknown(r.data.clone()),
                };
                out.push(Value::Bytes(blob.named(name)));
                ctx.progress(i as u64 + 1, total, "file");
            }
        }
        if out.is_empty() {
            ctx.warn("W-OFFICE-NO-IMAGES", "the document has no embedded images");
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- find-replace

#[derive(ToolOptions, Debug)]
struct FindReplaceOpts {
    /// Text (or pattern, with --regex) to find
    #[opt(required, positional)]
    find: String,
    /// Replacement text; with --regex, $1 or ${name} insert capture groups
    #[opt(default = "")]
    replace: String,
    /// Treat `find` as a regular expression
    regex: bool,
    /// Match regardless of letter case
    ignore_case: bool,
    /// Match whole words only
    whole_word: bool,
}

struct FindReplace;

fn build_regex(pattern: &str, ignore_case: bool) -> Result<Regex> {
    RegexBuilder::new(pattern)
        .case_insensitive(ignore_case)
        .size_limit(1 << 22)
        .dfa_size_limit(1 << 22)
        .build()
        .map_err(|e| OxiError::usage("E-OFFICE-REGEX", format!("invalid regular expression: {e}")))
}

impl Tool for FindReplace {
    fn id(&self) -> &'static str {
        "office.find-replace"
    }
    fn summary(&self) -> &'static str {
        "Find and replace text across formatting runs, keeping formatting"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Doc))
    }
    fn options(&self) -> &'static OptionSchema {
        FindReplaceOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = FindReplaceOpts::from_options(opts)?;
        if o.find.is_empty() {
            return Err(OxiError::usage(
                "E-OFFICE-FIND-EMPTY",
                "the text to find is empty",
            ));
        }
        let mut pattern = if o.regex {
            o.find.clone()
        } else {
            regex::escape(&o.find)
        };
        if o.whole_word {
            pattern = format!(r"\b(?:{pattern})\b");
        }
        let re = build_regex(&pattern, o.ignore_case)?;
        let mut out = Vec::new();
        for v in inputs {
            ctx.check_cancelled()?;
            let mut doc = v.into_doc()?;
            let mut count = 0usize;
            let mut f = |caps: &Captures| -> Option<String> {
                if o.regex {
                    let mut dst = String::new();
                    caps.expand(&o.replace, &mut dst);
                    Some(dst)
                } else {
                    Some(o.replace.clone())
                }
            };
            replace_doc(&mut doc, &re, &mut f, &mut count);
            if count == 0 {
                ctx.warn("W-OFFICE-NO-MATCH", format!("`{}` was not found", o.find));
            }
            out.push(Value::from(doc));
        }
        Ok(out)
    }
}

type Replacer<'a> = dyn FnMut(&Captures) -> Option<String> + 'a;

fn replace_doc(doc: &mut Doc, re: &Regex, f: &mut Replacer, count: &mut usize) {
    replace_blocks(&mut doc.blocks, re, f, count);
    replace_blocks(&mut doc.header, re, f, count);
    replace_blocks(&mut doc.footer, re, f, count);
}

fn replace_blocks(blocks: &mut [Block], re: &Regex, f: &mut Replacer, count: &mut usize) {
    for b in blocks {
        match b {
            Block::Para { inlines, .. } | Block::Heading { inlines, .. } => {
                replace_inlines(inlines, re, f, count)
            }
            Block::List { items, .. } => {
                for item in items {
                    replace_blocks(item, re, f, count);
                }
            }
            Block::Table(t) => {
                for row in &mut t.rows {
                    for cell in row {
                        replace_blocks(&mut cell.blocks, re, f, count);
                    }
                }
            }
            Block::Quote(inner) => replace_blocks(inner, re, f, count),
            Block::Code { text, .. } => {
                let mut list = vec![Inline::Text {
                    text: std::mem::take(text),
                    style: TextStyle::default(),
                }];
                replace_inlines(&mut list, re, f, count);
                *text = util::inline_text(&list);
            }
            Block::Rule | Block::PageBreak => {}
        }
    }
}

/// Replace matches in a list of inlines. Matches may span consecutive text
/// runs; the replacement goes into the run where the match starts.
fn replace_inlines(list: &mut Vec<Inline>, re: &Regex, f: &mut Replacer, count: &mut usize) {
    for i in list.iter_mut() {
        match i {
            Inline::Link { inlines, .. } => replace_inlines(inlines, re, f, count),
            Inline::Footnote(blocks) => replace_blocks(blocks, re, f, count),
            _ => {}
        }
    }
    let mut i = 0;
    while i < list.len() {
        let start = i;
        while list
            .get(i)
            .is_some_and(|x| matches!(x, Inline::Text { .. }))
        {
            i += 1;
        }
        if i > start {
            if let Some(run) = list.get_mut(start..i) {
                replace_run(run, re, f, count);
            }
        } else {
            i += 1;
        }
    }
    list.retain(|x| !matches!(x, Inline::Text { text, .. } if text.is_empty()));
}

fn replace_run(run: &mut [Inline], re: &Regex, f: &mut Replacer, count: &mut usize) {
    let mut joined = String::new();
    let mut bounds = Vec::with_capacity(run.len());
    for i in run.iter() {
        if let Inline::Text { text, .. } = i {
            let a = joined.len();
            joined.push_str(text);
            bounds.push((a, joined.len()));
        }
    }
    let mut matches: Vec<(usize, usize, String)> = Vec::new();
    for caps in re.captures_iter(&joined) {
        let Some(m) = caps.get(0) else {
            continue;
        };
        if m.is_empty() {
            continue;
        }
        if let Some(r) = f(&caps) {
            matches.push((m.start(), m.end(), r));
        }
    }
    if matches.is_empty() {
        return;
    }
    *count += matches.len();
    let mut texts = Vec::with_capacity(bounds.len());
    for &(a, b) in &bounds {
        let mut out = String::new();
        let mut pos = a;
        for (ms, me, r) in &matches {
            if *me <= a || *ms >= b {
                continue;
            }
            if *ms >= a {
                out.push_str(joined.get(pos..*ms).unwrap_or_default());
                out.push_str(r);
            }
            pos = pos.max((*me).min(b));
        }
        if pos < b {
            out.push_str(joined.get(pos..b).unwrap_or_default());
        }
        texts.push(out);
    }
    let mut texts = texts.into_iter();
    for i in run.iter_mut() {
        if let Inline::Text { text, .. } = i
            && let Some(t) = texts.next()
        {
            *text = t;
        }
    }
}

// ---------------------------------------------------------------- merge

#[derive(ToolOptions, Debug)]
struct MergeOpts {
    /// What goes between documents
    #[opt(default = "page-break", choices = ["page-break", "rule", "none"])]
    separator: String,
}

struct Merge;

impl Tool for Merge {
    fn id(&self) -> &'static str {
        "office.merge"
    }
    fn summary(&self) -> &'static str {
        "Join documents into one; page setup, header and footer come from the first"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Ir(IrKind::Doc)).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        MergeOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = MergeOpts::from_options(opts)?;
        if inputs.is_empty() {
            return Err(OxiError::usage(
                "E-OFFICE-MERGE-EMPTY",
                "no documents to merge",
            ));
        }
        let total = inputs.len() as u64;
        let mut merged: Option<Doc> = None;
        for (n, v) in inputs.into_iter().enumerate() {
            ctx.check_cancelled()?;
            let mut doc = v.into_doc()?;
            match merged.as_mut() {
                None => merged = Some(doc),
                Some(m) => {
                    let offset = m.resources.len();
                    util::walk_images_mut(&mut doc.blocks, &mut |i| *i += offset);
                    m.resources.append(&mut doc.resources);
                    match o.separator.as_str() {
                        "page-break" => m.blocks.push(Block::PageBreak),
                        "rule" => m.blocks.push(Block::Rule),
                        _ => {}
                    }
                    m.blocks.append(&mut doc.blocks);
                }
            }
            ctx.progress(n as u64 + 1, total, "file");
        }
        let doc = merged.ok_or_else(|| OxiError::internal("merge produced no document"))?;
        Ok(vec![Value::from(doc)])
    }
}

// ---------------------------------------------------------------- compare

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Unit {
    kind: &'static str,
    level: u8,
    text: String,
}

fn units(doc: &Doc) -> Vec<Unit> {
    let mut out = Vec::new();
    fn go(out: &mut Vec<Unit>, blocks: &[Block], ctx: &'static str) {
        for b in blocks {
            match b {
                Block::Para { inlines, .. } => {
                    out.push(Unit {
                        kind: ctx,
                        level: 0,
                        text: util::inline_text(inlines),
                    });
                    notes(out, inlines);
                }
                Block::Heading { level, inlines } => {
                    out.push(Unit {
                        kind: "heading",
                        level: *level,
                        text: util::inline_text(inlines),
                    });
                    notes(out, inlines);
                }
                Block::List { items, .. } => {
                    for item in items {
                        go(out, item, "list-item");
                    }
                }
                Block::Table(t) => {
                    for row in &t.rows {
                        for cell in row {
                            go(out, &cell.blocks, "table-cell");
                        }
                    }
                }
                Block::Quote(inner) => go(out, inner, "quote"),
                Block::Code { text, .. } => out.push(Unit {
                    kind: "code",
                    level: 0,
                    text: text.clone(),
                }),
                Block::Rule => out.push(Unit {
                    kind: "rule",
                    level: 0,
                    text: String::new(),
                }),
                Block::PageBreak => out.push(Unit {
                    kind: "page-break",
                    level: 0,
                    text: String::new(),
                }),
            }
        }
    }
    fn notes(out: &mut Vec<Unit>, inlines: &[Inline]) {
        for i in inlines {
            match i {
                Inline::Footnote(blocks) => go(out, blocks, "footnote"),
                Inline::Link { inlines, .. } => notes(out, inlines),
                _ => {}
            }
        }
    }
    go(&mut out, &doc.blocks, "paragraph");
    go(&mut out, &doc.header, "header");
    go(&mut out, &doc.footer, "footer");
    out
}

/// Split text into words and the whitespace between them.
fn tokens(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut prev_space: Option<bool> = None;
    for (i, c) in s.char_indices() {
        let sp = c.is_whitespace();
        if prev_space.is_some_and(|p| p != sp) {
            out.push(s.get(start..i).unwrap_or_default());
            start = i;
        }
        prev_space = Some(sp);
    }
    if start < s.len() {
        out.push(s.get(start..).unwrap_or_default());
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
enum Change {
    Equal(usize, usize),
    Delete(usize),
    Insert(usize),
    Changed(usize, usize),
}

fn diff_units(ctx: &Ctx, old: &[Unit], new: &[Unit]) -> Result<Vec<Change>> {
    let ops = capture_diff_slices(Algorithm::Myers, old, new);
    let mut out = Vec::new();
    for op in ops {
        ctx.check_cancelled()?;
        let (tag, o, n) = op.as_tag_tuple();
        match tag {
            DiffTag::Equal => out.extend(o.zip(n).map(|(a, b)| Change::Equal(a, b))),
            DiffTag::Delete => out.extend(o.map(Change::Delete)),
            DiffTag::Insert => out.extend(n.map(Change::Insert)),
            DiffTag::Replace => {
                let (o, n): (Vec<usize>, Vec<usize>) = (o.collect(), n.collect());
                let paired = o.len().min(n.len());
                for (a, b) in o.iter().zip(&n) {
                    let same_kind = old.get(*a).map(|u| u.kind) == new.get(*b).map(|u| u.kind);
                    if same_kind {
                        out.push(Change::Changed(*a, *b));
                    } else {
                        out.push(Change::Delete(*a));
                        out.push(Change::Insert(*b));
                    }
                }
                out.extend(o.iter().skip(paired).map(|a| Change::Delete(*a)));
                out.extend(n.iter().skip(paired).map(|b| Change::Insert(*b)));
            }
        }
    }
    Ok(out)
}

fn word_diff<'a>(old: &'a str, new: &'a str) -> Vec<(&'static str, String)> {
    let (a, b) = (tokens(old), tokens(new));
    let mut out: Vec<(&'static str, String)> = Vec::new();
    let mut push = |op: &'static str, s: &str| match out.last_mut() {
        Some((o, t)) if *o == op => t.push_str(s),
        _ => out.push((op, s.to_string())),
    };
    for op in capture_diff_slices(Algorithm::Myers, &a, &b) {
        let (tag, o, n) = op.as_tag_tuple();
        let old_s: String = a.get(o).unwrap_or_default().concat();
        let new_s: String = b.get(n).unwrap_or_default().concat();
        match tag {
            DiffTag::Equal => push("equal", &old_s),
            DiffTag::Delete => push("delete", &old_s),
            DiffTag::Insert => push("insert", &new_s),
            DiffTag::Replace => {
                push("delete", &old_s);
                push("insert", &new_s);
            }
        }
    }
    out
}

fn compare_inputs(ctx: &Ctx, inputs: Vec<Value>) -> Result<(Doc, Doc)> {
    if inputs.len() != 2 {
        return Err(OxiError::usage(
            "E-OFFICE-COMPARE-INPUTS",
            format!("compare needs exactly two documents, got {}", inputs.len()),
        )
        .with_hint("give the original first and the revised version second"));
    }
    let mut it = inputs.into_iter();
    let old = it.next().map(Value::into_doc).transpose()?;
    let new = it.next().map(Value::into_doc).transpose()?;
    ctx.check_cancelled()?;
    match (old, new) {
        (Some(a), Some(b)) => Ok((a, b)),
        _ => Err(OxiError::internal("compare lost an input")),
    }
}

struct Compare;

impl Tool for Compare {
    fn id(&self) -> &'static str {
        "office.compare"
    }
    fn summary(&self) -> &'static str {
        "Compare two documents paragraph by paragraph and word by word"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Doc), Kind::Ir(IrKind::Data), Role::Inspect).many_in()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let (a, b) = compare_inputs(ctx, inputs)?;
        let (ua, ub) = (units(&a), units(&b));
        let changes = diff_units(ctx, &ua, &ub)?;
        let unit_json = |u: &Unit| {
            let mut j = json!({"kind": u.kind, "text": u.text});
            if u.kind == "heading"
                && let Some(o) = j.as_object_mut()
            {
                o.insert("level".into(), json!(u.level));
            }
            j
        };
        let (mut ins, mut del, mut chg, mut eq) = (0, 0, 0, 0);
        let mut list = Vec::new();
        for c in &changes {
            match c {
                Change::Equal(..) => eq += 1,
                Change::Delete(i) => {
                    del += 1;
                    if let Some(u) = ua.get(*i) {
                        let mut j = unit_json(u);
                        if let Some(o) = j.as_object_mut() {
                            o.insert("op".into(), json!("delete"));
                            o.insert("old_index".into(), json!(i));
                        }
                        list.push(j);
                    }
                }
                Change::Insert(i) => {
                    ins += 1;
                    if let Some(u) = ub.get(*i) {
                        let mut j = unit_json(u);
                        if let Some(o) = j.as_object_mut() {
                            o.insert("op".into(), json!("insert"));
                            o.insert("new_index".into(), json!(i));
                        }
                        list.push(j);
                    }
                }
                Change::Changed(i, k) => {
                    chg += 1;
                    if let (Some(x), Some(y)) = (ua.get(*i), ub.get(*k)) {
                        let words: Vec<Json> = word_diff(&x.text, &y.text)
                            .into_iter()
                            .map(|(op, t)| json!({"op": op, "text": t}))
                            .collect();
                        list.push(json!({
                            "op": "change",
                            "kind": y.kind,
                            "old_index": i,
                            "new_index": k,
                            "old": x.text,
                            "new": y.text,
                            "words": words,
                        }));
                    }
                }
            }
        }
        let report = json!({
            "identical": list.is_empty() && a.meta == b.meta,
            "summary": {
                "old_units": ua.len(),
                "new_units": ub.len(),
                "unchanged": eq,
                "inserted": ins,
                "deleted": del,
                "changed": chg,
                "images_old": a.resources.len(),
                "images_new": b.resources.len(),
                "metadata_changed": a.meta != b.meta,
            },
            "changes": list,
        });
        Ok(vec![Value::from(Data::from(report))])
    }
}

struct CompareMarkup;

fn styled(text: &str, kind: &str) -> Inline {
    let mut style = TextStyle::default();
    match kind {
        "delete" => {
            style.strike = true;
            style.color = Some(Color::rgba8(0xC0, 0x00, 0x00, 255));
        }
        "insert" => {
            style.underline = true;
            style.color = Some(Color::rgba8(0x00, 0x4A, 0xC0, 255));
        }
        _ => {}
    }
    Inline::Text {
        text: text.to_string(),
        style,
    }
}

fn markup_block(u: &Unit, inlines: Vec<Inline>) -> Block {
    match u.kind {
        "heading" => Block::Heading {
            level: u.level.clamp(1, 6),
            inlines,
        },
        "rule" => Block::Rule,
        "page-break" => Block::PageBreak,
        _ => Block::Para {
            style: ParaStyle::default(),
            inlines,
        },
    }
}

impl Tool for CompareMarkup {
    fn id(&self) -> &'static str {
        "office.compare-markup"
    }
    fn summary(&self) -> &'static str {
        "Compare two documents and mark the changes: deletions struck in red, insertions underlined in blue"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Doc),
            Kind::Ir(IrKind::Doc),
            Role::Transform,
        )
        .many_in()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let (a, b) = compare_inputs(ctx, inputs)?;
        let (ua, ub) = (units(&a), units(&b));
        let changes = diff_units(ctx, &ua, &ub)?;
        let mut blocks = Vec::new();
        for c in changes {
            let (u, inlines) = match c {
                Change::Equal(_, k) => match ub.get(k) {
                    Some(u) => (u, vec![styled(&u.text, "equal")]),
                    None => continue,
                },
                Change::Delete(i) => match ua.get(i) {
                    Some(u) => (u, vec![styled(&u.text, "delete")]),
                    None => continue,
                },
                Change::Insert(k) => match ub.get(k) {
                    Some(u) => (u, vec![styled(&u.text, "insert")]),
                    None => continue,
                },
                Change::Changed(i, k) => match (ua.get(i), ub.get(k)) {
                    (Some(x), Some(y)) => (
                        y,
                        word_diff(&x.text, &y.text)
                            .into_iter()
                            .map(|(op, t)| styled(&t, op))
                            .collect(),
                    ),
                    _ => continue,
                },
            };
            let mut inlines = inlines;
            util::normalize_inlines(&mut inlines);
            blocks.push(markup_block(u, inlines));
        }
        let doc = Doc {
            meta: b.meta.clone(),
            page: b.page,
            blocks,
            ..Doc::default()
        };
        Ok(vec![Value::from(doc)])
    }
}

// ---------------------------------------------------------------- template-fill

#[derive(ToolOptions, Debug)]
struct TemplateOpts {
    /// JSON data for the placeholders (or give it as a second input)
    data: Option<String>,
    /// What to do with placeholders that have no value
    #[opt(default = "keep", choices = ["keep", "empty", "error"])]
    missing: String,
}

struct TemplateFill;

fn lookup<'a>(data: &'a Json, path: &str) -> Option<&'a Json> {
    let mut cur = data;
    for seg in path.split('.').map(str::trim) {
        cur = match cur {
            Json::Object(m) => m.get(seg)?,
            Json::Array(a) => a.get(seg.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(cur)
}

fn json_text(v: &Json) -> String {
    match v {
        Json::String(s) => s.clone(),
        Json::Null => String::new(),
        other => other.to_string(),
    }
}

fn placeholder_re() -> Result<Regex> {
    build_regex(r"\{\{\s*([^{}]+?)\s*\}\}", false)
}

/// Placeholder names used in a list of blocks.
fn names_in(blocks: &[Block], re: &Regex) -> Vec<String> {
    let mut names = Vec::new();
    let mut probe = blocks.to_vec();
    let mut count = 0;
    let mut f = |c: &Captures| -> Option<String> {
        if let Some(m) = c.get(1) {
            names.push(m.as_str().to_string());
        }
        None
    };
    replace_blocks(&mut probe, re, &mut f, &mut count);
    names
}

struct Filler<'a> {
    data: &'a Json,
    policy: &'a str,
    missing: Vec<String>,
}

impl Filler<'_> {
    fn resolve(&mut self, name: &str, bound: Option<(&str, &Json, usize)>) -> Option<String> {
        if let Some((prefix, elem, index)) = bound
            && let Some(rest) = name.strip_prefix(prefix).and_then(|r| r.strip_prefix('.'))
        {
            if rest == "#" {
                return Some((index + 1).to_string());
            }
            if let Some(v) = lookup(elem, rest) {
                return Some(json_text(v));
            }
        }
        if let Some(v) = lookup(self.data, name) {
            return Some(json_text(v));
        }
        if bound.is_some() {
            // Leave it for the document-wide pass, which applies the policy.
            return None;
        }
        self.missing.push(name.to_string());
        match self.policy {
            "empty" => Some(String::new()),
            _ => None,
        }
    }

    fn fill_blocks(&mut self, blocks: &mut [Block], re: &Regex) {
        // Repeat table rows first, at any depth.
        for b in blocks.iter_mut() {
            match b {
                Block::Table(t) => {
                    let mut rows = Vec::with_capacity(t.rows.len());
                    let header = t.header_rows;
                    let mut new_header = header;
                    for (r, row) in std::mem::take(&mut t.rows).into_iter().enumerate() {
                        let cell_blocks: Vec<Block> =
                            row.iter().flat_map(|c| c.blocks.clone()).collect();
                        let array = names_in(&cell_blocks, re).into_iter().find_map(|n| {
                            let first = n.split('.').next()?.trim().to_string();
                            n.contains('.')
                                .then(|| self.data.get(&first))
                                .flatten()
                                .and_then(Json::as_array)
                                .map(|a| (first, a.clone()))
                        });
                        let spans = row.iter().any(|c| c.row_span > 1);
                        match array {
                            Some((prefix, elems)) if !spans => {
                                if r < header {
                                    new_header = (new_header + elems.len()).saturating_sub(1);
                                }
                                for (k, elem) in elems.iter().enumerate() {
                                    let mut copy = row.clone();
                                    for cell in &mut copy {
                                        let mut count = 0;
                                        let mut f = |c: &Captures| -> Option<String> {
                                            let name = c.get(1)?.as_str();
                                            self.resolve(name, Some((&prefix, elem, k)))
                                        };
                                        replace_blocks(&mut cell.blocks, re, &mut f, &mut count);
                                    }
                                    rows.push(copy);
                                }
                            }
                            _ => {
                                let mut row = row;
                                for cell in &mut row {
                                    self.fill_blocks(&mut cell.blocks, re);
                                }
                                rows.push(row);
                            }
                        }
                    }
                    t.rows = rows;
                    t.header_rows = new_header.min(t.rows.len());
                }
                Block::List { items, .. } => {
                    for item in items {
                        self.fill_blocks(item, re);
                    }
                }
                Block::Quote(inner) => self.fill_blocks(inner, re),
                _ => {}
            }
        }
    }
}

impl Tool for TemplateFill {
    fn id(&self) -> &'static str {
        "office.template-fill"
    }
    fn summary(&self) -> &'static str {
        "Fill {{placeholders}} and repeat table rows from JSON data"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Doc), Role::Transform).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        TemplateOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = TemplateOpts::from_options(opts)?;
        let mut it = inputs.into_iter();
        let template = it.next().ok_or_else(|| {
            OxiError::usage("E-OFFICE-TEMPLATE-INPUT", "no template document was given")
        })?;
        let data_input = it.next();
        if it.next().is_some() {
            return Err(OxiError::usage(
                "E-OFFICE-TEMPLATE-INPUT",
                "template-fill takes the template and at most one JSON input",
            ));
        }
        let data_text = match (data_input, &o.data) {
            (Some(_), Some(_)) => {
                return Err(OxiError::usage(
                    "E-OFFICE-TEMPLATE-DATA",
                    "data was given both as an option and as a second input",
                )
                .with_hint("use one or the other"));
            }
            (Some(v), None) => {
                let blob = v.into_blob()?;
                crate::xml::decode_text(&blob.data)?
            }
            (None, Some(s)) => s.clone(),
            (None, None) => {
                return Err(OxiError::usage(
                    "E-OFFICE-TEMPLATE-DATA",
                    "no data was given for the template",
                )
                .with_hint(
                    "pass --data '{\"name\": \"value\"}' or a JSON file as the second input",
                ));
            }
        };
        let data: Json = serde_json::from_str(&data_text).map_err(|e| {
            OxiError::usage(
                "E-OFFICE-TEMPLATE-JSON",
                format!("the data is not valid JSON: {e}"),
            )
        })?;
        ctx.check_cancelled()?;
        let mut doc = ctx.to_ir(template, IrKind::Doc)?.into_doc()?;
        let re = placeholder_re()?;
        let mut filler = Filler {
            data: &data,
            policy: &o.missing,
            missing: Vec::new(),
        };
        filler.fill_blocks(&mut doc.blocks, &re);
        filler.fill_blocks(&mut doc.header, &re);
        filler.fill_blocks(&mut doc.footer, &re);
        let mut count = 0;
        let mut f = |c: &Captures| -> Option<String> {
            let name = c.get(1)?.as_str();
            filler.resolve(name, None)
        };
        replace_doc(&mut doc, &re, &mut f, &mut count);
        let mut missing = std::mem::take(&mut filler.missing);
        missing.sort();
        missing.dedup();
        if !missing.is_empty() {
            let list = missing.join(", ");
            if o.missing == "error" {
                return Err(OxiError::usage(
                    "E-OFFICE-TEMPLATE-MISSING",
                    format!("no value for placeholders: {list}"),
                ));
            }
            ctx.warn(
                "W-OFFICE-TEMPLATE-MISSING",
                format!("no value for placeholders: {list}"),
            );
        }
        util::normalize_doc(&mut doc);
        Ok(vec![Value::from(doc)])
    }
}

// ---------------------------------------------------------------- stats

struct Stats;

#[derive(Default)]
struct Counts {
    words: u64,
    chars: u64,
    chars_no_spaces: u64,
    paragraphs: u64,
    headings: u64,
    tables: u64,
    images: u64,
    footnotes: u64,
    links: u64,
    lists: u64,
    page_breaks: u64,
}

impl Counts {
    fn text(&mut self, s: &str) {
        self.words += s.split_whitespace().count() as u64;
        for c in s.chars() {
            self.chars += 1;
            if !c.is_whitespace() {
                self.chars_no_spaces += 1;
            }
        }
    }
    fn inlines(&mut self, list: &[Inline]) {
        for i in list {
            match i {
                Inline::Text { text, .. } => self.text(text),
                Inline::Link { inlines, .. } => {
                    self.links += 1;
                    self.inlines(inlines);
                }
                Inline::Image { .. } => self.images += 1,
                Inline::Footnote(blocks) => {
                    self.footnotes += 1;
                    self.blocks(blocks);
                }
                Inline::LineBreak | Inline::Field(_) => {}
            }
        }
    }
    fn blocks(&mut self, blocks: &[Block]) {
        for b in blocks {
            match b {
                Block::Para { inlines, .. } => {
                    if !inlines.is_empty() {
                        self.paragraphs += 1;
                    }
                    self.inlines(inlines);
                }
                Block::Heading { inlines, .. } => {
                    self.headings += 1;
                    self.paragraphs += 1;
                    self.inlines(inlines);
                }
                Block::List { items, .. } => {
                    self.lists += 1;
                    for item in items {
                        self.blocks(item);
                    }
                }
                Block::Table(t) => {
                    self.tables += 1;
                    for row in &t.rows {
                        for cell in row {
                            self.blocks(&cell.blocks);
                        }
                    }
                }
                Block::Code { text, .. } => {
                    self.paragraphs += 1;
                    self.text(text);
                }
                Block::Quote(inner) => self.blocks(inner),
                Block::PageBreak => self.page_breaks += 1,
                Block::Rule => {}
            }
        }
    }
}

/// Statistics of a document as JSON. `pages` is the count recorded in the file, if any.
pub fn doc_stats(doc: &Doc, pages: Option<u64>) -> Json {
    let mut c = Counts::default();
    c.blocks(&doc.blocks);
    json!({
        "words": c.words,
        "characters": c.chars,
        "characters_no_spaces": c.chars_no_spaces,
        "paragraphs": c.paragraphs,
        "headings": c.headings,
        "lists": c.lists,
        "tables": c.tables,
        "images": c.images,
        "footnotes": c.footnotes,
        "links": c.links,
        "page_breaks": c.page_breaks,
        "pages": pages,
    })
}

impl Tool for Stats {
    fn id(&self) -> &'static str {
        "office.stats"
    }
    fn summary(&self) -> &'static str {
        "Count words, characters and paragraphs, and report pages when the file records them"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        for v in inputs {
            ctx.check_cancelled()?;
            let pages = match &v {
                Value::Bytes(blob) => {
                    let format = ctx.format_of(blob)?;
                    crate::probe::recorded_pages(ctx, format, &blob.data)
                }
                _ => None,
            };
            let doc = ctx.to_ir(v, IrKind::Doc)?.into_doc()?;
            out.push(Value::from(Data::from(doc_stats(&doc, pages))));
        }
        Ok(out)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::format::{DOCX, JSON, MARKDOWN};
    use oxi_core::ir::{Cell, DocTable, Resource};
    use oxi_core::{Bytes, ToolOptions};
    use std::sync::Arc;

    fn ctx() -> Ctx {
        let mut reg = Registry::new();
        crate::register(&mut reg);
        Ctx::new(Arc::new(reg))
    }

    fn opts<T: ToolOptions>(v: Json) -> Options {
        T::schema().resolve(v.as_object().unwrap()).unwrap()
    }

    fn t(s: &str) -> Inline {
        Inline::Text {
            text: s.into(),
            style: TextStyle::default(),
        }
    }

    fn tb(s: &str) -> Inline {
        Inline::Text {
            text: s.into(),
            style: TextStyle {
                bold: true,
                ..TextStyle::default()
            },
        }
    }

    fn para(inlines: Vec<Inline>) -> Block {
        Block::Para {
            style: ParaStyle::default(),
            inlines,
        }
    }

    fn doc(blocks: Vec<Block>) -> Doc {
        Doc {
            blocks,
            ..Doc::default()
        }
    }

    fn data(v: &Value) -> Json {
        Json::from(v.as_data().unwrap().clone())
    }

    fn text_of(d: &Doc) -> String {
        String::from_utf8(crate::txt::encode(&ctx(), d).unwrap()).unwrap()
    }

    fn png() -> Vec<u8> {
        let mut v = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        v.extend_from_slice(&[0, 0, 0, 4, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
        v
    }

    // ---- extract-text

    #[test]
    fn extract_text_outputs_txt() {
        let d = doc(vec![para(vec![t("Hello "), tb("world")])]);
        let out = ExtractText
            .run(&ctx(), vec![Value::from(d)], &Options::empty())
            .unwrap();
        let b = out[0].as_blob().unwrap();
        assert_eq!(b.format, Some(TXT));
        assert!(String::from_utf8_lossy(&b.data).contains("Hello world"));
    }

    #[test]
    fn extract_text_includes_tables_and_notes() {
        let d = doc(vec![
            Block::Table(DocTable {
                widths: vec![],
                header_rows: 0,
                rows: vec![vec![Cell {
                    blocks: vec![para(vec![t("cell")])],
                    col_span: 1,
                    row_span: 1,
                    fill: None,
                    align: oxi_core::ir::Align::Left,
                    borders: oxi_core::ir::CellBorders::default(),
                    ..Cell::default()
                }]],
                borders: None,
                ..DocTable::default()
            }),
            para(vec![t("x"), Inline::Footnote(vec![para(vec![t("note")])])]),
        ]);
        let out = ExtractText
            .run(&ctx(), vec![Value::from(d)], &Options::empty())
            .unwrap();
        let s = String::from_utf8_lossy(&out[0].as_blob().unwrap().data).into_owned();
        assert!(s.contains("cell") && s.contains("note"), "{s}");
    }

    #[test]
    fn extract_text_rejects_non_doc() {
        let v = Value::Bytes(Blob::new(b"x".to_vec(), TXT));
        assert!(ExtractText.run(&ctx(), vec![v], &Options::empty()).is_err());
    }

    // ---- extract-images

    #[test]
    fn extract_images_names_and_formats() {
        let mut d = doc(vec![]);
        for _ in 0..2 {
            d.resources.push(Resource {
                name: "pic.png".into(),
                mime: "image/png".into(),
                data: Bytes::from(png()),
            });
        }
        let out = ExtractImages
            .run(&ctx(), vec![Value::from(d)], &Options::empty())
            .unwrap();
        assert_eq!(out.len(), 2);
        let names: Vec<_> = out
            .iter()
            .map(|v| v.as_blob().unwrap().name.clone().unwrap())
            .collect();
        assert_ne!(names[0], names[1]);
        assert!(out[0].as_blob().unwrap().format.is_some());
    }

    #[test]
    fn extract_images_empty_doc_gives_nothing() {
        let out = ExtractImages
            .run(&ctx(), vec![Value::from(doc(vec![]))], &Options::empty())
            .unwrap();
        assert!(out.is_empty());
    }

    #[test]
    fn extract_images_unknown_mime_and_bad_input() {
        let mut d = doc(vec![]);
        d.resources.push(Resource {
            name: "blob".into(),
            mime: "application/x-unknown".into(),
            data: Bytes::from_static(b"zz"),
        });
        let out = ExtractImages
            .run(&ctx(), vec![Value::from(d)], &Options::empty())
            .unwrap();
        assert_eq!(out.len(), 1);
        let bad = Value::Bytes(Blob::new(b"x".to_vec(), TXT));
        assert!(
            ExtractImages
                .run(&ctx(), vec![bad], &Options::empty())
                .is_err()
        );
    }

    // ---- find-replace

    #[test]
    fn find_replace_across_runs_keeps_formatting() {
        let d = doc(vec![para(vec![t("Hello Wo"), tb("rld and World")])]);
        let o = opts::<FindReplaceOpts>(json!({"find": "World", "replace": "Earth"}));
        let out = FindReplace.run(&ctx(), vec![Value::from(d)], &o).unwrap();
        let d = out[0].as_doc().unwrap();
        let Block::Para { inlines, .. } = &d.blocks[0] else {
            panic!()
        };
        assert_eq!(util::inline_text(inlines), "Hello Earth and Earth");
        // The first replacement starts in the plain run; the bold run keeps the rest.
        assert!(
            matches!(&inlines[0], Inline::Text { text, style } if text == "Hello Earth" && !style.bold)
        );
        assert!(
            matches!(&inlines[1], Inline::Text { text, style } if text == " and Earth" && style.bold)
        );
    }

    #[test]
    fn find_replace_regex_case_and_words() {
        let d = doc(vec![
            para(vec![t("cat Cat category")]),
            Block::Code {
                lang: None,
                text: "cat".into(),
            },
        ]);
        let o = opts::<FindReplaceOpts>(json!({
            "find": "(c)at", "replace": "${1}ow", "regex": true, "ignore_case": true, "whole_word": true
        }));
        let out = FindReplace.run(&ctx(), vec![Value::from(d)], &o).unwrap();
        let s = text_of(out[0].as_doc().unwrap());
        assert!(s.contains("cow Cow category"), "{s}");
    }

    #[test]
    fn find_replace_invalid_regex_errors() {
        let o = opts::<FindReplaceOpts>(json!({"find": "(", "regex": true}));
        let e = FindReplace
            .run(&ctx(), vec![Value::from(doc(vec![]))], &o)
            .unwrap_err();
        assert_eq!(e.code, "E-OFFICE-REGEX");
    }

    // ---- merge

    #[test]
    fn merge_reindexes_images() {
        let img = |n: &str| Resource {
            name: n.into(),
            mime: "image/png".into(),
            data: Bytes::from(png()),
        };
        let pic = Inline::Image {
            resource: 0,
            alt: String::new(),
            width: None,
            height: None,
        };
        let mut a = doc(vec![para(vec![pic.clone()])]);
        a.resources.push(img("a.png"));
        let mut b = doc(vec![para(vec![pic])]);
        b.resources.push(img("b.png"));
        let o = opts::<MergeOpts>(json!({}));
        let out = Merge
            .run(&ctx(), vec![Value::from(a), Value::from(b)], &o)
            .unwrap();
        let m = out[0].as_doc().unwrap();
        assert_eq!(m.resources.len(), 2);
        assert_eq!(m.blocks.len(), 3);
        assert!(matches!(m.blocks[1], Block::PageBreak));
        let Block::Para { inlines, .. } = &m.blocks[2] else {
            panic!()
        };
        assert!(matches!(inlines[0], Inline::Image { resource: 1, .. }));
    }

    #[test]
    fn merge_separator_none() {
        let o = opts::<MergeOpts>(json!({"separator": "none"}));
        let out = Merge
            .run(
                &ctx(),
                vec![
                    Value::from(doc(vec![para(vec![t("a")])])),
                    Value::from(doc(vec![para(vec![t("b")])])),
                ],
                &o,
            )
            .unwrap();
        assert_eq!(out[0].as_doc().unwrap().blocks.len(), 2);
    }

    #[test]
    fn merge_rejects_empty_and_bad_option() {
        let o = opts::<MergeOpts>(json!({}));
        assert!(Merge.run(&ctx(), vec![], &o).is_err());
        assert!(
            MergeOpts::schema()
                .resolve(json!({"separator": "bogus"}).as_object().unwrap())
                .is_err()
        );
    }

    // ---- compare

    #[test]
    fn compare_reports_changes() {
        let a = doc(vec![
            para(vec![t("same")]),
            para(vec![t("the quick fox")]),
            para(vec![t("gone")]),
        ]);
        let b = doc(vec![
            para(vec![t("same")]),
            para(vec![t("the slow fox")]),
            para(vec![t("new")]),
            para(vec![t("added")]),
        ]);
        let out = Compare
            .run(
                &ctx(),
                vec![Value::from(a), Value::from(b)],
                &Options::empty(),
            )
            .unwrap();
        let j = data(&out[0]);
        assert_eq!(j["identical"], json!(false));
        assert_eq!(j["summary"]["unchanged"], json!(1));
        let changes = j["changes"].as_array().unwrap();
        let change = changes.iter().find(|c| c["op"] == "change").unwrap();
        assert!(
            change["words"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w["op"] == "insert" && w["text"] == "slow")
        );
    }

    #[test]
    fn compare_identical() {
        let a = doc(vec![para(vec![t("x")])]);
        let out = Compare
            .run(
                &ctx(),
                vec![Value::from(a.clone()), Value::from(a)],
                &Options::empty(),
            )
            .unwrap();
        assert_eq!(data(&out[0])["identical"], json!(true));
    }

    #[test]
    fn compare_needs_two_inputs() {
        let e = Compare
            .run(&ctx(), vec![Value::from(doc(vec![]))], &Options::empty())
            .unwrap_err();
        assert_eq!(e.code, "E-OFFICE-COMPARE-INPUTS");
        assert!(
            CompareMarkup
                .run(&ctx(), vec![], &Options::empty())
                .is_err()
        );
    }

    #[test]
    fn compare_markup_marks_inserted_and_deleted_paragraphs() {
        let a = doc(vec![para(vec![t("kept")]), para(vec![t("removed")])]);
        let b = doc(vec![
            Block::Heading {
                level: 2,
                inlines: vec![t("added heading")],
            },
            para(vec![t("kept")]),
        ]);
        let out = CompareMarkup
            .run(
                &ctx(),
                vec![Value::from(a), Value::from(b)],
                &Options::empty(),
            )
            .unwrap();
        let d = out[0].as_doc().unwrap();
        assert_eq!(d.blocks.len(), 3, "{:?}", d.blocks);
        assert!(
            matches!(&d.blocks[0], Block::Heading { level: 2, inlines } if matches!(&inlines[0], Inline::Text { style, .. } if style.underline))
        );
        let Block::Para { inlines, .. } = &d.blocks[2] else {
            panic!()
        };
        assert!(
            matches!(&inlines[0], Inline::Text { text, style } if text == "removed" && style.strike)
        );
    }

    #[test]
    fn compare_markup_rejects_three_inputs() {
        let v = || Value::from(doc(vec![]));
        let e = CompareMarkup
            .run(&ctx(), vec![v(), v(), v()], &Options::empty())
            .unwrap_err();
        assert_eq!(e.code, "E-OFFICE-COMPARE-INPUTS");
    }

    #[test]
    fn compare_markup_marks_words() {
        let a = doc(vec![para(vec![t("the quick fox")])]);
        let b = doc(vec![para(vec![t("the slow fox")])]);
        let out = CompareMarkup
            .run(
                &ctx(),
                vec![Value::from(a), Value::from(b)],
                &Options::empty(),
            )
            .unwrap();
        let d = out[0].as_doc().unwrap();
        let Block::Para { inlines, .. } = &d.blocks[0] else {
            panic!()
        };
        assert!(inlines.iter().any(
            |i| matches!(i, Inline::Text { text, style } if text.contains("quick") && style.strike)
        ));
        assert!(inlines.iter().any(|i| matches!(i, Inline::Text { text, style } if text.contains("slow") && style.underline)));
    }

    // ---- template-fill

    fn md(s: &str) -> Value {
        Value::Bytes(Blob::new(s.as_bytes().to_vec(), MARKDOWN))
    }

    #[test]
    fn template_fills_placeholders_split_across_runs() {
        let d = doc(vec![para(vec![
            t("Dear {{ cust"),
            tb("omer.name }}, total {{total}}."),
        ])]);
        let docx = crate::docx::write::encode(&ctx(), &d).unwrap();
        let input = Value::Bytes(Blob::new(docx, DOCX));
        let o = opts::<TemplateOpts>(
            json!({"data": r#"{"customer": {"name": "Ada"}, "total": 12.5}"#}),
        );
        let out = TemplateFill.run(&ctx(), vec![input], &o).unwrap();
        let s = text_of(out[0].as_doc().unwrap());
        assert!(s.contains("Dear Ada, total 12.5."), "{s}");
    }

    #[test]
    fn template_repeats_table_rows() {
        let tpl = "| # | Item | Qty |\n|---|---|---|\n| {{items.#}} | {{items.name}} | {{items.qty}} |\n\nBy {{who}}\n";
        let json_in = Value::Bytes(Blob::new(
            br#"{"who": "me", "items": [{"name": "apple", "qty": 3}, {"name": "pear", "qty": 1}]}"#
                .to_vec(),
            JSON,
        ));
        let o = opts::<TemplateOpts>(json!({}));
        let out = TemplateFill
            .run(&ctx(), vec![md(tpl), json_in], &o)
            .unwrap();
        let d = out[0].as_doc().unwrap();
        let Block::Table(t) = &d.blocks[0] else {
            panic!("{:?}", d.blocks)
        };
        assert_eq!(t.rows.len(), 3);
        let s = text_of(d);
        assert!(
            s.contains("apple") && s.contains("pear") && s.contains("By me"),
            "{s}"
        );
        assert!(s.contains('2'), "{s}");
    }

    #[test]
    fn template_errors() {
        let o = opts::<TemplateOpts>(json!({"data": "{not json"}));
        let e = TemplateFill.run(&ctx(), vec![md("x")], &o).unwrap_err();
        assert_eq!(e.code, "E-OFFICE-TEMPLATE-JSON");
        let o = opts::<TemplateOpts>(json!({"data": "{}", "missing": "error"}));
        let e = TemplateFill
            .run(&ctx(), vec![md("hi {{nobody}}")], &o)
            .unwrap_err();
        assert_eq!(e.code, "E-OFFICE-TEMPLATE-MISSING");
        let o = opts::<TemplateOpts>(json!({}));
        assert!(TemplateFill.run(&ctx(), vec![md("x")], &o).is_err());
        let o = opts::<TemplateOpts>(json!({"data": "{}", "missing": "empty"}));
        let out = TemplateFill.run(&ctx(), vec![md("a {{b}} c")], &o).unwrap();
        assert!(!text_of(out[0].as_doc().unwrap()).contains("{{"));
    }

    // ---- stats

    #[test]
    fn stats_counts() {
        let v = md("# Title\n\nOne two three.\n\n- a\n- b\n");
        let out = Stats.run(&ctx(), vec![v], &Options::empty()).unwrap();
        let j = data(&out[0]);
        assert_eq!(j["headings"], json!(1));
        assert_eq!(j["words"], json!(6));
        assert_eq!(j["lists"], json!(1));
        assert_eq!(j["pages"], Json::Null);
    }

    #[test]
    fn stats_reads_recorded_pages() {
        let d = doc(vec![para(vec![t("x")])]);
        let docx = crate::docx::write::encode(&ctx(), &d).unwrap();
        // Re-pack with a Pages count in app.xml.
        let docx = crate::probe::tests_support::with_app_pages(&docx, 7);
        let out = Stats
            .run(
                &ctx(),
                vec![Value::Bytes(Blob::new(docx, DOCX))],
                &Options::empty(),
            )
            .unwrap();
        assert_eq!(data(&out[0])["pages"], json!(7));
    }

    #[test]
    fn stats_malformed_input_errors() {
        let v = Value::Bytes(Blob::new(b"not a zip".to_vec(), DOCX));
        assert!(Stats.run(&ctx(), vec![v], &Options::empty()).is_err());
    }
}
