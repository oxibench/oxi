#import "apple_bridge.h"

#import <CoreFoundation/CoreFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreImage/CoreImage.h>
#import <CoreText/CoreText.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>

#include <limits.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

static char *dup_cstring(NSString *str) {
    if (!str) {
        return NULL;
    }
    const char *utf8 = [str UTF8String];
    if (!utf8) {
        return NULL;
    }
    size_t len = strlen(utf8);
    char *copy = (char *)malloc(len + 1);
    if (!copy) {
        return NULL;
    }
    memcpy(copy, utf8, len + 1);
    return copy;
}

static OxiAppleResult make_error(int32_t status, NSString *message) {
    OxiAppleResult r;
    memset(&r, 0, sizeof(r));
    r.status = status;
    r.error = dup_cstring(message ? message : @"Apple framework call failed");
    return r;
}

static OxiAppleResult make_ok_bytes(const void *src, size_t len) {
    OxiAppleResult r;
    memset(&r, 0, sizeof(r));
    r.status = OXI_APPLE_OK;
    if (len > 0) {
        uint8_t *buf = (uint8_t *)malloc(len);
        if (!buf) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory allocating bridge buffer");
        }
        memcpy(buf, src, len);
        r.data = buf;
        r.len = len;
    }
    return r;
}

static OxiAppleResult make_ok_json(id obj) {
    NSError *err = nil;
    NSData *json = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
    if (!json || err) {
        return make_error(OXI_APPLE_ERR_RUNTIME, err ? err.localizedDescription : @"JSON serialization failed");
    }
    return make_ok_bytes(json.bytes, json.length);
}

static void unpremultiply_rgba(uint8_t *rgba, size_t pixel_count) {
    for (size_t i = 0; i < pixel_count; i++) {
        uint8_t *p = rgba + i * 4;
        uint8_t a = p[3];
        if (a > 0 && a < 255) {
            uint32_t r = ((uint32_t)p[0] * 255u + (a / 2u)) / a;
            uint32_t g = ((uint32_t)p[1] * 255u + (a / 2u)) / a;
            uint32_t b = ((uint32_t)p[2] * 255u + (a / 2u)) / a;
            p[0] = (uint8_t)(r > 255u ? 255u : r);
            p[1] = (uint8_t)(g > 255u ? 255u : g);
            p[2] = (uint8_t)(b > 255u ? 255u : b);
        }
    }
}

/* Create a CGImageRef (sRGB, straight RGBA8) copying `rgba`. Caller releases. */
static CGImageRef create_cgimage_from_rgba(const uint8_t *rgba, uint32_t width, uint32_t height) {
    if (!rgba || width == 0 || height == 0) {
        return NULL;
    }
    size_t row_bytes = (size_t)width * 4u;
    size_t total = row_bytes * (size_t)height;
    NSData *copy = [NSData dataWithBytes:rgba length:total];
    if (!copy) {
        return NULL;
    }
    CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)copy);
    if (!provider) {
        return NULL;
    }
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!cs) {
        cs = CGColorSpaceCreateDeviceRGB();
    }
    CGBitmapInfo info = (CGBitmapInfo)kCGImageAlphaLast | kCGBitmapByteOrder32Big;
    CGImageRef image = CGImageCreate(
        width,
        height,
        8,
        32,
        row_bytes,
        cs,
        info,
        provider,
        NULL,
        false,
        kCGRenderingIntentDefault
    );
    CGColorSpaceRelease(cs);
    CGDataProviderRelease(provider);
    return image;
}

static CGPDFDocumentRef open_pdf_from_bytes(const uint8_t *pdf_bytes, size_t pdf_len) {
    if (!pdf_bytes || pdf_len == 0) {
        return NULL;
    }
    CFDataRef data = CFDataCreateWithBytesNoCopy(
        kCFAllocatorDefault,
        pdf_bytes,
        (CFIndex)pdf_len,
        kCFAllocatorNull
    );
    if (!data) {
        return NULL;
    }
    CGDataProviderRef provider = CGDataProviderCreateWithCFData(data);
    CFRelease(data);
    if (!provider) {
        return NULL;
    }
    CGPDFDocumentRef doc = CGPDFDocumentCreateWithProvider(provider);
    CGDataProviderRelease(provider);
    return doc;
}

void oxi_apple_free(void *ptr) {
    free(ptr);
}

OxiAppleResult oxi_apple_pdf_page_count(const uint8_t *pdf_bytes, size_t pdf_len) {
    @autoreleasepool {
        @try {
            CGPDFDocumentRef doc = open_pdf_from_bytes(pdf_bytes, pdf_len);
            if (!doc) {
                return make_error(OXI_APPLE_ERR_CORRUPT, @"CoreGraphics could not parse PDF document");
            }
            if (CGPDFDocumentIsEncrypted(doc) && !CGPDFDocumentIsUnlocked(doc)) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_PASSWORD, @"PDF document is encrypted and locked");
            }
            size_t count = CGPDFDocumentGetNumberOfPages(doc);
            CGPDFDocumentRelease(doc);
            OxiAppleResult r;
            memset(&r, 0, sizeof(r));
            r.status = OXI_APPLE_OK;
            r.page_count = (uint32_t)count;
            return r;
        } @catch (NSException *ex) {
            return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
        }
    }
}

