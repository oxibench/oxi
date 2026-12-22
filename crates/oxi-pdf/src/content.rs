//! Content tools: watermark, page numbers, redact, annotate, visual
//! signature, fill forms and flatten.

use crate::fonts::{self, text_width, winansi};
use crate::interp::{self, Matrix};
use crate::layout;
use crate::redact;
use crate::unifont::{self, Embedded, UnicodeText};
use crate::util::{
    self, PageRef, Rect, fmt_num, get, get_array, get_dict, get_name, load, load_input, output,
    pages, parse_color, parse_pages, parse_rect, resolve, usage,
};
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId};
use oxi_core::format::PDF;
use oxi_core::{Ctx, Kind, OxiError, Result, Signature, ToolOptions, Value};
use std::collections::{BTreeMap, BTreeSet};

const PDF_KIND: Kind = Kind::Format(PDF);

/// Matrix from display coordinates (origin at the bottom-left of the page as
/// shown, after `/Rotate`) to user space, and the displayed width and height.
pub(crate) fn display_matrix(b: Rect, rotate: i64) -> (Matrix, f32, f32) {
    let (w, h) = (b[2] - b[0], b[3] - b[1]);
    match rotate {
        90 => ([0.0, 1.0, -1.0, 0.0, b[2], b[1]], h, w),
        180 => ([-1.0, 0.0, 0.0, -1.0, b[2], b[3]], w, h),
        270 => ([0.0, -1.0, 1.0, 0.0, b[0], b[3]], h, w),
        _ => ([1.0, 0.0, 0.0, 1.0, b[0], b[1]], w, h),
    }
}

pub(crate) fn cm(m: &Matrix) -> String {
    format!(
        "{} {} {} {} {} {} cm\n",
        fmt_num(m[0]),
        fmt_num(m[1]),
        fmt_num(m[2]),
        fmt_num(m[3]),
        fmt_num(m[4]),
        fmt_num(m[5])
    )
}

/// A literal PDF string for a content stream.
fn literal(bytes: &[u8]) -> String {
    let mut out = String::from("(");
    for &b in bytes {
        match b {
            b'(' | b')' | b'\\' => {
                out.push('\\');
                out.push(char::from(b));
            }
            32..=126 => out.push(char::from(b)),
            _ => out.push_str(&format!("\\{b:03o}")),
        }
    }
    out.push(')');
    out
}

/// Text drawing operators (Helvetica via resource `font`) with origin
/// `(x, y)` and rotation `angle` degrees, in the current coordinate system.
fn text_ops(font: &[u8], size: f32, x: f32, y: f32, angle: f32, text: &str) -> String {
    let (s, c) = angle.to_radians().sin_cos();
    format!(
        "BT /{} {} Tf {} {} {} {} {} {} Tm {} Tj ET\n",
        String::from_utf8_lossy(font),
        fmt_num(size),
        fmt_num(c),
        fmt_num(s),
        fmt_num(-s),
        fmt_num(c),
        fmt_num(x),
        fmt_num(y),
        literal(&winansi(text))
    )
}

fn rgb(c: [f32; 3]) -> String {
    format!("{} {} {}", fmt_num(c[0]), fmt_num(c[1]), fmt_num(c[2]))
}

fn opacity_state(doc: &mut Document, page: &PageRef, opacity: f32) -> Result<Vec<u8>> {
    let mut gs = Dictionary::new();
    gs.set("Type", Object::Name(b"ExtGState".to_vec()));
    gs.set("ca", util::real(opacity));
    gs.set("CA", util::real(opacity));
    let id = doc.add_object(gs);
    util::add_resource(doc, page, b"ExtGState", "OxiGS", Object::Reference(id))
}

/// Put `content` under the page's existing drawing.
fn prepend_content(doc: &mut Document, page_id: ObjectId, content: Vec<u8>) -> Result<()> {
    let existing: Vec<Object> = {
        let d = doc
            .get_dictionary(page_id)
            .map_err(|_| util::corrupt("PAGE", "a page object is missing"))?;
        match d.get(b"Contents") {
            Ok(Object::Reference(id)) => match doc.objects.get(id) {
                Some(Object::Array(a)) => a.clone(),
                _ => vec![Object::Reference(*id)],
            },
            Ok(Object::Array(a)) => a.clone(),
            _ => Vec::new(),
        }
    };
    let mut data = b"q\n".to_vec();
    data.extend_from_slice(&content);
    data.extend_from_slice(b"\nQ\n");
    let id = doc.add_object(util::compressed_stream(Dictionary::new(), data));
    let mut list = vec![Object::Reference(id)];
    list.extend(existing);
    doc.get_dictionary_mut(page_id)
        .map_err(|_| util::corrupt("PAGE", "a page object is missing"))?
        .set("Contents", list);
    Ok(())
}

/// Copy the first page of `src` into `doc` as a Form XObject. Returns its id
/// and its width and height.
fn import_first_page(
    ctx: &Ctx,
    doc: &mut Document,
    mut src: Document,
) -> Result<(ObjectId, f32, f32)> {
    crate::structure::renumber(&mut src, doc.max_id.saturating_add(1));
    let list = pages(ctx, &src)?;
    let first = list
        .first()
        .ok_or_else(|| util::corrupt("NO-PAGES", "the stamp has no pages"))?;
    let content = util::page_content(ctx, &src, first.id)?;
    let (b, _) = util::page_geometry(&src, first);
    let res = util::page_resources(&src, first)
        .cloned()
        .unwrap_or_default();
    doc.max_id = doc.max_id.max(src.max_id);
    for (id, obj) in std::mem::take(&mut src.objects) {
        doc.objects.insert(id, obj);
    }
    let mut form = fonts::form_xobject(b, res, content);
    form.dict.set(
        "Matrix",
        vec![
            1.into(),
            0.into(),
            0.into(),
            1.into(),
            util::real(-b[0]),
            util::real(-b[1]),
        ],
    );
    let id = doc.add_object(form);
    Ok((id, b[2] - b[0], b[3] - b[1]))
}

/// Add the embedded Unicode fonts to a page's resources; their names in face order.
fn add_fonts(doc: &mut Document, page: &PageRef, embedded: &Embedded) -> Result<Vec<Vec<u8>>> {
    embedded
        .fonts
        .iter()
        .map(|f| util::add_resource(doc, page, b"Font", "OxiU", f.clone()))
        .collect()
}

// ---------------------------------------------------------------- watermark

