//! A minimal, valid TrueType font built in code for tests.
//!
//! Glyphs: 0 .notdef, 1 A, 2 B, 3 f, 4 i, 5 fi (ligature of f+i in GSUB `liga`),
//! 6 Aacute (composite of A and acute), 7 acute (unmapped), 8 space (empty),
//! 9 C, 10 a smiley at U+1F600 (needs cmap format 12).

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use crate::facts::NameRecord;
use crate::glyf::{self, Simple};
use crate::rename::build_names;
use crate::sfnt;
use crate::subset::build_cmap;
use std::collections::BTreeMap;

pub(crate) const NUM_GLYPHS: u16 = 11;

fn simple(points: &[(i32, i32)], ends: &[u16]) -> Vec<u8> {
    let pts: Vec<(i32, i32, bool)> = points.iter().map(|(x, y)| (*x, *y, true)).collect();
    let b = glyf::bbox_of(&pts);
    let g = Simple {
        end_pts: ends.to_vec(),
        instructions: vec![],
        points: pts,
        overlap: false,
        bbox: [b[0] as i16, b[1] as i16, b[2] as i16, b[3] as i16],
    };
    let mut out = Vec::new();
    glyf::encode_simple(&g, &mut out).unwrap();
    out
}

fn composite() -> Vec<u8> {
    let mut g = Vec::new();
    g.extend_from_slice(&(-1i16).to_be_bytes());
    for v in [0i16, 0, 600, 900] {
        g.extend_from_slice(&v.to_be_bytes());
    }
    // A at (0,0), words; more components follow. 0x0002 = ARGS_ARE_XY_VALUES.
    g.extend_from_slice(
        &(glyf::ARG_1_AND_2_ARE_WORDS | glyf::MORE_COMPONENTS | 0x0002).to_be_bytes(),
    );
    g.extend_from_slice(&1u16.to_be_bytes());
    g.extend_from_slice(&[0, 0, 0, 0]);
    // acute at (100, 50), bytes.
    g.extend_from_slice(&0x0002u16.to_be_bytes());
    g.extend_from_slice(&7u16.to_be_bytes());
    g.extend_from_slice(&[100, 50]);
    g
}

fn gsub() -> Vec<u8> {
    let mut t = Vec::new();
    let w = |t: &mut Vec<u8>, v: u16| t.extend_from_slice(&v.to_be_bytes());
    // Header: version 1.0, ScriptList at 10, FeatureList at 30, LookupList at 44.
    for v in [1, 0, 10, 30, 44] {
        w(&mut t, v);
    }
    // ScriptList.
    w(&mut t, 1);
    t.extend_from_slice(b"DFLT");
    w(&mut t, 8);
    for v in [4, 0, 0, 0xFFFF, 1, 0] {
        w(&mut t, v);
    }
    assert_eq!(t.len(), 30);
    // FeatureList.
    w(&mut t, 1);
    t.extend_from_slice(b"liga");
    w(&mut t, 8);
    for v in [0, 1, 0] {
        w(&mut t, v);
    }
    assert_eq!(t.len(), 44);
    // LookupList -> Lookup (type 4) -> LigatureSubst.
    for v in [1, 4, 4, 0, 1, 8] {
        w(&mut t, v);
    }
    for v in [1, 8, 1, 14] {
        w(&mut t, v); // format, coverage, set count, set offset
    }
    for v in [1, 1, 3] {
        w(&mut t, v); // coverage format 1: glyph 3 (f)
    }
    for v in [1, 4, 5, 2, 4] {
        w(&mut t, v); // set: 1 ligature at +4: fi = f + i
    }
    t
}

