//! `font.rename`: rewrite the family, subfamily, full and PostScript names.

use crate::container;
use crate::facts::{self, NameRecord};
use crate::sfnt::{self, Sfnt};
use oxi_core::{Blob, Ctx, Kind, OptionSchema, Options, OxiError, Result, Role, Signature};
use oxi_core::{Tool, ToolOptions, Value};

#[derive(ToolOptions, Debug)]
struct RenameOpts {
    /// New family name
    #[opt(required, positional)]
    family: String,
    /// New subfamily (style) name; defaults to the current one
    subfamily: Option<String>,
    /// New full name; defaults to family and subfamily
    full_name: Option<String>,
    /// New PostScript name; defaults to family-subfamily without spaces
    postscript_name: Option<String>,
}

/// Whether a PostScript name is valid: printable ASCII without `[](){}<>/%`, at most 63 chars.
fn valid_ps(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && name
            .bytes()
            .all(|b| (33..=126).contains(&b) && !b"[](){}<>/%".contains(&b))
}

fn derive_ps(family: &str, sub: &str) -> String {
    let clean = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_ascii_graphic() && !"[](){}<>/%".contains(*c))
            .collect()
    };
    let mut ps = clean(family);
    let sub = clean(sub);
    if !sub.is_empty() {
        ps.push('-');
        ps.push_str(&sub);
    }
    ps.truncate(63);
    if ps.is_empty() {
        "Untitled".to_string()
    } else {
        ps
    }
}

/// Encode text for a name record's platform, or `None` if we cannot.
fn encode(rec: &NameRecord, text: &str, lossy: &mut bool) -> Option<Vec<u8>> {
    if rec.is_utf16() {
        Some(text.encode_utf16().flat_map(u16::to_be_bytes).collect())
    } else if rec.platform == 1 && rec.encoding == 0 {
        Some(
            text.chars()
                .map(|c| {
                    if c.is_ascii() {
                        c as u8
                    } else {
                        *lossy = true;
                        b'?'
                    }
                })
                .collect(),
        )
    } else {
        None
    }
}

/// Write a format 0 `name` table, sharing identical strings.
pub(crate) fn build_names(mut records: Vec<NameRecord>) -> Result<Vec<u8>> {
    records.sort_by_key(|r| (r.platform, r.encoding, r.language, r.name_id));
    let count = u16::try_from(records.len())
        .map_err(|_| OxiError::corrupt("E-FONT-NAME", "too many name records"))?;
    let storage_off = 6 + 12 * records.len();
    let mut storage: Vec<u8> = Vec::new();
    let mut out = Vec::with_capacity(storage_off);
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&count.to_be_bytes());
    let storage_off16 = u16::try_from(storage_off)
        .map_err(|_| OxiError::usage("E-FONT-NAME", "too many name records"))?;
    out.extend_from_slice(&storage_off16.to_be_bytes());
    for r in &records {
        let off = match storage
            .windows(r.bytes.len().max(1))
            .position(|w| w == r.bytes.as_slice())
        {
            Some(p) if !r.bytes.is_empty() => p,
            _ => {
                let p = storage.len();
                storage.extend_from_slice(&r.bytes);
                p
            }
        };
        let len = u16::try_from(r.bytes.len())
            .map_err(|_| OxiError::usage("E-FONT-NAME", "a name is longer than 65,535 bytes"))?;
        let off = u16::try_from(off)
            .map_err(|_| OxiError::usage("E-FONT-NAME", "the name table would exceed 64 KB"))?;
        for v in [r.platform, r.encoding, r.language, r.name_id, len, off] {
            out.extend_from_slice(&v.to_be_bytes());
        }
    }
    out.extend_from_slice(&storage);
    Ok(out)
}

