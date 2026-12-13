//! Prober for JSON, NDJSON, YAML, TOML and XML.
//!
//! Reports, under `"data"`: `root_type`, `count` (keys of a root object or
//! items of a root array, 0 for scalars) and `max_depth`. For XML it reports
//! `root_element`, `elements`, `max_depth`, `dtd`, `entity_declarations` and
//! flags `external-refs` when the DOCTYPE names an external DTD or entity
//! (`SYSTEM` or `PUBLIC`) or an XInclude element has an `href`. Nothing is
//! fetched or expanded.

use crate::model::{DecodeCfg, Fmt, type_name};
use oxi_core::ir::Data;
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, FormatId, ProbeReport, Prober, Result};
use serde_json::json;

pub(crate) struct DataProber;

static FORMATS: [FormatId; 5] = [
    oxi_core::format::JSON,
    oxi_core::format::NDJSON,
    oxi_core::format::YAML,
    oxi_core::format::TOML,
    oxi_core::format::XML,
];

/// Deepest nesting, computed without recursion.
pub(crate) fn max_depth(d: &Data) -> u32 {
    let mut max = 0;
    let mut stack: Vec<(&Data, u32)> = vec![(d, 0)];
    while let Some((node, level)) = stack.pop() {
        max = max.max(level);
        match node {
            Data::Array(items) => stack.extend(items.iter().map(|i| (i, level + 1))),
            Data::Object(entries) => stack.extend(entries.iter().map(|(_, v)| (v, level + 1))),
            _ => {}
        }
    }
    max
}

impl Prober for DataProber {
    fn formats(&self) -> &'static [FormatId] {
        &FORMATS
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let id = report
            .format_id()
            .or(blob.format)
            .unwrap_or(oxi_core::format::JSON);
        let fmt = Fmt::from_id(id).unwrap_or(Fmt::Json);
        if fmt == Fmt::Xml {
            let scan = crate::xml::scan(ctx, &blob.data)?;
            if scan.external_refs {
                report.flag(flags::EXTERNAL_REFS);
            }
            report.set_details(
                "data",
                json!({
                    "root_type": "object",
                    "root_element": scan.root,
                    "elements": scan.elements,
                    "max_depth": scan.max_depth,
                    "dtd": scan.has_dtd,
                    "entity_declarations": scan.entity_declarations,
                }),
            );
            return Ok(());
        }
        let d = crate::codecs::decode(ctx, fmt, &blob.data, &DecodeCfg::default())?;
        let count = match &d {
            Data::Array(items) => items.len(),
            Data::Object(entries) => entries.len(),
            _ => 0,
        };
        report.set_details(
            "data",
            json!({
                "root_type": type_name(&d),
                "count": count,
                "max_depth": max_depth(&d),
            }),
        );
        Ok(())
    }
}
