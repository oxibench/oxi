//! `pdf.convert.jpeg-pdf`: a JPEG as a one-page PDF without re-encoding.
//!
//! The JPEG's own bytes become the page image (`DCTDecode`), as `img2pdf` and
//! print drivers do, so the PDF is about the size of the photo and the pixels
//! are exactly the photo's. Decoding and storing the pixels losslessly instead
//! (the `pdf.encode.raster` route) makes a 3 MB photo a 20 MB PDF.
//!
//! The EXIF orientation is applied with the page's image matrix, an embedded
//! ICC profile becomes an `ICCBased` colour space, and the JFIF resolution
//! sets the page size. JPEGs a PDF reader may not take as they are (CMYK,
//! 12-bit, lossless, arithmetic-coded or hierarchical ones) go through the
//! decoder and the lossless route instead.

use crate::render::{FromImagesOpts, icc_fits, images_to_pdf};
use crate::util::{self, fmt_num, pdf_value};
use lopdf::{Dictionary, Document, Object, Stream};
use oxi_core::format::{JPEG, PDF};
use oxi_core::{Cost, Ctx, IrKind, Kind, OxiError, Result, Role, Signature, ToolOptions, Value};

/// Options for `pdf.convert.jpeg-pdf`.
#[derive(ToolOptions, Debug)]
pub struct JpegPdfOpts {
    /// Image resolution when the image does not say (dots per inch)
    #[opt(default = 72.0, range = 1.0..=10000.0)]
    dpi: f32,
}

pdf_tool! {
    /// `pdf.convert.jpeg-pdf`: the JPEG's bytes as the page image (planner edge).
    JpegToPdf {
        id: "pdf.convert.jpeg-pdf",
        summary: "Put a JPEG on a PDF page as it is, without re-encoding (orientation and colour profile kept)",
        signature: Signature::new(Kind::Format(JPEG), Kind::Format(PDF), Role::Convert),
        options: JpegPdfOpts,
        run: jpeg_to_pdf,
        cost: Cost { time: 2, ..Cost::LOSSLESS },
    }
}

/// What the PDF needs to know about a JPEG.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct JpegInfo {
    pub width: u32,
    pub height: u32,
    pub components: u8,
    /// EXIF orientation, 1 to 8.
    pub orientation: u16,
    /// Dots per inch from the JFIF header, when it gives units.
    pub dpi: Option<f32>,
    /// The ICC profile, reassembled from its APP2 chunks.
    pub icc: Option<Vec<u8>>,
    /// A PDF reader shows it as it is (8-bit, Huffman, baseline or
    /// progressive, one or three components).
    pub embeddable: bool,
}

fn corrupt(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-PDF-JPEG-CORRUPT", message)
        .with_hint("the JPEG is damaged or not a JPEG; open it in an image viewer to check")
}

fn be16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes([*b.get(at)?, *b.get(at + 1)?]))
}