OxiAppleResult oxi_apple_render_pdf_page(
    const uint8_t *pdf_bytes,
    size_t pdf_len,
    uint32_t page_one_based,
    float dpi,
    uint64_t max_pixels
) {
    @autoreleasepool {
        @try {
            if (page_one_based == 0) {
                return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF page index must be >= 1");
            }
            if (!isfinite(dpi) || dpi <= 0.0f) {
                return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF render DPI must be finite and positive");
            }
            CGPDFDocumentRef doc = open_pdf_from_bytes(pdf_bytes, pdf_len);
            if (!doc) {
                return make_error(OXI_APPLE_ERR_CORRUPT, @"CoreGraphics could not parse PDF document");
            }
            if (CGPDFDocumentIsEncrypted(doc) && !CGPDFDocumentIsUnlocked(doc)) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_PASSWORD, @"PDF document is encrypted and locked");
            }
            size_t page_count = CGPDFDocumentGetNumberOfPages(doc);
            if (page_one_based > page_count) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF page index out of range");
            }
            CGPDFPageRef page = CGPDFDocumentGetPage(doc, page_one_based);
            if (!page) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_CORRUPT, @"CoreGraphics could not load PDF page");
            }

            CGRect box = CGPDFPageGetBoxRect(page, kCGPDFMediaBox);
            int rot = CGPDFPageGetRotationAngle(page) % 360;
            if (rot < 0) rot += 360;
            double w_pt = (rot == 90 || rot == 270) ? (double)box.size.height : (double)box.size.width;
            double h_pt = (rot == 90 || rot == 270) ? (double)box.size.width : (double)box.size.height;
            if (!isfinite(w_pt) || !isfinite(h_pt) || w_pt <= 0.0 || h_pt <= 0.0) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF page has invalid dimensions");
            }

            double scale = (double)dpi / 72.0;
            double dw = fmax(1.0, round(w_pt * scale));
            double dh = fmax(1.0, round(h_pt * scale));
            if (!isfinite(dw) || !isfinite(dh) || dw > 65535.0 || dh > 65535.0) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_LIMIT, @"rendered PDF page dimensions exceed 65535 px");
            }
            uint32_t width = (uint32_t)dw;
            uint32_t height = (uint32_t)dh;
            uint64_t pixels = (uint64_t)width * (uint64_t)height;
            if (max_pixels == 0 || pixels > max_pixels) {
                CGPDFDocumentRelease(doc);
                return make_error(
                    OXI_APPLE_ERR_LIMIT,
                    [NSString stringWithFormat:@"rendered PDF page (%ux%u = %llu pixels) exceeds limit %llu",
                        width, height, (unsigned long long)pixels, (unsigned long long)max_pixels]
                );
            }

            size_t px_sz = 0;
            size_t total = 0;
            if (__builtin_mul_overflow((size_t)width, (size_t)height, &px_sz) ||
                __builtin_mul_overflow(px_sz, (size_t)4u, &total)) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_LIMIT, @"rendered PDF raster byte size overflows");
            }
            uint8_t *buf = (uint8_t *)calloc(1, total);
            if (!buf) {
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory allocating PDF raster");
            }

            CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
            if (!cs) {
                cs = CGColorSpaceCreateDeviceRGB();
            }
            CGContextRef ctx = CGBitmapContextCreate(
                buf,
                width,
                height,
                8,
                (size_t)width * 4u,
                cs,
                (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
            );
            CGColorSpaceRelease(cs);
            if (!ctx) {
                free(buf);
                CGPDFDocumentRelease(doc);
                return make_error(OXI_APPLE_ERR_RUNTIME, @"failed to create CoreGraphics bitmap context");
            }

            CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
            CGContextFillRect(ctx, CGRectMake(0, 0, width, height));
            /* Build the CTM explicitly: CGPDFPageGetDrawingTransform never scales
             * up above 1.0 (72 DPI), which shrinks high-DPI renders inside white margins. */
            CGContextScaleCTM(ctx, (CGFloat)scale, (CGFloat)scale);
            if (rot == 90) {
                CGContextTranslateCTM(ctx, 0.0, (CGFloat)h_pt);
                CGContextRotateCTM(ctx, (CGFloat)(-M_PI_2));
            } else if (rot == 180) {
                CGContextTranslateCTM(ctx, (CGFloat)w_pt, (CGFloat)h_pt);
                CGContextRotateCTM(ctx, (CGFloat)M_PI);
            } else if (rot == 270) {
                CGContextTranslateCTM(ctx, (CGFloat)w_pt, 0.0);
                CGContextRotateCTM(ctx, (CGFloat)M_PI_2);
            }
            CGContextTranslateCTM(ctx, -box.origin.x, -box.origin.y);
            CGContextClipToRect(ctx, box);
            CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
            CGContextDrawPDFPage(ctx, page);
            CGContextRelease(ctx);
            CGPDFDocumentRelease(doc);

            unpremultiply_rgba(buf, px_sz);

            OxiAppleResult r;
            memset(&r, 0, sizeof(r));
            r.status = OXI_APPLE_OK;
            r.data = buf;
            r.len = total;
            r.width = width;
            r.height = height;
            r.width_pt = (float)w_pt;
            r.height_pt = (float)h_pt;
            r.page_count = (uint32_t)page_count;
            return r;
        } @catch (NSException *ex) {
            return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
        }
    }
}

