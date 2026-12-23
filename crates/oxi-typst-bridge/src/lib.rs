//! Oxibench: Doc IR to PDF layout through Typst.
//!
//! * `office.encode.pdf`: `Ir(Doc)` to `Format(PDF)`. The `Doc` becomes Typst
//!   markup ([`markup`]), compiled in memory by a sealed [`world::OxiWorld`]
//!   (no file system, no network, no packages; images come from
//!   `Doc::resources`), then exported with `typst-pdf`.
//! * `office.encode.typst`: `Ir(Doc)` to `Format(TYPST)`, the generated markup.
//!
//! The brief asks for generated markup rather than content built through the
//! Typst API; all document text is emitted as escaped string literals, which
//! is the security boundary (see [`markup`]).

pub mod fonts;
pub mod markup;
pub mod page;
pub mod world;

use crate::fonts::{FontSet, Resolver};
use crate::markup::{Gen, ImageRef, Settings};
pub use crate::page::PdfPageOpts;
use crate::world::OxiWorld;
use oxi_core::format::{PDF, TYPST};
use oxi_core::ir::Doc;
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, Options, OxiError, ProbeReport, Registry, Result,
    Signature, Tool, ToolOptions, Value,
};
use typst::foundations::{Bytes, Datetime, Smart};
use typst::visualize::{ExchangeFormat, RasterImage, SvgImage};
use typst_layout::PagedDocument;
use typst_pdf::{PdfOptions, PdfStandards, Timestamp};

/// Most images laid out per document; the rest are dropped with a warning.
const MAX_IMAGES: usize = 4096;

/// Register this crate's tools.
pub fn register(reg: &mut Registry) {
    reg.add(EncodePdf);
    reg.add(EncodeTypst);
}

/// Civil date and time (UTC) from a Unix epoch.
fn civil(epoch: i64) -> (i32, u8, u8, u8, u8, u8) {
    let days = epoch.div_euclid(86_400);
    let secs = epoch.rem_euclid(86_400);
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    let y = i32::try_from(y.clamp(1, 9999)).unwrap_or(1970);
    (
        y,
        u8::try_from(m).unwrap_or(1),
        u8::try_from(d).unwrap_or(1),
        u8::try_from(secs / 3600).unwrap_or(0),
        u8::try_from(secs % 3600 / 60).unwrap_or(0),
        u8::try_from(secs % 60).unwrap_or(0),
    )
}

fn datetime(epoch: i64) -> Option<Datetime> {
    let (y, mo, d, h, mi, s) = civil(epoch);
    Datetime::from_ymd_hms(y, mo, d, h, mi, s)
}

fn date(epoch: i64) -> Option<Datetime> {
    let (y, mo, d, ..) = civil(epoch);
    Datetime::from_ymd(y, mo, d)
}