/// Build the test font. `fs_type` goes into OS/2.
pub(crate) fn build_with(fs_type: u16) -> Vec<u8> {
    let glyphs: Vec<Vec<u8>> = vec![
        simple(&[(50, 0), (50, 700), (450, 700), (450, 0)], &[3]),
        simple(&[(0, 0), (300, 700), (600, 0)], &[2]),
        simple(&[(80, 0), (80, 700), (400, 650), (420, 350), (80, 0)], &[4]),
        simple(&[(100, 0), (100, 600), (300, 750), (350, 400)], &[3]),
        simple(&[(120, 0), (120, 500), (180, 500), (180, 0)], &[3]),
        simple(
            &[(100, 0), (100, 600), (300, 750), (500, 0), (500, 500)],
            &[4],
        ),
        composite(),
        simple(&[(0, 0), (200, 200), (250, 150)], &[2]),
        Vec::new(),
        simple(
            &[(500, 0), (60, 350), (500, 700), (-1000, 2000), (3000, -200)],
            &[4],
        ),
        simple(
            &[
                (0, 0),
                (0, 800),
                (800, 800),
                (800, 0),
                (200, 200),
                (600, 600),
            ],
            &[3, 5],
        ),
    ];
    assert_eq!(glyphs.len(), usize::from(NUM_GLYPHS));
    let mut glyf_t = Vec::new();
    let mut loca = Vec::new();
    for g in &glyphs {
        loca.extend_from_slice(&((glyf_t.len() / 2) as u16).to_be_bytes());
        glyf_t.extend_from_slice(g);
        if glyf_t.len() % 2 == 1 {
            glyf_t.push(0);
        }
    }
    loca.extend_from_slice(&((glyf_t.len() / 2) as u16).to_be_bytes());

    let mut head = vec![0u8; 54];
    head[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    head[4..8].copy_from_slice(&0x0001_8000u32.to_be_bytes()); // revision 1.5
    head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes());
    head[18..20].copy_from_slice(&1000u16.to_be_bytes());
    head[36..38].copy_from_slice(&(-1000i16).to_be_bytes());
    head[38..40].copy_from_slice(&(-200i16).to_be_bytes());
    head[40..42].copy_from_slice(&3000i16.to_be_bytes());
    head[42..44].copy_from_slice(&2000i16.to_be_bytes());
    head[46..48].copy_from_slice(&8u16.to_be_bytes());
    head[48..50].copy_from_slice(&2i16.to_be_bytes());
    // indexToLocFormat 0 (short), glyphDataFormat 0.

    let mut hhea = vec![0u8; 36];
    hhea[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    hhea[4..6].copy_from_slice(&800i16.to_be_bytes());
    hhea[6..8].copy_from_slice(&(-200i16).to_be_bytes());
    hhea[10..12].copy_from_slice(&900u16.to_be_bytes());
    hhea[18..20].copy_from_slice(&1i16.to_be_bytes());
    hhea[34..36].copy_from_slice(&NUM_GLYPHS.to_be_bytes());

    let mut maxp = vec![0u8; 32];
    maxp[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    maxp[4..6].copy_from_slice(&NUM_GLYPHS.to_be_bytes());
    maxp[6..8].copy_from_slice(&6u16.to_be_bytes());
    maxp[8..10].copy_from_slice(&2u16.to_be_bytes());
    maxp[10..12].copy_from_slice(&8u16.to_be_bytes());
    maxp[12..14].copy_from_slice(&2u16.to_be_bytes());
    maxp[14..16].copy_from_slice(&2u16.to_be_bytes());
    maxp[28..30].copy_from_slice(&2u16.to_be_bytes());
    maxp[30..32].copy_from_slice(&1u16.to_be_bytes());

    let mut hmtx = Vec::new();
    for g in &glyphs {
        let lsb = if g.is_empty() {
            0
        } else {
            sfnt::i16_at(g, 2).unwrap()
        };
        hmtx.extend_from_slice(&600u16.to_be_bytes());
        hmtx.extend_from_slice(&lsb.to_be_bytes());
    }

    let mut os2 = vec![0u8; 96];
    os2[0..2].copy_from_slice(&4u16.to_be_bytes());
    os2[2..4].copy_from_slice(&600i16.to_be_bytes());
    os2[4..6].copy_from_slice(&400u16.to_be_bytes());
    os2[6..8].copy_from_slice(&5u16.to_be_bytes());
    os2[8..10].copy_from_slice(&fs_type.to_be_bytes());
    os2[62..64].copy_from_slice(&0x0040u16.to_be_bytes());
    os2[64..66].copy_from_slice(&0x20u16.to_be_bytes());
    os2[66..68].copy_from_slice(&0xFFFFu16.to_be_bytes());
    os2[68..70].copy_from_slice(&800i16.to_be_bytes());
    os2[70..72].copy_from_slice(&(-200i16).to_be_bytes());
    os2[74..76].copy_from_slice(&1000u16.to_be_bytes());
    os2[76..78].copy_from_slice(&200u16.to_be_bytes());

    let win = |id: u16, s: &str| NameRecord {
        platform: 3,
        encoding: 1,
        language: 0x0409,
        name_id: id,
        bytes: s.encode_utf16().flat_map(u16::to_be_bytes).collect(),
    };
    let names = build_names(vec![
        win(0, "Copyright 2026 Oxibench tests"),
        win(1, "Oxi Test"),
        win(2, "Regular"),
        win(4, "Oxi Test"),
        win(5, "Version 1.500"),
        win(6, "OxiTest-Regular"),
        win(13, "SIL Open Font License 1.1"),
        NameRecord {
            platform: 1,
            encoding: 0,
            language: 0,
            name_id: 1,
            bytes: b"Oxi Test".to_vec(),
        },
    ])
    .unwrap();

    let mut post = vec![0u8; 32];
    post[0..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());

    let mut map = BTreeMap::new();
    for (cp, g) in [
        (0x20, 8),
        (0x41, 1),
        (0x42, 2),
        (0x43, 9),
        (0x66, 3),
        (0x69, 4),
        (0xC1, 6),
        (0x1F600, 10),
    ] {
        map.insert(cp, g);
    }
    let cmap = build_cmap(&map).unwrap();

    sfnt::build(
        sfnt::TRUETYPE,
        vec![
            (*b"head", head),
            (*b"hhea", hhea),
            (*b"maxp", maxp),
            (*b"hmtx", hmtx),
            (*b"OS/2", os2),
            (*b"name", names),
            (*b"post", post),
            (*b"cmap", cmap),
            (*b"glyf", glyf_t),
            (*b"loca", loca),
            (*b"GSUB", gsub()),
        ],
    )
    .unwrap()
}

/// The test font with installable embedding.
pub(crate) fn build() -> Vec<u8> {
    build_with(0)
}

/// A Liberation font from oxi-render's assets, if another crate has put it there.
pub(crate) fn liberation(name: &str) -> Option<Vec<u8>> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../oxi-render/assets/fonts")
        .join(name);
    std::fs::read(path).ok()
}

/// Characters of the CFF test font, in glyph order after .notdef.
pub(crate) const CFF_CHARS: &str = "HeloABCDEF";

fn cff_index(items: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(items.len() as u16).to_be_bytes());
    if items.is_empty() {
        return out;
    }
    out.push(4);
    let mut off = 1u32;
    out.extend_from_slice(&off.to_be_bytes());
    for it in items {
        off += it.len() as u32;
        out.extend_from_slice(&off.to_be_bytes());
    }
    for it in items {
        out.extend_from_slice(it);
    }
    out
}

