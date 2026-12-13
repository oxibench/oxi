//! `font.inspect`, `font.coverage`, `font.validate`, `font.split` and the prober.

use crate::container::{self, Container};
use crate::facts;
use crate::glyf;
use crate::sfnt::{self, Rd, Sfnt, u16_at, u32_at};
use oxi_core::format::{OTF, TTF, WOFF, WOFF2};
use oxi_core::ir::Data;
use oxi_core::{Blob, Ctx, FormatId, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport};
use oxi_core::{Prober, Result, Role, Signature, Tool, ToolOptions, Value};
use serde_json::{Value as Json, json};

fn data(v: Json) -> Value {
    Value::from(Data::from(v))
}

/// `font.inspect`.
pub struct Inspect;

impl Tool for Inspect {
    fn id(&self) -> &'static str {
        "font.inspect"
    }
    fn summary(&self) -> &'static str {
        "Names, metrics, glyph count, axes, Unicode coverage, features and embedding rights of a font"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            ctx.check_cancelled()?;
            let blob = input.into_blob()?;
            let (c, font) = container::to_sfnt(ctx, &blob.data)?;
            let mut report = facts::inspect(&font)?;
            report["container"] = json!(c.name());
            out.push(data(report));
        }
        Ok(out)
    }
}

#[derive(ToolOptions, Debug)]
struct CoverageOpts {
    /// Text whose characters must be in the font
    #[opt(required, positional)]
    text: String,
}

/// `font.coverage`.
pub struct Coverage;

impl Tool for Coverage {
    fn id(&self) -> &'static str {
        "font.coverage"
    }
    fn summary(&self) -> &'static str {
        "List the characters of a text that a font has no glyph for"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn options(&self) -> &'static OptionSchema {
        CoverageOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = CoverageOpts::from_options(opts)?;
        let mut chars: Vec<char> = o.text.chars().filter(|c| !c.is_control()).collect();
        chars.sort_unstable();
        chars.dedup();
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            ctx.check_cancelled()?;
            let blob = input.into_blob()?;
            let (_, font) = container::to_sfnt(ctx, &blob.data)?;
            let face = facts::face(&font)?;
            let cmap = facts::cmap_of(&face)?;
            let missing: Vec<char> = chars
                .iter()
                .copied()
                .filter(|c| !cmap.contains_key(&u32::from(*c)))
                .collect();
            out.push(data(json!({
                "characters": chars.len(),
                "covered": chars.len() - missing.len(),
                "complete": missing.is_empty(),
                "missing": missing.iter().map(|c| c.to_string()).collect::<Vec<_>>(),
                "missing_codepoints": missing
                    .iter()
                    .map(|c| format!("U+{:04X}", u32::from(*c)))
                    .collect::<Vec<_>>(),
            })));
        }
        Ok(out)
    }
}

/// Findings of `font.validate`.
#[derive(Default)]
struct Findings {
    errors: Vec<Json>,
    warnings: Vec<Json>,
}

impl Findings {
    fn error(&mut self, code: &str, msg: impl Into<String>) {
        self.errors
            .push(json!({ "code": code, "message": msg.into() }));
    }
    fn warn(&mut self, code: &str, msg: impl Into<String>) {
        self.warnings
            .push(json!({ "code": code, "message": msg.into() }));
    }
}