static OxiAppleResult oxi_apple_ocr_rgba_impl(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    bool accurate,
    bool language_correction,
    const char *languages_csv
) {
    @autoreleasepool {
        CGImageRef image = create_cgimage_from_rgba(rgba, width, height);
        if (!image) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"failed to construct CGImage from raster pixels");
        }

        VNRecognizeTextRequest *req = [[VNRecognizeTextRequest alloc] init];
        req.recognitionLevel = accurate
            ? VNRequestTextRecognitionLevelAccurate
            : VNRequestTextRecognitionLevelFast;
        req.usesLanguageCorrection = language_correction ? YES : NO;

        BOOL used_explicit_langs = NO;
        if (languages_csv && languages_csv[0] != '\0') {
            NSString *raw = [NSString stringWithUTF8String:languages_csv];
            NSMutableArray<NSString *> *langs = [NSMutableArray array];
            for (NSString *part in [raw componentsSeparatedByString:@","]) {
                NSString *trimmed = [part stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                if (trimmed.length > 0) {
                    [langs addObject:trimmed];
                }
            }
            if (langs.count > 0) {
                req.recognitionLanguages = langs;
                used_explicit_langs = YES;
            }
        }
        if (!used_explicit_langs) {
            if (@available(macOS 13.0, *)) {
                req.automaticallyDetectsLanguage = YES;
            }
        }

        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        NSError *err = nil;
        BOOL ok = [handler performRequests:@[req] error:&err];
        if (!ok || err) {
            /* Apple Vision occasionally fails with transient ANE/Metal contention
             * (e.g. TextRecognition.CRImageReaderError error 1). Retry once on CPU. */
            VNRecognizeTextRequest *cpu_req = [[VNRecognizeTextRequest alloc] init];
            cpu_req.recognitionLevel = req.recognitionLevel;
            cpu_req.usesLanguageCorrection = req.usesLanguageCorrection;
            if (used_explicit_langs) {
                cpu_req.recognitionLanguages = req.recognitionLanguages;
            } else if (@available(macOS 13.0, *)) {
                cpu_req.automaticallyDetectsLanguage = YES;
            }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            cpu_req.usesCPUOnly = YES;
#pragma clang diagnostic pop
            VNImageRequestHandler *cpu_handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
            NSError *cpu_err = nil;
            BOOL cpu_ok = [cpu_handler performRequests:@[cpu_req] error:&cpu_err];
            if (cpu_ok && !cpu_err) {
                req = cpu_req;
                ok = YES;
                err = nil;
            } else if (!err && cpu_err) {
                err = cpu_err;
            }
        }
        CGImageRelease(image);
        if (!ok || err) {
            return make_error(OXI_APPLE_ERR_RUNTIME, err ? err.localizedDescription : @"VNRecognizeTextRequest failed");
        }

        NSMutableArray<NSDictionary *> *items = [NSMutableArray array];
        for (VNRecognizedTextObservation *obs in req.results) {
            VNRecognizedText *top = [[obs topCandidates:1] firstObject];
            if (!top || top.string.length == 0) {
                continue;
            }
            CGRect bb = obs.boundingBox;
            /* Vision coordinates are bottom-left origin; flip Y to top-left origin. */
            double x = bb.origin.x;
            double y = 1.0 - (bb.origin.y + bb.size.height);
            double w = bb.size.width;
            double h = bb.size.height;
            [items addObject:@{
                @"text": top.string,
                @"confidence": @((double)top.confidence),
                @"x": @(fmax(0.0, fmin(1.0, x))),
                @"y": @(fmax(0.0, fmin(1.0, y))),
                @"w": @(fmax(0.0, fmin(1.0, w))),
                @"h": @(fmax(0.0, fmin(1.0, h))),
            }];
        }

        /* Sort top-to-bottom (grouping lines within 1.5% height), then left-to-right. */
        [items sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
            double ya = [a[@"y"] doubleValue];
            double yb = [b[@"y"] doubleValue];
            if (fabs(ya - yb) > 0.015) {
                return ya < yb ? NSOrderedAscending : NSOrderedDescending;
            }
            double xa = [a[@"x"] doubleValue];
            double xb = [b[@"x"] doubleValue];
            if (xa < xb) return NSOrderedAscending;
            if (xa > xb) return NSOrderedDescending;
            return NSOrderedSame;
        }];

        return make_ok_json(items);
    }
}

OxiAppleResult oxi_apple_ocr_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    bool accurate,
    bool language_correction,
    const char *languages_csv
) {
    @try {
        return oxi_apple_ocr_rgba_impl(rgba, width, height, accurate, language_correction, languages_csv);
    } @catch (NSException *ex) {
        return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
    }
}

static OxiAppleResult oxi_apple_foreground_mask_rgba_impl(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height
) {
    @autoreleasepool {
        if (@available(macOS 14.0, *)) {
            CGImageRef image = create_cgimage_from_rgba(rgba, width, height);
            if (!image) {
                return make_error(OXI_APPLE_ERR_CORRUPT, @"failed to construct CGImage from raster pixels");
            }
            VNGenerateForegroundInstanceMaskRequest *req = [[VNGenerateForegroundInstanceMaskRequest alloc] init];
            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
            NSError *err = nil;
            BOOL ok = [handler performRequests:@[req] error:&err];
            CGImageRelease(image);
            if (!ok || err) {
                return make_error(
                    OXI_APPLE_ERR_RUNTIME,
                    err ? err.localizedDescription : @"VNGenerateForegroundInstanceMaskRequest failed"
                );
            }

            size_t out_len = (size_t)width * (size_t)height;
            uint8_t *mask_out = (uint8_t *)calloc(1, out_len);
            if (!mask_out) {
                return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory allocating foreground mask");
            }

            VNInstanceMaskObservation *obs = [req.results firstObject];
            if (!obs || obs.allInstances.count == 0) {
                OxiAppleResult r;
                memset(&r, 0, sizeof(r));
                r.status = OXI_APPLE_OK;
                r.data = mask_out;
                r.len = out_len;
                r.width = width;
                r.height = height;
                return r;
            }

            CVPixelBufferRef pb = [obs generateScaledMaskForImageForInstances:obs.allInstances
                                                           fromRequestHandler:handler
                                                                        error:&err];
            if (!pb || err) {
                if (pb) CVPixelBufferRelease(pb);
                free(mask_out);
                return make_error(
                    OXI_APPLE_ERR_RUNTIME,
                    err ? err.localizedDescription : @"failed to generate scaled foreground mask"
                );
            }

            CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
            size_t mw = CVPixelBufferGetWidth(pb);
            size_t mh = CVPixelBufferGetHeight(pb);
            size_t bpr = CVPixelBufferGetBytesPerRow(pb);
            OSType pixfmt = CVPixelBufferGetPixelFormatType(pb);
            const uint8_t *base = (const uint8_t *)CVPixelBufferGetBaseAddress(pb);

            if (!base || mw == 0 || mh == 0) {
                CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
                CVPixelBufferRelease(pb);
                free(mask_out);
                return make_error(OXI_APPLE_ERR_RUNTIME, @"foreground mask pixel buffer was empty");
            }
            if (pixfmt != kCVPixelFormatType_OneComponent32Float &&
                pixfmt != kCVPixelFormatType_OneComponent8) {
                CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
                CVPixelBufferRelease(pb);
                free(mask_out);
                return make_error(
                    OXI_APPLE_ERR_UNSUPPORTED,
                    @"unsupported Vision foreground mask pixel format"
                );
            }

            for (uint32_t y = 0; y < height; y++) {
                size_t sy = (size_t)((uint64_t)y * (uint64_t)mh / (uint64_t)height);
                if (sy >= mh) sy = mh - 1;
                const uint8_t *row = base + sy * bpr;
                uint8_t *dst = mask_out + (size_t)y * (size_t)width;
                for (uint32_t x = 0; x < width; x++) {
                    size_t sx = (size_t)((uint64_t)x * (uint64_t)mw / (uint64_t)width);
                    if (sx >= mw) sx = mw - 1;
                    uint8_t val = 0;
                    if (pixfmt == kCVPixelFormatType_OneComponent32Float) {
                        float f = 0.0f;
                        memcpy(&f, row + sx * sizeof(float), sizeof(float));
                        if (f < 0.0f) f = 0.0f;
                        if (f > 1.0f) f = 1.0f;
                        val = (uint8_t)lroundf(f * 255.0f);
                    } else {
                        val = row[sx];
                    }
                    dst[x] = val;
                }
            }

            CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
            CVPixelBufferRelease(pb);

            OxiAppleResult r;
            memset(&r, 0, sizeof(r));
            r.status = OXI_APPLE_OK;
            r.data = mask_out;
            r.len = out_len;
            r.width = width;
            r.height = height;
            return r;
        } else {
            return make_error(
                OXI_APPLE_ERR_UNSUPPORTED,
                @"Apple Vision foreground subject lifting requires macOS 14.0 or newer"
            );
        }
    }
}

