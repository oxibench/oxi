//! Decoders: every image format to `Raster`.

use crate::header::{self, HeaderInfo};
use crate::util::image_err;
use image::{AnimationDecoder, ColorType, ImageDecoder};
use oxi_core::ToolOptions;
use oxi_core::format::{AVIF, BMP, GIF, HEIC, ICO, JPEG, PNG, QOI, SVG, TIFF, WEBP};
use oxi_core::ir::{ColorSpace, Frame, PixelFormat, Raster};
use oxi_core::{
    Bytes, Cost, Ctx, FormatId, IrKind, OptionSchema, Options, OxiError, ProbeReport, Result,
    Signature, Tool, Value,
};
use std::io::Cursor;

/// Decode `data` of a known image format into a raster, enforcing limits from
/// the header before any pixel buffer is allocated.
pub(crate) fn decode(ctx: &Ctx, format: FormatId, data: &[u8]) -> Result<Raster> {
    decode_with(ctx, format, data, &crate::svg::SvgOpts::default())
}

/// [`decode`] with SVG rendering options.
pub(crate) fn decode_with(
    ctx: &Ctx,
    format: FormatId,
    data: &[u8],
    svg: &crate::svg::SvgOpts,
) -> Result<Raster> {
    ctx.limits.check_input(data.len() as u64)?;
    if format == SVG {
        return crate::svg::render(ctx, data, svg);
    }
    let info = header::scan(format, data)?;
    ctx.limits
        .check_pixels(info.width, info.height, info.frames)?;
    let mut raster = match format {
        f if f == PNG => decode_png(ctx, data, &info)?,
        f if f == JPEG => {
            // The JPEG decoder fills a cut-off scan with grey; a missing EOI
            // marker after the scan is the reliable sign of truncation.
            let sos = data.windows(2).position(|w| w == [0xFF, 0xDA]);
            let eoi = data.windows(2).rposition(|w| w == [0xFF, 0xD9]);
            if !matches!((sos, eoi), (Some(s), Some(e)) if e > s) {
                return Err(crate::util::truncated(JPEG));
            }
            let dec = image::codecs::jpeg::JpegDecoder::new(Cursor::new(data))
                .map_err(|e| image_err(JPEG, e))?;
            still(ctx, JPEG, dec)?
        }
        f if f == GIF => decode_gif(ctx, data)?,
        f if f == WEBP => decode_webp(ctx, data)?,
        f if f == TIFF => {
            let dec = image::codecs::tiff::TiffDecoder::new(Cursor::new(data))
                .map_err(|e| image_err(TIFF, e))?;
            if info.frames > 1 {
                ctx.warn(
                    "W-IMAGE-PAGES-SKIPPED",
                    format!(
                        "the TIFF has {} pages; only the first is decoded",
                        info.frames
                    ),
                );
            }
            still(ctx, TIFF, dec)?
        }
        f if f == BMP => {
            let dec = image::codecs::bmp::BmpDecoder::new(Cursor::new(data))
                .map_err(|e| image_err(BMP, e))?;
            still(ctx, BMP, dec)?
        }
        f if f == ICO => {
            let dec = image::codecs::ico::IcoDecoder::new(Cursor::new(data))
                .map_err(|e| image_err(ICO, e))?;
            still(ctx, ICO, dec)?
        }
        f if f == QOI => {
            let dec = image::codecs::qoi::QoiDecoder::new(Cursor::new(data))
                .map_err(|e| image_err(QOI, e))?;
            still(ctx, QOI, dec)?
        }
        f if f == AVIF || f == HEIC => decode_heif(ctx, format, data)?,
        other => {
            return Err(OxiError::unsupported(
                "E-IMAGE-FORMAT",
                format!("no image decoder for `{other}`"),
            ));
        }
    };
    if raster.dpi.is_none() {
        raster.dpi = info.dpi;
    }
    if crate::raster::is_gray(raster.format) && raster.icc.is_none() {
        raster.color = ColorSpace::Gray;
    }
    raster.exif = raster
        .exif
        .take()
        .map(|e| Bytes::copy_from_slice(crate::exifutil::without_prefix(&e)));
    crate::raster::validate(&raster)?;
    Ok(raster)
}

fn image_limits(ctx: &Ctx, w: u32, h: u32) -> image::Limits {
    let mut l = image::Limits::default();
    l.max_image_width = Some(w.max(1));
    l.max_image_height = Some(h.max(1));
    l.max_alloc = Some(ctx.limits.max_pixels.saturating_mul(16).max(64 << 20));
    l
}

