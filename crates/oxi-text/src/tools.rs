//! The `text.*` tools.

use crate::enc;
use oxi_core::format::TXT;
use oxi_core::ir::Data;
use oxi_core::{
    Blob, Cost, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport, Registry, Result,
    Role, Signature, Tool, ToolOptions, Value,
};
use serde_json::json;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub(crate) fn register(reg: &mut Registry) {
    reg.add(EncodingDetect);
    reg.add(EncodingConvert);
    reg.add(LineEndings);
    reg.add(Count);
    reg.add(TextDiff);
    reg.add(DiffReport);
    reg.add(Normalize);
}

fn inspect_sig() -> Signature {
    Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
}

fn data(v: serde_json::Value) -> Value {
    Value::from(Data::from(v))
}

/// A blob with new bytes and the input's format and name.
fn same_kind(input: &Blob, bytes: Vec<u8>) -> Value {
    Value::Bytes(Blob {
        data: bytes.into(),
        format: input.format,
        name: input.name.clone(),
    })
}

fn check(ctx: &Ctx, blob: &Blob) -> Result<()> {
    ctx.check_cancelled()?;
    ctx.limits.check_input(blob.data.len() as u64)
}

// ---------------------------------------------------------------- line endings

/// Counts of each line-ending style.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Endings {
    pub lf: u64,
    pub crlf: u64,
    pub cr: u64,
}

impl Endings {
    pub(crate) fn total(self) -> u64 {
        self.lf + self.crlf + self.cr
    }
    pub(crate) fn style(self) -> &'static str {
        match (self.lf > 0, self.crlf > 0, self.cr > 0) {
            (false, false, false) => "none",
            (true, false, false) => "lf",
            (false, true, false) => "crlf",
            (false, false, true) => "cr",
            _ => "mixed",
        }
    }
    pub(crate) fn json(self) -> serde_json::Value {
        json!({"style": self.style(), "lf": self.lf, "crlf": self.crlf, "cr": self.cr})
    }
}

/// Count line endings in a sequence of code units.
fn count_units<T: Copy + PartialEq>(units: &[T], cr: T, lf: T) -> Endings {
    let mut e = Endings::default();
    let mut i = 0;
    while let Some(&u) = units.get(i) {
        if u == cr {
            if units.get(i + 1) == Some(&lf) {
                e.crlf += 1;
                i += 1;
            } else {
                e.cr += 1;
            }
        } else if u == lf {
            e.lf += 1;
        }
        i += 1;
    }
    e
}

/// Rewrite every line ending as `target`.
fn convert_units<T: Copy + PartialEq>(units: &[T], cr: T, lf: T, target: &[T]) -> Vec<T> {
    let mut out = Vec::with_capacity(units.len() + units.len() / 16);
    let mut i = 0;
    while let Some(&u) = units.get(i) {
        if u == cr {
            out.extend_from_slice(target);
            if units.get(i + 1) == Some(&lf) {
                i += 1;
            }
        } else if u == lf {
            out.extend_from_slice(target);
        } else {
            out.push(u);
        }
        i += 1;
    }
    out
}

fn utf16_units(body: &[u8], le: bool) -> Vec<u16> {
    body.chunks(2)
        .map(|c| match c {
            [a, b] if le => u16::from_le_bytes([*a, *b]),
            [a, b] => u16::from_be_bytes([*a, *b]),
            [a] => u16::from(*a),
            _ => 0,
        })
        .collect()
}

fn utf16_bytes(units: &[u16], le: bool, odd_tail: Option<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(units.len() * 2 + 1);
    for u in units {
        out.extend_from_slice(&if le { u.to_le_bytes() } else { u.to_be_bytes() });
    }
    out.extend(odd_tail);
    out
}

