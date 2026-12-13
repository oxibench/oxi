//! TrueType `glyf` / `loca` helpers: glyph ranges, simple glyph points and
//! composite components.

use crate::sfnt::{Rd, i16_at, u16_at, u32_at};
use oxi_core::{OxiError, Result};

pub(crate) const ON_CURVE: u8 = 0x01;
const X_SHORT: u8 = 0x02;
const Y_SHORT: u8 = 0x04;
const REPEAT: u8 = 0x08;
const X_SAME_OR_POS: u8 = 0x10;
const Y_SAME_OR_POS: u8 = 0x20;
pub(crate) const OVERLAP_SIMPLE: u8 = 0x40;

pub(crate) const ARG_1_AND_2_ARE_WORDS: u16 = 0x0001;
pub(crate) const WE_HAVE_A_SCALE: u16 = 0x0008;
pub(crate) const MORE_COMPONENTS: u16 = 0x0020;
pub(crate) const WE_HAVE_AN_X_AND_Y_SCALE: u16 = 0x0040;
pub(crate) const WE_HAVE_A_TWO_BY_TWO: u16 = 0x0080;
pub(crate) const WE_HAVE_INSTRUCTIONS: u16 = 0x0100;

/// Most points in one glyph (end points are 16-bit).
pub(crate) const MAX_POINTS: usize = 0xFFFF;

pub(crate) fn bad_glyph(msg: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-FONT-GLYF", msg)
}

/// Glyph byte ranges from `loca`.
pub(crate) fn glyph_ranges(
    loca: &[u8],
    long: bool,
    num_glyphs: usize,
    glyf_len: usize,
) -> Result<Vec<(usize, usize)>> {
    let entry = if long { 4 } else { 2 };
    let needed = num_glyphs
        .checked_add(1)
        .and_then(|n| n.checked_mul(entry))
        .ok_or_else(|| bad_glyph("impossible glyph count"))?;
    if loca.len() < needed {
        return Err(OxiError::corrupt(
            "E-FONT-LOCA",
            format!(
                "loca has {} bytes; {num_glyphs} glyphs need {needed}",
                loca.len()
            ),
        ));
    }
    let at = |i: usize| -> Result<usize> {
        if long {
            Ok(u32_at(loca, i * 4)? as usize)
        } else {
            Ok(usize::from(u16_at(loca, i * 2)?) * 2)
        }
    };
    let mut out = Vec::with_capacity(num_glyphs);
    let mut prev = at(0)?;
    for i in 1..=num_glyphs {
        let next = at(i)?;
        if next < prev || next > glyf_len {
            return Err(OxiError::corrupt(
                "E-FONT-LOCA",
                format!("loca entry {i} points outside glyf or backwards"),
            ));
        }
        out.push((prev, next));
        prev = next;
    }
    Ok(out)
}

/// A decoded simple glyph.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Simple {
    pub end_pts: Vec<u16>,
    pub instructions: Vec<u8>,
    /// Absolute coordinates and on-curve bit.
    pub points: Vec<(i32, i32, bool)>,
    pub overlap: bool,
    pub bbox: [i16; 4],
}

/// Number of contours of a glyph (0 for an empty glyph).
pub(crate) fn contours(glyph: &[u8]) -> Result<i16> {
    if glyph.is_empty() {
        return Ok(0);
    }
    i16_at(glyph, 0)
}

