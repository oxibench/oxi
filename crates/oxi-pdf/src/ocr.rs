//! `pdf.ocr`: add an invisible, searchable text layer from the `ml.ocr` tool.

use crate::content::{cm, display_matrix};
use crate::fonts;
use crate::render::render_pages;
use crate::util::{self, fmt_num, load_input, output, pages, parse_pages};
use oxi_core::format::PDF;
use oxi_core::ir::Data;
use oxi_core::{Cost, Ctx, Kind, OxiError, Result, Signature, ToolOptions, Value};
use std::sync::Arc;

/// Options for `pdf.ocr`.
#[derive(ToolOptions, Debug)]
pub struct OcrOpts {
    /// Language passed to the OCR engine
    #[opt(default = "eng")]
    lang: String,
    /// Resolution pages are rendered at for recognition
    #[opt(default = 300, range = 50..=1200)]
    dpi: u32,
    /// Pages to recognise, such as `1-3` (default all)
    #[opt(positional)]
    pages: Option<String>,
    /// Also recognise pages that already have text
    force: bool,
}

pdf_tool! {
    /// `pdf.ocr`: searchable text over scanned pages.
    Ocr {
        id: "pdf.ocr",
        summary: "Recognise text on scanned pages and add it as an invisible, searchable layer (needs `ml.ocr`)",
        signature: Signature::transform(Kind::Format(PDF)),
        options: OcrOpts,
        run: ocr,
        cost: Cost { lossy: false, time: 80, memory: 0 },
    }
}

/// One recognised word in pixel coordinates (top-left origin).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Word {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

fn field<'a>(fields: &'a [(String, Data)], name: &str) -> Option<&'a Data> {
    fields.iter().find(|(k, _)| k == name).map(|(_, v)| v)
}

fn number(d: Option<&Data>) -> Option<f32> {
    match d? {
        Data::Int(i) => Some(*i as f32),
        Data::Float(f) => Some(*f as f32),
        Data::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Words from the `ml.ocr` result `{"words":[{"text","x","y","w","h"}]}`.
pub(crate) fn parse_words(data: &Data) -> Result<Vec<Word>> {
    let bad = || {
        OxiError::internal("E-PDF-OCR-RESULT: the OCR tool returned data without a `words` list")
    };
    let Data::Object(top) = data else {
        return Err(bad());
    };
    let Some(Data::Array(words)) = field(top, "words") else {
        return Err(bad());
    };
    Ok(words
        .iter()
        .filter_map(|w| {
            let Data::Object(f) = w else { return None };
            let text = match field(f, "text")? {
                Data::String(s) => s.trim().to_string(),
                _ => return None,
            };
            let word = Word {
                text,
                x: number(field(f, "x"))?,
                y: number(field(f, "y"))?,
                w: number(field(f, "w"))?,
                h: number(field(f, "h"))?,
            };
            (!word.text.is_empty()
                && word.w > 0.0
                && word.h > 0.0
                && word.x.is_finite()
                && word.y.is_finite())
            .then_some(word)
        })
        .collect())
}

fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2 + 2);
    s.push('<');
    for b in bytes {
        s.push_str(&format!("{b:02X}"));
    }
    s.push('>');
    s
}

fn ocr(ctx: &Ctx, inputs: Vec<Value>, o: OcrOpts) -> Result<Vec<Value>> {
    let Some(engine) = ctx.registry.get("ml.ocr") else {
        return Err(OxiError::unsupported(
            "E-PDF-OCR-UNAVAILABLE",
            "OCR needs the `ml.ocr` tool, which this build does not include",
        )
        .with_hint("use a build of oxi with the `ml` feature enabled"));
    };
    let (mut doc, name) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let mut raw = serde_json::Map::new();
    raw.insert("lang".into(), serde_json::Value::String(o.lang.clone()));
    let engine_opts = engine.options().resolve_lenient(&raw)?;
    let font = fonts::glyphless_font(&mut doc);
    let scale = 72.0 / o.dpi as f32;
    let mut found = 0usize;
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(page) = all.get(i) else { continue };
        if !o.force {
            let scan = crate::interp::scan_page(ctx, &doc, page, true)?;
            if scan.glyphs.iter().any(|g| !g.text.trim().is_empty()) {
                ctx.warn(
                    "W-PDF-OCR-HAS-TEXT",
                    format!(
                        "page {} already has text and was skipped (use --force)",
                        i + 1
                    ),
                );
                continue;
            }
        }
        let mut rendered = render_pages(ctx, &mut doc, &[i], o.dpi as f32)?;
        let Some((_, raster)) = rendered.pop() else {
            continue;
        };
        let ph = raster.height as f32;
        let result = engine
            .run(ctx, vec![Value::Raster(Arc::new(raster))], &engine_opts)
            .map_err(|e| e.at_page(i as u64 + 1))?;
        let data = match result.into_iter().next() {
            Some(Value::Data(d)) => d,
            _ => {
                return Err(OxiError::internal(
                    "E-PDF-OCR-RESULT: the OCR tool did not return data",
                ));
            }
        };
        let words = parse_words(&data)?;
        if words.is_empty() {
            continue;
        }
        found += words.len();
        let (b, rot) = util::page_geometry(&doc, page);
        let (m, _, _) = display_matrix(b, rot);
        let fname = util::add_resource(&mut doc, page, b"Font", "OxiOcr", font.clone())?;
        let fname = String::from_utf8_lossy(&fname).into_owned();
        let mut c = format!("q\n{}BT\n3 Tr\n", cm(&m));
        for w in &words {
            let size = (w.h * scale).max(1.0);
            let x = w.x * scale;
            let y = (ph - w.y - w.h) * scale + size * 0.2;
            let codes = fonts::ucs2(&w.text);
            let natural = (codes.len() / 2) as f32 * 0.5 * size;
            let tz = if natural > 0.0 {
                (w.w * scale / natural * 100.0).clamp(1.0, 1000.0)
            } else {
                100.0
            };
            c.push_str(&format!(
                "/{fname} {} Tf {} Tz 1 0 0 1 {} {} Tm {} Tj\n",
                fmt_num(size),
                fmt_num(tz),
                fmt_num(x),
                fmt_num(y),
                hex(&codes)
            ));
        }
        c.push_str("ET\nQ\n");
        util::append_content(&mut doc, page.id, c.into_bytes())?;
    }
    if found == 0 {
        ctx.warn("W-PDF-OCR-NOTHING", "no text was recognised");
    }
    output(ctx, &mut doc, name)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn parses_words_and_skips_bad_entries() {
        let d = Data::from(serde_json::json!({"words": [
            {"text": "Hello", "x": 10, "y": 20, "w": 50, "h": 12},
            {"text": "", "x": 0, "y": 0, "w": 1, "h": 1},
            {"text": "bad"}
        ]}));
        let w = parse_words(&d).unwrap();
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].text, "Hello");
        assert!(parse_words(&Data::Null).is_err());
    }
}
