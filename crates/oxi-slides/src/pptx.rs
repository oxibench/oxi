//! PPTX to `Pages`.
//!
//! Each slide becomes one page with absolute positions in points (EMU / 12700).
//! Placeholders inherit geometry, body properties and text styles from their
//! layout and master; colors resolve through the master's theme and color map.

use crate::chart;
use crate::color::{self, ColorCtx};
use crate::geom;
use crate::model::{BlockKind, Decoded, Media, OutPara, SlideInfo, TextBlock};
use crate::opc::{Package, Rels};
use crate::textlayout::{self as tl, Anchor, Autofit, Spacing, TBody, TBullet, TPara, TRun};
use crate::xml::XNode;
use oxi_core::ir::{
    Align, Color, FontSpec, Meta, Page, Pages, Paint, PathSeg, Raster, Stroke, Transform, VecItem,
    Vector,
};
use oxi_core::{Blob, Bytes, Ctx, IrKind, OxiError, Result, Value};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;
use std::sync::Arc;

/// EMU to points.
pub(crate) fn emu(v: f64) -> f32 {
    (v / 12_700.0) as f32
}

fn emu_attr(n: &XNode, k: &str) -> Option<f32> {
    n.attr_f(k).map(emu)
}

/// A loaded part with its relationships.
#[derive(Debug)]
pub(crate) struct Part {
    pub name: String,
    pub xml: XNode,
    pub rels: Rels,
}

impl Part {
    fn sp_tree(&self) -> Option<&XNode> {
        self.xml.path(&["cSld", "spTree"])
    }
}

#[derive(Debug)]
struct Theme {
    colors: BTreeMap<String, Color>,
    major: String,
    minor: String,
    fills: Vec<XNode>,
    bg_fills: Vec<XNode>,
    lines: Vec<XNode>,
    effects: Vec<XNode>,
}

impl Theme {
    fn fallback() -> Self {
        Self {
            colors: color::default_scheme(),
            major: "Calibri Light".into(),
            minor: "Calibri".into(),
            fills: Vec::new(),
            bg_fills: Vec::new(),
            lines: Vec::new(),
            effects: Vec::new(),
        }
    }

    fn parse(x: &XNode) -> Self {
        let mut t = Self::fallback();
        let Some(el) = x.child("themeElements") else {
            return t;
        };
        if let Some(cs) = el.child("clrScheme") {
            let empty_s = BTreeMap::new();
            let empty_m = BTreeMap::new();
            let cc = ColorCtx {
                scheme: &empty_s,
                map: &empty_m,
                ph: None,
            };
            for c in cs.elements() {
                if let Some(col) = color::color_in(c, &cc) {
                    t.colors.insert(c.local().to_string(), col);
                }
            }
        }
        if let Some(fs) = el.child("fontScheme") {
            let face = |k: &str| {
                fs.path(&[k, "latin"])
                    .and_then(|l| l.attr("typeface"))
                    .filter(|f| !f.is_empty())
                    .map(str::to_string)
            };
            if let Some(f) = face("majorFont") {
                t.major = f;
            }
            if let Some(f) = face("minorFont") {
                t.minor = f;
            }
        }
        if let Some(fm) = el.child("fmtScheme") {
            let list = |k: &str| -> Vec<XNode> {
                fm.child(k)
                    .map(|l| l.elements().cloned().collect())
                    .unwrap_or_default()
            };
            t.fills = list("fillStyleLst");
            t.bg_fills = list("bgFillStyleLst");
            t.lines = list("lnStyleLst");
            t.effects = list("effectStyleLst");
        }
        t
    }

    fn font(&self, face: Option<&str>) -> String {
        match face {
            Some(f) if f.starts_with("+mj") => self.major.clone(),
            Some(f) if f.starts_with("+mn") || f.is_empty() => self.minor.clone(),
            Some(f) => f.to_string(),
            None => self.minor.clone(),
        }
    }
}

/// The inheritance chain of one slide.
struct Chain {
    slide: Rc<Part>,
    layout: Option<Rc<Part>>,
    master: Option<Rc<Part>>,
    theme: Rc<Theme>,
    clr_map: BTreeMap<String, String>,
}

impl Chain {
    fn cc(&self) -> ColorCtx<'_> {
        ColorCtx {
            scheme: &self.theme.colors,
            map: &self.clr_map,
            ph: None,
        }
    }
}

/// An opened PPTX package.
/// Most vector items all charts of one deck may draw.
const MAX_CHART_ITEMS: usize = if cfg!(test) { 20_000 } else { 2_000_000 };

pub(crate) struct Deck<'c> {
    ctx: &'c Ctx,
    measurer: std::cell::OnceCell<oxi_render::text::Measurer<'c>>,
    pkg: Package,
    pub width: f32,
    pub height: f32,
    pub slides: Vec<String>,
    pub meta: Meta,
    default_style: Option<XNode>,
    table_styles: Option<XNode>,
    parts: RefCell<BTreeMap<String, Option<Rc<Part>>>>,
    themes: RefCell<BTreeMap<String, Rc<Theme>>>,
    rasters: RefCell<BTreeMap<String, Option<Arc<Raster>>>>,
    warned: RefCell<BTreeSet<String>>,
    /// Vector items drawn for charts so far, held to [`MAX_CHART_ITEMS`].
    chart_items: std::cell::Cell<usize>,
    presets: RefCell<BTreeSet<String>>,
    render_images: bool,
}

fn missing_presentation() -> OxiError {
    OxiError::corrupt(
        "E-SLIDES-NO-PRESENTATION",
        "the package has no presentation part (ppt/presentation.xml)",
    )
    .with_hint("the file is not a PowerPoint deck, or it is damaged")
}

