//! Local models for OCR, matting, upscaling and speech to text.
//!
//! The shell downloads weights and passes their directory as `model_dir`.
//! This crate never opens a network connection. It reads only inside that
//! directory, refuses paths that climb out of it, and accepts a file only
//! when its size and SHA-256 match [`manifest`] (the same rows as `MODELS.md`).
//!
//! A host without a file system (WebAssembly) instead hands model bytes to
//! [`install_model`] under the same relative names; a tool run without
//! `model_dir` reads them from that in-memory store, with the same checks.
//!
//! Inference runs through `rten`, a pure-Rust ONNX and `.rten` runtime, on
//! every platform. `ml.remove-background` runs the hash-checked
//! `matting/u2netp.onnx` (or a user-supplied matte model). `ml.ocr` runs
//! ONNX / `.rten` detection and recognition models (the `ocrs` architecture)
//! through `ocrs`. `ml.upscale` runs Real-ESRGAN ONNX exports
//! (`realesr-general-x4v3` or `realesrgan-x4plus`, or a user-supplied model)
//! tile by tile. `ml.transcribe` runs Whisper ONNX exports. `ml.separate`
//! splits music into parts with Open-Unmix. User-supplied
//! files are jailed inside `model_dir` like manifest files, but have no
//! manifest hash.
//! [`preprocess`] is the image resampling, mel filter and caption code.

mod error;
mod infer;
mod manifest;
#[cfg(test)]
mod onnx_fixture;
mod separate;
mod store;
mod tools;
mod upscale;
mod whisper;

pub mod preprocess;

pub use manifest::{Model, ModelFile, manifest};
pub use store::{InstalledModel, install_model, installed_models, remove_model};

use oxi_core::Registry;

/// Register `ml.models`, `ml.ocr`, `ml.remove-background`, `ml.upscale`,
/// `ml.transcribe` and `ml.separate`.
pub fn register(reg: &mut Registry) {
    tools::register(reg);
}
