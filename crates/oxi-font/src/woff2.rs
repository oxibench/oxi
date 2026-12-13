//! WOFF 2.0: one Brotli stream over all tables, with the `glyf`/`loca`
//! transform (and the optional `hmtx` transform on decode).

use crate::glyf::{self, Simple};
use crate::sfnt::{self, Rd, Tag, i16_at, u16_at};
use oxi_core::{Ctx, OxiError, Result};
use std::io::Read;

pub(crate) const MAGIC: u32 = u32::from_be_bytes(*b"wOF2");
const HEADER: usize = 48;

const KNOWN_TAGS: [&Tag; 63] = [
    b"cmap", b"head", b"hhea", b"hmtx", b"maxp", b"name", b"OS/2", b"post", b"cvt ", b"fpgm",
    b"glyf", b"loca", b"prep", b"CFF ", b"VORG", b"EBDT", b"EBLC", b"gasp", b"hdmx", b"kern",
    b"LTSH", b"PCLT", b"VDMX", b"vhea", b"vmtx", b"BASE", b"GDEF", b"GPOS", b"GSUB", b"EBSC",
    b"JSTF", b"MATH", b"CBDT", b"CBLC", b"COLR", b"CPAL", b"SVG ", b"sbix", b"acnt", b"avar",
    b"bdat", b"bloc", b"bsln", b"cvar", b"fdsc", b"feat", b"fmtx", b"fvar", b"gvar", b"hsty",
    b"just", b"lcar", b"mort", b"morx", b"opbd", b"prop", b"trak", b"Zapf", b"Silf", b"Glat",
    b"Gloc", b"Feat", b"Sill",
];

fn bad(msg: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-FONT-WOFF2", msg)
}

fn read_base128(r: &mut Rd<'_>) -> Result<u32> {
    let mut acc: u32 = 0;
    for i in 0..5 {
        let b = r.u8()?;
        if i == 0 && b == 0x80 {
            return Err(bad("UIntBase128 value has a leading zero"));
        }
        if acc & 0xFE00_0000 != 0 {
            return Err(bad("UIntBase128 value overflows 32 bits"));
        }
        acc = (acc << 7) | u32::from(b & 0x7f);
        if b & 0x80 == 0 {
            return Ok(acc);
        }
    }
    Err(bad("UIntBase128 value is longer than 5 bytes"))
}

fn write_base128(mut v: u32, out: &mut Vec<u8>) {
    let mut bytes = [0u8; 5];
    let mut n = 0;
    loop {
        bytes[n] = (v & 0x7f) as u8;
        n += 1;
        v >>= 7;
        if v == 0 {
            break;
        }
    }
    for i in (0..n).rev() {
        out.push(bytes[i] | if i > 0 { 0x80 } else { 0 });
    }
}

fn read_255u16(r: &mut Rd<'_>) -> Result<u16> {
    let code = r.u8()?;
    Ok(match code {
        253 => r.u16()?,
        255 => u16::from(r.u8()?) + 253,
        254 => u16::from(r.u8()?) + 506,
        c => u16::from(c),
    })
}

fn write_255u16(v: u16, out: &mut Vec<u8>) {
    if v < 253 {
        out.push(v as u8);
    } else if v < 506 {
        out.push(255);
        out.push((v - 253) as u8);
    } else if v < 762 {
        out.push(254);
        out.push((v - 506) as u8);
    } else {
        out.push(253);
        out.extend_from_slice(&v.to_be_bytes());
    }
}

fn with_sign(flag: u8, v: i32) -> i32 {
    if flag & 1 != 0 { v } else { -v }
}

