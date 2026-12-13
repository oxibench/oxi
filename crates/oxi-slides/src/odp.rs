//! ODP (OpenDocument presentation) to `Pages`.
//!
//! Draw pages map to pages. Shapes carry absolute positions in `svg:x`/`svg:y`
//! or a `draw:transform`; styles resolve through automatic and common styles
//! with parent inheritance. Master-page shapes are drawn behind each page.

use crate::color;
use crate::geom;
use crate::model::{BlockKind, Decoded, Media, OutPara, SlideInfo, TextBlock};
use crate::opc;
use crate::textlayout::{self as tl, Anchor, Autofit, Spacing, TBody, TBullet, TPara, TRun};
use crate::xml::{self, XChild, XNode};
use crate::zip::Zip;
use oxi_core::ir::{
    Align, Color, FontSpec, Meta, Page, Pages, Paint, PathSeg, Raster, Stroke, Transform, VecItem,
    Vector,
};
use oxi_core::{Blob, Bytes, Ctx, IrKind, OxiError, Result, Value};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// Parse an ODF length into points.
pub(crate) fn length(s: &str) -> Option<f32> {
    let s = s.trim();
    let split = s
        .find(|c: char| c.is_ascii_alphabetic() || c == '%')
        .unwrap_or(s.len());
    let (num, unit) = s.split_at(split);
    let v: f32 = num.trim().parse().ok().filter(|v: &f32| v.is_finite())?;
    Some(match unit {
        "cm" => v * 72.0 / 2.54,
        "mm" => v * 72.0 / 25.4,
        "in" | "inch" => v * 72.0,
        "pt" | "" => v,
        "pc" => v * 12.0,
        "px" => v * 0.75,
        _ => return None,
    })
}

fn pct(s: &str) -> Option<f32> {
    s.trim()
        .strip_suffix('%')?
        .trim()
        .parse::<f32>()
        .ok()
        .filter(|v| v.is_finite())
        .map(|v| v / 100.0)
}

type StyleMap = BTreeMap<(String, String), XNode>;

#[derive(Default)]
struct Styles {
    common: StyleMap,
    auto_styles: StyleMap,
    auto_content: StyleMap,
    defaults: BTreeMap<String, XNode>,
    lists_common: BTreeMap<String, XNode>,
    lists_styles: BTreeMap<String, XNode>,
    lists_content: BTreeMap<String, XNode>,
    gradients: BTreeMap<String, XNode>,
    fill_images: BTreeMap<String, XNode>,
    page_layouts: BTreeMap<String, XNode>,
    fonts: BTreeMap<String, String>,
    masters: BTreeMap<String, XNode>,
}

fn collect(into: &mut StyleMap, lists: &mut BTreeMap<String, XNode>, container: &XNode) {
    for s in container.elements() {
        match s.local() {
            "style" => {
                if let (Some(f), Some(n)) = (s.attr_q("style:family"), s.attr_q("style:name")) {
                    into.insert((f.to_string(), n.to_string()), s.clone());
                }
            }
            "list-style" => {
                if let Some(n) = s.attr_q("style:name") {
                    lists.insert(n.to_string(), s.clone());
                }
            }
            _ => {}
        }
    }
}

impl Styles {
    fn load(styles: Option<&XNode>, content: &XNode) -> Self {
        let mut st = Self::default();
        let mut fonts = |root: &XNode| {
            if let Some(decls) = root.child("font-face-decls") {
                for f in decls.children_named("font-face") {
                    if let (Some(n), Some(fam)) =
                        (f.attr_q("style:name"), f.attr_q("svg:font-family"))
                    {
                        st.fonts
                            .insert(n.to_string(), fam.trim_matches(['\'', '"']).to_string());
                    }
                }
            }
        };
        if let Some(s) = styles {
            fonts(s);
        }
        fonts(content);
        if let Some(s) = styles {
            if let Some(common) = s.child("styles") {
                collect(&mut st.common, &mut st.lists_common, common);
                for e in common.elements() {
                    let name = e.attr_q("draw:name").map(str::to_string);
                    match (e.local(), name) {
                        ("default-style", _) => {
                            if let Some(f) = e.attr_q("style:family") {
                                st.defaults.insert(f.to_string(), e.clone());
                            }
                        }
                        ("gradient", Some(n)) => {
                            st.gradients.insert(n, e.clone());
                        }
                        ("fill-image", Some(n)) => {
                            st.fill_images.insert(n, e.clone());
                        }
                        _ => {}
                    }
                }
            }
            if let Some(auto) = s.child("automatic-styles") {
                collect(&mut st.auto_styles, &mut st.lists_styles, auto);
                for e in auto.children_named("page-layout") {
                    if let Some(n) = e.attr_q("style:name") {
                        st.page_layouts.insert(n.to_string(), e.clone());
                    }
                }
            }
            if let Some(m) = s.child("master-styles") {
                for e in m.children_named("master-page") {
                    if let Some(n) = e.attr_q("style:name") {
                        st.masters.insert(n.to_string(), e.clone());
                    }
                }
            }
        }
        if let Some(auto) = content.child("automatic-styles") {
            collect(&mut st.auto_content, &mut st.lists_content, auto);
        }
        st
    }

    fn get(&self, family: &str, name: &str, master: bool) -> Option<&XNode> {
        let key = (family.to_string(), name.to_string());
        let auto = if master {
            &self.auto_styles
        } else {
            &self.auto_content
        };
        auto.get(&key).or_else(|| self.common.get(&key))
    }

    fn list(&self, name: &str, master: bool) -> Option<&XNode> {
        let auto = if master {
            &self.lists_styles
        } else {
            &self.lists_content
        };
        auto.get(name).or_else(|| self.lists_common.get(name))
    }

    /// A property, following parent styles and then the family default.
    fn prop(
        &self,
        family: &str,
        name: Option<&str>,
        master: bool,
        props: &str,
        attr: &str,
    ) -> Option<&str> {
        let mut cur = name.and_then(|n| self.get(family, n, master));
        for _ in 0..32 {
            let Some(s) = cur else { break };
            if let Some(v) = s.child(props).and_then(|p| p.attr_q(attr)) {
                return Some(v);
            }
            cur = s
                .attr_q("style:parent-style-name")
                .and_then(|p| self.get(family, p, master));
        }
        self.defaults
            .get(family)
            .and_then(|d| d.child(props))
            .and_then(|p| p.attr_q(attr))
    }

    /// Like `prop` but without the family default.
    fn own_prop(
        &self,
        family: &str,
        name: &str,
        master: bool,
        props: &str,
        attr: &str,
    ) -> Option<&str> {
        let mut cur = self.get(family, name, master);
        for _ in 0..32 {
            let s = cur?;
            if let Some(v) = s.child(props).and_then(|p| p.attr_q(attr)) {
                return Some(v);
            }
            cur = s
                .attr_q("style:parent-style-name")
                .and_then(|p| self.get(family, p, master));
        }
        None
    }
}