/// Line endings of a whole file in its detected encoding.
pub(crate) fn endings_of(bytes: &[u8]) -> Result<(enc::Detected, Endings)> {
    let det = enc::detect(bytes)?;
    let body = bytes.get(det.bom_len..).unwrap_or_default();
    let e = if det.enc.is_utf16() {
        let le = det.enc.0 == encoding_rs::UTF_16LE;
        let even = body.get(..body.len() & !1).unwrap_or_default();
        count_units(&utf16_units(even, le), 0x0D, 0x0A)
    } else {
        count_units(body, b'\r', b'\n')
    };
    Ok((det, e))
}

// ---------------------------------------------------------------- encoding-detect

struct EncodingDetect;

impl Tool for EncodingDetect {
    fn id(&self) -> &'static str {
        "text.encoding-detect"
    }
    fn summary(&self) -> &'static str {
        "Detect a text file's encoding (BOM, UTF-16 pattern, UTF-8 check, then statistics)"
    }
    fn signature(&self) -> Signature {
        inspect_sig()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            check(ctx, &blob)?;
            let det = enc::detect(&blob.data)?;
            let body = blob.data.get(det.bom_len..).unwrap_or_default();
            let valid = enc::first_malformed(det.enc, body).is_none();
            out.push(data(json!({
                "encoding": det.enc.name(),
                "confidence": det.confidence,
                "bom": det.bom_len > 0,
                "method": det.method,
                "valid": valid,
            })));
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- encoding-convert

#[derive(ToolOptions)]
struct ConvertOpts {
    /// Source encoding (WHATWG label), or auto to detect it
    #[opt(default = "auto")]
    from: String,
    /// Target encoding (WHATWG label)
    #[opt(default = "utf-8", positional)]
    to: String,
    /// Characters the target cannot hold, or malformed input: fail, or replace them (? and U+FFFD)
    #[opt(default = "fail", choices = ["fail", "replace"])]
    on_error: String,
    /// Write a byte-order mark (UTF-8 and UTF-16 only)
    bom: bool,
}

struct EncodingConvert;

impl Tool for EncodingConvert {
    fn id(&self) -> &'static str {
        "text.encoding-convert"
    }
    fn summary(&self) -> &'static str {
        "Re-encode text (default: detected encoding to UTF-8); unmappable characters fail unless on_error=replace"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Any)
    }
    fn options(&self) -> &'static OptionSchema {
        ConvertOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ConvertOpts::from_options(opts)?;
        let to = enc::by_label(&o.to)?;
        let replace = o.on_error == "replace";
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            check(ctx, &blob)?;
            let (from, body) = if o.from.eq_ignore_ascii_case("auto") {
                let det = enc::detect(&blob.data)?;
                (det.enc, blob.data.get(det.bom_len..).unwrap_or_default())
            } else {
                let from = enc::by_label(&o.from)?;
                let body = match encoding_rs::Encoding::for_bom(&blob.data) {
                    Some((e, n)) if e == from.0 => blob.data.get(n..).unwrap_or_default(),
                    _ => &blob.data[..],
                };
                (from, body)
            };
            let (text, malformed) = enc::decode(from, body, !replace)?;
            let (bytes, unmapped) = enc::encode(to, &text, replace, o.bom)?;
            if malformed || unmapped > 0 {
                ctx.warn(
                    "W-TEXT-REPLACED",
                    format!(
                        "converting {} to {}: {}{} replaced",
                        from.name(),
                        to.name(),
                        if malformed { "malformed input " } else { "" },
                        if unmapped > 0 {
                            format!("and {unmapped} unmappable character(s)")
                        } else {
                            String::new()
                        }
                    ),
                );
            }
            out.push(same_kind(&blob, bytes));
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- line-endings

#[derive(ToolOptions)]
struct LineEndingOpts {
    /// Line ending to write
    #[opt(default = "lf", choices = ["lf", "crlf", "cr"], positional)]
    to: String,
}

struct LineEndings;