/// Options for `pdf.watermark`.
#[derive(ToolOptions, Debug)]
pub struct WatermarkOpts {
    /// Watermark text (ignored when an image or PDF is given as a second input)
    #[opt(positional, default = "CONFIDENTIAL")]
    text: String,
    /// Font size in points
    #[opt(default = 48.0, range = 1.0..=1000.0)]
    size: f32,
    /// Opacity, 0 (invisible) to 1 (opaque)
    #[opt(default = 0.3, range = 0.0..=1.0)]
    opacity: f32,
    /// Rotation in degrees, counter-clockwise
    #[opt(default = 45.0, range = -360.0..=360.0)]
    angle: f32,
    /// Colour: #rrggbb, r,g,b or a name
    #[opt(default = "gray")]
    color: String,
    /// Where to place it
    #[opt(default = "center", choices = ["center", "top", "bottom"])]
    position: String,
    /// Width of an image watermark as a fraction of the page width
    #[opt(default = 0.5, range = 0.01..=1.0)]
    scale: f32,
    /// Draw under the page content instead of over it
    behind: bool,
    /// Pages to mark, such as `1-3,7` (default all)
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.watermark`: text or image stamped on pages.
    Watermark {
        id: "pdf.watermark",
        summary: "Stamp a text watermark, or the first page of a second input (an image or PDF), on pages",
        signature: Signature::transform(PDF_KIND).many_in(),
        options: WatermarkOpts,
        run: watermark,
    }
}

fn watermark(ctx: &Ctx, inputs: Vec<Value>, o: WatermarkOpts) -> Result<Vec<Value>> {
    let mut inputs = inputs.into_iter();
    let first = inputs
        .next()
        .ok_or_else(|| OxiError::internal("no input"))?
        .into_blob()?;
    let stamp = match inputs.next() {
        Some(v) => Some(load(ctx, &v.into_blob()?.data)?),
        None => None,
    };
    if inputs.next().is_some() {
        ctx.warn(
            "W-PDF-EXTRA-INPUTS",
            "only the first two inputs are used: the document and the stamp",
        );
    }
    let color = parse_color(&o.color)?;
    let mut doc = load(ctx, &first.data)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let form = match stamp {
        Some(s) => Some(import_first_page(ctx, &mut doc, s)?),
        None => None,
    };
    // Text WinAnsi cannot encode is set in embedded Unicode fonts; plain
    // Latin keeps the standard Helvetica path.
    let unicode = if form.is_none() && unifont::needs_unicode(&o.text) {
        let mut u = UnicodeText::new(ctx, 700)?;
        let laid = u.layout(ctx, &o.text, o.size);
        let embedded = u.embed_fonts(ctx, &mut doc)?;
        Some((u, laid, embedded))
    } else {
        None
    };
    let font = if unicode.is_none() {
        Some(fonts::add_helvetica(&mut doc, true))
    } else {
        None
    };
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(page) = all.get(i) else { continue };
        let (b, rot) = util::page_geometry(&doc, page);
        let (m, w, h) = display_matrix(b, rot);
        let gs = opacity_state(&mut doc, page, o.opacity)?;
        let cy = match o.position.as_str() {
            "top" => h * 0.85,
            "bottom" => h * 0.15,
            _ => h / 2.0,
        };
        let mut c = format!("q\n{}/{} gs\n", cm(&m), String::from_utf8_lossy(&gs));
        match form {
            Some((fid, fw, fh)) => {
                let name = util::add_resource(
                    &mut doc,
                    page,
                    b"XObject",
                    "OxiWm",
                    Object::Reference(fid),
                )?;
                let s = (w * o.scale / fw.max(1.0)).min(h * 0.9 / fh.max(1.0));
                let (sw, sh) = (fw * s, fh * s);
                let (rs, rc) = o.angle.to_radians().sin_cos();
                // Rotate about the stamp's centre.
                let (ox, oy) = (-sw / 2.0, -sh / 2.0);
                let tx = w / 2.0 + ox * rc - oy * rs;
                let ty = cy + ox * rs + oy * rc;
                c.push_str(&cm(&[s * rc, s * rs, -s * rs, s * rc, tx, ty]));
                c.push_str(&format!("/{} Do\n", String::from_utf8_lossy(&name)));
            }
            None => {
                let tw = match &unicode {
                    Some((_, laid, _)) => laid.width,
                    None => text_width(&o.text, o.size),
                };
                let (rs, rc) = o.angle.to_radians().sin_cos();
                let (ox, oy) = (-tw / 2.0, -o.size * 0.35);
                let tx = w / 2.0 + ox * rc - oy * rs;
                let ty = cy + ox * rs + oy * rc;
                c.push_str(&format!("{} rg\n", rgb(color)));
                match (&unicode, &font) {
                    (Some((u, laid, embedded)), _) => {
                        let names = add_fonts(&mut doc, page, embedded)?;
                        c.push_str(&u.ops(laid, &names, tx, ty, o.angle));
                    }
                    (None, Some(font)) => {
                        let name =
                            util::add_resource(&mut doc, page, b"Font", "OxiF", font.clone())?;
                        c.push_str(&text_ops(&name, o.size, tx, ty, o.angle, &o.text));
                    }
                    (None, None) => {}
                }
            }
        }
        c.push_str("Q\n");
        if o.behind {
            prepend_content(&mut doc, page.id, c.into_bytes())?;
        } else {
            util::append_content(&mut doc, page.id, c.into_bytes())?;
        }
    }
    output(ctx, &mut doc, first.name)
}

// ---------------------------------------------------------------- page numbers

/// Options for `pdf.page-numbers`.
#[derive(ToolOptions, Debug)]
pub struct PageNumbersOpts {
    /// Label format; `{n}` is the page number and `{total}` the page count
    #[opt(positional, default = "{n}")]
    format: String,
    /// Where on the page
    #[opt(default = "bottom-center", choices = ["bottom-center", "bottom-right", "bottom-left", "top-center", "top-right", "top-left"])]
    position: String,
    /// Font size in points
    #[opt(default = 10.0, range = 1.0..=200.0)]
    size: f32,
    /// Distance from the page edge in points
    #[opt(default = 24.0, range = 0.0..=500.0)]
    margin: f32,
    /// Number of the first numbered page
    #[opt(default = 1, range = -100000..=100000)]
    start: i64,
    /// Colour: #rrggbb, r,g,b or a name
    #[opt(default = "black")]
    color: String,
    /// Pages to number, such as `2-` (default all)
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.page-numbers`: add page labels.
    PageNumbers {
        id: "pdf.page-numbers",
        summary: "Add page numbers",
        signature: Signature::transform(PDF_KIND),
        options: PageNumbersOpts,
        run: page_numbers,
    }
}