/// A style reference: family and name.
type StyleRef = (&'static str, String);

fn shape_style(el: &XNode) -> Vec<StyleRef> {
    let mut v = Vec::new();
    if let Some(n) = el.attr_q("draw:style-name") {
        v.push(("graphic", n.to_string()));
    }
    if let Some(n) = el.attr_q("presentation:style-name") {
        v.push(("presentation", n.to_string()));
    }
    v
}

#[derive(Debug, Clone, Default)]
struct TextProps {
    size: Option<f32>,
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    color: Option<Color>,
    family: Option<String>,
    baseline: Option<f32>,
}

#[derive(Debug, Clone, Default)]
struct ParProps {
    align: Option<Align>,
    mar_l: Option<f32>,
    indent: Option<f32>,
    before: Option<f32>,
    after: Option<f32>,
    line: Option<Spacing>,
}

struct Doc<'c> {
    ctx: &'c Ctx,
    measurer: std::cell::OnceCell<oxi_render::text::Measurer<'c>>,
    zip: Zip,
    styles: Styles,
    rasters: RefCell<BTreeMap<String, Option<Arc<Raster>>>>,
    warned: RefCell<BTreeSet<String>>,
    presets: RefCell<BTreeSet<String>>,
    render_images: bool,
}

/// Per-page state.
struct Pg<'a, 'c> {
    doc: &'a Doc<'c>,
    master: bool,
    master_name: String,
    info: SlideInfo,
    record: bool,
}

const ODP_MIME: &str = "application/vnd.oasis.opendocument.presentation";

/// Open the package and parse content.xml and styles.xml.
fn open_parts(ctx: &Ctx, data: Bytes) -> Result<(Zip, XNode, Option<XNode>)> {
    let zip = Zip::open(data, &ctx.limits)?;
    if let Some(bad) = zip.unsafe_names.first() {
        return Err(OxiError::corrupt(
            "E-SLIDES-PATH-TRAVERSAL",
            format!("package entry `{bad}` escapes the package root"),
        ));
    }
    if let Some(m) = zip.read("mimetype")? {
        let m = String::from_utf8_lossy(&m);
        if !m.trim().starts_with(ODP_MIME) {
            return Err(OxiError::corrupt(
                "E-SLIDES-NOT-ODP",
                format!(
                    "the package is `{}`, not an OpenDocument presentation",
                    m.trim()
                ),
            ));
        }
    }
    let content_bytes = zip.read("content.xml")?.ok_or_else(|| {
        OxiError::corrupt("E-SLIDES-NO-CONTENT", "the package has no content.xml")
            .with_hint("the file is not an OpenDocument presentation, or it is damaged")
    })?;
    let content = xml::parse(&content_bytes, "content.xml", &ctx.limits)?;
    let styles = match zip.read("styles.xml")? {
        Some(b) => Some(xml::parse(&b, "styles.xml", &ctx.limits)?),
        None => None,
    };
    Ok((zip, content, styles))
}

fn draw_pages(content: &XNode) -> Vec<&XNode> {
    content
        .path(&["body", "presentation"])
        .map(|p| p.children_named("page").collect())
        .unwrap_or_default()
}

/// Read meta.xml.
fn meta(ctx: &Ctx, zip: &Zip) -> Result<Meta> {
    let mut m = Meta::default();
    let Some(b) = zip.read("meta.xml")? else {
        return Ok(m);
    };
    let x = xml::parse(&b, "meta.xml", &ctx.limits)?;
    let Some(meta) = x.child("meta") else {
        return Ok(m);
    };
    let get = |k: &str| {
        meta.child(k)
            .map(|n| n.text().trim().to_string())
            .filter(|s| !s.is_empty())
    };
    m.title = get("title");
    m.author = get("initial-creator").or_else(|| get("creator"));
    m.subject = get("subject");
    m.language = get("language");
    m.created = get("creation-date");
    m.modified = get("date");
    m.keywords = meta
        .children_named("keyword")
        .map(|k| k.text().trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    Ok(m)
}

impl<'c> Doc<'c> {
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

    /// Resolve an `xlink:href` to a package entry, or `None` for external targets.
    fn entry(&self, href: &str) -> Option<String> {
        let h = href.trim();
        if h.contains("://") || h.starts_with('/') || h.starts_with("file:") {
            return None;
        }
        opc::resolve("", h.trim_start_matches("./")).ok()
    }

    fn raster(&self, href: &str) -> Option<Arc<Raster>> {
        let Some(part) = self.entry(href) else {
            self.warn_once(
                "W-SLIDES-EXTERNAL",
                href,
                format!("linked image `{href}` was not fetched; drawn as a placeholder"),
            );
            return None;
        };
        if let Some(r) = self.rasters.borrow().get(&part) {
            return r.clone();
        }
        let file = part.rsplit('/').next().unwrap_or(&part).to_string();
        let res = (|| -> Result<Arc<Raster>> {
            let data = self.zip.read(&part)?.ok_or_else(|| {
                OxiError::corrupt("E-SLIDES-MISSING-PART", format!("`{part}` is missing"))
            })?;
            match self.ctx.to_ir(
                Value::Bytes(Blob::unknown(data).named(file.clone())),
                IrKind::Raster,
            )? {
                Value::Raster(r) => Ok(r),
                _ => Err(OxiError::internal("image decoder returned a non-raster")),
            }
        })();
        let r = match res {
            Ok(r) => Some(r),
            Err(e) => {
                self.warn_once(
                    "W-SLIDES-IMAGE",
                    &part,
                    format!(
                        "image `{part}` could not be decoded and is drawn as a placeholder: {}",
                        e.message
                    ),
                );
                None
            }
        };
        self.rasters.borrow_mut().insert(part, r.clone());
        r
    }

    fn page_size(&self, master: Option<&XNode>) -> (f32, f32) {
        let layout = master
            .and_then(|m| m.attr_q("style:page-layout-name"))
            .and_then(|n| self.styles.page_layouts.get(n))
            .and_then(|l| l.child("page-layout-properties"));
        let w = layout
            .and_then(|l| l.attr_q("fo:page-width"))
            .and_then(length)
            .filter(|v| *v > 0.0 && *v < 1.0e5);
        let h = layout
            .and_then(|l| l.attr_q("fo:page-height"))
            .and_then(length)
            .filter(|v| *v > 0.0 && *v < 1.0e5);
        (w.unwrap_or(792.0), h.unwrap_or(612.0))
    }
}

/// Parse `draw:transform`.
fn parse_transform(s: &str) -> Transform {
    let mut t = Transform::IDENTITY;
    let mut rest = s;
    while let Some(open) = rest.find('(') {
        let name = rest[..open].trim().trim_start_matches(',').trim();
        let Some(close) = rest[open..].find(')') else {
            break;
        };
        let args: Vec<&str> = rest[open + 1..open + close]
            .split([' ', ','])
            .filter(|a| !a.is_empty())
            .collect();
        let num = |i: usize| {
            args.get(i)
                .and_then(|a| a.trim().parse::<f32>().ok())
                .unwrap_or(0.0)
        };
        let len = |i: usize| args.get(i).and_then(|a| length(a)).unwrap_or(0.0);
        let step = match name {
            // Positive ODF angles turn counter-clockwise on screen.
            "rotate" => geom::rotate(-num(0).to_degrees()),
            "translate" => Transform::translate(len(0), len(1)),
            "scale" => Transform::scale(num(0), if args.len() > 1 { num(1) } else { num(0) }),
            "skewX" => Transform([1.0, 0.0, num(0).tan(), 1.0, 0.0, 0.0]),
            "skewY" => Transform([1.0, num(0).tan(), 0.0, 1.0, 0.0, 0.0]),
            "matrix" => Transform([num(0), num(1), num(2), num(3), len(4), len(5)]),
            _ => Transform::IDENTITY,
        };
        t = step.then(t);
        rest = &rest[open + close + 1..];
    }
    t
}

/// Geometry box and transform of a shape.
fn place(el: &XNode) -> (f32, f32, Transform) {
    let g = |k: &str| el.attr_q(k).and_then(length).unwrap_or(0.0);
    let (x, y, w, h) = (
        g("svg:x"),
        g("svg:y"),
        g("svg:width").max(0.0),
        g("svg:height").max(0.0),
    );
    let mut t = Transform::translate(x, y);
    if let Some(tr) = el.attr_q("draw:transform") {
        t = parse_transform(tr).then(t);
    }
    (w, h, t)
}

fn enhanced_preset(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "rectangle" | "flowchart-process" | "mso-spt1" => "rect",
        "round-rectangle" | "flowchart-alternate-process" => "roundRect",
        "ellipse" | "flowchart-connector" | "circle" => "ellipse",
        "isosceles-triangle" | "flowchart-extract" => "triangle",
        "right-triangle" => "rtTriangle",
        "diamond" | "flowchart-decision" => "diamond",
        "parallelogram" | "flowchart-data" => "parallelogram",
        "trapezoid" => "trapezoid",
        "hexagon" => "hexagon",
        "octagon" => "octagon",
        "pentagon" => "pentagon",
        "cross" => "plus",
        "right-arrow" => "rightArrow",
        "left-arrow" => "leftArrow",
        "up-arrow" => "upArrow",
        "down-arrow" => "downArrow",
        "chevron" => "chevron",
        "pentagon-right" => "homePlate",
        "star5" => "star5",
        "flowchart-terminator" => "flowChartTerminator",
        _ => return None,
    })
}

