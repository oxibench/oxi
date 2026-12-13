//! Local models for OCR, matting, upscaling and speech to text.
//!
//! The shell downloads weights and passes their directory as `model_dir`.
//! This crate never opens a network connection. It reads only inside that
//! directory, refuses paths that climb out of it, and accepts a file only
//! when its size and SHA-256 match [`manifest`] (the same rows as `MODELS.md`).
//!
//! `ml.remove-background` runs the hash-checked `matting/u2netp.onnx` (or a
//! user-supplied ONNX / `.rten` matte model) through `rten`, a pure-Rust
//! runtime, on every platform. `ml.ocr` runs user-supplied ONNX / `.rten`
//! detection and recognition models (the `ocrs` architecture) through `ocrs`
//! and `rten`. User-supplied files are jailed inside `model_dir` like manifest
//! files, but have no manifest hash. `ml.upscale` and `ml.transcribe` verify
//! their PyTorch checkpoints and return `E-ML-NOT-IMPLEMENTED`: this crate
//! does not unpickle `.pth` / `.pt` files.
//! [`preprocess`] is the resampling, spectrogram, CTC and box code.

mod error;
mod infer;
mod manifest;
#[cfg(test)]
mod onnx_fixture;
mod store;
mod tools;
mod whisper;

pub mod preprocess;

pub use manifest::{Model, ModelFile, manifest};

use oxi_core::Registry;

/// Register `ml.models`, `ml.ocr`, `ml.remove-background`, `ml.upscale` and
/// `ml.transcribe`.
pub fn register(reg: &mut Registry) {
    tools::register(reg);
}
