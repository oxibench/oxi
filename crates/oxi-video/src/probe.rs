//! Header probe for MP4, MOV, WebM and Matroska.

use crate::model::Load;
use crate::movie;
use oxi_core::format::{FormatId, MKV, MOV, MP4, WEBM};
use oxi_core::ir::Data;
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, ProbeReport, Prober, Result};
use serde_json::{Map, Value as Json};

pub struct VideoProber;

impl Prober for VideoProber {
    fn formats(&self) -> &'static [FormatId] {
        &[MP4, MOV, WEBM, MKV]
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        ctx.limits
            .check_input(u64::try_from(blob.data.len()).unwrap_or(u64::MAX))?;
        ctx.check_cancelled()?;
        let format = report.format_id().or(blob.format);
        let movie = movie::open(ctx, &blob.data, format, Load::Header)?;
        if movie.gps {
            report.flag(flags::GPS_LOCATION);
        }
        let facts = movie::facts(&movie);
        report.set_details("video", data_json(&facts));
        ctx.progress(1, 1, "frame");
        Ok(())
    }
}

fn data_json(data: &Data) -> Json {
    match data {
        Data::Null => Json::Null,
        Data::Bool(v) => Json::Bool(*v),
        Data::Int(v) => Json::from(*v),
        Data::Float(v) => Json::from(*v),
        Data::String(v) => Json::String(v.clone()),
        Data::Array(v) => Json::Array(v.iter().map(data_json).collect()),
        Data::Object(v) => {
            let mut map = Map::new();
            for (k, val) in v {
                map.insert(k.clone(), data_json(val));
            }
            Json::Object(map)
        }
    }
}
