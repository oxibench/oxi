//! Building PDFs from images: `pdf.from-images` and `pdf.encode.raster`.
//! Page rendering is in `rasterize.rs` (the `render` feature).

use crate::image;
use crate::util::{self, fmt_num, pdf_value, usage};
use lopdf::{Dictionary, Document, Object};
use oxi_core::format::PDF;
use oxi_core::ir::Raster;
use oxi_core::{Ctx, IrKind, Kind, OxiError, Result, Role, Signature, ToolOptions, Value};

const PDF_KIND: Kind = Kind::Format(PDF);
const RASTER: Kind = Kind::Ir(IrKind::Raster);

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

/// Whether an ICC profile can describe an image in `device` colour (`DeviceRGB`
/// or `DeviceGray`): a well-formed header whose data colour space matches.
pub(crate) fn icc_fits(icc: &[u8], device: &[u8]) -> bool {
    let space = if device == b"DeviceGray" {
        b"GRAY"
    } else {
        b"RGB "
    };
    icc.len() >= 132 && icc.get(36..40) == Some(b"acsp") && icc.get(16..20) == Some(space)
}

impl FromImagesOpts {
    /// Each page the size of its image at `dpi` (when the image does not say), no margin.
    pub(crate) fn fit(dpi: f32) -> Self {
        Self {
            page_size: "fit".into(),
            dpi,
            margin: 0.0,
        }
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
        let device = match img.dict.get(b"ColorSpace") {
            Ok(Object::Name(n)) if n.as_slice() == b"DeviceGray" => &b"DeviceGray"[..],
            _ => &b"DeviceRGB"[..],
        };
        if let Some(icc) = r.icc.as_deref().filter(|p| icc_fits(p, device)) {
            let mut d = Dictionary::new();
            d.set("N", if device == b"DeviceGray" { 1 } else { 3 });
            d.set("Alternate", Object::Name(device.to_vec()));
            let icc_id = doc.add_object(util::compressed_stream(d, icc.to_vec()));
            img.dict.set(
                "ColorSpace",
                vec![
                    Object::Name(b"ICCBased".to_vec()),
                    Object::Reference(icc_id),
                ],
            );
        }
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
    let opts = FromImagesOpts::fit(o.dpi);
    Ok(vec![pdf_value(
        images_to_pdf(ctx, std::slice::from_ref(&raster), &opts)?,
        None,
    )])
}
