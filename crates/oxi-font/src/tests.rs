//! Tests across the font tools. Each tool has normal and hostile-input cases;
//! the Liberation cases run only when oxi-render's bundled fonts are present.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use crate::container::{self, CONVERSIONS};
use crate::sfnt::{self, Sfnt};
use crate::testfont;
use crate::{glyf, register};
use oxi_core::format::{OTF, PNG, TTF, WOFF, WOFF2};
use oxi_core::probe::Detection;
use oxi_core::{Blob, Ctx, ErrorKind, Kind, OxiError, ProbeReport, Registry, Tool, Value};
use serde_json::{Value as Json, json};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn run(ctx: &Ctx, id: &str, inputs: Vec<Value>, opts: Json) -> oxi_core::Result<Vec<Value>> {
    let t = ctx.registry.get(id).unwrap();
    let o = t.options().resolve(opts.as_object().unwrap())?;
    t.run(ctx, inputs, &o)
}

fn run_blob(ctx: &Ctx, id: &str, blob: Blob, opts: Json) -> oxi_core::Result<Blob> {
    run(ctx, id, vec![blob.into()], opts)?
        .into_iter()
        .next()
        .unwrap()
        .into_blob()
}

fn run_data(ctx: &Ctx, id: &str, blob: Blob, opts: Json) -> oxi_core::Result<Json> {
    let out = run(ctx, id, vec![blob.into()], opts)?;
    Ok(Json::from(out[0].as_data()?.clone()))
}

fn ttf(data: Vec<u8>) -> Blob {
    Blob::new(data, TTF).named("test.ttf")
}

/// Every glyph's outline data, decoded, for lossless comparisons.
fn glyphs(font: &[u8]) -> Vec<String> {
    let s = Sfnt::parse(font).unwrap();
    let head = s.get(b"head").unwrap();
    let n = usize::from(sfnt::u16_at(s.get(b"maxp").unwrap(), 4).unwrap());
    let long = sfnt::i16_at(head, 50).unwrap() != 0;
    let g = s.get(b"glyf").unwrap();
    glyf::glyph_ranges(s.get(b"loca").unwrap(), long, n, g.len())
        .unwrap()
        .into_iter()
        .map(|(a, b)| {
            let data = &g[a..b];
            match glyf::contours(data).unwrap() {
                0 => String::new(),
                n if n > 0 => format!("{:?}", glyf::parse_simple(data).unwrap()),
                _ => {
                    let (_, len, _) = glyf::composite(data).unwrap();
                    format!("{:?}", &data[..10 + len])
                }
            }
        })
        .collect()
}

/// Tables other than those a container conversion may rewrite.
fn stable_tables(font: &[u8]) -> Vec<(sfnt::Tag, Vec<u8>)> {
    Sfnt::parse(font)
        .unwrap()
        .owned_tables()
        .into_iter()
        .filter(|(t, _)| !matches!(t, b"glyf" | b"loca" | b"head"))
        .collect()
}

#[test]
fn registers_tools_and_edges() {
    let ctx = ctx();
    let ids: Vec<&str> = ctx.registry.tools().map(|t| t.id()).collect();
    for id in [
        "font.convert.woff-ttf",
        "font.convert.ttf-woff2",
        "font.subset",
        "font.inspect",
        "font.coverage",
        "font.rename",
        "font.validate",
        "font.split",
    ] {
        assert!(ids.contains(&id), "{id} missing");
    }
    for c in CONVERSIONS {
        assert!(c.signature().is_edge(), "{}", c.id());
        assert!(!c.estimate(None).lossy);
    }
    assert!(ctx.registry.prober_for(WOFF2).is_some());
}

#[test]
fn test_font_is_valid_and_parses() {
    let font = testfont::build();
    let ctx = ctx();
    let r = run_data(&ctx, "font.validate", ttf(font.clone()), json!({})).unwrap();
    assert_eq!(r["valid"], true, "{r}");
    assert_eq!(r["warnings"], json!([]), "{r}");
    let face = ttf_parser::Face::parse(&font, 0).unwrap();
    assert_eq!(face.glyph_index('A').unwrap().0, 1);
    assert_eq!(face.glyph_index('\u{1F600}').unwrap().0, 10);
}

#[test]
fn woff_round_trip_is_byte_identical() {
    let ctx = ctx();
    let font = testfont::build();
    let w = run_blob(&ctx, "font.convert.ttf-woff", ttf(font.clone()), json!({})).unwrap();
    assert_eq!(w.format, Some(WOFF));
    assert_eq!(w.name.as_deref(), Some("test.woff"));
    assert!(w.data.starts_with(b"wOFF"));
    let back = run_blob(&ctx, "font.convert.woff-ttf", w, json!({})).unwrap();
    assert_eq!(back.format, Some(TTF));
    assert_eq!(&back.data[..], &font[..]);
}