/// Read `docProps/core.xml` into metadata.
pub(crate) fn core_meta(pkg: &Package, root_rels: &Rels) -> Result<Meta> {
    let name = root_rels
        .first("core-properties")
        .map_or_else(|| "docProps/core.xml".to_string(), str::to_string);
    let mut meta = Meta::default();
    let Some(x) = pkg.xml(&name)? else {
        return Ok(meta);
    };
    let get = |k: &str| {
        x.child(k)
            .map(|n| n.text().trim().to_string())
            .filter(|s| !s.is_empty())
    };
    meta.title = get("title");
    meta.author = get("creator");
    meta.subject = get("subject");
    meta.language = get("language");
    meta.created = get("created");
    meta.modified = get("modified");
    meta.keywords = get("keywords")
        .map(|k| {
            k.split([',', ';'])
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Ok(meta)
}

impl<'c> Deck<'c> {
    /// Open a deck: package, presentation part, slide list and slide size.
    pub fn open(ctx: &'c Ctx, data: Bytes, render_images: bool) -> Result<Self> {
        let pkg = Package::open(data, &ctx.limits)?;
        if let Some(bad) = pkg.zip.unsafe_names.first() {
            return Err(OxiError::corrupt(
                "E-SLIDES-PATH-TRAVERSAL",
                format!("package entry `{bad}` escapes the package root"),
            ));
        }
        let root_rels = pkg.rels("")?;
        let pres = root_rels
            .first("officeDocument")
            .map(str::to_string)
            .or_else(|| {
                pkg.zip
                    .contains("ppt/presentation.xml")
                    .then(|| "ppt/presentation.xml".to_string())
            })
            .ok_or_else(missing_presentation)?;
        let pres_xml = pkg.xml(&pres)?.ok_or_else(missing_presentation)?;
        if !pres_xml.is("presentation") {
            return Err(OxiError::corrupt(
                "E-SLIDES-NOT-PPTX",
                format!("`{pres}` is not a PresentationML presentation part"),
            ));
        }
        let ids: Vec<&XNode> = pres_xml
            .child("sldIdLst")
            .map(|l| l.children_named("sldId").collect())
            .unwrap_or_default();
        ctx.limits.check_pages(ids.len() as u64)?;
        let pres_rels = pkg.rels(&pres)?;
        let mut slides = Vec::with_capacity(ids.len());
        for id in ids {
            match id.attr_ns("id").and_then(|r| pres_rels.target(r)) {
                Some(t) => slides.push(t.to_string()),
                None => ctx.warn(
                    "W-SLIDES-MISSING-SLIDE",
                    "a slide listed in presentation.xml has no relationship; it was skipped",
                ),
            }
        }
        let (mut width, mut height) = (720.0, 540.0);
        if let Some(sz) = pres_xml.child("sldSz") {
            let w = emu_attr(sz, "cx").unwrap_or(720.0);
            let h = emu_attr(sz, "cy").unwrap_or(540.0);
            if w > 0.0 && h > 0.0 && w < 1.0e5 && h < 1.0e5 {
                (width, height) = (w, h);
            }
        }
        let meta = core_meta(&pkg, &root_rels)?;
        let table_styles = match pres_rels.first("tableStyles") {
            Some(t) => pkg.xml(t)?,
            None => None,
        };
        Ok(Self {
            ctx,
            measurer: std::cell::OnceCell::new(),
            pkg,
            width,
            height,
            slides,
            meta,
            default_style: pres_xml.child("defaultTextStyle").cloned(),
            table_styles,
            parts: RefCell::new(BTreeMap::new()),
            themes: RefCell::new(BTreeMap::new()),
            rasters: RefCell::new(BTreeMap::new()),
            warned: RefCell::new(BTreeSet::new()),
            chart_items: std::cell::Cell::new(0),
            presets: RefCell::new(BTreeSet::new()),
            render_images,
        })
    }

    /// Text measurement with the fonts the renderer will draw with.
    fn measurer(&self) -> &oxi_render::text::Measurer<'c> {
        self.measurer
            .get_or_init(|| oxi_render::text::Measurer::new(self.ctx))
    }

    fn warn_once(&self, code: &str, key: &str, msg: impl Into<String>) {
        if self.warned.borrow_mut().insert(format!("{code}:{key}")) {
            self.ctx.warn(code, msg);
        }
    }

    /// A part with its relationships, cached.
    pub fn part(&self, name: &str) -> Result<Option<Rc<Part>>> {
        if let Some(p) = self.parts.borrow().get(name) {
            return Ok(p.clone());
        }
        let loaded = match self.pkg.xml(name)? {
            Some(xml) => Some(Rc::new(Part {
                name: name.to_string(),
                xml,
                rels: self.pkg.rels(name)?,
            })),
            None => None,
        };
        self.parts
            .borrow_mut()
            .insert(name.to_string(), loaded.clone());
        Ok(loaded)
    }

    fn theme(&self, name: Option<&str>) -> Result<Rc<Theme>> {
        let Some(name) = name else {
            return Ok(Rc::new(Theme::fallback()));
        };
        if let Some(t) = self.themes.borrow().get(name) {
            return Ok(t.clone());
        }
        let theme = Rc::new(match self.pkg.xml(name)? {
            Some(x) => Theme::parse(&x),
            None => Theme::fallback(),
        });
        self.themes
            .borrow_mut()
            .insert(name.to_string(), theme.clone());
        Ok(theme)
    }

    fn chain(&self, slide: Rc<Part>) -> Result<Chain> {
        let layout = match slide.rels.first("slideLayout") {
            Some(n) => self.part(n)?,
            None => None,
        };
        let master = match layout.as_ref().and_then(|l| l.rels.first("slideMaster")) {
            Some(n) => self.part(n)?,
            None => None,
        };
        let theme = self.theme(master.as_ref().and_then(|m| m.rels.first("theme")))?;
        let mut clr_map = color::default_map();
        let attrs_of = |n: &XNode| -> BTreeMap<String, String> {
            n.attrs
                .iter()
                .filter(|(k, _)| !k.starts_with("xmlns"))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect()
        };
        if let Some(m) = master.as_ref().and_then(|m| m.xml.child("clrMap")) {
            clr_map = attrs_of(m);
        }
        for over in [layout.as_ref(), Some(&slide)].into_iter().flatten() {
            if let Some(o) = over.xml.path(&["clrMapOvr", "overrideClrMapping"]) {
                clr_map = attrs_of(o);
            }
        }
        Ok(Chain {
            slide,
            layout,
            master,
            theme,
            clr_map,
        })
    }

    /// Decode an image part through the image family, cached per part.
    fn raster(&self, part: &str) -> Option<Arc<Raster>> {
        if let Some(r) = self.rasters.borrow().get(part) {
            return r.clone();
        }
        let file = part.rsplit('/').next().unwrap_or(part).to_string();
        let result = (|| -> Result<Arc<Raster>> {
            let data = self.pkg.bytes(part)?.ok_or_else(|| {
                OxiError::corrupt("E-SLIDES-MISSING-PART", format!("`{part}` is missing"))
            })?;
            let v = self.ctx.to_ir(
                Value::Bytes(Blob::unknown(data).named(file.clone())),
                IrKind::Raster,
            )?;
            match v {
                Value::Raster(r) => Ok(r),
                _ => Err(OxiError::internal("image decoder returned a non-raster")),
            }
        })();
        let r = match result {
            Ok(r) => Some(r),
            Err(e) => {
                self.warn_once(
                    "W-SLIDES-IMAGE",
                    part,
                    format!(
                        "image `{part}` could not be decoded and is drawn as a placeholder: {}",
                        e.message
                    ),
                );
                None
            }
        };
        self.rasters
            .borrow_mut()
            .insert(part.to_string(), r.clone());
        r
    }

    fn table_style(&self, id: &str) -> Option<&XNode> {
        self.table_styles
            .as_ref()?
            .children_named("tblStyle")
            .find(|s| {
                s.attr("styleId")
                    .is_some_and(|v| v.eq_ignore_ascii_case(id.trim()))
            })
    }

    /// Notes text of a slide.
    fn notes(&self, slide: &Part) -> Result<Option<String>> {
        let Some(name) = slide.rels.first("notesSlide") else {
            return Ok(None);
        };
        let Some(notes) = self.pkg.xml(name)? else {
            return Ok(None);
        };
        let Some(tree) = notes.path(&["cSld", "spTree"]) else {
            return Ok(None);
        };
        let mut paras = Vec::new();
        for sp in tree.find_all("sp") {
            let is_body = ph_of(sp).is_some_and(|p| p.typ == "body");
            if !is_body {
                continue;
            }
            if let Some(tx) = sp.child("txBody") {
                for p in tx.children_named("p") {
                    paras.push(para_text(p, None));
                }
            }
        }
        let text = paras.join("\n").trim().to_string();
        Ok((!text.is_empty()).then_some(text))
    }
}

/// Plain text of an `a:p`.
fn para_text(p: &XNode, slide_no: Option<usize>) -> String {
    let mut s = String::new();
    for c in p.elements() {
        match c.local() {
            "r" => s.push_str(&c.child("t").map(XNode::text).unwrap_or_default()),
            "br" => s.push('\n'),
            "fld" => match (c.attr("type"), slide_no) {
                (Some("slidenum"), Some(n)) => s.push_str(&n.to_string()),
                _ => s.push_str(&c.child("t").map(XNode::text).unwrap_or_default()),
            },
            _ => {}
        }
    }
    s
}

// ------------------------------------------------------------------ placeholders

#[derive(Debug, Clone)]
struct Ph {
    typ: String,
    idx: Option<u32>,
}

fn nv_pr(node: &XNode) -> Option<&XNode> {
    node.elements()
        .find(|e| e.local().starts_with("nv") && e.local().ends_with("Pr"))
}

fn ph_of(node: &XNode) -> Option<Ph> {
    let ph = nv_pr(node)?.child("nvPr")?.child("ph")?;
    Some(Ph {
        typ: ph.attr("type").unwrap_or("obj").to_string(),
        idx: ph.attr_i("idx").and_then(|i| u32::try_from(i).ok()),
    })
}

fn hidden(node: &XNode) -> bool {
    nv_pr(node)
        .and_then(|n| n.child("cNvPr"))
        .and_then(|c| c.attr_bool("hidden"))
        .unwrap_or(false)
}

fn norm(t: &str) -> &str {
    match t {
        "title" | "ctrTitle" => "title",
        "body" | "subTitle" | "obj" | "chart" | "tbl" | "clipArt" | "dgm" | "media" | "pic" => {
            "body"
        }
        other => other,
    }
}

fn find_ph(tree: &XNode, pred: impl Fn(&Ph) -> bool) -> Option<&XNode> {
    // Placeholders are often nested in a group; a direct-child search misses them.
    for kind in ["sp", "pic", "cxnSp", "graphicFrame"] {
        for n in tree.find_all(kind) {
            if ph_of(n).is_some_and(|p| pred(&p)) {
                return Some(n);
            }
        }
    }
    None
}

/// PowerPoint's usual placeholder boxes, as fractions of the slide.
/// Used when neither the shape, its layout nor its master carries an `a:xfrm`.
fn placeholder_xfrm(ph: Option<&Ph>, sw: f32, sh: f32) -> Xfrm {
    let sw = if sw.is_finite() && sw > 1.0 {
        sw
    } else {
        720.0
    };
    let sh = if sh.is_finite() && sh > 1.0 {
        sh
    } else {
        405.0
    };
    let typ = ph.map(|p| p.typ.as_str()).unwrap_or("");
    let (x, y, w, h) = match typ {
        "ctrTitle" => (0.08, 0.28, 0.84, 0.18),
        "title" => (0.05, 0.04, 0.90, 0.16),
        "subTitle" => (0.10, 0.48, 0.80, 0.16),
        "dt" => (0.05, 0.92, 0.24, 0.05),
        "ftr" => (0.33, 0.92, 0.34, 0.05),
        "sldNum" => (0.71, 0.92, 0.24, 0.05),
        _ => (0.05, 0.22, 0.90, 0.68),
    };
    Xfrm {
        x: sw * x,
        y: sh * y,
        w: (sw * w).max(1.0),
        h: (sh * h).max(1.0),
        rot: 0.0,
        flip_h: false,
        flip_v: false,
        ch: None,
    }
}

fn match_layout<'a>(tree: &'a XNode, ph: &Ph) -> Option<&'a XNode> {
    let n = norm(&ph.typ);
    if n == "title" {
        return find_ph(tree, |p| norm(&p.typ) == "title");
    }
    if let Some(i) = ph.idx
        && let Some(found) = find_ph(tree, |p| p.idx == Some(i))
    {
        return Some(found);
    }
    find_ph(tree, |p| p.typ == ph.typ).or_else(|| find_ph(tree, |p| norm(&p.typ) == n))
}

fn match_master<'a>(tree: &'a XNode, typ: &str) -> Option<&'a XNode> {
    find_ph(tree, |p| p.typ == typ).or_else(|| find_ph(tree, |p| norm(&p.typ) == norm(typ)))
}

// ------------------------------------------------------------------ transforms

#[derive(Debug, Clone, Copy)]
struct Xfrm {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    rot: f32,
    flip_h: bool,
    flip_v: bool,
    ch: Option<(f32, f32, f32, f32)>,
}

impl Xfrm {
    fn parse(n: &XNode) -> Option<Self> {
        let off = n.child("off");
        let ext = n.child("ext")?;
        let fin = |v: f32| if v.is_finite() { v } else { 0.0 };
        let ch = match (n.child("chOff"), n.child("chExt")) {
            (Some(o), Some(e)) => Some((
                fin(emu_attr(o, "x").unwrap_or(0.0)),
                fin(emu_attr(o, "y").unwrap_or(0.0)),
                fin(emu_attr(e, "cx").unwrap_or(0.0)),
                fin(emu_attr(e, "cy").unwrap_or(0.0)),
            )),
            _ => None,
        };
        Some(Self {
            x: fin(off.and_then(|o| emu_attr(o, "x")).unwrap_or(0.0)),
            y: fin(off.and_then(|o| emu_attr(o, "y")).unwrap_or(0.0)),
            w: fin(emu_attr(ext, "cx").unwrap_or(0.0)).max(0.0),
            h: fin(emu_attr(ext, "cy").unwrap_or(0.0)).max(0.0),
            rot: fin(n.attr_f("rot").map_or(0.0, |r| (r / 60_000.0) as f32)),
            flip_h: n.attr_bool("flipH").unwrap_or(false),
            flip_v: n.attr_bool("flipV").unwrap_or(false),
            ch,
        })
    }

    fn transform(&self) -> Transform {
        geom::place(
            self.x,
            self.y,
            self.w,
            self.h,
            self.rot,
            self.flip_h,
            self.flip_v,
        )
    }

    /// Text is never mirrored; a vertical flip turns it upside down.
    fn text_transform(&self) -> Transform {
        let rot = self.rot + if self.flip_v { 180.0 } else { 0.0 };
        geom::place(self.x, self.y, self.w, self.h, rot, false, false)
    }

    fn group_transform(&self) -> Transform {
        let base = self.transform();
        match self.ch {
            Some((cx, cy, cw, ch)) => {
                let sx = if cw > 0.0 { self.w / cw } else { 1.0 };
                let sy = if ch > 0.0 { self.h / ch } else { 1.0 };
                base.then(Transform::scale(sx, sy))
                    .then(Transform::translate(-cx, -cy))
            }
            None => base,
        }
    }
}

// ------------------------------------------------------------------ fills and lines

#[derive(Debug, Clone, PartialEq)]
enum Fill {
    Empty,
    Solid(Color),
    Grad {
        stops: Vec<(f32, Color)>,
        angle: f32,
        linear: bool,
        /// Path gradients: `circle`, `rect` or `shape`, and the focus rectangle
        /// `(l, t, r, b)` as fractions of the box.
        path: Option<(String, [f32; 4])>,
    },
    Blip {
        target: Option<String>,
        external: bool,
        crop: [f32; 4],
        /// `(tx, ty, sx, sy)`: tile offset in points and scale, when tiled.
        tile: Option<[f32; 4]>,
        /// Opacity from `a:alphaModFix`.
        alpha: f32,
    },
    Group,
}

fn src_rect(n: Option<&XNode>) -> [f32; 4] {
    let Some(n) = n else { return [0.0; 4] };
    let g = |k: &str| n.attr_f(k).map_or(0.0, |v| (v / 100_000.0) as f32);
    [g("l"), g("t"), g("r"), g("b")]
}

