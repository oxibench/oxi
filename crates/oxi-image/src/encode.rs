//! Encoders: `Raster` to every writable image format, carrying ICC, EXIF,
//! XMP and DPI wherever the format can hold them.

use crate::container::{self, Edit, MetaEdit, vp8x_flags, webp_chunk, webp_riff};
use crate::raster::{self, convert_format, is_deep, is_gray, validate};
use crate::util::{encode_err, image_err};
use image::{ExtendedColorType, ImageEncoder};
use oxi_core::ToolOptions;
use oxi_core::format::{AVIF, BMP, GIF, ICO, JPEG, PNG, QOI, TIFF, WEBP};
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{
    Blob, Cost, Ctx, FormatId, IrKind, OptionSchema, Options, OxiError, ProbeReport, Result,
    Signature, Tool, Value,
};
use std::borrow::Cow;
use std::io::Cursor;

/// Compression effort for lossless encoders.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Effort {
    Fast,
    #[default]
    Default,
    Best,
}

/// Encoder parameters.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Params {
    /// 1 to 100 for lossy encoders; `None` means the encoder default.
    pub quality: Option<u8>,
    pub effort: Effort,
    /// AVIF speed, 1 (slow) to 10 (fast).
    #[cfg_attr(not(feature = "avif"), allow(dead_code))]
    pub speed: Option<u8>,
}

/// Formats this crate can write.
pub(crate) const WRITABLE: &[FormatId] = &[
    PNG,
    JPEG,
    WEBP,
    GIF,
    TIFF,
    BMP,
    ICO,
    QOI,
    #[cfg(feature = "avif")]
    AVIF,
];

/// Whether the format's encoder is lossy at any setting.
pub(crate) fn is_lossy(format: FormatId) -> bool {
    format == JPEG || format == AVIF || format == GIF
}

/// Default quality of lossy encoders.
fn default_quality(format: FormatId) -> u8 {
    if format == AVIF { 70 } else { 85 }
}

/// Apply `ctx.strip_metadata`: bake the orientation into the pixels, convert
/// to sRGB, then drop EXIF, XMP, ICC and DPI.
fn prepare<'a>(ctx: &Ctx, r: &'a Raster) -> Result<Cow<'a, Raster>> {
    validate(r)?;
    if !ctx.strip_metadata {
        return Ok(Cow::Borrowed(r));
    }
    let mut out = raster::auto_orient(ctx, r)?;
    if !crate::color::is_srgb(&out) {
        match crate::color::to_srgb(ctx, &out) {
            Ok(converted) => out = converted,
            Err(e) => ctx.warn(
                "W-IMAGE-ICC-DROPPED",
                format!(
                    "the ICC profile was dropped without conversion: {}",
                    e.message
                ),
            ),
        }
    }
    out.icc = None;
    out.exif = None;
    out.xmp = None;
    out.dpi = None;
    Ok(Cow::Owned(out))
}

fn first_frame_only(ctx: &Ctx, r: &Raster, format: FormatId) -> Raster {
    let mut out = r.clone();
    if out.frames.len() > 1 {
        ctx.warn(
            "W-IMAGE-FRAMES-DROPPED",
            format!(
                "{} holds one frame; {} later frames were dropped",
                format.as_str().to_uppercase(),
                out.frames.len() - 1
            ),
        );
        out.frames.truncate(1);
    }
    out
}

fn reduce_depth(ctx: &Ctx, r: &Raster, format: FormatId) -> Result<Raster> {
    if is_deep(r.format) {
        ctx.warn(
            "W-IMAGE-DEPTH-REDUCED",
            format!(
                "{} holds 8 bits per sample; the image was reduced from {} bits",
                format.as_str().to_uppercase(),
                r.format.bytes_per_sample() * 8
            ),
        );
        convert_format(ctx, r, raster::to_8bit(r.format))
    } else {
        Ok(r.clone())
    }
}

fn warn_dropped(ctx: &Ctx, r: &Raster, format: FormatId, exif: bool, icc: bool, xmp: bool) {
    let mut lost = Vec::new();
    if exif && r.exif.is_some() {
        lost.push("EXIF");
    }
    if icc && r.icc.is_some() {
        lost.push("ICC profile");
    }
    if xmp && r.xmp.is_some() {
        lost.push("XMP");
    }
    if !lost.is_empty() {
        ctx.warn(
            "W-IMAGE-METADATA-DROPPED",
            format!(
                "{} cannot carry {}; it was dropped",
                format.as_str().to_uppercase(),
                lost.join(", ")
            ),
        );
    }
}

fn check_max(format: FormatId, r: &Raster, max: u32) -> Result<()> {
    if r.width > max || r.height > max {
        return Err(OxiError::unsupported(
            "E-IMAGE-TOO-LARGE",
            format!(
                "{} images are at most {max}x{max}; this one is {}x{}",
                format.as_str().to_uppercase(),
                r.width,
                r.height
            ),
        )
        .with_hint("resize it first with `image.resize`"));
    }
    Ok(())
}