/// Decode one point from the WOFF2 triplet encoding. Returns (dx, dy, on_curve).
fn read_triplet(flag: u8, r: &mut Rd<'_>) -> Result<(i32, i32, bool)> {
    let on = flag & 0x80 == 0;
    let f = flag & 0x7f;
    let (dx, dy) = if f < 10 {
        let b0 = i32::from(r.u8()?);
        (0, with_sign(f, (i32::from(f & 14) << 7) + b0))
    } else if f < 20 {
        let b0 = i32::from(r.u8()?);
        (with_sign(f, (i32::from((f - 10) & 14) << 7) + b0), 0)
    } else if f < 84 {
        let b0 = i32::from(f - 20);
        let b1 = i32::from(r.u8()?);
        (
            with_sign(f, 1 + (b0 & 0x30) + (b1 >> 4)),
            with_sign(f >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f)),
        )
    } else if f < 120 {
        let b0 = i32::from(f - 84);
        let (x, y) = (i32::from(r.u8()?), i32::from(r.u8()?));
        (
            with_sign(f, 1 + ((b0 / 12) << 8) + x),
            with_sign(f >> 1, 1 + (((b0 % 12) >> 2) << 8) + y),
        )
    } else if f < 124 {
        let (a, b, c) = (i32::from(r.u8()?), i32::from(r.u8()?), i32::from(r.u8()?));
        (
            with_sign(f, (a << 4) + (b >> 4)),
            with_sign(f >> 1, ((b & 0x0f) << 8) + c),
        )
    } else {
        let (a, b, c, d) = (
            i32::from(r.u8()?),
            i32::from(r.u8()?),
            i32::from(r.u8()?),
            i32::from(r.u8()?),
        );
        (with_sign(f, (a << 8) + b), with_sign(f >> 1, (c << 8) + d))
    };
    Ok((dx, dy, on))
}

/// Encode one point delta as a triplet (as the reference encoder does).
fn write_triplet(on: bool, x: i32, y: i32, flags: &mut Vec<u8>, glyph: &mut Vec<u8>) {
    let ax = x.unsigned_abs();
    let ay = y.unsigned_abs();
    let on_bit: u32 = if on { 0 } else { 128 };
    let xs: u32 = if x < 0 { 0 } else { 1 };
    let ys: u32 = if y < 0 { 0 } else { 1 };
    let xy = xs + 2 * ys;
    if x == 0 && ay < 1280 {
        flags.push((on_bit + ((ay & 0xf00) >> 7) + ys) as u8);
        glyph.push((ay & 0xff) as u8);
    } else if y == 0 && ax < 1280 {
        flags.push((on_bit + 10 + ((ax & 0xf00) >> 7) + xs) as u8);
        glyph.push((ax & 0xff) as u8);
    } else if ax < 65 && ay < 65 {
        flags.push((on_bit + 20 + ((ax - 1) & 0x30) + (((ay - 1) & 0x30) >> 2) + xy) as u8);
        glyph.push(((((ax - 1) & 0xf) << 4) | ((ay - 1) & 0xf)) as u8);
    } else if ax < 769 && ay < 769 {
        flags.push(
            (on_bit + 84 + 12 * (((ax - 1) & 0x300) >> 8) + (((ay - 1) & 0x300) >> 6) + xy) as u8,
        );
        glyph.push(((ax - 1) & 0xff) as u8);
        glyph.push(((ay - 1) & 0xff) as u8);
    } else if ax < 4096 && ay < 4096 {
        flags.push((on_bit + 120 + xy) as u8);
        glyph.push((ax >> 4) as u8);
        glyph.push((((ax & 0xf) << 4) | (ay >> 8)) as u8);
        glyph.push((ay & 0xff) as u8);
    } else {
        flags.push((on_bit + 124 + xy) as u8);
        glyph.push((ax >> 8) as u8);
        glyph.push((ax & 0xff) as u8);
        glyph.push((ay >> 8) as u8);
        glyph.push((ay & 0xff) as u8);
    }
}

struct Entry {
    tag: Tag,
    orig_len: u32,
    stored_len: u32,
    transformed: bool,
}

fn is_glyf_or_loca(tag: &Tag) -> bool {
    tag == b"glyf" || tag == b"loca"
}

/// Result of rebuilding `glyf` and `loca` from the transformed stream.
struct Rebuilt {
    glyf: Vec<u8>,
    loca: Vec<u8>,
    long_loca: bool,
    x_mins: Vec<i16>,
}

fn bit(bitmap: &[u8], i: usize) -> bool {
    bitmap
        .get(i >> 3)
        .is_some_and(|b| b & (0x80 >> (i & 7)) != 0)
}

