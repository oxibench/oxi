//! Compresses the bundled fonts into `$OUT_DIR/<name>.ttf.z` (zlib) so the
//! binary embeds about half the bytes. `src/fonts.rs` inflates them on first use.
//! The `.ttf` files stay unmodified in `assets/fonts/`.

use std::path::PathBuf;

/// miniz_oxide's strongest level (`UBER_COMPRESSION`).
const LEVEL: u8 = 10;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let src = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?).join("assets/fonts");
    let out = PathBuf::from(std::env::var("OUT_DIR")?);
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=assets/fonts");

    let mut names: Vec<_> = std::fs::read_dir(&src)?
        .filter_map(|e| e.ok())
        .map(|e| e.file_name())
        .filter(|n| n.to_string_lossy().ends_with(".ttf"))
        .collect();
    names.sort();
    for name in names {
        let raw = std::fs::read(src.join(&name))?;
        let packed = miniz_oxide::deflate::compress_to_vec_zlib(&raw, LEVEL);
        let mut dest = name.clone();
        dest.push(".z");
        std::fs::write(out.join(dest), packed)?;
    }
    Ok(())
}