/// Parse a simple glyph (`numberOfContours > 0`).
pub(crate) fn parse_simple(glyph: &[u8]) -> Result<Simple> {
    let mut r = Rd::new(glyph, "a glyph");
    let n = r.i16()?;
    if n <= 0 {
        return Err(bad_glyph("not a simple glyph"));
    }
    let bbox = [r.i16()?, r.i16()?, r.i16()?, r.i16()?];
    let mut end_pts = Vec::with_capacity(n as usize);
    let mut last: i32 = -1;
    for _ in 0..n {
        let e = r.u16()?;
        if i32::from(e) <= last {
            return Err(bad_glyph("contour end points are not increasing"));
        }
        last = i32::from(e);
        end_pts.push(e);
    }
    let num_points = usize::try_from(last + 1).map_err(|_| bad_glyph("no points"))?;
    let ilen = usize::from(r.u16()?);
    let instructions = r.bytes(ilen)?.to_vec();
    if num_points > r.remaining() {
        // Every point needs at least one flag byte (or a share of a repeat).
        // A repeat can cover 256 points with 2 bytes, so this is only a quick reject.
        if num_points > r.remaining().saturating_mul(128) {
            return Err(bad_glyph("glyph claims more points than its data can hold"));
        }
    }
    let mut flags = Vec::with_capacity(num_points);
    while flags.len() < num_points {
        let f = r.u8()?;
        flags.push(f);
        if f & REPEAT != 0 {
            let count = r.u8()?;
            for _ in 0..count {
                if flags.len() >= num_points {
                    return Err(bad_glyph("flag repeat runs past the last point"));
                }
                flags.push(f);
            }
        }
    }
    let mut xs = Vec::with_capacity(num_points);
    let mut x: i32 = 0;
    for f in &flags {
        let dx = if f & X_SHORT != 0 {
            let v = i32::from(r.u8()?);
            if f & X_SAME_OR_POS != 0 { v } else { -v }
        } else if f & X_SAME_OR_POS != 0 {
            0
        } else {
            i32::from(r.i16()?)
        };
        x = x.wrapping_add(dx);
        xs.push(x);
    }
    let mut points = Vec::with_capacity(num_points);
    let mut y: i32 = 0;
    for (f, x) in flags.iter().zip(xs) {
        let dy = if f & Y_SHORT != 0 {
            let v = i32::from(r.u8()?);
            if f & Y_SAME_OR_POS != 0 { v } else { -v }
        } else if f & Y_SAME_OR_POS != 0 {
            0
        } else {
            i32::from(r.i16()?)
        };
        y = y.wrapping_add(dy);
        points.push((x, y, f & ON_CURVE != 0));
    }
    Ok(Simple {
        end_pts,
        instructions,
        points,
        overlap: flags.first().is_some_and(|f| f & OVERLAP_SIMPLE != 0),
        bbox,
    })
}

/// Bounding box of points, or zeros when there are none.
pub(crate) fn bbox_of(points: &[(i32, i32, bool)]) -> [i32; 4] {
    let mut it = points.iter();
    let Some(first) = it.next() else {
        return [0; 4];
    };
    let mut b = [first.0, first.1, first.0, first.1];
    for p in it {
        b[0] = b[0].min(p.0);
        b[1] = b[1].min(p.1);
        b[2] = b[2].max(p.0);
        b[3] = b[3].max(p.1);
    }
    b
}

fn to_i16(v: i32) -> Result<i16> {
    i16::try_from(v).map_err(|_| bad_glyph("a coordinate does not fit in 16 bits"))
}

/// Encode a simple glyph in standard `glyf` form.
pub(crate) fn encode_simple(g: &Simple, out: &mut Vec<u8>) -> Result<()> {
    let n = i16::try_from(g.end_pts.len()).map_err(|_| bad_glyph("too many contours"))?;
    out.extend_from_slice(&n.to_be_bytes());
    for v in g.bbox {
        out.extend_from_slice(&v.to_be_bytes());
    }
    for e in &g.end_pts {
        out.extend_from_slice(&e.to_be_bytes());
    }
    let ilen =
        u16::try_from(g.instructions.len()).map_err(|_| bad_glyph("instructions too long"))?;
    out.extend_from_slice(&ilen.to_be_bytes());
    out.extend_from_slice(&g.instructions);

    let mut flags = Vec::with_capacity(g.points.len());
    let mut xbytes = Vec::new();
    let mut ybytes = Vec::new();
    let (mut px, mut py) = (0i32, 0i32);
    for (i, &(x, y, on)) in g.points.iter().enumerate() {
        let mut f = if on { ON_CURVE } else { 0 };
        if i == 0 && g.overlap {
            f |= OVERLAP_SIMPLE;
        }
        let dx = x.wrapping_sub(px);
        let dy = y.wrapping_sub(py);
        px = x;
        py = y;
        if dx == 0 {
            f |= X_SAME_OR_POS;
        } else if (-255..=255).contains(&dx) {
            f |= X_SHORT;
            if dx > 0 {
                f |= X_SAME_OR_POS;
            }
            xbytes.push(dx.unsigned_abs() as u8);
        } else {
            xbytes.extend_from_slice(&to_i16(dx)?.to_be_bytes());
        }
        if dy == 0 {
            f |= Y_SAME_OR_POS;
        } else if (-255..=255).contains(&dy) {
            f |= Y_SHORT;
            if dy > 0 {
                f |= Y_SAME_OR_POS;
            }
            ybytes.push(dy.unsigned_abs() as u8);
        } else {
            ybytes.extend_from_slice(&to_i16(dy)?.to_be_bytes());
        }
        flags.push(f);
    }
    // Run-length encode the flags.
    let mut i = 0;
    while i < flags.len() {
        let f = flags[i];
        let mut run = 1;
        while i + run < flags.len() && flags[i + run] == f && run < 256 {
            run += 1;
        }
        if run > 1 {
            out.push(f | REPEAT);
            out.push((run - 1) as u8);
        } else {
            out.push(f);
        }
        i += run;
    }
    out.extend_from_slice(&xbytes);
    out.extend_from_slice(&ybytes);
    Ok(())
}