fn rebuild_glyf(ctx: &Ctx, data: &[u8], loca_orig_len: u32) -> Result<Rebuilt> {
    let mut h = Rd::new(data, "the transformed glyf header");
    h.u16()?; // reserved
    let options = h.u16()?;
    let num_glyphs = usize::from(h.u16()?);
    let index_format = h.u16()?;
    if index_format > 1 {
        return Err(bad("transformed glyf has an invalid index format"));
    }
    let mut sizes = [0usize; 7];
    for s in &mut sizes {
        *s = h.u32()? as usize;
    }
    let want_loca = (num_glyphs + 1) * if index_format == 1 { 4 } else { 2 };
    if loca_orig_len as usize != want_loca {
        return Err(bad("loca length does not match the glyph count"));
    }
    let mut take = |n: usize| -> Result<&[u8]> {
        h.bytes(n)
            .map_err(|_| bad("a transformed glyf stream lies outside the table"))
    };
    let n_contour = take(sizes[0])?;
    let n_points = take(sizes[1])?;
    let flag_s = take(sizes[2])?;
    let glyph_s = take(sizes[3])?;
    let comp_s = take(sizes[4])?;
    let bbox_s = take(sizes[5])?;
    let instr_s = take(sizes[6])?;
    let overlap = if options & 1 != 0 {
        Some(take(num_glyphs.div_ceil(8))?)
    } else {
        None
    };
    if n_contour.len() != num_glyphs * 2 {
        return Err(bad("the contour-count stream has the wrong size"));
    }
    let bitmap_len = 4 * num_glyphs.div_ceil(32);
    let bbox_bitmap = bbox_s
        .get(..bitmap_len)
        .ok_or_else(|| bad("the bbox stream is too short"))?;
    let mut nc = Rd::new(n_contour, "the contour-count stream");
    let mut np = Rd::new(n_points, "the point-count stream");
    let mut fl = Rd::new(flag_s, "the flag stream");
    let mut gs = Rd::new(glyph_s, "the glyph stream");
    let mut cs = Rd::new(comp_s, "the composite stream");
    let mut bb = Rd::new(
        bbox_s.get(bitmap_len..).unwrap_or_default(),
        "the bbox stream",
    );
    let mut is = Rd::new(instr_s, "the instruction stream");

    let mut glyf = Vec::with_capacity(data.len().saturating_mul(2));
    let mut offsets = Vec::with_capacity(num_glyphs + 1);
    let mut x_mins = Vec::with_capacity(num_glyphs);
    for gid in 0..num_glyphs {
        if gid % 512 == 0 {
            ctx.check_cancelled()?;
        }
        offsets.push(glyf.len());
        let n = nc.i16()?;
        let explicit = bit(bbox_bitmap, gid);
        let start = glyf.len();
        if n == 0 {
            if explicit {
                return Err(bad(format!("empty glyph {gid} has a bounding box")));
            }
            x_mins.push(0);
            continue;
        } else if n == -1 {
            if !explicit {
                return Err(bad(format!("composite glyph {gid} has no bounding box")));
            }
            glyf.extend_from_slice(&(-1i16).to_be_bytes());
            let bbox = bb.bytes(8)?;
            x_mins.push(i16_at(bbox, 0)?);
            glyf.extend_from_slice(bbox);
            let mut have_instr = false;
            let mut count = 0usize;
            loop {
                let flags = cs.u16()?;
                let mut len = 2 + if flags & glyf::ARG_1_AND_2_ARE_WORDS != 0 {
                    4
                } else {
                    2
                };
                if flags & glyf::WE_HAVE_A_SCALE != 0 {
                    len += 2;
                } else if flags & glyf::WE_HAVE_AN_X_AND_Y_SCALE != 0 {
                    len += 4;
                } else if flags & glyf::WE_HAVE_A_TWO_BY_TWO != 0 {
                    len += 8;
                }
                glyf.extend_from_slice(&flags.to_be_bytes());
                glyf.extend_from_slice(cs.bytes(len)?);
                have_instr |= flags & glyf::WE_HAVE_INSTRUCTIONS != 0;
                count += 1;
                if flags & glyf::MORE_COMPONENTS == 0 {
                    break;
                }
                if count > glyf::MAX_POINTS {
                    return Err(bad("composite glyph has too many components"));
                }
            }
            if have_instr {
                let ilen = read_255u16(&mut gs)?;
                glyf.extend_from_slice(&ilen.to_be_bytes());
                glyf.extend_from_slice(is.bytes(usize::from(ilen))?);
            }
        } else if n > 0 {
            let mut end_pts = Vec::with_capacity(n as usize);
            let mut total = 0usize;
            for _ in 0..n {
                let c = usize::from(read_255u16(&mut np)?);
                if c == 0 {
                    return Err(bad(format!("glyph {gid} has an empty contour")));
                }
                total += c;
                if total > glyf::MAX_POINTS {
                    return Err(bad(format!("glyph {gid} has too many points")));
                }
                end_pts.push((total - 1) as u16);
            }
            if total > fl.remaining() {
                return Err(bad("the flag stream is too short"));
            }
            let mut points = Vec::with_capacity(total);
            let (mut x, mut y) = (0i32, 0i32);
            for _ in 0..total {
                let flag = fl.u8()?;
                let (dx, dy, on) = read_triplet(flag, &mut gs)?;
                x += dx;
                y += dy;
                points.push((x, y, on));
            }
            let ilen = usize::from(read_255u16(&mut gs)?);
            let instructions = is.bytes(ilen)?.to_vec();
            let bbox = if explicit {
                [bb.i16()?, bb.i16()?, bb.i16()?, bb.i16()?]
            } else {
                let b = glyf::bbox_of(&points);
                let mut out = [0i16; 4];
                for (o, v) in out.iter_mut().zip(b) {
                    *o = i16::try_from(v).map_err(|_| bad("a coordinate overflows 16 bits"))?;
                }
                out
            };
            x_mins.push(bbox[0]);
            let simple = Simple {
                end_pts,
                instructions,
                points,
                overlap: overlap.is_some_and(|o| bit(o, gid)),
                bbox,
            };
            glyf::encode_simple(&simple, &mut glyf)?;
        } else {
            return Err(bad(format!("glyph {gid} has a contour count of {n}")));
        }
        let align = if index_format == 1 { 4 } else { 2 };
        while (glyf.len() - start) % align != 0 {
            glyf.push(0);
        }
    }
    offsets.push(glyf.len());

    let long_loca = index_format == 1 || glyf.len() > 0x1FFFE;
    if long_loca && index_format == 0 {
        ctx.warn(
            "W-FONT-LOCA-FORMAT",
            "the rebuilt glyf table needs long loca offsets",
        );
    }
    let mut loca = Vec::with_capacity((num_glyphs + 1) * if long_loca { 4 } else { 2 });
    for o in offsets {
        if long_loca {
            loca.extend_from_slice(&(o as u32).to_be_bytes());
        } else {
            loca.extend_from_slice(&((o / 2) as u16).to_be_bytes());
        }
    }
    Ok(Rebuilt {
        glyf,
        loca,
        long_loca,
        x_mins,
    })
}