impl Tool for LineEndings {
    fn id(&self) -> &'static str {
        "text.line-endings"
    }
    fn summary(&self) -> &'static str {
        "Convert line endings to LF, CRLF or CR, warning when the input mixed them"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Any)
    }
    fn options(&self) -> &'static OptionSchema {
        LineEndingOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = LineEndingOpts::from_options(opts)?;
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            check(ctx, &blob)?;
            let (det, endings) = endings_of(&blob.data)?;
            if endings.style() == "mixed" {
                ctx.warn(
                    "W-TEXT-MIXED-ENDINGS",
                    format!(
                        "{}mixed line endings: {} LF, {} CRLF, {} CR",
                        blob.name
                            .as_deref()
                            .map(|n| format!("{n}: "))
                            .unwrap_or_default(),
                        endings.lf,
                        endings.crlf,
                        endings.cr
                    ),
                );
            }
            let (bom, body) = blob.data.split_at(det.bom_len.min(blob.data.len()));
            let mut bytes = bom.to_vec();
            if det.enc.is_utf16() {
                let le = det.enc.0 == encoding_rs::UTF_16LE;
                let even_len = body.len() & !1;
                let units = utf16_units(body.get(..even_len).unwrap_or_default(), le);
                let target: &[u16] = match o.to.as_str() {
                    "crlf" => &[0x0D, 0x0A],
                    "cr" => &[0x0D],
                    _ => &[0x0A],
                };
                let converted = convert_units(&units, 0x0D, 0x0A, target);
                bytes.extend(utf16_bytes(&converted, le, body.get(even_len).copied()));
            } else {
                let target: &[u8] = match o.to.as_str() {
                    "crlf" => b"\r\n",
                    "cr" => b"\r",
                    _ => b"\n",
                };
                bytes.extend(convert_units(body, b'\r', b'\n', target));
            }
            out.push(same_kind(&blob, bytes));
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- count

struct Count;

/// Counts for a decoded text.
pub(crate) fn line_count(text: &str, endings: Endings) -> u64 {
    let ends_with_break = text.ends_with('\n') || text.ends_with('\r');
    if text.is_empty() {
        0
    } else {
        endings.total() + u64::from(!ends_with_break)
    }
}

impl Tool for Count {
    fn id(&self) -> &'static str {
        "text.count"
    }
    fn summary(&self) -> &'static str {
        "Count bytes, characters, grapheme clusters, words and lines"
    }
    fn signature(&self) -> Signature {
        inspect_sig()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            check(ctx, &blob)?;
            let d = enc::decode_auto(&blob.data)?;
            if d.had_errors {
                ctx.warn(
                    "W-TEXT-MALFORMED",
                    format!(
                        "the input is not valid {}; malformed bytes were counted as U+FFFD",
                        d.det.enc.name()
                    ),
                );
            }
            let (_, endings) = endings_of(&blob.data)?;
            let text = &d.text;
            out.push(data(json!({
                "bytes": blob.data.len(),
                "characters": text.chars().count(),
                "graphemes": text.graphemes(true).count(),
                "words": text.unicode_words().count(),
                "lines": line_count(text, endings),
                "encoding": d.det.enc.name(),
                "line_endings": endings.json(),
            })));
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------- diff

#[derive(ToolOptions)]
struct DiffOpts {
    /// Unchanged lines of context around each change
    #[opt(default = 3, range = 0..=1000)]
    context: u32,
}

fn two_texts(ctx: &Ctx, inputs: Vec<Value>, tool: &str) -> Result<[(String, String); 2]> {
    if inputs.len() != 2 {
        return Err(OxiError::usage(
            "E-TEXT-DIFF-INPUTS",
            format!("{tool} compares exactly two files, got {}", inputs.len()),
        ));
    }
    let mut out: Vec<(String, String)> = Vec::with_capacity(2);
    for (i, input) in inputs.into_iter().enumerate() {
        let blob = input.into_blob()?;
        check(ctx, &blob)?;
        let d = enc::decode_auto(&blob.data)?;
        if d.had_errors {
            ctx.warn(
                "W-TEXT-MALFORMED",
                format!(
                    "input {} is not valid {}; bad bytes became U+FFFD",
                    i + 1,
                    d.det.enc.name()
                ),
            );
        }
        let name = blob
            .name
            .clone()
            .unwrap_or_else(|| if i == 0 { "a".into() } else { "b".into() });
        out.push((name, d.text));
    }
    let b = out.pop().unwrap_or_default();
    let a = out.pop().unwrap_or_default();
    Ok([a, b])
}

struct TextDiff;

impl Tool for TextDiff {
    fn id(&self) -> &'static str {
        "text.diff"
    }
    fn summary(&self) -> &'static str {
        "Unified diff of two text files"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(TXT), Role::Transform).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        DiffOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = DiffOpts::from_options(opts)?;
        let [(name_a, a), (name_b, b)] = two_texts(ctx, inputs, self.id())?;
        let diff = similar::TextDiff::from_lines(&a, &b);
        let text = diff
            .unified_diff()
            .context_radius(o.context as usize)
            .header(&name_a, &name_b)
            .to_string();
        let stem = name_a.rsplit_once('.').map_or(name_a.as_str(), |(s, _)| s);
        Ok(vec![Value::Bytes(
            Blob::new(text.into_bytes(), TXT).named(format!("{stem}.diff.txt")),
        )])
    }
}

