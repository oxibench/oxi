//! Header-only scanning of every image format. Used by the prober and by the
//! decoders to enforce `ctx.limits` before any pixel buffer is allocated.

use crate::util::{be16, be32, le16, le24, le32, slice};
use oxi_core::format::{AVIF, BMP, GIF, HEIC, ICO, JPEG, PNG, QOI, SVG, TIFF, WEBP};
use oxi_core::{FormatId, OxiError, Result};

/// What the header says about an image.
#[derive(Debug, Clone, Default)]
pub(crate) struct HeaderInfo {
    pub width: u32,
    pub height: u32,
    /// Frames (animation frames or pages); at least 1.
    pub frames: u32,
    /// Bits per sample.
    pub bit_depth: u8,
    /// Color model: `gray`, `rgb`, `palette`, `cmyk` or `ycbcr`.
    pub color: &'static str,
    pub has_alpha: bool,
    pub icc: bool,
    pub exif: Option<Vec<u8>>,
    /// EXIF exists but lives as a TIFF sub-IFD rather than a separate block.
    pub exif_in_tiff: bool,
    pub gps_in_tiff: bool,
    pub xmp: bool,
    pub dpi: Option<(f32, f32)>,
    pub loop_count: Option<u32>,
}

impl HeaderInfo {
    /// Whether an EXIF block is present.
    pub fn has_exif(&self) -> bool {
        self.exif.is_some() || self.exif_in_tiff
    }
    /// Whether EXIF GPS coordinates are present.
    pub fn has_gps(&self) -> bool {
        self.gps_in_tiff || self.exif.as_deref().is_some_and(crate::exifutil::has_gps)
    }
    /// EXIF orientation, 1 if absent.
    pub fn orientation(&self) -> u16 {
        self.exif
            .as_deref()
            .and_then(crate::exifutil::orientation)
            .unwrap_or(1)
    }
}

/// Scan the header of `data` as `format`.
pub(crate) fn scan(format: FormatId, data: &[u8]) -> Result<HeaderInfo> {
    let info = match format {
        f if f == PNG => png(data),
        f if f == JPEG => jpeg(data),
        f if f == GIF => gif(data),
        f if f == WEBP => webp(data),
        f if f == TIFF => tiff(data),
        f if f == BMP => bmp(data),
        f if f == ICO => ico(data),
        f if f == QOI => qoi(data),
        f if f == AVIF || f == HEIC => heif(data),
        f if f == SVG => return crate::svg::scan(data),
        f if f == crate::legacy::PSD => crate::legacy::psd_header(data),
        f if f == crate::legacy::TGA => crate::legacy::tga_header(data),
        f if f == crate::legacy::PNM => crate::legacy::pnm_header(data),
        other => {
            return Err(OxiError::unsupported(
                "E-IMAGE-FORMAT",
                format!("`{other}` is not an image format"),
            ));
        }
    };
    let info = info.ok_or_else(|| crate::util::truncated(format))?;
    if info.width == 0 || info.height == 0 {
        return Err(crate::util::corrupt(
            format,
            "the header gives a zero dimension",
        ));
    }
    Ok(info)
}

/// Pixels per metre to dots per inch.
fn ppm_to_dpi(ppm: u32) -> f32 {
    (f64::from(ppm) * 0.0254) as f32
}

/// Walk PNG chunks: `(type, data_offset, data_len)`. Stops at IEND.
pub(crate) fn png_chunks(data: &[u8]) -> Option<Vec<([u8; 4], usize, usize)>> {
    if data.get(..8)? != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    let mut out = Vec::new();
    let mut off = 8usize;
    loop {
        let len = usize::try_from(be32(data, off)?).ok()?;
        let typ: [u8; 4] = slice(data, off + 4, 4)?.try_into().ok()?;
        let start = off.checked_add(8)?;
        let end = start.checked_add(len)?.checked_add(4)?;
        if end > data.len() {
            return None;
        }
        out.push((typ, start, len));
        if &typ == b"IEND" {
            return Some(out);
        }
        off = end;
    }
}