fn cff_int(v: i32, out: &mut Vec<u8>) {
    out.push(29);
    out.extend_from_slice(&v.to_be_bytes());
}

fn cs_num(v: i16, out: &mut Vec<u8>) {
    out.push(28);
    out.extend_from_slice(&v.to_be_bytes());
}

/// A box outline whose size depends on `i`, so glyphs can be told apart.
fn cff_box(i: i16) -> Vec<u8> {
    let mut c = Vec::new();
    cs_num(50 + i, &mut c);
    cs_num(10 * i, &mut c);
    c.push(21); // rmoveto
    cs_num(100 + 10 * i, &mut c);
    cs_num(0, &mut c);
    c.push(5); // rlineto
    cs_num(0, &mut c);
    cs_num(300 + 20 * i, &mut c);
    c.push(5);
    cs_num(-(100 + 10 * i), &mut c);
    cs_num(0, &mut c);
    c.push(5);
    c.push(14); // endchar
    c
}

/// A bare CFF (version 1) table with `n` box glyphs.
pub(crate) fn cff_table(n: u16) -> Vec<u8> {
    let header = vec![1, 0, 4, 4];
    let name = cff_index(&[b"OxiCFF-Regular".to_vec()]);
    let strings = cff_index(&[]);
    let gsubrs = cff_index(&[]);
    let mut charset = vec![0u8];
    for sid in 1..n {
        charset.extend_from_slice(&sid.to_be_bytes());
    }
    let glyphs: Vec<Vec<u8>> = (0..n).map(|i| cff_box(i as i16)).collect();
    let charstrings = cff_index(&glyphs);
    let private = vec![139, 20]; // defaultWidthX 0
    // The Top DICT has a fixed size (5-byte integers): 6 + 6 + 11 = 23 bytes.
    let top_index_len = 2 + 1 + 8 + 23;
    let charset_off =
        (header.len() + name.len() + top_index_len + strings.len() + gsubrs.len()) as i32;
    let cs_off = charset_off + charset.len() as i32;
    let priv_off = cs_off + charstrings.len() as i32;
    let mut top = Vec::new();
    cff_int(charset_off, &mut top);
    top.push(15);
    cff_int(cs_off, &mut top);
    top.push(17);
    cff_int(private.len() as i32, &mut top);
    cff_int(priv_off, &mut top);
    top.push(18);
    assert_eq!(top.len(), 23);
    let top = cff_index(&[top]);
    assert_eq!(top.len(), top_index_len);
    [
        header,
        name,
        top,
        strings,
        gsubrs,
        charset,
        charstrings,
        private,
    ]
    .concat()
}

