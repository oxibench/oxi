//! A bounded TIFF/IFD reader plus the EXIF helpers built on it: orientation,
//! GPS detection and field editing.

use oxi_core::{OxiError, Result};

/// EXIF orientation tag.
pub(crate) const TAG_ORIENTATION: u16 = 0x0112;
/// Pointer to the GPS sub-IFD.
pub(crate) const TAG_GPS_IFD: u16 = 0x8825;

/// Most entries read from one IFD. Real files have a few dozen.
const MAX_ENTRIES: usize = 4096;

/// One IFD entry.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Entry {
    pub tag: u16,
    pub typ: u16,
    /// Offset of the 4-byte value/offset field within the TIFF data.
    pub value_at: usize,
}

/// A read-only view over TIFF-structured bytes (a TIFF file or an EXIF block).
pub(crate) struct Tiff<'a> {
    pub data: &'a [u8],
    pub le: bool,
}

impl<'a> Tiff<'a> {
    /// Parse the byte-order mark and magic number.
    pub fn new(data: &'a [u8]) -> Option<Self> {
        let le = match data.get(0..4)? {
            [b'I', b'I', 42, 0] => true,
            [b'M', b'M', 0, 42] => false,
            _ => return None,
        };
        Some(Self { data, le })
    }

    pub fn u16(&self, off: usize) -> Option<u16> {
        if self.le {
            crate::util::le16(self.data, off)
        } else {
            crate::util::be16(self.data, off)
        }
    }

    pub fn u32(&self, off: usize) -> Option<u32> {
        if self.le {
            crate::util::le32(self.data, off)
        } else {
            crate::util::be32(self.data, off)
        }
    }

    /// Offset of the first IFD.
    pub fn first_ifd(&self) -> Option<usize> {
        usize::try_from(self.u32(4)?).ok()
    }

    /// Entries of the IFD at `off`.
    pub fn entries(&self, off: usize) -> Option<Vec<Entry>> {
        let n = usize::from(self.u16(off)?);
        if n > MAX_ENTRIES {
            return None;
        }
        let mut out = Vec::with_capacity(n);
        for i in 0..n {
            let at = off.checked_add(2)?.checked_add(i.checked_mul(12)?)?;
            out.push(Entry {
                tag: self.u16(at)?,
                typ: self.u16(at.checked_add(2)?)?,
                value_at: at.checked_add(8)?,
            });
        }
        Some(out)
    }

    /// Offset of the IFD after the one at `off`, if any.
    pub fn next_ifd(&self, off: usize) -> Option<usize> {
        let n = usize::from(self.u16(off)?);
        let at = off.checked_add(2)?.checked_add(n.checked_mul(12)?)?;
        let next = usize::try_from(self.u32(at)?).ok()?;
        (next != 0).then_some(next)
    }

    /// First value of a SHORT or LONG entry.
    pub fn uint(&self, e: &Entry) -> Option<u32> {
        match e.typ {
            3 => self.u16(e.value_at).map(u32::from),
            4 | 13 => self.u32(e.value_at),
            1 | 7 => self.data.get(e.value_at).map(|b| u32::from(*b)),
            _ => None,
        }
    }

    /// Value of a RATIONAL entry as a float.
    pub fn rational(&self, e: &Entry) -> Option<f64> {
        if e.typ != 5 {
            return self.uint(e).map(f64::from);
        }
        let off = usize::try_from(self.u32(e.value_at)?).ok()?;
        let num = self.u32(off)?;
        let den = self.u32(off.checked_add(4)?)?;
        (den != 0).then(|| f64::from(num) / f64::from(den))
    }
}

/// The EXIF orientation (1 to 8), if present and valid.
pub(crate) fn orientation(exif: &[u8]) -> Option<u16> {
    let t = Tiff::new(exif)?;
    let ifd = t.first_ifd()?;
    let e = t
        .entries(ifd)?
        .into_iter()
        .find(|e| e.tag == TAG_ORIENTATION)?;
    let v = u16::try_from(t.uint(&e)?).ok()?;
    (1..=8).contains(&v).then_some(v)
}