OxiAppleResult oxi_apple_foreground_mask_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height
) {
    @try {
        return oxi_apple_foreground_mask_rgba_impl(rgba, width, height);
    } @catch (NSException *ex) {
        return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
    }
}

static OxiAppleResult oxi_apple_detect_barcodes_rgba_impl(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height
) {
    @autoreleasepool {
        CGImageRef image = create_cgimage_from_rgba(rgba, width, height);
        if (!image) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"failed to construct CGImage from raster pixels");
        }
        VNDetectBarcodesRequest *req = [[VNDetectBarcodesRequest alloc] init];
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        NSError *err = nil;
        BOOL ok = [handler performRequests:@[req] error:&err];
        CGImageRelease(image);
        if (!ok || err) {
            return make_error(OXI_APPLE_ERR_RUNTIME, err ? err.localizedDescription : @"VNDetectBarcodesRequest failed");
        }

        NSMutableArray<NSDictionary *> *items = [NSMutableArray array];
        for (VNBarcodeObservation *obs in req.results) {
            NSString *payload = obs.payloadStringValue ?: @"";
            NSString *sym = obs.symbology ?: @"unknown";
            if ([sym hasPrefix:@"VNBarcodeSymbology"]) {
                sym = [sym substringFromIndex:[@"VNBarcodeSymbology" length]];
            }
            CGRect bb = obs.boundingBox;
            double x = bb.origin.x;
            double y = 1.0 - (bb.origin.y + bb.size.height);
            [items addObject:@{
                @"symbology": sym,
                @"payload": payload,
                @"confidence": @((double)obs.confidence),
                @"x": @(fmax(0.0, fmin(1.0, x))),
                @"y": @(fmax(0.0, fmin(1.0, y))),
                @"w": @(fmax(0.0, fmin(1.0, bb.size.width))),
                @"h": @(fmax(0.0, fmin(1.0, bb.size.height))),
            }];
        }

        return make_ok_json(items);
    }
}

OxiAppleResult oxi_apple_detect_barcodes_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height
) {
    @try {
        return oxi_apple_detect_barcodes_rgba_impl(rgba, width, height);
    } @catch (NSException *ex) {
        return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
    }
}

/* Hand an owned RGBA8 buffer to the caller as a successful result. */
static OxiAppleResult make_ok_raster(uint8_t *buf, size_t total, uint32_t width, uint32_t height) {
    OxiAppleResult r;
    memset(&r, 0, sizeof(r));
    r.status = OXI_APPLE_OK;
    r.data = buf;
    r.len = total;
    r.width = width;
    r.height = height;
    return r;
}

/* Remap a top-left-origin RGBA8 image stored with EXIF orientation `o` (2..8) into
 * its upright form. `dst` holds ow * oh pixels where (ow, oh) is (iw, ih), or
 * (ih, iw) for orientations 5..8. */
static void apply_exif_orientation(
    const uint8_t *src,
    uint32_t iw,
    uint32_t ih,
    uint32_t o,
    uint8_t *dst,
    uint32_t ow,
    uint32_t oh
) {
    for (uint32_t y = 0; y < oh; y++) {
        for (uint32_t x = 0; x < ow; x++) {
            uint32_t sx = x;
            uint32_t sy = y;
            switch (o) {
                case 2: sx = iw - 1 - x; sy = y; break;          /* mirror horizontal */
                case 3: sx = iw - 1 - x; sy = ih - 1 - y; break; /* rotate 180 */
                case 4: sx = x; sy = ih - 1 - y; break;          /* mirror vertical */
                case 5: sx = y; sy = x; break;                   /* transpose */
                case 6: sx = y; sy = ih - 1 - x; break;          /* rotate 90 CW */
                case 7: sx = iw - 1 - y; sy = ih - 1 - x; break; /* transverse */
                case 8: sx = iw - 1 - y; sy = x; break;          /* rotate 90 CCW */
                default: break;
            }
            if (sx >= iw || sy >= ih) {
                continue;
            }
            memcpy(
                dst + ((size_t)y * ow + x) * 4u,
                src + ((size_t)sy * iw + sx) * 4u,
                4u
            );
        }
    }
}

