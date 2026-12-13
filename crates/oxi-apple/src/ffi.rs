//! Safe Rust wrappers around the macOS Objective-C bridge (`native/apple_bridge.m`).
//!
//! This is the only module in `oxi-apple` permitted to use `unsafe`. Every buffer
//! returned across the C ABI is copied into owned Rust memory and immediately
//! released with `oxi_apple_free`.

#![allow(unsafe_code)]

use oxi_core::{OxiError, Result};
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
    /// Horizontal and vertical resolution, when the file records one.
    pub dpi: Option<(f32, f32)>,
}

/// Outcome of document detection and perspective correction.
#[derive(Debug, Clone)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum Deskewed {
    /// A document quad was found and rectified into this RGBA8 bitmap.
    Rectified(DecodedRgba),
    /// No document rectangle was detected; the input should pass through unchanged.
    NoDocument,
}

/// Check that an RGBA8 buffer is non-empty and holds `width * height * 4` bytes.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn check_rgba(rgba: &[u8], width: u32, height: u32) -> Result<()> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| {
            OxiError::new(
                oxi_core::ErrorKind::Limit,
                "E-APPLE-SIZE",
                "image dimensions overflow",
            )
        })?;
    if rgba.len() < expected || width == 0 || height == 0 {
        return Err(OxiError::corrupt(
            "E-APPLE-RASTER",
            "RGBA raster buffer does not match dimensions",
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use oxi_core::ErrorKind;
    use std::ffi::{CStr, CString, c_char, c_void};

    const OXI_APPLE_OK: i32 = 0;
    const OXI_APPLE_ERR_CORRUPT: i32 = 1;
    const OXI_APPLE_ERR_LIMIT: i32 = 2;
    const OXI_APPLE_ERR_UNSUPPORTED: i32 = 3;
    const OXI_APPLE_ERR_PASSWORD: i32 = 5;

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
                OXI_APPLE_ERR_PASSWORD => {
                    OxiError::new(ErrorKind::Password, format!("{code_prefix}-PASSWORD"), msg)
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
        fn oxi_apple_deskew_rgba(
            rgba: *const u8,
            width: u32,
            height: u32,
            enhance: bool,
            max_pixels: u64,
        ) -> OxiAppleResult;
        fn oxi_apple_heic_decode(bytes: *const u8, len: usize, max_pixels: u64) -> OxiAppleResult;
        fn oxi_apple_heic_encode(
            rgba: *const u8,
            width: u32,
            height: u32,
            quality: f32,
            strip_metadata: bool,
            dpi_x: f32,
            dpi_y: f32,
        ) -> OxiAppleResult;
    }

    /// Copy a raster result out of the bridge, checking its length against its size.
    fn raster_of(res: &OwnedResult, code_prefix: &str) -> Result<DecodedRgba> {
        let rgba = res.bytes();
        let expected = (res.0.width as usize)
            .checked_mul(res.0.height as usize)
            .and_then(|n| n.checked_mul(4));
        if res.0.width == 0 || res.0.height == 0 || expected != Some(rgba.len()) {
            return Err(OxiError::new(
                ErrorKind::Internal,
                format!("{code_prefix}-FAILED"),
                "native bridge returned a raster of inconsistent size",
            ));
        }
        let dpi = (res.0.width_pt.is_finite()
            && res.0.height_pt.is_finite()
            && res.0.width_pt > 0.0
            && res.0.height_pt > 0.0)
            .then_some((res.0.width_pt, res.0.height_pt));
        Ok(DecodedRgba {
            rgba,
            width: res.0.width,
            height: res.0.height,
            dpi,
        })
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

    /// Apple Vision's Neural Engine / CoreML model loader can fail with
    /// `CRImageReaderError error 1` when concurrent requests cold-start on
    /// parallel worker threads (e.g. `oxi apple ocr *.png -j 8`). Serializing
    /// Vision requests prevents the race cleanly while keeping CoreGraphics PDF
    /// and ImageIO HEIC calls parallel.
    static VISION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn lock_vision() -> std::sync::MutexGuard<'static, ()> {
        VISION_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn ocr_rgba(
        rgba: &[u8],
        width: u32,
        height: u32,
        accurate: bool,
        language_correction: bool,
        languages: Option<&str>,
    ) -> Result<Vec<VisionTextBlock>> {
        check_rgba(rgba, width, height)?;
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
        // Vision fails now and then with `CRImageReaderError` when the Neural
        // Engine or GPU is busy (other work in the same process); the native
        // side already retries once on the CPU. Back off and try again.
        let mut attempt = 0u64;
        let res = loop {
            let guard = lock_vision();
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
            drop(guard);
            if res.0.status == OXI_APPLE_OK {
                break res;
            }
            let err = res.err("E-APPLE-OCR");
            attempt += 1;
            if attempt >= 4 || !err.message.contains("CRImageReaderError") {
                return Err(err);
            }
            std::thread::sleep(std::time::Duration::from_millis(150 * attempt));
        };
        serde_json::from_slice(&res.bytes()).map_err(|e| {
            OxiError::new(
                ErrorKind::Internal,
                "E-APPLE-OCR-JSON",
                format!("failed to parse OCR JSON: {e}"),
            )
        })
    }

    pub(crate) fn foreground_mask_rgba(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
        check_rgba(rgba, width, height)?;
        let _guard = lock_vision();
        let res =
            OwnedResult(unsafe { oxi_apple_foreground_mask_rgba(rgba.as_ptr(), width, height) });
        drop(_guard);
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
        check_rgba(rgba, width, height)?;
        let _guard = lock_vision();
        let res =
            OwnedResult(unsafe { oxi_apple_detect_barcodes_rgba(rgba.as_ptr(), width, height) });
        drop(_guard);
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
        raster_of(&res, "E-APPLE-HEIC")
    }

    pub(crate) fn deskew_rgba(
        rgba: &[u8],
        width: u32,
        height: u32,
        enhance: bool,
        max_pixels: u64,
    ) -> Result<Deskewed> {
        check_rgba(rgba, width, height)?;
        let _guard = lock_vision();
        let res = OwnedResult(unsafe {
            oxi_apple_deskew_rgba(rgba.as_ptr(), width, height, enhance, max_pixels)
        });
        drop(_guard);
        if res.0.status != OXI_APPLE_OK {
            return Err(res.err("E-APPLE-DESKEW"));
        }
        if res.0.page_count == 0 {
            return Ok(Deskewed::NoDocument);
        }
        raster_of(&res, "E-APPLE-DESKEW").map(Deskewed::Rectified)
    }

    pub(crate) fn heic_encode(
        rgba: &[u8],
        width: u32,
        height: u32,
        quality: f32,
        strip_metadata: bool,
        dpi: Option<(f32, f32)>,
    ) -> Result<Vec<u8>> {
        check_rgba(rgba, width, height)?;
        let (dpi_x, dpi_y) = dpi.unwrap_or((0.0, 0.0));
        let res = OwnedResult(unsafe {
            oxi_apple_heic_encode(
                rgba.as_ptr(),
                width,
                height,
                quality,
                strip_metadata,
                dpi_x,
                dpi_y,
            )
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
    pub(crate) fn deskew_rgba(_: &[u8], _: u32, _: u32, _: bool, _: u64) -> Result<Deskewed> {
        Err(unsupported())
    }
    pub(crate) fn heic_encode(
        _: &[u8],
        _: u32,
        _: u32,
        _: f32,
        _: bool,
        _: Option<(f32, f32)>,
    ) -> Result<Vec<u8>> {
        Err(unsupported())
    }
}

pub(crate) use native::*;

/// Fixture generators backed by Apple frameworks, for unit tests only.
#[cfg(all(test, target_os = "macos", debug_assertions))]
pub(crate) mod testsupport {
    use super::*;
    use std::ffi::{CString, c_char, c_void};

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

    unsafe extern "C" {
        fn oxi_apple_free(ptr: *mut c_void);
        fn oxi_apple_testsupport_qr_rgba(payload: *const c_char, scale: u32) -> OxiAppleResult;
        fn oxi_apple_testsupport_text_rgba(
            text: *const c_char,
            width: u32,
            height: u32,
            font_size: f32,
        ) -> OxiAppleResult;
        fn oxi_apple_testsupport_heic_oriented(
            rgba: *const u8,
            width: u32,
            height: u32,
            orientation: u32,
        ) -> OxiAppleResult;
    }

    fn take(res: OxiAppleResult) -> Result<(Vec<u8>, u32, u32)> {
        let bytes = if res.data.is_null() {
            Vec::new()
        } else {
            unsafe { std::slice::from_raw_parts(res.data, res.len) }.to_vec()
        };
        unsafe {
            oxi_apple_free(res.data.cast::<c_void>());
            oxi_apple_free(res.error.cast::<c_void>());
        }
        if res.status != 0 {
            return Err(OxiError::internal("test fixture generation failed"));
        }
        Ok((bytes, res.width, res.height))
    }

    /// A QR code for `payload` (CoreImage `CIQRCodeGenerator`) as opaque RGBA8.
    pub(crate) fn qr_rgba(payload: &str, scale: u32) -> Result<(Vec<u8>, u32, u32)> {
        let c = CString::new(payload).map_err(|_| OxiError::internal("NUL in payload"))?;
        take(unsafe { oxi_apple_testsupport_qr_rgba(c.as_ptr(), scale) })
    }

    /// One line of black Helvetica text on white, rendered by CoreText, as RGBA8.
    pub(crate) fn text_rgba(text: &str, width: u32, height: u32, size: f32) -> Result<Vec<u8>> {
        let c = CString::new(text).map_err(|_| OxiError::internal("NUL in text"))?;
        take(unsafe { oxi_apple_testsupport_text_rgba(c.as_ptr(), width, height, size) })
            .map(|t| t.0)
    }

    /// HEIC bytes for an RGBA8 image tagged with EXIF `orientation` (1..=8).
    pub(crate) fn heic_oriented(
        rgba: &[u8],
        width: u32,
        height: u32,
        orientation: u32,
    ) -> Result<Vec<u8>> {
        check_rgba(rgba, width, height)?;
        take(unsafe {
            oxi_apple_testsupport_heic_oriented(rgba.as_ptr(), width, height, orientation)
        })
        .map(|t| t.0)
    }
}
