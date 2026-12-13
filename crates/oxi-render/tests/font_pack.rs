//! The font pack as bytes: what `install_font_pack` accepts and rejects, in
//! both builds. With `--features external-fonts` it also checks that nothing
//! renders text before the pack is installed, and everything does after.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, missing_docs)]

use oxi_core::ir::FontSpec;
use oxi_core::{Ctx, Registry};
use oxi_render::fonts;
use std::io::Write;
use std::sync::Arc;

/// The pack `build.rs` wrote for this build.
const PACK: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/fonts.pack.br"));

fn brotli(plain: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut w = brotli::CompressorWriter::new(&mut out, 4096, 5, 22);
        w.write_all(plain).unwrap();
    }
    out
}

/// A pack in `build.rs`'s layout over arbitrary face bytes.
fn pack_of(faces: &[&[u8]]) -> Vec<u8> {
    let mut plain = Vec::new();
    plain.extend_from_slice(&(faces.len() as u32).to_le_bytes());
    for f in faces {
        plain.extend_from_slice(&(f.len() as u32).to_le_bytes());
    }
    for f in faces {
        plain.extend_from_slice(f);
    }
    brotli(&plain)
}

fn ttf(name: &str) -> Vec<u8> {
    std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("assets/fonts")
            .join(name),
    )
    .unwrap()
}

fn corrupt(blob: &[u8]) {
    let e = fonts::verify_font_pack(blob).unwrap_err();
    assert_eq!(e.code, fonts::E_FONTS_CORRUPT, "{e:?}");
    // With `external-fonts`, installing is process-wide state: a pack installed
    // by a test running in parallel makes later installs no-ops, so that build
    // checks `install_font_pack` in `fonts_are_missing_until_installed` only.
    #[cfg(not(feature = "external-fonts"))]
    {
        let e = fonts::install_font_pack(blob).unwrap_err();
        assert_eq!(e.code, fonts::E_FONTS_CORRUPT, "{e:?}");
    }
}

#[test]
fn the_built_pack_verifies() {
    fonts::verify_font_pack(PACK).unwrap();
}

#[test]
fn garbage_and_empty_packs_are_errors() {
    corrupt(&[]);
    corrupt(b"not brotli at all, just text");
    corrupt(&[0xff; 4096]);
    corrupt(&brotli(&[]));
}

#[test]
fn truncated_packs_are_errors() {
    for cut in [1, 2, 100, PACK.len() / 2, PACK.len() - 1] {
        corrupt(&PACK[..cut]);
    }
}

#[test]
fn packs_with_a_wrong_layout_are_errors() {
    let font = ttf("Carlito-Regular.ttf");
    // Wrong face count.
    corrupt(&pack_of(&[&font]));
    // Right count, but the faces are not fonts.
    let junk = vec![0u8; 64];
    let faces: Vec<&[u8]> = (0..20).map(|_| junk.as_slice()).collect();
    corrupt(&pack_of(&faces));
    // A length that runs past the end.
    let mut plain = 20u32.to_le_bytes().to_vec();
    plain.extend_from_slice(&u32::MAX.to_le_bytes());
    corrupt(&brotli(&plain));
    // Trailing bytes after the last face.
    let faces: Vec<&[u8]> = (0..20).map(|_| font.as_slice()).collect();
    fonts::verify_font_pack(&pack_of(&faces)).unwrap();
    let mut plain = 20u32.to_le_bytes().to_vec();
    for _ in 0..20 {
        plain.extend_from_slice(&(font.len() as u32).to_le_bytes());
    }
    for _ in 0..20 {
        plain.extend_from_slice(&font);
    }
    plain.extend_from_slice(b"extra");
    corrupt(&brotli(&plain));
}

/// One test, because the installed pack is process-wide state.
#[cfg(feature = "external-fonts")]
#[test]
fn fonts_are_missing_until_installed() {
    let ctx = Ctx::new(Arc::new(Registry::new()));
    let spec = FontSpec {
        family: "Calibri".into(),
        ..FontSpec::default()
    };
    assert!(!fonts::fonts_installed());
    assert!(!fonts::take_fonts_missing());
    assert!(fonts::bundled().is_empty());
    assert!(fonts::take_fonts_missing(), "asking must set the flag");
    assert!(!fonts::take_fonts_missing(), "taking clears it");
    let e = fonts::resolve_in(&ctx, &spec).unwrap_err();
    assert_eq!(e.code, fonts::E_FONTS_MISSING);
    assert!(fonts::FontDb::bundled().faces().is_empty());

    // A bad pack leaves the fonts missing; a good one installs them.
    for bad in [
        &PACK[..PACK.len() / 3],
        &PACK[..PACK.len() - 1],
        b"junk".as_slice(),
    ] {
        let e = fonts::install_font_pack(bad).unwrap_err();
        assert_eq!(e.code, fonts::E_FONTS_CORRUPT, "{e:?}");
        assert!(!fonts::fonts_installed());
    }
    fonts::install_font_pack(PACK).unwrap();
    assert!(fonts::fonts_installed());
    let _ = fonts::take_fonts_missing();
    assert_eq!(fonts::bundled().len(), 20);
    assert_eq!(fonts::FontDb::bundled().faces().len(), 20);
    let r = fonts::resolve_in(&ctx, &spec).unwrap();
    assert_eq!(r.face.family, "Carlito");
    assert!(!fonts::take_fonts_missing());
    // Installing again keeps the first pack.
    fonts::install_font_pack(PACK).unwrap();
    assert_eq!(fonts::bundled().len(), 20);
}

#[cfg(not(feature = "external-fonts"))]
#[test]
fn compiled_in_fonts_are_always_installed() {
    let ctx = Ctx::new(Arc::new(Registry::new()));
    assert!(fonts::fonts_installed());
    assert_eq!(fonts::bundled().len(), 20);
    assert!(!fonts::take_fonts_missing());
    let r = fonts::resolve_in(&ctx, &FontSpec::default()).unwrap();
    assert!(r.face.bundled);
    // Installing is only a check here.
    fonts::install_font_pack(PACK).unwrap();
    assert_eq!(
        fonts::install_font_pack(b"x").unwrap_err().code,
        fonts::E_FONTS_CORRUPT
    );
}
