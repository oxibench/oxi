//! The render family's tools.

use crate::raster::{RasterOptions, rasterize};
use oxi_core::format::{PDF, SVG};
use oxi_core::ir::{Meta, Page, Pages, Vector};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport, Result, Role,
    Signature, Tool, ToolOptions, Value,
};

fn one(inputs: Vec<Value>) -> Result<Value> {
    inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("tool called without an input"))
}

/// Options shared by the rasterizing tools. 150 dpi like `pdf.convert.pdf-raster`,
/// so a slide or a page comes out the same size whichever route a module takes
/// (through PDF or straight from the vector drawing).
#[derive(ToolOptions, Debug)]
struct DpiOpts {
    /// Resolution in dots per inch (points are 1/72 inch)
    #[opt(default = 150.0, range = 1.0..=2400.0)]
    dpi: f32,
    /// Leave the background transparent instead of white
    transparent: bool,
}

fn raster_opts(o: &DpiOpts) -> RasterOptions {
    RasterOptions {
        dpi: o.dpi,
        background: if o.transparent {
            None
        } else {
            Some(oxi_core::ir::Color::WHITE)
        },
    }
}

/// `render.convert.vector-raster`
pub struct VectorToRaster;

impl Tool for VectorToRaster {
    fn id(&self) -> &'static str {
        "render.convert.vector-raster"
    }
    fn summary(&self) -> &'static str {
        "Rasterize a vector drawing"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Vector),
            Kind::Ir(IrKind::Raster),
            Role::Convert,
        )
    }
    fn options(&self) -> &'static OptionSchema {
        DpiOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Rasterizing loses resolution independence.
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = DpiOpts::from_options(opts)?;
        let input = one(inputs)?;
        let v = input.as_vector()?;
        Ok(vec![rasterize(ctx, v, &raster_opts(&o))?.into()])
    }
}

#[derive(ToolOptions, Debug)]
struct RasterizeOpts {
    /// Resolution in dots per inch (points are 1/72 inch)
    #[opt(default = 96.0, range = 1.0..=2400.0)]
    dpi: f32,
    /// Pages to render, 1-based, such as `1-3, 7, 9-`; all pages when absent
    pages: Option<String>,
    /// Leave the background transparent instead of white
    transparent: bool,
}

/// `render.rasterize`
pub struct Rasterize;

impl Tool for Rasterize {
    fn id(&self) -> &'static str {
        "render.rasterize"
    }
    fn summary(&self) -> &'static str {
        "Render pages to images, one per page"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Pages),
            Kind::Ir(IrKind::Raster),
            Role::Transform,
        )
        .many_out()
    }
    fn options(&self) -> &'static OptionSchema {
        RasterizeOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = RasterizeOpts::from_options(opts)?;
        let input = one(inputs)?;
        let pages = input.as_pages()?;
        if pages.pages.is_empty() {
            return Err(OxiError::corrupt(
                "E-RENDER-EMPTY",
                "the document has no pages to render",
            ));
        }
        let wanted = match o.pages.as_deref().map(str::trim) {
            Some(spec) if !spec.is_empty() => parse_page_list(spec, pages.pages.len())?,
            _ => Vec::new(),
        };
        let selected = select_pages(ctx, pages, &wanted)?;
        let ropts = raster_opts(&DpiOpts {
            dpi: o.dpi,
            transparent: o.transparent,
        });
        let total = selected.len() as u64;
        let mut out = Vec::with_capacity(selected.len());
        for (done, i) in selected.into_iter().enumerate() {
            ctx.check_cancelled()?;
            let page = pages
                .pages
                .get(i)
                .ok_or_else(|| OxiError::internal("page index out of range"))?;
            let r = rasterize(ctx, &page.content, &ropts).map_err(|e| e.at_page(i as u64 + 1))?;
            out.push(r.into());
            ctx.progress(done as u64 + 1, total, "page");
        }
        Ok(out)
    }
}