#[test]
fn woff2_round_trip_keeps_every_glyph() {
    let ctx = ctx();
    let font = testfont::build();
    for level in [0, 11] {
        let w = run_blob(
            &ctx,
            "font.convert.ttf-woff2",
            ttf(font.clone()),
            json!({ "brotli_level": level }),
        )
        .unwrap();
        assert_eq!(w.format, Some(WOFF2));
        assert!(w.data.starts_with(b"wOF2"));
        let back = run_blob(&ctx, "font.convert.woff2-ttf", w, json!({})).unwrap();
        assert_eq!(glyphs(&back.data), glyphs(&font));
        assert_eq!(stable_tables(&back.data), stable_tables(&font));
        // The test font's glyphs are already canonical, so the bytes match too.
        assert_eq!(&back.data[..], &font[..]);
    }
}

#[test]
fn cff_flavored_sfnt_reports_otf() {
    // A WOFF wrapping an sfnt with the OTTO flavor and a CFF table decodes to OTF.
    let base = testfont::build();
    let s = Sfnt::parse(&base).unwrap();
    let mut tables = s.owned_tables();
    tables.retain(|(t, _)| !matches!(t, b"glyf" | b"loca"));
    tables.push((*b"CFF ", vec![1, 0, 4, 1]));
    let otf = sfnt::build(sfnt::OTTO, tables).unwrap();
    let ctx = ctx();
    let w = crate::woff::encode(&ctx, &otf).unwrap();
    let out = run_blob(
        &ctx,
        "font.convert.woff-otf",
        Blob::new(w.clone(), WOFF),
        json!({}),
    )
    .unwrap();
    assert_eq!(out.format, Some(OTF));
    assert_eq!(&out.data[..], &otf[..]);
    // Asking for TTF still yields the matching format, with a warning.
    let out = run_blob(&ctx, "font.convert.woff-ttf", Blob::new(w, WOFF), json!({})).unwrap();
    assert_eq!(out.format, Some(OTF));
    // WOFF2 with CFF: no glyf transform, plain Brotli.
    let w2 = crate::woff2::encode(&ctx, &otf, 5).unwrap();
    let back = crate::woff2::decode(&ctx, &w2).unwrap();
    assert_eq!(back, otf);
    // Its CFF table is a bare header: subsetting reports corrupt input.
    let err = run_blob(
        &ctx,
        "font.subset",
        Blob::new(otf, OTF),
        json!({ "text": "A" }),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Corrupt);
}

fn outline_box(face: &ttf_parser::Face<'_>, gid: u16) -> ttf_parser::Rect {
    struct Nop;
    impl ttf_parser::OutlineBuilder for Nop {
        fn move_to(&mut self, _: f32, _: f32) {}
        fn line_to(&mut self, _: f32, _: f32) {}
        fn quad_to(&mut self, _: f32, _: f32, _: f32, _: f32) {}
        fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, _: f32, _: f32) {}
        fn close(&mut self) {}
    }
    face.outline_glyph(ttf_parser::GlyphId(gid), &mut Nop)
        .unwrap()
}

#[test]
fn cff_fixture_parses() {
    let font = testfont::build_cff();
    let face = ttf_parser::Face::parse(&font, 0).unwrap();
    assert!(face.tables().cff.is_some());
    assert_eq!(face.number_of_glyphs(), 11);
    assert_eq!(face.glyph_index('H').unwrap().0, 1);
    outline_box(&face, 1);
}

#[test]
fn subset_cff_keeps_requested_glyphs() {
    let ctx = ctx();
    let font = testfont::build_cff();
    let src = ttf_parser::Face::parse(&font, 0).unwrap();
    let out = run_blob(
        &ctx,
        "font.subset",
        Blob::new(font.clone(), OTF).named("t.otf"),
        json!({ "text": "Hello" }),
    )
    .unwrap();
    assert_eq!(out.format, Some(OTF));
    assert_eq!(out.name.as_deref(), Some("t.otf"));
    assert!(out.data.len() < font.len());
    let face = ttf_parser::Face::parse(&out.data, 0).unwrap();
    assert!(face.tables().cff.is_some());
    // .notdef + H e l o.
    assert_eq!(face.number_of_glyphs(), 5);
    for c in ['H', 'e', 'l', 'o'] {
        let old = src.glyph_index(c).unwrap();
        let new = face.glyph_index(c).unwrap();
        assert_ne!(new.0, 0);
        // Same outline and advance under the new glyph id.
        assert_eq!(outline_box(&face, new.0), outline_box(&src, old.0), "{c}");
        assert_eq!(
            face.glyph_hor_advance(new),
            src.glyph_hor_advance(old),
            "{c}"
        );
    }
    for c in ['A', 'F'] {
        assert!(face.glyph_index(c).is_none());
    }
    // Tables needed for a usable font are present; stale layout is gone.
    let s = Sfnt::parse(&out.data).unwrap();
    for t in [
        b"cmap", b"head", b"hhea", b"hmtx", b"maxp", b"name", b"OS/2", b"post",
    ] {
        assert!(s.has(t), "{}", sfnt::tag_str(t));
    }
    assert!(!s.has(b"GSUB"));
    assert_eq!(
        face.names()
            .into_iter()
            .find(|n| n.name_id == 1 && n.is_unicode())
            .and_then(|n| n.to_string()),
        Some("Oxi Test".to_string())
    );
    // Deterministic output.
    let again = run_blob(
        &ctx,
        "font.subset",
        Blob::new(font, OTF),
        json!({ "text": "Hello" }),
    )
    .unwrap();
    assert_eq!(again.data, out.data);
}

