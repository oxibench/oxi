//! Inputs that common converters take and the core format table does not
//! list: Photoshop (`.psd`, its flattened composite image), TGA and Netpbm
//! (PBM, PGM, PPM, PAM). Read only; ids match `oxi-detect`'s extra table.
//!
//! PSD is read here with bounds-checked code: the header, the colour-mode
//! palette, the ICC profile and resolution from the image resources, the
//! layer count's sign (whether the first extra channel is transparency), and
//! the composite image, raw or PackBits-compressed. TGA and Netpbm use the
//! pure-Rust decoders of the `image` crate behind the same header checks.

use crate::header::HeaderInfo;
use crate::util::{be16, be32, corrupt, truncated};
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{Ctx, FormatId, OxiError, Result};

/// Photoshop document.
pub(crate) const PSD: FormatId = FormatId("psd");
/// Truevision TGA.
pub(crate) const TGA: FormatId = FormatId("tga");
/// Netpbm (PBM, PGM, PPM, PAM).
pub(crate) const PNM: FormatId = FormatId("pnm");

// ---------------------------------------------------------------- headers

/// PSD header: 26 bytes, big-endian.
pub(crate) fn psd_header(data: &[u8]) -> Option<HeaderInfo> {
    if data.get(..4)? != b"8BPS" || be16(data, 4)? != 1 {
        return None;
    }
    let channels = be16(data, 12)?;
    let depth = be16(data, 22)?;
    let mode = be16(data, 24)?;
    Some(HeaderInfo {
        width: be32(data, 18)?,
        height: be32(data, 14)?,
        frames: 1,
        bit_depth: u8::try_from(depth).ok()?,
        color: match mode {
            1 | 8 => "gray",
            2 => "palette",
            4 => "cmyk",
            _ => "rgb",
        },
        has_alpha: (mode == 3 && channels > 3) || (mode == 1 && channels > 1),
        ..HeaderInfo::default()
    })
}

/// TGA header: 18 bytes, little-endian, no magic; the image type and the
/// pixel depth must be ones TGA defines.
pub(crate) fn tga_header(data: &[u8]) -> Option<HeaderInfo> {
    let kind = *data.get(2)?;
    let bpp = *data.get(16)?;
    if !matches!(kind, 1 | 2 | 3 | 9 | 10 | 11) || !matches!(bpp, 8 | 15 | 16 | 24 | 32) {
        return None;
    }
    let le16 = |at: usize| Some(u16::from_le_bytes([*data.get(at)?, *data.get(at + 1)?]));
    Some(HeaderInfo {
        width: u32::from(le16(12)?),
        height: u32::from(le16(14)?),
        frames: 1,
        bit_depth: 8,
        color: match kind {
            3 | 11 => "gray",
            1 | 9 => "palette",
            _ => "rgb",
        },
        has_alpha: bpp == 32 || (*data.get(17)? & 0x0F) > 0,
        ..HeaderInfo::default()
    })
}

/// Netpbm header: `P1`–`P7`, then whitespace-separated numbers with `#`
/// comments (PAM: `WIDTH` and `HEIGHT` lines).
pub(crate) fn pnm_header(data: &[u8]) -> Option<HeaderInfo> {
    let kind = match data.get(..2)? {
        [b'P', k @ b'1'..=b'7'] => *k,
        _ => return None,
    };
    let head = data.get(..data.len().min(4096))?;
    let text = String::from_utf8_lossy(head);
    let (w, h) = if kind == b'7' {
        let mut w = None;
        let mut h = None;
        for line in text.lines() {
            let mut it = line.split_whitespace();
            match it.next() {
                Some("WIDTH") => w = it.next().and_then(|v| v.parse().ok()),
                Some("HEIGHT") => h = it.next().and_then(|v| v.parse().ok()),
                Some("ENDHDR") => break,
                _ => {}
            }
        }
        (w?, h?)
    } else {
        let mut nums = text
            .get(2..)?
            .lines()
            .map(|l| l.split('#').next().unwrap_or(""))
            .flat_map(str::split_whitespace)
            .map(|t| t.parse::<u32>().ok());
        (nums.next()??, nums.next()??)
    };
    Some(HeaderInfo {
        width: w,
        height: h,
        frames: 1,
        bit_depth: 8,
        color: if matches!(kind, b'1' | b'2' | b'4' | b'5') {
            "gray"
        } else {
            "rgb"
        },
        ..HeaderInfo::default()
    })
}