struct DiffReport;

impl Tool for DiffReport {
    fn id(&self) -> &'static str {
        "text.diff-report"
    }
    fn summary(&self) -> &'static str {
        "Compare two text files line by line and report the changes as data"
    }
    fn signature(&self) -> Signature {
        inspect_sig().many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        DiffOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = DiffOpts::from_options(opts)?;
        let [(_, a), (_, b)] = two_texts(ctx, inputs, self.id())?;
        let diff = similar::TextDiff::from_lines(&a, &b);
        let (mut added, mut removed, mut unchanged) = (0u64, 0u64, 0u64);
        for change in diff.iter_all_changes() {
            match change.tag() {
                similar::ChangeTag::Insert => added += 1,
                similar::ChangeTag::Delete => removed += 1,
                similar::ChangeTag::Equal => unchanged += 1,
            }
        }
        let mut hunks = Vec::new();
        for group in diff.grouped_ops(o.context as usize) {
            ctx.check_cancelled()?;
            let (Some(first), Some(last)) = (group.first(), group.last()) else {
                continue;
            };
            let old_start = first.old_range().start;
            let new_start = first.new_range().start;
            let old_len = last.old_range().end - old_start;
            let new_len = last.new_range().end - new_start;
            let mut lines = Vec::new();
            for op in &group {
                for change in diff.iter_changes(op) {
                    let tag = match change.tag() {
                        similar::ChangeTag::Insert => "insert",
                        similar::ChangeTag::Delete => "delete",
                        similar::ChangeTag::Equal => "equal",
                    };
                    lines.push(json!({
                        "tag": tag,
                        "old_line": change.old_index().map(|i| i + 1),
                        "new_line": change.new_index().map(|i| i + 1),
                        "text": change.value().trim_end_matches(['\n', '\r']),
                    }));
                }
            }
            hunks.push(json!({
                "old_start": old_start + 1,
                "old_lines": old_len,
                "new_start": new_start + 1,
                "new_lines": new_len,
                "lines": lines,
            }));
        }
        Ok(vec![data(json!({
            "equal": added == 0 && removed == 0,
            "added": added,
            "removed": removed,
            "unchanged": unchanged,
            "similarity": f64::from(diff.ratio()),
            "hunks": hunks,
        }))])
    }
}

// ---------------------------------------------------------------- normalize

#[derive(ToolOptions)]
struct NormalizeOpts {
    /// Unicode normalization form
    #[opt(default = "nfc", choices = ["none", "nfc", "nfd", "nfkc", "nfkd"], positional)]
    form: String,
    /// Remove spaces and tabs at the end of every line
    trim_trailing: bool,
    /// End the file with exactly one line break (none for an empty file)
    final_newline: bool,
    /// Replace tabs with spaces, using tab stops this many columns apart
    #[opt(range = 1..=16)]
    tabs_to_spaces: Option<u32>,
    /// Replace leading runs of this many spaces with tabs
    #[opt(range = 1..=16)]
    spaces_to_tabs: Option<u32>,
}

