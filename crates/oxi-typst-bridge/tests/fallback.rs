//! System font fallback in `office.encode.pdf`: Latin documents are
//! byte-identical with or without system fonts (and never scan them), other
//! scripts embed a system font that covers them, and broken font files are
//! skipped with a warning.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{Block, Doc, Inline, ParaStyle, TextStyle};
use oxi_core::{Ctx, Event, Options, Registry, Reporter, Value};
use oxi_render::fonts::fallback::{self, SystemFonts};
use oxi_render::fonts::{SYSTEM_FONTS_MARKER, fallback_for_chars};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Default)]
struct Collect(Mutex<Vec<(String, String)>>);

impl Reporter for Collect {
    fn emit(&self, event: Event) {
        if let Event::Warning { code, message, .. } = event {
            self.0.lock().unwrap().push((code, message));
        }
    }
}

impl Collect {
    fn with_code(&self, code: &str) -> Vec<String> {
        let v = self.0.lock().unwrap();
        v.iter()
            .filter(|(c, _)| c == code)
            .map(|(_, m)| m.clone())
            .collect()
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

fn with_system(dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from(SYSTEM_FONTS_MARKER)];
    v.extend(dirs.iter().cloned());
    v
}

fn temp_dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("oxi-typst-fb-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn doc(paras: &[&str]) -> Doc {
    Doc {
        blocks: paras
            .iter()
            .map(|s| Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::Text {
                    text: (*s).into(),
                    style: TextStyle::default(),
                }],
            })
            .collect(),
        ..Doc::default()
    }
}

fn pdf(ctx: &Ctx, d: &Doc) -> Vec<u8> {
    let tool = ctx.registry.get("office.encode.pdf").unwrap();
    let out = tool
        .run(ctx, vec![Value::from(d.clone())], &Options::empty())
        .unwrap();
    out.into_iter()
        .next()
        .unwrap()
        .into_blob()
        .unwrap()
        .data
        .to_vec()
}

fn base_fonts(pdf: &[u8]) -> String {
    let d = lopdf::Document::load_mem(pdf).unwrap();
    let names: Vec<String> = d
        .objects
        .values()
        .filter_map(|o| o.as_dict().ok())
        .filter_map(|dict| {
            let n = dict.get(b"BaseFont").ok()?.as_name().ok()?;
            Some(String::from_utf8_lossy(n).to_lowercase())
        })
        .collect();
    names.join(" ")
}

#[test]
fn latin_pdf_is_identical_with_system_fonts() {
    let unique = temp_dir("latin");
    let mut sys = vec![unique.clone()];
    sys.extend(oxi_io::system_fonts::system_font_dirs());
    let d = doc(&[
        "A Latin paragraph with “quotes”, dashes — and digits 1234.",
        "Ελληνικά και Кириллица are covered by the bundled fonts too.",
    ]);
    let (plain, plain_w) = ctx(Vec::new());
    let (with, with_w) = ctx(with_system(&sys));
    assert_eq!(pdf(&plain, &d), pdf(&with, &d));
    assert_eq!(*plain_w.0.lock().unwrap(), *with_w.0.lock().unwrap());
    assert!(
        !SystemFonts::get(&sys).unwrap().is_indexed(),
        "a Latin document scanned the system fonts"
    );
    let _ = std::fs::remove_dir_all(&unique);
}

#[test]
fn missing_scripts_warn_without_system_fonts() {
    let (c, w) = ctx(Vec::new());
    pdf(&c, &doc(&["مرحبا بالعالم", "你好世界", "สวัสดี", "مرحبا"]));
    let msgs = w.with_code(fallback::W_MISSING_GLYPHS);
    assert_eq!(msgs.len(), 3, "{msgs:?}");
    assert!(msgs[0].starts_with("Arabic text has no font"), "{msgs:?}");
    assert!(msgs[1].starts_with("Chinese"), "{msgs:?}");
    assert!(msgs[2].starts_with("Thai"), "{msgs:?}");
}