fn rebuild_hmtx(
    data: &[u8],
    num_glyphs: usize,
    num_hmetrics: usize,
    x_mins: &[i16],
) -> Result<Vec<u8>> {
    let mut r = Rd::new(data, "the transformed hmtx table");
    let flags = r.u8()?;
    if flags & 0x03 == 0 || flags & 0xFC != 0 {
        return Err(bad("transformed hmtx has invalid flags"));
    }
    if num_hmetrics == 0 || num_hmetrics > num_glyphs || x_mins.len() != num_glyphs {
        return Err(bad("hmtx metrics do not match the glyph count"));
    }
    let advances = (0..num_hmetrics)
        .map(|_| r.u16())
        .collect::<Result<Vec<_>>>()?;
    let lsbs = if flags & 1 == 0 {
        (0..num_hmetrics)
            .map(|_| r.i16())
            .collect::<Result<Vec<_>>>()?
    } else {
        x_mins.get(..num_hmetrics).unwrap_or_default().to_vec()
    };
    let rest = if flags & 2 == 0 {
        (num_hmetrics..num_glyphs)
            .map(|_| r.i16())
            .collect::<Result<Vec<_>>>()?
    } else {
        x_mins.get(num_hmetrics..).unwrap_or_default().to_vec()
    };
    let mut out = Vec::with_capacity(num_hmetrics * 4 + rest.len() * 2);
    for (a, l) in advances.iter().zip(&lsbs) {
        out.extend_from_slice(&a.to_be_bytes());
        out.extend_from_slice(&l.to_be_bytes());
    }
    for l in rest {
        out.extend_from_slice(&l.to_be_bytes());
    }
    Ok(out)
}