fn png(data: &[u8]) -> Option<HeaderInfo> {
    let chunks = png_chunks(data)?;
    let (typ, start, len) = *chunks.first()?;
    if &typ != b"IHDR" || len < 13 {
        return None;
    }
    let mut info = HeaderInfo {
        width: be32(data, start)?,
        height: be32(data, start + 4)?,
        bit_depth: *data.get(start + 8)?,
        frames: 1,
        ..HeaderInfo::default()
    };
    let color_type = *data.get(start + 9)?;
    (info.color, info.has_alpha) = match color_type {
        0 => ("gray", false),
        2 => ("rgb", false),
        3 => ("palette", false),
        4 => ("gray", true),
        6 => ("rgb", true),
        _ => return None,
    };
    for &(typ, start, len) in &chunks {
        let body = slice(data, start, len)?;
        match &typ {
            b"iCCP" => info.icc = true,
            b"eXIf" => info.exif = Some(body.to_vec()),
            b"tRNS" => info.has_alpha = true,
            b"acTL" => info.frames = be32(body, 0)?.max(1),
            b"pHYs" if body.get(8) == Some(&1) => {
                info.dpi = Some((ppm_to_dpi(be32(body, 0)?), ppm_to_dpi(be32(body, 4)?)));
            }
            b"iTXt" if body.starts_with(b"XML:com.adobe.xmp\0") => info.xmp = true,
            _ => {}
        }
    }
    if chunks.iter().any(|(t, _, _)| t == b"acTL") {
        let plays = chunks
            .iter()
            .find(|(t, _, _)| t == b"acTL")
            .and_then(|&(_, s, _)| be32(data, s + 4));
        info.loop_count = plays;
    }
    Some(info)
}

/// JPEG segments before the scan: `(marker, payload_offset, payload_len)`.
/// The last element is the SOS segment when the walk reached it.
pub(crate) fn jpeg_segments(data: &[u8]) -> Option<Vec<(u8, usize, usize)>> {
    if data.get(..2)? != [0xFF, 0xD8] {
        return None;
    }
    let mut out = Vec::new();
    let mut off = 2usize;
    loop {
        // Skip fill bytes.
        while data.get(off) == Some(&0xFF) && data.get(off + 1) == Some(&0xFF) {
            off += 1;
        }
        if *data.get(off)? != 0xFF {
            return None;
        }
        let marker = *data.get(off + 1)?;
        if matches!(marker, 0x01 | 0xD0..=0xD7) {
            off += 2;
            continue;
        }
        if marker == 0xD9 {
            return Some(out);
        }
        let len = usize::from(be16(data, off + 2)?);
        if len < 2 {
            return None;
        }
        let start = off + 4;
        let payload = len - 2;
        slice(data, start, payload)?;
        out.push((marker, start, payload));
        if marker == 0xDA {
            return Some(out);
        }
        off = start + payload;
    }
}

fn jpeg(data: &[u8]) -> Option<HeaderInfo> {
    let segs = jpeg_segments(data)?;
    let mut info = HeaderInfo {
        frames: 1,
        ..HeaderInfo::default()
    };
    let mut have_sof = false;
    for &(marker, start, len) in &segs {
        let body = slice(data, start, len)?;
        match marker {
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => {
                info.bit_depth = *body.first()?;
                info.height = u32::from(be16(body, 1)?);
                info.width = u32::from(be16(body, 3)?);
                let comps = *body.get(5)?;
                info.color = match comps {
                    1 => "gray",
                    3 => "ycbcr",
                    4 => "cmyk",
                    _ => return None,
                };
                have_sof = true;
            }
            0xE0 if body.starts_with(b"JFIF\0") && body.len() >= 12 => {
                let unit = *body.get(7)?;
                let (x, y) = (f32::from(be16(body, 8)?), f32::from(be16(body, 10)?));
                info.dpi = match unit {
                    1 => Some((x, y)),
                    2 => Some((x * 2.54, y * 2.54)),
                    _ => None,
                };
            }
            0xE1 if body.starts_with(b"Exif\0\0") => {
                info.exif = Some(body.get(6..)?.to_vec());
            }
            0xE1 if body.starts_with(b"http://ns.adobe.com/xap/1.0/\0") => info.xmp = true,
            0xE2 if body.starts_with(b"ICC_PROFILE\0") => info.icc = true,
            _ => {}
        }
    }
    have_sof.then_some(info)
}

fn skip_gif_sub_blocks(data: &[u8], mut off: usize) -> Option<usize> {
    loop {
        let n = usize::from(*data.get(off)?);
        off = off.checked_add(1 + n)?;
        if n == 0 {
            return Some(off);
        }
    }
}

