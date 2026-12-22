//! Lossless metadata edits on PNG, JPEG and WebP containers: chunks and
//! segments are added or dropped and the compressed pixel data is copied
//! byte for byte.

use crate::header::{jpeg_segments, png_chunks, vp8_dims, webp_chunks};
use crate::util::{slice, truncated};
use oxi_core::format::{JPEG, PNG, WEBP};
use oxi_core::{Ctx, FormatId, OxiError, Result};

/// What to do with one kind of metadata.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) enum Edit {
    /// Leave it as it is.
    #[default]
    Keep,
    /// Remove it.
    Remove,
    /// Replace it with these bytes (EXIF without the `Exif\0\0` prefix).
    Set(Vec<u8>),
}

impl Edit {
    fn touches(&self) -> bool {
        !matches!(self, Edit::Keep)
    }
}

/// A metadata edit.
#[derive(Debug, Clone, Default)]
pub(crate) struct MetaEdit {
    pub exif: Edit,
    pub xmp: Edit,
    /// `Set` is honoured for JPEG and WebP; PNG would need recompression.
    pub icc: Edit,
    /// Also remove comments, text chunks, timestamps, IPTC and C2PA blocks,
    /// and (JPEG) extra pictures and video stored after the image.
    pub text: bool,
}

/// Whether `format` supports lossless container edits.
pub(crate) fn supports(format: FormatId) -> bool {
    format == PNG || format == JPEG || format == WEBP
}

/// Rewrite the container of `data` with `edit` applied.
pub(crate) fn rewrite(
    ctx: &Ctx,
    format: FormatId,
    data: &[u8],
    edit: &MetaEdit,
) -> Result<Vec<u8>> {
    if format == PNG {
        rewrite_png(data, edit)
    } else if format == JPEG {
        rewrite_jpeg(ctx, data, edit)
    } else if format == WEBP {
        rewrite_webp(data, edit)
    } else {
        Err(OxiError::internal(format!(
            "no container editor for {format}"
        )))
    }
}

// ---------------------------------------------------------------- PNG

/// Append one PNG chunk.
pub(crate) fn png_chunk(out: &mut Vec<u8>, typ: &[u8; 4], body: &[u8]) -> Result<()> {
    let len = u32::try_from(body.len())
        .map_err(|_| OxiError::limit("input", "PNG chunk larger than 4 GB"))?;
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(typ);
    out.extend_from_slice(body);
    out.extend_from_slice(&oxi_render::crc32(&[typ, body]).to_be_bytes());
    Ok(())
}

/// The iTXt payload carrying an XMP packet.
pub(crate) fn png_xmp_payload(xmp: &[u8]) -> Vec<u8> {
    let mut p = b"XML:com.adobe.xmp\0\0\0\0\0".to_vec();
    p.extend_from_slice(xmp);
    p
}

fn png_text_keyword(body: &[u8]) -> &[u8] {
    let end = body.iter().position(|b| *b == 0).unwrap_or(body.len());
    &body[..end]
}