/// Decode a WOFF2 file into sfnt bytes.
pub(crate) fn decode(ctx: &Ctx, data: &[u8]) -> Result<Vec<u8>> {
    let mut r = Rd::new(data, "the WOFF2 header");
    if r.u32()? != MAGIC {
        return Err(bad("not a WOFF2 file"));
    }
    let flavor = r.u32()?;
    let length = r.u32()? as usize;
    let num = usize::from(r.u16()?);
    r.u16()?; // reserved
    let total_sfnt = u64::from(r.u32()?);
    let total_compressed = r.u32()? as usize;
    r.bytes(4)?; // version
    let meta_len = {
        r.u32()?;
        let l = r.u32()?;
        r.u32()?;
        l
    };
    r.u32()?;
    let priv_len = r.u32()?;
    if r.pos() != HEADER {
        return Err(OxiError::internal("WOFF2 header size"));
    }
    if length > data.len() {
        return Err(sfnt::truncated("the WOFF2 data"));
    }
    if flavor == sfnt::TTCF {
        return Err(OxiError::unsupported(
            "E-FONT-WOFF2-COLLECTION",
            "WOFF2 font collections are not supported",
        ));
    }
    if num == 0 || num > sfnt::MAX_TABLES {
        return Err(bad(format!("impossible table count {num}")));
    }
    if meta_len > 0 || priv_len > 0 {
        ctx.warn(
            "W-FONT-WOFF-METADATA",
            "the WOFF2 metadata and private blocks are not carried into the sfnt",
        );
    }

    let mut entries: Vec<Entry> = Vec::with_capacity(num);
    let mut total_stored: u64 = 0;
    for _ in 0..num {
        let flags = r.u8()?;
        let idx = usize::from(flags & 0x3f);
        let tag = if idx == 63 {
            r.tag()?
        } else {
            *KNOWN_TAGS[idx]
        };
        let version = flags >> 6;
        let orig_len = read_base128(&mut r)?;
        let transformed = if is_glyf_or_loca(&tag) {
            version != 3
        } else {
            version != 0
        };
        if transformed && !(is_glyf_or_loca(&tag) || (&tag == b"hmtx" && version == 1)) {
            return Err(bad(format!(
                "table `{}` uses an unknown transform",
                sfnt::tag_str(&tag)
            )));
        }
        let stored_len = if transformed {
            read_base128(&mut r)?
        } else {
            orig_len
        };
        if &tag == b"loca" && transformed && stored_len != 0 {
            return Err(bad("a transformed loca table must be empty"));
        }
        if entries.iter().any(|e| e.tag == tag) {
            return Err(bad(format!(
                "table `{}` appears twice",
                sfnt::tag_str(&tag)
            )));
        }
        total_stored += u64::from(stored_len);
        entries.push(Entry {
            tag,
            orig_len,
            stored_len,
            transformed,
        });
    }
    let glyf_t = entries.iter().any(|e| &e.tag == b"glyf" && e.transformed);
    let loca_t = entries.iter().any(|e| &e.tag == b"loca" && e.transformed);
    if glyf_t != loca_t {
        return Err(bad("glyf and loca must be transformed together"));
    }

    let compressed = sfnt::slice(data, r.pos(), total_compressed)
        .map_err(|_| sfnt::truncated("the WOFF2 compressed data"))?;
    ctx.limits
        .check_decompressed(total_stored, compressed.len() as u64)?;
    ctx.limits
        .check_decompressed(total_sfnt.min(u64::MAX / 2), data.len() as u64)?;
    let stream = brotli_decode(ctx, compressed, total_stored)?;

    // Split the stream into tables.
    let mut pos = 0usize;
    let mut parts: Vec<&[u8]> = Vec::with_capacity(num);
    for e in &entries {
        let len = e.stored_len as usize;
        parts.push(sfnt::slice(&stream, pos, len)?);
        pos += len;
    }

    let find = |tag: &Tag| entries.iter().position(|e| &e.tag == tag);
    let mut rebuilt: Option<Rebuilt> = None;
    if glyf_t {
        let gi = find(b"glyf").ok_or_else(|| bad("missing glyf"))?;
        let li = find(b"loca").ok_or_else(|| bad("missing loca"))?;
        let loca_len = entries.get(li).map_or(0, |e| e.orig_len);
        rebuilt = Some(rebuild_glyf(
            ctx,
            parts.get(gi).copied().unwrap_or_default(),
            loca_len,
        )?);
    }

    let mut tables: Vec<(Tag, Vec<u8>)> = Vec::with_capacity(num);
    let mut produced = 0u64;
    for (e, part) in entries.iter().zip(&parts) {
        ctx.check_cancelled()?;
        let table = match (&e.tag, e.transformed, &rebuilt) {
            (b"glyf", true, Some(rb)) => rb.glyf.clone(),
            (b"loca", true, Some(rb)) => rb.loca.clone(),
            (b"hmtx", true, _) => {
                let rb = rebuilt
                    .as_ref()
                    .ok_or_else(|| bad("the hmtx transform needs a transformed glyf table"))?;
                let hhea = find(b"hhea")
                    .and_then(|i| parts.get(i))
                    .ok_or_else(|| bad("missing hhea"))?;
                let maxp = find(b"maxp")
                    .and_then(|i| parts.get(i))
                    .ok_or_else(|| bad("missing maxp"))?;
                let t = rebuild_hmtx(
                    part,
                    usize::from(u16_at(maxp, 4)?),
                    usize::from(u16_at(hhea, 34)?),
                    &rb.x_mins,
                )?;
                if t.len() != e.orig_len as usize {
                    return Err(bad("the rebuilt hmtx table has the wrong length"));
                }
                t
            }
            (b"head", _, Some(rb)) => {
                let mut head = part.to_vec();
                if let Some(f) = head.get_mut(50..52) {
                    f.copy_from_slice(&u16::from(rb.long_loca).to_be_bytes());
                }
                head
            }
            _ => part.to_vec(),
        };
        produced += table.len() as u64;
        ctx.limits.check_decompressed(produced, data.len() as u64)?;
        tables.push((e.tag, table));
    }
    let out = sfnt::build(flavor, tables)?;
    sfnt::Sfnt::parse(&out)?;
    Ok(out)
}