#[test]
fn subset_cff_through_woff2() {
    let ctx = ctx();
    let w2 = crate::woff2::encode(&ctx, &testfont::build_cff(), 5).unwrap();
    let out = run_blob(
        &ctx,
        "font.subset",
        Blob::new(w2, WOFF2),
        json!({ "text": "le" }),
    )
    .unwrap();
    assert_eq!(out.format, Some(WOFF2));
    let back = crate::woff2::decode(&ctx, &out.data).unwrap();
    let face = ttf_parser::Face::parse(&back, 0).unwrap();
    assert_eq!(face.number_of_glyphs(), 3);
    assert!(face.glyph_index('l').is_some());
}

#[test]
fn subset_cff_truncated_is_an_error() {
    let ctx = ctx();
    let font = testfont::build_cff();
    let s = Sfnt::parse(&font).unwrap();
    let full = s.get(b"CFF ").unwrap().to_vec();
    let base: Vec<_> = s
        .owned_tables()
        .into_iter()
        .filter(|(t, _)| t != b"CFF ")
        .collect();
    for cut in [0, 4, 10, 30, full.len() / 2, full.len() - 3] {
        let mut tables = base.clone();
        tables.push((*b"CFF ", full[..cut].to_vec()));
        let bad = sfnt::build(sfnt::OTTO, tables).unwrap();
        let err = run_blob(
            &ctx,
            "font.subset",
            Blob::new(bad, OTF),
            json!({ "text": "Hello" }),
        )
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Corrupt, "cut {cut}: {err:?}");
    }
    // Every byte flipped in turn: errors or a parseable font, never a panic.
    for i in 0..full.len() {
        let mut cff = full.clone();
        cff[i] ^= 0xFF;
        let mut tables = base.clone();
        tables.push((*b"CFF ", cff));
        let bad = sfnt::build(sfnt::OTTO, tables).unwrap();
        if let Ok(out) = run_blob(
            &ctx,
            "font.subset",
            Blob::new(bad, OTF),
            json!({ "text": "Hello" }),
        ) {
            ttf_parser::Face::parse(&out.data, 0).unwrap();
        }
    }
}

#[test]
fn subset_cff2_is_refused() {
    let ctx = ctx();
    let src = testfont::build_cff();
    let s = Sfnt::parse(&src).unwrap();
    let mut tables: Vec<_> = s
        .owned_tables()
        .into_iter()
        .filter(|(t, _)| t != b"CFF ")
        .collect();
    tables.push((*b"CFF2", vec![2, 0, 5, 0, 0]));
    let font = sfnt::build(sfnt::OTTO, tables).unwrap();
    let err = run_blob(
        &ctx,
        "font.subset",
        Blob::new(font, OTF),
        json!({ "text": "H" }),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-FONT-SUBSET-CFF2");
    assert_eq!(err.kind, ErrorKind::Unsupported);
}

#[test]
fn planner_routes_between_containers() {
    let ctx = ctx();
    let font = testfont::build();
    let woff = Blob::new(crate::woff::encode(&ctx, &font).unwrap(), WOFF);
    let out = ctx
        .convert(woff.into(), Kind::Format(WOFF2))
        .unwrap()
        .into_blob()
        .unwrap();
    assert_eq!(out.format, Some(WOFF2));
    let back = ctx.to_format(out.into(), TTF).unwrap();
    assert_eq!(&back.data[..], &font[..]);
}

/// Deterministic xorshift for fuzz-style tests.
fn noise(seed: &mut u64) -> u64 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    *seed
}

