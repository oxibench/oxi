//! `ml.ocr` with the real ocrs weights on clean rendered text, which must come
//! back exactly. Skips (passes with a note) when this build has no `ml.ocr`,
//! when the `ocrs-en` weights are not installed (`oxi models download
//! ocrs-en --accept-licence`), or when SVG rendering is not in the build.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi::io::TempDir;
use serde_json::Value as Json;
use std::process::Command;

const OXI: &str = env!("CARGO_BIN_EXE_oxi");

fn oxi(args: &[&str]) -> std::process::Output {
    Command::new(OXI).args(args).output().unwrap()
}

fn skip(why: &str) {
    eprintln!("skipped: {why}");
}

fn svg(w: u32, h: u32, bg: Option<&str>, ink: &str, size: u32, lines: &[&str]) -> String {
    let rect = bg
        .map(|c| format!(r#"<rect width="100%" height="100%" fill="{c}"/>"#))
        .unwrap_or_default();
    let mut text = String::new();
    for (i, line) in lines.iter().enumerate() {
        let y = size * 3 / 2 + i as u32 * size * 3 / 2;
        text.push_str(&format!(
            r#"<text x="20" y="{y}" font-family="Liberation Sans" font-size="{size}" fill="{ink}">{line}</text>"#
        ));
    }
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}">{rect}{text}</svg>"#
    )
}

#[test]
fn real_ocrs_weights_read_clean_text_exactly() {
    if !oxi(&["help", "ml.ocr"]).status.success() {
        return skip("this build has no ml.ocr (build with --features ml)");
    }
    if !oxi(&["models", "verify", "ocrs-en"]).status.success() {
        return skip("the ocrs-en weights are not installed");
    }
    let dir = TempDir::new(None).unwrap();
    let lines = ["Hello Oxibench", "Local OCR in pure Rust 2026"];
    let cases = [
        // The reported failures: phantom letters, `Helo` on large text.
        (
            "large",
            2048,
            512,
            svg(2048, 512, Some("white"), "black", 128, &lines),
        ),
        (
            "medium",
            900,
            260,
            svg(900, 260, Some("white"), "black", 48, &lines),
        ),
        // Transparent background: used to read as nothing at all.
        (
            "transparent",
            900,
            260,
            svg(900, 260, None, "black", 48, &lines),
        ),
        (
            "inverse",
            900,
            260,
            svg(900, 260, Some("#1a1a1a"), "#f0f0f0", 48, &lines),
        ),
    ];
    for (name, width, height, body) in cases {
        let src = dir.path().join(format!("{name}.svg"));
        let png = dir.path().join(format!("{name}.png"));
        std::fs::write(&src, body).unwrap();
        let rendered = oxi(&["-y", src.to_str().unwrap(), png.to_str().unwrap()]);
        if !rendered.status.success() {
            return skip("this build cannot render SVG to PNG");
        }
        let out = oxi(&["-X", "ml", "ocr", png.to_str().unwrap()]);
        assert!(
            out.status.success(),
            "{name}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let data: Json = serde_json::from_slice(&out.stdout).unwrap();
        let text = data["text"].as_str().unwrap();
        let words: Vec<&str> = text.split_whitespace().collect();
        assert_eq!(words.join(" "), lines.join(" "), "{name}: {data}");
        for w in data["words"].as_array().unwrap() {
            let (x, y) = (w["x"].as_f64().unwrap(), w["y"].as_f64().unwrap());
            let (bw, bh) = (w["w"].as_f64().unwrap(), w["h"].as_f64().unwrap());
            // Boxes are clamped to the image and never empty.
            assert!(x >= 0.0 && y >= 0.0 && bw > 0.0 && bh > 0.0, "{name}: {w}");
            assert!(x + bw <= f64::from(width), "{name}: {w}");
            assert!(y + bh <= f64::from(height), "{name}: {w}");
        }
    }
}