fn pixel_format(format: FormatId, ct: ColorType) -> Result<PixelFormat> {
    Ok(match ct {
        ColorType::L8 => PixelFormat::L8,
        ColorType::La8 => PixelFormat::La8,
        ColorType::Rgb8 => PixelFormat::Rgb8,
        ColorType::Rgba8 => PixelFormat::Rgba8,
        ColorType::L16 => PixelFormat::L16,
        ColorType::La16 => PixelFormat::La16,
        ColorType::Rgb16 => PixelFormat::Rgb16,
        ColorType::Rgba16 => PixelFormat::Rgba16,
        ColorType::Rgb32F => PixelFormat::RgbF32,
        ColorType::Rgba32F => PixelFormat::RgbaF32,
        other => {
            return Err(OxiError::unsupported(
                "E-IMAGE-UNSUPPORTED-FEATURE",
                format!("{format} pixel layout {other:?} is not supported"),
            ));
        }
    })
}

struct Meta {
    icc: Option<Vec<u8>>,
    exif: Option<Vec<u8>>,
    xmp: Option<Vec<u8>>,
}

fn read_meta(ctx: &Ctx, dec: &mut impl ImageDecoder) -> Meta {
    let warn = |what: &str, r: image::ImageResult<Option<Vec<u8>>>| match r {
        Ok(v) => v,
        Err(e) => {
            ctx.warn(
                "W-IMAGE-METADATA-UNREADABLE",
                format!("the {what} block could not be read and was skipped: {e}"),
            );
            None
        }
    };
    let icc = warn("ICC", dec.icc_profile());
    let exif = warn("EXIF", dec.exif_metadata());
    let xmp = warn("XMP", dec.xmp_metadata());
    Meta { icc, exif, xmp }
}

fn raster_from(
    w: u32,
    h: u32,
    format: PixelFormat,
    frames: Vec<Frame>,
    meta: Meta,
    loop_count: u32,
) -> Raster {
    Raster {
        width: w,
        height: h,
        format,
        color: ColorSpace::Srgb,
        icc: meta.icc.map(Bytes::from),
        exif: meta.exif.map(Bytes::from),
        xmp: meta.xmp.map(Bytes::from),
        dpi: None,
        frames,
        loop_count,
    }
}

/// Decode a single-frame image through an `image` decoder.
fn still<D: ImageDecoder>(ctx: &Ctx, format: FormatId, mut dec: D) -> Result<Raster> {
    let (w, h) = dec.dimensions();
    ctx.limits.check_pixels(w, h, 1)?;
    // Metadata first: the TIFF decoder in `image` loses its tags after
    // `set_limits`, and the blocks are bounded by the input size anyway.
    let meta = read_meta(ctx, &mut dec);
    dec.set_limits(image_limits(ctx, w, h))
        .map_err(|e| image_err(format, e))?;
    let pf = pixel_format(format, dec.color_type())?;
    let total = usize::try_from(dec.total_bytes())
        .map_err(|_| OxiError::limit("pixels", "image too large for this platform"))?;
    let mut buf = vec![0u8; total];
    ctx.check_cancelled()?;
    dec.read_image(&mut buf).map_err(|e| image_err(format, e))?;
    Ok(raster_from(
        w,
        h,
        pf,
        vec![Frame {
            data: buf,
            delay_ms: 0,
        }],
        meta,
        0,
    ))
}

fn delay_ms(d: image::Delay) -> u32 {
    let (n, den) = d.numer_denom_ms();
    n.checked_div(den).unwrap_or(0)
}

/// Collect composited RGBA8 frames from an animation decoder.
fn collect_frames<'a>(
    ctx: &Ctx,
    format: FormatId,
    w: u32,
    h: u32,
    expected: u32,
    frames: image::Frames<'a>,
) -> Result<Vec<Frame>> {
    let mut out = Vec::new();
    for (i, frame) in frames.enumerate() {
        ctx.check_cancelled()?;
        let n = u32::try_from(i + 1).unwrap_or(u32::MAX);
        ctx.limits.check_pixels(w, h, n)?;
        let frame = frame.map_err(|e| image_err(format, e))?;
        let delay = delay_ms(frame.delay());
        let buf = frame.into_buffer();
        if buf.width() != w || buf.height() != h {
            return Err(crate::util::corrupt(
                format,
                "a frame does not match the canvas size",
            ));
        }
        out.push(Frame {
            data: buf.into_raw(),
            delay_ms: delay,
        });
        ctx.progress(u64::from(n), u64::from(expected), "frame");
    }
    if out.is_empty() {
        return Err(crate::util::corrupt(format, "the animation has no frames"));
    }
    Ok(out)
}

fn loop_count(l: image::metadata::LoopCount) -> u32 {
    match l {
        image::metadata::LoopCount::Infinite => 0,
        image::metadata::LoopCount::Finite(n) => n.get(),
    }
}

