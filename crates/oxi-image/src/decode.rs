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
    if format == SVG {
        return decode_svg(ctx, data, svg);
    }
    let dec = decoder_for(format).ok_or_else(|| {
        if format == AVIF || format == HEIC {
            crate::util::not_built(format, "avif")
        } else {
            OxiError::unsupported("E-IMAGE-FORMAT", format!("no image decoder for `{format}`"))
        }
    })?;
    decode_using(ctx, format, data, dec)
}

/// SVG to raster (the `svg` feature).
fn decode_svg(ctx: &Ctx, data: &[u8], svg: &crate::svg::SvgOpts) -> Result<Raster> {
    ctx.limits.check_input(data.len() as u64)?;
    #[cfg(feature = "svg")]
    return crate::svg::render(ctx, data, svg);
    #[cfg(not(feature = "svg"))]
    {
        let _ = svg;
        Err(crate::util::not_built(SVG, "svg"))
    }
}

/// One format's decoder, called by [`decode_using`] after the header checks.
pub(crate) type DecodeFn = fn(&Ctx, &[u8], &HeaderInfo) -> Result<Raster>;

/// The decoder for a raster format compiled into this build (not SVG).
fn decoder_for(format: FormatId) -> Option<DecodeFn> {
    Some(match format {
        f if f == PNG => dec_png,
        f if f == JPEG => dec_jpeg,
        f if f == GIF => dec_gif,
        f if f == WEBP => dec_webp,
        f if f == TIFF => dec_tiff,
        f if f == BMP => dec_bmp,
        f if f == ICO => dec_ico,
        f if f == QOI => dec_qoi,
        f if f == crate::legacy::PSD => crate::legacy::decode_psd,
        f if f == crate::legacy::TGA => dec_tga,
        f if f == crate::legacy::PNM => dec_pnm,
        #[cfg(feature = "avif")]
        f if f == AVIF => dec_avif,
        #[cfg(feature = "avif")]
        f if f == HEIC => dec_heic,
        _ => return None,
    })
}

/// Decode with a given decoder: header scan and pixel limit first, then the
/// common clean-up (DPI from the header, grey colour space, EXIF prefix).
pub(crate) fn decode_using(
    ctx: &Ctx,
    format: FormatId,
    data: &[u8],
    dec: DecodeFn,
) -> Result<Raster> {
    ctx.limits.check_input(data.len() as u64)?;
    let info = header::scan(format, data)?;
    ctx.limits
        .check_pixels(info.width, info.height, info.frames)?;
    let raster = dec(ctx, data, &info)?;
    finish(raster, &info)
}