/// Rename an sfnt.
pub(crate) fn rename_sfnt(
    ctx: &Ctx,
    font: &[u8],
    family: &str,
    subfamily: Option<&str>,
    full: Option<&str>,
    ps: Option<&str>,
) -> Result<Vec<u8>> {
    let s = Sfnt::parse(font)?;
    let records = match s.get(b"name") {
        Some(t) => facts::parse_names(t)?,
        None => Vec::new(),
    };
    let sub = subfamily
        .map(str::to_string)
        .or_else(|| facts::best_name(&records, 2))
        .unwrap_or_else(|| "Regular".to_string());
    let full = full.map(str::to_string).unwrap_or_else(|| {
        if sub.eq_ignore_ascii_case("regular") {
            family.to_string()
        } else {
            format!("{family} {sub}")
        }
    });
    let ps = match ps {
        Some(p) if valid_ps(p) => p.to_string(),
        Some(p) => {
            return Err(OxiError::usage(
                "E-FONT-RENAME-POSTSCRIPT",
                format!("`{p}` is not a valid PostScript name"),
            )
            .with_hint("use at most 63 printable ASCII characters, without spaces or []{}()<>/%"));
        }
        None => derive_ps(family, &sub),
    };
    let new_text = |id: u16| -> Option<&str> {
        match id {
            1 | 16 | 21 => Some(family),
            2 | 17 | 22 => Some(&sub),
            4 => Some(&full),
            6 => Some(&ps),
            _ => None,
        }
    };

    let mut lossy = false;
    let mut dropped = 0usize;
    let mut out: Vec<NameRecord> = Vec::with_capacity(records.len() + 4);
    for rec in records {
        match new_text(rec.name_id) {
            None => out.push(rec),
            Some(text) => match encode(&rec, text, &mut lossy) {
                Some(bytes) => out.push(NameRecord { bytes, ..rec }),
                None => dropped += 1,
            },
        }
    }
    for id in [1u16, 2, 4, 6] {
        if !out.iter().any(|r| r.name_id == id && r.platform == 3) {
            let text = new_text(id).unwrap_or_default();
            out.push(NameRecord {
                platform: 3,
                encoding: 1,
                language: 0x0409,
                name_id: id,
                bytes: text.encode_utf16().flat_map(u16::to_be_bytes).collect(),
            });
        }
    }
    if lossy {
        ctx.warn(
            "W-FONT-NAME-MAC-ASCII",
            "Mac Roman name records cannot hold every character; non-ASCII ones became `?`",
        );
    }
    if dropped > 0 {
        ctx.warn(
            "W-FONT-NAME-DROPPED",
            format!("{dropped} name record(s) in legacy encodings were removed"),
        );
    }
    if s.is_cff() {
        ctx.warn(
            "W-FONT-CFF-NAME",
            "the CFF table keeps its own PostScript font name, which is not changed",
        );
    }
    let name_table = build_names(out)?;
    let mut tables = Vec::with_capacity(s.tables.len() + 1);
    for t in &s.tables {
        if &t.tag == b"name" || &t.tag == b"DSIG" {
            continue;
        }
        tables.push((t.tag, t.data.to_vec()));
    }
    tables.push((*b"name", name_table));
    sfnt::build(s.flavor, tables)
}

/// `font.rename`.
pub struct Rename;

impl Tool for Rename {
    fn id(&self) -> &'static str {
        "font.rename"
    }
    fn summary(&self) -> &'static str {
        "Rename a font's family, subfamily, full and PostScript names in every name record"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        RenameOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = RenameOpts::from_options(opts)?;
        if o.family.trim().is_empty() {
            return Err(OxiError::usage(
                "E-FONT-RENAME-EMPTY",
                "the family name is empty",
            ));
        }
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            ctx.check_cancelled()?;
            let blob = input.into_blob()?;
            let (c, font) = container::to_sfnt(ctx, &blob.data)?;
            let renamed = rename_sfnt(
                ctx,
                &font,
                o.family.trim(),
                o.subfamily.as_deref(),
                o.full_name.as_deref(),
                o.postscript_name.as_deref(),
            )?;
            let (bytes, format) = container::from_sfnt(ctx, c, renamed)?;
            let mut b = Blob::new(bytes, format);
            b.name.clone_from(&blob.name);
            out.push(b.into());
        }
        Ok(out)
    }
}