fn page_numbers(ctx: &Ctx, inputs: Vec<Value>, o: PageNumbersOpts) -> Result<Vec<Value>> {
    let color = parse_color(&o.color)?;
    let (mut doc, name) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let total = picks.len() as i64 + o.start - 1;
    let label_of = |k: usize| {
        let n = o.start.saturating_add(k as i64);
        o.format
            .replace("{n}", &n.to_string())
            .replace("{total}", &total.to_string())
    };
    // Labels WinAnsi cannot encode are set in embedded Unicode fonts; plain
    // Latin keeps the standard Helvetica path.
    let unicode = if unifont::needs_unicode(&o.format) {
        let mut u = UnicodeText::new(ctx, 400)?;
        let mut laid = Vec::with_capacity(picks.len());
        for k in 0..picks.len() {
            ctx.check_cancelled()?;
            laid.push(u.layout(ctx, &label_of(k), o.size));
        }
        let embedded = u.embed_fonts(ctx, &mut doc)?;
        Some((u, laid, embedded))
    } else {
        None
    };
    let font = if unicode.is_none() {
        Some(fonts::add_helvetica(&mut doc, false))
    } else {
        None
    };
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(page) = all.get(i) else { continue };
        let label = label_of(k);
        let (b, rot) = util::page_geometry(&doc, page);
        let (m, w, h) = display_matrix(b, rot);
        let tw = match &unicode {
            Some((_, laid, _)) => laid.get(k).map_or(0.0, |l| l.width),
            None => text_width(&label, o.size),
        };
        let x = match o.position.as_str() {
            p if p.ends_with("right") => w - o.margin - tw,
            p if p.ends_with("left") => o.margin,
            _ => (w - tw) / 2.0,
        };
        let y = if o.position.starts_with("top") {
            h - o.margin - o.size
        } else {
            o.margin
        };
        let text = match (&unicode, &font) {
            (Some((u, laid, embedded)), _) => {
                let names = add_fonts(&mut doc, page, embedded)?;
                match laid.get(k) {
                    Some(l) => u.ops(l, &names, x, y, 0.0),
                    None => String::new(),
                }
            }
            (None, Some(font)) => {
                let fname = util::add_resource(&mut doc, page, b"Font", "OxiF", font.clone())?;
                text_ops(&fname, o.size, x, y, 0.0, &label)
            }
            (None, None) => String::new(),
        };
        let c = format!("q\n{}{} rg\n{}Q\n", cm(&m), rgb(color), text);
        util::append_content(&mut doc, page.id, c.into_bytes())?;
    }
    output(ctx, &mut doc, name)
}

// ---------------------------------------------------------------- redact

/// Options for `pdf.redact`.
#[derive(ToolOptions, Debug)]
pub struct RedactOpts {
    /// Text to remove wherever it appears (exact substring)
    #[opt(positional)]
    text: Option<String>,
    /// Match the text without regard to case
    ignore_case: bool,
    /// Areas to remove, each x,y,w,h in points from the bottom-left (repeatable)
    rect: Vec<String>,
    /// Pages the areas and text apply to, such as `1-3` (default all)
    pages: Option<String>,
    /// Colour of the boxes drawn over removed content
    #[opt(default = "black")]
    color: String,
}

pdf_tool! {
    /// `pdf.redact`: true removal of text and images.
    Redact {
        id: "pdf.redact",
        summary: "Redact: remove text and images inside areas or matching text from the content, then draw boxes",
        signature: Signature::transform(PDF_KIND),
        options: RedactOpts,
        run: redact,
        cost: oxi_core::Cost::LOSSY,
    }
}

pub(crate) fn overlaps(a: &Rect, b: &Rect) -> bool {
    a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
}

fn inside(r: &Rect, (x, y): (f32, f32)) -> bool {
    x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]
}

/// Character ranges of `needle` in `hay` (by char index).
fn find_matches(hay: &str, needle: &str, ignore_case: bool) -> Vec<(usize, usize)> {
    let norm = |s: &str| -> Vec<char> {
        if ignore_case {
            s.chars()
                .map(|c| c.to_lowercase().next().unwrap_or(c))
                .collect()
        } else {
            s.chars().collect()
        }
    };
    let (h, n) = (norm(hay), norm(needle));
    if n.is_empty() || h.len() < n.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i + n.len() <= h.len() {
        if h.get(i..i + n.len()) == Some(n.as_slice()) {
            out.push((i, i + n.len()));
            i += n.len();
        } else {
            i += 1;
        }
    }
    out
}

/// `hay` without `needle`, or `None` when it is not there.
fn cut_matches(hay: &str, needle: &str, ignore_case: bool) -> Option<String> {
    let found = find_matches(hay, needle, ignore_case);
    if found.is_empty() {
        return None;
    }
    Some(
        hay.chars()
            .enumerate()
            .filter(|(i, _)| !found.iter().any(|(a, b)| (*a..*b).contains(i)))
            .map(|(_, c)| c)
            .collect(),
    )
}

fn rewrite_show(
    op: &Operation,
    removed: &BTreeMap<(usize, usize), f32>,
    code_len: usize,
) -> Vec<Operation> {
    let elements: Vec<Object> = match op.operator.as_str() {
        "TJ" => match op.operands.first() {
            Some(Object::Array(a)) => a.clone(),
            _ => Vec::new(),
        },
        _ => op.operands.last().cloned().into_iter().collect(),
    };
    let mut out: Vec<Object> = Vec::new();
    let push_adj = |out: &mut Vec<Object>, v: f32| {
        if let Some(last) = out.last_mut()
            && let Some(prev) = util::num(last)
        {
            *last = util::real(prev + v);
            return;
        }
        out.push(util::real(v));
    };
    for (e, obj) in elements.into_iter().enumerate() {
        match obj {
            Object::String(bytes, fmt) => {
                let mut current = Vec::new();
                for (ci, code) in bytes.chunks(code_len.max(1)).enumerate() {
                    match removed.get(&(e, ci)) {
                        Some(adv) => {
                            if !current.is_empty() {
                                out.push(Object::String(std::mem::take(&mut current), fmt));
                            }
                            push_adj(&mut out, -adv);
                        }
                        None => current.extend_from_slice(code),
                    }
                }
                if !current.is_empty() {
                    out.push(Object::String(current, fmt));
                }
            }
            other => match util::num(&other) {
                Some(v) => push_adj(&mut out, v),
                None => out.push(other),
            },
        }
    }
    let show = Operation::new("TJ", vec![Object::Array(out)]);
    match op.operator.as_str() {
        "'" => vec![Operation::new("T*", vec![]), show],
        "\"" => vec![
            Operation::new("Tw", op.operands.first().cloned().into_iter().collect()),
            Operation::new("Tc", op.operands.get(1).cloned().into_iter().collect()),
            Operation::new("T*", vec![]),
            show,
        ],
        _ => vec![show],
    }
}

/// Glyphs removed from one show operator: `(element, code index)` to advance.
type Removed = BTreeMap<(usize, usize), f32>;