// ---------------------------------------------------------------- PSD pixels

/// A length-prefixed section: `(start of its data, end)`.
fn section(data: &[u8], at: usize) -> Option<(usize, usize)> {
    let len = usize::try_from(be32(data, at)?).ok()?;
    let start = at.checked_add(4)?;
    let end = start.checked_add(len)?;
    (end <= data.len()).then_some((start, end))
}

/// Unpack one PackBits row into `out` (exactly `out.len()` bytes).
fn packbits(src: &[u8], out: &mut [u8]) -> Option<()> {
    let (mut i, mut o) = (0usize, 0usize);
    while o < out.len() {
        let n = *src.get(i)? as i8;
        i += 1;
        if n >= 0 {
            let len = n as usize + 1;
            out.get_mut(o..o + len)?
                .copy_from_slice(src.get(i..i + len)?);
            i += len;
            o += len;
        } else if n != -128 {
            let len = (1 - i32::from(n)) as usize;
            let b = *src.get(i)?;
            i += 1;
            out.get_mut(o..o + len)?.fill(b);
            o += len;
        }
    }
    Some(())
}

/// Decode a PSD's composite image.
pub(crate) fn decode_psd(ctx: &Ctx, data: &[u8], info: &HeaderInfo) -> Result<Raster> {
    let bad = |m: &str| corrupt(PSD, m);
    let channels = usize::from(be16(data, 12).ok_or_else(|| truncated(PSD))?);
    let depth = be16(data, 22).ok_or_else(|| truncated(PSD))?;
    let mode = be16(data, 24).ok_or_else(|| truncated(PSD))?;
    if !(1..=56).contains(&channels) {
        return Err(bad("the channel count is outside 1 to 56"));
    }
    if !matches!(depth, 8 | 16) || !matches!(mode, 1 | 2 | 3 | 4 | 8) {
        return Err(OxiError::unsupported(
            "E-IMAGE-PSD-MODE",
            format!(
                "this Photoshop file is {}-bit {}, which is not supported (8 or 16-bit RGB, CMYK, greyscale, duotone or indexed are)",
                depth,
                match mode {
                    0 => "bitmap",
                    7 => "multichannel",
                    9 => "Lab",
                    _ => "colour",
                }
            ),
        )
        .with_hint("in Photoshop, choose Image › Mode › RGB Color and 8 Bits/Channel, then save again"));
    }
    let (w, h) = (info.width as usize, info.height as usize);
    // Colour mode data (the palette of an indexed image).
    let (cm_start, cm_end) = section(data, 26).ok_or_else(|| truncated(PSD))?;
    let palette = data.get(cm_start..cm_end).unwrap_or_default();
    // Image resources: ICC profile (0x040F) and resolution (0x03ED).
    let (res_start, res_end) = section(data, cm_end).ok_or_else(|| truncated(PSD))?;
    let (mut icc, mut dpi) = (None, None);
    let mut p = res_start;
    while p + 12 <= res_end && data.get(p..p + 4) == Some(b"8BIM") {
        let id = be16(data, p + 4).unwrap_or(0);
        let name_len = usize::from(data.get(p + 6).copied().unwrap_or(0));
        // The Pascal name is padded to an even length, length byte included.
        let after_name = p + 6 + ((name_len + 2) & !1);
        let Some((d0, d1)) = section(data, after_name).filter(|(_, e)| *e <= res_end) else {
            break;
        };
        let body = data.get(d0..d1).unwrap_or_default();
        match id {
            0x040F => icc = Some(body.to_vec()),
            0x03ED => {
                // hRes as 16.16 fixed point in pixels per inch.
                if let Some(x) = be32(body, 0) {
                    let v = x as f32 / 65536.0;
                    if v > 1.0 {
                        dpi = Some((v, v));
                    }
                }
            }
            _ => {}
        }
        p = d1 + (d1 - d0) % 2;
    }
    // Layer and mask information: a negative layer count means the first
    // extra channel of the composite holds its transparency.
    let (lm_start, lm_end) = section(data, res_end).ok_or_else(|| truncated(PSD))?;
    let alpha_in_composite =
        lm_end >= lm_start + 6 && be16(data, lm_start + 4).is_some_and(|n| (n as i16) < 0);
    // Image data.
    let mut p = lm_end;
    let compression = be16(data, p).ok_or_else(|| truncated(PSD))?;
    p += 2;
    let bps = usize::from(depth / 8);
    let row = w
        .checked_mul(bps)
        .ok_or_else(|| bad("the width overflows"))?;
    let plane = row
        .checked_mul(h)
        .ok_or_else(|| bad("the image size overflows"))?;
    let used = match mode {
        3 | 4 => {
            if channels < if mode == 3 { 3 } else { 4 } {
                return Err(bad("an RGB or CMYK image has too few channels"));
            }
            if mode == 3 { 3 } else { 4 }
        }
        _ => 1,
    };
    let alpha = alpha_in_composite && channels > used;
    let read = used + usize::from(alpha);
    ctx.limits.check_decompressed(
        (plane as u64).saturating_mul(read as u64),
        data.len() as u64,
    )?;
    let mut planes: Vec<Vec<u8>> = Vec::with_capacity(read);
    match compression {
        0 => {
            for c in 0..read {
                let at = p + c * plane;
                planes.push(
                    data.get(at..at + plane)
                        .ok_or_else(|| truncated(PSD))?
                        .to_vec(),
                );
            }
        }
        1 => {
            // A byte count per row of every channel, then the rows.
            let counts_len = channels
                .checked_mul(h)
                .and_then(|n| n.checked_mul(2))
                .ok_or_else(|| bad("the row table overflows"))?;
            let counts = data.get(p..p + counts_len).ok_or_else(|| truncated(PSD))?;
            let mut src = p + counts_len;
            for c in 0..channels {
                ctx.check_cancelled()?;
                let mut out = vec![0u8; if c < read { plane } else { 0 }];
                for y in 0..h {
                    let n = usize::from(be16(counts, (c * h + y) * 2).unwrap_or(0));
                    let rowsrc = data.get(src..src + n).ok_or_else(|| truncated(PSD))?;
                    if c < read {
                        let dst = out
                            .get_mut(y * row..(y + 1) * row)
                            .ok_or_else(|| bad("row out of range"))?;
                        packbits(rowsrc, dst).ok_or_else(|| bad("a compressed row is damaged"))?;
                    }
                    src += n;
                }
                if c < read {
                    planes.push(out);
                } else {
                    break;
                }
            }
        }
        _ => {
            return Err(OxiError::unsupported(
                "E-IMAGE-PSD-COMPRESSION",
                "this Photoshop file's composite image is ZIP-compressed, which is not supported",
            )
            .with_hint("save it again from Photoshop with Maximize Compatibility on"));
        }
    }
    ctx.progress(1, 1, "frame");
    // Interleave, converting CMYK and indexed colour to RGB.
    let sample = |c: usize, i: usize| -> u16 {
        let pl = planes.get(c).map(Vec::as_slice).unwrap_or_default();
        if bps == 2 {
            u16::from_be_bytes([
                pl.get(i * 2).copied().unwrap_or(0),
                pl.get(i * 2 + 1).copied().unwrap_or(0),
            ])
        } else {
            u16::from(pl.get(i).copied().unwrap_or(0))
        }
    };
    let max = if bps == 2 { 65535u32 } else { 255 };
    let (format, out_ch) = match (mode, alpha, bps) {
        (1 | 8, false, 1) => (PixelFormat::L8, 1),
        (1 | 8, true, 1) => (PixelFormat::La8, 2),
        (1 | 8, false, _) => (PixelFormat::L16, 1),
        (1 | 8, true, _) => (PixelFormat::La16, 2),
        (_, false, 1) => (PixelFormat::Rgb8, 3),
        (_, true, 1) => (PixelFormat::Rgba8, 4),
        (_, false, _) => (PixelFormat::Rgb16, 3),
        (_, true, _) => (PixelFormat::Rgba16, 4),
    };
    let pixels = w
        .checked_mul(h)
        .ok_or_else(|| bad("the image size overflows"))?;
    let mut buf = Vec::with_capacity(pixels.saturating_mul(out_ch * bps));
    let mut push = |v: u32| {
        if bps == 2 {
            buf.extend_from_slice(&(v.min(65535) as u16).to_ne_bytes());
        } else {
            buf.push(v.min(255) as u8);
        }
    };
    for i in 0..pixels {
        match mode {
            1 | 8 => push(u32::from(sample(0, i))),
            2 => {
                let k = sample(0, i) as usize;
                for c in 0..3 {
                    push(u32::from(palette.get(c * 256 + k).copied().unwrap_or(0)));
                }
            }
            4 => {
                // Photoshop stores CMYK inverted (max = no ink).
                let k = u32::from(sample(3, i));
                for c in 0..3 {
                    push(u32::from(sample(c, i)) * k / max);
                }
            }
            _ => {
                for c in 0..3 {
                    push(u32::from(sample(c, i)));
                }
            }
        }
        if alpha {
            push(u32::from(sample(used, i)));
        }
    }
    let mut r = Raster::still(info.width, info.height, format, buf);
    // A CMYK profile does not describe the RGB pixels made here.
    r.icc = icc.filter(|p| mode != 4 && p.len() >= 132).map(Into::into);
    r.dpi = dpi;
    Ok(r)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
pub(crate) mod tests {
    use super::*;

    /// A PSD with the given composite planes (raw or PackBits), mode and depth.
    pub(crate) fn psd(
        w: u32,
        h: u32,
        mode: u16,
        planes: &[Vec<u8>],
        rle: bool,
        layers: i16,
    ) -> Vec<u8> {
        let mut v = b"8BPS\x00\x01\0\0\0\0\0\0".to_vec();
        v.extend_from_slice(&(planes.len() as u16).to_be_bytes());
        v.extend_from_slice(&h.to_be_bytes());
        v.extend_from_slice(&w.to_be_bytes());
        v.extend_from_slice(&8u16.to_be_bytes());
        v.extend_from_slice(&mode.to_be_bytes());
        v.extend_from_slice(&0u32.to_be_bytes());
        // Image resources: resolution 300 dpi.
        let mut res = b"8BIM\x03\xED\0\0".to_vec();
        res.extend_from_slice(&16u32.to_be_bytes());
        res.extend_from_slice(&(300u32 << 16).to_be_bytes());
        res.extend_from_slice(&[0; 12]);
        v.extend_from_slice(&(res.len() as u32).to_be_bytes());
        v.extend(res);
        // Layer and mask information: a layer info block with the given count.
        let mut lm = 2u32.to_be_bytes().to_vec();
        lm.extend_from_slice(&layers.to_be_bytes());
        v.extend_from_slice(&(lm.len() as u32).to_be_bytes());
        v.extend(lm);
        if rle {
            v.extend_from_slice(&1u16.to_be_bytes());
            let mut rows = Vec::new();
            let mut counts = Vec::new();
            for p in planes {
                for row in p.chunks(w as usize) {
                    // Literal runs of up to 128 bytes.
                    let mut enc = Vec::new();
                    for chunk in row.chunks(128) {
                        enc.push((chunk.len() - 1) as u8);
                        enc.extend_from_slice(chunk);
                    }
                    counts.extend_from_slice(&(enc.len() as u16).to_be_bytes());
                    rows.extend(enc);
                }
            }
            v.extend(counts);
            v.extend(rows);
        } else {
            v.extend_from_slice(&0u16.to_be_bytes());
            for p in planes {
                v.extend_from_slice(p);
            }
        }
        v
    }

    fn run(data: &[u8]) -> Result<Raster> {
        let ctx = Ctx::new(std::sync::Arc::new(oxi_core::Registry::new()));
        let info = psd_header(data).ok_or_else(|| truncated(PSD))?;
        decode_psd(&ctx, data, &info)
    }

    #[test]
    fn psd_rgb_raw_and_packbits_decode_to_the_same_pixels() {
        let planes = vec![
            vec![255, 0, 0, 10],
            vec![0, 255, 0, 20],
            vec![0, 0, 255, 30],
        ];
        for rle in [false, true] {
            let r = run(&psd(2, 2, 3, &planes, rle, 1)).unwrap();
            assert_eq!(r.format, PixelFormat::Rgb8);
            assert_eq!((r.width, r.height), (2, 2));
            assert_eq!(&r.frames[0].data[..6], &[255, 0, 0, 0, 255, 0]);
            assert_eq!(&r.frames[0].data[9..], &[10, 20, 30]);
            assert_eq!(r.dpi, Some((300.0, 300.0)));
        }
    }

    #[test]
    fn psd_alpha_only_when_the_layer_count_says_so() {
        let planes = vec![vec![1; 4], vec![2; 4], vec![3; 4], vec![128; 4]];
        let with = run(&psd(2, 2, 3, &planes, true, -1)).unwrap();
        assert_eq!(with.format, PixelFormat::Rgba8);
        assert_eq!(&with.frames[0].data[..4], &[1, 2, 3, 128]);
        // A saved selection is not transparency.
        let without = run(&psd(2, 2, 3, &planes, true, 1)).unwrap();
        assert_eq!(without.format, PixelFormat::Rgb8);
        // Greyscale and inverted CMYK.
        let g = run(&psd(2, 1, 1, &[vec![7, 9]], false, 0)).unwrap();
        assert_eq!(
            (g.format, g.frames[0].data.clone()),
            (PixelFormat::L8, vec![7, 9])
        );
        let cmyk = run(&psd(
            1,
            1,
            4,
            &[vec![255], vec![0], vec![255], vec![255]],
            false,
            0,
        ))
        .unwrap();
        assert_eq!(cmyk.frames[0].data, vec![255, 0, 255]);
    }

    #[test]
    fn hostile_psds_are_errors_not_panics() {
        let good = psd(4, 4, 3, &[vec![1; 16], vec![2; 16], vec![3; 16]], true, 1);
        for cut in [27, 40, 60, good.len() - 1] {
            assert!(run(&good[..cut]).is_err(), "cut at {cut}");
        }
        // A row count table claiming huge rows.
        let mut bad = good.clone();
        let at = bad.len() - 3 * 4 * 5 - 24;
        bad[at] = 0xFF;
        assert!(run(&bad).is_err());
        // Bitmap mode and 32-bit depth are refused with a code.
        let mut bitmap = good.clone();
        bitmap[25] = 0;
        assert_eq!(run(&bitmap).unwrap_err().code, "E-IMAGE-PSD-MODE");
        let mut deep = good.clone();
        deep[23] = 32;
        assert_eq!(run(&deep).unwrap_err().code, "E-IMAGE-PSD-MODE");
        // PackBits that overruns its row.
        let mut out = [0u8; 4];
        assert!(packbits(&[0x7F, 1, 2], &mut out).is_none());
        assert!(packbits(&[0xFE], &mut out).is_none());
    }

    #[test]
    fn tga_and_pnm_headers() {
        let mut tga = vec![0u8; 18];
        tga[2] = 2;
        tga[12..14].copy_from_slice(&640u16.to_le_bytes());
        tga[14..16].copy_from_slice(&480u16.to_le_bytes());
        tga[16] = 24;
        let i = tga_header(&tga).unwrap();
        assert_eq!((i.width, i.height, i.color), (640, 480, "rgb"));
        tga[2] = 4;
        assert!(tga_header(&tga).is_none());
        let i = pnm_header(b"P6\n# a comment\n320 200\n255\n").unwrap();
        assert_eq!((i.width, i.height), (320, 200));
        let i =
            pnm_header(b"P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n")
                .unwrap();
        assert_eq!((i.width, i.height), (3, 2));
        assert!(pnm_header(b"P6\n").is_none());
        assert!(pnm_header(b"P9\n1 1\n").is_none());
    }
}