/// Encode a raster.
pub(crate) fn encode(ctx: &Ctx, r: &Raster, format: FormatId, p: &Params) -> Result<Vec<u8>> {
    let r = prepare(ctx, r)?;
    let r = r.as_ref();
    match format {
        f if f == PNG => encode_png(ctx, r, p),
        f if f == JPEG => encode_jpeg(ctx, r, p),
        f if f == WEBP => encode_webp(ctx, r, p),
        f if f == GIF => encode_gif(ctx, r),
        f if f == TIFF => encode_tiff(ctx, r, p),
        f if f == BMP => encode_bmp(ctx, r),
        f if f == ICO => encode_ico(ctx, std::slice::from_ref(r)),
        f if f == QOI => encode_qoi(ctx, r),
        #[cfg(feature = "avif")]
        f if f == AVIF => encode_avif(ctx, r, p),
        #[cfg(not(feature = "avif"))]
        f if f == AVIF => Err(crate::util::not_built(AVIF, "avif")),
        other => Err(OxiError::unsupported(
            "E-IMAGE-NO-ENCODER",
            format!("this build cannot write `{other}` images"),
        )
        .with_hint(format!(
            "writable image formats: {}",
            WRITABLE
                .iter()
                .map(|f| f.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ))),
    }
}

fn exif_bytes(r: &Raster) -> Option<Vec<u8>> {
    r.exif
        .as_deref()
        .map(|e| crate::exifutil::without_prefix(e).to_vec())
}

// ---------------------------------------------------------------- PNG

fn to_be16(data: &[u8]) -> Vec<u8> {
    data.as_chunks::<2>()
        .0
        .iter()
        .flat_map(|c| u16::from_ne_bytes([c[0], c[1]]).to_be_bytes())
        .collect()
}

fn encode_png(ctx: &Ctx, r: &Raster, p: &Params) -> Result<Vec<u8>> {
    let r = match r.format {
        PixelFormat::RgbF32 => convert_format(ctx, r, PixelFormat::Rgb16)?,
        PixelFormat::RgbaF32 => convert_format(ctx, r, PixelFormat::Rgba16)?,
        _ => r.clone(),
    };
    let (color, depth) = match r.format {
        PixelFormat::L8 => (png::ColorType::Grayscale, png::BitDepth::Eight),
        PixelFormat::La8 => (png::ColorType::GrayscaleAlpha, png::BitDepth::Eight),
        PixelFormat::Rgb8 => (png::ColorType::Rgb, png::BitDepth::Eight),
        PixelFormat::Rgba8 => (png::ColorType::Rgba, png::BitDepth::Eight),
        PixelFormat::L16 => (png::ColorType::Grayscale, png::BitDepth::Sixteen),
        PixelFormat::La16 => (png::ColorType::GrayscaleAlpha, png::BitDepth::Sixteen),
        PixelFormat::Rgb16 => (png::ColorType::Rgb, png::BitDepth::Sixteen),
        _ => (png::ColorType::Rgba, png::BitDepth::Sixteen),
    };
    let mut info = png::Info::with_size(r.width, r.height);
    info.color_type = color;
    info.bit_depth = depth;
    let exif = exif_bytes(&r);
    info.icc_profile = r.icc.as_deref().map(Cow::Borrowed);
    info.exif_metadata = exif.as_deref().map(Cow::Borrowed);
    info.pixel_dims = r.dpi.map(|(x, y)| png::PixelDimensions {
        xppu: (f64::from(x) / 0.0254).round() as u32,
        yppu: (f64::from(y) / 0.0254).round() as u32,
        unit: png::Unit::Meter,
    });
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::with_info(&mut out, info).map_err(|e| encode_err(PNG, e))?;
        enc.set_compression(match p.effort {
            Effort::Fast => png::Compression::Fast,
            Effort::Default => png::Compression::Balanced,
            Effort::Best => png::Compression::High,
        });
        let animated = r.frames.len() > 1;
        if animated {
            let n = u32::try_from(r.frames.len())
                .map_err(|_| OxiError::limit("pixels", "too many frames"))?;
            enc.set_animated(n, r.loop_count)
                .map_err(|e| encode_err(PNG, e))?;
        }
        let mut writer = enc.write_header().map_err(|e| encode_err(PNG, e))?;
        if let Some(xmp) = &r.xmp {
            writer
                .write_chunk(
                    png::chunk::ChunkType(*b"iTXt"),
                    &container::png_xmp_payload(xmp),
                )
                .map_err(|e| encode_err(PNG, e))?;
        }
        let total = r.frames.len() as u64;
        for (i, f) in r.frames.iter().enumerate() {
            ctx.check_cancelled()?;
            if animated {
                let delay = u16::try_from(f.delay_ms).unwrap_or(u16::MAX);
                writer
                    .set_frame_delay(delay, 1000)
                    .map_err(|e| encode_err(PNG, e))?;
            }
            let data = if depth == png::BitDepth::Sixteen {
                Cow::Owned(to_be16(&f.data))
            } else {
                Cow::Borrowed(&f.data[..])
            };
            writer
                .write_image_data(&data)
                .map_err(|e| encode_err(PNG, e))?;
            ctx.progress(i as u64 + 1, total, "frame");
        }
        writer.finish().map_err(|e| encode_err(PNG, e))?;
    }
    Ok(out)
}