/// Redact one page. Returns the number of glyphs, images and annotations
/// removed; XObjects no longer drawn there go into `gone`.
#[allow(clippy::too_many_arguments)]
fn redact_page(
    ctx: &Ctx,
    doc: &mut Document,
    page: &PageRef,
    rects: &[Rect],
    text: Option<(&str, bool)>,
    cut: Option<redact::Cut>,
    color: [f32; 3],
    gone: &mut BTreeSet<ObjectId>,
    wipe: &mut BTreeSet<ObjectId>,
) -> Result<usize> {
    let scan = interp::scan_page(ctx, doc, page, true)?;
    let mut boxes: Vec<Rect> = rects.to_vec();
    let mut doomed: BTreeSet<usize> = BTreeSet::new();
    if let Some((needle, ignore_case)) = text {
        let all: Vec<usize> = (0..scan.glyphs.len()).collect();
        for seg in layout::segments(&scan.glyphs, &all) {
            for (a, b) in find_matches(&seg.text, needle, ignore_case) {
                let glyphs: Vec<usize> = seg
                    .chars
                    .get(a..b)
                    .unwrap_or_default()
                    .iter()
                    .flatten()
                    .copied()
                    .collect();
                let mut bb = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
                for &g in &glyphs {
                    if let Some(gl) = scan.glyphs.get(g) {
                        let r = gl.bbox();
                        bb = [
                            bb[0].min(r[0]),
                            bb[1].min(r[1]),
                            bb[2].max(r[2]),
                            bb[3].max(r[3]),
                        ];
                    }
                    doomed.insert(g);
                }
                if bb[0] < bb[2] {
                    boxes.push([bb[0] - 0.5, bb[1] - 0.5, bb[2] + 0.5, bb[3] + 0.5]);
                }
            }
        }
    }
    for (i, g) in scan.glyphs.iter().enumerate() {
        if boxes.iter().any(|b| inside(b, g.center())) {
            doomed.insert(i);
        }
    }
    // Operations to drop: images in a box, forms holding doomed content.
    let mut drop_ops: BTreeSet<usize> = BTreeSet::new();
    let mut removed = 0usize;
    for img in &scan.images {
        if boxes.iter().any(|b| overlaps(b, &img.bbox)) {
            drop_ops.insert(img.op);
            removed += 1;
            ctx.warn(
                "W-PDF-REDACT-IMAGE",
                "an image overlapping a redaction area was removed whole",
            );
        }
    }
    let mut by_op: BTreeMap<usize, (Removed, usize)> = BTreeMap::new();
    for &i in &doomed {
        let Some(g) = scan.glyphs.get(i) else {
            continue;
        };
        removed += 1;
        if g.in_form {
            drop_ops.insert(g.op);
            continue;
        }
        let entry = by_op
            .entry(g.op)
            .or_insert_with(|| (BTreeMap::new(), usize::from(g.code_len)));
        entry.0.insert((g.elem, g.code_index), g.tj_adv);
    }
    if drop_ops
        .iter()
        .any(|op| scan.forms.iter().any(|f| f.op == *op))
    {
        ctx.warn(
            "W-PDF-REDACT-FORM",
            "a form XObject holding redacted content was removed whole",
        );
    }
    // Annotations and form widgets under a box, or holding the text.
    removed += redact::annotations(ctx, doc, page, &mut boxes, cut, wipe);
    let hidden_copy = |o: &Object| {
        o.as_dict()
            .is_ok_and(|d| redact::COPIES.iter().any(|k| d.has(k)))
    };
    if removed == 0
        && boxes.is_empty()
        && !scan
            .ops
            .iter()
            .any(|op| op.operands.iter().any(hidden_copy))
    {
        return Ok(0);
    }
    let mut new_ops: Vec<Operation> = Vec::with_capacity(scan.ops.len());
    for (i, op) in scan.ops.iter().enumerate() {
        if drop_ops.contains(&i) {
            continue;
        }
        if let Some((codes, code_len)) = by_op.get(&i) {
            new_ops.extend(rewrite_show(op, codes, *code_len));
            continue;
        }
        let mut op = op.clone();
        if op.operator == "BDC" || op.operator == "DP" {
            // Marked-content properties can carry a copy of the text.
            for operand in &mut op.operands {
                if let Object::Dictionary(d) = operand {
                    for key in redact::COPIES {
                        d.remove(key);
                    }
                }
            }
        }
        new_ops.push(op);
    }
    let encoded = Content {
        operations: new_ops.clone(),
    }
    .encode()
    .map_err(util::write_err)?;
    util::set_page_content(doc, page.id, encoded)?;
    // Forget XObjects no longer drawn on this page.
    let used: BTreeSet<Vec<u8>> = new_ops
        .iter()
        .filter(|o| o.operator == "Do")
        .filter_map(|o| {
            o.operands
                .first()
                .and_then(|n| n.as_name().ok())
                .map(<[u8]>::to_vec)
        })
        .collect();
    gone.extend(
        scan.images
            .iter()
            .chain(&scan.forms)
            .filter(|x| drop_ops.contains(&x.op))
            .filter_map(|x| x.id),
    );
    if !drop_ops.is_empty() {
        util::privatize_resources(doc, page, b"XObject")?;
        if let Ok(Object::Dictionary(res)) = doc
            .get_dictionary_mut(page.id)
            .and_then(|d| d.get_mut(b"Resources"))
            && let Ok(Object::Dictionary(x)) = res.get_mut(b"XObject")
        {
            let names: Vec<Vec<u8>> = x
                .iter()
                .map(|(k, _)| k.clone())
                .filter(|k| !used.contains(k))
                .collect();
            for n in names {
                x.remove(&n);
            }
        }
    }
    let mut cover = format!("{} rg\n", rgb(color));
    for b in &boxes {
        cover.push_str(&format!(
            "{} {} {} {} re f\n",
            fmt_num(b[0]),
            fmt_num(b[1]),
            fmt_num(b[2] - b[0]),
            fmt_num(b[3] - b[1])
        ));
    }
    util::append_content(doc, page.id, cover.into_bytes())?;
    Ok(removed)
}

fn redact(ctx: &Ctx, inputs: Vec<Value>, o: RedactOpts) -> Result<Vec<Value>> {
    let rects: Vec<Rect> = o
        .rect
        .iter()
        .map(|r| parse_rect(r))
        .collect::<Result<_>>()?;
    let text = o.text.as_deref().filter(|t| !t.is_empty());
    if rects.is_empty() && text.is_none() {
        return Err(usage(
            "OPTION",
            "give text to redact or at least one --rect x,y,w,h",
        ));
    }
    let color = parse_color(&o.color)?;
    let (mut doc, name) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let mut total = 0;
    let ignore_case = o.ignore_case;
    let cut = text.map(|needle| move |s: &str| cut_matches(s, needle, ignore_case));
    let cut: Option<redact::Cut> = cut.as_ref().map(|f| f as redact::Cut);
    let mut gone = BTreeSet::new();
    let mut wipe = BTreeSet::new();
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(page) = all.get(i) else { continue };
        total += redact_page(
            ctx,
            &mut doc,
            page,
            &rects,
            text.map(|t| (t, ignore_case)),
            cut,
            color,
            &mut gone,
            &mut wipe,
        )
        .map_err(|e| e.at_page(i as u64 + 1))?;
    }
    if let Some(cut) = cut {
        let found = redact::matching_fields(ctx, &doc, cut)?;
        total += found.len();
        wipe.extend(found);
    }
    for field in wipe {
        redact::wipe_field(&mut doc, field);
    }
    redact::copies(ctx, &mut doc, cut);
    // Another page's shared resources can keep a removed image alive.
    if !gone.is_empty() {
        for page in &all {
            ctx.check_cancelled()?;
            let scan = interp::scan_page(ctx, &doc, page, true)?;
            for x in scan.images.iter().chain(&scan.forms) {
                if let Some(id) = x.id {
                    gone.remove(&id);
                }
            }
        }
        redact::forget(&mut doc, &gone);
    }
    ctx.warn(
        "W-PDF-REDACT-UNSEARCHED",
        if text.is_some() {
            "text inside images, vector drawings and attached files was not searched"
        } else {
            "only the given areas were redacted; the title, bookmarks, metadata and attached files were not searched"
        },
    );
    if total == 0 {
        ctx.warn(
            "W-PDF-REDACT-NOTHING",
            "nothing matched; boxes were drawn but no content was removed",
        );
    }
    // Old content streams and unused objects must not survive in the file.
    doc.prune_objects();
    output(ctx, &mut doc, name)
}