/// Images the World will serve: `(path, bytes)` plus per-resource references.
fn prepare_images(ctx: &Ctx, doc: &Doc) -> (Vec<(String, Bytes)>, Vec<Option<ImageRef>>) {
    let mut files = Vec::new();
    let mut refs = Vec::with_capacity(doc.resources.len());
    let mut warned_format = false;
    let mut warned_corrupt = false;
    for (i, r) in doc.resources.iter().enumerate() {
        if i >= MAX_IMAGES {
            ctx.warn(
                "W-OFFICE-TOO-MANY-IMAGES",
                format!("only the first {MAX_IMAGES} images were laid out"),
            );
            break;
        }
        let data = Bytes::new(r.data.clone());
        let raster = match r.mime.as_str() {
            "image/png" => Some((ExchangeFormat::Png, "png")),
            "image/jpeg" | "image/jpg" => Some((ExchangeFormat::Jpg, "jpg")),
            "image/gif" => Some((ExchangeFormat::Gif, "gif")),
            "image/webp" => Some((ExchangeFormat::Webp, "webp")),
            _ => None,
        };
        let (ext, size) = if let Some((fmt, ext)) = raster {
            match RasterImage::plain(data.clone(), fmt) {
                Ok(img) => {
                    let dpi = img.dpi().filter(|d| *d > 1.0).unwrap_or(96.0);
                    let k = 72.0 / dpi;
                    (ext, Some((img.width() as f64 * k, img.height() as f64 * k)))
                }
                Err(_) => {
                    if !warned_corrupt {
                        warned_corrupt = true;
                        ctx.warn(
                            "W-OFFICE-IMAGE-CORRUPT",
                            format!("image `{}` could not be decoded and was left out", r.name),
                        );
                    }
                    refs.push(None);
                    continue;
                }
            }
        } else if r.mime == "image/svg+xml" {
            match SvgImage::new(data.clone()) {
                Ok(svg) => ("svg", Some((svg.width() * 0.75, svg.height() * 0.75))),
                Err(_) => {
                    if !warned_corrupt {
                        warned_corrupt = true;
                        ctx.warn(
                            "W-OFFICE-IMAGE-CORRUPT",
                            format!("image `{}` could not be decoded and was left out", r.name),
                        );
                    }
                    refs.push(None);
                    continue;
                }
            }
        } else {
            if !warned_format {
                warned_format = true;
                ctx.warn(
                    "W-OFFICE-IMAGE-FORMAT",
                    format!(
                        "images of type `{}` cannot be laid out and were left out",
                        r.mime
                    ),
                );
            }
            refs.push(None);
            continue;
        };
        let path = format!("/res/{i}.{ext}");
        files.push((path.clone(), data));
        refs.push(Some(ImageRef {
            path,
            size: size
                .filter(|(w, h)| w.is_finite() && h.is_finite() && *w > 0.0 && *h > 0.0)
                .map(|(w, h)| (w as f32, h as f32)),
        }));
    }
    (files, refs)
}

/// Generated markup, the image files it references, and the fonts for layout.
pub type Prepared = (String, Vec<(String, Bytes)>, FontSet);

/// Generate the Typst markup for `doc`.
pub fn to_markup(ctx: &Ctx, doc: &Doc) -> Result<Prepared> {
    markup_with(ctx, doc, &PdfPageOpts::default())
}

fn markup_with(ctx: &Ctx, doc: &Doc, page: &PdfPageOpts) -> Result<Prepared> {
    ctx.check_cancelled()?;
    let fonts = FontSet::load(ctx);
    if fonts.fonts.is_empty() && !oxi_render::fonts::fonts_installed() {
        return Err(oxi_render::fonts::fonts_missing_error());
    }
    let (files, refs) = prepare_images(ctx, doc);
    let markup = {
        let resolver = Resolver::new(&fonts);
        let g = Gen::new(ctx, doc, resolver, &refs);
        g.document(
            &fonts.body,
            &fonts.mono,
            &Settings {
                strip_metadata: ctx.strip_metadata,
                text_size: (page.text_size > 0).then(|| page.text_size.max(4) as f32),
            },
        )
    };
    ctx.check_cancelled()?;
    Ok((markup, files, fonts))
}

/// Lay out `doc` and return the PDF bytes and page count.
pub fn to_pdf(ctx: &Ctx, doc: &Doc) -> Result<(Vec<u8>, usize)> {
    to_pdf_with(ctx, doc, &PdfPageOpts::default())
}

