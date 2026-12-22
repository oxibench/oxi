//! Numerical steps a forward pass would run before and after the network.
//!
//! None of this loads a weight file. The tests lock the arithmetic against
//! known values.

mod audio;
mod decode;
mod image;

pub use audio::slaney_weight;
#[cfg(test)]
pub use audio::{MelSpec, log_mel_spectrogram};
pub use decode::{Segment, WordBox, ocr_data, to_srt, to_vtt, transcript_data};
pub use image::{normalize_nchw, resize_bilinear};