// ---------------------------------------------------------------- annotate

/// Options for `pdf.annotate`.
#[derive(ToolOptions, Debug)]
pub struct AnnotateOpts {
    /// Kind of annotation
    #[opt(default = "note", choices = ["note", "freetext", "highlight", "underline", "strikeout", "square"])]
    kind: String,
    /// Page to annotate (1-based)
    #[opt(default = 1, range = 1..=1000000)]
    page: u32,
    /// Area as x,y,w,h in points from the bottom-left
    #[opt(required)]
    rect: String,
    /// Text of the annotation
    #[opt(positional)]
    text: Option<String>,
    /// Colour: #rrggbb, r,g,b or a name
    #[opt(default = "yellow")]
    color: String,
    /// Author shown by viewers
    author: Option<String>,
}

pdf_tool! {
    /// `pdf.annotate`: add an annotation.
    Annotate {
        id: "pdf.annotate",
        summary: "Add an annotation (note, free text, highlight, underline, strike-out or box)",
        signature: Signature::transform(PDF_KIND),
        options: AnnotateOpts,
        run: annotate,
    }
}

fn annotate(ctx: &Ctx, inputs: Vec<Value>, o: AnnotateOpts) -> Result<Vec<Value>> {
    let r = parse_rect(&o.rect)?;
    let color = parse_color(&o.color)?;
    let (mut doc, name) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let page = all
        .get((o.page as usize).saturating_sub(1))
        .ok_or_else(|| {
            usage(
                "PAGE-RANGE",
                format!("the document has {} pages", all.len()),
            )
        })?
        .clone();
    let subtype: &[u8] = match o.kind.as_str() {
        "freetext" => b"FreeText",
        "highlight" => b"Highlight",
        "underline" => b"Underline",
        "strikeout" => b"StrikeOut",
        "square" => b"Square",
        _ => b"Text",
    };
    let mut a = Dictionary::new();
    a.set("Type", Object::Name(b"Annot".to_vec()));
    a.set("Subtype", Object::Name(subtype.to_vec()));
    a.set("Rect", r.iter().map(|v| util::real(*v)).collect::<Vec<_>>());
    a.set(
        "C",
        color.iter().map(|v| util::real(*v)).collect::<Vec<_>>(),
    );
    a.set("F", 4);
    a.set("P", Object::Reference(page.id));
    if let Some(t) = &o.text {
        a.set("Contents", util::text_string(t));
    }
    if let Some(au) = &o.author {
        a.set("T", util::text_string(au));
    }
    if !ctx.deterministic || ctx.now_epoch != 0 {
        a.set("M", util::text_string(&util::pdf_date(ctx.now_epoch)));
    }
    let (w, h) = (r[2] - r[0], r[3] - r[1]);
    let ap: Option<String> = match o.kind.as_str() {
        "highlight" => {
            a.set(
                "QuadPoints",
                [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]]
                    .iter()
                    .map(|v| util::real(*v))
                    .collect::<Vec<_>>(),
            );
            Some(format!(
                "/GS0 gs {} rg 0 0 {} {} re f\n",
                rgb(color),
                fmt_num(w),
                fmt_num(h)
            ))
        }
        "underline" | "strikeout" => {
            a.set(
                "QuadPoints",
                [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]]
                    .iter()
                    .map(|v| util::real(*v))
                    .collect::<Vec<_>>(),
            );
            let y = if o.kind == "underline" { 1.0 } else { h / 2.0 };
            Some(format!(
                "{} RG 1 w 0 {} m {} {} l S\n",
                rgb(color),
                fmt_num(y),
                fmt_num(w),
                fmt_num(y)
            ))
        }
        "square" => Some(format!(
            "{} RG 1 w 0.5 0.5 {} {} re S\n",
            rgb(color),
            fmt_num(w - 1.0),
            fmt_num(h - 1.0)
        )),
        "freetext" => {
            a.set("DA", Object::string_literal("/Helv 12 Tf 0 g"));
            let t = o.text.clone().unwrap_or_default();
            Some(format!(
                "0 g BT /Helv 12 Tf 2 {} Td {} Tj ET\n",
                fmt_num((h - 12.0).max(2.0)),
                literal(&winansi(&t))
            ))
        }
        _ => {
            a.set("Name", Object::Name(b"Comment".to_vec()));
            None
        }
    };
    if let Some(content) = ap {
        let mut res = Dictionary::new();
        let mut f = Dictionary::new();
        f.set("Helv", fonts::add_helvetica(&mut doc, false));
        res.set("Font", f);
        let mut gs = Dictionary::new();
        let mut g0 = Dictionary::new();
        g0.set("Type", Object::Name(b"ExtGState".to_vec()));
        g0.set("ca", util::real(0.4));
        g0.set("BM", Object::Name(b"Multiply".to_vec()));
        gs.set("GS0", g0);
        res.set("ExtGState", gs);
        let mut form = fonts::form_xobject([0.0, 0.0, w, h], res, content.into_bytes());
        form.dict.set(
            "Matrix",
            vec![1.into(), 0.into(), 0.into(), 1.into(), 0.into(), 0.into()],
        );
        let fid = doc.add_object(form);
        let mut apd = Dictionary::new();
        apd.set("N", Object::Reference(fid));
        a.set("AP", apd);
    }
    let aid = doc.add_object(a);
    add_annotation(&mut doc, page.id, aid)?;
    ctx.progress(1, 1, "page");
    output(ctx, &mut doc, name)
}

fn add_annotation(doc: &mut Document, page_id: ObjectId, annot: ObjectId) -> Result<()> {
    let existing = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| get_array(doc, d, b"Annots"))
        .map(<[Object]>::to_vec)
        .unwrap_or_default();
    let mut list = existing;
    list.push(Object::Reference(annot));
    doc.get_dictionary_mut(page_id)
        .map_err(|_| util::corrupt("PAGE", "a page object is missing"))?
        .set("Annots", list);
    Ok(())
}

// ---------------------------------------------------------------- sign-visual

/// Options for `pdf.sign-visual`.
#[derive(ToolOptions, Debug)]
pub struct SignVisualOpts {
    /// Name of the signer
    #[opt(positional, required)]
    name: String,
    /// Reason for signing
    reason: Option<String>,
    /// Place of signing
    location: Option<String>,
    /// Date text (default: today, from the run's clock)
    date: Option<String>,
    /// Page to stamp (1-based; default the last page)
    #[opt(range = 1..=1000000)]
    page: Option<u32>,
    /// Stamp area as x,y,w,h in points (default bottom right)
    rect: Option<String>,
}

pdf_tool! {
    /// `pdf.sign-visual`: a visible signature stamp (not cryptographic).
    SignVisual {
        id: "pdf.sign-visual",
        summary: "Stamp a visible signature block (NOT a cryptographic signature; proves nothing about the signer)",
        signature: Signature::transform(PDF_KIND).many_in(),
        options: SignVisualOpts,
        run: sign_visual,
    }
}

