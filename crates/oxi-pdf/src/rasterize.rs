//! Rendering pages with `hayro` (the `render` feature): `pdf.render` and the
//! `pdf.convert.pdf-raster` planner edge.

use crate::util::{self, load_input, pages, parse_pages};
use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::Pdf;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{PixmapSettings, RenderCache, RenderSettings};
use lopdf::Document;
use oxi_core::format::PDF;
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{Cost, Ctx, IrKind, Kind, OxiError, Result, Role, Signature, ToolOptions, Value};
use std::sync::Arc;

const PDF_KIND: Kind = Kind::Format(PDF);
const RASTER: Kind = Kind::Ir(IrKind::Raster);

/// Interpreter settings for rendering and SVG export. With the
/// `embedded-std-fonts` feature (default) hayro uses its own built-in
/// substitutes for the 14 standard fonts and its Adobe CMaps. Without it (the
/// smaller WebAssembly module) standard and non-embedded fonts come from the
/// bundled Liberation faces (metric-compatible with Helvetica, Times and
/// Courier), which the browser loads on demand; Symbol and ZapfDingbats have
/// no substitute there and predefined CJK CMaps are not available.
pub(crate) fn interpreter_settings() -> InterpreterSettings {
    #[cfg(feature = "embedded-std-fonts")]
    {
        InterpreterSettings::default()
    }
    #[cfg(not(feature = "embedded-std-fonts"))]
    {
        InterpreterSettings {
            font_resolver: Arc::new(resolve_from_bundled),
            ..InterpreterSettings::default()
        }
    }
}

/// A standard font, or the standard font closest to a non-embedded one, as a
/// bundled Liberation face.
#[cfg(not(feature = "embedded-std-fonts"))]
fn resolve_from_bundled(
    query: &hayro::hayro_interpret::font::FontQuery,
) -> Option<(hayro::hayro_interpret::font::FontData, u32)> {
    use hayro::hayro_interpret::font::{FontQuery, StandardFont as S};
    let standard = match query {
        FontQuery::Standard(s) => *s,
        FontQuery::Fallback(f) => f.pick_standard_font(),
    };
    let (family, bold, italic) = match standard {
        S::Helvetica => ("Liberation Sans", false, false),
        S::HelveticaBold => ("Liberation Sans", true, false),
        S::HelveticaOblique => ("Liberation Sans", false, true),
        S::HelveticaBoldOblique => ("Liberation Sans", true, true),
        S::TimesRoman => ("Liberation Serif", false, false),
        S::TimesBold => ("Liberation Serif", true, false),
        S::TimesItalic => ("Liberation Serif", false, true),
        S::TimesBoldItalic => ("Liberation Serif", true, true),
        S::Courier => ("Liberation Mono", false, false),
        S::CourierBold => ("Liberation Mono", true, false),
        S::CourierOblique => ("Liberation Mono", false, true),
        S::CourierBoldOblique => ("Liberation Mono", true, true),
        S::Symbol | S::ZapfDingBats => return None,
    };
    let face = oxi_render::fonts::bundled()
        .iter()
        .find(|f| f.family == family && f.bold == bold && f.italic == italic)?;
    Some((Arc::new(face.data), 0))
}