#[test]
fn hostile_containers_never_panic() {
    let ctx = ctx();
    let font = testfont::build();
    let woff = crate::woff::encode(&ctx, &font).unwrap();
    let woff2 = crate::woff2::encode(&ctx, &font, 4).unwrap();
    for file in [&font, &woff, &woff2] {
        for cut in (0..file.len()).step_by(7) {
            let r = container::to_sfnt(&ctx, &file[..cut]);
            assert!(r.is_err(), "cut at {cut} decoded");
        }
        let mut seed = 0x9E37_79B9_7F4A_7C15u64;
        for _ in 0..400 {
            let mut f = file.clone();
            for _ in 0..3 {
                let at = (noise(&mut seed) as usize) % f.len();
                f[at] ^= (noise(&mut seed) as u8) | 1;
            }
            // Errors are fine; panics are not.
            if let Ok((_, s)) = container::to_sfnt(&ctx, &f) {
                let _ = crate::facts::inspect(&s);
                let _ = crate::subset::subset_sfnt(&ctx, &s, &|cp| cp == 0x41, true);
            }
            let _ = run(
                &ctx,
                "font.validate",
                vec![ttf(f.clone()).into()],
                json!({}),
            );
            let _ = run(&ctx, "font.inspect", vec![ttf(f).into()], json!({}));
        }
    }
    let err = container::to_sfnt(&ctx, b"%PDF-1.7").unwrap_err();
    assert_eq!(err.code, "E-FONT-NOT-A-FONT");
}

#[test]
fn decompression_bombs_are_limited() {
    // A WOFF whose single table claims to inflate to 3 GB.
    let z = miniz_oxide::deflate::compress_to_vec_zlib(&vec![0u8; 1 << 20], 9);
    let mut w = Vec::new();
    w.extend_from_slice(b"wOFF");
    w.extend_from_slice(&sfnt::TRUETYPE.to_be_bytes());
    let total = 44 + 20 + z.len();
    w.extend_from_slice(&(total as u32).to_be_bytes());
    w.extend_from_slice(&[0, 1, 0, 0]);
    w.extend_from_slice(&3_000_000_000u32.to_be_bytes());
    w.extend_from_slice(&[0; 24]);
    w.extend_from_slice(b"glyf");
    w.extend_from_slice(&64u32.to_be_bytes());
    w.extend_from_slice(&(z.len() as u32).to_be_bytes());
    w.extend_from_slice(&3_000_000_000u32.to_be_bytes());
    w.extend_from_slice(&[0; 4]);
    w.extend_from_slice(&z);
    let ctx = ctx();
    let err = container::to_sfnt(&ctx, &w).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Limit, "{err}");

    // With a small limit, an honest WOFF2 is refused too.
    let mut small = ctx.clone();
    small.limits.max_decompressed_bytes = 100;
    let woff2 = crate::woff2::encode(&ctx, &testfont::build(), 4).unwrap();
    let err = container::to_sfnt(&small, &woff2).unwrap_err();
    assert_eq!(err.code, "E-LIMIT-DECOMPRESSED");
    let woff = crate::woff::encode(&ctx, &testfont::build()).unwrap();
    assert_eq!(
        container::to_sfnt(&small, &woff).unwrap_err().code,
        "E-LIMIT-DECOMPRESSED"
    );
}

#[test]
fn subset_keeps_text_ligatures_and_components() {
    let ctx = ctx();
    let font = testfont::build();
    let out = run_blob(
        &ctx,
        "font.subset",
        ttf(font.clone()),
        json!({ "text": "fiÁ" }),
    )
    .unwrap();
    assert_eq!(out.format, Some(TTF));
    let g = glyphs(&out.data);
    let orig = glyphs(&font);
    for kept in [0, 1, 3, 4, 5, 6, 7] {
        assert_eq!(g[kept], orig[kept], "glyph {kept} should be kept");
    }
    for dropped in [2, 9, 10] {
        assert!(g[dropped].is_empty(), "glyph {dropped} should be dropped");
    }
    let face = ttf_parser::Face::parse(&out.data, 0).unwrap();
    assert!(face.glyph_index('f').is_some());
    assert!(face.glyph_index('B').is_none());
    assert!(face.tables().gsub.is_some(), "layout tables are kept");
    let r = run_data(&ctx, "font.validate", out.clone(), json!({})).unwrap();
    assert_eq!(r["valid"], true, "{r}");
    assert!(out.data.len() < font.len());
}