fn sign_visual(ctx: &Ctx, inputs: Vec<Value>, o: SignVisualOpts) -> Result<Vec<Value>> {
    let mut inputs = inputs.into_iter();
    let first = inputs
        .next()
        .ok_or_else(|| OxiError::internal("no input"))?
        .into_blob()?;
    let stamp = match inputs.next() {
        Some(v) => Some(load(ctx, &v.into_blob()?.data)?),
        None => None,
    };
    let mut doc = load(ctx, &first.data)?;
    let all = pages(ctx, &doc)?;
    let index = match o.page {
        Some(p) => (p as usize).saturating_sub(1),
        None => all.len().saturating_sub(1),
    };
    let page = all
        .get(index)
        .ok_or_else(|| {
            usage(
                "PAGE-RANGE",
                format!("the document has {} pages", all.len()),
            )
        })?
        .clone();
    let (b, rot) = util::page_geometry(&doc, &page);
    let (m, w, _) = display_matrix(b, rot);
    let r = match o.rect.as_deref() {
        Some(s) => parse_rect(s)?,
        None => [w - 36.0 - 200.0, 36.0, w - 36.0, 36.0 + 64.0],
    };
    let (rw, rh) = (r[2] - r[0], r[3] - r[1]);
    let date = o
        .date
        .clone()
        .unwrap_or_else(|| util::iso_date(ctx.now_epoch).chars().take(10).collect());
    let font = fonts::add_helvetica(&mut doc, false);
    let bold = fonts::add_helvetica(&mut doc, true);
    let f = util::add_resource(&mut doc, &page, b"Font", "OxiF", font)?;
    let fb = util::add_resource(&mut doc, &page, b"Font", "OxiF", bold)?;
    let mut c = format!("q\n{}", cm(&m));
    c.push_str(&format!(
        "0.1 0.2 0.5 RG 1 w {} {} {} {} re S\n",
        fmt_num(r[0]),
        fmt_num(r[1]),
        fmt_num(rw),
        fmt_num(rh)
    ));
    let mut text_x = r[0] + 6.0;
    if let Some(s) = stamp {
        let (fid, fw, fh) = import_first_page(ctx, &mut doc, s)?;
        let name = util::add_resource(
            &mut doc,
            &page,
            b"XObject",
            "OxiSig",
            Object::Reference(fid),
        )?;
        let s = ((rh - 8.0) / fh.max(1.0)).min(rw * 0.4 / fw.max(1.0));
        c.push_str(&format!(
            "q {} 0 0 {} {} {} cm /{} Do Q\n",
            fmt_num(s),
            fmt_num(s),
            fmt_num(r[0] + 4.0),
            fmt_num(r[1] + 4.0),
            String::from_utf8_lossy(&name)
        ));
        text_x += fw * s + 4.0;
    }
    let lines: Vec<(bool, String)> = [
        Some((true, format!("Signed by {}", o.name))),
        Some((false, format!("Date: {date}"))),
        o.reason.as_ref().map(|t| (false, format!("Reason: {t}"))),
        o.location
            .as_ref()
            .map(|t| (false, format!("Location: {t}"))),
    ]
    .into_iter()
    .flatten()
    .collect();
    let size = ((rh - 8.0) / lines.len().max(1) as f32 / 1.25).clamp(4.0, 12.0);
    c.push_str("0.1 0.2 0.5 rg\n");
    for (k, (is_bold, line)) in lines.iter().enumerate() {
        let y = r[3] - 4.0 - size * 1.2 * (k as f32 + 1.0) + size * 0.2;
        c.push_str(&text_ops(
            if *is_bold { &fb } else { &f },
            size,
            text_x,
            y,
            0.0,
            line,
        ));
    }
    c.push_str("Q\n");
    util::append_content(&mut doc, page.id, c.into_bytes())?;
    ctx.warn(
        "W-PDF-NOT-CRYPTOGRAPHIC",
        "pdf.sign-visual only draws a signature block; it is not a digital signature and proves nothing",
    );
    ctx.progress(1, 1, "page");
    output(ctx, &mut doc, first.name)
}

// ---------------------------------------------------------------- forms

/// A terminal form field.
pub(crate) struct Field {
    pub(crate) id: ObjectId,
    name: String,
    kind: Vec<u8>,
    flags: i64,
    widgets: Vec<ObjectId>,
}

/// Every terminal field of the AcroForm, with cycle and depth guards.
pub(crate) fn fields(ctx: &Ctx, doc: &Document) -> Result<Vec<Field>> {
    let Some(roots) = doc
        .catalog()
        .ok()
        .and_then(|c| get_dict(doc, c, b"AcroForm"))
        .and_then(|af| get_array(doc, af, b"Fields"))
    else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    let mut stack: Vec<(ObjectId, String, Vec<u8>, i64, u32)> = roots
        .iter()
        .rev()
        .filter_map(|o| o.as_reference().ok())
        .map(|id| (id, String::new(), Vec::new(), 0, 0))
        .collect();
    while let Some((id, parent, kind, flags, depth)) = stack.pop() {
        ctx.limits.check_depth(depth)?;
        if !seen.insert(id) {
            continue;
        }
        ctx.limits.check_entries(seen.len() as u64)?;
        let Ok(d) = doc.get_dictionary(id) else {
            continue;
        };
        let part = d.get(b"T").ok().and_then(|t| util::text_of(doc, t));
        let name = match (&part, parent.is_empty()) {
            (Some(p), true) => p.clone(),
            (Some(p), false) => format!("{parent}.{p}"),
            (None, _) => parent.clone(),
        };
        let kind = get_name(doc, d, b"FT").map(<[u8]>::to_vec).unwrap_or(kind);
        let flags = get(doc, d, b"Ff")
            .and_then(|o| o.as_i64().ok())
            .unwrap_or(flags);
        let kids: Vec<ObjectId> = get_array(doc, d, b"Kids")
            .unwrap_or_default()
            .iter()
            .filter_map(|k| k.as_reference().ok())
            .collect();
        let field_kids: Vec<ObjectId> = kids
            .iter()
            .copied()
            .filter(|k| doc.get_dictionary(*k).is_ok_and(|kd| kd.has(b"T")))
            .collect();
        if field_kids.is_empty() {
            let mut widgets = kids;
            if get_name(doc, d, b"Subtype") == Some(b"Widget".as_slice()) || widgets.is_empty() {
                widgets.insert(0, id);
            }
            out.push(Field {
                id,
                name,
                kind,
                flags,
                widgets,
            });
        } else {
            for k in field_kids.into_iter().rev() {
                stack.push((k, name.clone(), kind.clone(), flags, depth + 1));
            }
        }
    }
    Ok(out)
}

