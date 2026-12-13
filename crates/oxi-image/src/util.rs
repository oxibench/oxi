//! Small shared helpers: bounded byte readers, CRC-32, error mapping and colours.

use oxi_core::{ErrorKind, FormatId, OxiError, Result};

/// Big-endian `u16` at `off`, or `None` past the end.
pub(crate) fn be16(d: &[u8], off: usize) -> Option<u16> {
    let b = d.get(off..off.checked_add(2)?)?;
    Some(u16::from_be_bytes([b[0], b[1]]))
}

/// Big-endian `u32` at `off`.
pub(crate) fn be32(d: &[u8], off: usize) -> Option<u32> {
    let b = d.get(off..off.checked_add(4)?)?;
    Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

/// Little-endian `u16` at `off`.
pub(crate) fn le16(d: &[u8], off: usize) -> Option<u16> {
    let b = d.get(off..off.checked_add(2)?)?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

/// Little-endian 24-bit value at `off`.
pub(crate) fn le24(d: &[u8], off: usize) -> Option<u32> {
    let b = d.get(off..off.checked_add(3)?)?;
    Some(u32::from(b[0]) | (u32::from(b[1]) << 8) | (u32::from(b[2]) << 16))
}

/// Little-endian `u32` at `off`.
pub(crate) fn le32(d: &[u8], off: usize) -> Option<u32> {
    let b = d.get(off..off.checked_add(4)?)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

/// `d[off..off + len]`, or `None` if it runs past the end.
pub(crate) fn slice(d: &[u8], off: usize, len: usize) -> Option<&[u8]> {
    d.get(off..off.checked_add(len)?)
}

const fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
}

static CRC_TABLE: [u32; 256] = crc_table();

/// CRC-32 (ISO 3309), as used by PNG chunks.
pub(crate) fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for part in parts {
        for &b in *part {
            c = CRC_TABLE[((c ^ u32::from(b)) & 0xFF) as usize] ^ (c >> 8);
        }
    }
    c ^ 0xFFFF_FFFF
}

/// The format's codec was left out of this build (a cargo feature of this
/// crate is off, as in the smaller WebAssembly modules).
#[cfg_attr(all(feature = "avif", feature = "svg"), allow(dead_code))]
pub(crate) fn not_built(format: FormatId, feature: &str) -> OxiError {
    OxiError::unsupported(
        "E-IMAGE-NOT-BUILT",
        format!(
            "this build has no {} codec (the `{feature}` feature of oxi-image is off)",
            format.as_str().to_uppercase()
        ),
    )
    .with_hint("use a build that includes it; in the browser the worker picks such a module itself")
}

/// Corrupt-input error for a format.
pub(crate) fn corrupt(format: FormatId, msg: impl std::fmt::Display) -> OxiError {
    OxiError::corrupt(
        "E-IMAGE-CORRUPT",
        format!("invalid {} image: {msg}", format.as_str().to_uppercase()),
    )
}

/// Truncated-input error for a format.
pub(crate) fn truncated(format: FormatId) -> OxiError {
    OxiError::corrupt(
        "E-IMAGE-TRUNCATED",
        format!(
            "the {} image is truncated or its header is damaged",
            format.as_str().to_uppercase()
        ),
    )
}

/// Map an `image` crate error to an [`OxiError`].
pub(crate) fn image_err(format: FormatId, e: image::ImageError) -> OxiError {
    use image::ImageError as E;
    match e {
        E::Limits(l) => OxiError::limit("pixels", format!("decoding would exceed a limit: {l}")),
        E::Unsupported(u) => OxiError::unsupported(
            "E-IMAGE-UNSUPPORTED-FEATURE",
            format!(
                "this {} image uses a feature that is not supported: {u}",
                format.as_str().to_uppercase()
            ),
        ),
        E::IoError(io) if io.kind() == std::io::ErrorKind::UnexpectedEof => truncated(format),
        E::Parameter(p) => OxiError::new(
            ErrorKind::Unsupported,
            "E-IMAGE-ENCODE",
            format!("{} codec rejected the image: {p}", format.as_str()),
        ),
        E::Encoding(enc) => OxiError::new(
            ErrorKind::Unsupported,
            "E-IMAGE-ENCODE",
            format!("{} encoding failed: {enc}", format.as_str()),
        ),
        other => corrupt(format, other),
    }
}

/// Error for an encoder failure from a third-party crate.
pub(crate) fn encode_err(format: FormatId, e: impl std::fmt::Display) -> OxiError {
    OxiError::new(
        ErrorKind::Unsupported,
        "E-IMAGE-ENCODE",
        format!("{} encoding failed: {e}", format.as_str()),
    )
}

/// Parse a colour: `transparent`, `white`, `black`, `#rgb`, `#rrggbb` or `#rrggbbaa`.
pub(crate) fn parse_color(s: &str) -> Result<[u8; 4]> {
    let t = s.trim().to_ascii_lowercase();
    let named = match t.as_str() {
        "transparent" | "none" => Some([0, 0, 0, 0]),
        "white" => Some([255, 255, 255, 255]),
        "black" => Some([0, 0, 0, 255]),
        "red" => Some([255, 0, 0, 255]),
        "green" => Some([0, 128, 0, 255]),
        "blue" => Some([0, 0, 255, 255]),
        "gray" | "grey" => Some([128, 128, 128, 255]),
        _ => None,
    };
    if let Some(c) = named {
        return Ok(c);
    }
    let hex = t.strip_prefix('#').unwrap_or(&t);
    let bad = || {
        OxiError::usage("E-IMAGE-COLOR", format!("`{s}` is not a colour"))
            .with_hint("use a name such as white or transparent, or #rrggbb / #rrggbbaa")
    };
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(bad());
    }
    let nib = |i: usize| -> Result<u8> {
        hex.get(i..=i)
            .and_then(|h| u8::from_str_radix(h, 16).ok())
            .ok_or_else(bad)
    };
    let byte = |i: usize| -> Result<u8> {
        hex.get(i..i + 2)
            .and_then(|h| u8::from_str_radix(h, 16).ok())
            .ok_or_else(bad)
    };
    match hex.len() {
        3 => Ok([nib(0)? * 17, nib(1)? * 17, nib(2)? * 17, 255]),
        6 => Ok([byte(0)?, byte(2)?, byte(4)?, 255]),
        8 => Ok([byte(0)?, byte(2)?, byte(4)?, byte(6)?]),
        _ => Err(bad()),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn crc_matches_png_iend() {
        assert_eq!(crc32(&[b"IEND"]), 0xAE42_6082);
    }

    #[test]
    fn colors() {
        assert_eq!(parse_color("#fff").unwrap(), [255, 255, 255, 255]);
        assert_eq!(parse_color("#10203040").unwrap(), [16, 32, 48, 64]);
        assert_eq!(parse_color("transparent").unwrap(), [0, 0, 0, 0]);
        assert!(parse_color("#ggg").is_err());
        assert!(parse_color("#12345").is_err());
    }

    #[test]
    fn readers_are_bounded() {
        assert_eq!(be32(&[1, 2, 3], 0), None);
        assert_eq!(le16(&[1, 2], usize::MAX), None);
        assert_eq!(le24(&[1, 2, 3], 0), Some(0x030201));
    }
}