fn rewrite_png(data: &[u8], edit: &MetaEdit) -> Result<Vec<u8>> {
    let chunks = png_chunks(data).ok_or_else(|| truncated(PNG))?;
    if matches!(edit.icc, Edit::Set(_)) {
        return Err(OxiError::internal(
            "setting a PNG ICC profile needs re-encoding",
        ));
    }
    let mut out = Vec::with_capacity(data.len() + 64);
    out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    for (typ, start, len) in chunks {
        let body = slice(data, start, len).ok_or_else(|| truncated(PNG))?;
        let is_text = matches!(&typ, b"tEXt" | b"zTXt" | b"iTXt");
        let keyword = if is_text {
            png_text_keyword(body)
        } else {
            &[][..]
        };
        let drop = match &typ {
            b"eXIf" => edit.exif.touches(),
            b"iCCP" => edit.icc.touches(),
            b"tIME" | b"caBX" => edit.text,
            _ if is_text && keyword == b"XML:com.adobe.xmp" => edit.xmp.touches(),
            _ if is_text && keyword.starts_with(b"Raw profile type") => {
                edit.exif.touches() || edit.text
            }
            _ if is_text => edit.text,
            _ => false,
        };
        if !drop {
            let raw = slice(data, start - 8, len + 12).ok_or_else(|| truncated(PNG))?;
            out.extend_from_slice(raw);
        }
        if &typ == b"IHDR" {
            if let Edit::Set(exif) = &edit.exif {
                png_chunk(&mut out, b"eXIf", exif)?;
            }
            if let Edit::Set(xmp) = &edit.xmp {
                png_chunk(&mut out, b"iTXt", &png_xmp_payload(xmp))?;
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- JPEG

const XMP_STD: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const XMP_EXT: &[u8] = b"http://ns.adobe.com/xmp/extension/\0";
const ICC_SIG: &[u8] = b"ICC_PROFILE\0";

fn jpeg_segment(out: &mut Vec<u8>, marker: u8, parts: &[&[u8]]) -> bool {
    let len: usize = parts.iter().map(|p| p.len()).sum::<usize>() + 2;
    let Ok(len16) = u16::try_from(len) else {
        return false;
    };
    out.extend_from_slice(&[0xFF, marker]);
    out.extend_from_slice(&len16.to_be_bytes());
    for p in parts {
        out.extend_from_slice(p);
    }
    true
}

/// Append APP segments carrying EXIF, XMP and ICC.
pub(crate) fn jpeg_meta_segments(ctx: &Ctx, out: &mut Vec<u8>, edit: &MetaEdit) {
    if let Edit::Set(exif) = &edit.exif
        && !jpeg_segment(out, 0xE1, &[b"Exif\0\0", exif])
    {
        ctx.warn(
            "W-IMAGE-EXIF-DROPPED",
            "the EXIF block is larger than one JPEG segment (64 KB) and was dropped",
        );
    }
    if let Edit::Set(xmp) = &edit.xmp
        && !jpeg_segment(out, 0xE1, &[XMP_STD, xmp])
    {
        ctx.warn(
            "W-IMAGE-XMP-DROPPED",
            "the XMP packet is larger than one JPEG segment (64 KB) and was dropped",
        );
    }
    if let Edit::Set(icc) = &edit.icc {
        const CHUNK: usize = 65_519;
        let count = icc.len().div_ceil(CHUNK);
        match u8::try_from(count) {
            Ok(n) if n > 0 => {
                for (i, part) in icc.chunks(CHUNK).enumerate() {
                    let seq = u8::try_from(i + 1).unwrap_or(n);
                    jpeg_segment(out, 0xE2, &[ICC_SIG, &[seq, n], part]);
                }
            }
            _ => ctx.warn(
                "W-IMAGE-ICC-DROPPED",
                "the ICC profile is too large for JPEG and was dropped",
            ),
        }
    }
}

fn rewrite_jpeg(ctx: &Ctx, data: &[u8], edit: &MetaEdit) -> Result<Vec<u8>> {
    let segs = jpeg_segments(data).ok_or_else(|| truncated(JPEG))?;
    let Some(&(0xDA, sos_start, _)) = segs.last() else {
        return Err(truncated(JPEG));
    };
    let mut out = Vec::with_capacity(data.len() + 64);
    out.extend_from_slice(&[0xFF, 0xD8]);
    let mut inserted = false;
    let insert = |out: &mut Vec<u8>, inserted: &mut bool| {
        if !*inserted {
            jpeg_meta_segments(ctx, out, edit);
            *inserted = true;
        }
    };
    for (i, &(marker, start, len)) in segs.iter().enumerate() {
        if marker == 0xDA {
            break;
        }
        let body = slice(data, start, len).ok_or_else(|| truncated(JPEG))?;
        let is_jfif = marker == 0xE0 && body.starts_with(b"JFIF\0");
        if !(i == 0 && is_jfif) {
            insert(&mut out, &mut inserted);
        }
        if !jpeg_drops(marker, body, edit) {
            let raw = slice(data, start - 4, len + 4).ok_or_else(|| truncated(JPEG))?;
            out.extend_from_slice(raw);
        }
    }
    insert(&mut out, &mut inserted);
    if edit.text {
        copy_scans(ctx, data, sos_start - 4, &mut out, edit)?;
    } else {
        let rest = data.get(sos_start - 4..).ok_or_else(|| truncated(JPEG))?;
        out.extend_from_slice(rest);
    }
    Ok(out)
}

/// Whether `edit` removes the segment with this marker and payload.
fn jpeg_drops(marker: u8, body: &[u8], edit: &MetaEdit) -> bool {
    match marker {
        0xE1 if body.starts_with(b"Exif\0\0") => edit.exif.touches(),
        0xE1 if body.starts_with(XMP_STD) || body.starts_with(XMP_EXT) => edit.xmp.touches(),
        0xE2 if body.starts_with(ICC_SIG) => edit.icc.touches(),
        // The index of the extra pictures that are cut off below.
        0xE2 if body.starts_with(b"MPF\0") => edit.text,
        // JFIF extension thumbnail.
        0xE0 if body.starts_with(b"JFXX\0") => edit.text,
        // APP11 carries JUMBF boxes (C2PA), 0xED IPTC, 0xFE comments.
        0xEB | 0xFE | 0xED | 0xEC => edit.text,
        _ => false,
    }
}

/// Copy the scans from the first SOS marker at `off` up to the end-of-image
/// marker. Whatever follows it (motion-photo video, further pictures with
/// their own EXIF) is left out.
fn copy_scans(
    ctx: &Ctx,
    data: &[u8],
    mut off: usize,
    out: &mut Vec<u8>,
    edit: &MetaEdit,
) -> Result<()> {
    loop {
        // `off` is at a marker that has a length: SOS, DHT, DQT, APPn...
        let marker = *data.get(off + 1).ok_or_else(|| truncated(JPEG))?;
        let len = slice(data, off + 2, 2).ok_or_else(|| truncated(JPEG))?;
        let len = usize::from(u16::from_be_bytes([len[0], len[1]]));
        let seg = slice(data, off, len + 2).ok_or_else(|| truncated(JPEG))?;
        let body = seg.get(4..).ok_or_else(|| truncated(JPEG))?;
        if !jpeg_drops(marker, body, edit) {
            out.extend_from_slice(seg);
        }
        off += seg.len();
        // Entropy-coded data runs to the next marker; FF00 is a stuffed byte,
        // FFD0..FFD7 are restarts and FFFF is padding.
        let rest = data.get(off..).ok_or_else(|| truncated(JPEG))?;
        let Some(next) = rest
            .windows(2)
            .position(|w| w[0] == 0xFF && !matches!(w[1], 0x00 | 0x01 | 0xD0..=0xD7 | 0xFF))
        else {
            // No end marker: a cut-off file, kept as it is.
            out.extend_from_slice(rest);
            return Ok(());
        };
        out.extend_from_slice(&rest[..next]);
        off += next;
        if data.get(off + 1) == Some(&0xD9) {
            out.extend_from_slice(&[0xFF, 0xD9]);
            warn_trailing(ctx, data.get(off + 2..).unwrap_or_default());
            return Ok(());
        }
    }
}

fn warn_trailing(ctx: &Ctx, tail: &[u8]) {
    if tail.iter().all(|b| *b == 0) {
        return;
    }
    if tail.windows(4).any(|w| w == b"ftyp") {
        ctx.warn(
            "W-IMAGE-MOTION-REMOVED",
            "the motion-photo video stored after the picture was removed",
        );
    } else {
        ctx.warn(
            "W-IMAGE-TRAILING-REMOVED",
            "data stored after the end of the picture, such as extra images or an \
             HDR gain map, was removed",
        );
    }
}

// ---------------------------------------------------------------- WebP

/// Append one RIFF chunk with padding.
pub(crate) fn webp_chunk(out: &mut Vec<u8>, typ: &[u8; 4], body: &[u8]) -> Result<()> {
    let len = u32::try_from(body.len())
        .map_err(|_| OxiError::limit("input", "WebP chunk larger than 4 GB"))?;
    out.extend_from_slice(typ);
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(body);
    if body.len() % 2 == 1 {
        out.push(0);
    }
    Ok(())
}

/// Wrap chunks into a RIFF/WEBP file.
pub(crate) fn webp_riff(chunks: Vec<u8>) -> Result<Vec<u8>> {
    let size = u32::try_from(chunks.len() + 4)
        .map_err(|_| OxiError::limit("input", "WebP file larger than 4 GB"))?;
    let mut out = Vec::with_capacity(chunks.len() + 12);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&chunks);
    Ok(out)
}

/// The VP8X chunk payload.
pub(crate) fn vp8x(flags: u8, width: u32, height: u32) -> [u8; 10] {
    let w = width.saturating_sub(1).to_le_bytes();
    let h = height.saturating_sub(1).to_le_bytes();
    [flags, 0, 0, 0, w[0], w[1], w[2], h[0], h[1], h[2]]
}

/// VP8X flag bits.
pub(crate) mod vp8x_flags {
    pub const ICC: u8 = 0x20;
    pub const ALPHA: u8 = 0x10;
    pub const EXIF: u8 = 0x08;
    pub const XMP: u8 = 0x04;
    pub const ANIM: u8 = 0x02;
}

fn rewrite_webp(data: &[u8], edit: &MetaEdit) -> Result<Vec<u8>> {
    use vp8x_flags::*;
    let chunks = webp_chunks(data).ok_or_else(|| truncated(WEBP))?;
    let get = |want: &[u8; 4]| {
        chunks
            .iter()
            .find(|(t, _, _)| t == want)
            .and_then(|&(_, s, l)| slice(data, s, l))
    };
    let pick = |e: &Edit, existing: Option<&[u8]>| -> Option<Vec<u8>> {
        match e {
            Edit::Keep => existing.map(<[u8]>::to_vec),
            Edit::Remove => None,
            Edit::Set(v) => Some(v.clone()),
        }
    };
    let icc = pick(&edit.icc, get(b"ICCP"));
    let exif = pick(&edit.exif, get(b"EXIF"));
    let xmp = pick(&edit.xmp, get(b"XMP "));

    let (mut flags, mut width, mut height) = (0u8, 0u32, 0u32);
    let animated = chunks.iter().any(|(t, _, _)| t == b"ANIM");
    if let Some(v) = get(b"VP8X") {
        flags = *v.first().ok_or_else(|| truncated(WEBP))? & (ALPHA | ANIM);
        width = crate::util::le24(v, 4).ok_or_else(|| truncated(WEBP))? + 1;
        height = crate::util::le24(v, 7).ok_or_else(|| truncated(WEBP))? + 1;
    } else {
        for (t, s, l) in &chunks {
            if let Some(body) = slice(data, *s, *l)
                && let Some((w, h, a)) = vp8_dims(t, body)
            {
                (width, height) = (w, h);
                if a || chunks.iter().any(|(t, _, _)| t == b"ALPH") {
                    flags |= ALPHA;
                }
                break;
            }
        }
        if width == 0 {
            return Err(truncated(WEBP));
        }
    }
    if animated {
        flags |= ANIM;
    }
    if icc.is_some() {
        flags |= ICC;
    }
    if exif.is_some() {
        flags |= EXIF;
    }
    if xmp.is_some() {
        flags |= XMP;
    }

    let mut body = Vec::with_capacity(data.len() + 64);
    let extended = flags != 0 || get(b"VP8X").is_some();
    if extended {
        webp_chunk(&mut body, b"VP8X", &vp8x(flags, width, height))?;
        if let Some(icc) = &icc {
            webp_chunk(&mut body, b"ICCP", icc)?;
        }
    }
    for (t, s, l) in &chunks {
        if matches!(t, b"VP8X" | b"ICCP" | b"EXIF" | b"XMP ") || (t == b"C2PA" && edit.text) {
            continue;
        }
        let payload = slice(data, *s, *l).ok_or_else(|| truncated(WEBP))?;
        webp_chunk(&mut body, t, payload)?;
    }
    if extended {
        if let Some(exif) = &exif {
            webp_chunk(&mut body, b"EXIF", exif)?;
        }
        if let Some(xmp) = &xmp {
            webp_chunk(&mut body, b"XMP ", xmp)?;
        }
    }
    webp_riff(body)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    #[test]
    fn truncated_containers_error() {
        let edit = MetaEdit {
            exif: Edit::Remove,
            ..MetaEdit::default()
        };
        for f in [PNG, JPEG, WEBP] {
            assert!(rewrite(&ctx(), f, b"\x89PNG\r\n\x1a\n\0\0", &edit).is_err());
            assert!(rewrite(&ctx(), f, b"\xff\xd8\xff\xe1\xff\xff", &edit).is_err());
            assert!(rewrite(&ctx(), f, b"RIFF\x10\0\0\0WEBPVP8X", &edit).is_err());
        }
    }
}