/// Parse `{"a": "1"}` or `a=1; b=2` into pairs.
fn parse_values(s: &str) -> Result<Vec<(String, String)>> {
    let t = s.trim();
    if t.starts_with('{') {
        let v: serde_json::Value = serde_json::from_str(t)
            .map_err(|e| usage("OPTION", format!("form values are not valid JSON: {e}")))?;
        let obj = v
            .as_object()
            .ok_or_else(|| usage("OPTION", "form values must be a JSON object"))?;
        return Ok(obj
            .iter()
            .map(|(k, v)| {
                let text = match v {
                    serde_json::Value::String(s) => s.clone(),
                    serde_json::Value::Null => String::new(),
                    other => other.to_string(),
                };
                (k.clone(), text)
            })
            .collect());
    }
    t.split([';', '\n'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| {
            p.split_once('=')
                .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
                .ok_or_else(|| usage("OPTION", format!("`{p}` is not key=value")))
        })
        .collect()
}

/// On-state names of a widget's appearance.
fn on_states(doc: &Document, widget: &Dictionary) -> Vec<Vec<u8>> {
    get_dict(doc, widget, b"AP")
        .and_then(|ap| get_dict(doc, ap, b"N"))
        .map(|n| {
            n.iter()
                .map(|(k, _)| k.clone())
                .filter(|k| k != b"Off")
                .collect()
        })
        .unwrap_or_default()
}

/// A text appearance stream for a widget.
fn text_appearance(
    doc: &mut Document,
    widget: ObjectId,
    value: &str,
    multiline: bool,
) -> Result<()> {
    let (rect, da) = {
        let d = doc
            .get_dictionary(widget)
            .map_err(|_| util::corrupt("FORM", "a form widget is missing"))?;
        (
            util::rect_of(doc, d.get(b"Rect").ok()).unwrap_or([0.0, 0.0, 100.0, 20.0]),
            d.get(b"DA").ok().and_then(|o| util::text_of(doc, o)),
        )
    };
    let (w, h) = (rect[2] - rect[0], rect[3] - rect[1]);
    let size = da
        .as_deref()
        .and_then(|da| {
            let toks: Vec<&str> = da.split_whitespace().collect();
            toks.iter()
                .position(|t| *t == "Tf")
                .and_then(|i| i.checked_sub(1))
                .and_then(|i| toks.get(i))
                .and_then(|s| s.parse::<f32>().ok())
        })
        .filter(|s| *s > 0.0)
        .unwrap_or_else(|| (h * 0.7).clamp(4.0, 12.0));
    let mut c = String::from("/Tx BMC\nq\nBT\n/Helv ");
    c.push_str(&format!("{} Tf 0 g\n", fmt_num(size)));
    let lines: Vec<&str> = if multiline {
        value.split('\n').collect()
    } else {
        vec![value]
    };
    let top = if multiline {
        h - 2.0 - size
    } else {
        (h - size * 0.7) / 2.0
    };
    c.push_str(&format!("2 {} Td\n", fmt_num(top)));
    for (k, line) in lines.iter().enumerate() {
        if k > 0 {
            c.push_str(&format!("0 {} Td\n", fmt_num(-size * 1.15)));
        }
        c.push_str(&format!("{} Tj\n", literal(&winansi(line))));
    }
    c.push_str("ET\nQ\nEMC\n");
    let mut res = Dictionary::new();
    let mut fd = Dictionary::new();
    fd.set("Helv", fonts::add_helvetica(doc, false));
    res.set("Font", fd);
    let form = fonts::form_xobject([0.0, 0.0, w, h], res, c.into_bytes());
    let fid = doc.add_object(form);
    let mut ap = Dictionary::new();
    ap.set("N", Object::Reference(fid));
    if let Ok(d) = doc.get_dictionary_mut(widget) {
        d.set("AP", ap);
    }
    Ok(())
}

/// Options for `pdf.fill-form`.
#[derive(ToolOptions, Debug)]
pub struct FillFormOpts {
    /// Field values: a JSON object, or `name=value` pairs separated by `;` or new lines
    #[opt(positional, required)]
    values: String,
    /// Flatten the form after filling it
    flatten: bool,
}

pdf_tool! {
    /// `pdf.fill-form`: set AcroForm field values.
    FillForm {
        id: "pdf.fill-form",
        summary: "Fill AcroForm fields from a JSON object or name=value pairs",
        signature: Signature::transform(PDF_KIND),
        options: FillFormOpts,
        run: fill_form,
    }
}

fn truthy(v: &str) -> bool {
    matches!(
        v.to_ascii_lowercase().as_str(),
        "true" | "yes" | "on" | "1" | "x" | "checked"
    )
}

fn fill_form(ctx: &Ctx, inputs: Vec<Value>, o: FillFormOpts) -> Result<Vec<Value>> {
    let values = parse_values(&o.values)?;
    let (mut doc, name) = load_input(ctx, inputs)?;
    let all = fields(ctx, &doc)?;
    if all.is_empty() {
        return Err(usage("NO-FORM", "the PDF has no form fields")
            .with_hint("check the file with `oxi pdf metadata` or `oxi probe`"));
    }
    let total = values.len();
    for (k, (key, value)) in values.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, total as u64, "entry");
        let Some(field) = all.iter().find(|f| &f.name == key) else {
            ctx.warn(
                "W-PDF-FIELD-UNKNOWN",
                format!("the form has no field named `{key}`"),
            );
            continue;
        };
        match field.kind.as_slice() {
            b"Tx" | b"Ch" => {
                if let Ok(d) = doc.get_dictionary_mut(field.id) {
                    d.set("V", util::text_string(value));
                }
                let multiline = field.flags & (1 << 12) != 0;
                for w in &field.widgets {
                    text_appearance(&mut doc, *w, value, multiline)?;
                }
            }
            b"Btn" => {
                if field.flags & (1 << 16) != 0 {
                    ctx.warn(
                        "W-PDF-FIELD-BUTTON",
                        format!("`{key}` is a push button and has no value"),
                    );
                    continue;
                }
                let radio = field.flags & (1 << 15) != 0;
                let mut chosen: Option<Vec<u8>> = None;
                for w in &field.widgets {
                    let states = doc
                        .get_dictionary(*w)
                        .map(|d| on_states(&doc, d))
                        .unwrap_or_default();
                    let on = states.first().cloned().unwrap_or_else(|| b"Yes".to_vec());
                    let select = if radio {
                        states.iter().any(|s| s.as_slice() == value.as_bytes())
                    } else {
                        truthy(value) || on.as_slice() == value.as_bytes()
                    };
                    let state = if select {
                        let s = if radio { value.as_bytes().to_vec() } else { on };
                        chosen = Some(s.clone());
                        s
                    } else {
                        b"Off".to_vec()
                    };
                    if let Ok(d) = doc.get_dictionary_mut(*w) {
                        d.set("AS", Object::Name(state));
                    }
                }
                if let Ok(d) = doc.get_dictionary_mut(field.id) {
                    d.set("V", Object::Name(chosen.unwrap_or_else(|| b"Off".to_vec())));
                }
            }
            b"Sig" => ctx.warn(
                "W-PDF-FIELD-SIGNATURE",
                format!("`{key}` is a signature field and was not changed"),
            ),
            _ => ctx.warn(
                "W-PDF-FIELD-UNKNOWN",
                format!("`{key}` has an unknown field type"),
            ),
        }
    }
    let af_id = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .and_then(|o| o.as_reference().ok());
    let need = |af: &mut Dictionary| {
        af.set("NeedAppearances", true);
        let mut dr = af
            .get(b"DR")
            .ok()
            .and_then(|o| o.as_dict().ok())
            .cloned()
            .unwrap_or_default();
        let mut fonts_dict = dr
            .get(b"Font")
            .ok()
            .and_then(|o| o.as_dict().ok())
            .cloned()
            .unwrap_or_default();
        if !fonts_dict.has(b"Helv") {
            fonts_dict.set("Helv", Object::Dictionary(fonts::helvetica_dict(false)));
        }
        dr.set("Font", fonts_dict);
        af.set("DR", dr);
    };
    match af_id {
        Some(id) => {
            if let Ok(af) = doc.get_dictionary_mut(id) {
                need(af);
            }
        }
        None => {
            if let Ok(Object::Dictionary(af)) =
                doc.catalog_mut().and_then(|c| c.get_mut(b"AcroForm"))
            {
                need(af);
            }
        }
    }
    if o.flatten {
        flatten_doc(ctx, &mut doc, false)?;
    }
    output(ctx, &mut doc, name)
}