#[test]
fn broken_font_files_are_skipped_with_a_warning() {
    let d = temp_dir("broken");
    std::fs::write(d.join("garbage.ttf"), b"<!DOCTYPE html>").unwrap();
    let real = oxi_render::fonts::bundled()[0].data;
    std::fs::write(d.join("truncated.ttf"), &real[..3000]).unwrap();
    std::fs::write(d.join("bad.ttc"), b"ttcf\0\x01\0\0\x7f\xff\xff\xff").unwrap();
    // As a --font-dir directory.
    let (c, w) = ctx(vec![d.clone()]);
    let out = pdf(&c, &doc(&["Latin text"]));
    assert!(out.starts_with(b"%PDF"));
    assert_eq!(w.with_code(fallback::W_UNREADABLE).len(), 1);
    // As a system font directory.
    let (c, w) = ctx(with_system(std::slice::from_ref(&d)));
    pdf(&c, &doc(&["Arabic مرحبا"]));
    assert_eq!(w.with_code(fallback::W_UNREADABLE).len(), 1);
    assert_eq!(w.with_code(fallback::W_MISSING_GLYPHS).len(), 1);
    let _ = std::fs::remove_dir_all(&d);
}

/// macOS only, and only when a CJK and an Arabic system font exist: the PDF
/// embeds, for each script, a system font whose `cmap` covers the text.
#[test]
fn macos_system_fonts_cover_cjk_and_arabic() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let sys = oxi_io::system_fonts::system_font_dirs();
    let samples = [
        ("Arabic", "مرحبا بالعالم"),
        ("Chinese", "你好世界"),
        ("Japanese", "こんにちは"),
        ("Korean", "안녕하세요"),
        ("Hebrew", "שלום"),
        ("Devanagari", "नमस्ते"),
        ("Thai", "สวัสดี"),
    ];
    let t0 = Instant::now();
    let n = SystemFonts::get(&sys).unwrap().face_count();
    eprintln!(
        "indexed {n} system faces (headers only): {:?}",
        t0.elapsed()
    );
    let (c, w) = ctx(with_system(&sys));
    let t0 = Instant::now();
    let mut picks = Vec::new();
    for (script, text) in samples {
        let chars: Vec<char> = text.chars().filter(|c| !c.is_whitespace()).collect();
        let found = fallback_for_chars(&c, &chars, &[400]);
        if !found.missing.is_empty() {
            if matches!(script, "Arabic" | "Chinese") {
                eprintln!("skipped: no {script} system font");
                return;
            }
            continue;
        }
        // Hebrew is in the bundled fonts' neighbours on some systems; others need a face.
        if let Some((_, family)) = found.picked.first() {
            let face = &found.faces[0];
            let parsed = face.shaper().unwrap();
            for ch in chars {
                assert!(parsed.glyph_index(ch).is_some(), "{family} lacks {ch}");
            }
            picks.push((script, family.clone()));
        }
    }
    eprintln!("fallback choice for 7 scripts: {:?}", t0.elapsed());
    for (s, f) in &picks {
        eprintln!("{s}: {f}");
    }
    assert!(w.with_code(fallback::W_MISSING_GLYPHS).is_empty());

    let all: Vec<&str> = samples.iter().map(|(_, t)| *t).collect();
    let (c, w) = ctx(with_system(&sys));
    let t0 = Instant::now();
    let out = pdf(&c, &doc(&all));
    eprintln!("PDF with 7 scripts: {:?}", t0.elapsed());
    assert!(
        w.with_code(fallback::W_MISSING_GLYPHS).is_empty(),
        "{:?}",
        w.0
    );
    let fonts = base_fonts(&out);
    let key = |script: &str| -> String {
        let f = &picks.iter().find(|(s, _)| *s == script).unwrap().1;
        f.to_lowercase().split_whitespace().collect()
    };
    for script in ["Arabic", "Japanese", "Korean", "Devanagari", "Thai"] {
        let k = key(script);
        assert!(fonts.contains(&k), "{script}: {k} not embedded in {fonts}");
    }
    // With kana in the document, Han text uses the Japanese face.
    assert!(fonts.contains(&key("Japanese")));
    // Chinese alone gets the Chinese face.
    let (c, _) = ctx(with_system(&sys));
    let fonts = base_fonts(&pdf(&c, &doc(&["你好世界"])));
    assert!(fonts.contains(&key("Chinese")), "{fonts}");
}