static OxiAppleResult oxi_apple_heic_decode_impl(
    const uint8_t *bytes,
    size_t len,
    uint64_t max_pixels
) {
    @autoreleasepool {
        if (!bytes || len < 12) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"HEIC input is truncated");
        }
        if (len > (size_t)LONG_MAX) {
            return make_error(OXI_APPLE_ERR_LIMIT, @"HEIC input is too large");
        }
        CFDataRef data = CFDataCreateWithBytesNoCopy(
            kCFAllocatorDefault,
            bytes,
            (CFIndex)len,
            kCFAllocatorNull
        );
        if (!data) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"failed to wrap HEIC bytes");
        }
        CGImageSourceRef src = CGImageSourceCreateWithData(data, NULL);
        CFRelease(data);
        if (!src || CGImageSourceGetCount(src) == 0) {
            if (src) CFRelease(src);
            return make_error(OXI_APPLE_ERR_CORRUPT, @"ImageIO could not read HEIC image source");
        }

        CFStringRef uti = CGImageSourceGetType(src);
        NSString *utiStr = (__bridge NSString *)uti;
        BOOL isHeif = utiStr && (
            [utiStr isEqualToString:@"public.heic"] ||
            [utiStr isEqualToString:@"public.heif"] ||
            [utiStr isEqualToString:@"public.heics"] ||
            [utiStr isEqualToString:@"public.heif-standard"]
        );
        if (!isHeif) {
            CFRelease(src);
            return make_error(
                OXI_APPLE_ERR_CORRUPT,
                [NSString stringWithFormat:@"expected HEIC/HEIF image, ImageIO detected `%@`", utiStr ?: @"unknown"]
            );
        }

        /* Inspect header properties before the full decode: enforce the pixel limit,
         * and read the orientation and resolution. */
        uint32_t orientation = 1;
        double dpi_x = 0.0;
        double dpi_y = 0.0;
        CFDictionaryRef props = CGImageSourceCopyPropertiesAtIndex(src, 0, NULL);
        if (props) {
            NSDictionary *dict = (__bridge NSDictionary *)props;
            uint64_t pw = [dict[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedLongLongValue];
            uint64_t ph = [dict[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedLongLongValue];
            id o = dict[(__bridge NSString *)kCGImagePropertyOrientation];
            if ([o isKindOfClass:[NSNumber class]]) {
                long ov = [(NSNumber *)o longValue];
                if (ov >= 1 && ov <= 8) {
                    orientation = (uint32_t)ov;
                }
            }
            id dx = dict[(__bridge NSString *)kCGImagePropertyDPIWidth];
            id dy = dict[(__bridge NSString *)kCGImagePropertyDPIHeight];
            if ([dx isKindOfClass:[NSNumber class]] && [dy isKindOfClass:[NSNumber class]]) {
                double vx = [(NSNumber *)dx doubleValue];
                double vy = [(NSNumber *)dy doubleValue];
                if (isfinite(vx) && isfinite(vy) && vx > 0.0 && vy > 0.0 && vx < 1.0e6 && vy < 1.0e6) {
                    dpi_x = vx;
                    dpi_y = vy;
                }
            }
            CFRelease(props);
            if (max_pixels > 0 && pw > 0 && ph > 0 && pw > max_pixels / ph) {
                CFRelease(src);
                return make_error(
                    OXI_APPLE_ERR_LIMIT,
                    [NSString stringWithFormat:@"HEIC dimensions %llux%llu exceed pixel limit %llu",
                        (unsigned long long)pw, (unsigned long long)ph, (unsigned long long)max_pixels]
                );
            }
        }

        CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, NULL);
        CFRelease(src);
        if (!img) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"ImageIO failed to decode HEIC frame");
        }

        size_t iw_sz = CGImageGetWidth(img);
        size_t ih_sz = CGImageGetHeight(img);
        if (iw_sz == 0 || ih_sz == 0 || iw_sz > UINT32_MAX || ih_sz > UINT32_MAX) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_CORRUPT, @"HEIC image has invalid dimensions");
        }
        uint32_t width = (uint32_t)iw_sz;
        uint32_t height = (uint32_t)ih_sz;
        uint64_t pixels = (uint64_t)width * (uint64_t)height;
        if (max_pixels == 0 || pixels > max_pixels) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_LIMIT, @"decoded HEIC exceeds pixel limit");
        }

        size_t px_sz = 0;
        size_t total = 0;
        if (__builtin_mul_overflow((size_t)width, (size_t)height, &px_sz) ||
            __builtin_mul_overflow(px_sz, (size_t)4u, &total)) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_LIMIT, @"decoded HEIC byte size overflows");
        }
        uint8_t *buf = (uint8_t *)calloc(1, total);
        if (!buf) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory allocating HEIC raster");
        }

        /* Drawing into an sRGB context colour-matches wide-gamut (Display P3) and
         * tagged images into sRGB. */
        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if (!cs) {
            cs = CGColorSpaceCreateDeviceRGB();
        }
        CGContextRef ctx = CGBitmapContextCreate(
            buf,
            width,
            height,
            8,
            (size_t)width * 4u,
            cs,
            (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
        );
        CGColorSpaceRelease(cs);
        if (!ctx) {
            free(buf);
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_RUNTIME, @"failed to create bitmap context for HEIC decode");
        }

        CGContextSetBlendMode(ctx, kCGBlendModeCopy);
        CGContextSetInterpolationQuality(ctx, kCGInterpolationNone);
        CGContextDrawImage(ctx, CGRectMake(0, 0, width, height), img);
        CGContextRelease(ctx);
        CGImageRelease(img);

        unpremultiply_rgba(buf, (size_t)width * (size_t)height);

        uint32_t out_w = width;
        uint32_t out_h = height;
        if (orientation != 1) {
            if (orientation >= 5) {
                out_w = height;
                out_h = width;
                double t = dpi_x;
                dpi_x = dpi_y;
                dpi_y = t;
            }
            uint8_t *rot = (uint8_t *)calloc(1, total);
            if (!rot) {
                free(buf);
                return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory applying HEIC orientation");
            }
            apply_exif_orientation(buf, width, height, orientation, rot, out_w, out_h);
            free(buf);
            buf = rot;
        }

        OxiAppleResult r = make_ok_raster(buf, total, out_w, out_h);
        r.width_pt = (float)dpi_x;
        r.height_pt = (float)dpi_y;
        return r;
    }
}