// ---------------------------------------------------------------- JPEG

fn encode_jpeg(ctx: &Ctx, r: &Raster, p: &Params) -> Result<Vec<u8>> {
    check_max(JPEG, r, 65_535)?;
    let mut r = first_frame_only(ctx, r, JPEG);
    if r.format.has_alpha() {
        ctx.warn(
            "W-IMAGE-ALPHA-DROPPED",
            "JPEG has no transparency; the image was flattened onto white",
        );
        r = raster::flatten(ctx, &r, [255, 255, 255, 255])?;
    }
    r = reduce_depth(ctx, &r, JPEG)?;
    let (r, ct) = if is_gray(r.format) {
        (r, ExtendedColorType::L8)
    } else {
        (
            convert_format(ctx, &r, PixelFormat::Rgb8)?,
            ExtendedColorType::Rgb8,
        )
    };
    let q = p.quality.unwrap_or(default_quality(JPEG)).clamp(1, 100);
    let mut buf = Vec::new();
    {
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, q);
        if let Some((x, y)) = r.dpi {
            enc.set_pixel_density(image::codecs::jpeg::PixelDensity {
                density: (
                    x.round().clamp(1.0, 65535.0) as u16,
                    y.round().clamp(1.0, 65535.0) as u16,
                ),
                unit: image::codecs::jpeg::PixelDensityUnit::Inches,
            });
        }
        let data = r
            .frames
            .first()
            .map(|f| &f.data[..])
            .ok_or_else(|| OxiError::internal("raster without frames"))?;
        enc.encode(data, r.width, r.height, ct)
            .map_err(|e| image_err(JPEG, e))?;
    }
    let edit = MetaEdit {
        exif: exif_bytes(&r).map_or(Edit::Keep, Edit::Set),
        xmp: r.xmp.as_ref().map_or(Edit::Keep, |x| Edit::Set(x.to_vec())),
        icc: r.icc.as_ref().map_or(Edit::Keep, |x| Edit::Set(x.to_vec())),
        text: false,
    };
    if edit.exif == Edit::Keep && edit.xmp == Edit::Keep && edit.icc == Edit::Keep {
        return Ok(buf);
    }
    container::rewrite(ctx, JPEG, &buf, &edit)
}

// ---------------------------------------------------------------- WebP

/// Encode one RGBA8/RGB8 frame to a VP8L bitstream.
fn vp8l(data: &[u8], w: u32, h: u32, alpha: bool) -> Result<Vec<u8>> {
    let mut riff = Vec::new();
    let ct = if alpha {
        image_webp::ColorType::Rgba8
    } else {
        image_webp::ColorType::Rgb8
    };
    image_webp::WebPEncoder::new(&mut riff)
        .encode(data, w, h, ct)
        .map_err(|e| encode_err(WEBP, e))?;
    let chunks = crate::header::webp_chunks(&riff)
        .ok_or_else(|| OxiError::internal("WebP encoder produced an invalid file"))?;
    let (_, start, len) = chunks
        .into_iter()
        .find(|(t, _, _)| t == b"VP8L")
        .ok_or_else(|| OxiError::internal("WebP encoder produced no VP8L chunk"))?;
    riff.get(start..start + len)
        .map(<[u8]>::to_vec)
        .ok_or_else(|| OxiError::internal("WebP encoder produced a short chunk"))
}

fn encode_webp_lossy(ctx: &Ctx, r: &Raster, quality: u8) -> Result<Vec<u8>> {
    check_max(WEBP, r, 16_384)?;
    let r = reduce_depth(ctx, r, WEBP)?;
    let alpha = r.format.has_alpha();
    let target = if alpha {
        PixelFormat::Rgba8
    } else {
        PixelFormat::Rgb8
    };
    let r = convert_format(ctx, &r, target)?;
    let data = r
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .ok_or_else(|| OxiError::internal("raster without frames"))?;
    let mut buf = Vec::new();
    let mut enc = image_webp::WebPEncoder::new(&mut buf);
    let mut params = image_webp::EncoderParams::default();
    params.use_lossy = true;
    params.lossy_quality = quality.clamp(1, 100);
    enc.set_params(params);
    if let Some(icc) = &r.icc {
        enc.set_icc_profile(icc.to_vec());
    }
    if let Some(exif) = exif_bytes(&r) {
        enc.set_exif_metadata(exif);
    }
    if let Some(xmp) = &r.xmp {
        enc.set_xmp_metadata(xmp.to_vec());
    }
    let ct = if alpha {
        image_webp::ColorType::Rgba8
    } else {
        image_webp::ColorType::Rgb8
    };
    ctx.check_cancelled()?;
    enc.encode(data, r.width, r.height, ct)
        .map_err(|e| encode_err(WEBP, e))?;
    Ok(buf)
}