fn gif(data: &[u8]) -> Option<HeaderInfo> {
    let sig = data.get(..6)?;
    if sig != b"GIF87a" && sig != b"GIF89a" {
        return None;
    }
    let mut info = HeaderInfo {
        width: u32::from(le16(data, 6)?),
        height: u32::from(le16(data, 8)?),
        bit_depth: 8,
        color: "palette",
        ..HeaderInfo::default()
    };
    let flags = *data.get(10)?;
    let mut off = 13usize;
    if flags & 0x80 != 0 {
        off += 3 * (1usize << ((flags & 7) + 1));
    }
    let mut frames = 0u32;
    while let Some(&b) = data.get(off) {
        match b {
            0x21 => {
                let label = *data.get(off + 1)?;
                if label == 0xFF && slice(data, off + 3, 11) == Some(b"NETSCAPE2.0") {
                    info.loop_count = le16(data, off + 16).map(u32::from);
                } else if label == 0xF9 && data.get(off + 3).is_some_and(|p| p & 1 != 0) {
                    info.has_alpha = true;
                } else if label == 0xFF && slice(data, off + 3, 11) == Some(b"XMP DataXMP") {
                    info.xmp = true;
                }
                off = skip_gif_sub_blocks(data, off + 2)?;
            }
            0x2C => {
                let packed = *data.get(off + 9)?;
                off += 10;
                if packed & 0x80 != 0 {
                    off += 3 * (1usize << ((packed & 7) + 1));
                }
                // LZW minimum code size, then the image data sub-blocks.
                data.get(off)?;
                match skip_gif_sub_blocks(data, off + 1) {
                    Some(next) => {
                        off = next;
                        frames += 1;
                    }
                    None => break,
                }
            }
            0x3B => break,
            _ => break,
        }
    }
    if frames == 0 {
        return None;
    }
    info.frames = frames;
    Some(info)
}

/// RIFF chunks of a WebP file: `(fourcc, payload_offset, payload_len)`.
pub(crate) fn webp_chunks(data: &[u8]) -> Option<Vec<([u8; 4], usize, usize)>> {
    if data.get(..4)? != b"RIFF" || data.get(8..12)? != b"WEBP" {
        return None;
    }
    let riff_end = usize::try_from(le32(data, 4)?).ok()?.checked_add(8)?;
    let end = riff_end.min(data.len());
    let mut out = Vec::new();
    let mut off = 12usize;
    while off + 8 <= end {
        let typ: [u8; 4] = slice(data, off, 4)?.try_into().ok()?;
        let len = usize::try_from(le32(data, off + 4)?).ok()?;
        let start = off + 8;
        if start.checked_add(len)? > data.len() {
            return None;
        }
        out.push((typ, start, len));
        off = start.checked_add(len)?.checked_add(len & 1)?;
    }
    (!out.is_empty()).then_some(out)
}

/// Dimensions and alpha hint of a VP8 or VP8L bitstream.
pub(crate) fn vp8_dims(typ: &[u8; 4], body: &[u8]) -> Option<(u32, u32, bool)> {
    match typ {
        b"VP8L" => {
            if *body.first()? != 0x2F {
                return None;
            }
            let bits = le32(body, 1)?;
            Some((
                (bits & 0x3FFF) + 1,
                ((bits >> 14) & 0x3FFF) + 1,
                (bits >> 28) & 1 == 1,
            ))
        }
        b"VP8 " => {
            if body.get(3..6)? != [0x9D, 0x01, 0x2A] {
                return None;
            }
            Some((
                u32::from(le16(body, 6)? & 0x3FFF),
                u32::from(le16(body, 8)? & 0x3FFF),
                false,
            ))
        }
        _ => None,
    }
}

fn webp(data: &[u8]) -> Option<HeaderInfo> {
    let chunks = webp_chunks(data)?;
    let mut info = HeaderInfo {
        bit_depth: 8,
        color: "rgb",
        frames: 1,
        ..HeaderInfo::default()
    };
    let mut frames = 0u32;
    let mut have_dims = false;
    for &(typ, start, len) in &chunks {
        let body = slice(data, start, len)?;
        match &typ {
            b"VP8X" => {
                let flags = *body.first()?;
                info.has_alpha = flags & 0x10 != 0;
                info.width = le24(body, 4)? + 1;
                info.height = le24(body, 7)? + 1;
                have_dims = true;
            }
            b"ICCP" => info.icc = true,
            b"EXIF" => info.exif = Some(crate::exifutil::without_prefix(body).to_vec()),
            b"XMP " => info.xmp = true,
            b"ANIM" => info.loop_count = le16(body, 4).map(u32::from),
            b"ANMF" => frames += 1,
            b"VP8 " | b"VP8L" if !have_dims => {
                let (w, h, a) = vp8_dims(&typ, body)?;
                (info.width, info.height, info.has_alpha) = (w, h, a);
                have_dims = true;
            }
            b"ALPH" => info.has_alpha = true,
            _ => {}
        }
    }
    if !have_dims {
        return None;
    }
    info.frames = frames.max(1);
    Some(info)
}

