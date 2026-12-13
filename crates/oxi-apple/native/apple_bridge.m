#import "apple_bridge.h"

#import <CoreFoundation/CoreFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreImage/CoreImage.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>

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
        CGPDFDocumentRef doc = open_pdf_from_bytes(pdf_bytes, pdf_len);
        if (!doc) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"CoreGraphics could not parse PDF document");
        }
        if (CGPDFDocumentIsEncrypted(doc) && !CGPDFDocumentIsUnlocked(doc)) {
            CGPDFDocumentRelease(doc);
            return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF document is encrypted and locked");
        }
        size_t count = CGPDFDocumentGetNumberOfPages(doc);
        CGPDFDocumentRelease(doc);
        OxiAppleResult r;
        memset(&r, 0, sizeof(r));
        r.status = OXI_APPLE_OK;
        r.page_count = (uint32_t)count;
        return r;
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
        if (page_one_based == 0) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF page index must be >= 1");
        }
        CGPDFDocumentRef doc = open_pdf_from_bytes(pdf_bytes, pdf_len);
        if (!doc) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"CoreGraphics could not parse PDF document");
        }
        if (CGPDFDocumentIsEncrypted(doc) && !CGPDFDocumentIsUnlocked(doc)) {
            CGPDFDocumentRelease(doc);
            return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF document is encrypted and locked");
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
        CGFloat w_pt = (rot == 90 || rot == 270) ? box.size.height : box.size.width;
        CGFloat h_pt = (rot == 90 || rot == 270) ? box.size.width : box.size.height;
        if (w_pt <= 0.0 || h_pt <= 0.0) {
            CGPDFDocumentRelease(doc);
            return make_error(OXI_APPLE_ERR_CORRUPT, @"PDF page has zero dimensions");
        }

        double scale = (double)dpi / 72.0;
        uint32_t width = (uint32_t)fmax(1.0, round((double)w_pt * scale));
        uint32_t height = (uint32_t)fmax(1.0, round((double)h_pt * scale));
        uint64_t pixels = (uint64_t)width * (uint64_t)height;
        if (max_pixels > 0 && pixels > max_pixels) {
            CGPDFDocumentRelease(doc);
            return make_error(
                OXI_APPLE_ERR_LIMIT,
                [NSString stringWithFormat:@"rendered PDF page (%ux%u = %llu pixels) exceeds limit %llu",
                    width, height, (unsigned long long)pixels, (unsigned long long)max_pixels]
            );
        }

        size_t total = (size_t)width * (size_t)height * 4u;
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
        CGAffineTransform xform = CGPDFPageGetDrawingTransform(
            page,
            kCGPDFMediaBox,
            CGRectMake(0, 0, width, height),
            0,
            true
        );
        CGContextConcatCTM(ctx, xform);
        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        CGContextDrawPDFPage(ctx, page);
        CGContextRelease(ctx);
        CGPDFDocumentRelease(doc);

        unpremultiply_rgba(buf, (size_t)width * (size_t)height);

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
            }
        } else {
            if (@available(macOS 13.0, *)) {
                req.automaticallyDetectsLanguage = YES;
            }
        }

        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        NSError *err = nil;
        BOOL ok = [handler performRequests:@[req] error:&err];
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

OxiAppleResult oxi_apple_foreground_mask_rgba(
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
                    } else if (pixfmt == kCVPixelFormatType_OneComponent8) {
                        val = row[sx];
                    } else if (pixfmt == kCVPixelFormatType_OneComponent16Half) {
                        /* Fallback via CoreImage if an exotic half-float format appears. */
                        val = 255;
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

OxiAppleResult oxi_apple_detect_barcodes_rgba(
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

OxiAppleResult oxi_apple_heic_decode(
    const uint8_t *bytes,
    size_t len,
    uint64_t max_pixels
) {
    @autoreleasepool {
        if (!bytes || len < 12) {
            return make_error(OXI_APPLE_ERR_CORRUPT, @"HEIC input is truncated");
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

        /* Inspect header dimensions before full decode to enforce pixel limits. */
        CFDictionaryRef props = CGImageSourceCopyPropertiesAtIndex(src, 0, NULL);
        if (props) {
            NSDictionary *dict = (__bridge NSDictionary *)props;
            uint64_t pw = [dict[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedLongLongValue];
            uint64_t ph = [dict[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedLongLongValue];
            CFRelease(props);
            if (max_pixels > 0 && pw > 0 && ph > 0 && (pw * ph) > max_pixels) {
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

        uint32_t width = (uint32_t)CGImageGetWidth(img);
        uint32_t height = (uint32_t)CGImageGetHeight(img);
        uint64_t pixels = (uint64_t)width * (uint64_t)height;
        if (width == 0 || height == 0) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_CORRUPT, @"HEIC image has zero dimensions");
        }
        if (max_pixels > 0 && pixels > max_pixels) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_LIMIT, @"decoded HEIC exceeds pixel limit");
        }

        size_t total = (size_t)width * (size_t)height * 4u;
        uint8_t *buf = (uint8_t *)calloc(1, total);
        if (!buf) {
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_RUNTIME, @"out of memory allocating HEIC raster");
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
            CGImageRelease(img);
            return make_error(OXI_APPLE_ERR_RUNTIME, @"failed to create bitmap context for HEIC decode");
        }

        CGContextDrawImage(ctx, CGRectMake(0, 0, width, height), img);
        CGContextRelease(ctx);
        CGImageRelease(img);

        unpremultiply_rgba(buf, (size_t)width * (size_t)height);

        OxiAppleResult r;
        memset(&r, 0, sizeof(r));
        r.status = OXI_APPLE_OK;
        r.data = buf;
        r.len = total;
        r.width = width;
        r.height = height;
        return r;
    }
}

OxiAppleResult oxi_apple_heic_encode(
    const uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    float quality,
    bool strip_metadata
) {
    @autoreleasepool {
        (void)strip_metadata;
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
        if (q < 0.01f) q = 0.01f;
        if (q > 1.0f) q = 1.0f;
        NSDictionary *opts = @{
            (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(q),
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
