//! A small content-stream interpreter: positions of glyphs, images, forms and
//! ruling lines on a page, each tagged with the index of the top-level
//! operation that drew it. Text extraction, tables, redaction and image
//! downsampling build on it. It never executes anything; it only reads.

use crate::fonts::FontInfo;
use crate::util::{self, PageRef, dict_of, get_dict, get_name, num, resolve};
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId};
use oxi_core::{Ctx, Result};
use std::collections::BTreeMap;
use std::rc::Rc;

/// Affine matrix `[a b c d e f]`.
pub(crate) type Matrix = [f32; 6];

pub(crate) const IDENTITY: Matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// `m` applied after `n`... in PDF order: `mul(a, b)` is "a, then b".
pub(crate) fn mul(a: &Matrix, b: &Matrix) -> Matrix {
    [
        a[0] * b[0] + a[1] * b[2],
        a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2],
        a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4],
        a[4] * b[1] + a[5] * b[3] + b[5],
    ]
}

/// Apply a matrix to a point.
pub(crate) fn apply(m: &Matrix, x: f32, y: f32) -> (f32, f32) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

/// Bounding box of the unit square under `m`.
pub(crate) fn unit_bbox(m: &Matrix) -> util::Rect {
    let pts = [
        apply(m, 0.0, 0.0),
        apply(m, 1.0, 0.0),
        apply(m, 0.0, 1.0),
        apply(m, 1.0, 1.0),
    ];
    bbox_of(&pts)
}

fn clamp3(a: f32, b: f32, c: f32) -> [f32; 3] {
    [a.clamp(0.0, 1.0), b.clamp(0.0, 1.0), c.clamp(0.0, 1.0)]
}

fn cmyk_to_rgb(c: f32, m: f32, y: f32, k: f32) -> [f32; 3] {
    let (c, m, y, k) = (
        c.clamp(0.0, 1.0),
        m.clamp(0.0, 1.0),
        y.clamp(0.0, 1.0),
        k.clamp(0.0, 1.0),
    );
    [
        (1.0 - c) * (1.0 - k),
        (1.0 - m) * (1.0 - k),
        (1.0 - y) * (1.0 - k),
    ]
}

/// Axis-aligned rectangle, including the closed 5-point form of `re`.
fn axis_rect(pts: &[(f32, f32)]) -> Option<util::Rect> {
    if !(4..=6).contains(&pts.len()) {
        return None;
    }
    let b = bbox_of(pts);
    let corners = [(b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3])];
    let near = |p: (f32, f32), q: (f32, f32)| (p.0 - q.0).abs() < 0.8 && (p.1 - q.1).abs() < 0.8;
    if pts.iter().all(|p| corners.iter().any(|c| near(*p, *c))) {
        Some(b)
    } else {
        None
    }
}

fn bbox_of(pts: &[(f32, f32)]) -> util::Rect {
    let mut r = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for (x, y) in pts {
        r[0] = r[0].min(*x);
        r[1] = r[1].min(*y);
        r[2] = r[2].max(*x);
        r[3] = r[3].max(*y);
    }
    r
}

/// One glyph as drawn.
#[derive(Debug, Clone)]
pub(crate) struct Glyph {
    /// Unicode text (may be several characters, or empty).
    pub text: String,
    /// Baseline origin in default user space.
    pub x: f32,
    pub y: f32,
    /// Advance width in user space.
    pub w: f32,
    /// Effective font size in user space.
    pub size: f32,
    pub bold: bool,
    /// Italic or oblique, from the font name.
    pub italic: bool,
    /// Fill colour in device RGB, 0 to 1.
    pub color: [f32; 3],
    /// Font family. Empty when the page did not name one.
    pub font: String,
    /// Index of the top-level operation that drew it.
    pub op: usize,
    /// Element index within a `TJ` array (0 for `Tj`).
    pub elem: usize,
    /// Code index within that string.
    pub code_index: usize,
    /// Whether it came from inside a Form XObject.
    pub in_form: bool,
    /// Bytes per character code (1 or 2).
    pub code_len: u8,
    /// The `TJ` adjustment (thousandths of the font size) that replaces this
    /// glyph's advance when it is removed.
    pub tj_adv: f32,
}