fn fill_el(el: &XNode, cc: &ColorCtx<'_>, rels: &Rels) -> Option<Fill> {
    Some(match el.local() {
        "noFill" => Fill::Empty,
        "solidFill" => Fill::Solid(color::color_in(el, cc).unwrap_or(Color::BLACK)),
        "gradFill" => {
            let mut stops: Vec<(f32, Color)> = el
                .child("gsLst")
                .map(|l| {
                    l.children_named("gs")
                        .filter_map(|g| {
                            Some((
                                g.attr_f("pos").map_or(0.0, |p| (p / 100_000.0) as f32),
                                color::color_in(g, cc)?,
                            ))
                        })
                        .collect()
                })
                .unwrap_or_default();
            stops.sort_by(|a, b| a.0.total_cmp(&b.0));
            let lin = el.child("lin");
            Fill::Grad {
                stops,
                angle: lin
                    .and_then(|l| l.attr_f("ang"))
                    .map_or(90.0, |a| (a / 60_000.0) as f32),
                linear: lin.is_some() || el.child("path").is_none(),
                path: el.child("path").filter(|_| lin.is_none()).map(|p| {
                    (
                        p.attr("path").unwrap_or("circle").to_string(),
                        src_rect(p.child("fillToRect")),
                    )
                }),
            }
        }
        "blipFill" => {
            let blip = el.child("blip");
            let embed = blip.and_then(|b| b.attr("embed"));
            let link = blip.and_then(|b| b.attr("link"));
            let fin = |v: f32| if v.is_finite() { v } else { 0.0 };
            Fill::Blip {
                target: embed.and_then(|id| rels.target(id)).map(str::to_string),
                external: embed.is_none() && link.is_some(),
                crop: src_rect(el.child("srcRect")),
                tile: el.child("tile").map(|t| {
                    let scale =
                        |k: &str| fin(t.attr_f(k).map_or(1.0, |v| (v / 100_000.0) as f32)).abs();
                    [
                        fin(emu_attr(t, "tx").unwrap_or(0.0)),
                        fin(emu_attr(t, "ty").unwrap_or(0.0)),
                        scale("sx"),
                        scale("sy"),
                    ]
                }),
                alpha: blip
                    .and_then(|b| b.child("alphaModFix"))
                    .and_then(|a| a.attr_f("amt"))
                    .map_or(1.0, |v| fin((v / 100_000.0) as f32).clamp(0.0, 1.0)),
            }
        }
        "pattFill" => Fill::Solid(
            el.child("fgClr")
                .and_then(|c| color::color_in(c, cc))
                .unwrap_or(Color::BLACK),
        ),
        "grpFill" => Fill::Group,
        _ => return None,
    })
}

fn fill_in(parent: &XNode, cc: &ColorCtx<'_>, rels: &Rels) -> Option<Fill> {
    parent.elements().find_map(|e| fill_el(e, cc, rels))
}

fn paint(fill: &Fill, w: f32, h: f32) -> Option<Paint> {
    match fill {
        Fill::Solid(c) if c.a > 0.0 => Some(Paint::Solid(*c)),
        Fill::Grad {
            stops,
            angle,
            linear,
            ..
        } => {
            if stops.len() == 1 {
                return stops.first().map(|s| Paint::Solid(s.1));
            }
            if stops.is_empty() {
                return None;
            }
            // Path (radial) gradients are approximated by a vertical linear one.
            let ang = if *linear { *angle } else { 90.0 };
            let (s, c) = ang.to_radians().sin_cos();
            let half = (w * c.abs() + h * s.abs()) / 2.0;
            let (cx, cy) = (w / 2.0, h / 2.0);
            Some(Paint::Linear {
                from: (cx - c * half, cy - s * half),
                to: (cx + c * half, cy + s * half),
                stops: stops.clone(),
            })
        }
        _ => None,
    }
}

#[derive(Debug, Clone, Default)]
struct LnSpec {
    fill: Option<Fill>,
    width: Option<f32>,
    dash: Option<Vec<f32>>,
    head: Option<Option<geom::LineEnd>>,
    tail: Option<Option<geom::LineEnd>>,
}

impl LnSpec {
    fn parse(ln: &XNode, cc: &ColorCtx<'_>, rels: &Rels) -> Self {
        let dash = ln
            .child("prstDash")
            .and_then(|d| d.attr("val"))
            .map(|v| match v {
                "dash" => vec![4.0, 3.0],
                "sysDash" => vec![3.0, 1.0],
                "dot" | "sysDot" => vec![1.0, 1.0],
                "lgDash" => vec![8.0, 3.0],
                "dashDot" => vec![4.0, 3.0, 1.0, 3.0],
                "lgDashDot" => vec![8.0, 3.0, 1.0, 3.0],
                "lgDashDotDot" => vec![8.0, 3.0, 1.0, 3.0, 1.0, 3.0],
                "sysDashDot" => vec![3.0, 1.0, 1.0, 1.0],
                "sysDashDotDot" => vec![3.0, 1.0, 1.0, 1.0, 1.0, 1.0],
                _ => Vec::new(),
            });
        Self {
            fill: fill_in(ln, cc, rels),
            width: emu_attr(ln, "w"),
            dash,
            head: ln.child("headEnd").map(geom::LineEnd::parse),
            tail: ln.child("tailEnd").map(geom::LineEnd::parse),
        }
    }

    fn under(self, lower: &LnSpec) -> Self {
        Self {
            fill: self.fill.or_else(|| lower.fill.clone()),
            width: self.width.or(lower.width),
            dash: self.dash.or_else(|| lower.dash.clone()),
            head: self.head.or(lower.head),
            tail: self.tail.or(lower.tail),
        }
    }

    /// Arrowheads and other line-end decorations of an open path.
    fn ends(&self, segs: &[PathSeg], stroke: &Stroke, t: Transform) -> Vec<VecItem> {
        let mut out = Vec::new();
        let Some(ends) = geom::open_ends(segs) else {
            return out;
        };
        let decos = [self.head.flatten(), self.tail.flatten()];
        for (end, (tip, dir)) in decos.into_iter().zip(ends) {
            let Some(end) = end else { continue };
            let (path, filled) = geom::line_end(end, tip, dir, stroke.width);
            out.push(VecItem::Path {
                segs: path,
                fill: filled.then(|| stroke.paint.clone()),
                stroke: (!filled).then(|| Stroke {
                    dash: Vec::new(),
                    ..stroke.clone()
                }),
                transform: t,
            });
        }
        out
    }

    fn stroke(&self) -> Option<Stroke> {
        let fill = self.fill.as_ref()?;
        let paint = paint(fill, 1.0, 1.0)?;
        let width = self.width.unwrap_or(0.75).max(0.0);
        Some(Stroke {
            paint,
            width,
            dash: self
                .dash
                .clone()
                .unwrap_or_default()
                .into_iter()
                .map(|d| d * width.max(0.5))
                .collect(),
        })
    }
}

// ------------------------------------------------------------------ text properties

#[derive(Debug, Clone, Default)]
struct RunProps {
    size: Option<f32>,
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    font: Option<String>,
    color: Option<Color>,
    baseline: Option<f32>,
}

impl RunProps {
    fn overlay(&mut self, o: &RunProps) {
        macro_rules! take {
            ($($f:ident),*) => {$( if o.$f.is_some() { self.$f = o.$f.clone(); } )*};
        }
        take!(size, bold, italic, underline, strike, font, color, baseline);
    }

    fn read(&mut self, el: &XNode, cc: &ColorCtx<'_>) {
        if let Some(sz) = el.attr_f("sz") {
            self.size = Some((sz / 100.0) as f32);
        }
        if let Some(b) = el.attr_bool("b") {
            self.bold = Some(b);
        }
        if let Some(i) = el.attr_bool("i") {
            self.italic = Some(i);
        }
        if let Some(u) = el.attr("u") {
            self.underline = Some(u != "none");
        }
        if let Some(s) = el.attr("strike") {
            self.strike = Some(s != "noStrike");
        }
        if let Some(b) = el.attr_f("baseline") {
            self.baseline = Some((b / 100_000.0) as f32);
        }
        for c in el.elements() {
            match c.local() {
                "solidFill" => {
                    if let Some(col) = color::color_in(c, cc) {
                        self.color = Some(col);
                    }
                }
                "gradFill" => {
                    if let Some(col) = c
                        .path(&["gsLst", "gs"])
                        .and_then(|g| color::color_in(g, cc))
                    {
                        self.color = Some(col);
                    }
                }
                "noFill" => {
                    self.color = Some(Color {
                        a: 0.0,
                        ..Color::BLACK
                    });
                }
                "latin" => {
                    if let Some(f) = c.attr("typeface") {
                        self.font = Some(f.to_string());
                    }
                }
                _ => {}
            }
        }
    }
}

#[derive(Debug, Clone)]
enum BulletKind {
    None,
    Char(String),
    Auto(String, u32),
}

#[derive(Debug, Clone, Default)]
struct ParaProps {
    align: Option<Align>,
    mar_l: Option<f32>,
    indent: Option<f32>,
    line: Option<Spacing>,
    before: Option<Spacing>,
    after: Option<Spacing>,
    bullet: Option<BulletKind>,
    bu_font: Option<String>,
    bu_color: Option<Color>,
    bu_size: Option<f32>,
    /// Bullet size in points (`a:buSzPts`), which wins over `bu_size`.
    bu_pts: Option<f32>,
    run: RunProps,
}

fn spacing(n: &XNode) -> Option<Spacing> {
    if let Some(p) = n.child("spcPct").and_then(|p| p.attr_f("val")) {
        return Some(Spacing::Pct((p / 100_000.0) as f32));
    }
    n.child("spcPts")
        .and_then(|p| p.attr_f("val"))
        .map(|v| Spacing::Pts((v / 100.0) as f32))
}

impl ParaProps {
    fn read(&mut self, el: &XNode, cc: &ColorCtx<'_>) {
        if let Some(a) = el.attr("algn") {
            self.align = Some(match a {
                "ctr" => Align::Center,
                "r" => Align::Right,
                "just" | "dist" | "justLow" | "thaiDist" => Align::Justify,
                _ => Align::Left,
            });
        }
        if let Some(v) = emu_attr(el, "marL") {
            self.mar_l = Some(v);
        }
        if let Some(v) = emu_attr(el, "indent") {
            self.indent = Some(v);
        }
        for c in el.elements() {
            match c.local() {
                "lnSpc" => self.line = spacing(c).or(self.line),
                "spcBef" => self.before = spacing(c).or(self.before),
                "spcAft" => self.after = spacing(c).or(self.after),
                "buNone" => self.bullet = Some(BulletKind::None),
                "buChar" => {
                    self.bullet = Some(BulletKind::Char(c.attr("char").unwrap_or("•").to_string()));
                }
                "buAutoNum" => {
                    self.bullet = Some(BulletKind::Auto(
                        c.attr("type").unwrap_or("arabicPeriod").to_string(),
                        c.attr_i("startAt")
                            .and_then(|v| u32::try_from(v).ok())
                            .unwrap_or(1),
                    ));
                }
                "buBlip" => self.bullet = Some(BulletKind::Char("•".into())),
                "buFont" => self.bu_font = c.attr("typeface").map(str::to_string),
                "buFontTx" => self.bu_font = None,
                "buClr" => self.bu_color = color::color_in(c, cc),
                "buClrTx" => self.bu_color = None,
                "buSzPct" => {
                    self.bu_size = c.attr_f("val").map(|v| (v / 100_000.0) as f32);
                    self.bu_pts = None;
                }
                "buSzPts" => {
                    self.bu_pts = c
                        .attr_f("val")
                        .map(|v| ((v / 100.0) as f32).clamp(1.0, 4000.0))
                        .filter(|v| v.is_finite());
                    self.bu_size = None;
                }
                "buSzTx" => {
                    self.bu_size = None;
                    self.bu_pts = None;
                }
                "defRPr" => self.run.read(c, cc),
                _ => {}
            }
        }
    }
}

/// Map symbol-font bullet characters to Unicode.
fn bullet_glyph(ch: &str, font: Option<&str>) -> String {
    let symbolic = font.is_some_and(|f| {
        let f = f.to_ascii_lowercase();
        f.contains("wingdings") || f == "symbol" || f.contains("webdings")
    });
    if !symbolic {
        return ch.to_string();
    }
    ch.chars()
        .map(|c| match c {
            'Ø' | 'Ü' => '➢',
            '§' => '▪',
            'ü' => '✓',
            'q' => '❑',
            'v' => '❖',
            'n' => '■',
            'l' => '●',
            'o' => '□',
            'à' => '→',
            'Ÿ' | '·' | '\u{F0B7}' => '•',
            '\u{F0A7}' => '▪',
            '\u{F0D8}' => '➢',
            '\u{F0FC}' => '✓',
            c if (c as u32) >= 0xF000 && (c as u32) <= 0xF0FF => '•',
            c => c,
        })
        .collect()
}