fn tiff(data: &[u8]) -> Option<HeaderInfo> {
    let t = crate::exifutil::Tiff::new(data)?;
    let ifd = t.first_ifd()?;
    let entries = t.entries(ifd)?;
    let mut info = HeaderInfo {
        frames: 1,
        bit_depth: 8,
        color: "rgb",
        ..HeaderInfo::default()
    };
    let mut spp = 1u32;
    let mut unit = 2u32;
    let (mut xres, mut yres) = (None, None);
    for e in &entries {
        match e.tag {
            256 => info.width = t.uint(e)?,
            257 => info.height = t.uint(e)?,
            258 => info.bit_depth = u8::try_from(t.uint(e)?).unwrap_or(0),
            262 => {
                info.color = match t.uint(e)? {
                    0 | 1 => "gray",
                    2 => "rgb",
                    3 => "palette",
                    5 => "cmyk",
                    6 => "ycbcr",
                    _ => "other",
                }
            }
            277 => spp = t.uint(e)?,
            282 => xres = t.rational(e),
            283 => yres = t.rational(e),
            296 => unit = t.uint(e)?,
            338 => info.has_alpha = true,
            700 => info.xmp = true,
            34665 => info.exif_in_tiff = true,
            34853 => info.gps_in_tiff = true,
            34675 => info.icc = true,
            _ => {}
        }
    }
    if info.color == "gray" && spp >= 2 || info.color == "rgb" && spp >= 4 {
        info.has_alpha = true;
    }
    if let (Some(x), Some(y)) = (xres, yres) {
        info.dpi = match unit {
            2 => Some((x as f32, y as f32)),
            3 => Some(((x * 2.54) as f32, (y * 2.54) as f32)),
            _ => None,
        };
    }
    let mut pages = 1u32;
    let mut cur = ifd;
    while let Some(next) = t.next_ifd(cur) {
        if next <= cur || pages >= 10_000 {
            break;
        }
        pages += 1;
        cur = next;
    }
    info.frames = pages;
    Some(info)
}

fn bmp(data: &[u8]) -> Option<HeaderInfo> {
    if data.get(..2)? != b"BM" {
        return None;
    }
    let dib = le32(data, 14)?;
    let mut info = HeaderInfo {
        frames: 1,
        color: "rgb",
        ..HeaderInfo::default()
    };
    if dib == 12 {
        info.width = u32::from(le16(data, 18)?);
        info.height = u32::from(le16(data, 20)?);
        info.bit_depth = u8::try_from(le16(data, 24)?).ok()?;
    } else if dib >= 40 {
        info.width = (le32(data, 18)? as i32).unsigned_abs();
        info.height = (le32(data, 22)? as i32).unsigned_abs();
        info.bit_depth = u8::try_from(le16(data, 28)?).ok()?;
        let (x, y) = (le32(data, 38)?, le32(data, 42)?);
        if x > 0 && y > 0 {
            info.dpi = Some((ppm_to_dpi(x), ppm_to_dpi(y)));
        }
        if dib >= 108 && le32(data, 14 + 56).is_some_and(|m| m != 0) {
            info.has_alpha = true;
        }
    } else {
        return None;
    }
    if info.bit_depth == 32 {
        info.has_alpha = true;
    }
    if info.bit_depth <= 8 {
        info.color = "palette";
    }
    // Per-channel depth for the report.
    info.bit_depth = info.bit_depth.min(8);
    Some(info)
}

fn ico(data: &[u8]) -> Option<HeaderInfo> {
    if le16(data, 0)? != 0 || !matches!(le16(data, 2)?, 1 | 2) {
        return None;
    }
    let count = usize::from(le16(data, 4)?);
    if count == 0 {
        return None;
    }
    let mut best: Option<HeaderInfo> = None;
    for i in 0..count {
        let e = 6 + i * 16;
        slice(data, e, 16)?;
        let size = usize::try_from(le32(data, e + 8)?).ok()?;
        let off = usize::try_from(le32(data, e + 12)?).ok()?;
        let img = slice(data, off, size)?;
        let mut sub = if img.starts_with(b"\x89PNG") {
            let w = be32(img, 16)?;
            let h = be32(img, 20)?;
            HeaderInfo {
                width: w,
                height: h,
                bit_depth: *img.get(24)?,
                color: "rgb",
                has_alpha: true,
                ..HeaderInfo::default()
            }
        } else {
            let w = (le32(img, 4)? as i32).unsigned_abs();
            let h = (le32(img, 8)? as i32).unsigned_abs() / 2;
            HeaderInfo {
                width: w,
                height: h,
                bit_depth: 8,
                color: "rgb",
                has_alpha: true,
                ..HeaderInfo::default()
            }
        };
        sub.frames = 1;
        let area = u64::from(sub.width) * u64::from(sub.height);
        if best
            .as_ref()
            .is_none_or(|b| area > u64::from(b.width) * u64::from(b.height))
        {
            best = Some(sub);
        }
    }
    best
}

