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

/// Options shared by the rasterizing tools.
#[derive(ToolOptions, Debug)]
struct DpiOpts {
    /// Resolution in dots per inch (points are 1/72 inch)
    #[opt(default = 96.0, range = 1.0..=2400.0)]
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
    /// Pages to render, 1-based; all pages when empty
    pages: Vec<u32>,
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
        ctx.limits.check_pages(pages.pages.len() as u64)?;
        let selected: Vec<usize> = if o.pages.is_empty() {
            (0..pages.pages.len()).collect()
        } else {
            o.pages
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
                .collect::<Result<_>>()?
        };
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
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let input = one(inputs)?;
        let pages: &Pages = input.as_pages()?;
        let bytes = crate::pdf::encode(ctx, pages)?;
        Ok(vec![Blob::new(bytes, PDF).into()])
    }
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
