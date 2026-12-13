//! Native macOS Apple Vision & ImageIO tools for Oxibench.
//!
//! Provides local, zero-download, Apple Neural Engine and hardware-accelerated
//! capabilities on macOS:
//!
//! - `apple.ocr`: text recognition (`VNRecognizeTextRequest`) on images and PDFs.
//! - `apple.ocr-pdf`: turn scanned PDFs or images into searchable PDFs with an
//!   invisible selectable text layer positioned at Vision bounding boxes.
//! - `apple.ocr-doc`: OCR images or scanned PDFs into flowing `Doc` IR
//!   (auto-encodes to DOCX, Markdown, HTML, TXT, RTF, ODT, EPUB, or PDF).
//! - `apple.remove-bg`: Lift Subject foreground matting
//!   (`VNGenerateForegroundInstanceMaskRequest`, macOS 14+).
//! - `apple.barcode`: QR and barcode detection (`VNDetectBarcodesRequest`).
//! - `apple.decode.heic` / `apple.encode.heic`: native ImageIO HEIC codecs.
//!
//! On non-macOS targets, the crate compiles cleanly and every tool returns a
//! structured `E-APPLE-PLATFORM` error.

mod ffi;
mod tools;

use oxi_core::Registry;

/// Register all `apple.*` tools and native macOS HEIC codecs.
pub fn register(reg: &mut Registry) {
    tools::register(reg);
}