/// The common clean-up after a decoder: DPI from the header, grey colour
/// space, EXIF without its `Exif\0\0` prefix, and a final validation.
fn finish(mut raster: Raster, info: &HeaderInfo) -> Result<Raster> {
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

fn dec_png(ctx: &Ctx, data: &[u8], info: &HeaderInfo) -> Result<Raster> {
    decode_png(ctx, data, info)
}

fn dec_jpeg(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    // The JPEG decoder fills a cut-off scan with grey; a missing EOI
    // marker after the scan is the reliable sign of truncation.
    let sos = data.windows(2).position(|w| w == [0xFF, 0xDA]);
    let eoi = data.windows(2).rposition(|w| w == [0xFF, 0xD9]);
    if !matches!((sos, eoi), (Some(s), Some(e)) if e > s) {
        return Err(crate::util::truncated(JPEG));
    }
    let dec =
        image::codecs::jpeg::JpegDecoder::new(Cursor::new(data)).map_err(|e| image_err(JPEG, e))?;
    still(ctx, JPEG, dec)
}

fn dec_gif(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    decode_gif(ctx, data)
}

fn dec_webp(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    decode_webp(ctx, data)
}

fn dec_tiff(ctx: &Ctx, data: &[u8], info: &HeaderInfo) -> Result<Raster> {
    let dec =
        image::codecs::tiff::TiffDecoder::new(Cursor::new(data)).map_err(|e| image_err(TIFF, e))?;
    if info.frames > 1 {
        ctx.warn(
            "W-IMAGE-PAGES-SKIPPED",
            format!(
                "the TIFF has {} pages; only the first is decoded",
                info.frames
            ),
        );
    }
    still(ctx, TIFF, dec)
}

fn dec_bmp(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    let dec =
        image::codecs::bmp::BmpDecoder::new(Cursor::new(data)).map_err(|e| image_err(BMP, e))?;
    still(ctx, BMP, dec)
}

fn dec_ico(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    let dec =
        image::codecs::ico::IcoDecoder::new(Cursor::new(data)).map_err(|e| image_err(ICO, e))?;
    still(ctx, ICO, dec)
}

fn dec_qoi(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    let dec =
        image::codecs::qoi::QoiDecoder::new(Cursor::new(data)).map_err(|e| image_err(QOI, e))?;
    still(ctx, QOI, dec)
}

fn dec_tga(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    let f = crate::legacy::TGA;
    let dec =
        image::codecs::tga::TgaDecoder::new(Cursor::new(data)).map_err(|e| image_err(f, e))?;
    still(ctx, f, dec)
}

fn dec_pnm(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    let f = crate::legacy::PNM;
    let dec =
        image::codecs::pnm::PnmDecoder::new(Cursor::new(data)).map_err(|e| image_err(f, e))?;
    still(ctx, f, dec)
}

#[cfg(feature = "avif")]
fn dec_avif(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    decode_heif(ctx, AVIF, data)
}

#[cfg(feature = "avif")]
fn dec_heic(ctx: &Ctx, data: &[u8], _: &HeaderInfo) -> Result<Raster> {
    decode_heif(ctx, HEIC, data)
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
fn collect_frames(
    ctx: &Ctx,
    format: FormatId,
    w: u32,
    h: u32,
    expected: u32,
    frames: impl Iterator<Item = image::ImageResult<image::Frame>>,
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

/// Only the first frame of a GIF, for a still target: the pixel limit applies
/// to that one frame, not to the whole animation, and later frames are never
/// decoded. Returns the frame count from the header too.
pub(crate) fn decode_gif_first_frame(ctx: &Ctx, data: &[u8]) -> Result<(Raster, u32)> {
    ctx.limits.check_input(data.len() as u64)?;
    let info = header::scan(GIF, data)?;
    ctx.limits.check_pixels(info.width, info.height, 1)?;
    let mut dec =
        image::codecs::gif::GifDecoder::new(Cursor::new(data)).map_err(|e| image_err(GIF, e))?;
    let (w, h) = dec.dimensions();
    ctx.limits.check_pixels(w, h, 1)?;
    dec.set_limits(image_limits(ctx, w, h))
        .map_err(|e| image_err(GIF, e))?;
    let meta = read_meta(ctx, &mut dec);
    let frames = collect_frames(ctx, GIF, w, h, 1, dec.into_frames().take(1))?;
    let raster = raster_from(w, h, PixelFormat::Rgba8, frames, meta, 0);
    Ok((finish(raster, &info)?, info.frames))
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

#[cfg(feature = "avif")]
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

#[cfg(feature = "avif")]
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

/// `image.decode.<format>`. Each raster decoder holds its own function, so
/// a build that registers only some decoders links only those; SVG has none
/// (`dec: None`) and is rendered by [`decode_with`].
#[derive(Clone, Copy)]
pub(crate) struct DecodeTool {
    pub id: &'static str,
    pub format: FormatId,
    pub summary: &'static str,
    pub dec: Option<DecodeFn>,
}

/// The PNG decoder tool.
pub(crate) const PNG_DECODER: DecodeTool = DecodeTool {
    id: "image.decode.png",
    format: PNG,
    summary: "Decode PNG and APNG to a raster",
    dec: Some(dec_png),
};

/// The JPEG decoder tool.
pub(crate) const JPEG_DECODER: DecodeTool = DecodeTool {
    id: "image.decode.jpeg",
    format: JPEG,
    summary: "Decode JPEG to a raster",
    dec: Some(dec_jpeg),
};

/// The WEBP decoder tool.
pub(crate) const WEBP_DECODER: DecodeTool = DecodeTool {
    id: "image.decode.webp",
    format: WEBP,
    summary: "Decode still and animated WebP to a raster",
    dec: Some(dec_webp),
};

/// The AVIF decoder tool.
#[cfg(feature = "avif")]
pub(crate) const AVIF_DECODER: DecodeTool = DecodeTool {
    id: "image.decode.avif",
    format: AVIF,
    summary: "Decode AVIF to a raster (pure-Rust AV1)",
    dec: Some(dec_avif),
};

/// The SVG decoder tool.
#[cfg(feature = "svg")]
pub(crate) const SVG_DECODER: DecodeTool = DecodeTool {
    id: "image.decode.svg",
    format: SVG,
    summary: "Render SVG to a raster; never fetches external resources",
    dec: None,
};

/// All decoders.
pub(crate) const DECODERS: &[DecodeTool] = &[
    PNG_DECODER,
    JPEG_DECODER,
    WEBP_DECODER,
    DecodeTool {
        id: "image.decode.gif",
        format: GIF,
        summary: "Decode still and animated GIF to a raster",
        dec: Some(dec_gif),
    },
    DecodeTool {
        id: "image.decode.tiff",
        format: TIFF,
        summary: "Decode the first page of a TIFF to a raster",
        dec: Some(dec_tiff),
    },
    DecodeTool {
        id: "image.decode.bmp",
        format: BMP,
        summary: "Decode BMP to a raster",
        dec: Some(dec_bmp),
    },
    DecodeTool {
        id: "image.decode.ico",
        format: ICO,
        summary: "Decode the largest icon of an ICO to a raster",
        dec: Some(dec_ico),
    },
    DecodeTool {
        id: "image.decode.qoi",
        format: QOI,
        summary: "Decode QOI to a raster",
        dec: Some(dec_qoi),
    },
    DecodeTool {
        id: "image.decode.psd",
        format: crate::legacy::PSD,
        summary: "Decode the flattened image of a Photoshop file (PSD) to a raster",
        dec: Some(crate::legacy::decode_psd),
    },
    DecodeTool {
        id: "image.decode.tga",
        format: crate::legacy::TGA,
        summary: "Decode TGA to a raster",
        dec: Some(dec_tga),
    },
    DecodeTool {
        id: "image.decode.pnm",
        format: crate::legacy::PNM,
        summary: "Decode Netpbm (PBM, PGM, PPM, PAM) to a raster",
        dec: Some(dec_pnm),
    },
    #[cfg(feature = "avif")]
    AVIF_DECODER,
    #[cfg(feature = "heic")]
    DecodeTool {
        id: "image.decode.heic",
        format: HEIC,
        summary: "Decode HEIC/HEIF to a raster (pure-Rust HEVC)",
        dec: Some(dec_heic),
    },
    #[cfg(feature = "svg")]
    SVG_DECODER,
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
        let raster = match self.dec {
            Some(dec) => decode_using(ctx, self.format, &blob.data, dec)?,
            None => decode_svg(ctx, &blob.data, &svg)?,
        };
        Ok(vec![raster.into()])
    }
}