/// Validate an sfnt without stopping at the first problem.
fn validate_sfnt(font: &[u8], check_file_checksum: bool, f: &mut Findings) -> Result<usize> {
    let mut r = Rd::new(font, "the sfnt header");
    let flavor = r.u32()?;
    if !matches!(flavor, sfnt::TRUETYPE | sfnt::APPLE_TRUE | sfnt::OTTO) {
        return Err(OxiError::corrupt(
            "E-FONT-NOT-A-FONT",
            "the data is not a TrueType or OpenType font",
        ));
    }
    let num = usize::from(r.u16()?);
    let (sr, es, rs) = (r.u16()?, r.u16()?, r.u16()?);
    if num == 0 {
        f.error("E-FONT-TABLE-DIRECTORY", "the font has no tables");
        return Ok(0);
    }
    let mut e = 0u16;
    while (2usize << e) <= num {
        e += 1;
    }
    let want_sr = (1usize << e) * 16;
    if usize::from(sr) != want_sr || es != e || usize::from(rs) != num * 16 - want_sr {
        f.warn(
            "W-FONT-SEARCH-RANGE",
            "searchRange, entrySelector or rangeShift is wrong",
        );
    }
    if 12 + num * 16 > font.len() {
        f.error(
            "E-FONT-TRUNCATED",
            "the table directory runs past the end of the file",
        );
        return Ok(num);
    }
    let mut spans: Vec<(usize, usize, String)> = Vec::new();
    let mut prev_tag: Option<sfnt::Tag> = None;
    for _ in 0..num {
        let tag = r.tag()?;
        let sum = r.u32()?;
        let off = r.u32()? as usize;
        let len = r.u32()? as usize;
        let name = sfnt::tag_str(&tag);
        if prev_tag.is_some_and(|p| p >= tag) {
            f.warn(
                "W-FONT-TABLE-ORDER",
                format!("table `{name}` is out of order or repeated"),
            );
        }
        prev_tag = Some(tag);
        if !off.is_multiple_of(4) {
            f.warn(
                "W-FONT-TABLE-ALIGN",
                format!("table `{name}` is not 4-byte aligned"),
            );
        }
        let Some(data) = off.checked_add(len).and_then(|end| font.get(off..end)) else {
            f.error(
                "E-FONT-TABLE-BOUNDS",
                format!("table `{name}` lies outside the file"),
            );
            continue;
        };
        let actual = if &tag == b"head" {
            sfnt::head_checksum(data)
        } else {
            sfnt::checksum(data)
        };
        if actual != sum {
            f.error(
                "E-FONT-CHECKSUM",
                format!("table `{name}` checksum is {actual:08x}, the directory says {sum:08x}"),
            );
        }
        if let Some((_, _, other)) = spans
            .iter()
            .find(|(s, e, _)| off < *e && *s < off + len && len > 0)
        {
            f.error(
                "E-FONT-TABLE-OVERLAP",
                format!("tables `{name}` and `{other}` overlap"),
            );
        }
        spans.push((off, off + len, name));
    }
    if check_file_checksum
        && let Ok(s) = Sfnt::parse(font)
        && s.has(b"head")
        && sfnt::checksum(font) != 0xB1B0_AFBA
    {
        f.error("E-FONT-CHECKSUM", "head.checkSumAdjustment is wrong");
    }
    Ok(num)
}

fn validate_tables(font: &[u8], f: &mut Findings) {
    let Ok(s) = Sfnt::parse(font) else {
        return;
    };
    for tag in [
        b"cmap", b"head", b"hhea", b"hmtx", b"maxp", b"name", b"post",
    ] {
        if !s.has(tag) {
            f.error(
                "E-FONT-TABLE-MISSING",
                format!("required table `{}` is missing", sfnt::tag_str(tag)),
            );
        }
    }
    if !s.has(b"OS/2") {
        f.warn(
            "W-FONT-NO-OS2",
            "the OS/2 table is missing; Windows will not install the font",
        );
    }
    let truetype = s.has(b"glyf") || s.has(b"loca");
    let cff = s.has(b"CFF ") || s.has(b"CFF2");
    if !truetype && !cff {
        f.warn("W-FONT-NO-OUTLINES", "the font has no glyf or CFF outlines");
    }
    if truetype && !(s.has(b"glyf") && s.has(b"loca")) {
        f.error("E-FONT-TABLE-MISSING", "glyf and loca must appear together");
    }
    if let Some(head) = s.get(b"head") {
        match u32_at(head, 12) {
            Ok(0x5F0F_3CF5) => {}
            _ => f.error("E-FONT-HEAD", "head.magicNumber is wrong"),
        }
        match u16_at(head, 18) {
            Ok(upm) if (16..=16384).contains(&upm) => {}
            _ => f.error("E-FONT-HEAD", "head.unitsPerEm is outside 16 to 16384"),
        }
        if !matches!(u16_at(head, 50), Ok(0 | 1)) {
            f.error("E-FONT-HEAD", "head.indexToLocFormat is not 0 or 1");
        }
    }
    let num_glyphs = s
        .get(b"maxp")
        .and_then(|m| u16_at(m, 4).ok())
        .map(usize::from);
    if let (Some(n), Some(hhea), Some(hmtx)) = (num_glyphs, s.get(b"hhea"), s.get(b"hmtx"))
        && let Ok(h) = u16_at(hhea, 34)
    {
        let h = usize::from(h);
        if h == 0 || h > n {
            f.error(
                "E-FONT-HMTX",
                "hhea.numberOfHMetrics is 0 or above the glyph count",
            );
        } else if hmtx.len() < h * 4 + (n - h) * 2 {
            f.error(
                "E-FONT-HMTX",
                "hmtx is shorter than the glyph count requires",
            );
        }
    }
    if let (Some(n), Some(head), Some(loca), Some(glyf)) =
        (num_glyphs, s.get(b"head"), s.get(b"loca"), s.get(b"glyf"))
        && let Ok(long) = facts::long_loca(head)
    {
        match glyf::glyph_ranges(loca, long, n, glyf.len()) {
            Ok(ranges) => {
                let mut bad = 0usize;
                for (a, b) in ranges {
                    let g = glyf.get(a..b).unwrap_or_default();
                    let ok = match glyf::contours(g) {
                        Ok(n) if n > 0 => glyf::parse_simple(g).is_ok(),
                        Ok(n) if n < 0 => glyf::composite(g).is_ok(),
                        Ok(_) => true,
                        Err(_) => false,
                    };
                    if !ok {
                        bad += 1;
                    }
                }
                if bad > 0 {
                    f.error("E-FONT-GLYF", format!("{bad} glyph(s) are malformed"));
                }
            }
            Err(e) => f.error(&e.code, e.message.clone()),
        }
    }
    if let Some(name) = s.get(b"name")
        && let Err(e) = facts::parse_names(name)
    {
        f.error(&e.code, e.message.clone());
    }
    if let Err(e) = facts::face(font) {
        f.error(&e.code, e.message.clone());
    }
}