fn level_nodes(lst: &XNode, lvl: usize) -> impl Iterator<Item = &XNode> {
    let key = format!("lvl{}pPr", lvl + 1);
    lst.child("defPPr")
        .into_iter()
        .chain(lst.elements().filter(move |e| e.local() == key))
}

/// Everything a text body inherits.
struct TextSrc<'a> {
    /// List-style nodes, lowest priority first.
    lists: Vec<&'a XNode>,
    /// `bodyPr` nodes, lowest priority first.
    body_prs: Vec<&'a XNode>,
    /// Color from `p:style/a:fontRef`, applied above the master styles.
    font_ref: Option<Color>,
    /// Extra run properties applied above the master styles (table styles).
    extra: Option<RunProps>,
    kind: BlockKind,
}

// ------------------------------------------------------------------ painter

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Layer {
    Master,
    Layout,
    Slide,
}

struct Painter<'a, 'c> {
    deck: &'a Deck<'c>,
    chain: &'a Chain,
    slide_no: usize,
    info: SlideInfo,
}

/// Colour of a gradient at `pos` (0 to 1), `stops` sorted by position.
fn sample(stops: &[(f32, Color)], pos: f32) -> Color {
    let Some(first) = stops.first() else {
        return Color::BLACK;
    };
    if pos <= first.0 {
        return first.1;
    }
    for pair in stops.windows(2) {
        if let [(p0, c0), (p1, c1)] = pair
            && pos <= *p1
        {
            let f = if p1 - p0 > 1e-6 {
                (pos - p0) / (p1 - p0)
            } else {
                1.0
            };
            return Color {
                r: c0.r + (c1.r - c0.r) * f,
                g: c0.g + (c1.g - c0.g) * f,
                b: c0.b + (c1.b - c0.b) * f,
                a: c0.a + (c1.a - c0.a) * f,
            };
        }
    }
    stops.last().map_or(Color::BLACK, |s| s.1)
}

/// A path (radial) gradient as concentric rings, outermost first: stop 0 is
/// at the focus and the last stop at the edge. `circle` rings are ellipses
/// clipped to the box; `rect` and `shape` rings are scaled copies of `outline`.
fn path_gradient(
    outline: &[PathSeg],
    stops: &[(f32, Color)],
    kind: &str,
    focus: [f32; 4],
    w: f32,
    h: f32,
    t: Transform,
) -> VecItem {
    const RINGS: usize = 32;
    let [l, tp, r, b] = focus;
    let cx = w * (l + (1.0 - l - r) / 2.0);
    let cy = h * (tp + (1.0 - tp - b) / 2.0);
    let rect = outline == geom::rect(0.0, 0.0, w, h).as_slice();
    let mut items = Vec::with_capacity(RINGS + 1);
    for i in 0..=RINGS {
        let f = 1.0 - i as f32 / RINGS as f32;
        if f <= 0.0 {
            break;
        }
        let color = sample(stops, f);
        let segs = if kind == "circle" && rect {
            // Reach the farthest corner from the focus.
            let rx = cx.max(w - cx) * std::f32::consts::SQRT_2 * f;
            let ry = cy.max(h - cy) * std::f32::consts::SQRT_2 * f;
            geom::ellipse(cx - rx, cy - ry, rx * 2.0, ry * 2.0)
        } else {
            let s = |x: f32, y: f32| (cx + (x - cx) * f, cy + (y - cy) * f);
            outline
                .iter()
                .map(|seg| match *seg {
                    PathSeg::MoveTo(x, y) => {
                        let (x, y) = s(x, y);
                        PathSeg::MoveTo(x, y)
                    }
                    PathSeg::LineTo(x, y) => {
                        let (x, y) = s(x, y);
                        PathSeg::LineTo(x, y)
                    }
                    PathSeg::QuadTo(a, b2, x, y) => {
                        let ((a, b2), (x, y)) = (s(a, b2), s(x, y));
                        PathSeg::QuadTo(a, b2, x, y)
                    }
                    PathSeg::CubicTo(a, b2, c, d, x, y) => {
                        let ((a, b2), (c, d), (x, y)) = (s(a, b2), s(c, d), s(x, y));
                        PathSeg::CubicTo(a, b2, c, d, x, y)
                    }
                    PathSeg::Close => PathSeg::Close,
                })
                .collect()
        };
        items.push(VecItem::Path {
            segs,
            fill: Some(Paint::Solid(color)),
            stroke: None,
            transform: Transform::IDENTITY,
        });
    }
    VecItem::Group {
        items,
        transform: t,
        opacity: 1.0,
        clip: (kind == "circle" && rect).then_some((0.0, 0.0, w, h)),
    }
}

/// A picture repeated over `(0, 0, w, h)`. `tile` is `(tx, ty, sx, sy)`: the
/// offset of the first tile in points and the scale of the picture's own size.
fn tiled(raster: Arc<Raster>, tile: [f32; 4], w: f32, h: f32, t: Transform, alpha: f32) -> VecItem {
    let [tx, ty, sx, sy] = tile;
    let dpi = raster
        .dpi
        .map(|d| d.0)
        .filter(|d| d.is_finite() && *d > 1.0)
        .unwrap_or(96.0);
    let mut tw = (raster.width as f32 * 72.0 / dpi * sx).max(0.5);
    let mut th = (raster.height as f32 * 72.0 / dpi * sy).max(0.5);
    // Bound the number of tiles; larger tiles beyond that.
    const MAX_TILES: f32 = 2500.0;
    let count = (w / tw + 2.0) * (h / th + 2.0);
    if count > MAX_TILES {
        let k = (count / MAX_TILES).sqrt();
        tw *= k;
        th *= k;
    }
    let x0 = tx.rem_euclid(tw) - tw;
    let y0 = ty.rem_euclid(th) - th;
    let mut items = Vec::new();
    let mut y = y0;
    while y < h && items.len() < 10_000 {
        let mut x = x0;
        while x < w && items.len() < 10_000 {
            items.push(VecItem::Image {
                raster: raster.clone(),
                x,
                y,
                w: tw,
                h: th,
                transform: Transform::IDENTITY,
            });
            x += tw;
        }
        y += th;
    }
    VecItem::Group {
        items,
        transform: t,
        opacity: alpha,
        clip: Some((0.0, 0.0, w, h)),
    }
}

/// An outer shadow (`a:outerShdw`): offset in points and colour with alpha.
/// Blur is not drawn; the shadow is a hard-edged offset copy of the outline.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Shadow {
    dx: f32,
    dy: f32,
    color: Color,
}

/// Largest shadow offset kept, in points; hostile distances are clamped.
const MAX_SHADOW: f32 = 2000.0;

impl Shadow {
    fn parse(sh: &XNode, cc: &ColorCtx<'_>) -> Option<Self> {
        let dist = sh
            .attr_f("dist")
            .filter(|d| d.is_finite())
            .map_or(0.0, |d| emu(d.max(0.0)))
            .clamp(0.0, MAX_SHADOW);
        let dir = sh
            .attr_f("dir")
            .filter(|d| d.is_finite())
            .map_or(0.0, |d| (d / 60_000.0).rem_euclid(360.0)) as f32;
        let color = color::color_in(sh, cc).unwrap_or(Color::rgba8(0, 0, 0, 255));
        if color.a <= 0.0 {
            return None;
        }
        let r = dir.to_radians();
        let (dx, dy) = (dist * r.cos(), dist * r.sin());
        (dx.is_finite() && dy.is_finite()).then_some(Self { dx, dy, color })
    }

    /// The shadow's own `effectLst`, if the shape property list has one. An
    /// empty `effectLst` turns inherited shadows off.
    fn in_sppr(sppr: &XNode, cc: &ColorCtx<'_>) -> Option<Option<Self>> {
        let lst = sppr.child("effectLst")?;
        Some(lst.child("outerShdw").and_then(|s| Self::parse(s, cc)))
    }

    /// An offset copy of `segs`, filled (or stroked, for outlines) with the shadow colour.
    fn item(
        &self,
        segs: &[PathSeg],
        filled: bool,
        stroke: Option<&Stroke>,
        t: Transform,
    ) -> VecItem {
        VecItem::Path {
            segs: segs.to_vec(),
            fill: filled.then_some(Paint::Solid(self.color)),
            stroke: if filled {
                None
            } else {
                stroke.map(|s| Stroke {
                    paint: Paint::Solid(self.color),
                    ..s.clone()
                })
            },
            transform: Transform::translate(self.dx, self.dy).then(t),
        }
    }
}

fn placeholder_box(label: &str, t: Transform, w: f32, h: f32) -> Vec<VecItem> {
    let gray = Color::rgba8(0x99, 0x99, 0x99, 255);
    let mut out = vec![VecItem::Path {
        segs: geom::rect(0.0, 0.0, w, h),
        fill: Some(Paint::Solid(Color::rgba8(0xEE, 0xEE, 0xEE, 255))),
        stroke: Some(Stroke {
            paint: Paint::Solid(gray),
            width: 0.75,
            dash: vec![3.0, 2.0],
        }),
        transform: t,
    }];
    let font = FontSpec {
        size: (h / 4.0).clamp(4.0, 12.0),
        ..FontSpec::default()
    };
    let tw = oxi_render::text::measure(label, &font);
    if tw < w {
        out.push(VecItem::Text {
            text: label.to_string(),
            x: (w - tw) / 2.0,
            y: h / 2.0 + font.size * 0.35,
            font,
            fill: Paint::Solid(gray),
            transform: t,
        });
    }
    out
}

impl<'a, 'c> Painter<'a, 'c> {
    fn sp_tree(part: &Part) -> Option<&XNode> {
        part.sp_tree()
    }

    fn paint(&mut self) -> Result<Vec<VecItem>> {
        let chain = self.chain;
        let mut out = self.background()?;
        let show = |p: &Part| p.xml.attr("showMasterSp") != Some("0");
        let slide_show = show(&chain.slide);
        let layout_show = chain.layout.as_ref().is_none_or(|l| show(l));
        if slide_show
            && layout_show
            && let Some(m) = &chain.master
            && let Some(tree) = Self::sp_tree(m)
        {
            self.walk(m, Layer::Master, tree, &mut out, None, 0)?;
        }
        if slide_show
            && let Some(l) = &chain.layout
            && let Some(tree) = Self::sp_tree(l)
        {
            self.walk(l, Layer::Layout, tree, &mut out, None, 0)?;
        }
        if let Some(tree) = Self::sp_tree(&chain.slide) {
            self.walk(&chain.slide, Layer::Slide, tree, &mut out, None, 0)?;
            self.harvest_missing(tree);
        }
        Ok(out)
    }

    /// Text from `<p:txBody>` that drawing skipped (no usable geometry).
    fn harvest_missing(&mut self, tree: &XNode) {
        let known: BTreeSet<String> = self
            .info
            .blocks
            .iter()
            .flat_map(|b| b.paras.iter().map(|p| p.text.trim().to_string()))
            .filter(|t| !t.is_empty())
            .collect();
        for sp in tree.find_all("sp") {
            if hidden(sp) {
                continue;
            }
            let Some(tx) = sp.child("txBody") else {
                continue;
            };
            let ph = ph_of(sp);
            let kind = match ph.as_ref().map(|p| norm(&p.typ)) {
                Some("title") => BlockKind::Title,
                Some("body") => BlockKind::Body,
                _ => BlockKind::Other,
            };
            let mut paras = Vec::new();
            for p in tx.children_named("p") {
                let text = para_text(p, Some(self.slide_no));
                let text = text.trim_end().to_string();
                if text.trim().is_empty() || known.contains(text.trim()) {
                    continue;
                }
                let lvl = p
                    .child("pPr")
                    .and_then(|x| x.attr_i("lvl"))
                    .unwrap_or(0)
                    .clamp(0, 8);
                let level = u32::try_from(lvl).unwrap_or(0);
                paras.push(OutPara {
                    level,
                    text,
                    bullet: false,
                });
            }
            if !paras.is_empty() {
                self.info.blocks.push(TextBlock { kind, paras });
            }
        }
    }