struct Normalize;

impl Tool for Normalize {
    fn id(&self) -> &'static str {
        "text.normalize"
    }
    fn summary(&self) -> &'static str {
        "Unicode-normalize text (NFC by default), trim trailing whitespace, fix the final newline, convert tabs"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Any)
    }
    fn options(&self) -> &'static OptionSchema {
        NormalizeOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Compatibility forms (NFKC/NFKD) and trimming change the text on purpose.
        Cost::LOSSLESS
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = NormalizeOpts::from_options(opts)?;
        if o.tabs_to_spaces.is_some() && o.spaces_to_tabs.is_some() {
            return Err(OxiError::usage(
                "E-TEXT-OPTIONS",
                "tabs_to_spaces and spaces_to_tabs cannot be used together",
            ));
        }
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            check(ctx, &blob)?;
            let det = enc::detect(&blob.data)?;
            let body = blob.data.get(det.bom_len..).unwrap_or_default();
            let (text, _) = enc::decode(det.enc, body, true)?;
            let text = normalize(&text, &o);
            let (bytes, _) = enc::encode(det.enc, &text, false, det.bom_len > 0)?;
            out.push(same_kind(&blob, bytes));
        }
        Ok(out)
    }
}

fn normalize(text: &str, o: &NormalizeOpts) -> String {
    let mut s: String = match o.form.as_str() {
        "nfd" => text.nfd().collect(),
        "nfkc" => text.nfkc().collect(),
        "nfkd" => text.nfkd().collect(),
        "none" => text.to_string(),
        _ => text.nfc().collect(),
    };
    if o.trim_trailing || o.tabs_to_spaces.is_some() || o.spaces_to_tabs.is_some() {
        let mut out = String::with_capacity(s.len());
        let mut rest = s.as_str();
        while !rest.is_empty() {
            let end = rest.find(['\n', '\r']).unwrap_or(rest.len());
            let (line, tail) = rest.split_at(end);
            let brk = if tail.starts_with("\r\n") {
                2
            } else if tail.is_empty() {
                0
            } else {
                1
            };
            let (brk_text, next) = tail.split_at(brk);
            let mut line = line.to_string();
            if let Some(width) = o.tabs_to_spaces {
                line = expand_tabs(&line, width as usize);
            }
            if let Some(width) = o.spaces_to_tabs {
                line = leading_spaces_to_tabs(&line, width as usize);
            }
            if o.trim_trailing {
                line.truncate(line.trim_end_matches([' ', '\t']).len());
            }
            out.push_str(&line);
            out.push_str(brk_text);
            rest = next;
        }
        s = out;
    }
    if o.final_newline {
        let dominant = dominant_break(&s);
        let trimmed_len = s.trim_end_matches(['\n', '\r']).len();
        s.truncate(trimmed_len);
        if !s.is_empty() {
            s.push_str(dominant);
        }
    }
    s
}

fn dominant_break(s: &str) -> &'static str {
    let e = count_units(s.as_bytes(), b'\r', b'\n');
    if e.crlf > e.lf && e.crlf >= e.cr {
        "\r\n"
    } else if e.cr > e.lf && e.cr > e.crlf {
        "\r"
    } else {
        "\n"
    }
}

fn expand_tabs(line: &str, width: usize) -> String {
    let mut out = String::with_capacity(line.len());
    let mut col = 0usize;
    for g in line.graphemes(true) {
        if g == "\t" {
            let n = width - col % width;
            out.extend(std::iter::repeat_n(' ', n));
            col += n;
        } else {
            out.push_str(g);
            col += 1;
        }
    }
    out
}

fn leading_spaces_to_tabs(line: &str, width: usize) -> String {
    let lead = line.len() - line.trim_start_matches(' ').len();
    let tabs = lead / width;
    let mut out = String::with_capacity(line.len());
    out.extend(std::iter::repeat_n('\t', tabs));
    out.push_str(line.get(tabs * width..).unwrap_or_default());
    out
}