fn brotli_decode(ctx: &Ctx, compressed: &[u8], expected: u64) -> Result<Vec<u8>> {
    let expected = usize::try_from(expected).map_err(|_| bad("declared size too large"))?;
    let mut dec = brotli::Decompressor::new(compressed, 4096);
    let mut out = Vec::with_capacity(expected.min(64 << 20));
    let mut buf = vec![0u8; 1 << 16];
    loop {
        ctx.check_cancelled()?;
        let n = dec
            .read(&mut buf)
            .map_err(|_| bad("the Brotli stream is corrupt"))?;
        if n == 0 {
            break;
        }
        if out.len() + n > expected {
            return Err(bad(
                "the Brotli stream inflates past the declared table sizes",
            ));
        }
        out.extend_from_slice(buf.get(..n).unwrap_or_default());
        ctx.limits
            .check_decompressed(out.len() as u64, compressed.len() as u64)?;
    }
    if out.len() != expected {
        return Err(bad(format!(
            "the Brotli stream holds {} bytes; the tables need {expected}",
            out.len()
        )));
    }
    Ok(out)
}

/// The transformed `glyf` stream, or `None` when a glyph cannot be expressed
/// in it (the caller then stores `glyf`/`loca` untransformed).
fn transform_glyf(
    glyf: &[u8],
    loca: &[u8],
    num_glyphs: usize,
    long: bool,
) -> Result<Option<Vec<u8>>> {
    let ranges = glyf::glyph_ranges(loca, long, num_glyphs, glyf.len())?;
    let mut n_contour = Vec::with_capacity(num_glyphs * 2);
    let mut n_points = Vec::new();
    let mut flags = Vec::new();
    let mut glyph_s = Vec::new();
    let mut comp = Vec::new();
    let mut bbox_bitmap = vec![0u8; 4 * num_glyphs.div_ceil(32)];
    let mut bbox_vals = Vec::new();
    let mut instr = Vec::new();
    let mut overlap = vec![0u8; num_glyphs.div_ceil(8)];
    let mut any_overlap = false;
    for (gid, &(a, b)) in ranges.iter().enumerate() {
        let g = glyf.get(a..b).unwrap_or_default();
        let n = glyf::contours(g)?;
        n_contour.extend_from_slice(&n.to_be_bytes());
        if g.is_empty() {
            continue;
        }
        if n > 0 {
            let Ok(s) = glyf::parse_simple(g) else {
                return Ok(None);
            };
            let mut prev = -1i32;
            for e in &s.end_pts {
                write_255u16((i32::from(*e) - prev) as u16, &mut n_points);
                prev = i32::from(*e);
            }
            let (mut px, mut py) = (0i32, 0i32);
            for &(x, y, on) in &s.points {
                write_triplet(on, x - px, y - py, &mut flags, &mut glyph_s);
                px = x;
                py = y;
            }
            let ilen = u16::try_from(s.instructions.len()).unwrap_or(u16::MAX);
            write_255u16(ilen, &mut glyph_s);
            instr.extend_from_slice(&s.instructions);
            let computed = glyf::bbox_of(&s.points);
            let stored = s.bbox.map(i32::from);
            if computed != stored {
                bbox_bitmap[gid >> 3] |= 0x80 >> (gid & 7);
                for v in s.bbox {
                    bbox_vals.extend_from_slice(&v.to_be_bytes());
                }
            }
            if s.overlap {
                any_overlap = true;
                overlap[gid >> 3] |= 0x80 >> (gid & 7);
            }
        } else if n == -1 {
            let Ok((_, len, has_instr)) = glyf::composite(g) else {
                return Ok(None);
            };
            comp.extend_from_slice(g.get(10..10 + len).unwrap_or_default());
            bbox_bitmap[gid >> 3] |= 0x80 >> (gid & 7);
            bbox_vals.extend_from_slice(g.get(2..10).unwrap_or_default());
            if has_instr {
                let at = 10 + len;
                let Ok(ilen) = u16_at(g, at) else {
                    return Ok(None);
                };
                let Some(code) = g.get(at + 2..at + 2 + usize::from(ilen)) else {
                    return Ok(None);
                };
                write_255u16(ilen, &mut glyph_s);
                instr.extend_from_slice(code);
            }
        } else {
            // Zero contours with data, or an invalid negative count.
            return Ok(None);
        }
    }
    let mut bbox = bbox_bitmap;
    bbox.extend_from_slice(&bbox_vals);
    let mut out = Vec::new();
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&u16::from(any_overlap).to_be_bytes());
    out.extend_from_slice(&(num_glyphs as u16).to_be_bytes());
    out.extend_from_slice(&u16::from(long).to_be_bytes());
    for s in [
        &n_contour, &n_points, &flags, &glyph_s, &comp, &bbox, &instr,
    ] {
        let len =
            u32::try_from(s.len()).map_err(|_| OxiError::internal("glyf stream over 4 GB"))?;
        out.extend_from_slice(&len.to_be_bytes());
    }
    for s in [n_contour, n_points, flags, glyph_s, comp, bbox, instr] {
        out.extend_from_slice(&s);
    }
    if any_overlap {
        out.extend_from_slice(&overlap);
    }
    Ok(Some(out))
}