fn encode_webp(ctx: &Ctx, r: &Raster, p: &Params) -> Result<Vec<u8>> {
    if r.frames.len() > 1 && p.quality.is_some() {
        ctx.warn(
            "W-IMAGE-WEBP-ANIM-LOSSLESS",
            "animated WebP is written losslessly; `quality` applies to a still image",
        );
    } else if let Some(q) = p.quality {
        return encode_webp_lossy(ctx, r, q);
    }
    check_max(WEBP, r, 16_384)?;
    let r = reduce_depth(ctx, r, WEBP)?;
    let alpha = r.format.has_alpha();
    let target = if alpha {
        PixelFormat::Rgba8
    } else {
        PixelFormat::Rgb8
    };
    let r = convert_format(ctx, &r, target)?;
    let animated = r.frames.len() > 1;
    let exif = exif_bytes(&r);
    let mut flags = 0u8;
    if r.icc.is_some() {
        flags |= vp8x_flags::ICC;
    }
    if alpha {
        flags |= vp8x_flags::ALPHA;
    }
    if exif.is_some() {
        flags |= vp8x_flags::EXIF;
    }
    if r.xmp.is_some() {
        flags |= vp8x_flags::XMP;
    }
    if animated {
        flags |= vp8x_flags::ANIM;
    }
    let mut body = Vec::new();
    let extended = flags & !vp8x_flags::ALPHA != 0;
    if extended {
        webp_chunk(
            &mut body,
            b"VP8X",
            &container::vp8x(flags, r.width, r.height),
        )?;
        if let Some(icc) = &r.icc {
            webp_chunk(&mut body, b"ICCP", icc)?;
        }
    }
    let total = r.frames.len() as u64;
    if animated {
        let loops = u16::try_from(r.loop_count).unwrap_or(u16::MAX);
        let mut anim = vec![0u8; 4];
        anim.extend_from_slice(&loops.to_le_bytes());
        webp_chunk(&mut body, b"ANIM", &anim)?;
        for (i, f) in r.frames.iter().enumerate() {
            ctx.check_cancelled()?;
            let bits = vp8l(&f.data, r.width, r.height, alpha)?;
            let mut anmf = Vec::with_capacity(bits.len() + 32);
            anmf.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
            let w = (r.width - 1).to_le_bytes();
            let h = (r.height - 1).to_le_bytes();
            anmf.extend_from_slice(&[w[0], w[1], w[2], h[0], h[1], h[2]]);
            let d = f.delay_ms.min(0xFF_FFFF).to_le_bytes();
            anmf.extend_from_slice(&[d[0], d[1], d[2]]);
            // Do not blend: each frame is a full canvas. No disposal.
            anmf.push(0x02);
            webp_chunk(&mut anmf, b"VP8L", &bits)?;
            webp_chunk(&mut body, b"ANMF", &anmf)?;
            ctx.progress(i as u64 + 1, total, "frame");
        }
    } else {
        let data = r
            .frames
            .first()
            .map(|f| &f.data[..])
            .ok_or_else(|| OxiError::internal("raster without frames"))?;
        webp_chunk(&mut body, b"VP8L", &vp8l(data, r.width, r.height, alpha)?)?;
    }
    if extended {
        if let Some(exif) = &exif {
            webp_chunk(&mut body, b"EXIF", exif)?;
        }
        if let Some(xmp) = &r.xmp {
            webp_chunk(&mut body, b"XMP ", xmp)?;
        }
    }
    webp_riff(body)
}

// ---------------------------------------------------------------- GIF