#[test]
fn subset_ranges_presets_and_containers() {
    let ctx = ctx();
    let font = testfont::build();
    let out = run_blob(
        &ctx,
        "font.subset",
        ttf(font.clone()),
        json!({ "unicodes": "U+0041-0042;U+1F600" }),
    )
    .unwrap();
    let face = ttf_parser::Face::parse(&out.data, 0).unwrap();
    assert!(face.glyph_index('B').is_some() && face.glyph_index('\u{1F600}').is_some());
    assert!(face.glyph_index('C').is_none());
    // Ligature components are not both present, so fi is dropped.
    assert!(glyphs(&out.data)[5].is_empty());

    let out = run_blob(
        &ctx,
        "font.subset",
        ttf(font.clone()),
        json!({ "preset": "latin" }),
    )
    .unwrap();
    let face = ttf_parser::Face::parse(&out.data, 0).unwrap();
    assert!(face.glyph_index('C').is_some() && face.glyph_index('\u{1F600}').is_none());

    // WOFF in, WOFF out.
    let woff = Blob::new(crate::woff::encode(&ctx, &font).unwrap(), WOFF).named("a.woff");
    let out = run_blob(&ctx, "font.subset", woff, json!({ "text": "A" })).unwrap();
    assert_eq!(out.format, Some(WOFF));
    assert_eq!(out.name.as_deref(), Some("a.woff"));
    let woff2 = Blob::new(crate::woff2::encode(&ctx, &font, 4).unwrap(), WOFF2);
    let out = run_blob(&ctx, "font.subset", woff2, json!({ "text": "A" })).unwrap();
    assert_eq!(out.format, Some(WOFF2));
    let (_, s) = container::to_sfnt(&ctx, &out.data).unwrap();
    assert!(
        ttf_parser::Face::parse(&s, 0)
            .unwrap()
            .glyph_index('A')
            .is_some()
    );
}

#[test]
fn subset_rejects_bad_requests() {
    let ctx = ctx();
    let font = testfont::build();
    let code = |opts: Json, data: Vec<u8>| {
        run_blob(&ctx, "font.subset", ttf(data), opts)
            .unwrap_err()
            .code
            .clone()
    };
    assert_eq!(code(json!({}), font.clone()), "E-FONT-SUBSET-EMPTY");
    assert_eq!(
        code(json!({ "unicodes": "U+ZZ" }), font.clone()),
        "E-FONT-UNICODES"
    );
    assert_eq!(
        code(json!({ "unicodes": "U+0050-0040" }), font.clone()),
        "E-FONT-UNICODES"
    );
    assert_eq!(
        code(json!({ "text": "A" }), testfont::build_with(0x0102)),
        "E-FONT-SUBSET-FORBIDDEN"
    );
    assert!(
        run_blob(
            &ctx,
            "font.subset",
            ttf(testfont::build_with(0x0102)),
            json!({ "text": "A", "ignore_fstype": true })
        )
        .is_ok()
    );
    assert_eq!(
        code(json!({ "text": "A" }), b"garbage!".to_vec()),
        "E-FONT-NOT-A-FONT"
    );
    let ranges = crate::subset::parse_ranges(&["U+4??".to_string(), "0x20".to_string()]).unwrap();
    assert_eq!(ranges, vec![(0x400, 0x4FF), (0x20, 0x20)]);
}

#[test]
fn inspect_reports_font_facts() {
    let ctx = ctx();
    let r = run_data(&ctx, "font.inspect", ttf(testfont::build()), json!({})).unwrap();
    assert_eq!(r["family"], "Oxi Test");
    assert_eq!(r["style"], "Regular");
    assert_eq!(r["postscript_name"], "OxiTest-Regular");
    assert_eq!(r["version"], "Version 1.500");
    assert_eq!(r["font_revision"], 1.5);
    assert_eq!(r["units_per_em"], 1000);
    assert_eq!(r["glyph_count"], 11);
    assert_eq!(r["weight"], 400);
    assert_eq!(r["italic"], false);
    assert_eq!(r["monospace"], false);
    assert_eq!(r["variable"], false);
    assert_eq!(r["outline"], "truetype");
    assert_eq!(r["features"], json!(["liga"]));
    assert_eq!(r["license"], "SIL Open Font License 1.1");
    assert_eq!(r["copyright"], "Copyright 2026 Oxibench tests");
    assert_eq!(r["embedding"]["level"], "installable");
    assert_eq!(r["codepoints"], 8);
    let blocks = r["unicode_blocks"].as_array().unwrap();
    assert_eq!(blocks[0]["block"], "Basic Latin");
    assert_eq!(blocks[0]["covered"], 6);
    assert!(blocks.iter().any(|b| b["block"] == "Emoticons"));

    let r = run_data(
        &ctx,
        "font.inspect",
        ttf(testfont::build_with(0x0302)),
        json!({}),
    )
    .unwrap();
    assert_eq!(r["embedding"]["level"], "restricted");
    assert_eq!(r["embedding"]["no_subsetting"], true);
    assert_eq!(r["embedding"]["bitmap_only"], true);
    assert_eq!(
        run_data(&ctx, "font.inspect", ttf(vec![0; 64]), json!({}))
            .unwrap_err()
            .kind,
        ErrorKind::Corrupt
    );
}