    fn background(&mut self) -> Result<Vec<VecItem>> {
        let chain = self.chain;
        let (w, h) = (self.deck.width, self.deck.height);
        let cc = chain.cc();
        let parts = [
            Some(&chain.slide),
            chain.layout.as_ref(),
            chain.master.as_ref(),
        ];
        let mut fill = None;
        for part in parts.into_iter().flatten() {
            let Some(bg) = part.xml.path(&["cSld", "bg"]) else {
                continue;
            };
            if let Some(pr) = bg.child("bgPr") {
                fill = fill_in(pr, &cc, &part.rels);
            } else if let Some(r) = bg.child("bgRef") {
                let ph = color::color_in(r, &cc);
                let idx = r.attr_i("idx").unwrap_or(0);
                let style = if idx >= 1001 {
                    usize::try_from(idx - 1001)
                        .ok()
                        .and_then(|i| chain.theme.bg_fills.get(i))
                } else if idx >= 1 {
                    usize::try_from(idx - 1)
                        .ok()
                        .and_then(|i| chain.theme.fills.get(i))
                } else {
                    None
                };
                fill = style
                    .and_then(|s| fill_el(s, &cc.with_ph(ph), &Rels::default()))
                    .or_else(|| ph.map(Fill::Solid));
            }
            break;
        }
        let fill =
            fill.unwrap_or_else(|| Fill::Solid(cc.scheme_color("bg1").unwrap_or(Color::WHITE)));
        let mut out = Vec::new();
        match &fill {
            Fill::Blip { .. } => {
                out.push(VecItem::Path {
                    segs: geom::rect(0.0, 0.0, w, h),
                    fill: Some(Paint::Solid(Color::WHITE)),
                    stroke: None,
                    transform: Transform::IDENTITY,
                });
                self.blip_items(&fill, Transform::IDENTITY, w, h, None, &mut out);
            }
            other => {
                if let Some(p) = paint(other, w, h) {
                    out.push(VecItem::Path {
                        segs: geom::rect(0.0, 0.0, w, h),
                        fill: Some(p),
                        stroke: None,
                        transform: Transform::IDENTITY,
                    });
                }
            }
        }
        Ok(out)
    }

    /// An image clipped to `(0, 0, w, h)` with `srcRect` cropping applied.
    /// `outline`, when the shape is not a rectangle, cuts the picture to it.
    fn blip_items(
        &mut self,
        fill: &Fill,
        t: Transform,
        w: f32,
        h: f32,
        outline: Option<&[PathSeg]>,
        out: &mut Vec<VecItem>,
    ) {
        let Fill::Blip {
            target,
            external,
            crop,
            tile,
            alpha,
        } = fill
        else {
            return;
        };
        if *external {
            self.deck.warn_once(
                "W-SLIDES-EXTERNAL",
                "image",
                "a linked (external) image was not fetched; drawn as a placeholder",
            );
            out.extend(placeholder_box("Linked image", t, w, h));
            return;
        }
        if !self.deck.render_images {
            return;
        }
        let raster = target.as_deref().and_then(|p| self.deck.raster(p));
        let Some(raster) = raster else {
            out.extend(placeholder_box("Picture", t, w, h));
            return;
        };
        if let Some(tile) = tile {
            out.push(tiled(raster, *tile, w, h, t, *alpha));
            return;
        }
        if let Some(segs) = outline
            && let Some(clipped) =
                oxi_render::raster::clip_raster(self.deck.ctx, &raster, *crop, segs, w, h)
        {
            out.push(VecItem::Group {
                items: vec![VecItem::Image {
                    raster: Arc::new(clipped),
                    x: 0.0,
                    y: 0.0,
                    w,
                    h,
                    transform: Transform::IDENTITY,
                }],
                transform: t,
                opacity: *alpha,
                clip: None,
            });
            return;
        }
        let [l, tp, r, b] = *crop;
        let fw = 1.0 - l - r;
        let fh = 1.0 - tp - b;
        let (iw, ih) = (
            if fw > 0.001 { w / fw } else { w },
            if fh > 0.001 { h / fh } else { h },
        );
        let image = VecItem::Image {
            raster,
            x: -l * iw,
            y: -tp * ih,
            w: iw,
            h: ih,
            transform: Transform::IDENTITY,
        };
        let cropped = crop.iter().any(|v| v.abs() > 1e-6);
        out.push(VecItem::Group {
            items: vec![image],
            transform: t,
            opacity: *alpha,
            clip: cropped.then_some((0.0, 0.0, w, h)),
        });
    }

    fn walk(
        &mut self,
        part: &Part,
        layer: Layer,
        tree: &XNode,
        out: &mut Vec<VecItem>,
        group_fill: Option<&Fill>,
        depth: u32,
    ) -> Result<()> {
        self.deck.ctx.limits.check_depth(depth)?;
        for el in tree.elements() {
            match el.local() {
                "sp" | "cxnSp" => self.draw_sp(part, layer, el, out, group_fill)?,
                "grpSp" => {
                    if hidden(el) {
                        continue;
                    }
                    let chain = self.chain;
                    let cc = chain.cc();
                    let pr = el.child("grpSpPr");
                    let xf = pr.and_then(|p| p.child("xfrm")).and_then(Xfrm::parse);
                    let gfill = pr.and_then(|p| fill_in(p, &cc, &part.rels));
                    let gfill = match gfill {
                        Some(Fill::Group) => group_fill.cloned(),
                        other => other,
                    };
                    let mut items = Vec::new();
                    self.walk(part, layer, el, &mut items, gfill.as_ref(), depth + 1)?;
                    out.push(VecItem::Group {
                        items,
                        transform: xf.map_or(Transform::IDENTITY, |x| x.group_transform()),
                        opacity: 1.0,
                        clip: None,
                    });
                }
                "pic" => self.draw_pic(part, layer, el, None, out)?,
                "graphicFrame" => self.draw_frame(part, layer, el, out)?,
                "AlternateContent" => {
                    if let Some(pick) = el.child("Fallback").or_else(|| el.child("Choice")) {
                        self.walk(part, layer, pick, out, group_fill, depth + 1)?;
                    }
                }
                "contentPart" => self.deck.warn_once(
                    "W-SLIDES-INK",
                    "ink",
                    "ink annotations (content parts) are not drawn",
                ),
                _ => {}
            }
        }
        Ok(())
    }

