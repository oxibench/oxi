//! Oxibench: PDF family.
//!
//! Every tool reads PDF bytes with `lopdf`, works on the object graph, and
//! writes PDF bytes back. Rendering uses `hayro`. Image codecs and OCR come
//! from other families through the registry, never by import.
//!
//! Security: JavaScript, launch actions and links are never executed or
//! followed. Encrypted inputs are opened only with `ctx.password`; without
//! it every tool fails with `E-PDF-ENCRYPTED` (or `E-PDF-PASSWORD-WRONG`).
//! Page trees and Form XObjects are walked with cycle and depth guards.

use oxi_core::Registry;

/// Implement [`oxi_core::Tool`] for a unit struct that forwards to a function
/// taking typed options.
macro_rules! pdf_tool {
    (
        $(#[$meta:meta])*
        $name:ident {
            id: $id:literal,
            summary: $summary:literal,
            signature: $sig:expr,
            options: $opts:ty,
            run: $run:path
            $(, cost: $cost:expr)?
            $(,)?
        }
    ) => {
        $(#[$meta])*
        pub struct $name;
        impl oxi_core::Tool for $name {
            fn id(&self) -> &'static str {
                $id
            }
            fn summary(&self) -> &'static str {
                $summary
            }
            fn signature(&self) -> oxi_core::Signature {
                $sig
            }
            fn options(&self) -> &'static oxi_core::OptionSchema {
                <$opts as oxi_core::options::ToolOptions>::schema()
            }
            $(
                fn estimate(&self, _: Option<&oxi_core::ProbeReport>) -> oxi_core::Cost {
                    $cost
                }
            )?
            fn run(
                &self,
                ctx: &oxi_core::Ctx,
                inputs: Vec<oxi_core::Value>,
                opts: &oxi_core::Options,
            ) -> oxi_core::Result<Vec<oxi_core::Value>> {
                let typed = <$opts as oxi_core::options::ToolOptions>::from_options(opts)?;
                $run(ctx, inputs, typed)
            }
        }
    };
}

mod content;
mod doc;
mod extract;
mod fonts;
mod image;
mod interp;
mod layout;
mod linearize;
mod ocr;
mod pngbytes;
mod probe;
mod render;
mod security;
mod standards;
mod structure;
mod svgout;
mod util;

pub use content::{Annotate, FillForm, Flatten, PageNumbers, Redact, SignVisual, Watermark};
pub use doc::DecodeDoc;
pub use extract::{DecodeTable, ExtractAttachments, ExtractImages, ExtractTables, ExtractText};
pub use ocr::Ocr;
pub use probe::PdfProber;
pub use render::{ConvertPdfRaster, EncodeRaster, FromImages, Render};
pub use security::{Metadata, Protect, SetMetadata, Strip, Unlock};
pub use standards::{ToPdfa, Validate};
pub use structure::{Compress, Crop, ExtractPages, Linearize, Merge, Reorder, Rotate, Split};
pub use svgout::{ConvertPdfSvg, ToSvg};

/// Register this crate's tools, probers and detectors.
pub fn register(reg: &mut Registry) {
    reg.add(Merge);
    reg.add(Split);
    reg.add(Reorder);
    reg.add(Rotate);
    reg.add(Crop);
    reg.add(ExtractPages);
    reg.add(Linearize);
    reg.add(Compress);
    reg.add(Watermark);
    reg.add(PageNumbers);
    reg.add(Redact);
    reg.add(Annotate);
    reg.add(SignVisual);
    reg.add(FillForm);
    reg.add(Flatten);
    reg.add(Protect);
    reg.add(Unlock);
    reg.add(Metadata);
    reg.add(SetMetadata);
    reg.add(Strip);
    reg.add(ExtractText);
    reg.add(ExtractImages);
    reg.add(ExtractTables);
    reg.add(DecodeTable);
    reg.add(ExtractAttachments);
    reg.add(Render);
    reg.add(FromImages);
    reg.add(EncodeRaster);
    reg.add(ConvertPdfRaster);
    reg.add(ConvertPdfSvg);
    reg.add(ToSvg);
    reg.add(DecodeDoc);
    reg.add(Validate);
    reg.add(ToPdfa);
    reg.add(Ocr);
    reg.add_prober(PdfProber);
}