/// An OpenType font with CFF outlines: .notdef plus one box per `CFF_CHARS`.
/// It keeps the TrueType test font's (now stale) GSUB, which subsetting drops.
pub(crate) fn build_cff() -> Vec<u8> {
    let n = CFF_CHARS.chars().count() as u16 + 1;
    let base = build();
    let s = sfnt::Sfnt::parse(&base).unwrap();
    let mut tables: Vec<(sfnt::Tag, Vec<u8>)> = s
        .owned_tables()
        .into_iter()
        .filter(|(t, _)| !matches!(t, b"glyf" | b"loca" | b"cmap" | b"maxp" | b"hmtx" | b"hhea"))
        .collect();
    let mut maxp = Vec::new();
    maxp.extend_from_slice(&0x0000_5000u32.to_be_bytes());
    maxp.extend_from_slice(&n.to_be_bytes());
    let mut hmtx = Vec::new();
    for i in 0..n {
        hmtx.extend_from_slice(&(500 + i).to_be_bytes());
        hmtx.extend_from_slice(&(50 + i as i16).to_be_bytes());
    }
    let mut hhea = s.get(b"hhea").unwrap().to_vec();
    hhea[34..36].copy_from_slice(&n.to_be_bytes());
    let map: BTreeMap<u32, u16> = CFF_CHARS
        .chars()
        .enumerate()
        .map(|(i, c)| (u32::from(c), i as u16 + 1))
        .collect();
    tables.extend([
        (*b"maxp", maxp),
        (*b"hmtx", hmtx),
        (*b"hhea", hhea),
        (*b"cmap", build_cmap(&map).unwrap()),
        (*b"CFF ", cff_table(n)),
    ]);
    sfnt::build(sfnt::OTTO, tables).unwrap()
}
