//! Prober for plain text: encoding, BOM, line-ending style and line count.

use crate::tools::{endings_of, line_count};
use oxi_core::format::TXT;
use oxi_core::{Blob, Ctx, FormatId, ProbeReport, Prober, Result};
use serde_json::json;

pub(crate) struct TextProber;

static FORMATS: [FormatId; 1] = [TXT];

impl Prober for TextProber {
    fn formats(&self) -> &'static [FormatId] {
        &FORMATS
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        ctx.limits.check_input(blob.data.len() as u64)?;
        let (det, endings) = endings_of(&blob.data)?;
        let decoded = crate::enc::decode_auto(&blob.data)?;
        report.set_details(
            "text",
            json!({
                "encoding": det.enc.name(),
                "confidence": det.confidence,
                "bom": det.bom_len > 0,
                "valid": !decoded.had_errors,
                "line_endings": endings.style(),
                "lines": line_count(&decoded.text, endings),
            }),
        );
        Ok(())
    }
}
