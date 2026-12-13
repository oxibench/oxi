//! The image prober: header-only facts for every image format.

use oxi_core::format::{AVIF, BMP, GIF, HEIC, ICO, JPEG, PNG, QOI, SVG, TIFF, WEBP};
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, FormatId, ProbeReport, Prober, Result};
use serde_json::json;

/// Fills `report.image`.
pub(crate) struct ImageProber;

impl Prober for ImageProber {
    fn formats(&self) -> &'static [FormatId] {
        &[PNG, JPEG, WEBP, AVIF, HEIC, GIF, TIFF, BMP, ICO, QOI, SVG]
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let format = match blob.format {
            Some(f) => f,
            None => ctx.format_of(blob)?,
        };
        let data = &blob.data;
        let (info, svg) = if format == SVG {
            let (i, f) = crate::svg::scan_facts(data)?;
            (i, Some(f))
        } else {
            (crate::header::scan(format, data)?, None)
        };
        let gps = info.has_gps();
        if gps {
            report.flag(flags::GPS_LOCATION);
        }
        if let Some(f) = &svg {
            if f.external_refs {
                report.flag(flags::EXTERNAL_REFS);
            }
            if f.scripts {
                report.flag(flags::JAVASCRIPT);
            }
        }
        let channels = match (info.color, info.has_alpha) {
            ("gray", false) => 1,
            ("gray", true) => 2,
            ("cmyk", _) => 4,
            (_, false) => 3,
            (_, true) => 4,
        };
        report.set_details(
            "image",
            json!({
                "width": info.width,
                "height": info.height,
                "color_space": info.color,
                "bit_depth": info.bit_depth,
                "channels": channels,
                "has_alpha": info.has_alpha,
                "icc_profile": info.icc,
                "exif": info.has_exif(),
                "gps": gps,
                "xmp": info.xmp,
                "orientation": info.orientation(),
                "dpi": info.dpi.map(|(x, y)| json!([x.round(), y.round()])),
                "frames": info.frames,
                "animated": info.frames > 1 && (format == GIF || format == WEBP || format == PNG),
                "loop_count": info.loop_count,
                "vector": format == SVG,
            }),
        );
        Ok(())
    }
}
