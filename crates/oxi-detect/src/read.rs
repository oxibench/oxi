//! Bounds-checked little readers over byte slices.

/// Whether `data[off..]` starts with `sig`.
pub(crate) fn at(data: &[u8], off: usize, sig: &[u8]) -> bool {
    off.checked_add(sig.len())
        .and_then(|end| data.get(off..end))
        .is_some_and(|s| s == sig)
}

pub(crate) fn slice(data: &[u8], off: usize, len: usize) -> Option<&[u8]> {
    data.get(off..off.checked_add(len)?)
}

pub(crate) fn u16le(data: &[u8], off: usize) -> Option<u16> {
    let s = slice(data, off, 2)?;
    Some(u16::from_le_bytes([*s.first()?, *s.get(1)?]))
}

pub(crate) fn u16be(data: &[u8], off: usize) -> Option<u16> {
    let s = slice(data, off, 2)?;
    Some(u16::from_be_bytes([*s.first()?, *s.get(1)?]))
}

pub(crate) fn u32le(data: &[u8], off: usize) -> Option<u32> {
    let s: [u8; 4] = slice(data, off, 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(s))
}

pub(crate) fn u32be(data: &[u8], off: usize) -> Option<u32> {
    let s: [u8; 4] = slice(data, off, 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(s))
}

pub(crate) fn u64le(data: &[u8], off: usize) -> Option<u64> {
    let s: [u8; 8] = slice(data, off, 8)?.try_into().ok()?;
    Some(u64::from_le_bytes(s))
}

pub(crate) fn byte(data: &[u8], off: usize) -> Option<u8> {
    data.get(off).copied()
}

/// Position of `needle` in `hay`, if any.
pub(crate) fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}