/// Rewrite the orientation value in place. Returns whether a tag was changed.
pub(crate) fn set_orientation_in_place(exif: &mut [u8], value: u16) -> bool {
    let Some((at, le)) = (|| {
        let t = Tiff::new(exif)?;
        let ifd = t.first_ifd()?;
        let e = t
            .entries(ifd)?
            .into_iter()
            .find(|e| e.tag == TAG_ORIENTATION && e.typ == 3)?;
        Some((e.value_at, t.le))
    })() else {
        return false;
    };
    let bytes = if le {
        value.to_le_bytes()
    } else {
        value.to_be_bytes()
    };
    match exif.get_mut(at..at + 2) {
        Some(slot) => {
            slot.copy_from_slice(&bytes);
            true
        }
        None => false,
    }
}

/// A minimal EXIF block holding only an orientation tag.
pub(crate) fn orientation_only(value: u16) -> Vec<u8> {
    let mut v = Vec::with_capacity(26);
    v.extend_from_slice(b"MM\0\x2a\0\0\0\x08");
    v.extend_from_slice(&1u16.to_be_bytes());
    v.extend_from_slice(&TAG_ORIENTATION.to_be_bytes());
    v.extend_from_slice(&3u16.to_be_bytes());
    v.extend_from_slice(&1u32.to_be_bytes());
    v.extend_from_slice(&value.to_be_bytes());
    v.extend_from_slice(&[0, 0]);
    v.extend_from_slice(&0u32.to_be_bytes());
    v
}

/// Whether the EXIF block holds GPS coordinates (latitude or longitude).
pub(crate) fn has_gps(exif: &[u8]) -> bool {
    (|| {
        let t = Tiff::new(exif)?;
        let ifd = t.first_ifd()?;
        let gps = t.entries(ifd)?.into_iter().find(|e| e.tag == TAG_GPS_IFD)?;
        let off = usize::try_from(t.uint(&gps)?).ok()?;
        let entries = t.entries(off)?;
        Some(entries.iter().any(|e| matches!(e.tag, 2 | 4)))
    })()
    .unwrap_or(false)
}

/// Strip a leading `Exif\0\0` marker if present.
pub(crate) fn without_prefix(exif: &[u8]) -> &[u8] {
    exif.strip_prefix(b"Exif\0\0").unwrap_or(exif)
}

/// EXIF tags `edit-exif` can set, with whether they hold text.
const SETTABLE: &[(&str, exif::Tag)] = &[
    ("ImageDescription", exif::Tag::ImageDescription),
    ("Make", exif::Tag::Make),
    ("Model", exif::Tag::Model),
    ("Software", exif::Tag::Software),
    ("DateTime", exif::Tag::DateTime),
    ("Artist", exif::Tag::Artist),
    ("Copyright", exif::Tag::Copyright),
    ("DateTimeOriginal", exif::Tag::DateTimeOriginal),
    ("DateTimeDigitized", exif::Tag::DateTimeDigitized),
    ("LensMake", exif::Tag::LensMake),
    ("LensModel", exif::Tag::LensModel),
    ("BodySerialNumber", exif::Tag::BodySerialNumber),
    ("CameraOwnerName", exif::Tag::CameraOwnerName),
    ("Orientation", exif::Tag::Orientation),
];

fn settable_names() -> String {
    SETTABLE
        .iter()
        .map(|(n, _)| *n)
        .collect::<Vec<_>>()
        .join(", ")
}