#[test]
fn coverage_lists_missing_characters() {
    let ctx = ctx();
    let r = run_data(
        &ctx,
        "font.coverage",
        ttf(testfont::build()),
        json!({ "text": "ABZ fi\n😀😐" }),
    )
    .unwrap();
    assert_eq!(r["missing"], json!(["Z", "😐"]));
    assert_eq!(r["missing_codepoints"], json!(["U+005A", "U+1F610"]));
    assert_eq!(r["complete"], false);
    let r = run_data(
        &ctx,
        "font.coverage",
        ttf(testfont::build()),
        json!({ "text": "AB" }),
    )
    .unwrap();
    assert_eq!(r["complete"], true);
    assert_eq!(
        run_data(&ctx, "font.coverage", ttf(testfont::build()), json!({}))
            .unwrap_err()
            .code,
        "E-OPT-REQUIRED"
    );
    assert!(
        run_data(
            &ctx,
            "font.coverage",
            ttf(b"OTTO".to_vec()),
            json!({ "text": "A" })
        )
        .is_err()
    );
}

#[test]
fn rename_rewrites_every_record() {
    let ctx = ctx();
    let out = run_blob(
        &ctx,
        "font.rename",
        ttf(testfont::build()),
        json!({ "family": "Acme Sans", "subfamily": "Bold" }),
    )
    .unwrap();
    let r = run_data(&ctx, "font.inspect", out.clone(), json!({})).unwrap();
    assert_eq!(r["family"], "Acme Sans");
    assert_eq!(r["style"], "Bold");
    assert_eq!(r["full_name"], "Acme Sans Bold");
    assert_eq!(r["postscript_name"], "AcmeSans-Bold");
    assert_eq!(r["copyright"], "Copyright 2026 Oxibench tests");
    let s = Sfnt::parse(&out.data).unwrap();
    let names = crate::facts::parse_names(s.get(b"name").unwrap()).unwrap();
    let mac = names
        .iter()
        .find(|n| n.platform == 1 && n.name_id == 1)
        .unwrap();
    assert_eq!(mac.bytes, b"Acme Sans");
    let v = run_data(&ctx, "font.validate", out, json!({})).unwrap();
    assert_eq!(v["valid"], true, "{v}");

    // WOFF2 in, WOFF2 out; explicit names.
    let w2 = Blob::new(
        crate::woff2::encode(&ctx, &testfont::build(), 2).unwrap(),
        WOFF2,
    );
    let out = run_blob(
        &ctx,
        "font.rename",
        w2,
        json!({ "family": "X", "full_name": "X Full", "postscript_name": "X-PS" }),
    )
    .unwrap();
    assert_eq!(out.format, Some(WOFF2));
    let r = run_data(&ctx, "font.inspect", out, json!({})).unwrap();
    assert_eq!(
        (r["full_name"].as_str(), r["postscript_name"].as_str()),
        (Some("X Full"), Some("X-PS"))
    );

    let err = run_blob(
        &ctx,
        "font.rename",
        ttf(testfont::build()),
        json!({ "family": "A", "postscript_name": "Bad Name" }),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-FONT-RENAME-POSTSCRIPT");
    assert_eq!(
        run_blob(
            &ctx,
            "font.rename",
            ttf(testfont::build()),
            json!({ "family": " " })
        )
        .unwrap_err()
        .code,
        "E-FONT-RENAME-EMPTY"
    );
    assert!(
        run_blob(
            &ctx,
            "font.rename",
            ttf(vec![0, 1, 0, 0, 0, 1]),
            json!({ "family": "A" })
        )
        .is_err()
    );
}

#[test]
fn validate_finds_damage() {
    let ctx = ctx();
    let font = testfont::build();
    // Flip a byte inside the glyf table: its checksum and the file checksum break.
    let s = Sfnt::parse(&font).unwrap();
    let at = s.tables.iter().find(|t| &t.tag == b"glyf").unwrap().offset as usize + 20;
    let mut bad = font.clone();
    bad[at] ^= 0x55;
    let r = run_data(&ctx, "font.validate", ttf(bad), json!({})).unwrap();
    assert_eq!(r["valid"], false);
    let codes: Vec<&str> = r["errors"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["code"].as_str())
        .collect();
    assert!(codes.contains(&"E-FONT-CHECKSUM"), "{r}");

    // A table record pointing past the end of the file.
    let mut bad = font.clone();
    let rec = 12 + 16 * 2; // third record
    bad[rec + 8..rec + 12].copy_from_slice(&0x00FF_FFFFu32.to_be_bytes());
    let r = run_data(&ctx, "font.validate", ttf(bad), json!({})).unwrap();
    assert_eq!(r["valid"], false);
    assert!(
        r["errors"].to_string().contains("E-FONT-TABLE-BOUNDS"),
        "{r}"
    );

    // A missing required table.
    let mut tables = Sfnt::parse(&font).unwrap().owned_tables();
    tables.retain(|(t, _)| t != b"post");
    let r = run_data(
        &ctx,
        "font.validate",
        ttf(sfnt::build(sfnt::TRUETYPE, tables).unwrap()),
        json!({}),
    )
    .unwrap();
    assert!(
        r["errors"].to_string().contains("E-FONT-TABLE-MISSING"),
        "{r}"
    );

    // A corrupt WOFF is reported, garbage is an error.
    let mut woff = crate::woff::encode(&ctx, &font).unwrap();
    let n = woff.len();
    woff[n - 10] ^= 0xff;
    let r = run_data(&ctx, "font.validate", Blob::new(woff, WOFF), json!({})).unwrap();
    assert_eq!(r["valid"], false, "{r}");
    assert_eq!(
        run_data(&ctx, "font.validate", ttf(b"nope".to_vec()), json!({}))
            .unwrap_err()
            .code,
        "E-FONT-NOT-A-FONT"
    );
}

/// Two fonts in one collection, sharing nothing.
fn collection(fonts: &[Vec<u8>]) -> Vec<u8> {
    let header = 12 + 4 * fonts.len();
    let mut out = Vec::new();
    out.extend_from_slice(b"ttcf");
    out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    out.extend_from_slice(&(fonts.len() as u32).to_be_bytes());
    let mut base = header;
    let mut bodies = Vec::new();
    for f in fonts {
        out.extend_from_slice(&(base as u32).to_be_bytes());
        let mut f = f.clone();
        let n = usize::from(sfnt::u16_at(&f, 4).unwrap());
        for i in 0..n {
            let at = 12 + 16 * i + 8;
            let off = sfnt::u32_at(&f, at).unwrap() + base as u32;
            f[at..at + 4].copy_from_slice(&off.to_be_bytes());
        }
        base += f.len();
        bodies.push(f);
    }
    for b in bodies {
        out.extend_from_slice(&b);
    }
    out
}

#[test]
fn split_collections() {
    let ctx = ctx();
    let a = testfont::build();
    let b = crate::rename::rename_sfnt(&ctx, &a, "Second", None, None, None).unwrap();
    let ttc = collection(&[a.clone(), b.clone()]);
    let out = run(
        &ctx,
        "font.split",
        vec![Blob::unknown(ttc.clone()).named("pair.ttc").into()],
        json!({}),
    )
    .unwrap();
    assert_eq!(out.len(), 2);
    let first = out[0].as_blob().unwrap();
    assert_eq!(first.name.as_deref(), Some("pair-1.ttf"));
    assert_eq!(&first.data[..], &a[..]);
    assert_eq!(&out[1].as_blob().unwrap().data[..], &b[..]);

    let r = run_data(&ctx, "font.validate", Blob::unknown(ttc.clone()), json!({})).unwrap();
    assert_eq!(r["valid"], true, "{r}");
    assert_eq!(r["container"], "collection");

    let err = run(&ctx, "font.split", vec![ttf(a).into()], json!({})).unwrap_err();
    assert_eq!(err.code, "E-FONT-NOT-COLLECTION");
    let mut bad = ttc;
    bad[16..20].copy_from_slice(&0xFFFF_FF00u32.to_be_bytes());
    assert!(
        run(
            &ctx,
            "font.split",
            vec![Blob::unknown(bad).into()],
            json!({})
        )
        .is_err()
    );
}

fn probe(ctx: &Ctx, data: Vec<u8>, format: oxi_core::FormatId) -> Result<Json, OxiError> {
    let p = ctx.registry.prober_for(format).unwrap();
    let mut report = ProbeReport::new(
        Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        data.len() as u64,
    );
    p.probe(ctx, &Blob::new(data, format), &mut report)?;
    Ok(report.details["font"].clone())
}

#[test]
fn prober_reports_summary() {
    let ctx = ctx();
    let font = testfont::build();
    let r = probe(&ctx, font.clone(), TTF).unwrap();
    assert_eq!(r["family"], "Oxi Test");
    assert_eq!(r["glyph_count"], 11);
    assert_eq!(r["outline"], "truetype");
    assert_eq!(r["variable"], false);
    let w2 = crate::woff2::encode(&ctx, &font, 3).unwrap();
    let r = probe(&ctx, w2, WOFF2).unwrap();
    assert_eq!(r["container"], "woff2");
    assert_eq!(r["style"], "Regular");
    let r = probe(&ctx, collection(&[font.clone(), font]), TTF).unwrap();
    assert_eq!(r["faces"], 2);
    assert!(probe(&ctx, b"wOF2 broken".to_vec(), WOFF2).is_err());
    assert!(ctx.registry.prober_for(PNG).is_none());
}

// ---------------------------------------------------------------- Liberation

#[test]
fn liberation_round_trips_and_inspects() {
    let Some(font) = testfont::liberation("LiberationSans-Regular.ttf") else {
        eprintln!("skipping: Liberation fonts are not present");
        return;
    };
    let ctx = ctx();
    let r = run_data(&ctx, "font.inspect", ttf(font.clone()), json!({})).unwrap();
    assert_eq!(r["family"], "Liberation Sans");
    assert_eq!(r["style"], "Regular");
    assert!(r["glyph_count"].as_u64().unwrap() > 2000);
    assert!(
        r["features"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f == "kern"),
        "{}",
        r["features"]
    );
    assert!(
        r["unicode_blocks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["block"] == "Cyrillic")
    );
    let v = run_data(&ctx, "font.validate", ttf(font.clone()), json!({})).unwrap();
    assert_eq!(v["valid"], true, "{v}");

    let woff = run_blob(&ctx, "font.convert.ttf-woff", ttf(font.clone()), json!({})).unwrap();
    assert!(woff.data.len() < font.len());
    let back = run_blob(&ctx, "font.convert.woff-ttf", woff, json!({})).unwrap();
    assert_eq!(stable_tables(&back.data), stable_tables(&font));
    assert_eq!(glyphs(&back.data), glyphs(&font));

    let w2 = run_blob(
        &ctx,
        "font.convert.ttf-woff2",
        ttf(font.clone()),
        json!({ "brotli_level": 5 }),
    )
    .unwrap();
    assert!(
        w2.data.len() < font.len() / 2,
        "WOFF2 is {} of {}",
        w2.data.len(),
        font.len()
    );
    let back = run_blob(&ctx, "font.convert.woff2-ttf", w2, json!({})).unwrap();
    assert_eq!(stable_tables(&back.data), stable_tables(&font));
    assert_eq!(glyphs(&back.data), glyphs(&font));
    let v = run_data(&ctx, "font.validate", ttf(back.data.to_vec()), json!({})).unwrap();
    assert_eq!(v["valid"], true, "{v}");
}

#[test]
fn liberation_subset_and_rename() {
    let Some(font) = testfont::liberation("LiberationSerif-Italic.ttf") else {
        eprintln!("skipping: Liberation fonts are not present");
        return;
    };
    let ctx = ctx();
    let out = run_blob(
        &ctx,
        "font.subset",
        ttf(font.clone()),
        json!({ "text": "Hello, world" }),
    )
    .unwrap();
    assert!(
        out.data.len() < font.len() / 3,
        "{} vs {}",
        out.data.len(),
        font.len()
    );
    let face = ttf_parser::Face::parse(&out.data, 0).unwrap();
    let h = face.glyph_index('H').unwrap();
    assert!(face.glyph_bounding_box(h).is_some());
    assert!(face.glyph_index('Z').is_none());
    let r = run_data(&ctx, "font.inspect", out.clone(), json!({})).unwrap();
    assert_eq!(r["italic"], true);
    assert_eq!(
        r["features"],
        run_data(&ctx, "font.inspect", ttf(font.clone()), json!({})).unwrap()["features"]
    );
    let v = run_data(&ctx, "font.validate", out, json!({})).unwrap();
    assert_eq!(v["valid"], true, "{v}");

    let out = run_blob(
        &ctx,
        "font.subset",
        ttf(font.clone()),
        json!({ "preset": "latin-ext" }),
    )
    .unwrap();
    let r = run_data(&ctx, "font.coverage", out, json!({ "text": "Łódź Ærø" })).unwrap();
    assert_eq!(r["complete"], true, "{r}");

    let renamed = run_blob(
        &ctx,
        "font.rename",
        ttf(font),
        json!({ "family": "Oxi Serif" }),
    )
    .unwrap();
    let r = run_data(&ctx, "font.inspect", renamed.clone(), json!({})).unwrap();
    assert_eq!(r["family"], "Oxi Serif");
    assert_eq!(r["style"], "Italic");
    assert_eq!(r["postscript_name"], "OxiSerif-Italic");
    let v = run_data(&ctx, "font.validate", renamed, json!({})).unwrap();
    assert_eq!(v["valid"], true, "{v}");
}
