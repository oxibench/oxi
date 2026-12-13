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

/* Decode HEIC/HEIF bytes using ImageIO into straight RGBA8 pixels. */
OxiAppleResult oxi_apple_heic_decode(
    const uint8_t *bytes,
    size_t len,
    uint64_t max_pixels
);

/* Encode straight RGBA8 pixels to HEIC using ImageIO (`public.heic`). */
OxiAppleResult oxi_apple_heic_encode(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    float quality,
    bool strip_metadata
);

#ifdef __cplusplus
}
#endif

#endif /* OXI_APPLE_BRIDGE_H */