/// Read the markers up to the first scan. Every length is checked against the
/// buffer; a JPEG that ends before its frame header is corrupt.
pub(crate) fn inspect(data: &[u8]) -> Result<JpegInfo> {
    if data.get(..3) != Some(&[0xFF, 0xD8, 0xFF]) {
        return Err(corrupt("this is not a JPEG (no start-of-image marker)"));
    }
    let mut info = JpegInfo {
        orientation: 1,
        ..JpegInfo::default()
    };
    let mut icc_chunks: Vec<(u8, Vec<u8>)> = Vec::new();
    let mut icc_count = 0u8;
    let mut frame = false;
    let mut supported = true;
    let mut p = 2usize;
    loop {
        // Fill bytes (0xFF runs) may precede a marker.
        while data.get(p) == Some(&0xFF) && data.get(p + 1) == Some(&0xFF) {
            p += 1;
        }
        let (Some(&0xFF), Some(&marker)) = (data.get(p), data.get(p + 1)) else {
            return Err(corrupt("the JPEG ends before its image data"));
        };
        p += 2;
        // Markers without a length.
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if marker == 0xD9 {
            return Err(corrupt("the JPEG ends before its image data"));
        }
        let len = usize::from(be16(data, p).ok_or_else(|| corrupt("truncated JPEG marker"))?);
        if len < 2 {
            return Err(corrupt("a JPEG marker has an impossible length"));
        }
        let body = data
            .get(p + 2..p + len)
            .ok_or_else(|| corrupt("the JPEG is cut short inside a marker"))?;
        match marker {
            0xC0..=0xCF if marker != 0xC4 && marker != 0xC8 && marker != 0xCC => {
                let precision = *body.first().ok_or_else(|| corrupt("empty frame header"))?;
                info.height =
                    u32::from(be16(body, 1).ok_or_else(|| corrupt("short frame header"))?);
                info.width = u32::from(be16(body, 3).ok_or_else(|| corrupt("short frame header"))?);
                info.components = *body.get(5).ok_or_else(|| corrupt("short frame header"))?;
                // SOF0 baseline, SOF1 extended and SOF2 progressive Huffman at
                // 8 bits are what PDF readers decode.
                supported &= matches!(marker, 0xC0..=0xC2) && precision == 8;
                frame = true;
            }
            0xE0 if body.starts_with(b"JFIF\0") => {
                let units = body.get(7).copied().unwrap_or(0);
                let x = f32::from(be16(body, 8).unwrap_or(0));
                info.dpi = match units {
                    1 if x > 1.0 => Some(x),
                    2 if x > 1.0 => Some(x * 2.54),
                    _ => None,
                };
            }
            0xE1 if body.starts_with(b"Exif\0\0") => {
                if let Some(o) = body.get(6..).and_then(exif_orientation) {
                    info.orientation = o;
                }
            }
            0xE2 if body.starts_with(b"ICC_PROFILE\0") => {
                // Chunk number and count, then the profile's bytes.
                if let (Some(&seq), Some(&count), Some(rest)) =
                    (body.get(12), body.get(13), body.get(14..))
                {
                    icc_count = count;
                    icc_chunks.push((seq, rest.to_vec()));
                }
            }
            0xDA => break,
            _ => {}
        }
        p += len;
    }
    if !frame || info.width == 0 || info.height == 0 {
        return Err(corrupt("the JPEG has no frame header or a zero size"));
    }
    info.embeddable = supported && matches!(info.components, 1 | 3);
    if icc_count > 0 && icc_chunks.len() == usize::from(icc_count) {
        icc_chunks.sort_by_key(|c| c.0);
        let icc: Vec<u8> = icc_chunks.into_iter().flat_map(|c| c.1).collect();
        // A profile header is 128 bytes with `acsp` at offset 36.
        if icc.len() >= 132 && icc.get(36..40) == Some(b"acsp") {
            info.icc = Some(icc);
        }
    }
    Ok(info)
}

