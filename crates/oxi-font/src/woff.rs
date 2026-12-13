//! WOFF 1.0: sfnt tables, each zlib-compressed.

use crate::sfnt::{self, Rd, Tag};
use oxi_core::{Ctx, OxiError, Result};

pub(crate) const MAGIC: u32 = u32::from_be_bytes(*b"wOFF");
const HEADER: usize = 44;
const ENTRY: usize = 20;

fn bad(msg: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-FONT-WOFF", msg)
}

/// Decode a WOFF file into sfnt bytes. Checks every offset and bounds the
/// decompressed size by the declared table lengths and `ctx.limits`.
pub(crate) fn decode(ctx: &Ctx, data: &[u8]) -> Result<Vec<u8>> {
    let mut r = Rd::new(data, "the WOFF header");
    if r.u32()? != MAGIC {
        return Err(bad("not a WOFF file"));
    }
    let flavor = r.u32()?;
    let length = r.u32()? as usize;
    let num = usize::from(r.u16()?);
    let _reserved = r.u16()?;
    let total_sfnt = u64::from(r.u32()?);
    r.bytes(4)?; // version
    let meta_off = r.u32()?;
    let meta_len = r.u32()?;
    r.u32()?; // metaOrigLength
    let priv_off = r.u32()?;
    let priv_len = r.u32()?;
    if length > data.len() {
        return Err(bad(format!(
            "the header says {length} bytes but the file has {}",
            data.len()
        )));
    }
    if num == 0 || num > sfnt::MAX_TABLES {
        return Err(bad(format!("impossible table count {num}")));
    }
    if HEADER + num * ENTRY > data.len() {
        return Err(sfnt::truncated("the WOFF table directory"));
    }
    if meta_len > 0 || priv_len > 0 {
        let _ = (meta_off, priv_off);
        ctx.warn(
            "W-FONT-WOFF-METADATA",
            "the WOFF metadata and private blocks are not carried into the sfnt",
        );
    }
    // Declared output must fit the limits before anything is inflated.
    ctx.limits
        .check_decompressed(total_sfnt, data.len() as u64)?;

    let mut tables: Vec<(Tag, Vec<u8>)> = Vec::with_capacity(num);
    let mut produced = 0u64;
    for i in 0..num {
        ctx.check_cancelled()?;
        let tag = r.tag()?;
        let offset = r.u32()? as usize;
        let comp_len = r.u32()? as usize;
        let orig_len = r.u32()? as usize;
        let _orig_sum = r.u32()?;
        let comp = sfnt::slice(data, offset, comp_len).map_err(|_| {
            bad(format!(
                "table `{}` lies outside the file",
                sfnt::tag_str(&tag)
            ))
        })?;
        if comp_len > orig_len {
            return Err(bad(format!(
                "table `{}` is larger compressed than uncompressed",
                sfnt::tag_str(&tag)
            )));
        }
        produced = produced.saturating_add(orig_len as u64);
        ctx.limits.check_decompressed(produced, data.len() as u64)?;
        let table = if comp_len == orig_len {
            comp.to_vec()
        } else {
            let out = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(comp, orig_len)
                .map_err(|_| {
                    bad(format!(
                        "table `{}` does not inflate to its declared size",
                        sfnt::tag_str(&tag)
                    ))
                })?;
            if out.len() != orig_len {
                return Err(bad(format!(
                    "table `{}` inflates to {} bytes, not {orig_len}",
                    sfnt::tag_str(&tag),
                    out.len()
                )));
            }
            out
        };
        if tables.iter().any(|t| t.0 == tag) {
            return Err(bad(format!(
                "table `{}` appears twice",
                sfnt::tag_str(&tag)
            )));
        }
        tables.push((tag, table));
        ctx.progress((i + 1) as u64, num as u64, "entry");
    }
    let out = sfnt::build(flavor, tables)?;
    // The rebuilt font must parse as an sfnt; this also rejects bad flavors.
    sfnt::Sfnt::parse(&out)?;
    Ok(out)
}

/// Encode sfnt bytes as WOFF, compressing each table when that saves space.
pub(crate) fn encode(ctx: &Ctx, font: &[u8]) -> Result<Vec<u8>> {
    let s = sfnt::Sfnt::parse(font)?;
    let mut tables: Vec<_> = s.tables.clone();
    tables.sort_by_key(|t| t.tag);
    let num = tables.len();
    let mut total_sfnt = 12 + 16 * num;
    let mut blobs = Vec::with_capacity(num);
    for (i, t) in tables.iter().enumerate() {
        ctx.check_cancelled()?;
        total_sfnt += (t.data.len() + 3) & !3;
        let z = miniz_oxide::deflate::compress_to_vec_zlib(t.data, 9);
        blobs.push(if z.len() < t.data.len() {
            z
        } else {
            t.data.to_vec()
        });
        ctx.progress((i + 1) as u64, num as u64, "entry");
    }
    let mut out = Vec::new();
    out.extend_from_slice(&MAGIC.to_be_bytes());
    out.extend_from_slice(&s.flavor.to_be_bytes());
    out.extend_from_slice(&[0; 4]); // length, patched below
    out.extend_from_slice(&(num as u16).to_be_bytes());
    out.extend_from_slice(&[0, 0]);
    out.extend_from_slice(&(total_sfnt as u32).to_be_bytes());
    out.extend_from_slice(&[0, 1, 0, 0]); // version 1.0
    out.extend_from_slice(&[0; 20]); // no metadata or private block
    let mut offset = HEADER + num * ENTRY;
    for (t, blob) in tables.iter().zip(&blobs) {
        let sum = if &t.tag == b"head" {
            sfnt::head_checksum(t.data)
        } else {
            sfnt::checksum(t.data)
        };
        out.extend_from_slice(&t.tag);
        out.extend_from_slice(&(offset as u32).to_be_bytes());
        out.extend_from_slice(&(blob.len() as u32).to_be_bytes());
        out.extend_from_slice(&(t.data.len() as u32).to_be_bytes());
        out.extend_from_slice(&sum.to_be_bytes());
        offset += (blob.len() + 3) & !3;
    }
    for blob in &blobs {
        out.extend_from_slice(blob);
        sfnt::pad4(&mut out);
    }
    let len = u32::try_from(out.len()).map_err(|_| OxiError::internal("WOFF over 4 GB"))?;
    out[8..12].copy_from_slice(&len.to_be_bytes());
    Ok(out)
}
