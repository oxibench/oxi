//! Packs all bundled TTF fonts into a single solid Brotli-11 stream
//! (`$OUT_DIR/fonts.pack.br`) with a simple length-prefixed header so all
//! weights of a family share dictionary context. `src/fonts.rs` inflates the
//! bundle lazily on first use. The `.ttf` files stay unmodified in `assets/fonts/`.
//! With the `external-fonts` feature the pack is still written here but not
//! compiled in: the WebAssembly build script copies it from `OUT_DIR` to
//! `dist/fonts/` and the host installs it with `fonts::install_font_pack`.

use std::io::Write;
use std::path::PathBuf;

/// Exact order matching `FACES` in `src/fonts.rs`.
const FILES: &[&str] = &[
    "LiberationSans-Regular.ttf",
    "LiberationSans-Bold.ttf",
    "LiberationSans-Italic.ttf",
    "LiberationSans-BoldItalic.ttf",
    "LiberationSerif-Regular.ttf",
    "LiberationSerif-Bold.ttf",
    "LiberationSerif-Italic.ttf",
    "LiberationSerif-BoldItalic.ttf",
    "LiberationMono-Regular.ttf",
    "LiberationMono-Bold.ttf",
    "LiberationMono-Italic.ttf",
    "LiberationMono-BoldItalic.ttf",
    "Carlito-Regular.ttf",
    "Carlito-Bold.ttf",
    "Carlito-Italic.ttf",
    "Carlito-BoldItalic.ttf",
    "Caladea-Regular.ttf",
    "Caladea-Bold.ttf",
    "Caladea-Italic.ttf",
    "Caladea-BoldItalic.ttf",
];

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let src = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?).join("assets/fonts");
    let out = PathBuf::from(std::env::var("OUT_DIR")?);
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=assets/fonts");

    let mut raws = Vec::with_capacity(FILES.len());
    let mut total = 4 + FILES.len() * 4;
    for name in FILES {
        let bytes = std::fs::read(src.join(name))?;
        total += bytes.len();
        raws.push(bytes);
    }

    let mut plain = Vec::with_capacity(total);
    plain.extend_from_slice(&(FILES.len() as u32).to_le_bytes());
    for bytes in &raws {
        plain.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    }
    for bytes in &raws {
        plain.extend_from_slice(bytes);
    }

    let mut compressed = Vec::new();
    {
        // Release/CLI/WASM builds use quality 11 (2.21 MiB solid pack across all 20 faces).
        // Unoptimized debug builds use quality 5 so `cargo test` stays instant.
        let opt_level = std::env::var("OPT_LEVEL").unwrap_or_default();
        let quality = if opt_level == "0" { 5 } else { 11 };
        let mut writer = brotli::CompressorWriter::new(&mut compressed, 64 * 1024, quality, 22);
        writer.write_all(&plain)?;
        writer.flush()?;
    }
    std::fs::write(out.join("fonts.pack.br"), &compressed)?;
    Ok(())
}
