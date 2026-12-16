//! Watermarks and page numbers in scripts WinAnsi cannot encode.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use lopdf::{Document, Object};
use oxi_core::ErrorKind;
use serde_json::json;
use std::path::PathBuf;

/// A context that may use the machine's fonts for scripts the bundled faces
/// lack. `None` when this machine has no font directory we know.
fn ctx_with_system_fonts() -> Option<oxi_core::Ctx> {
    let dirs: Vec<PathBuf> = [
        "/System/Library/Fonts",
        "/System/Library/Fonts/Supplemental",
        "/Library/Fonts",
        "/usr/share/fonts",
    ]
    .iter()
    .map(PathBuf::from)
    .filter(|p| p.is_dir())
    .collect();
    if dirs.is_empty() {
        return None;
    }
    let mut c = ctx();
    c.font_dirs = std::iter::once(PathBuf::from(oxi_render::fonts::SYSTEM_FONTS_MARKER))
        .chain(dirs)
        .collect();
    Some(c)
}

fn fonts_of(bytes: &[u8]) -> Vec<(String, String)> {
    let doc = parse(bytes);
    let mut out = Vec::new();
    for obj in doc.objects.values() {
        if let Object::Dictionary(d) = obj
            && d.get(b"Type").and_then(|o| o.as_name()).ok() == Some(b"Font".as_slice())
        {
            let sub = d
                .get(b"Subtype")
                .and_then(|o| o.as_name())
                .map(|n| String::from_utf8_lossy(n).into_owned())
                .unwrap_or_default();
            let base = d
                .get(b"BaseFont")
                .and_then(|o| o.as_name())
                .map(|n| String::from_utf8_lossy(n).into_owned())
                .unwrap_or_default();
            out.push((sub, base));
        }
    }
    out.sort();
    out
}

#[test]
fn latin_watermark_keeps_helvetica() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "DRAFT € — “quotes”", "angle": 0}),
    );
    let fonts = fonts_of(&out);
    assert!(fonts.iter().all(|(s, _)| s != "Type0"), "{fonts:?}");
    assert!(text(&c, &out).contains("DRAFT € — “quotes”"));
}

#[test]
fn cyrillic_watermark_round_trips() {
    let (c, rep) = ctx_collect();
    let out = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "Конфиденциально", "angle": 0}),
    );
    let t = text(&c, &out);
    assert!(t.contains("Конфиденциально"), "{t}");
    assert!(!t.contains('?'));
    assert!(t.contains("Alpha"));
    let fonts = fonts_of(&out);
    assert!(
        fonts
            .iter()
            .any(|(s, b)| s == "Type0" && b.ends_with("+LiberationSans-Bold")),
        "{fonts:?}"
    );
    assert!(fonts.iter().any(|(s, _)| s == "CIDFontType2"));
    assert!(!warnings(&rep.take()).contains(&"W-PDF-GLYPHS-MISSING".to_string()));
    // Subset: far smaller than the 400 KB face.
    assert!(out.len() < 60_000, "{} bytes", out.len());
}

#[test]
fn cyrillic_page_numbers_round_trip() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.page-numbers",
        three_pages(),
        json!({"format": "Страница {n} из {total}"}),
    );
    let t = text(&c, &out);
    assert!(t.contains("Страница 1 из 3"), "{t}");
    assert!(t.contains("Страница 3 из 3"), "{t}");
}

/// Parse the appended content of page 1 and return the drawn advance and the
/// `Tm` origin of the text in it.
fn drawn_extent(bytes: &[u8]) -> (f32, f32, f32) {
    let doc = parse(bytes);
    let page = *doc.get_pages().get(&1).unwrap();
    let contents = doc.get_page_contents(page);
    let last = contents.last().unwrap();
    let stream = doc.get_object(*last).unwrap().as_stream().unwrap();
    let data = stream
        .decompressed_content()
        .unwrap_or(stream.content.clone());
    let s = String::from_utf8_lossy(&data).into_owned();
    // Widths of the one Type0 font.
    let widths = widths_of(&doc);
    let tm = s.split(" Tm").next().unwrap();
    let nums: Vec<f32> = tm
        .split_whitespace()
        .rev()
        .take(2)
        .map(|v| v.parse().unwrap())
        .collect();
    let (x, size) = (nums[1], {
        let tf = s.split(" Tf").next().unwrap();
        tf.split_whitespace()
            .last()
            .unwrap()
            .parse::<f32>()
            .unwrap()
    });
    let mut pen = 0.0f32;
    for arr in s.split('[').skip(1) {
        let body = arr.split(']').next().unwrap();
        for tok in body.split_whitespace() {
            if let Some(hex) = tok.strip_prefix('<').and_then(|t| t.strip_suffix('>')) {
                let gid = usize::from_str_radix(hex, 16).unwrap();
                pen += widths[gid] / 1000.0 * size;
            } else {
                pen -= tok.parse::<f32>().unwrap() / 1000.0 * size;
            }
        }
    }
    (x, pen, size)
}