// ---------------------------------------------------------------- flatten

/// Options for `pdf.flatten`.
#[derive(ToolOptions, Debug)]
pub struct FlattenOpts {
    /// Also flatten comments and other annotations, not just form fields
    annotations: bool,
}

pdf_tool! {
    /// `pdf.flatten`: burn form fields (and optionally annotations) into the page.
    Flatten {
        id: "pdf.flatten",
        summary: "Flatten form fields (and optionally annotations) into page content",
        signature: Signature::transform(PDF_KIND),
        options: FlattenOpts,
        run: flatten,
    }
}

fn flatten(ctx: &Ctx, inputs: Vec<Value>, o: FlattenOpts) -> Result<Vec<Value>> {
    let (mut doc, name) = load_input(ctx, inputs)?;
    flatten_doc(ctx, &mut doc, o.annotations)?;
    output(ctx, &mut doc, name)
}

fn flatten_doc(ctx: &Ctx, doc: &mut Document, all_annotations: bool) -> Result<()> {
    // Text fields filled earlier without appearances get one now.
    for f in fields(ctx, doc)? {
        if matches!(f.kind.as_slice(), b"Tx" | b"Ch") {
            let value = doc
                .get_dictionary(f.id)
                .ok()
                .and_then(|d| d.get(b"V").ok())
                .and_then(|v| util::text_of(doc, v));
            for w in &f.widgets {
                let has_ap = doc.get_dictionary(*w).is_ok_and(|d| d.has(b"AP"));
                if !has_ap && let Some(v) = &value {
                    text_appearance(doc, *w, v, f.flags & (1 << 12) != 0)?;
                }
            }
        }
    }
    let list = pages(ctx, doc)?;
    let mut flattened = 0usize;
    for (k, page) in list.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, list.len() as u64, "page");
        let annots: Vec<Object> = doc
            .get_dictionary(page.id)
            .ok()
            .and_then(|d| get_array(doc, d, b"Annots"))
            .map(<[Object]>::to_vec)
            .unwrap_or_default();
        if annots.is_empty() {
            continue;
        }
        let mut keep = Vec::new();
        let mut draw = String::new();
        for a in annots {
            let Some(d) = util::dict_of(doc, &a).cloned() else {
                continue;
            };
            let subtype = get_name(doc, &d, b"Subtype").unwrap_or_default().to_vec();
            let is_widget = subtype == b"Widget";
            if !(is_widget || all_annotations && subtype != b"Popup" && subtype != b"Link") {
                keep.push(a);
                continue;
            }
            let hidden = get(doc, &d, b"F")
                .and_then(|f| f.as_i64().ok())
                .is_some_and(|f| f & 2 != 0);
            let rect = util::rect_of(doc, d.get(b"Rect").ok());
            let normal = get_dict(doc, &d, b"AP").and_then(|ap| ap.get(b"N").ok());
            let stream_ref = match normal.and_then(|n| resolve(doc, n)) {
                Some(Object::Stream(_)) => normal.and_then(|n| n.as_reference().ok()),
                Some(Object::Dictionary(states)) => {
                    let state = get_name(doc, &d, b"AS").unwrap_or(b"Off");
                    states.get(state).ok().and_then(|o| o.as_reference().ok())
                }
                _ => None,
            };
            let (Some(rect), Some(sid), false) = (rect, stream_ref, hidden) else {
                flattened += 1;
                continue;
            };
            let Some(Object::Stream(s)) = doc.objects.get(&sid) else {
                continue;
            };
            let bbox = util::rect_of(doc, s.dict.get(b"BBox").ok()).unwrap_or([
                0.0,
                0.0,
                rect[2] - rect[0],
                rect[3] - rect[1],
            ]);
            let matrix: Matrix = get_array(doc, &s.dict, b"Matrix")
                .map(|m| {
                    let v: Vec<f32> = m
                        .iter()
                        .filter_map(|o| resolve(doc, o).and_then(util::num))
                        .collect();
                    match v.as_slice() {
                        [a, b, c, d, e, f] => [*a, *b, *c, *d, *e, *f],
                        _ => interp::IDENTITY,
                    }
                })
                .unwrap_or(interp::IDENTITY);
            let corners = [
                interp::apply(&matrix, bbox[0], bbox[1]),
                interp::apply(&matrix, bbox[2], bbox[1]),
                interp::apply(&matrix, bbox[0], bbox[3]),
                interp::apply(&matrix, bbox[2], bbox[3]),
            ];
            let tb = corners
                .iter()
                .fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |r, (x, y)| {
                    [r[0].min(*x), r[1].min(*y), r[2].max(*x), r[3].max(*y)]
                });
            let (bw, bh) = ((tb[2] - tb[0]).max(0.001), (tb[3] - tb[1]).max(0.001));
            let (sx, sy) = ((rect[2] - rect[0]) / bw, (rect[3] - rect[1]) / bh);
            let m = [sx, 0.0, 0.0, sy, rect[0] - sx * tb[0], rect[1] - sy * tb[1]];
            if let Some(Object::Stream(s)) = doc.objects.get_mut(&sid) {
                s.dict.set("Type", Object::Name(b"XObject".to_vec()));
                s.dict.set("Subtype", Object::Name(b"Form".to_vec()));
                if !s.dict.has(b"BBox") {
                    s.dict.set(
                        "BBox",
                        bbox.iter().map(|v| util::real(*v)).collect::<Vec<_>>(),
                    );
                }
            }
            let name =
                util::add_resource(doc, page, b"XObject", "OxiFlat", Object::Reference(sid))?;
            draw.push_str(&format!(
                "q {}/{} Do Q\n",
                cm(&m),
                String::from_utf8_lossy(&name)
            ));
            flattened += 1;
        }
        if !draw.is_empty() {
            util::append_content(doc, page.id, draw.into_bytes())?;
        }
        if let Ok(d) = doc.get_dictionary_mut(page.id) {
            if keep.is_empty() {
                d.remove(b"Annots");
            } else {
                d.set("Annots", keep);
            }
        }
    }
    if let Ok(c) = doc.catalog_mut() {
        c.remove(b"AcroForm");
    }
    doc.prune_objects();
    if flattened == 0 {
        ctx.warn(
            "W-PDF-NOTHING-TO-FLATTEN",
            "the PDF has no form fields or annotations to flatten",
        );
    }
    Ok(())
}