impl Glyph {
    /// Approximate box of the glyph.
    pub(crate) fn bbox(&self) -> util::Rect {
        let w = if self.w > 0.0 {
            self.w
        } else {
            self.size * 0.5
        };
        [
            self.x,
            self.y - self.size * 0.22,
            self.x + w,
            self.y + self.size * 0.78,
        ]
    }
    /// Centre point.
    pub(crate) fn center(&self) -> (f32, f32) {
        let b = self.bbox();
        ((b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0)
    }
}

/// An image or form placed on the page.
#[derive(Debug, Clone)]
pub(crate) struct Placed {
    pub bbox: util::Rect,
    pub op: usize,
    /// Object id of the XObject, if indirect.
    pub id: Option<ObjectId>,
    /// Pixel width and height for images.
    pub pixels: (u32, u32),
}

/// A filled rectangle (a banner, highlight or cell background).
#[derive(Debug, Clone, Copy)]
pub(crate) struct Shade {
    pub bbox: util::Rect,
    pub color: [f32; 3],
}

/// A horizontal or vertical line segment (a table ruling).
#[derive(Debug, Clone, Copy)]
pub(crate) struct Rule {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

/// Everything the interpreter found on one page.
#[derive(Debug, Default)]
pub(crate) struct PageScan {
    pub ops: Vec<Operation>,
    pub glyphs: Vec<Glyph>,
    pub images: Vec<Placed>,
    pub forms: Vec<Placed>,
    pub rules: Vec<Rule>,
    pub shades: Vec<Shade>,
    /// Shading, patterns or non-rectangular vector art the `Doc` IR cannot keep.
    pub complex: bool,
}

#[derive(Clone)]
struct GState {
    ctm: Matrix,
    char_spacing: f32,
    word_spacing: f32,
    hscale: f32,
    leading: f32,
    rise: f32,
    font: Option<Vec<u8>>,
    font_size: f32,
    /// Non-stroking colour, device RGB.
    fill: [f32; 3],
}

impl Default for GState {
    fn default() -> Self {
        Self {
            ctm: IDENTITY,
            char_spacing: 0.0,
            word_spacing: 0.0,
            hscale: 1.0,
            leading: 0.0,
            rise: 0.0,
            font: None,
            font_size: 0.0,
            fill: [0.0, 0.0, 0.0],
        }
    }
}

struct Scanner<'a, 'c> {
    ctx: &'c Ctx,
    doc: &'a Document,
    out: PageScan,
    fonts: BTreeMap<(usize, Vec<u8>), Option<Rc<FontInfo<'a>>>>,
    form_chain: Vec<ObjectId>,
    ops_seen: usize,
}

/// Parse a content stream into operations (lenient; garbage yields fewer ops).
pub(crate) fn parse_ops(data: &[u8]) -> Result<Vec<Operation>> {
    let parsed = util::guarded("reading page content", || Content::decode(data))?;
    Ok(parsed.map(|c| c.operations).unwrap_or_default())
}

/// Interpret a page. With `forms`, text and images inside Form XObjects are
/// collected too (tagged with the `Do` that drew them).
pub(crate) fn scan_page(
    ctx: &Ctx,
    doc: &Document,
    page: &PageRef,
    forms: bool,
) -> Result<PageScan> {
    let data = util::page_content(ctx, doc, page.id)?;
    let ops = parse_ops(&data)?;
    let resources = util::page_resources(doc, page);
    let mut s = scan(ctx, doc, &ops, resources, forms)?;
    s.ops = ops;
    Ok(s)
}

/// Interpret one content stream with its resources.
pub(crate) fn scan<'a>(
    ctx: &Ctx,
    doc: &'a Document,
    ops: &[Operation],
    resources: Option<&'a Dictionary>,
    forms: bool,
) -> Result<PageScan> {
    let mut s = Scanner {
        ctx,
        doc,
        out: PageScan::default(),
        fonts: BTreeMap::new(),
        form_chain: Vec::new(),
        ops_seen: 0,
    };
    s.run(ops, resources, IDENTITY, None, forms, 0)?;
    Ok(s.out)
}

const MAX_OPS: usize = 20_000_000;

impl<'a> Scanner<'a, '_> {
    #[allow(clippy::too_many_lines)]
    fn run(
        &mut self,
        ops: &[Operation],
        resources: Option<&'a Dictionary>,
        base: Matrix,
        top_op: Option<usize>,
        forms: bool,
        depth: u32,
    ) -> Result<()> {
        self.ctx.limits.check_depth(depth)?;
        let res_key = resources.map_or(0, |r| r as *const Dictionary as usize);
        let mut gs = GState {
            ctm: base,
            ..GState::default()
        };
        let mut stack: Vec<GState> = Vec::new();
        let mut tm = IDENTITY;
        let mut tlm = IDENTITY;
        let mut path: Vec<(f32, f32)> = Vec::new();
        let mut subpaths: Vec<Vec<(f32, f32)>> = Vec::new();
        for (i, op) in ops.iter().enumerate() {
            self.ops_seen += 1;
            if self.ops_seen > MAX_OPS {
                return Err(util::corrupt(
                    "CONTENT",
                    "page content has too many operations",
                ));
            }
            let at = top_op.unwrap_or(i);
            let n = |k: usize| op.operands.get(k).and_then(num).unwrap_or(0.0);
            match op.operator.as_str() {
                "q" => {
                    if stack.len() < 4096 {
                        stack.push(gs.clone());
                    }
                }
                "Q" => {
                    if let Some(g) = stack.pop() {
                        gs = g;
                    }
                }
                "cm" => {
                    let m = [n(0), n(1), n(2), n(3), n(4), n(5)];
                    gs.ctm = mul(&m, &gs.ctm);
                }
                "BT" => {
                    tm = IDENTITY;
                    tlm = IDENTITY;
                }
                "Tf" => {
                    gs.font = op
                        .operands
                        .first()
                        .and_then(|o| o.as_name().ok())
                        .map(<[u8]>::to_vec);
                    gs.font_size = n(1);
                }
                "Tc" => gs.char_spacing = n(0),
                "Tw" => gs.word_spacing = n(0),
                "Tz" => gs.hscale = n(0) / 100.0,
                "TL" => gs.leading = n(0),
                "Ts" => gs.rise = n(0),
                "rg" => gs.fill = clamp3(n(0), n(1), n(2)),
                "g" => {
                    let v = n(0).clamp(0.0, 1.0);
                    gs.fill = [v, v, v];
                }
                "k" => gs.fill = cmyk_to_rgb(n(0), n(1), n(2), n(3)),
                "sc" | "scn" | "SC" | "SCN" => {
                    if op.operands.iter().any(|o| matches!(o, Object::Name(_))) {
                        self.out.complex = true;
                    } else {
                        match op.operands.len() {
                            1 => {
                                let v = n(0).clamp(0.0, 1.0);
                                gs.fill = [v, v, v];
                            }
                            3 => gs.fill = clamp3(n(0), n(1), n(2)),
                            4 => gs.fill = cmyk_to_rgb(n(0), n(1), n(2), n(3)),
                            _ => self.out.complex = true,
                        }
                    }
                }
                "cs" | "CS" => {
                    let name = op
                        .operands
                        .first()
                        .and_then(|o| o.as_name().ok())
                        .unwrap_or(b"");
                    if !matches!(
                        name,
                        b"DeviceGray" | b"DeviceRGB" | b"DeviceCMYK" | b"G" | b"RGB" | b"CMYK"
                    ) {
                        self.out.complex = true;
                    }
                }
                "sh" => self.out.complex = true,
                "Td" => {
                    tlm = mul(&[1.0, 0.0, 0.0, 1.0, n(0), n(1)], &tlm);
                    tm = tlm;
                }
                "TD" => {
                    gs.leading = -n(1);
                    tlm = mul(&[1.0, 0.0, 0.0, 1.0, n(0), n(1)], &tlm);
                    tm = tlm;
                }
                "Tm" => {
                    tlm = [n(0), n(1), n(2), n(3), n(4), n(5)];
                    tm = tlm;
                }
                "T*" => {
                    tlm = mul(&[1.0, 0.0, 0.0, 1.0, 0.0, -gs.leading], &tlm);
                    tm = tlm;
                }
                "Tj" | "'" | "\"" | "TJ" => {
                    if op.operator == "'" || op.operator == "\"" {
                        if op.operator == "\"" {
                            gs.word_spacing = n(0);
                            gs.char_spacing = n(1);
                        }
                        tlm = mul(&[1.0, 0.0, 0.0, 1.0, 0.0, -gs.leading], &tlm);
                        tm = tlm;
                    }
                    let font = self.font(resources, res_key, gs.font.as_deref());
                    let font = font.as_deref();
                    let elements: Vec<&Object> = match op.operator.as_str() {
                        "TJ" => match op.operands.first() {
                            Some(Object::Array(a)) => a.iter().collect(),
                            _ => Vec::new(),
                        },
                        _ => op.operands.last().into_iter().collect(),
                    };
                    for (elem, obj) in elements.into_iter().enumerate() {
                        match obj {
                            Object::String(bytes, _) => {
                                self.show(&mut tm, &gs, font, bytes, at, elem, top_op.is_some());
                            }
                            other => {
                                let adj = num(other).unwrap_or(0.0);
                                let tx = -adj / 1000.0 * gs.font_size * gs.hscale;
                                tm = mul(&[1.0, 0.0, 0.0, 1.0, tx, 0.0], &tm);
                            }
                        }
                    }
                }
                "Do" => {
                    let Some(name) = op.operands.first().and_then(|o| o.as_name().ok()) else {
                        continue;
                    };
                    let Some(xobjects) = resources.and_then(|r| get_dict(self.doc, r, b"XObject"))
                    else {
                        continue;
                    };
                    let Ok(raw) = xobjects.get(name) else {
                        continue;
                    };
                    let id = raw.as_reference().ok();
                    let Some(Object::Stream(stream)) = resolve(self.doc, raw) else {
                        continue;
                    };
                    let subtype = get_name(self.doc, &stream.dict, b"Subtype").unwrap_or_default();
                    if subtype == b"Image" {
                        let px = |k: &[u8]| {
                            util::get_num(self.doc, &stream.dict, k)
                                .map_or(0, |v| v.max(0.0) as u32)
                        };
                        self.out.images.push(Placed {
                            bbox: unit_bbox(&gs.ctm),
                            op: at,
                            id,
                            pixels: (px(b"Width"), px(b"Height")),
                        });
                    } else if subtype == b"Form" {
                        let matrix = util::get_array(self.doc, &stream.dict, b"Matrix")
                            .map(|a| {
                                let v: Vec<f32> = a
                                    .iter()
                                    .filter_map(|o| resolve(self.doc, o).and_then(num))
                                    .collect();
                                match v.as_slice() {
                                    [a, b, c, d, e, f] => [*a, *b, *c, *d, *e, *f],
                                    _ => IDENTITY,
                                }
                            })
                            .unwrap_or(IDENTITY);
                        let m = mul(&matrix, &gs.ctm);
                        let bbox = util::rect_of(self.doc, stream.dict.get(b"BBox").ok())
                            .map(|b| {
                                bbox_of(&[
                                    apply(&m, b[0], b[1]),
                                    apply(&m, b[2], b[1]),
                                    apply(&m, b[0], b[3]),
                                    apply(&m, b[2], b[3]),
                                ])
                            })
                            .unwrap_or_else(|| unit_bbox(&m));
                        self.out.forms.push(Placed {
                            bbox,
                            op: at,
                            id,
                            pixels: (0, 0),
                        });
                        if forms {
                            let Some(fid) = id else { continue };
                            if self.form_chain.contains(&fid) {
                                self.ctx.warn(
                                    "W-PDF-FORM-CYCLE",
                                    "a form XObject draws itself; the loop was cut",
                                );
                                continue;
                            }
                            let data = util::stream_data(self.ctx, stream)?;
                            let inner = parse_ops(&data)?;
                            let inner_res =
                                util::get_dict(self.doc, &stream.dict, b"Resources").or(resources);
                            self.form_chain.push(fid);
                            self.run(&inner, inner_res, m, Some(at), forms, depth + 1)?;
                            self.form_chain.pop();
                        }
                    }
                }
                "BI" => {
                    let (w, h) = match op.operands.first() {
                        Some(Object::Stream(s)) => {
                            let g = |a: &[u8], b: &[u8]| {
                                s.dict
                                    .get(a)
                                    .or_else(|_| s.dict.get(b))
                                    .ok()
                                    .and_then(num)
                                    .map_or(0, |v| v.max(0.0) as u32)
                            };
                            (g(b"W", b"Width"), g(b"H", b"Height"))
                        }
                        _ => (0, 0),
                    };
                    self.out.images.push(Placed {
                        bbox: unit_bbox(&gs.ctm),
                        op: at,
                        id: None,
                        pixels: (w, h),
                    });
                }
                "m" => {
                    if !path.is_empty() {
                        subpaths.push(std::mem::take(&mut path));
                    }
                    path.push(apply(&gs.ctm, n(0), n(1)));
                }
                "l" => path.push(apply(&gs.ctm, n(0), n(1))),
                "c" => path.push(apply(&gs.ctm, n(4), n(5))),
                "v" | "y" => path.push(apply(&gs.ctm, n(2), n(3))),
                "h" => {
                    if let Some(first) = path.first().copied() {
                        path.push(first);
                    }
                }
                "re" => {
                    if !path.is_empty() {
                        subpaths.push(std::mem::take(&mut path));
                    }
                    let (x, y, w, h) = (n(0), n(1), n(2), n(3));
                    subpaths.push(vec![
                        apply(&gs.ctm, x, y),
                        apply(&gs.ctm, x + w, y),
                        apply(&gs.ctm, x + w, y + h),
                        apply(&gs.ctm, x, y + h),
                        apply(&gs.ctm, x, y),
                    ]);
                }
                "S" | "s" | "B" | "B*" | "b" | "b*" | "f" | "F" | "f*" | "n" => {
                    if !path.is_empty() {
                        subpaths.push(std::mem::take(&mut path));
                    }
                    let fill_only = matches!(op.operator.as_str(), "f" | "F" | "f*");
                    let filled = matches!(
                        op.operator.as_str(),
                        "f" | "F" | "f*" | "B" | "B*" | "b" | "b*"
                    );
                    if op.operator != "n" {
                        for sp in &subpaths {
                            if let Some(b) = axis_rect(sp) {
                                let (w, h) = (b[2] - b[0], b[3] - b[1]);
                                if filled && w > 4.0 && h > 4.0 && self.out.shades.len() < 4096 {
                                    self.out.shades.push(Shade {
                                        bbox: b,
                                        color: gs.fill,
                                    });
                                }
                            } else if sp.len() > 2 {
                                self.out.complex = true;
                            }
                            self.rules_from(sp, fill_only);
                        }
                    }
                    subpaths.clear();
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn rules_from(&mut self, pts: &[(f32, f32)], fill_only: bool) {
        if self.out.rules.len() > 100_000 {
            return;
        }
        if fill_only {
            // A thin filled rectangle is a ruling line.
            let b = bbox_of(pts);
            let (w, h) = (b[2] - b[0], b[3] - b[1]);
            if h <= 3.0 && w > 3.0 {
                let y = (b[1] + b[3]) / 2.0;
                self.out.rules.push(Rule {
                    x0: b[0],
                    y0: y,
                    x1: b[2],
                    y1: y,
                });
            } else if w <= 3.0 && h > 3.0 {
                let x = (b[0] + b[2]) / 2.0;
                self.out.rules.push(Rule {
                    x0: x,
                    y0: b[1],
                    x1: x,
                    y1: b[3],
                });
            } else if w > 3.0 && h > 3.0 && pts.len() == 5 {
                // Filled cell backgrounds outline the table too.
                self.edges(pts);
            }
            return;
        }
        self.edges(pts);
    }

    fn edges(&mut self, pts: &[(f32, f32)]) {
        for pair in pts.windows(2) {
            if let [(x0, y0), (x1, y1)] = pair {
                let horizontal = (y0 - y1).abs() < 0.5 && (x0 - x1).abs() > 2.0;
                let vertical = (x0 - x1).abs() < 0.5 && (y0 - y1).abs() > 2.0;
                if horizontal || vertical {
                    self.out.rules.push(Rule {
                        x0: x0.min(*x1),
                        y0: y0.min(*y1),
                        x1: x0.max(*x1),
                        y1: y0.max(*y1),
                    });
                }
            }
        }
    }

    fn font(
        &mut self,
        resources: Option<&'a Dictionary>,
        key: usize,
        name: Option<&[u8]>,
    ) -> Option<Rc<FontInfo<'a>>> {
        let name = name?;
        let entry = (key, name.to_vec());
        if !self.fonts.contains_key(&entry) {
            let doc = self.doc;
            let info = resources
                .and_then(|r| get_dict(doc, r, b"Font"))
                .and_then(|f| f.get(name).ok())
                .and_then(|o| dict_of(doc, o))
                .map(|d| Rc::new(FontInfo::new(doc, d, util::stream_limit(self.ctx))));
            self.fonts.insert(entry.clone(), info);
        }
        self.fonts.get(&entry).cloned().flatten()
    }

    #[allow(clippy::too_many_arguments)]
    fn show(
        &mut self,
        tm: &mut Matrix,
        gs: &GState,
        font: Option<&FontInfo<'_>>,
        bytes: &[u8],
        op: usize,
        elem: usize,
        in_form: bool,
    ) {
        let fs = gs.font_size;
        let codes: Vec<(u32, Vec<u8>)> = match font {
            Some(f) => f.codes(bytes),
            None => bytes.iter().map(|&b| (u32::from(b), vec![b])).collect(),
        };
        let italic = font.is_some_and(|f| f.italic);
        let family = font.map(|f| f.family.clone()).unwrap_or_default();
        let color = gs.fill;
        for (code_index, (code, raw)) in codes.iter().enumerate() {
            let (w0, text, bold) = match font {
                Some(f) => (f.width(*code), f.decode(raw), f.bold),
                None => (
                    0.5,
                    raw.first()
                        .filter(|b| (32..127).contains(*b))
                        .map(|&b| char::from(b).to_string())
                        .unwrap_or_default(),
                    false,
                ),
            };
            let word = if raw.len() == 1 && *code == 32 {
                gs.word_spacing
            } else {
                0.0
            };
            let trm = mul(tm, &gs.ctm);
            let (x, y) = apply(&trm, 0.0, gs.rise);
            let xscale = (trm[0] * trm[0] + trm[1] * trm[1]).sqrt();
            let yscale = (trm[2] * trm[2] + trm[3] * trm[3]).sqrt();
            let size = (fs * yscale).abs();
            let w = w0 * fs * gs.hscale * xscale;
            let tj_adv = if fs.abs() > f32::EPSILON {
                (w0 * fs + gs.char_spacing + word) * 1000.0 / fs
            } else {
                0.0
            };
            if self.out.glyphs.len() < 5_000_000 {
                self.out.glyphs.push(Glyph {
                    text: crate::bidi::visual_cluster(text),
                    x,
                    y,
                    w: w.abs(),
                    size,
                    bold,
                    italic,
                    color,
                    font: family.clone(),
                    op,
                    elem,
                    code_index,
                    in_form,
                    code_len: u8::try_from(raw.len()).unwrap_or(1),
                    tj_adv,
                });
            }
            let tx = (w0 * fs + gs.char_spacing + word) * gs.hscale;
            *tm = mul(&[1.0, 0.0, 0.0, 1.0, tx, 0.0], tm);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matrices() {
        let t = mul(
            &[1.0, 0.0, 0.0, 1.0, 10.0, 0.0],
            &[2.0, 0.0, 0.0, 2.0, 0.0, 0.0],
        );
        assert_eq!(apply(&t, 0.0, 0.0), (20.0, 0.0));
        assert_eq!(
            unit_bbox(&[10.0, 0.0, 0.0, 5.0, 1.0, 2.0]),
            [1.0, 2.0, 11.0, 7.0]
        );
    }
}