    /// Inherited placeholder shapes for a shape, most specific first.
    fn inherited(&self, layer: Layer, ph: Option<&Ph>) -> Vec<&'a XNode> {
        let chain: &'a Chain = self.chain;
        let Some(ph) = ph else { return Vec::new() };
        let mut out = Vec::new();
        match layer {
            Layer::Slide => {
                let lay = chain
                    .layout
                    .as_ref()
                    .and_then(|l| l.sp_tree())
                    .and_then(|t| match_layout(t, ph));
                let typ = lay
                    .and_then(ph_of)
                    .map_or_else(|| ph.typ.clone(), |p| p.typ);
                let mas = chain
                    .master
                    .as_ref()
                    .and_then(|m| m.sp_tree())
                    .and_then(|t| match_master(t, &typ));
                out.extend(lay);
                out.extend(mas);
            }
            Layer::Layout => {
                out.extend(
                    chain
                        .master
                        .as_ref()
                        .and_then(|m| m.sp_tree())
                        .and_then(|t| match_master(t, &ph.typ)),
                );
            }
            Layer::Master => {}
        }
        out
    }

    fn category(&self, ph: Option<&Ph>, inh: &[&'a XNode]) -> (Option<&'a XNode>, BlockKind) {
        let chain: &'a Chain = self.chain;
        let Some(ph) = ph else {
            return (self.deck.default_style.as_ref(), BlockKind::Other);
        };
        let mut typ = ph.typ.as_str();
        if typ == "obj"
            && let Some(t) = inh.first().and_then(|n| {
                nv_pr(n)
                    .and_then(|p| p.child("nvPr"))
                    .and_then(|p| p.child("ph"))
                    .and_then(|p| p.attr("type"))
            })
        {
            typ = t;
        }
        let styles = chain.master.as_ref().and_then(|m| m.xml.child("txStyles"));
        match norm(typ) {
            "title" => (styles.and_then(|s| s.child("titleStyle")), BlockKind::Title),
            "body" => (styles.and_then(|s| s.child("bodyStyle")), BlockKind::Body),
            _ => (styles.and_then(|s| s.child("otherStyle")), BlockKind::Other),
        }
    }

    fn style_fill(&self, style: Option<&XNode>) -> Option<Fill> {
        let chain = self.chain;
        let r = style?.child("fillRef")?;
        let cc = chain.cc();
        let ph = color::color_in(r, &cc);
        let idx = r.attr_i("idx").unwrap_or(0);
        if idx == 0 {
            return Some(Fill::Empty);
        }
        let list = if idx >= 1001 {
            &chain.theme.bg_fills
        } else {
            &chain.theme.fills
        };
        let i = usize::try_from(if idx >= 1001 { idx - 1001 } else { idx - 1 }).ok()?;
        match list.get(i) {
            Some(s) => fill_el(s, &cc.with_ph(ph), &Rels::default()),
            None => ph.map(Fill::Solid),
        }
    }

    fn style_line(&self, style: Option<&XNode>) -> Option<LnSpec> {
        let chain = self.chain;
        let r = style?.child("lnRef")?;
        let cc = chain.cc();
        let ph = color::color_in(r, &cc);
        let idx = r.attr_i("idx").unwrap_or(0);
        if idx <= 0 {
            return None;
        }
        let i = usize::try_from(idx - 1).ok()?;
        Some(match chain.theme.lines.get(i) {
            Some(ln) => LnSpec::parse(ln, &cc.with_ph(ph), &Rels::default()),
            None => LnSpec {
                fill: ph.map(Fill::Solid),
                width: Some(0.75 * idx as f32),
                ..LnSpec::default()
            },
        })
    }

    /// Shadow from the shape properties, then from the theme effect style.
    fn shadow(&self, sppr: &[&XNode], style: Option<&XNode>) -> Option<Shadow> {
        let cc = self.chain.cc();
        if let Some(s) = sppr.iter().find_map(|p| Shadow::in_sppr(p, &cc)) {
            return s;
        }
        let r = style?.child("effectRef")?;
        let idx = usize::try_from(r.attr_i("idx")?).ok()?.checked_sub(1)?;
        let ph = color::color_in(r, &cc);
        let sh = self
            .chain
            .theme
            .effects
            .get(idx)?
            .path(&["effectLst", "outerShdw"])?;
        Shadow::parse(sh, &cc.with_ph(ph))
    }

    fn geometry(&self, sppr: &[&XNode], w: f32, h: f32) -> (Vec<PathSeg>, bool, bool) {
        for pr in sppr {
            if let Some(p) = pr.child("prstGeom") {
                let name = p.attr("prst").unwrap_or("rect");
                let adj: Vec<(String, f64)> = p
                    .child("avLst")
                    .map(|l| {
                        l.children_named("gd")
                            .filter_map(|g| {
                                let v =
                                    g.attr("fmla")?.strip_prefix("val ")?.trim().parse().ok()?;
                                Some((g.attr("name")?.to_string(), v))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let line = geom::is_line_preset(name);
                return match geom::preset(name, w, h, &adj) {
                    Some(segs) => (segs, !line, true),
                    None => {
                        self.deck.presets.borrow_mut().insert(name.to_string());
                        (geom::rect(0.0, 0.0, w, h), true, true)
                    }
                };
            }
            if let Some(c) = pr.child("custGeom") {
                return match geom::cust_geom(c, w, h) {
                    Some((segs, fill)) => (segs, fill, true),
                    None => {
                        self.deck
                            .presets
                            .borrow_mut()
                            .insert("custGeom (guide formulas)".to_string());
                        (geom::rect(0.0, 0.0, w, h), true, true)
                    }
                };
            }
        }
        (geom::rect(0.0, 0.0, w, h), true, false)
    }

    fn draw_sp(
        &mut self,
        part: &Part,
        layer: Layer,
        el: &XNode,
        out: &mut Vec<VecItem>,
        group_fill: Option<&Fill>,
    ) -> Result<()> {
        if hidden(el) {
            return Ok(());
        }
        let ph = ph_of(el);
        if ph.is_some() && layer != Layer::Slide {
            return Ok(());
        }
        let chain = self.chain;
        let cc = chain.cc();
        let inh = self.inherited(layer, ph.as_ref());
        let sppr_own = el.child("spPr");
        let sppr: Vec<&XNode> = sppr_own
            .into_iter()
            .chain(inh.iter().filter_map(|n| n.child("spPr")))
            .collect();
        let has_text = el.child("txBody").is_some();
        let parsed = sppr
            .iter()
            .find_map(|p| p.child("xfrm"))
            .and_then(Xfrm::parse);
        let Some(xf) = parsed.or_else(|| {
            (ph.is_some() || has_text)
                .then(|| placeholder_xfrm(ph.as_ref(), self.deck.width, self.deck.height))
        }) else {
            return Ok(());
        };
        let style = el
            .child("style")
            .or_else(|| inh.iter().find_map(|n| n.child("style")));
        let (segs, fillable, _) = self.geometry(&sppr, xf.w, xf.h);

        // Fill: own spPr, then inherited spPr (with their own rels), then style.
        let mut fill = sppr_own.and_then(|p| fill_in(p, &cc, &part.rels));
        if fill.is_none() {
            fill = inh.iter().find_map(|n| {
                n.child("spPr")
                    .and_then(|p| fill_in(p, &cc, &Rels::default()))
            });
        }
        if fill.is_none() {
            fill = self.style_fill(style);
        }
        if let Some(Fill::Group) = fill {
            fill = group_fill.cloned();
        }
        let mut ln = LnSpec::default();
        for pr in sppr.iter().rev() {
            if let Some(l) = pr.child("ln") {
                ln = LnSpec::parse(l, &cc, &part.rels).under(&ln);
            }
        }
        if let Some(sl) = self.style_line(style) {
            ln = ln.under(&sl);
        }
        let t = xf.transform();
        let stroke = ln.stroke();
        let shadow_at = out.len();
        let mut fill_paint = if fillable {
            fill.as_ref().and_then(|f| paint(f, xf.w, xf.h))
        } else {
            None
        };
        if fillable
            && let Some(Fill::Grad {
                stops,
                path: Some((kind, focus)),
                ..
            }) = &fill
            && stops.len() > 1
        {
            out.push(path_gradient(&segs, stops, kind, *focus, xf.w, xf.h, t));
            fill_paint = None;
        }
        if let (true, Some(f @ Fill::Blip { .. })) = (fillable, &fill) {
            let outline = (segs != geom::rect(0.0, 0.0, xf.w, xf.h)).then_some(segs.as_slice());
            self.blip_items(f, t, xf.w, xf.h, outline, out);
        }
        let filled = fillable && fill.as_ref().is_some_and(|f| *f != Fill::Empty);
        if (filled || stroke.is_some())
            && let Some(sh) = self.shadow(&sppr, style)
        {
            // The shadow sits under everything the shape draws.
            out.insert(shadow_at, sh.item(&segs, filled, stroke.as_ref(), t));
        }
        let ends = stroke
            .as_ref()
            .map(|st| ln.ends(&segs, st, t))
            .unwrap_or_default();
        if fill_paint.is_some() || stroke.is_some() {
            out.push(VecItem::Path {
                segs,
                fill: fill_paint,
                stroke,
                transform: t,
            });
        }
        out.extend(ends);
        if layer == Layer::Slide {
            self.info.shapes += 1;
        }

        if let Some(tx) = el.child("txBody") {
            let (cat, kind) = self.category(ph.as_ref(), &inh);
            let mut lists: Vec<&XNode> = cat.into_iter().collect();
            for n in inh.iter().rev() {
                if let Some(l) = n.child("txBody").and_then(|t| t.child("lstStyle")) {
                    lists.push(l);
                }
            }
            if let Some(l) = tx.child("lstStyle") {
                lists.push(l);
            }
            let mut body_prs: Vec<&XNode> = inh
                .iter()
                .rev()
                .filter_map(|n| n.child("txBody").and_then(|t| t.child("bodyPr")))
                .collect();
            body_prs.extend(tx.child("bodyPr"));
            let vert = body_prs.iter().rev().find_map(|b| b.attr("vert"));
            let src = TextSrc {
                lists,
                body_prs,
                font_ref: style
                    .and_then(|s| s.child("fontRef"))
                    .and_then(|f| color::color_in(f, &cc)),
                extra: None,
                kind,
            };
            // SmartArt drawings carry a separate text rectangle.
            let txf = el.child("txXfrm").and_then(Xfrm::parse).unwrap_or(xf);
            let body = self.text_body(&src, tx, layer == Layer::Slide);
            // Vertical text is laid out in the rotated frame, then turned into place.
            let (bw, bh, turn) = match vert {
                Some("vert" | "eaVert" | "mongolianVert" | "wordArtVert") => (
                    txf.h,
                    txf.w,
                    Transform::translate(txf.w, 0.0).then(geom::rotate(90.0)),
                ),
                Some("vert270") => (
                    txf.h,
                    txf.w,
                    Transform::translate(0.0, txf.h).then(geom::rotate(270.0)),
                ),
                _ => (txf.w, txf.h, Transform::IDENTITY),
            };
            out.extend(tl::layout_body(
                self.deck.measurer(),
                &body,
                (0.0, 0.0, bw, bh),
                txf.text_transform().then(turn),
            ));
        }
        Ok(())
    }

    /// Build a text frame and record its text in the slide info.
    fn text_body(&mut self, src: &TextSrc<'_>, tx: &XNode, record: bool) -> TBody {
        let chain = self.chain;
        let cc = chain.cc();
        let theme = &chain.theme;

        let mut insets = [7.2f32, 3.6, 7.2, 3.6];
        let mut anchor = Anchor::Top;
        let mut wrap = true;
        let mut autofit = Autofit::None;
        for bp in &src.body_prs {
            for (i, k) in ["lIns", "tIns", "rIns", "bIns"].iter().enumerate() {
                if let (Some(v), Some(slot)) = (emu_attr(bp, k), insets.get_mut(i)) {
                    *slot = v.max(0.0);
                }
            }
            if let Some(a) = bp.attr("anchor") {
                anchor = match a {
                    "ctr" => Anchor::Middle,
                    "b" => Anchor::Bottom,
                    _ => Anchor::Top,
                };
            }
            if let Some(w) = bp.attr("wrap") {
                wrap = w != "none";
            }
            if let Some(n) = bp.child("normAutofit") {
                autofit = Autofit::Shrink {
                    font_scale: n.attr_f("fontScale").map(|v| (v / 100_000.0) as f32),
                    line_reduction: n
                        .attr_f("lnSpcReduction")
                        .map_or(0.0, |v| (v / 100_000.0) as f32),
                };
            } else if bp.child("noAutofit").is_some() || bp.child("spAutoFit").is_some() {
                autofit = Autofit::None;
            }
        }

        let tx1 = cc.scheme_color("tx1").unwrap_or(Color::BLACK);
        let mut paras = Vec::new();
        let mut out_paras = Vec::new();
        let mut counters: [(Option<String>, u32); 9] = Default::default();
        for p in tx.children_named("p") {
            let ppr = p.child("pPr");
            let lvl = ppr
                .and_then(|x| x.attr_i("lvl"))
                .and_then(|v| usize::try_from(v).ok())
                .unwrap_or(0)
                .min(8);
            let mut props = ParaProps::default();
            for (i, lst) in src.lists.iter().enumerate() {
                for n in level_nodes(lst, lvl) {
                    props.read(n, &cc);
                }
                if i == 0 {
                    if let Some(c) = src.font_ref {
                        props.run.color = Some(c);
                    }
                    if let Some(extra) = &src.extra {
                        props.run.overlay(extra);
                    }
                }
            }
            if src.lists.is_empty() {
                if let Some(c) = src.font_ref {
                    props.run.color = Some(c);
                }
                if let Some(extra) = &src.extra {
                    props.run.overlay(extra);
                }
            }
            if let Some(pp) = ppr {
                props.read(pp, &cc);
            }
            let make_run = |rp: &RunProps, text: String| TRun {
                text,
                font: FontSpec {
                    family: theme.font(rp.font.as_deref()),
                    size: rp.size.unwrap_or(18.0).clamp(1.0, 4000.0),
                    weight: if rp.bold.unwrap_or(false) { 700 } else { 400 },
                    italic: rp.italic.unwrap_or(false),
                },
                color: rp.color.unwrap_or(tx1),
                underline: rp.underline.unwrap_or(false),
                strike: rp.strike.unwrap_or(false),
                baseline: rp.baseline.unwrap_or(0.0),
            };
            let mut runs = Vec::new();
            for c in p.elements() {
                let mut rp = props.run.clone();
                if let Some(r) = c.child("rPr") {
                    rp.read(r, &cc);
                }
                match c.local() {
                    "r" => {
                        let t = c.child("t").map(XNode::text).unwrap_or_default();
                        if !t.is_empty() {
                            runs.push(make_run(&rp, t));
                        }
                    }
                    "br" => runs.push(make_run(&rp, "\n".into())),
                    "fld" => {
                        let t = match c.attr("type") {
                            Some("slidenum") => self.slide_no.to_string(),
                            _ => c.child("t").map(XNode::text).unwrap_or_default(),
                        };
                        if !t.is_empty() {
                            runs.push(make_run(&rp, t));
                        }
                    }
                    _ => {}
                }
            }
            let text: String = runs.iter().map(|r| r.text.as_str()).collect();
            let has_text = !text.trim().is_empty();
            let empty_size = p
                .child("endParaRPr")
                .and_then(|e| e.attr_f("sz"))
                .map(|v| (v / 100.0) as f32)
                .or(props.run.size)
                .unwrap_or(18.0);

            // Numbering counters: deeper levels restart below a shallower paragraph.
            for slot in counters.iter_mut().skip(lvl + 1) {
                *slot = (None, 0);
            }
            let first_size = runs.first().map_or(empty_size, |r| r.font.size);
            let first_color = runs.first().map_or(tx1, |r| r.color);
            let bullet = match (&props.bullet, has_text) {
                (Some(BulletKind::Char(ch)), true) => {
                    if let Some(slot) = counters.get_mut(lvl) {
                        *slot = (None, 0);
                    }
                    Some(TBullet {
                        text: bullet_glyph(ch, props.bu_font.as_deref()),
                        font: FontSpec {
                            family: runs
                                .first()
                                .map_or_else(|| theme.minor.clone(), |r| r.font.family.clone()),
                            size: props.bu_pts.unwrap_or_else(|| {
                                first_size * props.bu_size.unwrap_or(1.0).clamp(0.25, 4.0)
                            }),
                            weight: 400,
                            italic: false,
                        },
                        color: props.bu_color.unwrap_or(first_color),
                    })
                }
                (Some(BulletKind::Auto(scheme, start)), true) => {
                    let n = match counters.get_mut(lvl) {
                        Some(slot) => {
                            if slot.0.as_deref() == Some(scheme.as_str()) {
                                slot.1 += 1;
                            } else {
                                *slot = (Some(scheme.clone()), *start);
                            }
                            slot.1
                        }
                        None => *start,
                    };
                    Some(TBullet {
                        text: tl::autonum(scheme, n),
                        font: FontSpec {
                            size: props.bu_pts.unwrap_or_else(|| {
                                first_size * props.bu_size.unwrap_or(1.0).clamp(0.25, 4.0)
                            }),
                            ..runs.first().map(|r| r.font.clone()).unwrap_or_default()
                        },
                        color: props.bu_color.unwrap_or(first_color),
                    })
                }
                _ => {
                    if has_text && let Some(slot) = counters.get_mut(lvl) {
                        *slot = (None, 0);
                    }
                    None
                }
            };
            out_paras.push(OutPara {
                level: lvl as u32,
                text: text.trim_end().to_string(),
                bullet: bullet.is_some(),
            });
            paras.push(TPara {
                runs,
                align: props.align.unwrap_or(Align::Left),
                mar_l: props.mar_l.unwrap_or(0.0).max(0.0),
                indent: props.indent.unwrap_or(0.0),
                line: props.line.unwrap_or(Spacing::Pct(1.0)),
                before: props.before.unwrap_or(Spacing::Pts(0.0)),
                after: props.after.unwrap_or(Spacing::Pts(0.0)),
                bullet,
                empty_size,
            });
        }
        if record && out_paras.iter().any(|p| !p.text.trim().is_empty()) {
            self.info.blocks.push(TextBlock {
                kind: src.kind,
                paras: out_paras,
            });
        }
        TBody {
            paras,
            insets,
            anchor,
            wrap,
            autofit,
        }
    }

    fn draw_pic(
        &mut self,
        part: &Part,
        layer: Layer,
        el: &XNode,
        frame: Option<Xfrm>,
        out: &mut Vec<VecItem>,
    ) -> Result<()> {
        if hidden(el) {
            return Ok(());
        }
        let ph = ph_of(el);
        if ph.is_some() && layer != Layer::Slide {
            return Ok(());
        }
        let chain = self.chain;
        let cc = chain.cc();
        let inh = self.inherited(layer, ph.as_ref());
        let sppr_own = el.child("spPr");
        let parsed = frame.or_else(|| {
            sppr_own
                .into_iter()
                .chain(inh.iter().filter_map(|n| n.child("spPr")))
                .find_map(|p| p.child("xfrm"))
                .and_then(Xfrm::parse)
        });
        let Some(xf) = parsed.or_else(|| {
            ph.is_some()
                .then(|| placeholder_xfrm(ph.as_ref(), self.deck.width, self.deck.height))
        }) else {
            return Ok(());
        };
        let t = xf.transform();
        let fill = el
            .child("blipFill")
            .and_then(|b| fill_el(b, &cc, &part.rels));
        match &fill {
            Some(f @ Fill::Blip { .. }) => {
                if layer == Layer::Slide {
                    self.info.images += 1;
                }
                let sppr: Vec<&XNode> = sppr_own.into_iter().collect();
                let (segs, _, _) = self.geometry(&sppr, xf.w, xf.h);
                let style = el.child("style");
                if let Some(sh) = self.shadow(&sppr, style) {
                    out.push(sh.item(&segs, true, None, t));
                }
                let outline = (segs != geom::rect(0.0, 0.0, xf.w, xf.h)).then_some(segs.as_slice());
                self.blip_items(f, t, xf.w, xf.h, outline, out);
            }
            _ => {
                self.deck.warn_once(
                    "W-SLIDES-PICTURE",
                    &part.name,
                    "a picture without image data is drawn as a placeholder",
                );
                out.extend(placeholder_box("Picture", t, xf.w, xf.h));
            }
        }
        if let Some(stroke) = sppr_own
            .and_then(|p| p.child("ln"))
            .map(|l| LnSpec::parse(l, &cc, &part.rels))
            .and_then(|l| l.stroke())
        {
            out.push(VecItem::Path {
                segs: geom::rect(0.0, 0.0, xf.w, xf.h),
                fill: None,
                stroke: Some(stroke),
                transform: t,
            });
        }
        Ok(())
    }

    fn draw_frame(
        &mut self,
        part: &Part,
        layer: Layer,
        el: &XNode,
        out: &mut Vec<VecItem>,
    ) -> Result<()> {
        if hidden(el) {
            return Ok(());
        }
        let ph = ph_of(el);
        if ph.is_some() && layer != Layer::Slide {
            return Ok(());
        }
        let inh = self.inherited(layer, ph.as_ref());
        let Some(data) = el.path(&["graphic", "graphicData"]) else {
            return Ok(());
        };
        let xf = el
            .child("xfrm")
            .into_iter()
            .chain(inh.iter().filter_map(|n| n.path(&["spPr", "xfrm"])))
            .find_map(Xfrm::parse)
            .unwrap_or_else(|| placeholder_xfrm(ph.as_ref(), self.deck.width, self.deck.height));
        let uri = data.attr("uri").unwrap_or_default();
        let record = layer == Layer::Slide;
        if uri.ends_with("/table") {
            if let Some(tbl) = data.child("tbl") {
                if record {
                    self.info.tables += 1;
                }
                self.draw_table(part, xf, tbl, out, record);
            }
            return Ok(());
        }
        if uri.contains("/chart") {
            if record {
                self.info.charts += 1;
            }
            if let Some(pic) = data.find("pic") {
                return self.draw_pic(part, layer, pic, Some(xf), out);
            }
            let cc = self.chain.cc();
            let target = data
                .child("chart")
                .and_then(|c| c.attr_ns("id"))
                .and_then(|id| part.rels.target(id))
                .map(str::to_string);
            let parsed = match target.map(|t| self.deck.pkg.xml(&t)) {
                Some(Ok(x)) => x.map(|x| chart::Chart::parse(&x, &cc)),
                Some(Err(e)) => {
                    // A damaged chart part costs the chart, not the deck.
                    self.deck.warn_once(
                        "W-SLIDES-CHART",
                        &format!("{}#{}#err", part.name, xf.x),
                        format!(
                            "slide {}: chart part unreadable: {}",
                            self.slide_no, e.message
                        ),
                    );
                    None
                }
                None => None,
            };
            if record && let Some(title) = parsed.as_ref().and_then(|c| c.title.clone()) {
                self.info.blocks.push(TextBlock {
                    kind: BlockKind::Other,
                    paras: vec![OutPara {
                        level: 0,
                        text: title,
                        bullet: false,
                    }],
                });
            }
            if let Some(ch) = parsed.as_ref().filter(|c| c.drawable()) {
                if ch.truncated {
                    self.deck.warn_once(
                        "W-SLIDES-CHART",
                        &format!("{}#{}", part.name, xf.x),
                        format!(
                            "slide {}: a chart has more than {} series or {} points; the rest are not drawn",
                            self.slide_no,
                            chart::MAX_SERIES,
                            chart::MAX_POINTS
                        ),
                    );
                }
                let items = ch.draw(self.deck.measurer(), &cc, xf.transform(), xf.w, xf.h);
                // One chart part shown by many frames is drawn each time;
                // cap what a deck's charts may add in total.
                let total = self.deck.chart_items.get().saturating_add(items.len());
                if total > MAX_CHART_ITEMS {
                    self.deck.warn_once(
                        "W-SLIDES-CHART-BUDGET",
                        "deck",
                        format!(
                            "slide {}: charts in this deck draw more than {MAX_CHART_ITEMS} shapes; later charts are left out",
                            self.slide_no
                        ),
                    );
                    return Ok(());
                }
                self.deck.chart_items.set(total);
                out.extend(items);
                return Ok(());
            }
            self.deck.warn_once(
                "W-SLIDES-CHART",
                &format!("{}#{}", part.name, xf.x),
                format!(
                    "slide {}: a chart of a kind that is not drawn (or without cached values) is shown as a placeholder",
                    self.slide_no
                ),
            );
            let label = parsed
                .and_then(|c| c.title)
                .map_or_else(|| "Chart".to_string(), |t| format!("Chart: {t}"));
            out.extend(placeholder_box(&label, xf.transform(), xf.w, xf.h));
            return Ok(());
        }
        if record {
            self.info.objects += 1;
        }
        if uri.ends_with("/diagram") {
            if self.draw_diagram(part, data, xf, out)? {
                return Ok(());
            }
            self.deck.warn_once(
                "W-SLIDES-SMARTART",
                &format!("{}#{}", part.name, xf.x),
                format!(
                    "slide {}: SmartArt without a cached drawing is drawn as a placeholder",
                    self.slide_no
                ),
            );
            out.extend(placeholder_box("SmartArt", xf.transform(), xf.w, xf.h));
            return Ok(());
        }
        // OLE objects and anything else: use the cached picture when present. Never run them.
        if let Some(pic) = data.find("pic") {
            return self.draw_pic(part, layer, pic, Some(xf), out);
        }
        let label = if uri.ends_with("/ole") {
            "Embedded object"
        } else {
            "Object"
        };
        self.deck.warn_once(
            "W-SLIDES-OLE",
            &format!("{}#{}", part.name, xf.x),
            format!(
                "slide {}: an embedded object without a cached image is drawn as a placeholder",
                self.slide_no
            ),
        );
        out.extend(placeholder_box(label, xf.transform(), xf.w, xf.h));
        Ok(())
    }

    /// SmartArt: draw the cached drawing part PowerPoint stores beside the data model.
    fn draw_diagram(
        &mut self,
        part: &Part,
        data: &XNode,
        xf: Xfrm,
        out: &mut Vec<VecItem>,
    ) -> Result<bool> {
        let Some(dm) = data
            .child("relIds")
            .and_then(|r| r.attr("dm"))
            .and_then(|id| part.rels.target(id))
        else {
            return Ok(false);
        };
        let Some(model) = self.deck.pkg.xml(dm)? else {
            return Ok(false);
        };
        let drawing = model
            .find("dataModelExt")
            .and_then(|e| e.attr("relId"))
            .and_then(|id| part.rels.target(id))
            .map(str::to_string);
        let Some(drawing) = drawing else {
            return Ok(false);
        };
        let Some(dpart) = self.deck.part(&drawing)? else {
            return Ok(false);
        };
        let Some(tree) = dpart.xml.child("spTree") else {
            return Ok(false);
        };
        let mut items = Vec::new();
        // Shapes in the drawing are slide shapes without placeholders.
        self.walk(&dpart, Layer::Layout, tree, &mut items, None, 1)?;
        out.push(VecItem::Group {
            items,
            transform: Transform::translate(xf.x, xf.y),
            opacity: 1.0,
            clip: None,
        });
        Ok(true)
    }

    fn draw_table(
        &mut self,
        part: &Part,
        xf: Xfrm,
        tbl: &XNode,
        out: &mut Vec<VecItem>,
        record: bool,
    ) {
        let chain = self.chain;
        let cc = chain.cc();
        let cols: Vec<f32> = tbl
            .child("tblGrid")
            .map(|g| {
                g.children_named("gridCol")
                    .map(|c| emu_attr(c, "w").unwrap_or(0.0).max(0.0))
                    .collect()
            })
            .unwrap_or_default();
        if cols.is_empty() {
            return;
        }
        let rows: Vec<&XNode> = tbl.children_named("tr").collect();
        let pr = tbl.child("tblPr");
        let flag = |k: &str| pr.and_then(|p| p.attr_bool(k)).unwrap_or(false);
        let style = pr
            .and_then(|p| p.child("tableStyleId"))
            .map(|s| s.text())
            .and_then(|id| self.deck.table_style(&id));
        let nrows = rows.len();
        let ncols = cols.len();

        // Style parts applicable to a cell, lowest priority first.
        let parts_for = |r: usize, c: usize| -> Vec<&XNode> {
            let Some(st) = style else { return Vec::new() };
            let mut names = vec!["wholeTbl"];
            let data_row = if flag("firstRow") {
                r.checked_sub(1)
            } else {
                Some(r)
            };
            if flag("bandRow")
                && let Some(dr) = data_row
            {
                names.push(if dr % 2 == 0 { "band1H" } else { "band2H" });
            }
            if flag("bandCol") {
                let dc = if flag("firstCol") {
                    c.checked_sub(1)
                } else {
                    Some(c)
                };
                if let Some(dc) = dc {
                    names.push(if dc % 2 == 0 { "band1V" } else { "band2V" });
                }
            }
            if flag("firstCol") && c == 0 {
                names.push("firstCol");
            }
            if flag("lastCol") && c + 1 == ncols {
                names.push("lastCol");
            }
            if flag("firstRow") && r == 0 {
                names.push("firstRow");
            }
            if flag("lastRow") && r + 1 == nrows {
                names.push("lastRow");
            }
            names.into_iter().filter_map(|n| st.child(n)).collect()
        };
        let style_fill = |parts: &[&XNode]| -> Option<Fill> {
            parts.iter().rev().find_map(|p| {
                let tc = p.child("tcStyle")?;
                if let Some(f) = tc.child("fill") {
                    return fill_in(f, &cc, &Rels::default());
                }
                tc.child("fillRef")
                    .and_then(|r| color::color_in(r, &cc))
                    .map(Fill::Solid)
            })
        };
        let style_text = |parts: &[&XNode]| -> RunProps {
            let mut rp = RunProps::default();
            for p in parts {
                if let Some(t) = p.child("tcTxStyle") {
                    if let Some(b) = t.attr("b") {
                        rp.bold = Some(b == "on");
                    }
                    if let Some(i) = t.attr("i") {
                        rp.italic = Some(i == "on");
                    }
                    // A colour of its own wins over the font reference's colour.
                    if let Some(c) = color::color_in(t, &cc)
                        .or_else(|| t.child("fontRef").and_then(|f| color::color_in(f, &cc)))
                    {
                        rp.color = Some(c);
                    }
                }
            }
            rp
        };
        let border = |parts: &[&XNode], side: &str| -> Option<LnSpec> {
            parts.iter().rev().find_map(|p| {
                let ln = p.path(&["tcStyle", "tcBdr", side, "ln"])?;
                Some(LnSpec::parse(ln, &cc, &Rels::default()))
            })
        };

        // Pass 1: grid occupancy and text bodies.
        struct CellPlan<'x> {
            r: usize,
            c: usize,
            cs: usize,
            rs: usize,
            tc: &'x XNode,
            body: TBody,
            parts: Vec<&'x XNode>,
        }
        let mut plans: Vec<CellPlan<'_>> = Vec::new();
        let mut row_text: Vec<OutPara> = Vec::new();
        for (r, tr) in rows.iter().enumerate() {
            let mut cells_text = Vec::new();
            for (c, tc) in tr.children_named("tc").enumerate() {
                if c >= ncols {
                    break;
                }
                if tc.attr_bool("hMerge").unwrap_or(false)
                    || tc.attr_bool("vMerge").unwrap_or(false)
                {
                    continue;
                }
                let cs = tc
                    .attr_i("gridSpan")
                    .and_then(|v| usize::try_from(v).ok())
                    .unwrap_or(1)
                    .clamp(1, ncols - c);
                let rs = tc
                    .attr_i("rowSpan")
                    .and_then(|v| usize::try_from(v).ok())
                    .unwrap_or(1)
                    .clamp(1, nrows - r);
                let parts = parts_for(r, c);
                let tcpr = tc.child("tcPr");
                let mar = |k: &str, d: f32| tcpr.and_then(|p| emu_attr(p, k)).unwrap_or(d).max(0.0);
                let mut body = match tc.child("txBody") {
                    Some(tx) => {
                        let src = TextSrc {
                            lists: self.deck.default_style.iter().collect(),
                            body_prs: Vec::new(),
                            font_ref: None,
                            extra: Some(style_text(&parts)),
                            kind: BlockKind::Table,
                        };
                        self.text_body(&src, tx, false)
                    }
                    None => TBody {
                        paras: Vec::new(),
                        insets: [0.0; 4],
                        anchor: Anchor::Top,
                        wrap: true,
                        autofit: Autofit::None,
                    },
                };
                body.insets = [
                    mar("marL", 7.2),
                    mar("marT", 3.6),
                    mar("marR", 7.2),
                    mar("marB", 3.6),
                ];
                body.anchor = match tcpr.and_then(|p| p.attr("anchor")) {
                    Some("ctr") => Anchor::Middle,
                    Some("b") => Anchor::Bottom,
                    _ => Anchor::Top,
                };
                cells_text.push(
                    tc.child("txBody")
                        .map(|t| {
                            t.children_named("p")
                                .map(|p| para_text(p, Some(self.slide_no)))
                                .collect::<Vec<_>>()
                                .join(" ")
                        })
                        .unwrap_or_default(),
                );
                plans.push(CellPlan {
                    r,
                    c,
                    cs,
                    rs,
                    tc,
                    body,
                    parts,
                });
            }
            row_text.push(OutPara {
                level: 0,
                text: cells_text.join("\t"),
                bullet: false,
            });
        }
        if record {
            self.info.blocks.push(TextBlock {
                kind: BlockKind::Table,
                paras: row_text,
            });
        }

        // Pass 2: row heights grow to fit single-row cells.
        let mut heights: Vec<f32> = rows
            .iter()
            .map(|tr| emu_attr(tr, "h").unwrap_or(0.0).max(0.0))
            .collect();
        let col_x: Vec<f32> = std::iter::once(0.0)
            .chain(cols.iter().scan(0.0, |acc, w| {
                *acc += w;
                Some(*acc)
            }))
            .collect();
        let span_w = |c: usize, cs: usize| -> f32 {
            col_x.get(c + cs).copied().unwrap_or(0.0) - col_x.get(c).copied().unwrap_or(0.0)
        };
        for p in plans.iter().filter(|p| p.rs == 1) {
            let need = tl::body_height(self.deck.measurer(), &p.body, span_w(p.c, p.cs));
            if let Some(h) = heights.get_mut(p.r) {
                *h = h.max(need);
            }
        }
        let row_y: Vec<f32> = std::iter::once(0.0)
            .chain(heights.iter().scan(0.0, |acc, h| {
                *acc += h;
                Some(*acc)
            }))
            .collect();

        // Pass 3: draw fills, text and borders.
        let mut items = Vec::new();
        let mut borders = Vec::new();
        for p in &plans {
            let x = col_x.get(p.c).copied().unwrap_or(0.0);
            let y = row_y.get(p.r).copied().unwrap_or(0.0);
            let w = span_w(p.c, p.cs);
            let h = row_y.get(p.r + p.rs).copied().unwrap_or(y) - y;
            let tcpr = p.tc.child("tcPr");
            let fill = tcpr
                .and_then(|t| fill_in(t, &cc, &part.rels))
                .or_else(|| style_fill(&p.parts));
            if let Some(paint) = fill.as_ref().and_then(|f| paint(f, w, h)) {
                items.push(VecItem::Path {
                    segs: geom::rect(x, y, w, h),
                    fill: Some(paint),
                    stroke: None,
                    transform: Transform::IDENTITY,
                });
            }
            items.extend(tl::layout_body(
                self.deck.measurer(),
                &p.body,
                (x, y, w, h),
                Transform::IDENTITY,
            ));
            let whole: Vec<&XNode> = style
                .and_then(|s| s.child("wholeTbl"))
                .into_iter()
                .collect();
            let edges = [
                (
                    "lnL",
                    if p.c == 0 { "left" } else { "insideV" },
                    (x, y, x, y + h),
                ),
                (
                    "lnR",
                    if p.c + p.cs >= ncols {
                        "right"
                    } else {
                        "insideV"
                    },
                    (x + w, y, x + w, y + h),
                ),
                (
                    "lnT",
                    if p.r == 0 { "top" } else { "insideH" },
                    (x, y, x + w, y),
                ),
                (
                    "lnB",
                    if p.r + p.rs >= nrows {
                        "bottom"
                    } else {
                        "insideH"
                    },
                    (x, y + h, x + w, y + h),
                ),
            ];
            for (own, side, (x1, y1, x2, y2)) in edges {
                let spec = tcpr
                    .and_then(|t| t.child(own))
                    .map(|l| LnSpec::parse(l, &cc, &part.rels))
                    .or_else(|| border(&whole, side));
                if let Some(stroke) = spec.and_then(|s| s.stroke()) {
                    borders.push(VecItem::Path {
                        segs: vec![PathSeg::MoveTo(x1, y1), PathSeg::LineTo(x2, y2)],
                        fill: None,
                        stroke: Some(stroke),
                        transform: Transform::IDENTITY,
                    });
                }
            }
        }
        items.extend(borders);
        out.push(VecItem::Group {
            items,
            transform: Transform::translate(xf.x, xf.y),
            opacity: 1.0,
            clip: None,
        });
    }
}

/// Decode a PPTX into pages plus per-slide structure.
pub(crate) fn decode(ctx: &Ctx, data: Bytes, render_images: bool) -> Result<Decoded> {
    let deck = Deck::open(ctx, data, render_images)?;
    let n = deck.slides.len();
    let mut pages = Vec::with_capacity(n);
    let mut infos = Vec::with_capacity(n);
    for (i, name) in deck.slides.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, n as u64, "page");
        let page_no = i as u64 + 1;
        let Some(slide) = deck.part(name).map_err(|e| e.at_page(page_no))? else {
            ctx.warn(
                "W-SLIDES-MISSING-SLIDE",
                format!("slide part `{name}` is missing; it was skipped"),
            );
            continue;
        };
        let chain = deck.chain(slide.clone()).map_err(|e| e.at_page(page_no))?;
        let mut painter = Painter {
            deck: &deck,
            chain: &chain,
            slide_no: i + 1,
            info: SlideInfo {
                hidden: slide.xml.attr("show") == Some("0"),
                ..SlideInfo::default()
            },
        };
        let items = painter.paint().map_err(|e| e.at_page(page_no))?;
        let mut info = painter.info;
        info.notes = deck.notes(&slide).map_err(|e| e.at_page(page_no))?;
        pages.push(Page {
            content: Vector {
                width: deck.width,
                height: deck.height,
                items,
            },
            notes: info.notes.clone(),
        });
        infos.push(info);
    }
    ctx.progress(n as u64, n as u64, "page");
    let presets = deck.presets.borrow();
    if !presets.is_empty() {
        ctx.warn(
            "W-SLIDES-GEOMETRY",
            format!(
                "unsupported shape geometry drawn as bounding rectangles: {}",
                presets.iter().cloned().collect::<Vec<_>>().join(", ")
            ),
        );
    }
    Ok(Decoded {
        pages: Pages {
            pages,
            meta: deck.meta.clone(),
        },
        slides: infos,
    })
}

/// Media used by slides, in slide order, each part once.
pub(crate) fn media(ctx: &Ctx, data: Bytes) -> Result<Vec<Media>> {
    let deck = Deck::open(ctx, data, false)?;
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for (i, name) in deck.slides.iter().enumerate() {
        ctx.check_cancelled()?;
        let Some(slide) = deck.part(name)? else {
            continue;
        };
        for rel in slide.rels.of_type("image").filter(|r| !r.external) {
            if !seen.insert(rel.target.clone()) {
                continue;
            }
            if let Some(bytes) = deck.pkg.bytes(&rel.target)? {
                out.push(Media {
                    slide: i + 1,
                    part: rel.target.clone(),
                    data: bytes,
                });
            }
        }
    }
    Ok(out)
}
