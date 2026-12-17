//! Oxibench: Video family.
//!
//! Containers are MP4, MOV, WebM and Matroska. There is no video IR: tools
//! stream-copy container samples, exchange frames as `Ir(Raster)` and sound as
//! elementary audio. AV1 is encoded with rav1e. AV1, VP8, VP9 and H.264 decode
//! with pure-Rust decoders. HEVC decode, and H.264, HEVC and AAC encode, are
//! refused with `E-VIDEO-CODEC-UNSUPPORTED`.

#![forbid(unsafe_code)]

mod color;
mod crossmux;
mod decode;
mod ebml;
mod encode;
mod isobmff;
mod model;
mod movie;
mod ogg;
mod probe;
mod tools;
mod util;

use oxi_core::Registry;

/// Register this crate's tools and prober.
pub fn register(reg: &mut Registry) {
    reg.add(tools::Trim);
    reg.add(tools::Concat);
    reg.add(tools::ExtractAudio);
    reg.add(tools::Remux);
    reg.add(tools::ReplaceAudio);
    reg.add(tools::Strip);
    reg.add(tools::Metadata);
    reg.add(tools::ExtractFrames);
    reg.add(tools::Thumbnail);
    reg.add(tools::FromGif);
    reg.add(tools::FromFrames);
    reg.add(tools::ToGif);
    reg.add(tools::GifMp4);
    reg.add(tools::GifWebm);
    reg.add_prober(probe::VideoProber);
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests;

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests_live;