/// The 0-based indexes of the 1-based `wanted` pages (all pages when empty), checked against
/// the page limit and the document's length.
fn select_pages(ctx: &Ctx, pages: &Pages, wanted: &[u32]) -> Result<Vec<usize>> {
    ctx.limits.check_pages(pages.pages.len() as u64)?;
    if wanted.is_empty() {
        return Ok((0..pages.pages.len()).collect());
    }
    wanted
        .iter()
        .map(|&p| {
            let i = (p as usize).wrapping_sub(1);
            if p == 0 || i >= pages.pages.len() {
                Err(OxiError::usage(
                    "E-RENDER-PAGE",
                    format!(
                        "page {p} does not exist; the document has {} page(s)",
                        pages.pages.len()
                    ),
                ))
            } else {
                Ok(i)
            }
        })
        .collect()
}

#[derive(ToolOptions, Debug)]
struct ToSvgOpts {
    /// Pages to convert, 1-based, such as `1-3, 7, 9-`; all pages when absent
    pages: Option<String>,
}

/// Parse a page list such as `1-3, 7, 9-` (an open range runs to the last page) into
/// 1-based page numbers, in order, without repeats. Numbers past `count` are kept so the
/// caller reports them; a malformed list is a usage error.
fn parse_page_list(spec: &str, count: usize) -> Result<Vec<u32>> {
    let bad = || {
        OxiError::usage(
            "E-RENDER-PAGE",
            format!("“{spec}” is not a page list; use numbers and ranges such as 1-3, 7"),
        )
    };
    let num = |t: &str| t.trim().parse::<u32>().map_err(|_| bad());
    let last = u32::try_from(count).unwrap_or(u32::MAX);
    let mut out: Vec<u32> = Vec::new();
    for part in spec
        .split([',', ';'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        let (a, b) = match part.split_once('-') {
            Some((a, b)) => (
                num(a)?,
                if b.trim().is_empty() {
                    last.max(1)
                } else {
                    num(b)?
                },
            ),
            None => {
                let n = num(part)?;
                (n, n)
            }
        };
        if a > b || b.saturating_sub(a) > 100_000 {
            return Err(bad());
        }
        for p in a..=b {
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    if out.is_empty() {
        return Err(bad());
    }
    Ok(out)
}

/// `render.to-svg`
pub struct ToSvg;

impl Tool for ToSvg {
    fn id(&self) -> &'static str {
        "render.to-svg"
    }
    fn summary(&self) -> &'static str {
        "Write every page as its own SVG file (page-001.svg, page-002.svg, ...)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Ir(IrKind::Pages), Kind::Format(SVG), Role::Transform).many_out()
    }
    fn options(&self) -> &'static OptionSchema {
        ToSvgOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Notes, document metadata and the text's reading order are not kept.
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ToSvgOpts::from_options(opts)?;
        let input = one(inputs)?;
        let pages = input.as_pages()?;
        if pages.pages.is_empty() {
            return Err(OxiError::corrupt(
                "E-RENDER-EMPTY",
                "the document has no pages to convert",
            ));
        }
        ctx.limits.check_pages(pages.pages.len() as u64)?;
        let wanted = match o.pages.as_deref().map(str::trim) {
            Some(spec) if !spec.is_empty() => parse_page_list(spec, pages.pages.len())?,
            _ => Vec::new(),
        };
        let selected = select_pages(ctx, pages, &wanted)?;
        let total = selected.len() as u64;
        let mut out = Vec::with_capacity(selected.len());
        for (done, i) in selected.into_iter().enumerate() {
            ctx.check_cancelled()?;
            let page = pages
                .pages
                .get(i)
                .ok_or_else(|| OxiError::internal("page index out of range"))?;
            let svg =
                crate::svg::encode(ctx, &page.content).map_err(|e| e.at_page(i as u64 + 1))?;
            out.push(
                Blob::new(svg.into_bytes(), SVG)
                    .named(format!("page-{:03}.svg", i + 1))
                    .into(),
            );
            ctx.progress(done as u64 + 1, total, "page");
        }
        Ok(out)
    }
}

/// Options of `render.encode.pdf`.
#[derive(ToolOptions, Debug)]
struct PagesPdfOpts {
    /// Pages (slides) to write, 1-based, such as `1-3, 7, 9-`; all when absent
    pages: Option<String>,
    /// Pages on each sheet of paper (handouts)
    #[opt(default = "1", choices = ["1", "2", "4", "6"])]
    per_page: String,
    /// One page per sheet with its speaker notes underneath
    notes: bool,
    /// Paper size; auto keeps the page's own size (A4 for handouts and notes)
    #[opt(default = "auto", choices = ["auto", "a4", "letter"])]
    paper: String,
}

