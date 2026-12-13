//! `sheet.strip`: drop author, title and revision metadata from a workbook.
//!
//! Cell values are copied unchanged. `docProps/core.xml` (XLSX) and `meta.xml`
//! (ODS) are replaced with empty property parts. CSV, TSV and Parquet have no
//! document-property part and pass through.

use crate::zipio::{Package, PackageWriter};
use oxi_core::format::{CSV, ODS, PARQUET, TSV, XLSX};
use oxi_core::{Blob, Bytes, Ctx, Kind, Options, OxiError, Result, Role, Signature, Tool, Value};

/// `sheet.strip`.
pub struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "sheet.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove author, title and revision metadata from a spreadsheet"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for v in inputs {
            ctx.check_cancelled()?;
            let blob = v.into_blob()?;
            let fmt = match blob.format {
                Some(f) => f,
                None => ctx.format_of(&blob)?,
            };
            let data = if fmt == XLSX || fmt == ODS {
                strip_zip(ctx, &blob.data)?
            } else if fmt == CSV || fmt == TSV || fmt == PARQUET {
                blob.data.to_vec()
            } else {
                return Err(OxiError::unsupported(
                    "E-SHEET-STRIP",
                    format!("metadata stripping is not available for {fmt} files"),
                ));
            };
            let mut stripped = Blob::new(data, fmt);
            if let Some(name) = blob.name {
                stripped = stripped.named(name);
            }
            out.push(Value::Bytes(stripped));
        }
        Ok(out)
    }
}

const EMPTY_CORE: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" \
xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" \
xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"/>";

const EMPTY_APP: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\">\
<Application>Oxibench</Application></Properties>";

const EMPTY_META: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
<office:document-meta xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
xmlns:meta=\"urn:oasis:names:tc:opendocument:xmlns:meta:1.0\"><office:meta>\
<meta:generator>Oxibench</meta:generator></office:meta></office:document-meta>";

fn strip_zip(ctx: &Ctx, data: &Bytes) -> Result<Vec<u8>> {
    let mut pkg = Package::open(ctx, data)?;
    let names = pkg.names().to_vec();
    let mut w = PackageWriter::new();
    if names.iter().any(|n| n.eq_ignore_ascii_case("mimetype")) {
        let bytes = pkg.read(ctx, "mimetype")?.unwrap_or_default();
        w.add("mimetype", &bytes, true)?;
    }
    for name in &names {
        if name.ends_with('/') || name.eq_ignore_ascii_case("mimetype") {
            continue;
        }
        ctx.check_cancelled()?;
        let bytes = pkg.read(ctx, name)?.unwrap_or_default();
        let rewritten = rewrite(name, &bytes);
        w.add(name, &rewritten, false)?;
    }
    w.finish()
}

fn rewrite(name: &str, data: &[u8]) -> Vec<u8> {
    let n = name.trim_start_matches('/').to_ascii_lowercase();
    if n == "docprops/core.xml" {
        return EMPTY_CORE.as_bytes().to_vec();
    }
    if n == "docprops/app.xml" || n == "docprops/custom.xml" {
        return EMPTY_APP.as_bytes().to_vec();
    }
    if n == "meta.xml" {
        return EMPTY_META.as_bytes().to_vec();
    }
    data.to_vec()
}
