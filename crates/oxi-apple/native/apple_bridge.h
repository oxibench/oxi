#ifndef OXI_APPLE_BRIDGE_H
#define OXI_APPLE_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Status codes returned by the macOS native bridge. */
enum {
    OXI_APPLE_OK = 0,
    OXI_APPLE_ERR_CORRUPT = 1,
    OXI_APPLE_ERR_LIMIT = 2,
    OXI_APPLE_ERR_UNSUPPORTED = 3,
    OXI_APPLE_ERR_RUNTIME = 4,
    OXI_APPLE_ERR_PASSWORD = 5,
};

typedef struct {
    int32_t status;
    uint8_t *data;
    size_t len;
    uint32_t width;
    uint32_t height;
    float width_pt;
    float height_pt;
    uint32_t page_count;
    char *error;
} OxiAppleResult;

/* Free any heap buffer or error string allocated by the bridge. */
void oxi_apple_free(void *ptr);

/* Count pages in an in-memory PDF document using CoreGraphics. */
OxiAppleResult oxi_apple_pdf_page_count(const uint8_t *pdf_bytes, size_t pdf_len);

/* Render a 1-based PDF page at `dpi` into straight RGBA8 pixels. */
OxiAppleResult oxi_apple_render_pdf_page(
    const uint8_t *pdf_bytes,
    size_t pdf_len,
    uint32_t page_one_based,
    float dpi,
    uint64_t max_pixels
);

/* Run VNRecognizeTextRequest on straight RGBA8 pixels.
 * Returns UTF-8 JSON array in result.data:
 *   [{"text":"...","confidence":0.99,"x":0.1,"y":0.2,"w":0.5,"h":0.05}, ...]
 * Coordinates are normalized [0, 1] with top-left origin.
 */
OxiAppleResult oxi_apple_ocr_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    bool accurate,
    bool language_correction,
    const char *languages_csv
);

/* Run VNGenerateForegroundInstanceMaskRequest (macOS 14+) on straight RGBA8
 * pixels, returning an 8-bit grayscale foreground matte (width * height bytes)
 * in result.data.
 */
OxiAppleResult oxi_apple_foreground_mask_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height
);

/* Run VNDetectBarcodesRequest on straight RGBA8 pixels.
 * Returns UTF-8 JSON array in result.data:
 *   [{"symbology":"...","payload":"...","confidence":1.0,"x":...,"y":...,"w":...,"h":...}]
 */
OxiAppleResult oxi_apple_detect_barcodes_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height
);

/* Detect the largest document quadrilateral with VNDetectDocumentSegmentationRequest
 * (macOS 12+, falling back to VNDetectRectanglesRequest) and rectify it with
 * CoreImage CIPerspectiveCorrection. Optional gentle contrast/white-point cleanup.
 *
 * On success with a detected document: result.page_count = 1 and result.data holds
 * straight RGBA8 pixels (result.width * result.height * 4 bytes).
 * When no document is found: status OK, result.page_count = 0, result.data = NULL.
 * The output size is checked against `max_pixels` (0 = unlimited) before rendering.
 */
OxiAppleResult oxi_apple_deskew_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    bool enhance,
    uint64_t max_pixels
);

/* Decode HEIC/HEIF bytes using ImageIO into straight sRGB RGBA8 pixels, applying
 * the EXIF/HEIF orientation (1..8) so the result is upright. Header dimensions are
 * checked against `max_pixels` before decoding. result.width_pt / result.height_pt
 * carry the horizontal / vertical DPI (0 when the file records none).
 */
OxiAppleResult oxi_apple_heic_decode(
    const uint8_t *bytes,
    size_t len,
    uint64_t max_pixels
);

/* Encode straight RGBA8 pixels to HEIC using ImageIO (`public.heic`).
 * `dpi_x` / `dpi_y` (0 = unknown) are written unless `strip_metadata` is set;
 * with `strip_metadata` no EXIF, GPS, TIFF or DPI properties are written.
 */
OxiAppleResult oxi_apple_heic_encode(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    float quality,
    bool strip_metadata,
    float dpi_x,
    float dpi_y
);

#ifdef OXI_APPLE_TESTSUPPORT
/* ---- Test support (used only by the crate's unit tests) ---- */

/* Render `payload` as a QR code (CIQRCodeGenerator, correction level M), scaled by
 * `scale` pixels per module with a 4-module white quiet zone. Opaque RGBA8. */
OxiAppleResult oxi_apple_testsupport_qr_rgba(const char *payload, uint32_t scale);

/* Render one line of black `text` on white with CoreText (Helvetica, `font_size`). */
OxiAppleResult oxi_apple_testsupport_text_rgba(
    const char *text,
    uint32_t width,
    uint32_t height,
    float font_size
);

/* Encode RGBA8 to HEIC tagging it with EXIF orientation `orientation` (1..8). */
OxiAppleResult oxi_apple_testsupport_heic_oriented(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    uint32_t orientation
);
#endif /* OXI_APPLE_TESTSUPPORT */

#ifdef __cplusplus
}
#endif

#endif /* OXI_APPLE_BRIDGE_H */
