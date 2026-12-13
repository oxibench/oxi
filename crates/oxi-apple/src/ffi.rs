//! Safe Rust wrappers around the macOS Objective-C bridge (`native/apple_bridge.m`).
//!
//! This is the only module in `oxi-apple` permitted to use `unsafe`. Every buffer
//! returned across the C ABI is copied into owned Rust memory and immediately
//! released with `oxi_apple_free`.

#![allow(unsafe_code)]

use oxi_core::{ErrorKind, OxiError, Result};
use serde::Deserialize;

/// One text observation returned by Apple Vision (`VNRecognizeTextRequest`).
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct VisionTextBlock {
    pub text: String,
    pub confidence: f64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// One barcode observation returned by Apple Vision (`VNDetectBarcodesRequest`).
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct VisionBarcode {
    pub symbology: String,
    pub payload: String,
    pub confidence: f64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// One rasterized PDF page returned by CoreGraphics.
#[derive(Debug, Clone)]
pub(crate) struct RenderedPdfPage {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub width_pt: f32,
    pub height_pt: f32,
}

/// Decoded RGBA8 bitmap.
#[derive(Debug, Clone)]
pub(crate) struct DecodedRgba {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::ffi::{CStr, CString, c_char, c_void};

    const OXI_APPLE_OK: i32 = 0;
    const OXI_APPLE_ERR_CORRUPT: i32 = 1;
    const OXI_APPLE_ERR_LIMIT: i32 = 2;
    const OXI_APPLE_ERR_UNSUPPORTED: i32 = 3;

    #[repr(C)]
    struct OxiAppleResult {
        status: i32,
        data: *mut u8,
        len: usize,
        width: u32,
        height: u32,
        width_pt: f32,
        height_pt: f32,
        page_count: u32,
        error: *mut c_char,
    }

    struct OwnedResult(OxiAppleResult);

    impl Drop for OwnedResult {
        fn drop(&mut self) {
            if !self.0.data.is_null() {
                unsafe { oxi_apple_free(self.0.data.cast::<c_void>()) };
                self.0.data = std::ptr::null_mut();
            }
            if !self.0.error.is_null() {
                unsafe { oxi_apple_free(self.0.error.cast::<c_void>()) };
                self.0.error = std::ptr::null_mut();
            }
        }
    }

    impl OwnedResult {
        fn err(&self, code_prefix: &str) -> OxiError {
            let msg = if self.0.error.is_null() {
                "Apple framework call failed".to_string()
            } else {
                unsafe { CStr::from_ptr(self.0.error) }
                    .to_string_lossy()
                    .into_owned()
            };
            match self.0.status {
                OXI_APPLE_ERR_CORRUPT => OxiError::corrupt(format!("{code_prefix}-CORRUPT"), msg),
                OXI_APPLE_ERR_LIMIT => {
                    OxiError::new(ErrorKind::Limit, format!("{code_prefix}-LIMIT"), msg)
                }
                OXI_APPLE_ERR_UNSUPPORTED => {
                    OxiError::unsupported(format!("{code_prefix}-UNSUPPORTED"), msg)
                }
                _ => OxiError::new(ErrorKind::Internal, format!("{code_prefix}-FAILED"), msg),
            }
        }

        fn bytes(&self) -> Vec<u8> {
            if self.0.data.is_null() || self.0.len == 0 {
                Vec::new()
            } else {
                unsafe { std::slice::from_raw_parts(self.0.data, self.0.len) }.to_vec()
            }
        }
    }

    unsafe extern "C" {
        fn oxi_apple_free(ptr: *mut c_void);
        fn oxi_apple_pdf_page_count(pdf_bytes: *const u8, pdf_len: usize) -> OxiAppleResult;
        fn oxi_apple_render_pdf_page(
            pdf_bytes: *const u8,
            pdf_len: usize,
            page_one_based: u32,
            dpi: f32,
            max_pixels: u64,
        ) -> OxiAppleResult;
        fn oxi_apple_ocr_rgba(
            rgba: *const u8,
            width: u32,
            height: u32,
            accurate: bool,
            language_correction: bool,
            languages_csv: *const c_char,
        ) -> OxiAppleResult;
        fn oxi_apple_foreground_mask_rgba(
            rgba: *const u8,
            width: u32,
            height: u32,
        ) -> OxiAppleResult;
        fn oxi_apple_detect_barcodes_rgba(
            rgba: *const u8,
            width: u32,
            height: u32,
        ) -> OxiAppleResult;
        fn oxi_apple_heic_decode(bytes: *const u8, len: usize, max_pixels: u64) -> OxiAppleResult;
        fn oxi_apple_heic_encode(
            rgba: *const u8,
            width: u32,
            height: u32,
            quality: f32,
            strip_metadata: bool,
        ) -> OxiAppleResult;
    }

    pub(crate) fn pdf_page_count(pdf_bytes: &[u8]) -> Result<u32> {
        let res =
            OwnedResult(unsafe { oxi_apple_pdf_page_count(pdf_bytes.as_ptr(), pdf_bytes.len()) });
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-PDF"));
        }
        Ok(res.0.page_count)
    }

    pub(crate) fn render_pdf_page(
        pdf_bytes: &[u8],
        page_one_based: u32,
        dpi: f32,
        max_pixels: u64,
    ) -> Result<RenderedPdfPage> {
        let res = OwnedResult(unsafe {
            oxi_apple_render_pdf_page(
                pdf_bytes.as_ptr(),
                pdf_bytes.len(),
                page_one_based,
                dpi,
                max_pixels,
            )
        });
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-PDF"));
        }
        Ok(RenderedPdfPage {
            rgba: res.bytes(),
            width: res.0.width,
            height: res.0.height,
            width_pt: res.0.width_pt,
            height_pt: res.0.height_pt,
        })
    }

    pub(crate) fn ocr_rgba(
        rgba: &[u8],
        width: u32,
        height: u32,
        accurate: bool,
        language_correction: bool,
        languages: Option<&str>,
    ) -> Result<Vec<VisionTextBlock>> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| OxiError::limit("E-APPLE-SIZE", "image dimensions overflow"))?;
        if rgba.len() < expected || width == 0 || height == 0 {
            return Err(OxiError::corrupt(
                "E-APPLE-RASTER",
                "RGBA raster buffer does not match dimensions",
            ));
        }
        let c_langs = match languages {
            Some(s) if !s.trim().is_empty() => {
                let clean = s.replace('\0', "");
                Some(CString::new(clean).map_err(|_| {
                    OxiError::usage("E-APPLE-LANG", "languages contains an interior NUL")
                })?)
            }
            _ => None,
        };
        let lang_ptr = c_langs.as_ref().map_or(std::ptr::null(), |c| c.as_ptr());
        let res = OwnedResult(unsafe {
            oxi_apple_ocr_rgba(
                rgba.as_ptr(),
                width,
                height,
                accurate,
                language_correction,
                lang_ptr,
            )
        });
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-OCR"));
        }
        serde_json::from_slice(&res.bytes()).map_err(|e| {
            OxiError::new(
                ErrorKind::Internal,
                "E-APPLE-OCR-JSON",
                format!("failed to parse OCR JSON: {e}"),
            )
        })
    }

    pub(crate) fn foreground_mask_rgba(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| OxiError::limit("E-APPLE-SIZE", "image dimensions overflow"))?;
        if rgba.len() < expected || width == 0 || height == 0 {
            return Err(OxiError::corrupt(
                "E-APPLE-RASTER",
                "RGBA raster buffer does not match dimensions",
            ));
        }
        let res =
            OwnedResult(unsafe { oxi_apple_foreground_mask_rgba(rgba.as_ptr(), width, height) });
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-MATTE"));
        }
        Ok(res.bytes())
    }

    pub(crate) fn detect_barcodes_rgba(
        rgba: &[u8],
        width: u32,
        height: u32,
    ) -> Result<Vec<VisionBarcode>> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| OxiError::limit("E-APPLE-SIZE", "image dimensions overflow"))?;
        if rgba.len() < expected || width == 0 || height == 0 {
            return Err(OxiError::corrupt(
                "E-APPLE-RASTER",
                "RGBA raster buffer does not match dimensions",
            ));
        }
        let res =
            OwnedResult(unsafe { oxi_apple_detect_barcodes_rgba(rgba.as_ptr(), width, height) });
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-BARCODE"));
        }
        serde_json::from_slice(&res.bytes()).map_err(|e| {
            OxiError::new(
                ErrorKind::Internal,
                "E-APPLE-BARCODE-JSON",
                format!("failed to parse barcode JSON: {e}"),
            )
        })
    }

    pub(crate) fn heic_decode(bytes: &[u8], max_pixels: u64) -> Result<DecodedRgba> {
        let res =
            OwnedResult(unsafe { oxi_apple_heic_decode(bytes.as_ptr(), bytes.len(), max_pixels) });
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-HEIC"));
        }
        Ok(DecodedRgba {
            rgba: res.bytes(),
            width: res.0.width,
            height: res.0.height,
        })
    }

    pub(crate) fn heic_encode(
        rgba: &[u8],
        width: u32,
        height: u32,
        quality: f32,
        strip_metadata: bool,
    ) -> Result<Vec<u8>> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| OxiError::limit("E-APPLE-SIZE", "image dimensions overflow"))?;
        if rgba.len() < expected || width == 0 || height == 0 {
            return Err(OxiError::corrupt(
                "E-APPLE-RASTER",
                "RGBA raster buffer does not match dimensions",
            ));
        }
        let res = OwnedResult(unsafe {
            oxi_apple_heic_encode(rgba.as_ptr(), width, height, quality, strip_metadata)
        });
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-HEIC"));
        }
        Ok(res.bytes())
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use super::*;

    fn unsupported() -> OxiError {
        OxiError::unsupported(
            "E-APPLE-PLATFORM",
            "oxi-apple native Vision and ImageIO tools require macOS",
        )
        .with_hint("run on macOS, or use cross-platform oxi tools on Linux/Windows")
    }

    pub(crate) fn pdf_page_count(_: &[u8]) -> Result<u32> {
        Err(unsupported())
    }
    pub(crate) fn render_pdf_page(_: &[u8], _: u32, _: f32, _: u64) -> Result<RenderedPdfPage> {
        Err(unsupported())
    }
    pub(crate) fn ocr_rgba(
        _: &[u8],
        _: u32,
        _: u32,
        _: bool,
        _: bool,
        _: Option<&str>,
    ) -> Result<Vec<VisionTextBlock>> {
        Err(unsupported())
    }
    pub(crate) fn foreground_mask_rgba(_: &[u8], _: u32, _: u32) -> Result<Vec<u8>> {
        Err(unsupported())
    }
    pub(crate) fn detect_barcodes_rgba(_: &[u8], _: u32, _: u32) -> Result<Vec<VisionBarcode>> {
        Err(unsupported())
    }
    pub(crate) fn heic_decode(_: &[u8], _: u64) -> Result<DecodedRgba> {
        Err(unsupported())
    }
    pub(crate) fn heic_encode(_: &[u8], _: u32, _: u32, _: f32, _: bool) -> Result<Vec<u8>> {
        Err(unsupported())
    }
}

pub(crate) use native::*;