fn decode_png(ctx: &Ctx, data: &[u8], info: &HeaderInfo) -> Result<Raster> {
    let (w, h) = (info.width, info.height);
    let mut dec =
        image::codecs::png::PngDecoder::with_limits(Cursor::new(data), image_limits(ctx, w, h))
            .map_err(|e| image_err(PNG, e))?;
    if info.frames > 1 && dec.is_apng().map_err(|e| image_err(PNG, e))? {
        let meta = read_meta(ctx, &mut dec);
        let apng = dec.apng().map_err(|e| image_err(PNG, e))?;
        let frames = collect_frames(ctx, PNG, w, h, info.frames, apng.into_frames())?;
        let plays = info.loop_count.unwrap_or(0);
        if info.bit_depth == 16 {
            ctx.warn(
                "W-IMAGE-DEPTH-REDUCED",
                "animated PNG frames are decoded at 8 bits per sample",
            );
        }
        return Ok(raster_from(w, h, PixelFormat::Rgba8, frames, meta, plays));
    }
    still(ctx, PNG, dec)
}

fn decode_gif(ctx: &Ctx, data: &[u8]) -> Result<Raster> {
    let mut dec =
        image::codecs::gif::GifDecoder::new(Cursor::new(data)).map_err(|e| image_err(GIF, e))?;
    let (w, h) = dec.dimensions();
    ctx.limits.check_pixels(w, h, 1)?;
    dec.set_limits(image_limits(ctx, w, h))
        .map_err(|e| image_err(GIF, e))?;
    let meta = read_meta(ctx, &mut dec);
    let loops = loop_count(dec.loop_count());
    let expected = header::scan(GIF, data).map(|i| i.frames).unwrap_or(0);
    let frames = collect_frames(ctx, GIF, w, h, expected, dec.into_frames())?;
    Ok(raster_from(w, h, PixelFormat::Rgba8, frames, meta, loops))
}

fn decode_webp(ctx: &Ctx, data: &[u8]) -> Result<Raster> {
    let mut dec =
        image::codecs::webp::WebPDecoder::new(Cursor::new(data)).map_err(|e| image_err(WEBP, e))?;
    if !dec.has_animation() {
        return still(ctx, WEBP, dec);
    }
    let (w, h) = dec.dimensions();
    dec.set_limits(image_limits(ctx, w, h))
        .map_err(|e| image_err(WEBP, e))?;
    let meta = read_meta(ctx, &mut dec);
    let loops = loop_count(dec.loop_count());
    let expected = header::scan(WEBP, data).map(|i| i.frames).unwrap_or(0);
    let frames = collect_frames(ctx, WEBP, w, h, expected, dec.into_frames())?;
    Ok(raster_from(w, h, PixelFormat::Rgba8, frames, meta, loops))
}

fn heif_err(format: FormatId, e: heifer::Error) -> OxiError {
    match e {
        heifer::Error::Unsupported(what) if format == HEIC => OxiError::unsupported(
            "E-IMAGE-HEIC-UNSUPPORTED",
            format!("this HEIC file uses a feature the pure-Rust decoder does not support: {what}"),
        )
        .with_hint("convert it with the native plugin build, or another tool, first"),
        heifer::Error::Unsupported(what) => OxiError::unsupported(
            "E-IMAGE-AVIF-DECODE-UNSUPPORTED",
            format!("this AVIF file uses a feature the pure-Rust decoder does not support: {what}"),
        )
        .with_hint("convert it with the native plugin build, or another tool, first"),
        heifer::Error::Cancelled => OxiError::cancelled(),
        other => crate::util::corrupt(format, other),
    }
}