fn qoi(data: &[u8]) -> Option<HeaderInfo> {
    if data.get(..4)? != b"qoif" {
        return None;
    }
    let channels = *data.get(12)?;
    Some(HeaderInfo {
        width: be32(data, 4)?,
        height: be32(data, 8)?,
        frames: 1,
        bit_depth: 8,
        color: "rgb",
        has_alpha: channels == 4,
        ..HeaderInfo::default()
    })
}

/// Child boxes of an ISO-BMFF container body: `(type, body)`, at most 1024.
fn bmff_children(data: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while out.len() < 1024 {
        let Some(size) = be32(data, at) else { break };
        let Some(kind) = slice(data, at.saturating_add(4), 4) else {
            break;
        };
        let (header, len) = match size {
            0 => (8, data.len().saturating_sub(at)),
            1 => {
                let hi = be32(data, at.saturating_add(8));
                let lo = be32(data, at.saturating_add(12));
                let Some(len) = hi
                    .zip(lo)
                    .and_then(|(h, l)| usize::try_from((u64::from(h) << 32) | u64::from(l)).ok())
                else {
                    break;
                };
                (16, len)
            }
            n => (8, n as usize),
        };
        let Some(body) = len
            .checked_sub(header)
            .and_then(|n| slice(data, at.saturating_add(header), n))
        else {
            break;
        };
        out.push(([kind[0], kind[1], kind[2], kind[3]], body));
        at = at.saturating_add(len);
    }
    out
}

/// The largest `ispe` (image spatial extent) declared in `meta/iprp/ipco`.
/// HEVC decoders take the size from the bitstream, but a file that declares
/// an enormous item is rejected on that claim alone.
fn largest_ispe(data: &[u8]) -> Option<(u32, u32)> {
    fn find<'a>(d: &'a [u8], k: &[u8; 4]) -> Option<&'a [u8]> {
        bmff_children(d)
            .into_iter()
            .find(|(kind, _)| kind == k)
            .map(|(_, b)| b)
    }
    let meta = find(data, b"meta")?;
    let ipco = find(find(meta.get(4..)?, b"iprp")?, b"ipco")?;
    bmff_children(ipco)
        .into_iter()
        .filter(|(kind, _)| kind == b"ispe")
        .filter_map(|(_, b)| Some((be32(b, 4)?, be32(b, 8)?)))
        .max_by_key(|(w, h)| u64::from(*w) * u64::from(*h))
}

fn heif(data: &[u8]) -> Option<HeaderInfo> {
    let info = heifer::read_info(data).ok()?;
    let meta = heifer::read_metadata(data).ok();
    let (width, height) = match largest_ispe(data) {
        Some((w, h))
            if u64::from(w) * u64::from(h) > u64::from(info.width) * u64::from(info.height) =>
        {
            (w, h)
        }
        _ => (info.width, info.height),
    };
    Some(HeaderInfo {
        width,
        height,
        frames: 1,
        bit_depth: info.bit_depth,
        color: "ycbcr",
        has_alpha: info.has_alpha,
        icc: meta.as_ref().is_some_and(|m| m.icc_profile.is_some()),
        exif: meta.as_ref().and_then(|m| m.exif.clone()),
        xmp: meta.as_ref().is_some_and(|m| m.xmp.is_some()),
        ..HeaderInfo::default()
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn garbage_is_rejected_for_every_format() {
        for f in [PNG, JPEG, GIF, WEBP, TIFF, BMP, ICO, QOI, AVIF, HEIC] {
            assert!(
                scan(f, b"\0\x01garbage-bytes-that-are-not-an-image").is_err(),
                "{f}"
            );
            assert!(scan(f, b"").is_err(), "{f}");
        }
    }

    #[test]
    fn qoi_header() {
        let mut d = b"qoif".to_vec();
        d.extend_from_slice(&7u32.to_be_bytes());
        d.extend_from_slice(&5u32.to_be_bytes());
        d.extend_from_slice(&[4, 0]);
        let i = scan(QOI, &d).unwrap();
        assert_eq!((i.width, i.height, i.has_alpha), (7, 5, true));
    }
}