fn view_box(el: &XNode) -> Option<(f32, f32, f32, f32)> {
    let v: Vec<f32> = el
        .attr_q("svg:viewBox")?
        .split([' ', ','])
        .filter_map(|s| s.trim().parse().ok())
        .collect();
    match v.as_slice() {
        [a, b, c, d] => Some((*a, *b, *c, *d)),
        _ => None,
    }
}

impl<'a, 'c> Pg<'a, 'c> {
    fn styles(&self) -> &'a Styles {
        &self.doc.styles
    }

    fn graphic(&self, refs: &[StyleRef], attr: &str) -> Option<&'a str> {
        let st = self.styles();
        refs.iter()
            .rev()
            .find_map(|(f, n)| st.own_prop(f, n, self.master, "graphic-properties", attr))
            .or_else(|| {
                st.defaults
                    .get("graphic")
                    .and_then(|d| d.child("graphic-properties"))
                    .and_then(|p| p.attr_q(attr))
            })
    }

    fn fill(&self, refs: &[StyleRef], w: f32, h: f32) -> Option<Paint> {
        let kind = self.graphic(refs, "draw:fill").unwrap_or("solid");
        match kind {
            "none" => None,
            "gradient" => {
                let g = self
                    .graphic(refs, "draw:fill-gradient-name")
                    .and_then(|n| self.styles().gradients.get(n))?;
                let c1 = g.attr_q("draw:start-color").and_then(color::hex)?;
                let c2 = g.attr_q("draw:end-color").and_then(color::hex)?;
                // Angles are in tenths of a degree, counter-clockwise from "top to bottom".
                let ang = g
                    .attr_q("draw:angle")
                    .and_then(|a| {
                        let a = a.trim();
                        if let Some(d) = a.strip_suffix("deg") {
                            d.parse::<f32>().ok()
                        } else {
                            a.parse::<f32>().ok().map(|v| v / 10.0)
                        }
                    })
                    .unwrap_or(0.0);
                let dir = (90.0 - ang).to_radians();
                let (s, c) = dir.sin_cos();
                let half = (w * c.abs() + h * s.abs()) / 2.0;
                let (cx, cy) = (w / 2.0, h / 2.0);
                let stops = if g.attr_q("draw:style") == Some("axial") {
                    vec![(0.0, c2), (0.5, c1), (1.0, c2)]
                } else {
                    vec![(0.0, c1), (1.0, c2)]
                };
                Some(Paint::Linear {
                    from: (cx - c * half, cy - s * half),
                    to: (cx + c * half, cy + s * half),
                    stops,
                })
            }
            "bitmap" | "hatch" => Some(Paint::Solid(
                self.graphic(refs, "draw:fill-color")
                    .and_then(color::hex)
                    .unwrap_or(Color::rgba8(0xDD, 0xDD, 0xDD, 255)),
            )),
            _ => {
                let mut c = self
                    .graphic(refs, "draw:fill-color")
                    .and_then(color::hex)
                    .unwrap_or(Color::rgba8(0x72, 0x9F, 0xCF, 255));
                if let Some(o) = self.graphic(refs, "draw:opacity").and_then(pct) {
                    c.a = o.clamp(0.0, 1.0);
                }
                Some(Paint::Solid(c))
            }
        }
    }

    fn stroke(&self, refs: &[StyleRef]) -> Option<Stroke> {
        let kind = self.graphic(refs, "draw:stroke").unwrap_or("solid");
        if kind == "none" {
            return None;
        }
        let color = self
            .graphic(refs, "svg:stroke-color")
            .and_then(color::hex)
            .unwrap_or(Color::rgba8(0x34, 0x65, 0xA4, 255));
        let width = self
            .graphic(refs, "svg:stroke-width")
            .and_then(length)
            .unwrap_or(0.0)
            .max(0.5);
        Some(Stroke {
            paint: Paint::Solid(color),
            width,
            dash: if kind == "dash" {
                vec![4.0 * width, 3.0 * width]
            } else {
                Vec::new()
            },
        })
    }

    fn text_props(&self, sources: &[StyleRef], into: &mut TextProps) {
        let st = self.styles();
        for (fam, name) in sources {
            let g = |a: &str| st.own_prop(fam, name, self.master, "text-properties", a);
            if let Some(v) = g("fo:font-size") {
                if let Some(p) = pct(v) {
                    into.size = Some(into.size.unwrap_or(18.0) * p);
                } else if let Some(l) = length(v) {
                    into.size = Some(l);
                }
            }
            if let Some(v) = g("fo:font-weight") {
                into.bold = Some(v == "bold" || v.parse::<u32>().is_ok_and(|w| w >= 600));
            }
            if let Some(v) = g("fo:font-style") {
                into.italic = Some(v == "italic" || v == "oblique");
            }
            if let Some(v) = g("style:text-underline-style") {
                into.underline = Some(v != "none");
            }
            if let Some(v) = g("style:text-line-through-style") {
                into.strike = Some(v != "none");
            }
            if let Some(c) = g("fo:color").and_then(color::hex) {
                into.color = Some(c);
            }
            if let Some(f) = g("style:font-name") {
                into.family = Some(st.fonts.get(f).cloned().unwrap_or_else(|| f.to_string()));
            } else if let Some(f) = g("fo:font-family") {
                into.family = Some(f.trim_matches(['\'', '"']).to_string());
            }
            if let Some(v) = g("style:text-position") {
                let first = v.split_whitespace().next().unwrap_or_default();
                into.baseline = Some(match first {
                    "super" => 0.33,
                    "sub" => -0.33,
                    other => pct(other).unwrap_or(0.0),
                });
            }
        }
    }

    fn par_props(&self, sources: &[StyleRef], into: &mut ParProps) {
        let st = self.styles();
        for (fam, name) in sources {
            let g = |a: &str| st.own_prop(fam, name, self.master, "paragraph-properties", a);
            if let Some(v) = g("fo:text-align") {
                into.align = Some(match v {
                    "center" => Align::Center,
                    "end" | "right" => Align::Right,
                    "justify" => Align::Justify,
                    _ => Align::Left,
                });
            }
            if let Some(v) = g("fo:margin-left").and_then(length) {
                into.mar_l = Some(v);
            }
            if let Some(v) = g("fo:text-indent").and_then(length) {
                into.indent = Some(v);
            }
            if let Some(v) = g("fo:margin-top").and_then(length) {
                into.before = Some(v);
            }
            if let Some(v) = g("fo:margin-bottom").and_then(length) {
                into.after = Some(v);
            }
            if let Some(v) = g("fo:line-height") {
                into.line = pct(v)
                    .map(Spacing::Pct)
                    .or_else(|| length(v).map(Spacing::Pts));
            }
        }
    }

    /// Defaults from the family default style.
    fn default_text(&self) -> TextProps {
        let mut tp = TextProps::default();
        if let Some(d) = self.styles().defaults.get("graphic")
            && let Some(p) = d.child("text-properties")
        {
            if let Some(v) = p.attr_q("fo:font-size").and_then(length) {
                tp.size = Some(v);
            }
            if let Some(c) = p.attr_q("fo:color").and_then(color::hex) {
                tp.color = Some(c);
            }
            if let Some(f) = p.attr_q("style:font-name") {
                tp.family = Some(
                    self.styles()
                        .fonts
                        .get(f)
                        .cloned()
                        .unwrap_or_else(|| f.to_string()),
                );
            }
        }
        tp
    }

    fn make_run(tp: &TextProps, text: String) -> TRun {
        TRun {
            text,
            font: FontSpec {
                family: tp
                    .family
                    .clone()
                    .unwrap_or_else(|| "Liberation Sans".into()),
                size: tp.size.unwrap_or(18.0).clamp(1.0, 4000.0),
                weight: if tp.bold.unwrap_or(false) { 700 } else { 400 },
                italic: tp.italic.unwrap_or(false),
            },
            color: tp.color.unwrap_or(Color::BLACK),
            underline: tp.underline.unwrap_or(false),
            strike: tp.strike.unwrap_or(false),
            baseline: tp.baseline.unwrap_or(0.0),
        }
    }

    /// Collect runs from mixed content, collapsing whitespace as ODF requires.
    fn runs_of(&self, node: &XNode, base: &TextProps, out: &mut Vec<TRun>, depth: u32) {
        if depth > 32 {
            return;
        }
        for c in &node.children {
            match c {
                XChild::Text(t) => {
                    let mut s = String::new();
                    let mut last_space = out
                        .last()
                        .is_none_or(|r| r.text.ends_with(' ') || r.text == "\n");
                    for ch in t.chars() {
                        if ch.is_whitespace() {
                            if !last_space {
                                s.push(' ');
                                last_space = true;
                            }
                        } else {
                            s.push(ch);
                            last_space = false;
                        }
                    }
                    if !s.is_empty() {
                        out.push(Self::make_run(base, s));
                    }
                }
                XChild::El(e) => match e.local() {
                    "s" => {
                        let n = e
                            .attr_q("text:c")
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(1)
                            .min(1000);
                        out.push(Self::make_run(base, " ".repeat(n)));
                    }
                    "tab" => out.push(Self::make_run(base, "    ".into())),
                    "line-break" => out.push(Self::make_run(base, "\n".into())),
                    "span" | "a" => {
                        let mut tp = base.clone();
                        if let Some(n) = e.attr_q("text:style-name") {
                            self.text_props(&[("text", n.to_string())], &mut tp);
                        }
                        self.runs_of(e, &tp, out, depth + 1);
                    }
                    "page-number" => out.push(Self::make_run(base, e.text())),
                    "note" | "annotation" | "bookmark" | "bookmark-start" | "bookmark-end" => {}
                    _ => self.runs_of(e, base, out, depth + 1),
                },
            }
        }
    }

    /// Paragraphs of a text container (`draw:text-box`, a shape, a cell).
    fn text_body(&mut self, container: &XNode, shape: &[StyleRef], kind: BlockKind) -> TBody {
        let mut paras = Vec::new();
        let mut out_paras = Vec::new();
        let mut base = self.default_text();
        self.text_props(shape, &mut base);
        let mut base_par = ParProps::default();
        self.par_props(shape, &mut base_par);
        let mut counters = [0u32; 10];
        // Walk paragraphs and lists, tracking list level.
        let mut stack: Vec<(&XNode, u32, Option<String>)> =
            container.elements().rev().map(|e| (e, 0, None)).collect();
        while let Some((e, level, list_style)) = stack.pop() {
            match e.local() {
                "list" => {
                    let ls = e
                        .attr_q("text:style-name")
                        .map(str::to_string)
                        .or(list_style.clone());
                    let next = if level == 0
                        && !matches!(kind, BlockKind::Body)
                        && e.attr_q("text:style-name").is_none()
                    {
                        1
                    } else {
                        level + 1
                    };
                    for item in e.elements().rev() {
                        if item.is("list-item") || item.is("list-header") {
                            for c in item.elements().rev() {
                                stack.push((c, next.min(10), ls.clone()));
                            }
                        }
                    }
                }
                "p" | "h" => {
                    let lvl = level.saturating_sub(1);
                    let mut tp = base.clone();
                    let mut pp = base_par.clone();
                    if level > 0 && kind == BlockKind::Body {
                        let outline = (
                            "presentation",
                            format!("{}-outline{}", self.master_name, lvl + 1),
                        );
                        self.text_props(std::slice::from_ref(&outline), &mut tp);
                        self.par_props(std::slice::from_ref(&outline), &mut pp);
                    }
                    if let Some(n) = e.attr_q("text:style-name") {
                        let r = [("paragraph", n.to_string())];
                        self.text_props(&r, &mut tp);
                        self.par_props(&r, &mut pp);
                    }
                    let mut runs = Vec::new();
                    self.runs_of(e, &tp, &mut runs, 0);
                    if let Some(last) = runs.last_mut() {
                        let t = last.text.trim_end().to_string();
                        last.text = t;
                    }
                    let text: String = runs.iter().map(|r| r.text.as_str()).collect();
                    let has_text = !text.trim().is_empty();
                    let bullet = if level > 0 && has_text {
                        let style = list_style
                            .as_deref()
                            .and_then(|n| self.styles().list(n, self.master));
                        let lvl_style = style.and_then(|s| {
                            s.elements().find(|l| {
                                l.attr_q("text:level").and_then(|v| v.parse::<u32>().ok())
                                    == Some(lvl + 1)
                            })
                        });
                        let slot = counters.get_mut(lvl as usize);
                        match lvl_style {
                            Some(l) if l.is("list-level-style-number") => {
                                let n = match slot {
                                    Some(s) => {
                                        *s += 1;
                                        *s
                                    }
                                    None => 1,
                                };
                                let fmt = l.attr_q("style:num-format").unwrap_or("1");
                                let scheme = match fmt {
                                    "a" => "alphaLcPlain",
                                    "A" => "alphaUcPlain",
                                    "i" => "romanLcPlain",
                                    "I" => "romanUcPlain",
                                    "" => "",
                                    _ => "arabicPlain",
                                };
                                (!scheme.is_empty()).then(|| {
                                    format!(
                                        "{}{}{}",
                                        l.attr_q("style:num-prefix").unwrap_or(""),
                                        tl::autonum(scheme, n),
                                        l.attr_q("style:num-suffix").unwrap_or(".")
                                    )
                                })
                            }
                            Some(l) if l.is("list-level-style-image") => Some("•".to_string()),
                            Some(l) => l
                                .attr_q("text:bullet-char")
                                .map(|c| {
                                    let fam = l
                                        .child("text-properties")
                                        .and_then(|t| t.attr_q("fo:font-family"));
                                    crate_bullet(c, fam)
                                })
                                .filter(|c| !c.is_empty()),
                            None => Some("•".to_string()),
                        }
                    } else {
                        None
                    };
                    for c in counters.iter_mut().skip(lvl as usize + 1) {
                        *c = 0;
                    }
                    let size0 = runs
                        .first()
                        .map_or(tp.size.unwrap_or(18.0), |r| r.font.size);
                    let indent_step = size0 * 1.5;
                    out_paras.push(OutPara {
                        level: lvl,
                        text: text.trim_end().to_string(),
                        bullet: bullet.is_some(),
                    });
                    let mar_l = pp.mar_l.unwrap_or(if level > 0 {
                        indent_step * level as f32
                    } else {
                        0.0
                    });
                    paras.push(TPara {
                        bullet: bullet.map(|b| TBullet {
                            text: b,
                            font: runs.first().map(|r| r.font.clone()).unwrap_or_default(),
                            color: runs.first().map_or(Color::BLACK, |r| r.color),
                        }),
                        align: pp.align.unwrap_or(Align::Left),
                        mar_l,
                        indent: pp.indent.unwrap_or(if level > 0 {
                            -indent_step * 0.8
                        } else {
                            0.0
                        }),
                        line: pp.line.unwrap_or(Spacing::Pct(1.0)),
                        before: Spacing::Pts(pp.before.unwrap_or(0.0)),
                        after: Spacing::Pts(pp.after.unwrap_or(0.0)),
                        runs,
                        empty_size: tp.size.unwrap_or(18.0),
                    });
                }
                "text-box" => {
                    for c in e.elements().rev() {
                        stack.push((c, level, list_style.clone()));
                    }
                }
                _ => {}
            }
        }
        if self.record && out_paras.iter().any(|p| !p.text.trim().is_empty()) {
            self.info.blocks.push(TextBlock {
                kind,
                paras: out_paras,
            });
        }
        let pad = |k: &str, d: f32| -> f32 {
            self.graphic(shape, k)
                .and_then(length)
                .or_else(|| self.graphic(shape, "fo:padding").and_then(length))
                .unwrap_or(d)
                .max(0.0)
        };
        let anchor = match self.graphic(shape, "draw:textarea-vertical-align") {
            Some("middle") => Anchor::Middle,
            Some("bottom") => Anchor::Bottom,
            _ => Anchor::Top,
        };
        let shrink = matches!(
            self.graphic(shape, "draw:fit-to-size"),
            Some("true" | "shrink-to-fit")
        ) || self.graphic(shape, "style:shrink-to-fit") == Some("true");
        TBody {
            paras,
            insets: [
                pad("fo:padding-left", 7.2),
                pad("fo:padding-top", 3.6),
                pad("fo:padding-right", 7.2),
                pad("fo:padding-bottom", 3.6),
            ],
            anchor,
            wrap: self.graphic(shape, "fo:wrap-option") != Some("no-wrap"),
            autofit: if shrink {
                Autofit::Shrink {
                    font_scale: None,
                    line_reduction: 0.0,
                }
            } else {
                Autofit::None
            },
        }
    }

    fn kind_of(el: &XNode) -> BlockKind {
        match el.attr_q("presentation:class") {
            Some("title") => BlockKind::Title,
            Some("outline" | "subtitle") => BlockKind::Body,
            _ => BlockKind::Other,
        }
    }

    fn image(&mut self, href: &str, t: Transform, w: f32, h: f32, out: &mut Vec<VecItem>) {
        if self.record {
            self.info.images += 1;
        }
        if !self.doc.render_images {
            return;
        }
        match self.doc.raster(href) {
            Some(raster) => out.push(VecItem::Image {
                raster,
                x: 0.0,
                y: 0.0,
                w,
                h,
                transform: t,
            }),
            None => out.extend(placeholder(t, w, h, "Picture")),
        }
    }

    fn walk(&mut self, parent: &XNode, out: &mut Vec<VecItem>, depth: u32) -> Result<()> {
        self.doc.ctx.limits.check_depth(depth)?;
        for el in parent.elements() {
            if self.master && el.attr_q("presentation:class").is_some() {
                continue; // master-page placeholders are prompts, not content
            }
            if el.attr_q("presentation:placeholder") == Some("true") {
                continue;
            }
            match el.local() {
                "g" => {
                    let mut items = Vec::new();
                    self.walk(el, &mut items, depth + 1)?;
                    let t = el
                        .attr_q("draw:transform")
                        .map_or(Transform::IDENTITY, parse_transform);
                    out.push(VecItem::Group {
                        items,
                        transform: t,
                        opacity: 1.0,
                        clip: None,
                    });
                }
                "frame" => self.frame(el, out)?,
                "rect" | "ellipse" | "circle" | "custom-shape" | "polygon" | "polyline"
                | "path" | "caption" => self.shape(el, out),
                "line" | "connector" | "measure" => self.line(el, out),
                _ => {}
            }
        }
        Ok(())
    }

    fn line(&mut self, el: &XNode, out: &mut Vec<VecItem>) {
        let refs = shape_style(el);
        let g = |k: &str| el.attr_q(k).and_then(length).unwrap_or(0.0);
        let mut t = Transform::IDENTITY;
        if let Some(tr) = el.attr_q("draw:transform") {
            t = parse_transform(tr);
        }
        if let Some(stroke) = self.stroke(&refs) {
            out.push(VecItem::Path {
                segs: vec![
                    PathSeg::MoveTo(g("svg:x1"), g("svg:y1")),
                    PathSeg::LineTo(g("svg:x2"), g("svg:y2")),
                ],
                fill: None,
                stroke: Some(stroke),
                transform: t,
            });
        }
        if self.record {
            self.info.shapes += 1;
        }
    }

    fn shape(&mut self, el: &XNode, out: &mut Vec<VecItem>) {
        let refs = shape_style(el);
        let (w, h, t) = place(el);
        let mut closed = true;
        let segs = match el.local() {
            "rect" => {
                let r = el
                    .attr_q("draw:corner-radius")
                    .and_then(length)
                    .unwrap_or(0.0);
                geom::round_rect(0.0, 0.0, w, h, r)
            }
            "ellipse" | "circle" => geom::ellipse(0.0, 0.0, w, h),
            "polygon" | "polyline" => {
                closed = el.is("polygon");
                let vb = view_box(el).unwrap_or((0.0, 0.0, w, h));
                let pts: Vec<(f32, f32)> = el
                    .attr_q("draw:points")
                    .unwrap_or_default()
                    .split_whitespace()
                    .filter_map(|p| {
                        let (x, y) = p.split_once(',')?;
                        Some((x.parse::<f32>().ok()?, y.parse::<f32>().ok()?))
                    })
                    .collect();
                let sx = if vb.2 > 0.0 { w / vb.2 } else { 1.0 };
                let sy = if vb.3 > 0.0 { h / vb.3 } else { 1.0 };
                let mut segs: Vec<PathSeg> = pts
                    .iter()
                    .enumerate()
                    .map(|(i, (x, y))| {
                        let (x, y) = ((x - vb.0) * sx, (y - vb.1) * sy);
                        if i == 0 {
                            PathSeg::MoveTo(x, y)
                        } else {
                            PathSeg::LineTo(x, y)
                        }
                    })
                    .collect();
                if closed && !segs.is_empty() {
                    segs.push(PathSeg::Close);
                }
                segs
            }
            "path" => {
                let vb = view_box(el).unwrap_or((0.0, 0.0, w, h));
                match el.attr_q("svg:d").and_then(|d| geom::svg_path(d, vb, w, h)) {
                    Some(s) => s,
                    None => {
                        self.doc.presets.borrow_mut().insert("draw:path".into());
                        geom::rect(0.0, 0.0, w, h)
                    }
                }
            }
            "custom-shape" => {
                let eg = el.child("enhanced-geometry");
                let kind = eg
                    .and_then(|g| g.attr_q("draw:type"))
                    .unwrap_or("rectangle");
                if let Some(p) = enhanced_preset(kind) {
                    closed = !geom::is_line_preset(p);
                    geom::preset(p, w, h, &[]).unwrap_or_else(|| geom::rect(0.0, 0.0, w, h))
                } else {
                    let vb = eg
                        .and_then(view_box)
                        .unwrap_or((0.0, 0.0, 21600.0, 21600.0));
                    match eg
                        .and_then(|g| g.attr_q("draw:enhanced-path"))
                        .and_then(|d| geom::svg_path(d, vb, w, h))
                    {
                        Some(s) => s,
                        None => {
                            self.doc.presets.borrow_mut().insert(kind.to_string());
                            geom::rect(0.0, 0.0, w, h)
                        }
                    }
                }
            }
            _ => geom::rect(0.0, 0.0, w, h),
        };
        let fill = if closed { self.fill(&refs, w, h) } else { None };
        let stroke = self.stroke(&refs);
        if fill.is_some() || stroke.is_some() {
            out.push(VecItem::Path {
                segs,
                fill,
                stroke,
                transform: t,
            });
        }
        if self.record {
            self.info.shapes += 1;
        }
        if el.elements().any(|c| c.is("p") || c.is("list")) {
            let body = self.text_body(el, &refs, BlockKind::Other);
            out.extend(tl::layout_body(
                self.doc.measurer(),
                &body,
                (0.0, 0.0, w, h),
                t,
            ));
        }
    }

    fn frame(&mut self, el: &XNode, out: &mut Vec<VecItem>) -> Result<()> {
        let refs = shape_style(el);
        let (w, h, t) = place(el);
        let kind = Self::kind_of(el);
        let object = el.child("object").or_else(|| el.child("object-ole"));
        if let Some(tb) = el.child("text-box") {
            if let Some(fill) = self.fill(&refs, w, h).filter(|_| {
                el.attr_q("presentation:class").is_none()
                    || self.graphic(&refs, "draw:fill").is_some()
            }) {
                out.push(VecItem::Path {
                    segs: geom::rect(0.0, 0.0, w, h),
                    fill: Some(fill),
                    stroke: None,
                    transform: t,
                });
            }
            if let Some(stroke) = self
                .graphic(&refs, "draw:stroke")
                .filter(|s| *s != "none")
                .and_then(|_| self.stroke(&refs))
            {
                out.push(VecItem::Path {
                    segs: geom::rect(0.0, 0.0, w, h),
                    fill: None,
                    stroke: Some(stroke),
                    transform: t,
                });
            }
            let body = self.text_body(tb, &refs, kind);
            out.extend(tl::layout_body(
                self.doc.measurer(),
                &body,
                (0.0, 0.0, w, h),
                t,
            ));
            if self.record {
                self.info.shapes += 1;
            }
            return Ok(());
        }
        if let Some(tbl) = el.child("table") {
            if self.record {
                self.info.tables += 1;
            }
            self.table(tbl, t, w, h, out);
            return Ok(());
        }
        if object.is_some() {
            let chart = el
                .find("object")
                .and_then(|o| o.attr_q("draw:notify-on-update-of-ranges"))
                .is_some()
                || el.attr_q("presentation:class") == Some("chart");
            if self.record {
                if chart {
                    self.info.charts += 1;
                } else {
                    self.info.objects += 1;
                }
            }
            if let Some(href) = el.child("image").and_then(|i| i.attr_q("xlink:href")) {
                let href = href.to_string();
                if self.doc.render_images {
                    match self.doc.raster(&href) {
                        Some(raster) => out.push(VecItem::Image {
                            raster,
                            x: 0.0,
                            y: 0.0,
                            w,
                            h,
                            transform: t,
                        }),
                        None => out.extend(placeholder(t, w, h, "Object")),
                    }
                }
                return Ok(());
            }
            self.doc.warn_once(
                "W-SLIDES-OLE",
                &format!("{:?}", t.0),
                "an embedded object without a replacement image is drawn as a placeholder",
            );
            out.extend(placeholder(t, w, h, if chart { "Chart" } else { "Object" }));
            return Ok(());
        }
        if let Some(img) = el.child("image") {
            match img.attr_q("xlink:href") {
                Some(href) => {
                    let href = href.to_string();
                    self.image(&href, t, w, h, out);
                }
                None => out.extend(placeholder(t, w, h, "Picture")),
            }
            if img.elements().any(|c| c.is("p")) {
                let body = self.text_body(img, &refs, kind);
                out.extend(tl::layout_body(
                    self.doc.measurer(),
                    &body,
                    (0.0, 0.0, w, h),
                    t,
                ));
            }
        }
        Ok(())
    }

    fn table(&mut self, tbl: &XNode, t: Transform, w: f32, h: f32, out: &mut Vec<VecItem>) {
        let st = self.styles();
        let mut widths = Vec::new();
        for c in tbl.find_all("table-column") {
            let rep = c
                .attr_q("table:number-columns-repeated")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .clamp(1, 256);
            let width = c.attr_q("table:style-name").and_then(|n| {
                st.prop(
                    "table-column",
                    Some(n),
                    self.master,
                    "table-column-properties",
                    "style:column-width",
                )
                .and_then(length)
            });
            for _ in 0..rep {
                widths.push(width);
            }
        }
        let rows: Vec<&XNode> = tbl.find_all("table-row");
        let ncols = rows
            .iter()
            .map(|r| {
                r.children_named("table-cell").count()
                    + r.children_named("covered-table-cell").count()
            })
            .max()
            .unwrap_or(0)
            .max(widths.len());
        if ncols == 0 || rows.is_empty() {
            return;
        }
        let known: f32 = widths.iter().flatten().sum();
        let unknown =
            widths.iter().filter(|w| w.is_none()).count() + ncols.saturating_sub(widths.len());
        let each = if unknown > 0 {
            ((w - known) / unknown as f32).max(10.0)
        } else {
            0.0
        };
        let cols: Vec<f32> = (0..ncols)
            .map(|i| widths.get(i).copied().flatten().unwrap_or(each))
            .collect();
        let col_x: Vec<f32> = std::iter::once(0.0)
            .chain(cols.iter().scan(0.0, |a, w| {
                *a += w;
                Some(*a)
            }))
            .collect();
        let base_h = h / rows.len() as f32;
        let mut cells = Vec::new();
        let mut heights = Vec::new();
        let mut row_text = Vec::new();
        let record = self.record;
        self.record = false;
        for (r, row) in rows.iter().enumerate() {
            let mut rh = row
                .attr_q("table:style-name")
                .and_then(|n| {
                    st.prop(
                        "table-row",
                        Some(n),
                        self.master,
                        "table-row-properties",
                        "style:row-height",
                    )
                    .and_then(length)
                })
                .unwrap_or(base_h);
            let mut texts = Vec::new();
            for (c, cell) in row
                .elements()
                .filter(|e| e.is("table-cell") || e.is("covered-table-cell"))
                .enumerate()
            {
                if cell.is("covered-table-cell") || c >= ncols {
                    continue;
                }
                let cs = cell
                    .attr_q("table:number-columns-spanned")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(1)
                    .clamp(1, ncols - c);
                let style = cell
                    .attr_q("table:style-name")
                    .map(|n| ("table-cell", n.to_string()));
                let refs: Vec<StyleRef> = style.iter().cloned().collect();
                let body = self.text_body(cell, &refs, BlockKind::Table);
                texts.push(
                    cell.find_all("p")
                        .iter()
                        .map(|p| p.text())
                        .collect::<Vec<_>>()
                        .join(" "),
                );
                let cw = col_x.get(c + cs).copied().unwrap_or(0.0)
                    - col_x.get(c).copied().unwrap_or(0.0);
                rh = rh.max(tl::body_height(self.doc.measurer(), &body, cw));
                let fill = style.as_ref().and_then(|(f, n)| {
                    st.prop(
                        f,
                        Some(n),
                        self.master,
                        "graphic-properties",
                        "draw:fill-color",
                    )
                    .or_else(|| {
                        st.prop(
                            f,
                            Some(n),
                            self.master,
                            "table-cell-properties",
                            "fo:background-color",
                        )
                    })
                    .and_then(color::hex)
                });
                cells.push((r, c, cw, body, fill));
            }
            heights.push(rh);
            row_text.push(OutPara {
                level: 0,
                text: texts.join("\t"),
                bullet: false,
            });
        }
        self.record = record;
        if record {
            self.info.blocks.push(TextBlock {
                kind: BlockKind::Table,
                paras: row_text,
            });
        }
        let row_y: Vec<f32> = std::iter::once(0.0)
            .chain(heights.iter().scan(0.0, |a, h| {
                *a += h;
                Some(*a)
            }))
            .collect();
        let grid = Color::rgba8(0x80, 0x80, 0x80, 255);
        for (r, c, cw, body, fill) in cells {
            let x = col_x.get(c).copied().unwrap_or(0.0);
            let y = row_y.get(r).copied().unwrap_or(0.0);
            let ch = heights.get(r).copied().unwrap_or(0.0);
            out.push(VecItem::Path {
                segs: geom::rect(x, y, cw, ch),
                fill: fill.map(Paint::Solid),
                stroke: Some(Stroke {
                    paint: Paint::Solid(grid),
                    width: 0.5,
                    dash: Vec::new(),
                }),
                transform: t,
            });
            out.extend(tl::layout_body(
                self.doc.measurer(),
                &body,
                (x, y, cw, ch),
                t,
            ));
        }
    }

    fn background(
        &self,
        page: &XNode,
        master: Option<&XNode>,
        w: f32,
        h: f32,
    ) -> (Vec<VecItem>, bool) {
        let st = self.styles();
        let mut show_master = true;
        let mut paint = None;
        let page_style = page.attr_q("draw:style-name");
        if page_style.is_some()
            && st.prop(
                "drawing-page",
                page_style,
                false,
                "drawing-page-properties",
                "presentation:background-objects-visible",
            ) == Some("false")
        {
            show_master = false;
        }
        let tries = [
            (page_style, false),
            (master.and_then(|m| m.attr_q("draw:style-name")), true),
        ];
        for (name, is_master) in tries {
            let Some(name) = name else { continue };
            let g = |a: &str| {
                st.prop(
                    "drawing-page",
                    Some(name),
                    is_master,
                    "drawing-page-properties",
                    a,
                )
            };
            match g("draw:fill") {
                Some("none") => break,
                Some("solid" | "bitmap" | "hatch") => {
                    paint = g("draw:fill-color").and_then(color::hex).map(Paint::Solid);
                    break;
                }
                Some("gradient") => {
                    let gr = g("draw:fill-gradient-name").and_then(|n| st.gradients.get(n));
                    let c1 = gr
                        .and_then(|x| x.attr_q("draw:start-color"))
                        .and_then(color::hex);
                    let c2 = gr
                        .and_then(|x| x.attr_q("draw:end-color"))
                        .and_then(color::hex);
                    if let (Some(c1), Some(c2)) = (c1, c2) {
                        paint = Some(Paint::Linear {
                            from: (w / 2.0, 0.0),
                            to: (w / 2.0, h),
                            stops: vec![(0.0, c1), (1.0, c2)],
                        });
                    }
                    break;
                }
                _ => {}
            }
        }
        let out = vec![VecItem::Path {
            segs: geom::rect(0.0, 0.0, w, h),
            fill: Some(paint.unwrap_or(Paint::Solid(Color::WHITE))),
            stroke: None,
            transform: Transform::IDENTITY,
        }];
        (out, show_master)
    }
}