fn decode_heif(ctx: &Ctx, format: FormatId, data: &[u8]) -> Result<Raster> {
    #[cfg(not(feature = "heic"))]
    if format == HEIC {
        return Err(OxiError::unsupported(
            "E-IMAGE-HEIC-DISABLED",
            "HEIC decoding is disabled in the default build (HEVC is patent-encumbered)",
        )
        .with_hint("rebuild with `--features heic` to enable HEIC decoding"));
    }
    let opts = heifer::Options::new()
        .with_max_pixels(ctx.limits.max_pixels)
        .with_max_threads(1);
    let meta = heifer::read_metadata(data).map_err(|e| heif_err(format, e))?;
    ctx.check_cancelled()?;
    let img = if meta.icc_profile.is_some() {
        heifer::decode_with_options(data, &opts)
    } else {
        heifer::decode_srgb_with_options(data, &opts)
    }
    .map_err(|e| heif_err(format, e))?;
    let (w, h) = (img.width, img.height);
    ctx.limits.check_pixels(w, h, 1)?;
    let px = usize::try_from(u64::from(w) * u64::from(h))
        .map_err(|_| OxiError::limit("pixels", "image too large"))?;
    if img.data.len() != px.saturating_mul(4) {
        return Err(crate::util::corrupt(
            format,
            "decoded size does not match the header",
        ));
    }
    let bd = u32::from(img.bit_depth.clamp(1, 16));
    let channels = if img.has_alpha { 4 } else { 3 };
    let (pf, data) = if bd <= 8 {
        let pf = if img.has_alpha {
            PixelFormat::Rgba8
        } else {
            PixelFormat::Rgb8
        };
        let mut out = Vec::with_capacity(px * channels);
        for p in img.data.as_chunks::<4>().0 {
            for &s in &p[..channels] {
                out.push(u8::try_from(s.min(255)).unwrap_or(255));
            }
        }
        (pf, out)
    } else {
        let pf = if img.has_alpha {
            PixelFormat::Rgba16
        } else {
            PixelFormat::Rgb16
        };
        let max = (1u32 << bd) - 1;
        let mut out = Vec::with_capacity(px * channels * 2);
        for p in img.data.as_chunks::<4>().0 {
            for &s in &p[..channels] {
                let v = (u32::from(s).min(max) * 65535 + max / 2) / max;
                out.extend_from_slice(&(v.min(65535) as u16).to_ne_bytes());
            }
        }
        (pf, out)
    };
    let meta = Meta {
        icc: meta.icc_profile,
        exif: meta.exif,
        xmp: meta.xmp,
    };
    Ok(raster_from(
        w,
        h,
        pf,
        vec![Frame { data, delay_ms: 0 }],
        meta,
        0,
    ))
}

// ---------------------------------------------------------------- tools

/// `image.decode.<format>`.
pub(crate) struct DecodeTool {
    pub id: &'static str,
    pub format: FormatId,
    pub summary: &'static str,
}

/// All decoders.
pub(crate) const DECODERS: &[DecodeTool] = &[
    DecodeTool {
        id: "image.decode.png",
        format: PNG,
        summary: "Decode PNG and APNG to a raster",
    },
    DecodeTool {
        id: "image.decode.jpeg",
        format: JPEG,
        summary: "Decode JPEG to a raster",
    },
    DecodeTool {
        id: "image.decode.webp",
        format: WEBP,
        summary: "Decode still and animated WebP to a raster",
    },
    DecodeTool {
        id: "image.decode.gif",
        format: GIF,
        summary: "Decode still and animated GIF to a raster",
    },
    DecodeTool {
        id: "image.decode.tiff",
        format: TIFF,
        summary: "Decode the first page of a TIFF to a raster",
    },
    DecodeTool {
        id: "image.decode.bmp",
        format: BMP,
        summary: "Decode BMP to a raster",
    },
    DecodeTool {
        id: "image.decode.ico",
        format: ICO,
        summary: "Decode the largest icon of an ICO to a raster",
    },
    DecodeTool {
        id: "image.decode.qoi",
        format: QOI,
        summary: "Decode QOI to a raster",
    },
    DecodeTool {
        id: "image.decode.avif",
        format: AVIF,
        summary: "Decode AVIF to a raster (pure-Rust AV1)",
    },
    #[cfg(feature = "heic")]
    DecodeTool {
        id: "image.decode.heic",
        format: HEIC,
        summary: "Decode HEIC/HEIF to a raster (pure-Rust HEVC)",
    },
    DecodeTool {
        id: "image.decode.svg",
        format: SVG,
        summary: "Render SVG to a raster; never fetches external resources",
    },
];

impl Tool for DecodeTool {
    fn id(&self) -> &'static str {
        self.id
    }
    fn summary(&self) -> &'static str {
        self.summary
    }
    fn signature(&self) -> Signature {
        Signature::decode(self.format, IrKind::Raster)
    }
    fn options(&self) -> &'static OptionSchema {
        if self.format == SVG {
            crate::svg::SvgOpts::schema()
        } else {
            &oxi_core::options::NO_OPTIONS
        }
    }
    fn estimate(&self, _probe: Option<&ProbeReport>) -> Cost {
        // SVG rasterisation loses the vector form.
        if self.format == SVG {
            Cost::LOSSY
        } else {
            Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let blob = crate::single(inputs)?.into_blob()?;
        let svg = if self.format == SVG {
            crate::svg::SvgOpts::from_options(opts)?
        } else {
            crate::svg::SvgOpts::default()
        };
        Ok(vec![
            decode_with(ctx, self.format, &blob.data, &svg)?.into(),
        ])
    }
}