/// Components of a composite glyph: the referenced glyph ids, the byte length
/// of the component records (from offset 10), and whether instructions follow.
pub(crate) fn composite(glyph: &[u8]) -> Result<(Vec<u16>, usize, bool)> {
    let body = glyph
        .get(10..)
        .ok_or_else(|| bad_glyph("composite glyph header is truncated"))?;
    let mut r = Rd::new(body, "a composite glyph");
    let mut ids = Vec::new();
    let mut instructions = false;
    loop {
        let flags = r.u16()?;
        ids.push(r.u16()?);
        let mut skip = if flags & ARG_1_AND_2_ARE_WORDS != 0 {
            4
        } else {
            2
        };
        if flags & WE_HAVE_A_SCALE != 0 {
            skip += 2;
        } else if flags & WE_HAVE_AN_X_AND_Y_SCALE != 0 {
            skip += 4;
        } else if flags & WE_HAVE_A_TWO_BY_TWO != 0 {
            skip += 8;
        }
        r.bytes(skip)?;
        if flags & WE_HAVE_INSTRUCTIONS != 0 {
            instructions = true;
        }
        if flags & MORE_COMPONENTS == 0 {
            break;
        }
        if ids.len() > MAX_POINTS {
            return Err(bad_glyph("composite glyph has too many components"));
        }
    }
    Ok((ids, r.pos(), instructions))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn square() -> Simple {
        let points = vec![
            (0, 0, true),
            (0, 700, true),
            (600, 700, false),
            (600, 0, true),
            (100, 100, true),
            (100, 300, true),
            (2000, 300, true),
        ];
        let b = bbox_of(&points);
        Simple {
            end_pts: vec![3, 6],
            instructions: vec![0xb0, 0x01],
            points,
            overlap: true,
            bbox: [b[0] as i16, b[1] as i16, b[2] as i16, b[3] as i16],
        }
    }

    #[test]
    fn simple_round_trip() {
        let g = square();
        let mut bytes = Vec::new();
        encode_simple(&g, &mut bytes).unwrap();
        assert_eq!(parse_simple(&bytes).unwrap(), g);
        assert_eq!(contours(&bytes).unwrap(), 2);
    }

    #[test]
    fn truncated_and_hostile_glyphs_error() {
        let g = square();
        let mut bytes = Vec::new();
        encode_simple(&g, &mut bytes).unwrap();
        for cut in 0..bytes.len() {
            assert!(parse_simple(&bytes[..cut]).is_err(), "cut {cut}");
        }
        // Decreasing end points.
        let mut bad = bytes.clone();
        bad[10..12].copy_from_slice(&9u16.to_be_bytes());
        assert!(parse_simple(&bad).is_err());
        // Composite with no terminating record.
        let mut comp = vec![0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0];
        comp.extend_from_slice(&[0, 0x20, 0, 1, 0, 0]);
        assert!(composite(&comp).is_err());
        assert!(glyph_ranges(&[0, 0, 0, 10, 0, 5], false, 2, 100).is_err());
        assert!(glyph_ranges(&[0, 0], false, 2, 100).is_err());
    }

    #[test]
    fn composite_components() {
        let mut g = vec![0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0];
        g.extend_from_slice(&(MORE_COMPONENTS | ARG_1_AND_2_ARE_WORDS).to_be_bytes());
        g.extend_from_slice(&[0, 3, 0, 1, 0, 2]);
        g.extend_from_slice(&(WE_HAVE_A_SCALE | WE_HAVE_INSTRUCTIONS).to_be_bytes());
        g.extend_from_slice(&[0, 4, 1, 2, 0x40, 0]);
        let (ids, len, instr) = composite(&g).unwrap();
        assert_eq!(ids, vec![3, 4]);
        assert_eq!(len, 16);
        assert!(instr);
    }
}