/// Encode sfnt bytes as WOFF2. `level` is the Brotli quality, 0 to 11.
/// TrueType outlines get the glyf/loca transform; hmtx is stored as is.
pub(crate) fn encode(ctx: &Ctx, font: &[u8], level: u32) -> Result<Vec<u8>> {
    let s = sfnt::Sfnt::parse(font)?;
    let mut tables: Vec<_> = s.tables.clone();
    tables.sort_by_key(|t| t.tag);
    // loca must directly follow glyf.
    if let Some(li) = tables.iter().position(|t| &t.tag == b"loca") {
        let loca = tables.remove(li);
        let gi = tables
            .iter()
            .position(|t| &t.tag == b"glyf")
            .map_or(tables.len(), |g| g + 1);
        tables.insert(gi, loca);
    }

    let mut transformed_glyf = None;
    if let (Some(glyf), Some(loca), Some(head), Some(maxp)) = (
        s.get(b"glyf"),
        s.get(b"loca"),
        s.get(b"head"),
        s.get(b"maxp"),
    ) {
        let long = i16_at(head, 50)? != 0;
        let num_glyphs = usize::from(u16_at(maxp, 4)?);
        transformed_glyf = transform_glyf(glyf, loca, num_glyphs, long)?;
        if transformed_glyf.is_none() {
            ctx.warn(
                "W-FONT-WOFF2-NO-TRANSFORM",
                "some glyphs cannot use the WOFF2 glyf transform; glyf is stored untransformed",
            );
        }
    }

    let mut dir = Vec::new();
    let mut stream = Vec::new();
    let mut total_sfnt = 12 + 16 * tables.len();
    for t in &tables {
        ctx.check_cancelled()?;
        let idx = KNOWN_TAGS.iter().position(|k| **k == t.tag);
        let glyf_family = is_glyf_or_loca(&t.tag);
        let version: u8 = match (glyf_family, &transformed_glyf) {
            (true, Some(_)) => 0,
            (true, None) => 3,
            _ => 0,
        };
        dir.push((idx.unwrap_or(63) as u8) | (version << 6));
        if idx.is_none() {
            dir.extend_from_slice(&t.tag);
        }
        let orig =
            u32::try_from(t.data.len()).map_err(|_| OxiError::internal("table over 4 GB"))?;
        write_base128(orig, &mut dir);
        total_sfnt += (t.data.len() + 3) & !3;
        match (&t.tag, &transformed_glyf) {
            (b"glyf", Some(tg)) => {
                write_base128(tg.len() as u32, &mut dir);
                stream.extend_from_slice(tg);
            }
            (b"loca", Some(_)) => write_base128(0, &mut dir),
            _ => stream.extend_from_slice(t.data),
        }
    }
    if let Some(tg) = &transformed_glyf {
        // Leave room for glyphs rebuilt with 4-byte alignment by other decoders.
        let loca_len = s.get(b"loca").map_or(0, <[u8]>::len) as u32;
        let rb = rebuild_glyf(ctx, tg, loca_len)?;
        total_sfnt = total_sfnt.max(font.len())
            + rb.glyf
                .len()
                .saturating_sub(s.get(b"glyf").map_or(0, <[u8]>::len))
            + 4 * rb.x_mins.len();
    }

    let params = brotli::enc::BrotliEncoderParams {
        quality: level.min(11) as i32,
        lgwin: 22,
        mode: brotli::enc::backward_references::BrotliEncoderMode::BROTLI_MODE_FONT,
        size_hint: stream.len(),
        ..Default::default()
    };
    let mut compressed = Vec::with_capacity(stream.len() / 2);
    brotli::BrotliCompress(&mut &stream[..], &mut compressed, &params)
        .map_err(|e| OxiError::internal(format!("brotli compression failed: {e}")))?;

    let mut out = Vec::with_capacity(HEADER + dir.len() + compressed.len());
    out.extend_from_slice(&MAGIC.to_be_bytes());
    out.extend_from_slice(&s.flavor.to_be_bytes());
    out.extend_from_slice(&[0; 4]); // length, patched below
    out.extend_from_slice(&(tables.len() as u16).to_be_bytes());
    out.extend_from_slice(&[0, 0]);
    out.extend_from_slice(&u32::try_from(total_sfnt).unwrap_or(u32::MAX).to_be_bytes());
    out.extend_from_slice(
        &u32::try_from(compressed.len())
            .map_err(|_| OxiError::internal("WOFF2 over 4 GB"))?
            .to_be_bytes(),
    );
    out.extend_from_slice(&[0, 1, 0, 0]); // version 1.0
    out.extend_from_slice(&[0; 20]); // no metadata or private block
    out.extend_from_slice(&dir);
    out.extend_from_slice(&compressed);
    sfnt::pad4(&mut out);
    let len = u32::try_from(out.len()).map_err(|_| OxiError::internal("WOFF2 over 4 GB"))?;
    out[8..12].copy_from_slice(&len.to_be_bytes());
    Ok(out)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn number_encodings_round_trip() {
        for v in [0u32, 1, 127, 128, 16_383, 16_384, 0x0FFF_FFFF, u32::MAX] {
            let mut b = Vec::new();
            write_base128(v, &mut b);
            assert_eq!(read_base128(&mut Rd::new(&b, "t")).unwrap(), v);
        }
        for v in [0u16, 252, 253, 505, 506, 761, 762, 65_535] {
            let mut b = Vec::new();
            write_255u16(v, &mut b);
            assert_eq!(read_255u16(&mut Rd::new(&b, "t")).unwrap(), v);
        }
        assert!(read_base128(&mut Rd::new(&[0x80, 0x01], "t")).is_err());
        assert!(read_base128(&mut Rd::new(&[0xff; 6], "t")).is_err());
    }

    #[test]
    fn triplets_round_trip() {
        let deltas = [
            (0, 5),
            (0, -1279),
            (7, 0),
            (-1000, 0),
            (1, 1),
            (-64, 64),
            (65, -3),
            (768, 768),
            (-769, 2),
            (4095, -4095),
            (4096, 1),
            (-32_768, 32_767),
            (0, 1280),
            (0, -30_000),
            (1280, 0),
        ];
        for (dx, dy) in deltas {
            for on in [true, false] {
                let (mut f, mut g) = (Vec::new(), Vec::new());
                write_triplet(on, dx, dy, &mut f, &mut g);
                let got = read_triplet(f[0], &mut Rd::new(&g, "t")).unwrap();
                assert_eq!(got, (dx, dy, on), "{dx},{dy}");
            }
        }
    }
}