fn crate_bullet(c: &str, font: Option<&str>) -> String {
    let symbolic = font.is_some_and(|f| {
        let f = f.to_ascii_lowercase();
        f.contains("wingdings")
            || f.contains("symbol")
            || f.contains("starsymbol")
            || f.contains("opensymbol")
    });
    if !symbolic {
        return c.to_string();
    }
    c.chars()
        .map(|ch| match ch {
            '\u{E00C}' | '\u{F0D8}' => '➢',
            '\u{E00A}' | '\u{F0A7}' => '▪',
            '\u{F0FC}' => '✓',
            ch if ('\u{E000}'..='\u{F8FF}').contains(&ch) => '•',
            ch => ch,
        })
        .collect()
}

fn placeholder(t: Transform, w: f32, h: f32, label: &str) -> Vec<VecItem> {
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

/// Decode an ODP into pages plus per-slide structure.
pub(crate) fn decode(ctx: &Ctx, data: Bytes, render_images: bool) -> Result<Decoded> {
    let (zip, content, styles_xml) = open_parts(ctx, data)?;
    let pages_xml = draw_pages(&content);
    ctx.limits.check_pages(pages_xml.len() as u64)?;
    let doc = Doc {
        ctx,
        measurer: std::cell::OnceCell::new(),
        styles: Styles::load(styles_xml.as_ref(), &content),
        rasters: RefCell::new(BTreeMap::new()),
        warned: RefCell::new(BTreeSet::new()),
        presets: RefCell::new(BTreeSet::new()),
        render_images,
        zip,
    };
    let meta = meta(ctx, &doc.zip)?;
    let n = pages_xml.len();
    let mut pages = Vec::with_capacity(n);
    let mut infos = Vec::with_capacity(n);
    for (i, page) in pages_xml.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress(i as u64, n as u64, "page");
        let master_name = page
            .attr_q("draw:master-page-name")
            .unwrap_or_default()
            .to_string();
        let master = doc.styles.masters.get(&master_name);
        let (w, h) = doc.page_size(master);
        let mut pg = Pg {
            doc: &doc,
            master: true,
            master_name: master_name.clone(),
            info: SlideInfo::default(),
            record: false,
        };
        let (mut items, show_master) = pg.background(page, master, w, h);
        if show_master && let Some(m) = master {
            pg.walk(m, &mut items, 0)
                .map_err(|e| e.at_page(i as u64 + 1))?;
        }
        pg.master = false;
        pg.record = true;
        pg.walk(page, &mut items, 0)
            .map_err(|e| e.at_page(i as u64 + 1))?;
        let mut info = pg.info;
        let notes = page.child("notes").map(|nt| {
            nt.find_all("frame")
                .into_iter()
                .filter(|f| f.attr_q("presentation:class") == Some("notes"))
                .flat_map(|f| f.find_all("p"))
                .map(|p| p.text())
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_string()
        });
        info.notes = notes.filter(|s| !s.is_empty());
        pages.push(Page {
            content: Vector {
                width: w,
                height: h,
                items,
            },
            notes: info.notes.clone(),
        });
        infos.push(info);
    }
    ctx.progress(n as u64, n as u64, "page");
    let presets = doc.presets.borrow();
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
        pages: Pages { pages, meta },
        slides: infos,
    })
}

/// Images used by pages, in page order, each entry once.
pub(crate) fn media(ctx: &Ctx, data: Bytes) -> Result<Vec<Media>> {
    let (zip, content, _) = open_parts(ctx, data)?;
    let pages = draw_pages(&content);
    ctx.limits.check_pages(pages.len() as u64)?;
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for (i, page) in pages.iter().enumerate() {
        ctx.check_cancelled()?;
        for img in page.find_all("image") {
            let Some(href) = img.attr_q("xlink:href") else {
                continue;
            };
            if href.contains("://") || href.starts_with('/') {
                continue;
            }
            let Ok(part) = opc::resolve("", href.trim_start_matches("./")) else {
                continue;
            };
            if !seen.insert(part.clone()) {
                continue;
            }
            if let Some(data) = zip.read(&part)? {
                out.push(Media {
                    slide: i + 1,
                    part,
                    data,
                });
            }
        }
    }
    Ok(out)
}

/// The MIME type an ODP package declares.
#[cfg(test)]
pub(crate) const MIME: &str = ODP_MIME;
