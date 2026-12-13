//! GIF to a still format (`image.convert.gif-<format>`): only the first frame
//! is decoded.
//!
//! JPEG, BMP, ICO, QOI and AVIF hold one frame, so converting an animated GIF
//! to them keeps only the first. Going through `image.decode.gif` would decode
//! every frame first, and a long screen recording then fails the pixel limit
//! (which counts every frame) although all but one frame are thrown away.
//! These direct planner edges are cheaper than decode plus encode, so the
//! planner takes them for still targets. Animated targets (PNG as APNG, WebP,
//! GIF, TIFF pages) still decode every frame, under the full limit.

use crate::decode::decode_gif_first_frame;
use crate::encode::{self, EncodeTool};
use oxi_core::format::GIF;
use oxi_core::{
    Blob, Cost, Ctx, Kind, OptionSchema, Options, ProbeReport, Result, Role, Signature, Tool, Value,
};

/// `image.convert.gif-<format>` for one still target.
#[derive(Clone, Copy)]
pub(crate) struct GifToStill {
    pub id: &'static str,
    pub summary: &'static str,
    pub encoder: EncodeTool,
}

/// The still targets that have an encoder in this build.
pub(crate) const GIF_TO_STILL: &[GifToStill] = &[
    GifToStill {
        id: "image.convert.gif-jpeg",
        summary: "Convert the first frame of a GIF to JPEG without decoding the other frames",
        encoder: encode::JPEG_ENCODER,
    },
    GifToStill {
        id: "image.convert.gif-bmp",
        summary: "Convert the first frame of a GIF to BMP without decoding the other frames",
        encoder: encode::BMP_ENCODER,
    },
    GifToStill {
        id: "image.convert.gif-ico",
        summary: "Convert the first frame of a GIF to an ICO icon without decoding the other frames",
        encoder: encode::ICO_ENCODER,
    },
    GifToStill {
        id: "image.convert.gif-qoi",
        summary: "Convert the first frame of a GIF to QOI without decoding the other frames",
        encoder: encode::QOI_ENCODER,
    },
    #[cfg(feature = "avif")]
    GifToStill {
        id: "image.convert.gif-avif",
        summary: "Convert the first frame of a GIF to AVIF without decoding the other frames",
        encoder: encode::AVIF_ENCODER,
    },
];

impl Tool for GifToStill {
    fn id(&self) -> &'static str {
        self.id
    }
    fn summary(&self) -> &'static str {
        self.summary
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Format(GIF),
            Kind::Format(self.encoder.format),
            Role::Convert,
        )
    }
    fn options(&self) -> &'static OptionSchema {
        self.encoder.options()
    }
    fn estimate(&self, probe: Option<&ProbeReport>) -> Cost {
        // Cheaper than `image.decode.gif` plus the encoder (10 + 10 plus a hop),
        // so the planner prefers it; lossy when the encoder is, and when the
        // probe shows an animation whose later frames are dropped.
        let animated = probe
            .and_then(|p| p.details.get("image"))
            .and_then(|d| d.get("frames"))
            .and_then(serde_json::Value::as_u64)
            .is_some_and(|n| n > 1);
        Cost {
            lossy: self.encoder.estimate(probe).lossy || animated,
            time: 15,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let blob = crate::single(inputs)?.into_blob()?;
        let (raster, frames) = decode_gif_first_frame(ctx, &blob.data)?;
        if frames > 1 {
            ctx.warn(
                "W-IMAGE-FRAMES-DROPPED",
                format!(
                    "{} holds one frame; only the first of the GIF's {frames} frames was decoded",
                    self.encoder.format.as_str().to_uppercase()
                ),
            );
        }
        let bytes = self.encoder.encode_raster(ctx, &raster, opts)?;
        Ok(vec![Blob::new(bytes, self.encoder.format).into()])
    }
}