/// `render.encode.pdf`
pub struct EncodePdf;

impl Tool for EncodePdf {
    fn id(&self) -> &'static str {
        "render.encode.pdf"
    }
    fn summary(&self) -> &'static str {
        "Write pages as PDF with embedded, subset fonts"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Pages, PDF)
    }
    fn options(&self) -> &'static OptionSchema {
        PagesPdfOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let input = one(inputs)?;
        let pages: &Pages = input.as_pages()?;
        // Called directly, a tool gets no options at all: that is the defaults.
        let laid = if opts.as_map().is_empty() {
            None
        } else {
            arrange(ctx, pages, &PagesPdfOpts::from_options(opts)?)?
        };
        let bytes = crate::pdf::encode(ctx, laid.as_ref().unwrap_or(pages))?;
        Ok(vec![Blob::new(bytes, PDF).into()])
    }
}

/// The pages chosen and laid out as asked, or `None` to write them as they are.
fn arrange(ctx: &Ctx, pages: &Pages, o: &PagesPdfOpts) -> Result<Option<Pages>> {
    let layout = crate::handout::Layout {
        per_page: o.per_page.parse().unwrap_or(1),
        notes: o.notes,
        paper: match o.paper.as_str() {
            "a4" => Some((595.28, 841.89)),
            "letter" => Some((612.0, 792.0)),
            _ => None,
        },
    };
    let wanted = match o.pages.as_deref().map(str::trim) {
        Some(spec) if !spec.is_empty() => parse_page_list(spec, pages.pages.len())?,
        _ => Vec::new(),
    };
    if wanted.is_empty() && layout.is_plain() {
        return Ok(None);
    }
    let chosen: Vec<&Page> = select_pages(ctx, pages, &wanted)?
        .into_iter()
        .filter_map(|i| pages.pages.get(i))
        .collect();
    if chosen.is_empty() {
        return Ok(None);
    }
    let out = if layout.is_plain() {
        chosen.into_iter().cloned().collect()
    } else {
        crate::handout::lay_out(ctx, &chosen, &layout)?
    };
    Ok(Some(Pages {
        pages: out,
        meta: pages.meta.clone(),
    }))
}

/// `render.encode.svg`
pub struct EncodeSvg;

impl Tool for EncodeSvg {
    fn id(&self) -> &'static str {
        "render.encode.svg"
    }
    fn summary(&self) -> &'static str {
        "Write a vector drawing as SVG"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Vector, SVG)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let input = one(inputs)?;
        let v: &Vector = input.as_vector()?;
        let svg = crate::svg::encode(ctx, v)?;
        Ok(vec![Blob::new(svg.into_bytes(), SVG).into()])
    }
}

/// `render.convert.pages-vector`
pub struct PagesToVector;

impl Tool for PagesToVector {
    fn id(&self) -> &'static str {
        "render.convert.pages-vector"
    }
    fn summary(&self) -> &'static str {
        "Take the first page as a vector drawing"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Pages),
            Kind::Ir(IrKind::Vector),
            Role::Convert,
        )
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Pages after the first, notes and metadata are dropped.
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let input = one(inputs)?;
        let pages = input.into_pages()?;
        let count = pages.pages.len();
        let first = pages.pages.into_iter().next().ok_or_else(|| {
            OxiError::corrupt("E-RENDER-EMPTY", "the document has no pages to convert")
        })?;
        if count > 1 {
            ctx.warn(
                "W-RENDER-PAGES-DROPPED",
                format!("kept the first of {count} pages; use render.rasterize for all pages"),
            );
        }
        Ok(vec![first.content.into()])
    }
}

/// `render.convert.vector-pages`
pub struct VectorToPages;

impl Tool for VectorToPages {
    fn id(&self) -> &'static str {
        "render.convert.vector-pages"
    }
    fn summary(&self) -> &'static str {
        "Wrap a vector drawing as a one-page document"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Vector),
            Kind::Ir(IrKind::Pages),
            Role::Convert,
        )
    }
    fn run(&self, _ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let input = one(inputs)?;
        let content = input.into_vector()?;
        Ok(vec![
            Pages {
                pages: vec![Page {
                    content,
                    notes: None,
                }],
                meta: Meta::default(),
            }
            .into(),
        ])
    }
}