/// [`to_pdf`] with page settings over the document's own.
pub fn to_pdf_with(ctx: &Ctx, doc: &Doc, page: &PdfPageOpts) -> Result<(Vec<u8>, usize)> {
    let doc = page.apply(ctx, doc)?;
    let (markup, files, mut fonts) = markup_with(ctx, &doc, page)?;
    // System fonts only for characters the loaded fonts cannot draw.
    fonts.add_fallbacks(ctx, &markup);
    ctx.progress(1, 3, "step");
    let today = date(ctx.now_epoch);
    let world = OxiWorld::new(markup, files, fonts, today)
        .ok_or_else(|| OxiError::internal("could not create the layout world"))?;
    let warned = typst::compile::<PagedDocument>(&world);
    ctx.check_cancelled()?;
    for w in warned.warnings.iter().take(5) {
        ctx.warn("W-OFFICE-LAYOUT", w.message.to_string());
    }
    let refused = world.refused();
    if !refused.is_empty() {
        ctx.warn(
            "W-OFFICE-LAYOUT-ACCESS",
            format!(
                "layout asked for files outside the document: {}",
                refused.join(", ")
            ),
        );
    }
    let document = warned.output.map_err(|errors| {
        let msgs: Vec<String> = errors
            .iter()
            .take(3)
            .map(|e| e.message.to_string())
            .collect();
        OxiError::unsupported(
            "E-OFFICE-LAYOUT",
            format!("the document could not be laid out: {}", msgs.join("; ")),
        )
    })?;
    let pages = document.pages().len();
    ctx.limits.check_pages(pages as u64)?;
    ctx.progress(2, 3, "step");
    ctx.check_cancelled()?;
    let options = PdfOptions {
        ident: Smart::Auto,
        creator: Smart::Custom(if ctx.strip_metadata {
            None
        } else {
            Some("Oxibench".into())
        }),
        timestamp: if ctx.strip_metadata {
            None
        } else {
            datetime(ctx.now_epoch).map(Timestamp::new_utc)
        },
        page_ranges: None,
        standards: PdfStandards::default(),
        tagged: true,
        pretty: false,
    };
    let pdf = typst_pdf::pdf(&document, &options).map_err(|errors| {
        let msgs: Vec<String> = errors
            .iter()
            .take(3)
            .map(|e| e.message.to_string())
            .collect();
        OxiError::internal(format!("PDF export failed: {}", msgs.join("; ")))
    })?;
    ctx.progress(3, 3, "step");
    Ok((pdf, pages))
}

/// `office.encode.pdf`.
pub struct EncodePdf;

impl Tool for EncodePdf {
    fn id(&self) -> &'static str {
        "office.encode.pdf"
    }
    fn summary(&self) -> &'static str {
        "Lay out a document as PDF with Typst (pages, tables, notes, headers, footers)"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Doc, PDF)
    }
    fn estimate(&self, _probe: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: false,
            time: 60,
            memory: 0,
        }
    }
    fn options(&self) -> &'static OptionSchema {
        <PdfPageOpts as ToolOptions>::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        // Called directly, a tool gets no options at all: that is the defaults.
        let page = if opts.as_map().is_empty() {
            PdfPageOpts::default()
        } else {
            PdfPageOpts::from_options(opts)?
        };
        let mut out = Vec::with_capacity(inputs.len());
        for v in inputs {
            let doc = v.as_doc()?;
            let (pdf, _) = to_pdf_with(ctx, doc, &page)?;
            out.push(Value::Bytes(Blob::new(pdf, PDF)));
        }
        Ok(out)
    }
}

/// `office.encode.typst`.
pub struct EncodeTypst;

impl Tool for EncodeTypst {
    fn id(&self) -> &'static str {
        "office.encode.typst"
    }
    fn summary(&self) -> &'static str {
        "Write the Typst markup used to lay out a document (images are referenced, not embedded)"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Doc, TYPST)
    }
    fn estimate(&self, _probe: Option<&ProbeReport>) -> Cost {
        // Images are referenced by path, not embedded: information is lost.
        Cost {
            lossy: true,
            time: 5,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for v in inputs {
            let doc = v.as_doc()?;
            let (markup, _, _) = to_markup(ctx, doc)?;
            out.push(Value::Bytes(Blob::new(markup.into_bytes(), TYPST)));
        }
        Ok(out)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(civil(0), (1970, 1, 1, 0, 0, 0));
        assert_eq!(civil(951_782_400), (2000, 2, 29, 0, 0, 0));
        assert_eq!(civil(1_700_000_000), (2023, 11, 14, 22, 13, 20));
    }
}
