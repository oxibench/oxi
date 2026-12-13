//! PDF image XObjects to and from the `Raster` IR.

use crate::util::{self, get, get_name, num, resolve};
use lopdf::{Dictionary, Document, Object, Stream};
use oxi_core::format::JPEG;
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{Blob, Ctx, IrKind, OxiError, Result, Value};

/// How an image is stored.
pub(crate) enum Stored {
    /// JPEG bytes that can be passed through unchanged.
    Jpeg(Vec<u8>),
    /// Decoded pixels.
    Pixels(Raster),
}

fn unsupported(msg: impl Into<String>) -> OxiError {
    OxiError::unsupported("E-PDF-IMAGE-UNSUPPORTED", msg)
}

/// Names of the filters on a stream.
pub(crate) fn filters(doc: &Document, dict: &Dictionary) -> Vec<Vec<u8>> {
    match get(doc, dict, b"Filter") {
        Some(Object::Name(n)) => vec![n.clone()],
        Some(Object::Array(a)) => a
            .iter()
            .filter_map(|o| {
                resolve(doc, o)
                    .and_then(|o| o.as_name().ok())
                    .map(<[u8]>::to_vec)
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// Colour model of an image: channel count, and an optional palette
/// (`hival`, RGB lookup).
struct ColorModel {
    channels: usize,
    cmyk: bool,
    palette: Option<Vec<u8>>,
}

fn color_model(ctx: &Ctx, doc: &Document, cs: Option<&Object>, depth: u32) -> Result<ColorModel> {
    let plain = |channels: usize| ColorModel {
        channels,
        cmyk: false,
        palette: None,
    };
    if depth > 8 {
        return Err(unsupported("image colour space is nested too deeply"));
    }
    let Some(cs) = cs.and_then(|o| resolve(doc, o)) else {
        return Ok(plain(1));
    };
    match cs {
        Object::Name(n) => match n.as_slice() {
            b"DeviceGray" | b"CalGray" | b"G" => Ok(plain(1)),
            b"DeviceRGB" | b"CalRGB" | b"RGB" => Ok(plain(3)),
            b"DeviceCMYK" | b"CMYK" => Ok(ColorModel {
                channels: 4,
                cmyk: true,
                palette: None,
            }),
            other => Err(unsupported(format!(
                "image colour space /{} is not supported",
                String::from_utf8_lossy(other)
            ))),
        },
        Object::Array(a) => {
            let kind = a
                .first()
                .and_then(|o| resolve(doc, o))
                .and_then(|o| o.as_name().ok())
                .unwrap_or_default();
            match kind {
                b"ICCBased" => {
                    let n = a
                        .get(1)
                        .and_then(|o| util::dict_of(doc, o))
                        .and_then(|d| util::get_num(doc, d, b"N"))
                        .unwrap_or(3.0) as usize;
                    Ok(ColorModel {
                        channels: n.clamp(1, 4),
                        cmyk: n == 4,
                        palette: None,
                    })
                }
                b"CalRGB" | b"Lab" => Ok(plain(3)),
                b"CalGray" => Ok(plain(1)),
                b"Indexed" | b"I" => {
                    let base = color_model(ctx, doc, a.get(1), depth + 1)?;
                    let lookup = match a.get(3).and_then(|o| resolve(doc, o)) {
                        Some(Object::String(s, _)) => s.clone(),
                        Some(Object::Stream(s)) => util::stream_data(ctx, s)?,
                        _ => return Err(unsupported("indexed image has no palette")),
                    };
                    // Expand the palette to RGB.
                    let mut rgb = Vec::with_capacity(lookup.len());
                    for entry in lookup.chunks_exact(base.channels.max(1)) {
                        rgb.extend_from_slice(&to_rgb(entry, base.channels, base.cmyk));
                    }
                    Ok(ColorModel {
                        channels: 1,
                        cmyk: false,
                        palette: Some(rgb),
                    })
                }
                b"Separation" | b"DeviceN" => Ok(plain(1)),
                other => Err(unsupported(format!(
                    "image colour space /{} is not supported",
                    String::from_utf8_lossy(other)
                ))),
            }
        }
        _ => Ok(plain(1)),
    }
}

fn to_rgb(px: &[u8], channels: usize, cmyk: bool) -> [u8; 3] {
    let g = |i: usize| px.get(i).copied().unwrap_or(0);
    match (channels, cmyk) {
        (4, true) => {
            let k = 255 - u16::from(g(3));
            let f = |c: u8| ((255 - u16::from(c)) * k / 255) as u8;
            [f(g(0)), f(g(1)), f(g(2))]
        }
        (1, _) => [g(0), g(0), g(0)],
        _ => [g(0), g(1), g(2)],
    }
}

/// Read an image XObject.
pub(crate) fn read_image(ctx: &Ctx, doc: &Document, stream: &Stream) -> Result<Stored> {
    let d = &stream.dict;
    let filters = filters(doc, d);
    if filters.iter().any(|f| f == b"DCTDecode" || f == b"DCT") {
        if filters.len() == 1 {
            return Ok(Stored::Jpeg(stream.content.clone()));
        }
        return Err(unsupported(
            "JPEG images under extra filters are not supported",
        ));
    }
    if let Some(f) = filters.iter().find(|f| {
        matches!(
            f.as_slice(),
            b"JPXDecode" | b"JBIG2Decode" | b"CCITTFaxDecode" | b"CCF"
        )
    }) {
        return Err(unsupported(format!(
            "/{} images are not supported for extraction",
            String::from_utf8_lossy(f)
        )));
    }
    let width = util::get_num(doc, d, b"Width").unwrap_or(0.0).max(0.0) as u32;
    let height = util::get_num(doc, d, b"Height").unwrap_or(0.0).max(0.0) as u32;
    if width == 0 || height == 0 {
        return Err(util::corrupt("IMAGE", "image has no size"));
    }
    ctx.limits.check_pixels(width, height, 1)?;
    let is_mask = matches!(get(doc, d, b"ImageMask"), Some(Object::Boolean(true)));
    let bpc = if is_mask {
        1
    } else {
        util::get_num(doc, d, b"BitsPerComponent").unwrap_or(8.0) as usize
    };
    if ![1, 2, 4, 8, 16].contains(&bpc) {
        return Err(util::corrupt("IMAGE", "image has an invalid bit depth"));
    }
    let model = if is_mask {
        ColorModel {
            channels: 1,
            cmyk: false,
            palette: None,
        }
    } else {
        color_model(ctx, doc, d.get(b"ColorSpace").ok(), 0)?
    };
    let data = util::stream_data(ctx, stream)?;
    let row_bits = (width as usize)
        .checked_mul(model.channels)
        .and_then(|v| v.checked_mul(bpc))
        .ok_or_else(|| util::corrupt("IMAGE", "image is too large"))?;
    let row_bytes = row_bits.div_ceil(8);
    let needed = row_bytes
        .checked_mul(height as usize)
        .ok_or_else(|| util::corrupt("IMAGE", "image is too large"))?;
    if data.len() < needed {
        return Err(util::corrupt(
            "IMAGE",
            "image data is shorter than its size says",
        ));
    }
    let decode_invert = matches!(
        get(doc, d, b"Decode"),
        Some(Object::Array(a)) if a.first().and_then(num) == Some(1.0) && a.get(1).and_then(num) == Some(0.0)
    ) || is_mask;
    let max = (1u32 << bpc.min(16)) - 1;
    let sample = |row: &[u8], i: usize| -> u8 {
        let v = match bpc {
            8 => u32::from(row.get(i).copied().unwrap_or(0)),
            16 => {
                u32::from(row.get(i * 2).copied().unwrap_or(0)) << 8
                    | u32::from(row.get(i * 2 + 1).copied().unwrap_or(0))
            }
            _ => {
                let bit = i * bpc;
                let byte = row.get(bit / 8).copied().unwrap_or(0);
                let shift = 8 - bpc - (bit % 8);
                (u32::from(byte) >> shift) & max
            }
        };
        let v = (v * 255 / max.max(1)) as u8;
        if decode_invert { 255 - v } else { v }
    };
    let (format, out_channels) = match (&model.palette, model.channels, model.cmyk) {
        (Some(_), _, _) | (None, 3, _) | (None, 4, true) => (PixelFormat::Rgb8, 3),
        _ => (PixelFormat::L8, 1),
    };
    let mut pixels = Vec::with_capacity(width as usize * height as usize * out_channels);
    for y in 0..height as usize {
        let row = data
            .get(y * row_bytes..(y + 1) * row_bytes)
            .unwrap_or_default();
        for x in 0..width as usize {
            match &model.palette {
                Some(pal) => {
                    let idx = if bpc == 8 {
                        usize::from(row.get(x).copied().unwrap_or(0))
                    } else {
                        let bit = x * bpc;
                        let byte = row.get(bit / 8).copied().unwrap_or(0);
                        usize::from((byte >> (8 - bpc - bit % 8)) & (max as u8))
                    };
                    let rgb = pal.get(idx * 3..idx * 3 + 3).unwrap_or(&[0, 0, 0]);
                    pixels.extend_from_slice(rgb);
                }
                None => {
                    let px: Vec<u8> = (0..model.channels)
                        .map(|c| sample(row, x * model.channels + c))
                        .collect();
                    if out_channels == 3 {
                        pixels.extend_from_slice(&to_rgb(&px, model.channels, model.cmyk));
                    } else {
                        pixels.push(px.first().copied().unwrap_or(0));
                    }
                }
            }
        }
    }
    let mut raster = Raster::still(width, height, format, pixels);
    // Soft mask becomes alpha when it matches in size.
    if let Some(Object::Stream(mask)) = get(doc, d, b"SMask")
        && let Ok(Stored::Pixels(m)) = read_image(ctx, doc, mask)
        && m.width == width
        && m.height == height
        && m.format == PixelFormat::L8
    {
        raster = add_alpha(raster, &m);
    }
    Ok(Stored::Pixels(raster))
}

fn add_alpha(r: Raster, mask: &Raster) -> Raster {
    let alpha = mask
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .unwrap_or_default();
    let data = r
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .unwrap_or_default();
    let (format, ch) = match r.format {
        PixelFormat::Rgb8 => (PixelFormat::Rgba8, 3),
        _ => (PixelFormat::La8, 1),
    };
    let mut out = Vec::with_capacity(data.len() / ch * (ch + 1));
    for (px, a) in data.chunks_exact(ch).zip(alpha.iter()) {
        out.extend_from_slice(px);
        out.push(*a);
    }
    Raster::still(r.width, r.height, format, out)
}

/// Decode stored image to pixels, using the registered JPEG decoder for JPEGs.
pub(crate) fn to_raster(ctx: &Ctx, stored: Stored) -> Result<Raster> {
    match stored {
        Stored::Pixels(r) => Ok(r),
        Stored::Jpeg(bytes) => ctx
            .to_ir(Value::Bytes(Blob::new(bytes, JPEG)), IrKind::Raster)?
            .into_raster(),
    }
}

/// Normalize a raster to 8-bit L8, La8, Rgb8 or Rgba8 (first frame only).
pub(crate) fn to_8bit(r: &Raster) -> Raster {
    let data = r
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .unwrap_or_default();
    let (format, converted): (PixelFormat, Vec<u8>) = match r.format {
        PixelFormat::L8 | PixelFormat::La8 | PixelFormat::Rgb8 | PixelFormat::Rgba8 => {
            (r.format, data.to_vec())
        }
        PixelFormat::L16 | PixelFormat::La16 | PixelFormat::Rgb16 | PixelFormat::Rgba16 => {
            let f = match r.format {
                PixelFormat::L16 => PixelFormat::L8,
                PixelFormat::La16 => PixelFormat::La8,
                PixelFormat::Rgb16 => PixelFormat::Rgb8,
                _ => PixelFormat::Rgba8,
            };
            (
                f,
                data.as_chunks::<2>()
                    .0
                    .iter()
                    .map(|c| (u16::from_ne_bytes([c[0], c[1]]) >> 8) as u8)
                    .collect(),
            )
        }
        PixelFormat::RgbF32 | PixelFormat::RgbaF32 => {
            let f = if r.format == PixelFormat::RgbF32 {
                PixelFormat::Rgb8
            } else {
                PixelFormat::Rgba8
            };
            (
                f,
                data.as_chunks::<4>()
                    .0
                    .iter()
                    .map(|c| {
                        let v = f32::from_ne_bytes([c[0], c[1], c[2], c[3]]);
                        (v.clamp(0.0, 1.0) * 255.0).round() as u8
                    })
                    .collect(),
            )
        }
    };
    let mut out = Raster::still(r.width, r.height, format, converted);
    out.dpi = r.dpi;
    out
}

/// Build an image XObject from a raster, losslessly (Flate). 16-bit samples
/// are kept at 16 bits; float samples become 8-bit. Returns the image stream
/// and, when there is alpha, the soft-mask stream to reference from it.
pub(crate) fn raster_to_xobject(ctx: &Ctx, r: &Raster) -> Result<(Stream, Option<Stream>)> {
    ctx.limits.check_pixels(r.width, r.height, 1)?;
    if r.width == 0 || r.height == 0 {
        return Err(util::corrupt("IMAGE", "image has no pixels"));
    }
    let data = r
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .unwrap_or_default();
    let expected = r.frame_len();
    if data.len() < expected {
        return Err(util::corrupt(
            "IMAGE",
            "image buffer is shorter than its size",
        ));
    }
    let (channels, alpha, bps) = match r.format {
        PixelFormat::L8 => (1, false, 1),
        PixelFormat::La8 => (1, true, 1),
        PixelFormat::Rgb8 => (3, false, 1),
        PixelFormat::Rgba8 => (3, true, 1),
        PixelFormat::L16 => (1, false, 2),
        PixelFormat::La16 => (1, true, 2),
        PixelFormat::Rgb16 => (3, false, 2),
        PixelFormat::Rgba16 => (3, true, 2),
        PixelFormat::RgbF32 | PixelFormat::RgbaF32 => return raster_to_xobject(ctx, &to_8bit(r)),
    };
    let stride = (channels + usize::from(alpha)) * bps;
    let mut color = Vec::with_capacity(expected / stride * channels * bps);
    let mut mask = Vec::new();
    for px in data
        .get(..expected)
        .unwrap_or_default()
        .chunks_exact(stride)
    {
        for c in 0..channels {
            let s = px.get(c * bps..(c + 1) * bps).unwrap_or_default();
            if bps == 2 {
                // Native-endian in the IR, big-endian in PDF.
                let v = u16::from_ne_bytes([
                    s.first().copied().unwrap_or(0),
                    s.get(1).copied().unwrap_or(0),
                ]);
                color.extend_from_slice(&v.to_be_bytes());
            } else {
                color.extend_from_slice(s);
            }
        }
        if alpha {
            let s = px.get(channels * bps..).unwrap_or_default();
            let v = if bps == 2 {
                (u16::from_ne_bytes([
                    s.first().copied().unwrap_or(0),
                    s.get(1).copied().unwrap_or(0),
                ]) >> 8) as u8
            } else {
                s.first().copied().unwrap_or(255)
            };
            mask.push(v);
        }
    }
    let base = |cs: &str, bpc: i64| {
        let mut d = Dictionary::new();
        d.set("Type", Object::Name(b"XObject".to_vec()));
        d.set("Subtype", Object::Name(b"Image".to_vec()));
        d.set("Width", i64::from(r.width));
        d.set("Height", i64::from(r.height));
        d.set("ColorSpace", Object::Name(cs.as_bytes().to_vec()));
        d.set("BitsPerComponent", bpc);
        d
    };
    let cs = if channels == 3 {
        "DeviceRGB"
    } else {
        "DeviceGray"
    };
    let image = flate(base(cs, 8 * bps as i64), color);
    let smask = if alpha && mask.iter().any(|&a| a != 255) {
        Some(flate(base("DeviceGray", 8), mask))
    } else {
        None
    };
    Ok((image, smask))
}

fn flate(mut dict: Dictionary, data: Vec<u8>) -> Stream {
    dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
    let compressed = deflate(&data);
    Stream::new(dict, compressed)
}

/// zlib-compress bytes through lopdf's encoder (a stream with no filter).
fn deflate(data: &[u8]) -> Vec<u8> {
    let mut s = Stream::new(Dictionary::new(), data.to_vec());
    // `compress` keeps data uncompressed when that is smaller; force it by
    // checking the filter afterwards and falling back to a stored zlib stream.
    let _ = s.compress();
    if s.dict.has(b"Filter") {
        s.content
    } else {
        stored_zlib(data)
    }
}

/// A zlib stream of stored (uncompressed) deflate blocks.
fn stored_zlib(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let mut chunks = data.chunks(65_535).peekable();
    if chunks.peek().is_none() {
        out.extend_from_slice(&[1, 0, 0, 0xFF, 0xFF]);
    }
    while let Some(chunk) = chunks.next() {
        out.push(u8::from(chunks.peek().is_none()));
        let len = chunk.len() as u16;
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(!len).to_le_bytes());
        out.extend_from_slice(chunk);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for &byte in data {
        a = (a + u32::from(byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    out.extend_from_slice(&((b << 16) | a).to_be_bytes());
    out
}

/// Box-filter downsample to fit within `w` x `h` (8-bit formats only).
pub(crate) fn downsample(r: &Raster, w: u32, h: u32) -> Raster {
    let r = to_8bit(r);
    let (w, h) = (w.clamp(1, r.width.max(1)), h.clamp(1, r.height.max(1)));
    let ch = r.format.channels();
    let src = r
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .unwrap_or_default();
    let mut out = Vec::with_capacity(w as usize * h as usize * ch);
    let (sw, sh) = (r.width as usize, r.height as usize);
    for y in 0..h as usize {
        let y0 = y * sh / h as usize;
        let y1 = ((y + 1) * sh / h as usize).max(y0 + 1).min(sh);
        for x in 0..w as usize {
            let x0 = x * sw / w as usize;
            let x1 = ((x + 1) * sw / w as usize).max(x0 + 1).min(sw);
            let mut acc = vec![0u32; ch];
            let mut n = 0u32;
            for yy in y0..y1 {
                for xx in x0..x1 {
                    let base = (yy * sw + xx) * ch;
                    for (c, a) in acc.iter_mut().enumerate() {
                        *a += u32::from(src.get(base + c).copied().unwrap_or(0));
                    }
                    n += 1;
                }
            }
            out.extend(acc.iter().map(|a| (a / n.max(1)) as u8));
        }
    }
    Raster::still(w, h, r.format, out)
}

/// Whether the stream is an image XObject.
pub(crate) fn is_image(doc: &Document, s: &Stream) -> bool {
    get_name(doc, &s.dict, b"Subtype") == Some(b"Image".as_slice())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    #[test]
    fn raster_round_trip_is_lossless() {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let data: Vec<u8> = (0..4 * 3 * 4).map(|i| (i * 7) as u8).collect();
        let r = Raster::still(4, 3, PixelFormat::Rgba8, data.clone());
        let (img, mask) = raster_to_xobject(&ctx, &r).unwrap();
        let mut doc = Document::with_version("1.7");
        let mask_id = doc.add_object(mask.unwrap());
        let mut img = img;
        img.dict.set("SMask", Object::Reference(mask_id));
        let Stored::Pixels(back) = read_image(&ctx, &doc, &img).unwrap() else {
            unreachable!()
        };
        assert_eq!(back.format, PixelFormat::Rgba8);
        assert_eq!(back.frames[0].data, data);
    }

    #[test]
    fn stored_zlib_decodes() {
        let s = Stream::new(Dictionary::new(), stored_zlib(b"hello"));
        let mut s = s;
        s.dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
        assert_eq!(s.decompressed_content().unwrap(), b"hello");
    }

    #[test]
    fn downsample_halves() {
        let r = Raster::still(4, 4, PixelFormat::L8, vec![100; 16]);
        let d = downsample(&r, 2, 2);
        assert_eq!((d.width, d.height), (2, 2));
        assert_eq!(d.frames[0].data, vec![100; 4]);
    }
}
