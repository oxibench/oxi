//! Numerical steps a forward pass would run before and after the network.
//!
//! None of this loads a weight file. The tests lock the arithmetic against
//! known values.

mod audio;
mod decode;
mod image;

pub use audio::{MelSpec, log_mel_spectrogram, mix_mono, resample_linear, slaney_weight};
pub use decode::{
    CharBox, Segment, WordBox, ctc_collapse, ctc_greedy, group_words, ocr_data, subtitle_text,
    to_srt, to_vtt, transcript_data,
};
pub use image::{normalize_nchw, resize_bilinear};
