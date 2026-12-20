//! Codec tools: `office.decode.<format>` and `office.encode.<format>`.

use oxi_core::format::{DOCX, EPUB, HTML, MARKDOWN, ODT, RTF, TXT};
use oxi_core::ir::Doc;
use oxi_core::{
    Blob, Bytes, Cost, Ctx, FormatId, IrKind, Options, ProbeReport, Registry, Result, Signature,
    Tool, Value,
};

type DecodeFn = fn(&Ctx, &Bytes) -> Result<Doc>;
type EncodeFn = fn(&Ctx, &Doc) -> Result<Vec<u8>>;

/// A decoder from one format to `Doc`.
pub struct Decoder {
    id: &'static str,
    summary: &'static str,
    format: FormatId,
    f: DecodeFn,
}

impl Tool for Decoder {
    fn id(&self) -> &'static str {
        self.id
    }
    fn summary(&self) -> &'static str {
        self.summary
    }
    fn signature(&self) -> Signature {
        Signature::decode(self.format, IrKind::Doc)
    }
    fn estimate(&self, _probe: Option<&ProbeReport>) -> Cost {
        // The Word 97-2003 reader leaves pictures, notes and headers out.
        if self.format == crate::doc::DOC {
            Cost::LOSSY
        } else {
            Cost::default()
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for v in inputs {
            ctx.check_cancelled()?;
            let blob = v.into_blob()?;
            ctx.limits.check_input(blob.data.len() as u64)?;
            let doc = (self.f)(ctx, &blob.data)?;
            out.push(Value::from(doc));
        }
        Ok(out)
    }
}

/// An encoder from `Doc` to one format.
pub struct Encoder {
    id: &'static str,
    summary: &'static str,
    format: FormatId,
    lossy: bool,
    f: EncodeFn,
}

impl Tool for Encoder {
    fn id(&self) -> &'static str {
        self.id
    }
    fn summary(&self) -> &'static str {
        self.summary
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Doc, self.format)
    }
    fn estimate(&self, _probe: Option<&ProbeReport>) -> Cost {
        if self.lossy {
            Cost::LOSSY
        } else {
            Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for v in inputs {
            ctx.check_cancelled()?;
            let doc = v.as_doc()?;
            let doc = if ctx.strip_metadata {
                let mut d = doc.clone();
                d.meta = oxi_core::ir::Meta::default();
                std::borrow::Cow::Owned(d)
            } else {
                std::borrow::Cow::Borrowed(doc)
            };
            let bytes = (self.f)(ctx, &doc)?;
            out.push(Value::Bytes(Blob::new(bytes, self.format)));
        }
        Ok(out)
    }
}

/// Register only the HTML and Markdown encoders: what a spreadsheet module
/// needs to write a sheet as a web page or a Markdown table, without linking
/// the DOCX, ODT, RTF and EPUB writers or any decoder.
pub fn register_web_encoders(reg: &mut Registry) {
    reg.add(Encoder {
        id: "office.encode.html",
        summary: "Write a standalone HTML page with embedded images",
        format: HTML,
        lossy: false,
        f: crate::html::encode,
    });
    reg.add(Encoder {
        id: "office.encode.markdown",
        summary: "Write GitHub-flavoured Markdown (loses character formatting)",
        format: MARKDOWN,
        lossy: true,
        f: crate::markdown::encode,
    });
}

/// Register every office codec.
pub fn register(reg: &mut Registry) {
    let decoders: [(&'static str, &'static str, FormatId, DecodeFn); 8] = [
        (
            "office.decode.doc",
            "Read a Word 97-2003 document (text, styles, lists, tables; not pictures or notes)",
            crate::doc::DOC,
            crate::doc::decode,
        ),
        (
            "office.decode.docx",
            "Read a Word document (styles, lists, tables, images, notes, headers)",
            DOCX,
            crate::docx::read::decode,
        ),
        (
            "office.decode.odt",
            "Read an OpenDocument text file",
            ODT,
            crate::odt::decode,
        ),
        (
            "office.decode.rtf",
            "Read a Rich Text Format file",
            RTF,
            crate::rtf::decode,
        ),
        (
            "office.decode.html",
            "Read an HTML page (remote resources are never fetched)",
            HTML,
            crate::html::decode,
        ),
        (
            "office.decode.markdown",
            "Read CommonMark / GitHub-flavoured Markdown",
            MARKDOWN,
            crate::markdown::decode,
        ),
        (
            "office.decode.epub",
            "Read an EPUB book",
            EPUB,
            crate::epub::decode,
        ),
        (
            "office.decode.txt",
            "Read plain text as paragraphs",
            TXT,
            crate::txt::decode,
        ),
    ];
    for (id, summary, format, f) in decoders {
        reg.add(Decoder {
            id,
            summary,
            format,
            f,
        });
    }
    let encoders: [(&'static str, &'static str, FormatId, bool, EncodeFn); 7] = [
        (
            "office.encode.docx",
            "Write a Word document",
            DOCX,
            false,
            crate::docx::write::encode,
        ),
        (
            "office.encode.odt",
            "Write an OpenDocument text file",
            ODT,
            false,
            crate::odt::encode,
        ),
        (
            "office.encode.rtf",
            "Write Rich Text Format (loses some list and layout detail)",
            RTF,
            true,
            crate::rtf::encode,
        ),
        (
            "office.encode.html",
            "Write a standalone HTML page with embedded images",
            HTML,
            false,
            crate::html::encode,
        ),
        (
            "office.encode.markdown",
            "Write GitHub-flavoured Markdown (loses character formatting)",
            MARKDOWN,
            true,
            crate::markdown::encode,
        ),
        (
            "office.encode.epub",
            "Write an EPUB 3 book (drops page setup, headers and footers)",
            EPUB,
            true,
            crate::epub::encode,
        ),
        (
            "office.encode.txt",
            "Write plain text (drops all formatting)",
            TXT,
            true,
            crate::txt::encode,
        ),
    ];
    for (id, summary, format, lossy, f) in encoders {
        reg.add(Encoder {
            id,
            summary,
            format,
            lossy,
            f,
        });
    }
}
