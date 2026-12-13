//! Local models for OCR, matting, upscaling and speech to text.
//!
//! The shell downloads weights and passes their directory as `model_dir`.
//! This crate never opens a network connection. It reads only inside that
//! directory, refuses paths that climb out of it, and accepts a file only
//! when its size and SHA-256 match [`manifest`] (the same rows as `MODELS.md`).
//!
//! `ml.ocr`, `ml.remove-background`, `ml.upscale` and `ml.transcribe` check
//! the input and those files, then return `E-ML-NOT-IMPLEMENTED`. A forward
//! pass that has not been checked against the real weights is not shipped.
//! [`preprocess`] is the resampling, spectrogram, CTC and box code a pass
//! would use, and it is tested on synthetic tensors.

mod error;
mod manifest;
mod store;
mod tools;

pub mod preprocess;

pub use manifest::{Model, ModelFile, manifest};

use oxi_core::Registry;

/// Register `ml.models`, `ml.ocr`, `ml.remove-background`, `ml.upscale` and
/// `ml.transcribe`.
pub fn register(reg: &mut Registry) {
    tools::register(reg);
}