OxiAppleResult oxi_apple_heic_decode(
    const uint8_t *bytes,
    size_t len,
    uint64_t max_pixels
) {
    @try {
        return oxi_apple_heic_decode_impl(bytes, len, max_pixels);
    } @catch (NSException *ex) {
        return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
    }
}

static OxiAppleResult oxi_apple_heic_encode_impl(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    float quality,
    bool strip_metadata,
    float dpi_x,
    float dpi_y
) {
    @autoreleasepool {
        CGImageRef img = create_cgimage_from_rgba(rgba, width, height);
        if (!img) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"failed to construct CGImage for HEIC encode");
        }
        NSMutableData *outData = [NSMutableData data];
        CGImageDestinationRef dest = CGImageDestinationCreateWithData(
            (__bridge CFMutableDataRef)outData,
            CFSTR("public.heic"),
            1,
            NULL
        );
        if (!dest) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_UNSUPPORTED, @"ImageIO cannot encode public.heic on this host");
        }

        float q = quality;
        if (!isfinite(q) || q < 0.01f) q = 0.01f;
        if (q > 1.0f) q = 1.0f;
        NSMutableDictionary *opts = [NSMutableDictionary dictionary];
        opts[(__bridge NSString *)kCGImageDestinationLossyCompressionQuality] = @(q);
        if (!strip_metadata && isfinite(dpi_x) && isfinite(dpi_y) && dpi_x > 0.0f && dpi_y > 0.0f) {
            opts[(__bridge NSString *)kCGImagePropertyDPIWidth] = @((double)dpi_x);
            opts[(__bridge NSString *)kCGImagePropertyDPIHeight] = @((double)dpi_y);
        }
        /* The source CGImage is built from raw pixels, so it carries no EXIF, GPS,
         * TIFF or XMP: with strip_metadata nothing but the quality is written. */
        CGImageDestinationAddImage(dest, img, (__bridge CFDictionaryRef)opts);
        BOOL ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        CGImageRelease(img);

        if (!ok || outData.length == 0) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"ImageIO failed to finalize HEIC output");
        }
        return make_ok_bytes(outData.bytes, outData.length);
    }
}

OxiAppleResult oxi_apple_heic_encode(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    float quality,
    bool strip_metadata,
    float dpi_x,
    float dpi_y
) {
    @try {
        return oxi_apple_heic_encode_impl(rgba, width, height, quality, strip_metadata, dpi_x, dpi_y);
    } @catch (NSException *ex) {
        return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
    }
}

/* Render `img` over `bounds` into a newly allocated straight sRGB RGBA8 buffer. */
static uint8_t *render_ciimage_rgba(CIImage *img, CGRect bounds, uint32_t width, uint32_t height) {
    size_t total = (size_t)width * (size_t)height * 4u;
    uint8_t *buf = (uint8_t *)calloc(1, total);
    if (!buf) {
        return NULL;
    }
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!cs) {
        cs = CGColorSpaceCreateDeviceRGB();
    }
    CIContext *cictx = [CIContext contextWithOptions:@{
        kCIContextCacheIntermediates: @NO,
        kCIContextOutputColorSpace: (__bridge id)cs,
    }];
    [cictx render:img
         toBitmap:buf
         rowBytes:(ptrdiff_t)width * 4
           bounds:bounds
           format:kCIFormatRGBA8
       colorSpace:cs];
    CGColorSpaceRelease(cs);
    unpremultiply_rgba(buf, (size_t)width * (size_t)height);
    return buf;
}

static BOOL point_is_sane(CGPoint p) {
    return isfinite(p.x) && isfinite(p.y) && p.x >= -0.05 && p.x <= 1.05 && p.y >= -0.05 && p.y <= 1.05;
}

/* Area (normalized units) of a quadrilateral observation, by the shoelace formula. */
static double quad_area(VNRectangleObservation *o) {
    CGPoint p[4] = {o.topLeft, o.topRight, o.bottomRight, o.bottomLeft};
    double s = 0.0;
    for (int i = 0; i < 4; i++) {
        CGPoint a = p[i];
        CGPoint b = p[(i + 1) % 4];
        s += (double)a.x * (double)b.y - (double)b.x * (double)a.y;
    }
    return fabs(s) * 0.5;
}

/* Pick the largest plausible quadrilateral among Vision observations. */
static VNRectangleObservation *largest_quad(NSArray *results, float min_confidence, double min_area) {
    VNRectangleObservation *best = nil;
    double best_area = 0.0;
    for (id item in results) {
        if (![item isKindOfClass:[VNRectangleObservation class]]) {
            continue;
        }
        VNRectangleObservation *o = (VNRectangleObservation *)item;
        if (o.confidence < min_confidence) {
            continue;
        }
        if (!point_is_sane(o.topLeft) || !point_is_sane(o.topRight) ||
            !point_is_sane(o.bottomLeft) || !point_is_sane(o.bottomRight)) {
            continue;
        }
        double area = quad_area(o);
        if (area >= min_area && area > best_area) {
            best = o;
            best_area = area;
        }
    }
    return best;
}

static CIVector *pixel_vector(CGPoint normalized, uint32_t width, uint32_t height) {
    double x = fmin(1.0, fmax(0.0, (double)normalized.x)) * (double)width;
    double y = fmin(1.0, fmax(0.0, (double)normalized.y)) * (double)height;
    return [CIVector vectorWithX:x Y:y];
}