fn encode_gif(ctx: &Ctx, r: &Raster) -> Result<Vec<u8>> {
    check_max(GIF, r, 65_535)?;
    warn_dropped(ctx, r, GIF, true, true, true);
    let r = convert_format(ctx, r, PixelFormat::Rgba8)?;
    let mut out = Vec::new();
    {
        let mut enc = image::codecs::gif::GifEncoder::new_with_speed(&mut out, 10);
        if r.frames.len() > 1 {
            let repeat = match u16::try_from(r.loop_count) {
                Ok(0) => image::codecs::gif::Repeat::Infinite,
                Ok(n) => image::codecs::gif::Repeat::Finite(n),
                Err(_) => image::codecs::gif::Repeat::Infinite,
            };
            enc.set_repeat(repeat).map_err(|e| image_err(GIF, e))?;
        }
        let total = r.frames.len() as u64;
        for (i, f) in r.frames.iter().enumerate() {
            ctx.check_cancelled()?;
            let buf = image::RgbaImage::from_raw(r.width, r.height, f.data.clone())
                .ok_or_else(|| OxiError::internal("frame size mismatch"))?;
            let frame = image::Frame::from_parts(
                buf,
                0,
                0,
                image::Delay::from_numer_denom_ms(f.delay_ms, 1),
            );
            enc.encode_frame(frame).map_err(|e| image_err(GIF, e))?;
            ctx.progress(i as u64 + 1, total, "frame");
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- TIFF

fn tiff_err(e: tiff::TiffError) -> OxiError {
    encode_err(TIFF, e)
}

fn write_tiff_page<C>(
    enc: &mut tiff::encoder::TiffEncoder<&mut Cursor<Vec<u8>>>,
    r: &Raster,
    data: &[C::Inner],
    first: bool,
) -> Result<()>
where
    C: tiff::encoder::colortype::ColorType,
    [C::Inner]: tiff::encoder::TiffValue,
{
    let mut img = enc.new_image::<C>(r.width, r.height).map_err(tiff_err)?;
    if first {
        if let Some(icc) = &r.icc {
            img.encoder()
                .write_tag(tiff::tags::Tag::IccProfile, &icc[..])
                .map_err(tiff_err)?;
        }
        if let Some(xmp) = &r.xmp {
            img.encoder()
                .write_tag(tiff::tags::Tag::Unknown(700), &xmp[..])
                .map_err(tiff_err)?;
        }
    }
    if let Some((x, y)) = r.dpi {
        let rat = |v: f32| tiff::encoder::Rational {
            n: (f64::from(v) * 100.0)
                .round()
                .clamp(1.0, f64::from(u32::MAX)) as u32,
            d: 100,
        };
        img.resolution_unit(tiff::tags::ResolutionUnit::Inch);
        img.x_resolution(rat(x));
        img.y_resolution(rat(y));
    }
    img.write_data(data).map_err(tiff_err)
}

fn u16s(d: &[u8]) -> Vec<u16> {
    d.as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_ne_bytes([c[0], c[1]]))
        .collect()
}

fn f32s(d: &[u8]) -> Vec<f32> {
    d.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_ne_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

fn encode_tiff(ctx: &Ctx, r: &Raster, p: &Params) -> Result<Vec<u8>> {
    use tiff::encoder::colortype as ct;
    if r.exif.is_some() {
        ctx.warn(
            "W-IMAGE-METADATA-DROPPED",
            "writing EXIF into TIFF is not supported yet; it was dropped",
        );
    }
    let r = match r.format {
        PixelFormat::La8 => convert_format(ctx, r, PixelFormat::Rgba8)?,
        PixelFormat::La16 => convert_format(ctx, r, PixelFormat::Rgba16)?,
        _ => r.clone(),
    };
    let mut cursor = Cursor::new(Vec::new());
    {
        let level = match p.effort {
            Effort::Fast => tiff::encoder::DeflateLevel::Fast,
            Effort::Default => tiff::encoder::DeflateLevel::Balanced,
            Effort::Best => tiff::encoder::DeflateLevel::Best,
        };
        let mut enc = tiff::encoder::TiffEncoder::new(&mut cursor)
            .map_err(tiff_err)?
            .with_compression(tiff::encoder::Compression::Deflate(level));
        let total = r.frames.len() as u64;
        for (i, f) in r.frames.iter().enumerate() {
            ctx.check_cancelled()?;
            let first = i == 0;
            match r.format {
                PixelFormat::L8 => write_tiff_page::<ct::Gray8>(&mut enc, &r, &f.data, first)?,
                PixelFormat::Rgb8 => write_tiff_page::<ct::RGB8>(&mut enc, &r, &f.data, first)?,
                PixelFormat::Rgba8 => write_tiff_page::<ct::RGBA8>(&mut enc, &r, &f.data, first)?,
                PixelFormat::L16 => {
                    write_tiff_page::<ct::Gray16>(&mut enc, &r, &u16s(&f.data), first)?
                }
                PixelFormat::Rgb16 => {
                    write_tiff_page::<ct::RGB16>(&mut enc, &r, &u16s(&f.data), first)?
                }
                PixelFormat::Rgba16 => {
                    write_tiff_page::<ct::RGBA16>(&mut enc, &r, &u16s(&f.data), first)?
                }
                PixelFormat::RgbF32 => {
                    write_tiff_page::<ct::RGB32Float>(&mut enc, &r, &f32s(&f.data), first)?
                }
                PixelFormat::RgbaF32 => {
                    write_tiff_page::<ct::RGBA32Float>(&mut enc, &r, &f32s(&f.data), first)?
                }
                PixelFormat::La8 | PixelFormat::La16 => {
                    return Err(OxiError::internal("gray-alpha TIFF pages were converted"));
                }
            }
            ctx.progress(i as u64 + 1, total, "page");
        }
    }
    Ok(cursor.into_inner())
}

// ---------------------------------------------------------------- BMP

fn encode_bmp(ctx: &Ctx, r: &Raster) -> Result<Vec<u8>> {
    let r = first_frame_only(ctx, r, BMP);
    warn_dropped(ctx, &r, BMP, true, true, true);
    let r = reduce_depth(ctx, &r, BMP)?;
    let ct = match r.format {
        PixelFormat::L8 => ExtendedColorType::L8,
        PixelFormat::La8 => ExtendedColorType::La8,
        PixelFormat::Rgb8 => ExtendedColorType::Rgb8,
        _ => ExtendedColorType::Rgba8,
    };
    let r = match ct {
        ExtendedColorType::Rgba8 => convert_format(ctx, &r, PixelFormat::Rgba8)?,
        _ => r,
    };
    let data = r
        .frames
        .first()
        .map(|f| &f.data[..])
        .ok_or_else(|| OxiError::internal("raster without frames"))?;
    let mut out = Vec::new();
    image::codecs::bmp::BmpEncoder::new(&mut out)
        .encode(data, r.width, r.height, ct)
        .map_err(|e| image_err(BMP, e))?;
    if let Some((x, y)) = r.dpi {
        let ppm = |v: f32| {
            ((f64::from(v) / 0.0254)
                .round()
                .clamp(0.0, f64::from(i32::MAX)) as u32)
                .to_le_bytes()
        };
        if let Some(slot) = out.get_mut(38..46) {
            slot[..4].copy_from_slice(&ppm(x));
            slot[4..].copy_from_slice(&ppm(y));
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- ICO

/// Encode one or more rasters (one per icon size) into an ICO.
pub(crate) fn encode_ico(ctx: &Ctx, rasters: &[Raster]) -> Result<Vec<u8>> {
    let mut entries = Vec::with_capacity(rasters.len());
    for r in rasters {
        let mut r = first_frame_only(ctx, r, ICO);
        if r.width > 256 || r.height > 256 {
            let (w, h) = crate::geometry::fit_within(r.width, r.height, 256, 256);
            ctx.warn(
                "W-IMAGE-RESIZED",
                format!(
                    "ICO icons are at most 256x256; the {}x{} image was scaled to {w}x{h}",
                    r.width, r.height
                ),
            );
            r = crate::geometry::resize(ctx, &r, w, h, crate::geometry::Filter::Lanczos3)?;
        }
        let r = convert_format(ctx, &r, PixelFormat::Rgba8)?;
        let data = r
            .frames
            .into_iter()
            .next()
            .map(|f| f.data)
            .ok_or_else(|| OxiError::internal("raster without frames"))?;
        entries.push((r.width, r.height, data));
    }
    let frames = entries
        .iter()
        .map(|(w, h, d)| {
            image::codecs::ico::IcoFrame::as_png(d, *w, *h, ExtendedColorType::Rgba8)
                .map_err(|e| image_err(ICO, e))
        })
        .collect::<Result<Vec<_>>>()?;
    let mut out = Vec::new();
    image::codecs::ico::IcoEncoder::new(&mut out)
        .encode_images(&frames)
        .map_err(|e| image_err(ICO, e))?;
    Ok(out)
}

// ---------------------------------------------------------------- QOI

fn encode_qoi(ctx: &Ctx, r: &Raster) -> Result<Vec<u8>> {
    let r = first_frame_only(ctx, r, QOI);
    warn_dropped(ctx, &r, QOI, true, true, true);
    let r = reduce_depth(ctx, &r, QOI)?;
    let (target, ct) = if r.format.has_alpha() {
        (PixelFormat::Rgba8, ExtendedColorType::Rgba8)
    } else {
        (PixelFormat::Rgb8, ExtendedColorType::Rgb8)
    };
    let r = convert_format(ctx, &r, target)?;
    let data = r
        .frames
        .first()
        .map(|f| &f.data[..])
        .ok_or_else(|| OxiError::internal("raster without frames"))?;
    let mut out = Vec::new();
    image::codecs::qoi::QoiEncoder::new(&mut out)
        .write_image(data, r.width, r.height, ct)
        .map_err(|e| image_err(QOI, e))?;
    Ok(out)
}

// ---------------------------------------------------------------- AVIF

#[cfg(feature = "avif")]
fn encode_avif(ctx: &Ctx, r: &Raster, p: &Params) -> Result<Vec<u8>> {
    let mut r = first_frame_only(ctx, r, AVIF);
    if !crate::color::is_srgb(&r) {
        // ravif writes sRGB/BT.601 colour info and cannot embed an ICC profile.
        match crate::color::to_srgb(ctx, &r) {
            Ok(c) => r = c,
            Err(e) => ctx.warn(
                "W-IMAGE-ICC-DROPPED",
                format!(
                    "the ICC profile was dropped without conversion: {}",
                    e.message
                ),
            ),
        }
    }
    warn_dropped(ctx, &r, AVIF, false, true, true);
    let r = reduce_depth(ctx, &r, AVIF)?;
    let q = f32::from(p.quality.unwrap_or(default_quality(AVIF)).clamp(1, 100));
    let speed = p.speed.unwrap_or(6).clamp(1, 10);
    let exif = exif_bytes(&r);
    let mut enc = ravif::Encoder::new()
        .with_quality(q)
        .with_alpha_quality(q)
        .with_speed(speed)
        .with_num_threads(Some(1));
    if let Some(e) = exif {
        enc = enc.with_exif(e);
    }
    let w = r.width as usize;
    let h = r.height as usize;
    ctx.check_cancelled()?;
    let result = if r.format.has_alpha() {
        let r = convert_format(ctx, &r, PixelFormat::Rgba8)?;
        let px: Vec<ravif::RGBA8> = r
            .frames
            .first()
            .map(|f| {
                f.data
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|c| ravif::RGBA8::new(c[0], c[1], c[2], c[3]))
                    .collect()
            })
            .unwrap_or_default();
        enc.encode_rgba(ravif::Img::new(&px[..], w, h))
    } else {
        let r = convert_format(ctx, &r, PixelFormat::Rgb8)?;
        let px: Vec<ravif::RGB8> = r
            .frames
            .first()
            .map(|f| {
                f.data
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .map(|c| ravif::RGB8::new(c[0], c[1], c[2]))
                    .collect()
            })
            .unwrap_or_default();
        enc.encode_rgb(ravif::Img::new(&px[..], w, h))
    };
    Ok(result.map_err(|e| encode_err(AVIF, e))?.avif_file)
}

// ---------------------------------------------------------------- tools

/// PNG encoder options.
#[derive(ToolOptions)]
pub(crate) struct PngOpts {
    /// Compression effort
    #[opt(default = "default", choices = ["fast", "default", "best"])]
    compression: String,
}

/// TIFF encoder options.
#[derive(ToolOptions)]
pub(crate) struct TiffOpts {
    /// Deflate compression effort
    #[opt(default = "default", choices = ["fast", "default", "best"])]
    compression: String,
}

/// JPEG encoder options.
#[derive(ToolOptions)]
pub(crate) struct JpegOpts {
    /// Quality, 1 (smallest) to 100 (best)
    #[opt(default = 85, range = 1..=100, alias = "q")]
    quality: u8,
}

/// WebP encoder options: lossless unless a quality is given.
#[derive(ToolOptions)]
pub(crate) struct WebpOpts {
    /// Lossy quality, 1 (smallest) to 100 (best); default lossless
    #[opt(range = 1..=100, alias = "q")]
    quality: Option<u8>,
}

/// AVIF encoder options.
#[cfg(feature = "avif")]
#[derive(ToolOptions)]
pub(crate) struct AvifOpts {
    /// Quality, 1 (smallest) to 100 (best)
    #[opt(default = 70, range = 1..=100, alias = "q")]
    quality: u8,
    /// Encoder speed, 1 (slowest, smallest) to 10 (fastest)
    #[opt(default = 6, range = 1..=10)]
    speed: u8,
}

fn effort(s: &str) -> Effort {
    match s {
        "fast" => Effort::Fast,
        "best" => Effort::Best,
        _ => Effort::Default,
    }
}

/// One format's encoder, called after [`prepare`].
pub(crate) type EncodeFn = fn(&Ctx, &Raster, &Params) -> Result<Vec<u8>>;

/// `image.encode.<format>`. Each tool holds its own encoder function rather
/// than going through [`encode`], so a build that registers only some
/// encoders (see `register_png_jpeg_encoders`) links only those.
#[derive(Clone, Copy)]
pub(crate) struct EncodeTool {
    pub id: &'static str,
    pub format: FormatId,
    pub summary: &'static str,
    pub enc: EncodeFn,
}

fn encode_gif_p(ctx: &Ctx, r: &Raster, _: &Params) -> Result<Vec<u8>> {
    encode_gif(ctx, r)
}
fn encode_bmp_p(ctx: &Ctx, r: &Raster, _: &Params) -> Result<Vec<u8>> {
    encode_bmp(ctx, r)
}
fn encode_ico_p(ctx: &Ctx, r: &Raster, _: &Params) -> Result<Vec<u8>> {
    encode_ico(ctx, std::slice::from_ref(r))
}
fn encode_qoi_p(ctx: &Ctx, r: &Raster, _: &Params) -> Result<Vec<u8>> {
    encode_qoi(ctx, r)
}

/// The BMP encoder tool.
pub(crate) const BMP_ENCODER: EncodeTool = EncodeTool {
    id: "image.encode.bmp",
    format: BMP,
    summary: "Encode a raster as BMP",
    enc: encode_bmp_p,
};

/// The ICO encoder tool.
pub(crate) const ICO_ENCODER: EncodeTool = EncodeTool {
    id: "image.encode.ico",
    format: ICO,
    summary: "Encode a raster as an ICO icon (at most 256x256)",
    enc: encode_ico_p,
};

/// The QOI encoder tool.
pub(crate) const QOI_ENCODER: EncodeTool = EncodeTool {
    id: "image.encode.qoi",
    format: QOI,
    summary: "Encode a raster as QOI",
    enc: encode_qoi_p,
};

/// The PNG encoder tool.
pub(crate) const PNG_ENCODER: EncodeTool = EncodeTool {
    id: "image.encode.png",
    format: PNG,
    summary: "Encode a raster as PNG (APNG for animations), keeping 16-bit, alpha, ICC, EXIF, XMP and DPI",
    enc: encode_png,
};

/// The JPEG encoder tool.
pub(crate) const JPEG_ENCODER: EncodeTool = EncodeTool {
    id: "image.encode.jpeg",
    format: JPEG,
    summary: "Encode a raster as JPEG, keeping ICC, EXIF, XMP and DPI",
    enc: encode_jpeg,
};

/// The WebP encoder tool.
pub(crate) const WEBP_ENCODER: EncodeTool = EncodeTool {
    id: "image.encode.webp",
    format: WEBP,
    summary: "Encode a raster as lossless WebP (animated for several frames)",
    enc: encode_webp,
};

/// The AVIF encoder tool.
#[cfg(feature = "avif")]
pub(crate) const AVIF_ENCODER: EncodeTool = EncodeTool {
    id: "image.encode.avif",
    format: AVIF,
    summary: "Encode a raster as AVIF with ravif",
    enc: encode_avif,
};

/// All encoders.
pub(crate) const ENCODERS: &[EncodeTool] = &[
    PNG_ENCODER,
    JPEG_ENCODER,
    WEBP_ENCODER,
    EncodeTool {
        id: "image.encode.gif",
        format: GIF,
        summary: "Encode a raster as GIF (animated for several frames)",
        enc: encode_gif_p,
    },
    EncodeTool {
        id: "image.encode.tiff",
        format: TIFF,
        summary: "Encode a raster as Deflate TIFF, one page per frame, keeping 16-bit, ICC, XMP and DPI",
        enc: encode_tiff,
    },
    BMP_ENCODER,
    ICO_ENCODER,
    QOI_ENCODER,
    #[cfg(feature = "avif")]
    AVIF_ENCODER,
];

impl EncodeTool {
    /// Encode one raster with this tool's options.
    pub(crate) fn encode_raster(&self, ctx: &Ctx, r: &Raster, opts: &Options) -> Result<Vec<u8>> {
        let p = self.params(opts)?;
        let prepared = prepare(ctx, r)?;
        (self.enc)(ctx, prepared.as_ref(), &p)
    }

    fn params(&self, opts: &Options) -> Result<Params> {
        let f = self.format;
        Ok(if f == JPEG {
            Params {
                quality: Some(JpegOpts::from_options(opts)?.quality),
                ..Params::default()
            }
        } else if f == AVIF {
            avif_params(opts)?
        } else if f == WEBP {
            Params {
                quality: WebpOpts::from_options(opts)?.quality,
                ..Params::default()
            }
        } else if f == PNG {
            Params {
                effort: effort(&PngOpts::from_options(opts)?.compression),
                ..Params::default()
            }
        } else if f == TIFF {
            Params {
                effort: effort(&TiffOpts::from_options(opts)?.compression),
                ..Params::default()
            }
        } else {
            Params::default()
        })
    }
}

#[cfg(feature = "avif")]
fn avif_params(opts: &Options) -> Result<Params> {
    let o = AvifOpts::from_options(opts)?;
    Ok(Params {
        quality: Some(o.quality),
        speed: Some(o.speed),
        ..Params::default()
    })
}

#[cfg(not(feature = "avif"))]
fn avif_params(_: &Options) -> Result<Params> {
    Err(crate::util::not_built(AVIF, "avif"))
}

fn probe_u64(probe: Option<&ProbeReport>, key: &str) -> Option<u64> {
    probe?.details.get("image")?.get(key)?.as_u64()
}

impl Tool for EncodeTool {
    fn id(&self) -> &'static str {
        self.id
    }
    fn summary(&self) -> &'static str {
        self.summary
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Raster, self.format)
    }
    fn options(&self) -> &'static OptionSchema {
        let f = self.format;
        #[cfg(feature = "avif")]
        if f == AVIF {
            return AvifOpts::schema();
        }
        if f == JPEG {
            JpegOpts::schema()
        } else if f == WEBP {
            WebpOpts::schema()
        } else if f == PNG {
            PngOpts::schema()
        } else if f == TIFF {
            TiffOpts::schema()
        } else {
            &oxi_core::options::NO_OPTIONS
        }
    }
    fn estimate(&self, probe: Option<&ProbeReport>) -> Cost {
        if is_lossy(self.format) {
            return Cost::LOSSY;
        }
        let f = self.format;
        let deep = probe_u64(probe, "bit_depth").is_some_and(|b| b > 8);
        let only_8bit = f == WEBP || f == BMP || f == ICO || f == QOI;
        let too_big_for_ico = f == ICO
            && (probe_u64(probe, "width").is_some_and(|w| w > 256)
                || probe_u64(probe, "height").is_some_and(|h| h > 256));
        let frames = probe_u64(probe, "frames").is_some_and(|n| n > 1);
        let single_frame = f == BMP || f == ICO || f == QOI;
        if (deep && only_8bit) || too_big_for_ico || (frames && single_frame) {
            Cost::LOSSY
        } else {
            Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let r = crate::single(inputs)?.into_raster()?;
        let bytes = self.encode_raster(ctx, &r, opts)?;
        Ok(vec![Blob::new(bytes, self.format).into()])
    }
}
