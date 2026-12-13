//! `pdf.ocr`: add an invisible, searchable text layer from `apple.ocr` (macOS)
//! or `ml.ocr`, found through the registry.

use crate::content::{cm, display_matrix};
use crate::fonts;
use crate::rasterize::render_pages;
use crate::util::{self, fmt_num, load_input, output, pages, parse_pages};
use oxi_core::format::PDF;
use oxi_core::ir::Data;
use oxi_core::{Cost, Ctx, Kind, OxiError, Result, Signature, ToolOptions, Value};
use std::sync::Arc;

/// Options for `pdf.ocr`.
#[derive(ToolOptions, Debug)]
pub struct OcrOpts {
    /// Language passed to the OCR engine (`eng` lets Apple Vision detect the language)
    #[opt(default = "eng")]
    lang: String,
    /// OCR backend: `auto` (Apple Vision on macOS, else `ml.ocr`), `apple`, or `ml`
    #[opt(default = "auto", choices = ["auto", "apple", "ml"])]
    engine: String,
    /// Directory of verified model files for `ml.ocr`
    model_dir: Option<std::path::PathBuf>,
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
        summary: "Recognise text on scanned pages and add it as an invisible, searchable layer (uses `apple.ocr` on macOS, otherwise `ml.ocr`)",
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

/// A positive-sized, finite word box; trims the text and drops empty ones.
fn make_word(text: &str, x: f32, y: f32, w: f32, h: f32) -> Option<Word> {
    let text = text.trim().to_string();
    (!text.is_empty() && [x, y, w, h].iter().all(|v| v.is_finite()) && w > 0.0 && h > 0.0)
        .then_some(Word { text, x, y, w, h })
}

/// Words from an `ml.ocr` result `{"words":[{"text","x","y","w","h"}]}` (pixels)
/// or an `apple.ocr` result `{"pages":[{"blocks":[{"text","bbox":[x,y,w,h]}]}]}`
/// whose boxes are `[0,1]` fractions of the image with a top-left origin.
/// `width` and `height` are the pixel size of the recognised raster.
pub(crate) fn parse_words(data: &Data, width: u32, height: u32) -> Result<Vec<Word>> {
    let bad = || {
        OxiError::internal(
            "E-PDF-OCR-RESULT: the OCR tool returned data without a `words` or `pages` list",
        )
    };
    let Data::Object(top) = data else {
        return Err(bad());
    };
    if let Some(Data::Array(words)) = field(top, "words") {
        return Ok(words
            .iter()
            .filter_map(|w| {
                let Data::Object(f) = w else { return None };
                let Data::String(text) = field(f, "text")? else {
                    return None;
                };
                make_word(
                    text,
                    number(field(f, "x"))?,
                    number(field(f, "y"))?,
                    number(field(f, "w"))?,
                    number(field(f, "h"))?,
                )
            })
            .collect());
    }
    let Some(Data::Array(pages)) = field(top, "pages") else {
        return Err(bad());
    };
    let (pw, ph) = (width as f32, height as f32);
    let mut out = Vec::new();
    for page in pages {
        let Data::Object(p) = page else { continue };
        let Some(Data::Array(blocks)) = field(p, "blocks") else {
            continue;
        };
        for block in blocks {
            let Data::Object(f) = block else { continue };
            let Some(Data::String(text)) = field(f, "text") else {
                continue;
            };
            let Some(Data::Array(bbox)) = field(f, "bbox") else {
                continue;
            };
            let [nx, ny, nw, nh] = bbox.as_slice() else {
                continue;
            };
            let (Some(nx), Some(ny), Some(nw), Some(nh)) = (
                number(Some(nx)),
                number(Some(ny)),
                number(Some(nw)),
                number(Some(nh)),
            ) else {
                continue;
            };
            if let Some(word) = make_word(text, nx * pw, ny * ph, nw * pw, nh * ph) {
                out.push(word);
            }
        }
    }
    Ok(out)
}

/// The language to hand to `apple.ocr`: an empty string asks Vision to detect
/// it, and common Tesseract-style codes map to BCP-47 tags.
fn apple_languages(lang: &str) -> String {
    match lang.trim() {
        "" | "eng" => String::new(),
        "fra" => "fr-FR".into(),
        "deu" => "de-DE".into(),
        "spa" => "es-ES".into(),
        "ita" => "it-IT".into(),
        "por" => "pt-BR".into(),
        "rus" => "ru-RU".into(),
        "jpn" => "ja-JP".into(),
        "kor" => "ko-KR".into(),
        "chi_sim" => "zh-Hans".into(),
        "chi_tra" => "zh-Hant".into(),
        other => other.to_string(),
    }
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

fn select_engine<'a>(
    reg: &'a oxi_core::Registry,
    choice: &str,
    prefer_ml: bool,
) -> Result<(&'a dyn oxi_core::Tool, bool)> {
    match choice {
        "apple" => reg.get("apple.ocr").map(|t| (t, true)).ok_or_else(|| {
            OxiError::unsupported(
                "E-PDF-OCR-UNAVAILABLE",
                "OCR engine `apple` requires the macOS `apple.ocr` tool, which is not in this build",
            )
            .with_hint("use `--engine ml` on Windows/Linux, or a macOS build with the `apple` feature")
        }),
        "ml" => reg.get("ml.ocr").map(|t| (t, false)).ok_or_else(|| {
            OxiError::unsupported(
                "E-PDF-OCR-UNAVAILABLE",
                "OCR engine `ml` requires the `ml.ocr` tool, which is not in this build",
            )
            .with_hint("build oxi with the `ml` feature (or `--features full`), or omit `--engine ml` on macOS")
        }),
        // An explicit model directory only means something to `ml.ocr`, so
        // `auto` honours it instead of silently picking Apple Vision.
        _ if prefer_ml && let Some(engine) = reg.get("ml.ocr") => Ok((engine, false)),
        _ => match reg.get("apple.ocr") {
            Some(engine) => Ok((engine, true)),
            None => match reg.get("ml.ocr") {
                Some(engine) => Ok((engine, false)),
                None => Err(OxiError::unsupported(
                    "E-PDF-OCR-UNAVAILABLE",
                    "OCR needs the `apple.ocr` (macOS) or `ml.ocr` tool, and this build has neither",
                )
                .with_hint(
                    "use a macOS build of oxi with the `apple` feature, or a build with the `ml` feature",
                )),
            },
        },
    }
}

fn ocr(ctx: &Ctx, inputs: Vec<Value>, o: OcrOpts) -> Result<Vec<Value>> {
    let (engine, is_apple) = select_engine(&ctx.registry, &o.engine, o.model_dir.is_some())?;
    if is_apple && o.model_dir.is_some() {
        ctx.warn(
            "W-PDF-OCR-MODEL-DIR-IGNORED",
            "--model-dir is ignored by the Apple Vision engine; pass `--engine ml` to use local models",
        );
    }
    let (mut doc, name) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    let mut raw = serde_json::Map::new();
    if is_apple {
        raw.insert(
            "languages".into(),
            serde_json::Value::String(apple_languages(&o.lang)),
        );
    } else {
        raw.insert("lang".into(), serde_json::Value::String(o.lang.clone()));
        if let Some(dir) = &o.model_dir {
            let dir = dir.to_str().ok_or_else(|| {
                OxiError::usage(
                    "E-PDF-OCR-MODEL-DIR",
                    "the model directory path is not valid UTF-8",
                )
                .with_hint("move the models to a directory whose path is valid UTF-8")
            })?;
            raw.insert(
                "model_dir".into(),
                serde_json::Value::String(dir.to_owned()),
            );
        }
    }
    let engine_opts = engine.options().resolve_lenient(&raw)?;
    let font = fonts::glyphless_font(&mut doc);
    let fallback_scale = 72.0 / o.dpi as f32;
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
        let (rw, rh) = (raster.width, raster.height);
        let ph = rh as f32;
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
        let words = parse_words(&data, rw, rh)?;
        if words.is_empty() {
            continue;
        }
        found += words.len();
        let (b, rot) = util::page_geometry(&doc, page);
        let (m, page_w, page_h) = display_matrix(b, rot);
        let scale_x = if rw > 0 && page_w > 0.0 {
            page_w / rw as f32
        } else {
            fallback_scale
        };
        let scale_y = if rh > 0 && page_h > 0.0 {
            page_h / rh as f32
        } else {
            fallback_scale
        };
        let fname = util::add_resource(&mut doc, page, b"Font", "OxiOcr", font.clone())?;
        let fname = String::from_utf8_lossy(&fname).into_owned();
        let mut c = format!("q\n{}BT\n3 Tr\n", cm(&m));
        for w in &words {
            let size = (w.h * scale_y).max(1.0);
            let x = w.x * scale_x;
            let y = (ph - w.y - w.h) * scale_y + size * 0.2;
            let codes = fonts::ucs2(&w.text);
            let natural = (codes.len() / 2) as f32 * 0.5 * size;
            let tz = if natural > 0.0 {
                (w.w * scale_x / natural * 100.0).clamp(1.0, 1000.0)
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
    fn parses_ml_words_and_skips_bad_entries() {
        let d = Data::from(serde_json::json!({"words": [
            {"text": "Hello", "x": 10, "y": 20, "w": 50, "h": 12},
            {"text": "", "x": 0, "y": 0, "w": 1, "h": 1},
            {"text": "zero", "x": 0, "y": 0, "w": 0, "h": 1},
            {"text": "bad"}
        ]}));
        let w = parse_words(&d, 1000, 1000).unwrap();
        assert_eq!(
            w,
            vec![Word {
                text: "Hello".into(),
                x: 10.0,
                y: 20.0,
                w: 50.0,
                h: 12.0
            }]
        );
        assert!(parse_words(&Data::Null, 1, 1).is_err());
    }

    #[test]
    fn parses_apple_blocks_scaled_to_pixels() {
        let d = Data::from(serde_json::json!({"pages": [{"page": 1, "blocks": [
            {"text": " Hello world ", "confidence": 0.9, "bbox": [0.1, 0.2, 0.5, 0.05]},
            {"text": "second", "bbox": [0.0, 0.5, 1.0, 0.1]}
        ]}]}));
        let w = parse_words(&d, 2000, 1000).unwrap();
        assert_eq!(w.len(), 2);
        assert_eq!(w[0].text, "Hello world");
        assert!((w[0].x - 200.0).abs() < 1e-3);
        assert!((w[0].y - 200.0).abs() < 1e-3);
        assert!((w[0].w - 1000.0).abs() < 1e-3);
        assert!((w[0].h - 50.0).abs() < 1e-3);
        assert!((w[1].w - 2000.0).abs() < 1e-3);
        assert!((w[1].y - 500.0).abs() < 1e-3);
    }

    #[test]
    fn apple_malformed_blocks_are_skipped_not_fatal() {
        let d = Data::from(serde_json::json!({"pages": [
            "not a page",
            {"no_blocks": true},
            {"blocks": [
                {"text": "short", "bbox": [0.1, 0.1, 0.2]},
                {"text": "nonnum", "bbox": ["a", 0.1, 0.2, 0.2]},
                {"bbox": [0.1, 0.1, 0.2, 0.2]},
                {"text": "", "bbox": [0.1, 0.1, 0.2, 0.2]},
                {"text": "flat", "bbox": [0.1, 0.1, 0.2, 0.0]},
                {"text": "inf", "bbox": [0.1, 0.1, 1e300, 0.2]},
                {"text": "ok", "bbox": [0.1, 0.1, 0.2, 0.2]}
            ]}
        ]}));
        let w = parse_words(&d, 100, 100).unwrap();
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].text, "ok");
        // Zero-sized rasters yield no boxes rather than dividing or panicking.
        assert!(parse_words(&d, 0, 0).unwrap().is_empty());
    }

    #[test]
    fn unknown_result_shapes_are_errors() {
        for v in [
            serde_json::json!({}),
            serde_json::json!({"words": 3}),
            serde_json::json!({"pages": "x"}),
            serde_json::json!([1, 2]),
        ] {
            assert!(parse_words(&Data::from(v), 10, 10).is_err());
        }
    }

    #[test]
    fn apple_language_mapping() {
        assert_eq!(apple_languages("eng"), "");
        assert_eq!(apple_languages("deu"), "de-DE");
        assert_eq!(apple_languages("fr-CA"), "fr-CA");
    }

    #[test]
    fn select_engine_respects_explicit_choice() {
        let reg = oxi_core::Registry::new();
        for choice in ["auto", "apple", "ml"] {
            let err = select_engine(&reg, choice, false).err().unwrap();
            assert_eq!(err.code, "E-PDF-OCR-UNAVAILABLE", "choice={choice}");
        }
    }

    struct Fake(&'static str);
    impl oxi_core::Tool for Fake {
        fn id(&self) -> &'static str {
            self.0
        }
        fn summary(&self) -> &'static str {
            "fake OCR engine"
        }
        fn signature(&self) -> oxi_core::Signature {
            oxi_core::Signature::new(
                Kind::Ir(oxi_core::IrKind::Raster),
                Kind::Ir(oxi_core::IrKind::Data),
                oxi_core::Role::Inspect,
            )
        }
        fn run(&self, _: &Ctx, _: Vec<Value>, _: &oxi_core::Options) -> Result<Vec<Value>> {
            Ok(Vec::new())
        }
    }

    #[test]
    fn auto_prefers_ml_only_when_a_model_dir_is_given() {
        let mut reg = oxi_core::Registry::new();
        reg.add(Fake("apple.ocr"));
        reg.add(Fake("ml.ocr"));
        let pick = |choice, prefer_ml| select_engine(&reg, choice, prefer_ml).unwrap().0.id();
        assert_eq!(pick("auto", false), "apple.ocr");
        assert_eq!(pick("auto", true), "ml.ocr");
        // An explicit engine always wins over the model-dir hint.
        assert_eq!(pick("apple", true), "apple.ocr");
        assert_eq!(pick("ml", false), "ml.ocr");
    }
}