static OxiAppleResult oxi_apple_deskew_rgba_impl(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    bool enhance,
    uint64_t max_pixels
) {
    @autoreleasepool {
        if (@available(macOS 12.0, *)) {
            CGImageRef image = create_cgimage_from_rgba(rgba, width, height);
            if (!image) {
                return make_error(OXI_APPLE_ERR_CORRUPT, @"failed to construct CGImage from raster pixels");
            }

            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
            VNDetectDocumentSegmentationRequest *seg = [[VNDetectDocumentSegmentationRequest alloc] init];
            NSError *seg_err = nil;
            BOOL seg_ok = [handler performRequests:@[seg] error:&seg_err];
            VNRectangleObservation *best = nil;
            if (seg_ok && !seg_err) {
                best = largest_quad(seg.results, 0.3f, 0.05);
            }
            NSError *rect_err = nil;
            BOOL rect_ok = YES;
            if (!best) {
                /* Fall back to the classic rectangle detector: it finds high-contrast
                 * pages that the segmentation model occasionally misses. */
                VNDetectRectanglesRequest *rect = [[VNDetectRectanglesRequest alloc] init];
                rect.maximumObservations = 8;
                rect.minimumSize = 0.2f;
                rect.minimumConfidence = 0.5f;
                rect.minimumAspectRatio = 0.2f;
                rect.maximumAspectRatio = 1.0f;
                rect.quadratureTolerance = 30.0f;
                rect_ok = [handler performRequests:@[rect] error:&rect_err];
                if (rect_ok && !rect_err) {
                    best = largest_quad(rect.results, 0.5f, 0.05);
                }
            }
            if (!best && !seg_ok && !rect_ok) {
                CGImageRelease(image);
                NSError *reported = rect_err ?: seg_err;
                return make_error(
                    OXI_APPLE_ERR_RUNTIME,
                    reported ? reported.localizedDescription : @"Vision document detection failed"
                );
            }
            if (!best) {
                CGImageRelease(image);
                OxiAppleResult r;
                memset(&r, 0, sizeof(r));
                r.status = OXI_APPLE_OK;
                r.page_count = 0;
                return r;
            }

            CIImage *ci = [CIImage imageWithCGImage:image];
            CIFilter *pc = [CIFilter filterWithName:@"CIPerspectiveCorrection"];
            if (!ci || !pc) {
                CGImageRelease(image);
                return make_error(OXI_APPLE_ERR_UNSUPPORTED, @"CoreImage CIPerspectiveCorrection is unavailable");
            }
            [pc setValue:ci forKey:kCIInputImageKey];
            /* Vision and CoreImage both use a bottom-left origin. */
            [pc setValue:pixel_vector(best.topLeft, width, height) forKey:@"inputTopLeft"];
            [pc setValue:pixel_vector(best.topRight, width, height) forKey:@"inputTopRight"];
            [pc setValue:pixel_vector(best.bottomLeft, width, height) forKey:@"inputBottomLeft"];
            [pc setValue:pixel_vector(best.bottomRight, width, height) forKey:@"inputBottomRight"];
            CIImage *out = pc.outputImage;

            if (out && enhance) {
                CIFilter *exposure = [CIFilter filterWithName:@"CIExposureAdjust"];
                if (exposure) {
                    [exposure setValue:out forKey:kCIInputImageKey];
                    [exposure setValue:@(0.25) forKey:kCIInputEVKey];
                    out = exposure.outputImage ?: out;
                }
                CIFilter *controls = [CIFilter filterWithName:@"CIColorControls"];
                if (controls) {
                    [controls setValue:out forKey:kCIInputImageKey];
                    [controls setValue:@(1.15) forKey:kCIInputContrastKey];
                    [controls setValue:@(0.02) forKey:kCIInputBrightnessKey];
                    [controls setValue:@(0.9) forKey:kCIInputSaturationKey];
                    out = controls.outputImage ?: out;
                }
            }
            if (!out) {
                CGImageRelease(image);
                return make_error(OXI_APPLE_ERR_RUNTIME, @"CIPerspectiveCorrection produced no image");
            }

            CGRect ext = out.extent;
            if (CGRectIsNull(ext) || CGRectIsInfinite(ext) || CGRectIsEmpty(ext) ||
                !isfinite(ext.size.width) || !isfinite(ext.size.height)) {
                CGImageRelease(image);
                return make_error(OXI_APPLE_ERR_RUNTIME, @"rectified document has an invalid extent");
            }
            ext = CGRectIntegral(ext);
            if (ext.size.width < 1.0 || ext.size.height < 1.0 ||
                ext.size.width > 65535.0 || ext.size.height > 65535.0) {
                CGImageRelease(image);
                return make_error(OXI_APPLE_ERR_RUNTIME, @"rectified document has implausible dimensions");
            }
            uint32_t ow = (uint32_t)ext.size.width;
            uint32_t oh = (uint32_t)ext.size.height;
            uint64_t pixels = (uint64_t)ow * (uint64_t)oh;
            if (max_pixels > 0 && pixels > max_pixels) {
                CGImageRelease(image);
                return make_error(
                    OXI_APPLE_ERR_LIMIT,
                    [NSString stringWithFormat:@"rectified document (%ux%u = %llu pixels) exceeds limit %llu",
                        ow, oh, (unsigned long long)pixels, (unsigned long long)max_pixels]
                );
            }

            uint8_t *buf = render_ciimage_rgba(out, ext, ow, oh);
            CGImageRelease(image);
            if (!buf) {
                return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory allocating rectified document");
            }
            OxiAppleResult r = make_ok_raster(buf, (size_t)pixels * 4u, ow, oh);
            r.page_count = 1;
            return r;
        } else {
            return make_error(
                OXI_APPLE_ERR_UNSUPPORTED,
                @"Apple Vision document segmentation requires macOS 12.0 or newer"
            );
        }
    }
}

OxiAppleResult oxi_apple_deskew_rgba(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    bool enhance,
    uint64_t max_pixels
) {
    @try {
        return oxi_apple_deskew_rgba_impl(rgba, width, height, enhance, max_pixels);
    } @catch (NSException *ex) {
        return make_error(OXI_APPLE_ERR_RUNTIME, ex.reason ?: ex.name);
    }
}

#ifdef OXI_APPLE_TESTSUPPORT
/* ------------------------------------------------------------------ test support */