/// The orientation tag (0x0112) of IFD0 in a TIFF-structured EXIF block.
fn exif_orientation(tiff: &[u8]) -> Option<u16> {
    let le = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let rd16 = |at: usize| -> Option<u16> {
        let b = [*tiff.get(at)?, *tiff.get(at + 1)?];
        Some(if le {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        })
    };
    let rd32 = |at: usize| -> Option<u32> {
        let b = [
            *tiff.get(at)?,
            *tiff.get(at + 1)?,
            *tiff.get(at + 2)?,
            *tiff.get(at + 3)?,
        ];
        Some(if le {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    };
    let ifd = usize::try_from(rd32(4)?).ok()?;
    let n = usize::from(rd16(ifd)?);
    for i in 0..n.min(512) {
        let e = ifd.checked_add(2)?.checked_add(i.checked_mul(12)?)?;
        if rd16(e)? == 0x0112 {
            let v = rd16(e + 8)?;
            return (1..=8).contains(&v).then_some(v);
        }
    }
    None
}

/// The JPEG without its metadata segments (EXIF, XMP, IPTC, comments), for
/// `strip_metadata`. The ICC profile and the JFIF header stay: they change how
/// the picture looks. Segments are copied up to the first scan, the rest as is.
fn strip_jpeg(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(data.get(..2).unwrap_or_default());
    let mut p = 2usize;
    while let (Some(&0xFF), Some(&marker)) = (data.get(p), data.get(p + 1)) {
        if marker == 0xDA {
            break;
        }
        let Some(len) = be16(data, p + 2).map(usize::from) else {
            break;
        };
        let Some(seg) = data.get(p..p + 2 + len) else {
            break;
        };
        let drop = matches!(marker, 0xE1 | 0xED | 0xFE)
            || (marker == 0xE2
                && !seg
                    .get(4..)
                    .is_some_and(|b| b.starts_with(b"ICC_PROFILE\0")));
        if !drop {
            out.extend_from_slice(seg);
        }
        p += 2 + len;
    }
    out.extend_from_slice(data.get(p..).unwrap_or_default());
    out
}

/// The image matrix for an EXIF orientation, mapping the image's unit square
/// onto a `w` by `h` page at the origin (`w` and `h` are the displayed size).
pub(crate) fn orientation_matrix(orientation: u16, w: f32, h: f32) -> [f32; 6] {
    // (a, b, c, d, e, f) of the unit-square transform, then scaled by the page.
    let (a, b, c, d, e, f) = match orientation {
        2 => (-1.0, 0.0, 0.0, 1.0, 1.0, 0.0),
        3 => (-1.0, 0.0, 0.0, -1.0, 1.0, 1.0),
        4 => (1.0, 0.0, 0.0, -1.0, 0.0, 1.0),
        5 => (0.0, -1.0, -1.0, 0.0, 1.0, 1.0),
        6 => (0.0, -1.0, 1.0, 0.0, 0.0, 1.0),
        7 => (0.0, 1.0, 1.0, 0.0, 0.0, 0.0),
        8 => (0.0, 1.0, -1.0, 0.0, 1.0, 0.0),
        _ => (1.0, 0.0, 0.0, 1.0, 0.0, 0.0),
    };
    [a * w, b * h, c * w, d * h, e * w, f * h]
}

fn jpeg_to_pdf(ctx: &Ctx, inputs: Vec<Value>, o: JpegPdfOpts) -> Result<Vec<Value>> {
    let blob = util::first_blob(inputs)?;
    ctx.limits.check_input(blob.data.len() as u64)?;
    let info = inspect(&blob.data)?;
    ctx.limits.check_pixels(info.width, info.height, 1)?;
    if !info.embeddable {
        // A JPEG some readers would not show: decode it and store the pixels.
        let raster = ctx
            .to_ir(Value::Bytes(blob), IrKind::Raster)?
            .into_raster()?;
        let opts = FromImagesOpts::fit(o.dpi);
        return Ok(vec![pdf_value(
            images_to_pdf(ctx, std::slice::from_ref(&raster), &opts)?,
            None,
        )]);
    }
    ctx.check_cancelled()?;
    let bytes = if ctx.strip_metadata {
        strip_jpeg(&blob.data)
    } else {
        blob.data.to_vec()
    };
    let dpi = info.dpi.filter(|d| d.is_finite()).unwrap_or(o.dpi);
    let (iw, ih) = (
        info.width as f32 * 72.0 / dpi,
        info.height as f32 * 72.0 / dpi,
    );
    let (pw, ph) = if info.orientation >= 5 {
        (ih, iw)
    } else {
        (iw, ih)
    };

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut img = Dictionary::new();
    img.set("Type", Object::Name(b"XObject".to_vec()));
    img.set("Subtype", Object::Name(b"Image".to_vec()));
    img.set("Width", i64::from(info.width));
    img.set("Height", i64::from(info.height));
    img.set("BitsPerComponent", 8);
    img.set("Filter", Object::Name(b"DCTDecode".to_vec()));
    let device: &[u8] = if info.components == 1 {
        b"DeviceGray"
    } else {
        b"DeviceRGB"
    };
    match info.icc.as_ref().filter(|p| icc_fits(p, device)) {
        Some(icc) => {
            let mut d = Dictionary::new();
            d.set("N", i64::from(info.components));
            d.set("Alternate", Object::Name(device.to_vec()));
            let icc_id = doc.add_object(util::compressed_stream(d, icc.clone()));
            img.set(
                "ColorSpace",
                vec![
                    Object::Name(b"ICCBased".to_vec()),
                    Object::Reference(icc_id),
                ],
            );
        }
        None => img.set("ColorSpace", Object::Name(device.to_vec())),
    }
    let img_id = doc.add_object(Stream::new(img, bytes));
    let m = orientation_matrix(info.orientation, pw, ph);
    let content = format!(
        "q {} {} {} {} {} {} cm /Im1 Do Q\n",
        fmt_num(m[0]),
        fmt_num(m[1]),
        fmt_num(m[2]),
        fmt_num(m[3]),
        fmt_num(m[4]),
        fmt_num(m[5])
    );
    let content_id = doc.add_object(util::compressed_stream(
        Dictionary::new(),
        content.into_bytes(),
    ));
    let mut xobj = Dictionary::new();
    xobj.set("Im1", Object::Reference(img_id));
    let mut res = Dictionary::new();
    res.set("XObject", xobj);
    let mut page = Dictionary::new();
    page.set("Type", Object::Name(b"Page".to_vec()));
    page.set("Parent", Object::Reference(pages_id));
    page.set(
        "MediaBox",
        vec![0.into(), 0.into(), util::real(pw), util::real(ph)],
    );
    page.set("Resources", res);
    page.set("Contents", Object::Reference(content_id));
    let page_id = doc.add_object(page);
    let mut tree = Dictionary::new();
    tree.set("Type", Object::Name(b"Pages".to_vec()));
    tree.set("Count", 1);
    tree.set("Kids", vec![Object::Reference(page_id)]);
    doc.objects.insert(pages_id, Object::Dictionary(tree));
    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", Object::Reference(pages_id));
    let cat = doc.add_object(catalog);
    doc.trailer.set("Root", Object::Reference(cat));
    ctx.progress(1, 1, "page");
    Ok(vec![pdf_value(util::save(ctx, &mut doc)?, None)])
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    /// A minimal marker stream: SOI, the given segments, SOF0 for `w`×`h` with
    /// `n` components, SOS and EOI (no real entropy data: `inspect` stops at SOS).
    fn jpeg(segments: &[(u8, Vec<u8>)], w: u16, h: u16, n: u8) -> Vec<u8> {
        let mut v = vec![0xFF, 0xD8];
        for (m, body) in segments {
            v.extend_from_slice(&[0xFF, *m]);
            v.extend_from_slice(&((body.len() + 2) as u16).to_be_bytes());
            v.extend_from_slice(body);
        }
        let mut sof = vec![8];
        sof.extend_from_slice(&h.to_be_bytes());
        sof.extend_from_slice(&w.to_be_bytes());
        sof.push(n);
        for c in 0..n {
            sof.extend_from_slice(&[c + 1, 0x11, 0]);
        }
        v.extend_from_slice(&[0xFF, 0xC0]);
        v.extend_from_slice(&((sof.len() + 2) as u16).to_be_bytes());
        v.extend_from_slice(&sof);
        v.extend_from_slice(&[0xFF, 0xDA, 0, 2, 0xFF, 0xD9]);
        v
    }

    fn exif(orientation: u16, le: bool) -> Vec<u8> {
        let w16 = |v: u16| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let w32 = |v: u32| if le { v.to_le_bytes() } else { v.to_be_bytes() };
        let mut t = b"Exif\0\0".to_vec();
        t.extend_from_slice(if le { b"II" } else { b"MM" });
        t.extend_from_slice(&w16(42));
        t.extend_from_slice(&w32(8));
        t.extend_from_slice(&w16(1));
        t.extend_from_slice(&w16(0x0112));
        t.extend_from_slice(&w16(3));
        t.extend_from_slice(&w32(1));
        t.extend_from_slice(&w16(orientation));
        t.extend_from_slice(&[0, 0]);
        t.extend_from_slice(&w32(0));
        t
    }

    #[test]
    fn reads_size_orientation_density_and_profile() {
        let mut jfif = b"JFIF\0\x01\x02\x01".to_vec();
        jfif.extend_from_slice(&300u16.to_be_bytes());
        jfif.extend_from_slice(&300u16.to_be_bytes());
        jfif.extend_from_slice(&[0, 0]);
        let mut icc = vec![0u8; 140];
        icc[16..20].copy_from_slice(b"RGB ");
        icc[36..40].copy_from_slice(b"acsp");
        let mut a = b"ICC_PROFILE\0\x01\x02".to_vec();
        a.extend_from_slice(&icc[..70]);
        let mut b = b"ICC_PROFILE\0\x02\x02".to_vec();
        b.extend_from_slice(&icc[70..]);
        // Chunks out of order are put back in order.
        let data = jpeg(
            &[(0xE0, jfif), (0xE1, exif(6, false)), (0xE2, b), (0xE2, a)],
            640,
            480,
            3,
        );
        let i = inspect(&data).unwrap();
        assert_eq!((i.width, i.height, i.components), (640, 480, 3));
        assert_eq!(i.orientation, 6);
        assert_eq!(i.dpi, Some(300.0));
        assert_eq!(i.icc.as_deref(), Some(icc.as_slice()));
        assert!(i.embeddable);
        assert_eq!(
            inspect(&jpeg(&[(0xE1, exif(3, true))], 8, 8, 1))
                .unwrap()
                .orientation,
            3
        );
    }

    #[test]
    fn cmyk_and_12_bit_jpegs_are_not_embedded_as_they_are() {
        assert!(!inspect(&jpeg(&[], 8, 8, 4)).unwrap().embeddable);
        let mut twelve = jpeg(&[], 8, 8, 3);
        // SOF0 precision byte follows FFC0 and the two length bytes.
        let at = twelve.windows(2).position(|w| w == [0xFF, 0xC0]).unwrap() + 4;
        twelve[at] = 12;
        assert!(!inspect(&twelve).unwrap().embeddable);
    }

    #[test]
    fn hostile_jpegs_are_errors_not_panics() {
        for bad in [
            &b""[..],
            b"\xFF\xD8",
            b"\xFF\xD8\xFF",
            b"\xFF\xD8\xFF\xE0\x00",
            b"\xFF\xD8\xFF\xE0\x00\x01",
            b"\xFF\xD8\xFF\xE0\xFF\xFF\x00",
            b"\xFF\xD8\xFF\xD9",
            b"\xFF\xD8\xFF\xC0\x00\x03\x08",
            b"GIF89a",
        ] {
            let e = inspect(bad).unwrap_err();
            assert_eq!(e.code, "E-PDF-JPEG-CORRUPT", "{bad:?}");
        }
        // A zero-sized frame.
        assert!(inspect(&jpeg(&[], 0, 8, 3)).is_err());
        // An EXIF block with an IFD offset far out of range keeps orientation 1.
        let mut ex = exif(6, false);
        ex[10..14].copy_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(
            inspect(&jpeg(&[(0xE1, ex)], 8, 8, 3)).unwrap().orientation,
            1
        );
    }

    #[test]
    fn strip_keeps_the_profile_and_drops_exif_and_comments() {
        let mut icc = b"ICC_PROFILE\0\x01\x01".to_vec();
        icc.extend_from_slice(&[7; 20]);
        let data = jpeg(
            &[
                (0xE1, exif(6, false)),
                (0xFE, b"secret".to_vec()),
                (0xE2, icc.clone()),
            ],
            8,
            8,
            3,
        );
        let s = strip_jpeg(&data);
        assert!(!s.windows(4).any(|w| w == b"Exif"));
        assert!(!s.windows(6).any(|w| w == b"secret"));
        assert!(s.windows(11).any(|w| w == b"ICC_PROFILE"));
        assert_eq!(inspect(&s).unwrap().width, 8);
    }

    #[test]
    fn orientation_matrices_map_the_unit_square_onto_the_page() {
        // Where the image's top-left pixel (u=0, v=1) lands on a 2×1 page.
        let tl = |o| {
            let m = orientation_matrix(o, 2.0, 1.0);
            (m[2] + m[4], m[3] + m[5])
        };
        assert_eq!(tl(1), (0.0, 1.0));
        assert_eq!(tl(2), (2.0, 1.0));
        assert_eq!(tl(3), (2.0, 0.0));
        assert_eq!(tl(4), (0.0, 0.0));
        // Rotated 90° clockwise: the top-left corner goes to the top right.
        assert_eq!(tl(6), (2.0, 1.0));
        // Rotated 90° anticlockwise: to the bottom left.
        assert_eq!(tl(8), (0.0, 0.0));
        assert_eq!(tl(5), (0.0, 1.0));
        assert_eq!(tl(7), (2.0, 0.0));
    }
}