fn widths_of(doc: &Document) -> Vec<f32> {
    for obj in doc.objects.values() {
        if let Object::Dictionary(d) = obj
            && d.get(b"Subtype").and_then(|o| o.as_name()).ok() == Some(b"CIDFontType2".as_slice())
        {
            let w = d.get(b"W").unwrap().as_array().unwrap();
            return w[1]
                .as_array()
                .unwrap()
                .iter()
                .map(|o| o.as_i64().unwrap() as f32)
                .collect();
        }
    }
    panic!("no CID font");
}

#[test]
fn unicode_watermark_is_centred() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "Секретно WAVE", "angle": 0, "size": 40}),
    );
    let doc = parse(&out);
    let page = *doc.get_pages().get(&1).unwrap();
    let mb = doc
        .get_dictionary(page)
        .unwrap()
        .get(b"MediaBox")
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o.as_float().unwrap())
        .collect::<Vec<_>>();
    let page_w = mb[2] - mb[0];
    let (x, advance, size) = drawn_extent(&out);
    assert_eq!(size, 40.0);
    // Plausible width: 13 glyphs of a sans face at 40 pt.
    assert!(advance > 200.0 && advance < 450.0, "advance {advance}");
    let centre = x + advance / 2.0;
    assert!(
        (centre - page_w / 2.0).abs() < 1.0,
        "centre {centre} of {page_w}"
    );
}

#[test]
fn unicode_watermark_is_deterministic() {
    let c = ctx_det();
    let a = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "Конфиденциально"}),
    );
    let b = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "Конфиденциально"}),
    );
    assert_eq!(a, b);
}

#[test]
fn uncovered_script_warns_and_names_characters() {
    // No font directories: only the bundled Latin/Greek/Cyrillic faces.
    let (c, rep) = ctx_collect();
    let out = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "Секрет 机密", "angle": 0}),
    );
    let events = rep.take();
    let msg = events
        .iter()
        .find_map(|e| match e {
            oxi_core::event::Event::Warning { code, message, .. }
                if code == "W-PDF-GLYPHS-MISSING" =>
            {
                Some(message.clone())
            }
            _ => None,
        })
        .expect("W-PDF-GLYPHS-MISSING");
    assert!(msg.contains("机密"), "{msg}");
    let t = text(&c, &out);
    assert!(t.contains("Секрет"), "{t}");
    assert!(!t.contains('?'), "{t}");
}

#[test]
fn cjk_watermark_with_system_fonts() {
    let Some(c) = ctx_with_system_fonts() else {
        eprintln!("no system font directory; skipped");
        return;
    };
    let out = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "机密文件", "angle": 0}),
    );
    let t = text(&c, &out);
    eprintln!("CJK watermark: {} bytes", out.len());
    if !t.contains("机密文件") {
        // macOS always ships a CJK face; elsewhere the machine may lack one.
        if cfg!(target_os = "macos") {
            panic!("{t}");
        }
        eprintln!("no CJK face on this machine: {t}");
        return;
    }
    assert!(out.len() < 200_000, "{} bytes: subset expected", out.len());
}

#[test]
fn arabic_page_numbers_with_system_fonts() {
    let Some(c) = ctx_with_system_fonts() else {
        eprintln!("no system font directory; skipped");
        return;
    };
    let out = run_pdf(
        &c,
        "pdf.page-numbers",
        three_pages(),
        json!({"format": "صفحة {n}"}),
    );
    let t = text(&c, &out);
    eprintln!("Arabic page numbers: {} bytes, text {t:?}", out.len());
    // Glyphs are drawn in visual order, and extraction reads left to right,
    // so compare the letters, not their order.
    for ch in "صفحة".chars() {
        if !t.contains(ch) {
            if cfg!(target_os = "macos") {
                panic!("{t}");
            }
            eprintln!("no Arabic face on this machine: {t}");
            return;
        }
    }
    assert!(t.contains('1') && t.contains('3'));
}

#[test]
fn unicode_watermark_on_garbage_errors() {
    let c = ctx();
    let err = run(
        &c,
        "pdf.watermark",
        vec![pdf(b"%PDF-1.7 not really".to_vec())],
        json!({"text": "Конфиденциально"}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Corrupt);
    let err = run(
        &c,
        "pdf.page-numbers",
        vec![pdf(b"\x00\x01garbage".to_vec())],
        json!({"format": "Стр. {n}"}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Corrupt);
}
