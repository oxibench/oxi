//! Oxibench: Spreadsheet family.
//!
//! Codecs between XLSX, ODS, CSV, TSV and (with the `parquet` feature) Parquet
//! and the `Table` IR, a `Table` to `Doc` bridge so tables lay out to PDF, an
//! XLSX to `Doc` print layout that follows Excel's number formats, styles and
//! page setup, user tools over tables, and the spreadsheet prober.
//!
//! Every reader treats its input as hostile: ZIP entries are read through a
//! decompression budget, XML depth is bounded, DTDs and custom entities are
//! refused, and the number of cells a file may produce is capped by
//! `Limits::max_decompressed_bytes`, so a file that declares billions of cells
//! fails before it allocates them. Formulas are never evaluated (cached values
//! are read) and external workbook links are never followed.

mod condfmt;
mod csvio;
mod doc;
mod filter;
mod infer;
mod numfmt;
mod ods;
#[cfg(feature = "parquet")]
mod parquet_io;
mod print;
mod printopts;
mod probe;
mod strip;
mod table;
mod tools;
mod xls;
mod xlsx;
mod xml;
mod zipio;

use oxi_core::{Ctx, OxiError, Registry, Result, Value, ir::Table};

/// Register this crate's tools, probers and detectors.
pub fn register(reg: &mut Registry) {
    reg.add(csvio::DecodeCsv);
    reg.add(csvio::DecodeTsv);
    reg.add(csvio::EncodeCsv);
    reg.add(csvio::EncodeTsv);
    reg.add(xlsx::DecodeXlsx);
    reg.add(xlsx::EncodeXlsx);
    reg.add(xls::DecodeXls);
    reg.add(ods::DecodeOds);
    reg.add(ods::EncodeOds);
    #[cfg(feature = "parquet")]
    {
        reg.add(parquet_io::DecodeParquet);
        reg.add(parquet_io::EncodeParquet);
    }
    reg.add(doc::TableToDoc);
    reg.add(print::XlsxToDoc);
    reg.add(tools::Merge);
    reg.add(tools::Split);
    reg.add(tools::Dedupe);
    reg.add(filter::Filter);
    reg.add(tools::Sort);
    reg.add(tools::Select);
    reg.add(tools::Clean);
    reg.add(tools::Schema);
    reg.add(tools::Stats);
    reg.add(tools::Head);
    reg.add(strip::Strip);
    reg.add_prober(probe::SheetProber);
}

/// Most cells one decoded table may hold. Each cell costs well over 32 bytes in
/// memory, so the cap keeps a decode within `max_decompressed_bytes`.
pub(crate) fn cell_cap(ctx: &Ctx) -> u64 {
    (ctx.limits.max_decompressed_bytes / 64).max(1)
}

/// Fail with `E-LIMIT-DECOMPRESSED` when `cells` exceeds [`cell_cap`].
pub(crate) fn check_cells(ctx: &Ctx, cells: u64) -> Result<()> {
    let cap = cell_cap(ctx);
    if cells > cap {
        return Err(OxiError::limit(
            "decompressed",
            format!(
                "the table would hold {cells} cells; the limit derived from max_decompressed_bytes is {cap}"
            ),
        ));
    }
    Ok(())
}

/// Take the single input of a one-input tool as a table.
pub(crate) fn one_table(inputs: Vec<Value>) -> Result<Table> {
    inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("tool received no input"))?
        .into_table()
}

/// Take the single input of a one-input codec as a blob.
pub(crate) fn one_blob(inputs: Vec<Value>) -> Result<oxi_core::Blob> {
    inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("tool received no input"))?
        .into_blob()
}