/// Apply `set` (`Tag=Value`) and `remove` (tag names, `gps` or `all`) edits to
/// an EXIF block. Returns `None` when no fields remain.
pub(crate) fn edit(
    current: Option<&[u8]>,
    set: &[String],
    remove: &[String],
) -> Result<Option<Vec<u8>>> {
    use ::exif::{Field, In, Tag, Value};

    let mut fields: Vec<Field> = Vec::new();
    let mut little_endian = false;
    if let Some(raw) = current {
        let parsed = exif::Reader::new()
            .read_raw(without_prefix(raw).to_vec())
            .map_err(|e| {
                OxiError::corrupt(
                    "E-IMAGE-EXIF-CORRUPT",
                    format!("the EXIF block is invalid: {e}"),
                )
                .with_hint("remove it with `image.strip`, then set fields again")
            })?;
        little_endian = parsed.little_endian();
        fields = parsed
            .fields()
            .filter(|f| f.ifd_num == In::PRIMARY)
            .cloned()
            .collect();
    }

    for name in remove {
        let key = name.trim().to_ascii_lowercase();
        match key.as_str() {
            "all" => fields.clear(),
            "gps" => fields.retain(|f| f.tag.context() != exif::Context::Gps),
            _ => {
                let before = fields.len();
                fields.retain(|f| f.tag.to_string().to_ascii_lowercase() != key);
                if before == fields.len()
                    && !SETTABLE.iter().any(|(n, _)| n.eq_ignore_ascii_case(&key))
                    && !key.starts_with("gps")
                {
                    return Err(OxiError::usage(
                        "E-IMAGE-EXIF-TAG",
                        format!("`{name}` is not an EXIF tag in this image"),
                    )
                    .with_hint("use a tag name such as Artist or GPSLatitude, or `gps` / `all`"));
                }
            }
        }
    }

    for item in set {
        let (name, value) = item.split_once('=').ok_or_else(|| {
            OxiError::usage(
                "E-IMAGE-EXIF-SET",
                format!("`{item}` is not of the form Tag=Value"),
            )
        })?;
        let (canonical, tag) = SETTABLE
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name.trim()))
            .copied()
            .ok_or_else(|| {
                OxiError::usage(
                    "E-IMAGE-EXIF-TAG",
                    format!("EXIF tag `{}` cannot be set", name.trim()),
                )
                .with_hint(format!("settable tags: {}", settable_names()))
            })?;
        let value = if tag == Tag::Orientation {
            let v: u16 = value
                .trim()
                .parse()
                .ok()
                .filter(|v| (1..=8).contains(v))
                .ok_or_else(|| OxiError::usage("E-IMAGE-EXIF-SET", "Orientation must be 1 to 8"))?;
            Value::Short(vec![v])
        } else {
            if !value.is_ascii() || value.contains('\0') {
                return Err(OxiError::usage(
                    "E-IMAGE-EXIF-SET",
                    format!("`{canonical}` must be ASCII text without NUL bytes"),
                ));
            }
            Value::Ascii(vec![value.as_bytes().to_vec()])
        };
        fields.retain(|f| f.tag != tag);
        fields.push(Field {
            tag,
            ifd_num: In::PRIMARY,
            value,
        });
    }

    let has_payload = fields.iter().any(|f| {
        !matches!(
            f.tag,
            Tag::ExifIFDPointer | Tag::GPSInfoIFDPointer | Tag::InteropIFDPointer
        )
    });
    if !has_payload {
        return Ok(None);
    }
    let mut writer = exif::experimental::Writer::new();
    for f in &fields {
        writer.push_field(f);
    }
    let mut buf = std::io::Cursor::new(Vec::new());
    writer.write(&mut buf, little_endian).map_err(|e| {
        OxiError::corrupt(
            "E-IMAGE-EXIF-CORRUPT",
            format!("the edited EXIF block could not be written: {e}"),
        )
    })?;
    Ok(Some(buf.into_inner()))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn orientation_round_trip() {
        let mut e = orientation_only(6);
        assert_eq!(orientation(&e), Some(6));
        assert!(set_orientation_in_place(&mut e, 1));
        assert_eq!(orientation(&e), Some(1));
        assert!(!has_gps(&e));
    }

    #[test]
    fn edit_sets_and_removes() {
        let e = edit(None, &["Artist=Jane".into()], &[]).unwrap().unwrap();
        let parsed = exif::Reader::new().read_raw(e.clone()).unwrap();
        let f = parsed
            .get_field(exif::Tag::Artist, exif::In::PRIMARY)
            .unwrap();
        assert_eq!(f.display_value().to_string(), "\"Jane\"");
        assert!(edit(Some(&e), &[], &["Artist".into()]).unwrap().is_none());
        assert_eq!(
            edit(None, &["Nope=1".into()], &[]).unwrap_err().code,
            "E-IMAGE-EXIF-TAG"
        );
    }

    #[test]
    fn hostile_tiff_is_rejected() {
        assert!(
            Tiff::new(b"II*\0\xff\xff\xff\xff")
                .unwrap()
                .entries(usize::MAX)
                .is_none()
        );
        assert_eq!(orientation(b"garbage"), None);
        assert!(edit(Some(b"MM\0*\0\0\0\x08\xff\xff"), &[], &[]).is_err());
    }
}
