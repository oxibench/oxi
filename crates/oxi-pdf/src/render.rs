//! Rendering pages with `hayro`, and building PDFs from images.

use crate::image;
use crate::util::{self, fmt_num, load_input, pages, parse_pages, pdf_value, usage};
use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::Pdf;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{PixmapSettings, RenderCache, RenderSettings};
use lopdf::{Dictionary, Document, Object};
use oxi_core::format::PDF;
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{Cost, Ctx, IrKind, Kind, OxiError, Result, Role, Signature, ToolOptions, Value};
use std::sync::Arc;

const PDF_KIND: Kind = Kind::Format(PDF);
const RASTER: Kind = Kind::Ir(IrKind::Raster);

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
    let settings = InterpreterSettings::default();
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
    if all.len() > 1 {
        ctx.warn(
            "W-PDF-FIRST-PAGE-ONLY",
            format!(
                "only the first of {} pages was converted; use pdf.render for all",
                all.len()
            ),
        );
    }
    let mut out = render_pages(ctx, &mut doc, &[0], o.dpi as f32)?;
    let (_, r) = out
        .pop()
        .ok_or_else(|| util::corrupt("RENDER", "nothing was rendered"))?;
    Ok(vec![Value::Raster(Arc::new(r))])
}

// ---------------------------------------------------------------- images to PDF

/// Options for `pdf.from-images`.
#[derive(ToolOptions, Debug)]
pub struct FromImagesOpts {
    /// Page size: fit (page matches each image), a4 or letter
    #[opt(default = "fit", choices = ["fit", "a4", "letter"])]
    page_size: String,
    /// Image resolution when the image does not say (dots per inch)
    #[opt(default = 72.0, range = 1.0..=10000.0)]
    dpi: f32,
    /// Margin around each image in points
    #[opt(default = 0.0, range = 0.0..=1000.0)]
    margin: f32,
}

pdf_tool! {
    /// `pdf.from-images`: one image per page.
    FromImages {
        id: "pdf.from-images",
        summary: "Make a PDF with one image per page (pixels embedded losslessly)",
        signature: Signature::new(RASTER, PDF_KIND, Role::Transform).many_in(),
        options: FromImagesOpts,
        run: from_images,
    }
}

/// Build a PDF from rasters.
pub(crate) fn images_to_pdf(ctx: &Ctx, rasters: &[Raster], o: &FromImagesOpts) -> Result<Vec<u8>> {
    ctx.limits.check_pages(rasters.len() as u64)?;
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut kids = Vec::new();
    for (k, r) in rasters.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, rasters.len() as u64, "page");
        if r.is_animated() {
            ctx.warn(
                "W-PDF-ANIMATION",
                "only the first frame of an animated image is used",
            );
        }
        let (img, smask) = image::raster_to_xobject(ctx, r)?;
        let mut img = img;
        if let Some(m) = smask {
            let mid = doc.add_object(m);
            img.dict.set("SMask", Object::Reference(mid));
        }
        let img_id = doc.add_object(img);
        let dpi = r
            .dpi
            .map(|(x, _)| x)
            .filter(|d| *d > 1.0 && d.is_finite())
            .unwrap_or(o.dpi);
        let (iw, ih) = (r.width as f32 * 72.0 / dpi, r.height as f32 * 72.0 / dpi);
        let (pw, ph) = match o.page_size.as_str() {
            "a4" => (595.28, 841.89),
            "letter" => (612.0, 792.0),
            _ => (iw + 2.0 * o.margin, ih + 2.0 * o.margin),
        };
        let (aw, ah) = (
            (pw - 2.0 * o.margin).max(1.0),
            (ph - 2.0 * o.margin).max(1.0),
        );
        let s = (aw / iw)
            .min(ah / ih)
            .min(if o.page_size == "fit" { 1.0 } else { f32::MAX });
        let (w, h) = (iw * s, ih * s);
        let (x, y) = ((pw - w) / 2.0, (ph - h) / 2.0);
        let content = format!(
            "q {} 0 0 {} {} {} cm /Im1 Do Q\n",
            fmt_num(w),
            fmt_num(h),
            fmt_num(x),
            fmt_num(y)
        );
        let content_id = doc.add_object(util::compressed_stream(
            Dictionary::new(),
            content.into_bytes(),
        ));
        let mut xobj = Dictionary::new();
        xobj.set("Im1", Object::Reference(img_id));
        let mut res = Dictionary::new();
        res.set("XObject", xobj);
        let mut page = Dictionary::new();
        page.set("Type", Object::Name(b"Page".to_vec()));
        page.set("Parent", Object::Reference(pages_id));
        page.set(
            "MediaBox",
            vec![0.into(), 0.into(), util::real(pw), util::real(ph)],
        );
        page.set("Resources", res);
        page.set("Contents", Object::Reference(content_id));
        kids.push(Object::Reference(doc.add_object(page)));
    }
    let mut tree = Dictionary::new();
    tree.set("Type", Object::Name(b"Pages".to_vec()));
    tree.set("Count", kids.len() as i64);
    tree.set("Kids", kids);
    doc.objects.insert(pages_id, Object::Dictionary(tree));
    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", Object::Reference(pages_id));
    let cat = doc.add_object(catalog);
    doc.trailer.set("Root", Object::Reference(cat));
    util::save(ctx, &mut doc)
}

fn from_images(ctx: &Ctx, inputs: Vec<Value>, o: FromImagesOpts) -> Result<Vec<Value>> {
    if inputs.is_empty() {
        return Err(usage("NO-INPUT", "give at least one image"));
    }
    let rasters: Vec<Raster> = inputs
        .into_iter()
        .map(Value::into_raster)
        .collect::<Result<_>>()?;
    Ok(vec![pdf_value(images_to_pdf(ctx, &rasters, &o)?, None)])
}

/// Options for `pdf.encode.raster`.
#[derive(ToolOptions, Debug)]
pub struct EncodeRasterOpts {
    /// Image resolution when the image does not say (dots per inch)
    #[opt(default = 72.0, range = 1.0..=10000.0)]
    dpi: f32,
}

pdf_tool! {
    /// `pdf.encode.raster`: an image as a one-page PDF (planner edge).
    EncodeRaster {
        id: "pdf.encode.raster",
        summary: "Encode an image as a one-page PDF (lossless)",
        signature: Signature::encode(IrKind::Raster, PDF),
        options: EncodeRasterOpts,
        run: encode_raster,
    }
}

fn encode_raster(ctx: &Ctx, inputs: Vec<Value>, o: EncodeRasterOpts) -> Result<Vec<Value>> {
    let raster = inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("no input"))?
        .into_raster()?;
    let opts = FromImagesOpts {
        page_size: "fit".into(),
        dpi: o.dpi,
        margin: 0.0,
    };
    Ok(vec![pdf_value(
        images_to_pdf(ctx, std::slice::from_ref(&raster), &opts)?,
        None,
    )])
}