/// `font.validate`.
pub struct Validate;

impl Tool for Validate {
    fn id(&self) -> &'static str {
        "font.validate"
    }
    fn summary(&self) -> &'static str {
        "Check a font's table directory, checksums, required tables and offsets"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            ctx.check_cancelled()?;
            let blob = input.into_blob()?;
            ctx.limits.check_input(blob.data.len() as u64)?;
            let mut f = Findings::default();
            let kind = container::sniff(&blob.data)
                .ok_or_else(|| OxiError::corrupt("E-FONT-NOT-A-FONT", "the input is not a font"))?;
            let tables = match kind {
                Container::Sfnt => {
                    let n = validate_sfnt(&blob.data, true, &mut f)?;
                    validate_tables(&blob.data, &mut f);
                    n
                }
                Container::Woff | Container::Woff2 => match container::to_sfnt(ctx, &blob.data) {
                    Ok((_, font)) => {
                        let n = validate_sfnt(&font, false, &mut f)?;
                        validate_tables(&font, &mut f);
                        n
                    }
                    Err(e) if e.kind == oxi_core::ErrorKind::Corrupt => {
                        f.error(&e.code, e.message.clone());
                        0
                    }
                    Err(e) => return Err(e),
                },
                Container::Collection => {
                    let offsets = sfnt::collection_offsets(&blob.data)?;
                    for off in &offsets {
                        match Sfnt::parse_at(&blob.data, *off) {
                            Ok(s) => {
                                let tables = s.owned_tables();
                                let font = sfnt::build(s.flavor, tables)?;
                                validate_tables(&font, &mut f);
                            }
                            Err(e) => f.error(&e.code, e.message.clone()),
                        }
                    }
                    offsets.len()
                }
            };
            out.push(data(json!({
                "valid": f.errors.is_empty(),
                "container": kind.name(),
                "tables": tables,
                "errors": f.errors,
                "warnings": f.warnings,
            })));
        }
        Ok(out)
    }
}

/// `font.split`: one font per face of a TrueType/OpenType collection.
pub struct Split;

impl Tool for Split {
    fn id(&self) -> &'static str {
        "font.split"
    }
    fn summary(&self) -> &'static str {
        "Split a TrueType/OpenType collection (.ttc/.otc) into one font file per face"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform).many_out()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        for input in inputs {
            let blob = input.into_blob()?;
            ctx.limits.check_input(blob.data.len() as u64)?;
            let offsets = sfnt::collection_offsets(&blob.data)?;
            ctx.limits.check_entries(offsets.len() as u64)?;
            let stem = blob.stem().unwrap_or("font").to_string();
            let total = offsets.len() as u64;
            for (i, off) in offsets.iter().enumerate() {
                ctx.check_cancelled()?;
                let s = Sfnt::parse_at(&blob.data, *off)?;
                let format = sfnt::format_for(&s);
                let font = sfnt::build(s.flavor, s.owned_tables())?;
                out.push(
                    Blob::new(font, format)
                        .named(format!("{stem}-{}.{}", i + 1, format.extension()))
                        .into(),
                );
                ctx.progress(i as u64 + 1, total, "entry");
            }
        }
        Ok(out)
    }
}

/// Prober for TTF, OTF, WOFF and WOFF2.
pub struct FontProber;

impl Prober for FontProber {
    fn formats(&self) -> &'static [FormatId] {
        &[TTF, OTF, WOFF, WOFF2]
    }
    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let details = match container::sniff(&blob.data) {
            Some(Container::Collection) => {
                let offsets = sfnt::collection_offsets(&blob.data)?;
                let first = offsets
                    .first()
                    .map(|off| -> Result<Json> {
                        let s = Sfnt::parse_at(&blob.data, *off)?;
                        facts::summary(&sfnt::build(s.flavor, s.owned_tables())?)
                    })
                    .transpose()?;
                json!({ "container": "collection", "faces": offsets.len(), "first_face": first })
            }
            _ => {
                let (c, font) = container::to_sfnt(ctx, &blob.data)?;
                let mut d = facts::summary(&font)?;
                d["container"] = json!(c.name());
                d
            }
        };
        report.set_details("font", details);
        Ok(())
    }
}