/// Render the selected pages (0-based) of a loaded document at `dpi`.
pub(crate) fn render_pages(
    ctx: &Ctx,
    doc: &mut Document,
    picks: &[usize],
    dpi: f32,
) -> Result<Vec<(usize, Raster)>> {
    let mut bytes = Vec::new();
    util::guarded("preparing the file for rendering", || {
        doc.save_to(&mut bytes)
    })?
    .map_err(util::write_err)?;
    let pdf = util::guarded("opening the file for rendering", || Pdf::new(bytes))?
        .map_err(|_| util::corrupt("RENDER", "the renderer could not open this PDF"))?;
    let all = pdf.pages();
    let cache = RenderCache::new();
    let settings = interpreter_settings();
    let scale = dpi / 72.0;
    let mut out = Vec::with_capacity(picks.len());
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(page) = all.get(i) else {
            return Err(util::corrupt(
                "RENDER",
                format!("page {} could not be read by the renderer", i + 1),
            ));
        };
        let (w, h) = page.render_dimensions();
        let (pw, ph) = ((w * scale).floor(), (h * scale).floor());
        if !(pw >= 1.0 && ph >= 1.0) {
            return Err(
                util::corrupt("RENDER", format!("page {} has no area", i + 1))
                    .at_page(i as u64 + 1),
            );
        }
        if pw > f32::from(u16::MAX) || ph > f32::from(u16::MAX) {
            return Err(OxiError::limit(
                "pixels",
                format!(
                    "page {} would render at {pw}x{ph} pixels; lower the dpi",
                    i + 1
                ),
            ));
        }
        let (pw, ph) = (pw as u32, ph as u32);
        ctx.limits.check_pixels(pw, ph, 1)?;
        let pixmap = util::guarded("rendering a page", || {
            hayro::render(
                page,
                &cache,
                &settings,
                &RenderSettings::default(),
                &PixmapSettings {
                    x_scale: scale,
                    y_scale: scale,
                    bg_color: WHITE,
                },
            )
        })
        .map_err(|e| e.at_page(i as u64 + 1))?;
        let (rw, rh) = (u32::from(pixmap.width()), u32::from(pixmap.height()));
        let rgba = pixmap.data_as_u8_slice();
        let mut rgb = Vec::with_capacity(rw as usize * rh as usize * 3);
        for px in rgba.as_chunks::<4>().0 {
            rgb.extend_from_slice(px.get(..3).unwrap_or(&[255, 255, 255]));
        }
        let mut r = Raster::still(rw, rh, PixelFormat::Rgb8, rgb);
        r.dpi = Some((dpi, dpi));
        out.push((i, r));
    }
    Ok(out)
}

// ---------------------------------------------------------------- render

/// Options for `pdf.render`.
#[derive(ToolOptions, Debug)]
pub struct RenderOpts {
    /// Resolution in dots per inch
    #[opt(default = 150, range = 1..=2400)]
    dpi: u32,
    /// Pages to render, such as `1-3,7` (default all)
    #[opt(positional)]
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.render`: pages to images.
    Render {
        id: "pdf.render",
        summary: "Render pages to images",
        signature: Signature::new(PDF_KIND, RASTER, Role::Transform).many_out(),
        options: RenderOpts,
        run: render,
        cost: Cost::LOSSY,
    }
}

fn render(ctx: &Ctx, inputs: Vec<Value>, o: RenderOpts) -> Result<Vec<Value>> {
    let (mut doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    Ok(render_pages(ctx, &mut doc, &picks, o.dpi as f32)?
        .into_iter()
        .map(|(_, r)| Value::Raster(Arc::new(r)))
        .collect())
}

/// Options for `pdf.convert.pdf-raster`.
#[derive(ToolOptions, Debug)]
pub struct FirstPageOpts {
    /// Resolution in dots per inch
    #[opt(default = 150, range = 1..=2400)]
    dpi: u32,
    /// Page to render; of a selection such as `3-5`, the first (default 1)
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.convert.pdf-raster`: the first page as an image (planner edge).
    ConvertPdfRaster {
        id: "pdf.convert.pdf-raster",
        summary: "Render the first page to an image",
        signature: Signature::new(PDF_KIND, RASTER, Role::Decode),
        options: FirstPageOpts,
        run: first_page,
        cost: Cost { lossy: true, time: 30, memory: 0 },
    }
}

fn first_page(ctx: &Ctx, inputs: Vec<Value>, o: FirstPageOpts) -> Result<Vec<Value>> {
    let (mut doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let first = picks.first().copied().unwrap_or(0);
    if picks.len() > 1 {
        ctx.warn(
            "W-PDF-FIRST-PAGE-ONLY",
            format!(
                "only page {} of {} chosen pages was converted; use pdf.render for all",
                first + 1,
                picks.len()
            ),
        );
    }
    let mut out = render_pages(ctx, &mut doc, &[first], o.dpi as f32)?;
    let (_, r) = out
        .pop()
        .ok_or_else(|| util::corrupt("RENDER", "nothing was rendered"))?;
    Ok(vec![Value::Raster(Arc::new(r))])
}