OxiAppleResult oxi_apple_testsupport_qr_rgba(const char *payload, uint32_t scale) {
    @autoreleasepool {
        if (!payload || scale == 0 || scale > 64) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"invalid QR payload or scale");
        }
        NSData *message = [NSData dataWithBytes:payload length:strlen(payload)];
        CIFilter *qr = [CIFilter filterWithName:@"CIQRCodeGenerator"];
        if (!qr) {
            return make_error(OXI_APPLE_ERR_UNSUPPORTED, @"CIQRCodeGenerator is unavailable");
        }
        [qr setValue:message forKey:@"inputMessage"];
        [qr setValue:@"M" forKey:@"inputCorrectionLevel"];
        CIImage *img = qr.outputImage;
        if (!img) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"CIQRCodeGenerator produced no image");
        }
        CGRect ext = CGRectIntegral(img.extent);
        uint32_t mw = (uint32_t)ext.size.width;
        uint32_t mh = (uint32_t)ext.size.height;
        if (mw == 0 || mh == 0 || mw > 1024 || mh > 1024) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"QR code has unexpected size");
        }
        uint8_t *modules = render_ciimage_rgba(img, ext, mw, mh);
        if (!modules) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory rendering QR code");
        }
        const uint32_t quiet = 4;
        uint32_t ow = (mw + 2 * quiet) * scale;
        uint32_t oh = (mh + 2 * quiet) * scale;
        size_t total = (size_t)ow * (size_t)oh * 4u;
        uint8_t *out = (uint8_t *)malloc(total);
        if (!out) {
            free(modules);
            return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory scaling QR code");
        }
        memset(out, 255, total);
        for (uint32_t my = 0; my < mh; my++) {
            for (uint32_t mx = 0; mx < mw; mx++) {
                const uint8_t *p = modules + ((size_t)my * mw + mx) * 4u;
                unsigned lum = ((unsigned)p[0] + p[1] + p[2]) / 3u;
                if (!(p[3] >= 128 && lum < 128)) {
                    continue;
                }
                for (uint32_t dy = 0; dy < scale; dy++) {
                    uint32_t y = (my + quiet) * scale + dy;
                    for (uint32_t dx = 0; dx < scale; dx++) {
                        uint32_t x = (mx + quiet) * scale + dx;
                        uint8_t *q = out + ((size_t)y * ow + x) * 4u;
                        q[0] = 0;
                        q[1] = 0;
                        q[2] = 0;
                        q[3] = 255;
                    }
                }
            }
        }
        free(modules);
        return make_ok_raster(out, total, ow, oh);
    }
}

OxiAppleResult oxi_apple_testsupport_text_rgba(
    const char *text,
    uint32_t width,
    uint32_t height,
    float font_size
) {
    @autoreleasepool {
        if (!text || width == 0 || height == 0 || width > 8192 || height > 8192 || !(font_size > 0.0f)) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"invalid text rendering parameters");
        }
        NSString *str = [NSString stringWithUTF8String:text];
        if (!str) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"text is not valid UTF-8");
        }
        size_t total = (size_t)width * (size_t)height * 4u;
        uint8_t *buf = (uint8_t *)calloc(1, total);
        if (!buf) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory allocating text raster");
        }
        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = CGBitmapContextCreate(
            buf,
            width,
            height,
            8,
            (size_t)width * 4u,
            cs,
            (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
        );
        CGColorSpaceRelease(cs);
        if (!ctx) {
            free(buf);
            return make_error(OXI_APPLE_ERR_RUNTIME, @"failed to create text bitmap context");
        }
        CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
        CGContextFillRect(ctx, CGRectMake(0, 0, width, height));
        CGContextSetRGBFillColor(ctx, 0.0, 0.0, 0.0, 1.0);

        CTFontRef font = CTFontCreateWithName(CFSTR("Helvetica"), (CGFloat)font_size, NULL);
        if (!font) {
            CGContextRelease(ctx);
            free(buf);
            return make_error(OXI_APPLE_ERR_UNSUPPORTED, @"Helvetica font is unavailable");
        }
        NSDictionary *attrs = @{
            (__bridge NSString *)kCTFontAttributeName: (__bridge id)font,
            (__bridge NSString *)kCTForegroundColorFromContextAttributeName: @YES,
        };
        NSAttributedString *as = [[NSAttributedString alloc] initWithString:str attributes:attrs];
        CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
        CFRelease(font);
        if (line) {
            CGFloat baseline = ((CGFloat)height - (CGFloat)font_size) * 0.5 + (CGFloat)font_size * 0.25;
            CGContextSetTextPosition(ctx, (CGFloat)font_size * 0.5, baseline);
            CTLineDraw(line, ctx);
            CFRelease(line);
        }
        CGContextRelease(ctx);
        unpremultiply_rgba(buf, (size_t)width * (size_t)height);
        return make_ok_raster(buf, total, width, height);
    }
}

OxiAppleResult oxi_apple_testsupport_heic_oriented(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    uint32_t orientation
) {
    @autoreleasepool {
        if (orientation < 1 || orientation > 8) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"orientation must be 1..8");
        }
        CGImageRef img = create_cgimage_from_rgba(rgba, width, height);
        if (!img) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"failed to construct CGImage for HEIC encode");
        }
        NSMutableData *outData = [NSMutableData data];
        CGImageDestinationRef dest = CGImageDestinationCreateWithData(
            (__bridge CFMutableDataRef)outData,
            CFSTR("public.heic"),
            1,
            NULL
        );
        if (!dest) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_UNSUPPORTED, @"ImageIO cannot encode public.heic on this host");
        }
        NSDictionary *opts = @{
            (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(1.0),
            (__bridge NSString *)kCGImagePropertyOrientation: @(orientation),
        };
        CGImageDestinationAddImage(dest, img, (__bridge CFDictionaryRef)opts);
        BOOL ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        CGImageRelease(img);
        if (!ok || outData.length == 0) {
            return make_error(OXI_APPLE_ERR_RUNTIME, @"ImageIO failed to finalize HEIC output");
        }
        return make_ok_bytes(outData.bytes, outData.length);
    }
}

#endif /* OXI_APPLE_TESTSUPPORT */
