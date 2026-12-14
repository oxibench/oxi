//! Emoji reach the PDF through a system colour emoji font.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{Block, Doc, Inline, ParaStyle, TextStyle};
use oxi_core::{Ctx, Event, Options, Registry, Reporter, Value};
use oxi_render::fonts::SYSTEM_FONTS_MARKER;
use oxi_render::fonts::fallback::W_MISSING_GLYPHS;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Collect(Mutex<Vec<(String, String)>>);

impl Reporter for Collect {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, message, .. } = event {
            self.0.lock().unwrap().push((code, message));
        }
    }
}

fn ctx(font_dirs: Vec<PathBuf>) -> (Ctx, Arc<Collect>) {
    let mut reg = Registry::new();
    oxi_typst_bridge::register(&mut reg);
    let mut ctx = Ctx::new(Arc::new(reg));
    let c = Arc::new(Collect::default());
    ctx.reporter = c.clone();
    ctx.now_epoch = 1_700_000_000;
    ctx.deterministic = true;
    ctx.font_dirs = font_dirs;
    (ctx, c)
}

fn system() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from(SYSTEM_FONTS_MARKER)];
    v.extend(oxi_io::system_fonts::system_font_dirs());
    v
}

fn doc(text: &str) -> Doc {
    Doc {
        blocks: vec![Block::Para {
            style: ParaStyle::default(),
            inlines: vec![Inline::Text {
                text: text.into(),
                style: TextStyle::default(),
            }],
        }],
        ..Doc::default()
    }
}

fn pdf(ctx: &Ctx, d: &Doc) -> Vec<u8> {
    let tool = ctx.registry.get("office.encode.pdf").unwrap();
    tool.run(ctx, vec![Value::from(d.clone())], &Options::empty())
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .into_blob()
        .unwrap()
        .data
        .to_vec()
}

/// Every font name in the PDF: `/BaseFont`, `/FontName` and, for Type3
/// fonts (how colour bitmap glyphs are written), `/Name`. Lowercase.
fn font_names(pdf: &[u8]) -> String {
    let d = lopdf::Document::load_mem(pdf).unwrap();
    let mut names = Vec::new();
    for dict in d.objects.values().filter_map(|o| o.as_dict().ok()) {
        for key in [&b"BaseFont"[..], b"FontName", b"Name"] {
            if let Ok(n) = dict.get(key).and_then(|v| v.as_name()) {
                names.push(String::from_utf8_lossy(n).to_lowercase());
            }
        }
    }
    names.join(" ")
}

fn warnings(w: &Collect, code: &str) -> Vec<String> {
    w.0.lock()
        .unwrap()
        .iter()
        .filter(|(c, _)| c == code)
        .map(|(_, m)| m.clone())
        .collect()
}

const APPLE_EMOJI: &str = "/System/Library/Fonts/Apple Color Emoji.ttc";

/// macOS with Apple Color Emoji: the emoji are drawn with it, nothing is
/// reported missing, and the output is the same on a second run.
#[test]
fn macos_emoji_embed_a_color_emoji_font() {
    if !cfg!(target_os = "macos") || !std::path::Path::new(APPLE_EMOJI).is_file() {
        eprintln!("skipped: no Apple Color Emoji");
        return;
    }
    let (c, w) = ctx(system());
    let d = doc("Hi 😀 ✅");
    let out = pdf(&c, &d);
    let names = font_names(&out);
    assert!(names.contains("emoji"), "no emoji font in {names}");
    assert!(warnings(&w, W_MISSING_GLYPHS).is_empty());
    let (c2, _) = ctx(system());
    assert_eq!(out, pdf(&c2, &d), "output is not deterministic");
}

/// A document without emoji never embeds an emoji font, even with system
/// fonts available.
#[test]
fn no_emoji_no_emoji_font() {
    let (c, w) = ctx(system());
    let out = pdf(&c, &doc("Plain Latin text, digits 1234 and “quotes”."));
    let names = font_names(&out);
    assert!(!names.contains("emoji"), "emoji font embedded: {names}");
    assert!(warnings(&w, W_MISSING_GLYPHS).is_empty());
}

/// Without system fonts, emoji are reported once per document and the PDF
/// is still written.
#[test]
fn emoji_without_fonts_warn_once() {
    let (c, w) = ctx(Vec::new());
    let d = Doc {
        blocks: ["😀 one", "✅ two 😀", "🎉 three"]
            .iter()
            .flat_map(|t| doc(t).blocks)
            .collect(),
        ..Doc::default()
    };
    let out = pdf(&c, &d);
    assert!(out.starts_with(b"%PDF"));
    let msgs = warnings(&w, W_MISSING_GLYPHS);
    assert_eq!(msgs.len(), 1, "{msgs:?}");
    assert!(msgs[0].contains("Emoji"), "{msgs:?}");
}

/// Hostile emoji font files in a system directory are skipped: no panic,
/// the PDF is written and the emoji are reported missing.
#[test]
fn broken_emoji_font_files_are_skipped() {
    let dir = std::env::temp_dir().join(format!("oxi-typst-emoji-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("noto")).unwrap();
    // A collection header that claims more faces than the file holds.
    std::fs::write(
        dir.join("Apple Color Emoji.ttc"),
        b"ttcf\0\x01\0\0\x7f\xff\xff\xff",
    )
    .unwrap();
    std::fs::write(dir.join("NotoColorEmoji.ttf"), b"<!DOCTYPE html>").unwrap();
    std::fs::write(dir.join("noto/NotoColorEmoji.ttf"), [0u8; 0]).unwrap();
    let (c, w) = ctx(vec![PathBuf::from(SYSTEM_FONTS_MARKER), dir.clone()]);
    let out = pdf(&c, &doc("Hi 😀"));
    assert!(out.starts_with(b"%PDF"));
    assert!(!font_names(&out).contains("emoji"));
    assert_eq!(warnings(&w, W_MISSING_GLYPHS).len(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}
