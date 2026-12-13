//! Tool implementations for `oxi-apple`: Apple Vision OCR, searchable PDFs,
//! OCR-to-Doc, Lift Subject background removal, barcode detection, document
//! deskew (perspective correction), and native ImageIO HEIC decode/encode.

use crate::ffi::{self, VisionTextBlock};
use oxi_core::format::{HEIC, PDF};
use oxi_core::ir::{
    Block, Color, Data, Doc, FontSpec, Inline, Meta, Page, PageSetup, Pages, Paint, ParaStyle,
    PixelFormat, Raster, TextStyle, Transform, VecItem, Vector,
};
use oxi_core::{
    Blob, Cost, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, ProbeReport, Registry, Result,
    Role, Signature, Stability, Tool, ToolOptions, Value,
};
use serde_json::json;
use std::sync::Arc;

/// Register all `apple.*` tools and native macOS ImageIO HEIC codecs.
pub(crate) fn register(reg: &mut Registry) {
    reg.add(OcrInspectTool);
    reg.add(OcrPdfTool);
    reg.add(OcrDocTool);
    reg.add(RemoveBgTool);
    reg.add(BarcodeTool);
    reg.add(DeskewTool);
    reg.add(DecodeHeicTool);
    reg.add(EncodeHeicTool);
}

// ---------------------------------------------------------------- Options

#[derive(ToolOptions, Debug)]
struct OcrOpts {
    /// Recognition accuracy: `accurate` (neural engine, best quality) or `fast`.
    #[opt(default = "accurate", choices = ["accurate", "fast"])]
    level: String,
    /// Comma-separated BCP-47 language tags, e.g. `en-US,fr-FR` (empty = automatic).
    #[opt(default = "")]
    languages: String,
    /// Use Apple's language model for spell/context correction.
    #[opt(default = true)]
    correction: bool,
    /// Rasterization DPI when the input is a PDF (72..=300).
    #[opt(default = 200, range = 72..=300)]
    dpi: u32,
    /// 1-based page selection for PDFs, e.g. `1-3,5` (empty = all pages).
    #[opt(default = "")]
    pages: String,
}

#[derive(ToolOptions, Debug)]
struct RemoveBgOpts {
    /// Optional hard alpha cutoff in 0.0..=1.0 (default: soft anti-aliased matte).
    #[opt(range = 0.0..=1.0)]
    threshold: Option<f64>,
    /// Optional hex background color to composite onto, e.g. `#ffffff` (empty = transparent).
    #[opt(default = "")]
    background: String,
}

#[derive(ToolOptions, Debug)]
struct DeskewOpts {
    /// Apply a gentle contrast and white-point cleanup for receipts and whiteboards.
    #[opt(default = false)]
    enhance: bool,
}

#[derive(ToolOptions, Debug)]
struct HeicEncodeOpts {
    /// HEIC compression quality (1..=100).
    #[opt(default = 85, range = 1..=100)]
    quality: u32,
}

// ---------------------------------------------------------------- Helpers

fn check_raster_limits(ctx: &Ctx, raster: &Raster) -> Result<()> {
    if raster.width == 0 || raster.height == 0 || raster.frames.is_empty() {
        return Err(OxiError::corrupt("E-APPLE-EMPTY", "image has no pixels"));
    }
    ctx.limits
        .check_pixels(raster.width, raster.height, raster.frames.len() as u32)?;
    let expected = raster.frame_len();
    let got = raster.frames[0].data.len();
    if got < expected {
        return Err(OxiError::corrupt(
            "E-APPLE-RASTER",
            format!("raster frame is short: expected {expected} bytes, got {got}"),
        ));
    }
    Ok(())
}

/// Warn when an animated image is reduced to its first frame.
fn warn_first_frame(ctx: &Ctx, raster: &Raster, tool: &str) {
    if raster.frames.len() > 1 {
        ctx.warn(
            "W-APPLE-FIRST-FRAME",
            format!("{tool} uses only the first frame of an animated image"),
        );
    }
}

/// Convert the first frame of any `Raster` into straight `RGBA8`.
fn raster_to_rgba8(raster: &Raster) -> Result<Vec<u8>> {
    let n = (raster.width as usize)
        .checked_mul(raster.height as usize)
        .ok_or_else(|| {
            OxiError::new(
                oxi_core::ErrorKind::Limit,
                "E-APPLE-SIZE",
                "image dimensions overflow",
            )
        })?;
    let src = raster
        .frames
        .first()
        .ok_or_else(|| OxiError::corrupt("E-APPLE-EMPTY", "image has no frames"))?
        .data
        .as_slice();
    let bpp = raster.format.bytes_per_pixel();
    let need = n.checked_mul(bpp).ok_or_else(|| {
        OxiError::new(
            oxi_core::ErrorKind::Limit,
            "E-APPLE-SIZE",
            "image byte count overflows",
        )
    })?;
    if src.len() < need {
        return Err(OxiError::corrupt(
            "E-APPLE-RASTER",
            "raster buffer is smaller than width * height * bpp",
        ));
    }
    let mut out = Vec::with_capacity(n.saturating_mul(4));
    match raster.format {
        PixelFormat::Rgba8 => out.extend_from_slice(&src[..need]),
        PixelFormat::Rgb8 => {
            for px in src[..need].as_chunks::<3>().0 {
                out.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        PixelFormat::L8 => {
            for &g in &src[..need] {
                out.extend_from_slice(&[g, g, g, 255]);
            }
        }
        PixelFormat::La8 => {
            for px in src[..need].as_chunks::<2>().0 {
                out.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
        }
        PixelFormat::L16 => {
            for px in src[..need].as_chunks::<2>().0 {
                let g = (u16::from_ne_bytes([px[0], px[1]]) >> 8) as u8;
                out.extend_from_slice(&[g, g, g, 255]);
            }
        }
        PixelFormat::La16 => {
            for px in src[..need].as_chunks::<4>().0 {
                let g = (u16::from_ne_bytes([px[0], px[1]]) >> 8) as u8;
                let a = (u16::from_ne_bytes([px[2], px[3]]) >> 8) as u8;
                out.extend_from_slice(&[g, g, g, a]);
            }
        }
        PixelFormat::Rgb16 => {
            for px in src[..need].as_chunks::<6>().0 {
                let r = (u16::from_ne_bytes([px[0], px[1]]) >> 8) as u8;
                let g = (u16::from_ne_bytes([px[2], px[3]]) >> 8) as u8;
                let b = (u16::from_ne_bytes([px[4], px[5]]) >> 8) as u8;
                out.extend_from_slice(&[r, g, b, 255]);
            }
        }
        PixelFormat::Rgba16 => {
            for px in src[..need].as_chunks::<8>().0 {
                let r = (u16::from_ne_bytes([px[0], px[1]]) >> 8) as u8;
                let g = (u16::from_ne_bytes([px[2], px[3]]) >> 8) as u8;
                let b = (u16::from_ne_bytes([px[4], px[5]]) >> 8) as u8;
                let a = (u16::from_ne_bytes([px[6], px[7]]) >> 8) as u8;
                out.extend_from_slice(&[r, g, b, a]);
            }
        }
        PixelFormat::RgbF32 => {
            let f = |b: &[u8]| -> u8 {
                let v = f32::from_ne_bytes([b[0], b[1], b[2], b[3]]);
                (v.clamp(0.0, 1.0) * 255.0).round() as u8
            };
            for px in src[..need].as_chunks::<12>().0 {
                out.extend_from_slice(&[f(&px[0..4]), f(&px[4..8]), f(&px[8..12]), 255]);
            }
        }
        PixelFormat::RgbaF32 => {
            let f = |b: &[u8]| -> u8 {
                let v = f32::from_ne_bytes([b[0], b[1], b[2], b[3]]);
                (v.clamp(0.0, 1.0) * 255.0).round() as u8
            };
            for px in src[..need].as_chunks::<16>().0 {
                out.extend_from_slice(&[f(&px[0..4]), f(&px[4..8]), f(&px[8..12]), f(&px[12..16])]);
            }
        }
    }
    Ok(out)
}

fn parse_pages(spec: &str, total: u32) -> Result<Vec<u32>> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return Ok((1..=total).collect());
    }
    let mut out = Vec::new();
    for part in trimmed.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        if let Some((a, b)) = p.split_once('-') {
            let start: u32 = a.trim().parse().map_err(|_| {
                OxiError::usage("E-APPLE-PAGES", format!("invalid page range `{p}`"))
            })?;
            let end: u32 = b.trim().parse().map_err(|_| {
                OxiError::usage("E-APPLE-PAGES", format!("invalid page range `{p}`"))
            })?;
            if start == 0 || end == 0 || start > end || end > total {
                return Err(OxiError::usage(
                    "E-APPLE-PAGES",
                    format!("page range `{p}` is outside 1..={total}"),
                ));
            }
            for page in start..=end {
                if !out.contains(&page) {
                    out.push(page);
                }
            }
        } else {
            let page: u32 = p.parse().map_err(|_| {
                OxiError::usage("E-APPLE-PAGES", format!("invalid page number `{p}`"))
            })?;
            if page == 0 || page > total {
                return Err(OxiError::usage(
                    "E-APPLE-PAGES",
                    format!("page {page} is outside 1..={total}"),
                ));
            }
            if !out.contains(&page) {
                out.push(page);
            }
        }
    }
    if out.is_empty() {
        return Err(OxiError::usage(
            "E-APPLE-PAGES",
            "page selection matched no pages",
        ));
    }
    Ok(out)
}

fn parse_hex_rgb(s: &str) -> Result<Option<[u8; 3]>> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(OxiError::usage(
            "E-APPLE-COLOR",
            format!("invalid hex color `{trimmed}`; expected `#rrggbb`"),
        ));
    }
    let r = u8::from_str_radix(&hex[0..2], 16)
        .map_err(|_| OxiError::usage("E-APPLE-COLOR", "invalid red channel"))?;
    let g = u8::from_str_radix(&hex[2..4], 16)
        .map_err(|_| OxiError::usage("E-APPLE-COLOR", "invalid green channel"))?;
    let b = u8::from_str_radix(&hex[4..6], 16)
        .map_err(|_| OxiError::usage("E-APPLE-COLOR", "invalid blue channel"))?;
    Ok(Some([r, g, b]))
}

struct OcrPageResult {
    page_num: u32,
    width: u32,
    height: u32,
    width_pt: f32,
    height_pt: f32,
    /// Kept only when building a searchable PDF (`apple.ocr-pdf`); dropped
    /// immediately after OCR for `apple.ocr` and `apple.ocr-doc` so multi-page
    /// PDFs stream one raster at a time instead of holding gigabytes in RAM.
    raster: Option<Raster>,
    blocks: Vec<VisionTextBlock>,
}

fn run_ocr_pages(
    ctx: &Ctx,
    input: Value,
    opts: &OcrOpts,
    keep_rasters: bool,
) -> Result<Vec<OcrPageResult>> {
    let accurate = opts.level == "accurate";
    let langs = (!opts.languages.trim().is_empty()).then_some(opts.languages.as_str());
    let is_pdf = match &input {
        Value::Bytes(blob) => blob.format == Some(PDF) || blob.data.starts_with(b"%PDF-"),
        _ => false,
    };

    if is_pdf {
        let Value::Bytes(blob) = input else {
            return Err(OxiError::internal("expected PDF bytes"));
        };
        ctx.limits.check_input(blob.data.len() as u64)?;
        let count = ffi::pdf_page_count(&blob.data)?;
        if count == 0 {
            return Err(OxiError::corrupt("E-APPLE-PDF", "PDF has 0 pages"));
        }
        let selected = parse_pages(&opts.pages, count)?;
        ctx.limits.check_pages(selected.len() as u64)?;

        let total = selected.len() as u64;
        let mut results = Vec::with_capacity(selected.len());
        for (idx, &page_num) in selected.iter().enumerate() {
            ctx.check_cancelled()?;
            let rendered =
                ffi::render_pdf_page(&blob.data, page_num, opts.dpi as f32, ctx.limits.max_pixels)?;
            let blocks = ffi::ocr_rgba(
                &rendered.rgba,
                rendered.width,
                rendered.height,
                accurate,
                opts.correction,
                langs,
            )?;
            let raster = if keep_rasters {
                let mut r = Raster::still(
                    rendered.width,
                    rendered.height,
                    PixelFormat::Rgba8,
                    rendered.rgba,
                );
                r.dpi = Some((opts.dpi as f32, opts.dpi as f32));
                Some(r)
            } else {
                None
            };
            results.push(OcrPageResult {
                page_num,
                width: rendered.width,
                height: rendered.height,
                width_pt: rendered.width_pt,
                height_pt: rendered.height_pt,
                raster,
                blocks,
            });
            ctx.progress((idx + 1) as u64, total, "pages");
        }
        return Ok(results);
    }

    // Single raster image input.
    let raster_val = match input {
        Value::Raster(_) => input,
        other => ctx.to_ir(other, IrKind::Raster)?,
    };
    let Value::Raster(raster) = raster_val else {
        return Err(OxiError::unsupported(
            "E-APPLE-INPUT",
            "expected a raster image or PDF document",
        ));
    };
    check_raster_limits(ctx, &raster)?;
    warn_first_frame(ctx, &raster, "apple.ocr");
    let rgba = raster_to_rgba8(&raster)?;
    let (dx, dy) = raster.dpi.unwrap_or((144.0, 144.0));
    let dx = if dx > 1.0 { dx } else { 144.0 };
    let dy = if dy > 1.0 { dy } else { 144.0 };
    let width_pt = (raster.width as f32) * 72.0 / dx;
    let height_pt = (raster.height as f32) * 72.0 / dy;
    let blocks = ffi::ocr_rgba(
        &rgba,
        raster.width,
        raster.height,
        accurate,
        opts.correction,
        langs,
    )?;
    let kept =
        keep_rasters.then(|| Raster::still(raster.width, raster.height, PixelFormat::Rgba8, rgba));
    ctx.progress(1, 1, "pages");
    Ok(vec![OcrPageResult {
        page_num: 1,
        width: raster.width,
        height: raster.height,
        width_pt,
        height_pt,
        raster: kept,
        blocks,
    }])
}

fn join_blocks_text(blocks: &[VisionTextBlock]) -> String {
    blocks
        .iter()
        .map(|b| b.text.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Group Vision lines on one page into `Doc` headings and paragraphs.
fn blocks_to_doc_blocks(obs: &[VisionTextBlock]) -> Vec<Block> {
    if obs.is_empty() {
        return Vec::new();
    }
    let mut heights: Vec<f64> = obs
        .iter()
        .map(|b| b.h)
        .filter(|h| h.is_finite() && *h > 0.0)
        .collect();
    heights.sort_by(|a, b| a.total_cmp(b));
    let median_h = heights
        .get(heights.len() / 2)
        .copied()
        .unwrap_or(0.025)
        .max(0.008);

    let mut out = Vec::new();
    let mut para_buf = String::new();
    let mut prev_bottom: Option<f64> = None;

    let flush_para = |buf: &mut String, out: &mut Vec<Block>| {
        let text = buf.trim();
        if !text.is_empty() {
            out.push(Block::Para {
                style: ParaStyle::default(),
                inlines: vec![Inline::Text {
                    text: text.to_string(),
                    style: TextStyle::default(),
                }],
            });
        }
        buf.clear();
    };

    for b in obs {
        let text = b.text.trim();
        if text.is_empty() {
            continue;
        }
        let is_h1 = b.h >= median_h * 1.75 && text.len() <= 120;
        let is_h2 = !is_h1 && b.h >= median_h * 1.35 && text.len() <= 120;

        if is_h1 || is_h2 {
            flush_para(&mut para_buf, &mut out);
            out.push(Block::Heading {
                level: if is_h1 { 1 } else { 2 },
                inlines: vec![Inline::Text {
                    text: text.to_string(),
                    style: TextStyle {
                        bold: true,
                        ..TextStyle::default()
                    },
                }],
            });
            prev_bottom = Some(b.y + b.h);
            continue;
        }

        if let Some(prev_b) = prev_bottom {
            let gap = b.y - prev_b;
            if gap > median_h * 0.9 {
                flush_para(&mut para_buf, &mut out);
            } else if !para_buf.is_empty() {
                para_buf.push(' ');
            }
        }
        para_buf.push_str(text);
        prev_bottom = Some(b.y + b.h);
    }
    flush_para(&mut para_buf, &mut out);
    out
}

// ---------------------------------------------------------------- Tools

struct OcrInspectTool;

impl Tool for OcrInspectTool {
    fn id(&self) -> &'static str {
        "apple.ocr"
    }
    fn summary(&self) -> &'static str {
        "Recognise text in an image or PDF using macOS Apple Vision (local Neural Engine)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn options(&self) -> &'static OptionSchema {
        OcrOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: false,
            time: 35,
            memory: 64 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = OcrOpts::from_options(opts)?;
        let input = inputs
            .into_iter()
            .next()
            .ok_or_else(|| OxiError::usage("E-APPLE-INPUT", "apple.ocr requires one input"))?;
        let results = run_ocr_pages(ctx, input, &opts, false)?;

        let full_text = results
            .iter()
            .map(|r| join_blocks_text(&r.blocks))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");

        let pages_json: Vec<serde_json::Value> = results
            .iter()
            .map(|r| {
                let blocks: Vec<serde_json::Value> = r
                    .blocks
                    .iter()
                    .map(|b| {
                        json!({
                            "text": b.text,
                            "confidence": b.confidence,
                            "bbox": [b.x, b.y, b.w, b.h],
                        })
                    })
                    .collect();
                json!({
                    "page": r.page_num,
                    "width": r.width,
                    "height": r.height,
                    "text": join_blocks_text(&r.blocks),
                    "blocks": blocks,
                })
            })
            .collect();

        let body = json!({
            "engine": "apple-vision",
            "level": opts.level,
            "page_count": results.len(),
            "text": full_text,
            "pages": pages_json,
        });
        Ok(vec![Value::from(Data::from(body))])
    }
}

struct OcrPdfTool;

impl Tool for OcrPdfTool {
    fn id(&self) -> &'static str {
        "apple.ocr-pdf"
    }
    fn summary(&self) -> &'static str {
        "Make a scanned PDF or image searchable by overlaying an invisible Apple Vision OCR text layer"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(PDF), Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        OcrOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: false,
            time: 45,
            memory: 128 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = OcrOpts::from_options(opts)?;
        let input = inputs
            .into_iter()
            .next()
            .ok_or_else(|| OxiError::usage("E-APPLE-INPUT", "apple.ocr-pdf requires one input"))?;
        let results = run_ocr_pages(ctx, input, &opts, true)?;

        let mut pages = Pages {
            pages: Vec::with_capacity(results.len()),
            meta: Meta::default(),
        };
        let invisible = Paint::Solid(Color {
            r: 0.0,
            g: 0.0,
            b: 0.0,
            a: 0.0,
        });

        for r in results {
            let w_pt = r.width_pt.max(1.0);
            let h_pt = r.height_pt.max(1.0);
            let raster = r
                .raster
                .ok_or_else(|| OxiError::internal("missing rendered page raster"))?;
            let mut items = Vec::with_capacity(1 + r.blocks.len());
            items.push(VecItem::Image {
                raster: Arc::new(raster),
                x: 0.0,
                y: 0.0,
                w: w_pt,
                h: h_pt,
                transform: Transform::IDENTITY,
            });
            for b in &r.blocks {
                if b.text.trim().is_empty() {
                    continue;
                }
                let x = (b.x as f32) * w_pt;
                let y = ((b.y + b.h * 0.82) as f32) * h_pt;
                let size = ((b.h as f32) * h_pt * 0.85).clamp(4.0, 144.0);
                items.push(VecItem::Text {
                    text: b.text.clone(),
                    x,
                    y,
                    font: FontSpec {
                        size,
                        ..FontSpec::default()
                    },
                    fill: invisible.clone(),
                    transform: Transform::IDENTITY,
                });
            }
            pages.pages.push(Page {
                content: Vector {
                    width: w_pt,
                    height: h_pt,
                    items,
                },
                notes: None,
            });
        }

        let pdf_val = ctx.to_format(Value::Pages(Arc::new(pages)), PDF)?;
        Ok(vec![Value::Bytes(pdf_val)])
    }
}

struct OcrDocTool;

impl Tool for OcrDocTool {
    fn id(&self) -> &'static str {
        "apple.ocr-doc"
    }
    fn summary(&self) -> &'static str {
        "OCR an image or scanned PDF with Apple Vision into a flowing document (DOCX, Markdown, HTML, TXT, PDF)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Doc), Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        OcrOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 40,
            memory: 64 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = OcrOpts::from_options(opts)?;
        let input = inputs
            .into_iter()
            .next()
            .ok_or_else(|| OxiError::usage("E-APPLE-INPUT", "apple.ocr-doc requires one input"))?;
        let results = run_ocr_pages(ctx, input, &opts, false)?;

        let mut blocks = Vec::new();
        for (i, r) in results.iter().enumerate() {
            if i > 0 {
                blocks.push(Block::PageBreak);
            }
            blocks.extend(blocks_to_doc_blocks(&r.blocks));
        }

        let doc = Doc {
            meta: Meta::default(),
            page: PageSetup::default(),
            blocks,
            header: Vec::new(),
            footer: Vec::new(),
            resources: Vec::new(),
            ..Doc::default()
        };
        Ok(vec![Value::Doc(Arc::new(doc))])
    }
}

struct RemoveBgTool;

impl Tool for RemoveBgTool {
    fn id(&self) -> &'static str {
        "apple.remove-bg"
    }
    fn summary(&self) -> &'static str {
        "Remove the background from an image using macOS Apple Vision Lift Subject (macOS 14+)"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Raster),
            Kind::Ir(IrKind::Raster),
            Role::Transform,
        )
    }
    fn options(&self) -> &'static OptionSchema {
        RemoveBgOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: false,
            time: 40,
            memory: 64 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = RemoveBgOpts::from_options(opts)?;
        let bg_rgb = parse_hex_rgb(&opts.background)?;
        let input = inputs.into_iter().next().ok_or_else(|| {
            OxiError::usage("E-APPLE-INPUT", "apple.remove-bg requires one image input")
        })?;
        let Value::Raster(raster) = input else {
            return Err(OxiError::unsupported(
                "E-APPLE-INPUT",
                "apple.remove-bg requires a raster image",
            ));
        };
        check_raster_limits(ctx, &raster)?;
        warn_first_frame(ctx, &raster, "apple.remove-bg");
        let mut rgba = raster_to_rgba8(&raster)?;
        let mask = ffi::foreground_mask_rgba(&rgba, raster.width, raster.height)?;
        let pixels = (raster.width as usize).saturating_mul(raster.height as usize);
        if mask.len() < pixels {
            return Err(OxiError::internal("foreground mask size mismatch"));
        }

        let max_mask = mask.iter().copied().max().unwrap_or(0);
        if max_mask == 0 {
            ctx.warn(
                "W-APPLE-NO-SUBJECT",
                "Apple Vision did not detect a foreground subject in this image",
            );
        }

        let cutoff = opts
            .threshold
            .map(|t| (t.clamp(0.0, 1.0) * 255.0).round() as u8);

        for (i, &m_raw) in mask.iter().take(pixels).enumerate() {
            let m = match cutoff {
                Some(th) => {
                    if m_raw >= th {
                        255
                    } else {
                        0
                    }
                }
                None => m_raw,
            };
            let base = i * 4;
            let orig_a = rgba[base + 3];
            let alpha = ((u16::from(orig_a) * u16::from(m) + 127) / 255) as u8;
            if let Some([br, bg, bb]) = bg_rgb {
                let inv = 255u16 - u16::from(alpha);
                let a16 = u16::from(alpha);
                rgba[base] =
                    ((u16::from(rgba[base]) * a16 + u16::from(br) * inv + 127) / 255) as u8;
                rgba[base + 1] =
                    ((u16::from(rgba[base + 1]) * a16 + u16::from(bg) * inv + 127) / 255) as u8;
                rgba[base + 2] =
                    ((u16::from(rgba[base + 2]) * a16 + u16::from(bb) * inv + 127) / 255) as u8;
                rgba[base + 3] = 255;
            } else {
                rgba[base + 3] = alpha;
            }
        }

        let mut out = Raster::still(raster.width, raster.height, PixelFormat::Rgba8, rgba);
        out.dpi = raster.dpi;
        if !ctx.strip_metadata {
            out.icc = raster.icc.clone();
            out.exif = raster.exif.clone();
            out.xmp = raster.xmp.clone();
        }
        Ok(vec![Value::Raster(Arc::new(out))])
    }
}

struct BarcodeTool;

impl Tool for BarcodeTool {
    fn id(&self) -> &'static str {
        "apple.barcode"
    }
    fn summary(&self) -> &'static str {
        "Detect QR codes and barcodes in an image using macOS Apple Vision"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Raster),
            Kind::Ir(IrKind::Data),
            Role::Inspect,
        )
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: false,
            time: 20,
            memory: 32 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let input = inputs.into_iter().next().ok_or_else(|| {
            OxiError::usage("E-APPLE-INPUT", "apple.barcode requires one image input")
        })?;
        let Value::Raster(raster) = input else {
            return Err(OxiError::unsupported(
                "E-APPLE-INPUT",
                "apple.barcode requires a raster image",
            ));
        };
        check_raster_limits(ctx, &raster)?;
        let rgba = raster_to_rgba8(&raster)?;
        let found = ffi::detect_barcodes_rgba(&rgba, raster.width, raster.height)?;
        let items: Vec<serde_json::Value> = found
            .iter()
            .map(|b| {
                json!({
                    "symbology": b.symbology,
                    "payload": b.payload,
                    "confidence": b.confidence,
                    "bbox": [b.x, b.y, b.w, b.h],
                })
            })
            .collect();
        let body = json!({
            "engine": "apple-vision",
            "count": items.len(),
            "barcodes": items,
        });
        Ok(vec![Value::from(Data::from(body))])
    }
}

struct DeskewTool;

impl Tool for DeskewTool {
    fn id(&self) -> &'static str {
        "apple.deskew"
    }
    fn summary(&self) -> &'static str {
        "Detect a photographed document and flatten it with perspective correction (macOS Vision + CoreImage)"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Raster),
            Kind::Ir(IrKind::Raster),
            Role::Transform,
        )
    }
    fn options(&self) -> &'static OptionSchema {
        DeskewOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Cropping and resampling lose information.
        Cost {
            lossy: true,
            time: 30,
            memory: 64 << 20,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = DeskewOpts::from_options(opts)?;
        let input = inputs.into_iter().next().ok_or_else(|| {
            OxiError::usage("E-APPLE-INPUT", "apple.deskew requires one image input")
        })?;
        let Value::Raster(raster) = input else {
            return Err(OxiError::unsupported(
                "E-APPLE-INPUT",
                "apple.deskew requires a raster image",
            ));
        };
        check_raster_limits(ctx, &raster)?;
        warn_first_frame(ctx, &raster, "apple.deskew");
        let rgba = raster_to_rgba8(&raster)?;
        let result = ffi::deskew_rgba(
            &rgba,
            raster.width,
            raster.height,
            opts.enhance,
            ctx.limits.max_pixels,
        )?;
        ctx.progress(1, 1, "frame");
        let flat = match result {
            ffi::Deskewed::NoDocument => {
                ctx.warn(
                    "W-APPLE-NO-DOCUMENT",
                    "no document rectangle was detected; the image is returned unchanged",
                );
                return Ok(vec![Value::Raster(raster)]);
            }
            ffi::Deskewed::Rectified(flat) => flat,
        };
        ctx.limits.check_pixels(flat.width, flat.height, 1)?;
        let mut out = Raster::still(flat.width, flat.height, PixelFormat::Rgba8, flat.rgba);
        out.dpi = raster.dpi;
        if !ctx.strip_metadata {
            // Pixel values stay in the input's colour space, so its profile still
            // applies; EXIF is dropped because its size and orientation tags no
            // longer describe the rectified page.
            out.icc = raster.icc.clone();
            out.xmp = raster.xmp.clone();
        }
        Ok(vec![Value::Raster(Arc::new(out))])
    }
}

struct DecodeHeicTool;

impl Tool for DecodeHeicTool {
    fn id(&self) -> &'static str {
        "apple.decode.heic"
    }
    fn summary(&self) -> &'static str {
        "Decode HEIC/HEIF images using macOS native ImageIO hardware acceleration"
    }
    fn signature(&self) -> Signature {
        Signature::decode(HEIC, IrKind::Raster)
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: false,
            time: 4,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let input = inputs.into_iter().next().ok_or_else(|| {
            OxiError::usage("E-APPLE-INPUT", "apple.decode.heic requires one HEIC input")
        })?;
        let Value::Bytes(blob) = input else {
            return Err(OxiError::unsupported(
                "E-APPLE-HEIC",
                "expected raw HEIC bytes",
            ));
        };
        ctx.limits.check_input(blob.data.len() as u64)?;
        let decoded = ffi::heic_decode(&blob.data, ctx.limits.max_pixels)?;
        let mut raster = Raster::still(
            decoded.width,
            decoded.height,
            PixelFormat::Rgba8,
            decoded.rgba,
        );
        if !ctx.strip_metadata {
            raster.dpi = decoded.dpi;
        }
        check_raster_limits(ctx, &raster)?;
        Ok(vec![Value::Raster(Arc::new(raster))])
    }
}

struct EncodeHeicTool;

impl Tool for EncodeHeicTool {
    fn id(&self) -> &'static str {
        "apple.encode.heic"
    }
    fn summary(&self) -> &'static str {
        "Encode raster images to HEIC using macOS native ImageIO hardware acceleration"
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Raster, HEIC)
    }
    fn options(&self) -> &'static OptionSchema {
        HeicEncodeOpts::schema()
    }
    fn stability(&self) -> Stability {
        Stability::Stable
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            lossy: true,
            time: 8,
            memory: 0,
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let opts = HeicEncodeOpts::from_options(opts)?;
        let input = inputs.into_iter().next().ok_or_else(|| {
            OxiError::usage(
                "E-APPLE-INPUT",
                "apple.encode.heic requires one raster input",
            )
        })?;
        let Value::Raster(raster) = input else {
            return Err(OxiError::unsupported(
                "E-APPLE-HEIC",
                "expected a raster image",
            ));
        };
        check_raster_limits(ctx, &raster)?;
        warn_first_frame(ctx, &raster, "apple.encode.heic");
        let rgba = raster_to_rgba8(&raster)?;
        let quality = (opts.quality as f32) / 100.0;
        let bytes = ffi::heic_encode(
            &rgba,
            raster.width,
            raster.height,
            quality,
            ctx.strip_metadata,
            raster.dpi,
        )?;
        Ok(vec![Value::Bytes(Blob::new(bytes, HEIC))])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use oxi_core::ErrorKind;

    #[test]
    fn parse_pages_handles_ranges_and_rejects_out_of_bounds() {
        assert_eq!(parse_pages("", 4).unwrap(), vec![1, 2, 3, 4]);
        assert_eq!(parse_pages("1,3-4", 4).unwrap(), vec![1, 3, 4]);
        assert!(parse_pages("0", 4).is_err());
        assert!(parse_pages("5", 4).is_err());
        assert!(parse_pages("3-1", 4).is_err());
        assert!(parse_pages("abc", 4).is_err());
    }

    #[test]
    fn parse_hex_rgb_validates_colors() {
        assert_eq!(parse_hex_rgb("").unwrap(), None);
        assert_eq!(parse_hex_rgb("#f27842").unwrap(), Some([0xf2, 0x78, 0x42]));
        assert_eq!(parse_hex_rgb("112233").unwrap(), Some([0x11, 0x22, 0x33]));
        assert!(parse_hex_rgb("#fff").is_err());
        assert!(parse_hex_rgb("#gggggg").is_err());
    }

    #[test]
    fn blocks_to_doc_groups_headings_and_paragraphs() {
        let obs = vec![
            VisionTextBlock {
                text: "Quarterly Report".into(),
                confidence: 0.99,
                x: 0.1,
                y: 0.05,
                w: 0.5,
                h: 0.08,
            },
            VisionTextBlock {
                text: "First line of body".into(),
                confidence: 0.98,
                x: 0.1,
                y: 0.20,
                w: 0.6,
                h: 0.03,
            },
            VisionTextBlock {
                text: "continued on next line.".into(),
                confidence: 0.97,
                x: 0.1,
                y: 0.24,
                w: 0.6,
                h: 0.03,
            },
            VisionTextBlock {
                text: "Second paragraph.".into(),
                confidence: 0.99,
                x: 0.1,
                y: 0.35,
                w: 0.4,
                h: 0.03,
            },
        ];
        let doc_blocks = blocks_to_doc_blocks(&obs);
        assert_eq!(doc_blocks.len(), 3);
        assert!(matches!(doc_blocks[0], Block::Heading { level: 1, .. }));
        assert!(matches!(doc_blocks[1], Block::Para { .. }));
        assert!(matches!(doc_blocks[2], Block::Para { .. }));
    }

    #[cfg(target_os = "macos")]
    fn default_opts(tool: &dyn Tool) -> Options {
        tool.options().resolve(&serde_json::Map::new()).unwrap()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_heic_encode_decode_round_trip_and_hostile_rejection() {
        let mut reg = Registry::new();
        register(&mut reg);
        let ctx = Ctx::new(Arc::new(reg));

        // 32x24 gradient RGBA image
        let w = 32u32;
        let h = 24u32;
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                rgba.extend_from_slice(&[(x * 8) as u8, (y * 10) as u8, 180, 255]);
            }
        }
        let raster = Raster::still(w, h, PixelFormat::Rgba8, rgba);
        let encoded = EncodeHeicTool
            .run(
                &ctx,
                vec![Value::Raster(Arc::new(raster))],
                &default_opts(&EncodeHeicTool),
            )
            .unwrap();
        let Value::Bytes(blob) = &encoded[0] else {
            panic!("expected HEIC bytes");
        };
        assert_eq!(blob.format, Some(HEIC));
        assert!(blob.data.len() > 64);
        assert_eq!(&blob.data[4..8], b"ftyp");

        let decoded = DecodeHeicTool
            .run(&ctx, encoded, &Options::default())
            .unwrap();
        let Value::Raster(out) = &decoded[0] else {
            panic!("expected Raster");
        };
        assert_eq!((out.width, out.height), (w, h));
        assert_eq!(out.format, PixelFormat::Rgba8);

        // Hostile / garbage bytes must error cleanly without panicking
        let err = DecodeHeicTool
            .run(
                &ctx,
                vec![Value::Bytes(Blob::new(b"not a heic file".to_vec(), HEIC))],
                &Options::default(),
            )
            .unwrap_err();
        assert_eq!(err.code, "E-APPLE-HEIC-CORRUPT");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_vision_remove_bg_and_barcode_do_not_panic_on_blank_or_synthetic() {
        let mut reg = Registry::new();
        register(&mut reg);
        let ctx = Ctx::new(Arc::new(reg));

        // 128x128 synthetic image: light background with a dark centered square
        let w = 128u32;
        let h = 128u32;
        let mut rgba = vec![245u8; (w * h * 4) as usize];
        for y in 32..96 {
            for x in 32..96 {
                let idx = ((y * w + x) * 4) as usize;
                rgba[idx] = 30;
                rgba[idx + 1] = 40;
                rgba[idx + 2] = 60;
                rgba[idx + 3] = 255;
            }
        }
        let raster = Arc::new(Raster::still(w, h, PixelFormat::Rgba8, rgba));

        // Remove background executes cleanly and preserves dimensions
        let matted = RemoveBgTool
            .run(
                &ctx,
                vec![Value::Raster(raster.clone())],
                &default_opts(&RemoveBgTool),
            )
            .unwrap();
        let Value::Raster(out) = &matted[0] else {
            panic!("expected Raster");
        };
        assert_eq!((out.width, out.height), (w, h));
        assert_eq!(out.format, PixelFormat::Rgba8);

        // Barcode detector runs cleanly and returns valid JSON
        let bc = BarcodeTool
            .run(&ctx, vec![Value::Raster(raster)], &Options::default())
            .unwrap();
        let Value::Data(data) = &bc[0] else {
            panic!("expected Data");
        };
        let Data::Object(fields) = data.as_ref() else {
            panic!("expected Data::Object");
        };
        assert!(
            fields
                .iter()
                .any(|(k, v)| k == "engine" && *v == Data::String("apple-vision".into()))
        );
        assert!(
            fields
                .iter()
                .any(|(k, v)| k == "barcodes" && matches!(v, Data::Array(_)))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_hostile_pdf_returns_error_not_panic() {
        let mut reg = Registry::new();
        register(&mut reg);
        let ctx = Ctx::new(Arc::new(reg));
        let err = OcrInspectTool
            .run(
                &ctx,
                vec![Value::Bytes(Blob::new(b"%PDF-1.7\ngarbage".to_vec(), PDF))],
                &default_opts(&OcrInspectTool),
            )
            .unwrap_err();
        assert!(err.code.starts_with("E-APPLE-PDF"), "{err:?}");
    }

    // ------------------------------------------------------------ real Apple tests

    #[cfg(target_os = "macos")]
    #[derive(Default)]
    struct Warnings(std::sync::Mutex<Vec<String>>);

    #[cfg(target_os = "macos")]
    impl oxi_core::Reporter for Warnings {
        fn emit(&self, event: oxi_core::Event) {
            if let oxi_core::Event::Warning { code, .. } = event {
                self.0.lock().unwrap().push(code);
            }
        }
    }

    #[cfg(target_os = "macos")]
    impl Warnings {
        fn codes(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    #[cfg(target_os = "macos")]
    fn test_ctx() -> (Ctx, Arc<Warnings>) {
        let mut reg = Registry::new();
        register(&mut reg);
        let mut ctx = Ctx::new(Arc::new(reg));
        let warnings = Arc::new(Warnings::default());
        ctx.reporter = warnings.clone();
        (ctx, warnings)
    }

    #[cfg(target_os = "macos")]
    fn opts_with(tool: &dyn Tool, pairs: serde_json::Value) -> Options {
        let serde_json::Value::Object(map) = pairs else {
            panic!("expected a JSON object");
        };
        tool.options().resolve(&map).unwrap()
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    fn data_json(values: &[Value]) -> serde_json::Value {
        let Value::Data(data) = &values[0] else {
            panic!("expected Data, got {:?}", values[0]);
        };
        serde_json::Value::from(data.as_ref().clone())
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    fn assert_unit_bbox(bbox: &serde_json::Value) {
        let b: Vec<f64> = bbox
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect();
        assert_eq!(b.len(), 4, "bbox must be [x, y, w, h]: {bbox}");
        for v in &b {
            assert!((0.0..=1.0).contains(v), "bbox value outside [0, 1]: {bbox}");
        }
        assert!(b[2] > 0.0 && b[3] > 0.0, "bbox must have area: {bbox}");
        assert!(
            b[0] + b[2] <= 1.0 + 1e-6,
            "bbox overflows right edge: {bbox}"
        );
        assert!(
            b[1] + b[3] <= 1.0 + 1e-6,
            "bbox overflows bottom edge: {bbox}"
        );
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn macos_barcode_decodes_real_qr_code() {
        let (ctx, _) = test_ctx();
        let (rgba, w, h) = ffi::testsupport::qr_rgba("https://oxibench.dev", 8).unwrap();
        let raster = Raster::still(w, h, PixelFormat::Rgba8, rgba);
        let out = BarcodeTool
            .run(
                &ctx,
                vec![Value::Raster(Arc::new(raster))],
                &Options::default(),
            )
            .unwrap();
        let body = data_json(&out);
        assert_eq!(body["count"], 1, "{body}");
        let code = &body["barcodes"][0];
        assert_eq!(code["symbology"], "QR", "{body}");
        assert_eq!(code["payload"], "https://oxibench.dev", "{body}");
        assert_unit_bbox(&code["bbox"]);
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn macos_ocr_recognizes_rendered_text_with_normalized_boxes() {
        let (ctx, _) = test_ctx();
        let (w, h) = (900u32, 160u32);
        let rgba = ffi::testsupport::text_rgba("OXIBENCH READS TEXT", w, h, 64.0).unwrap();
        let raster = Raster::still(w, h, PixelFormat::Rgba8, rgba);
        let out = OcrInspectTool
            .run(
                &ctx,
                vec![Value::Raster(Arc::new(raster))],
                &default_opts(&OcrInspectTool),
            )
            .unwrap();
        let body = data_json(&out);
        assert_eq!(body["engine"], "apple-vision");
        assert_eq!(body["page_count"], 1);
        let text = body["text"].as_str().unwrap().to_uppercase();
        assert!(text.contains("OXIBENCH"), "OCR text was {text:?}");
        assert!(text.contains("TEXT"), "OCR text was {text:?}");
        let page = &body["pages"][0];
        assert_eq!(page["width"], w);
        assert_eq!(page["height"], h);
        let blocks = page["blocks"].as_array().unwrap();
        assert!(!blocks.is_empty());
        for block in blocks {
            assert_unit_bbox(&block["bbox"]);
            let conf = block["confidence"].as_f64().unwrap();
            assert!((0.0..=1.0).contains(&conf));
        }
        // The line is drawn across the vertical middle and starts near the left edge.
        let first = blocks[0]["bbox"].as_array().unwrap();
        let (x, y, bh) = (
            first[0].as_f64().unwrap(),
            first[1].as_f64().unwrap(),
            first[3].as_f64().unwrap(),
        );
        assert!(x < 0.2, "text should start near the left edge, x = {x}");
        let mid = y + bh / 2.0;
        assert!((0.25..=0.75).contains(&mid), "text centre y = {mid}");
    }

    /// A 640x480 photo of a white page lying skewed on a dark desk, with a black
    /// marker in the page's top-left corner and dark text lines below it.
    #[cfg(target_os = "macos")]
    fn skewed_page_photo() -> Raster {
        let (w, h) = (640u32, 480u32);
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                let t = ((x * 7 + y * 13) % 9) as u8;
                rgba.extend_from_slice(&[34 + t, 36 + t, 40 + t, 255]);
            }
        }
        // Page corners in pixel space (top-left origin): TL, TR, BR, BL.
        let c = [
            (150.0, 70.0),
            (520.0, 110.0),
            (480.0, 420.0),
            (110.0, 390.0),
        ];
        let steps = 1200;
        for j in 0..=steps {
            let v = f64::from(j) / f64::from(steps);
            for i in 0..=steps {
                let u = f64::from(i) / f64::from(steps);
                let top = (
                    c[0].0 + (c[1].0 - c[0].0) * u,
                    c[0].1 + (c[1].1 - c[0].1) * u,
                );
                let bot = (
                    c[3].0 + (c[2].0 - c[3].0) * u,
                    c[3].1 + (c[2].1 - c[3].1) * u,
                );
                let px = (top.0 + (bot.0 - top.0) * v) as u32;
                let py = (top.1 + (bot.1 - top.1) * v) as u32;
                let marker = (0.06..0.2).contains(&u) && (0.06..0.2).contains(&v);
                let line =
                    (0.3..0.9).contains(&v) && (v * 12.5).fract() < 0.3 && (0.1..0.9).contains(&u);
                let g = if marker || line { 15 } else { 248 };
                let idx = ((py * w + px) * 4) as usize;
                rgba[idx..idx + 4].copy_from_slice(&[g, g, g, 255]);
            }
        }
        Raster::still(w, h, PixelFormat::Rgba8, rgba)
    }

    #[cfg(target_os = "macos")]
    fn mean_luma(r: &Raster, x0: u32, y0: u32, x1: u32, y1: u32) -> f64 {
        let data = &r.frames[0].data;
        let mut sum = 0.0;
        let mut n = 0.0;
        for y in y0..y1 {
            for x in x0..x1 {
                let i = ((y * r.width + x) * 4) as usize;
                sum += (f64::from(data[i]) + f64::from(data[i + 1]) + f64::from(data[i + 2])) / 3.0;
                n += 1.0;
            }
        }
        sum / n
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_deskew_rectifies_skewed_page_and_respects_limits() {
        let (mut ctx, warnings) = test_ctx();
        let photo = Arc::new(skewed_page_photo());
        let input_pixels = u64::from(photo.width) * u64::from(photo.height);
        ctx.limits.max_pixels = input_pixels;

        let out = DeskewTool
            .run(
                &ctx,
                vec![Value::Raster(photo.clone())],
                &default_opts(&DeskewTool),
            )
            .unwrap();
        let Value::Raster(flat) = &out[0] else {
            panic!("expected Raster");
        };
        assert!(
            !warnings.codes().iter().any(|c| c == "W-APPLE-NO-DOCUMENT"),
            "document should be detected: {:?}",
            warnings.codes()
        );
        assert_eq!(flat.format, PixelFormat::Rgba8);
        assert_eq!(flat.frames.len(), 1);
        assert_eq!(
            flat.frames[0].data.len(),
            (flat.width * flat.height * 4) as usize
        );
        assert!(u64::from(flat.width) * u64::from(flat.height) <= ctx.limits.max_pixels);
        assert_ne!((flat.width, flat.height), (photo.width, photo.height));
        // The page edges are ~370 px wide and ~320 px tall.
        assert!((300..=460).contains(&flat.width), "width {}", flat.width);
        assert!((260..=400).contains(&flat.height), "height {}", flat.height);
        // Mostly white page, dark desk cropped away.
        let (fw, fh) = (flat.width, flat.height);
        assert!(mean_luma(flat, 0, 0, fw, fh) > 140.0);
        // The marker lands top-left, upright and unmirrored.
        let tl = mean_luma(flat, fw / 20, fh / 20, fw / 5, fh / 5);
        let tr = mean_luma(flat, fw * 4 / 5, fh / 20, fw * 19 / 20, fh / 5);
        let bl = mean_luma(flat, fw / 20, fh * 4 / 5, fw / 5, fh * 19 / 20);
        assert!(tl < 100.0, "marker should be dark at top-left: {tl}");
        assert!(tr > 180.0, "top-right should be paper: {tr}");
        assert!(
            bl > tl + 60.0,
            "bottom-left should be lighter than marker: {bl}"
        );

        // The enhance pass keeps the geometry and brightens the paper.
        let enhanced = DeskewTool
            .run(
                &ctx,
                vec![Value::Raster(photo.clone())],
                &opts_with(&DeskewTool, json!({ "enhance": true })),
            )
            .unwrap();
        let Value::Raster(bright) = &enhanced[0] else {
            panic!("expected Raster");
        };
        assert_eq!((bright.width, bright.height), (fw, fh));
        assert!(mean_luma(bright, fw * 4 / 5, fh / 20, fw * 19 / 20, fh / 5) >= tr - 1.0);

        // A pixel budget below the input size is refused before any native work.
        ctx.limits.max_pixels = input_pixels / 4;
        let err = DeskewTool
            .run(&ctx, vec![Value::Raster(photo)], &default_opts(&DeskewTool))
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Limit, "{err:?}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_deskew_passes_through_when_no_document() {
        let (ctx, warnings) = test_ctx();
        let (w, h) = (200u32, 150u32);
        let flat = Arc::new(Raster::still(
            w,
            h,
            PixelFormat::Rgb8,
            vec![128u8; (w * h * 3) as usize],
        ));
        let out = DeskewTool
            .run(
                &ctx,
                vec![Value::Raster(flat.clone())],
                &default_opts(&DeskewTool),
            )
            .unwrap();
        let Value::Raster(same) = &out[0] else {
            panic!("expected Raster");
        };
        assert!(
            Arc::ptr_eq(same, &flat),
            "input must pass through unchanged"
        );
        assert_eq!(warnings.codes(), vec!["W-APPLE-NO-DOCUMENT".to_string()]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_deskew_rejects_empty_and_hostile_rasters() {
        let (ctx, _) = test_ctx();
        let opts = default_opts(&DeskewTool);

        let empty = Raster::still(0, 0, PixelFormat::Rgba8, Vec::new());
        let err = DeskewTool
            .run(&ctx, vec![Value::Raster(Arc::new(empty))], &opts)
            .unwrap_err();
        assert_eq!(err.code, "E-APPLE-EMPTY");
        assert_eq!(err.kind, ErrorKind::Corrupt);

        let short = Raster::still(100, 100, PixelFormat::Rgba8, vec![0u8; 10]);
        let err = DeskewTool
            .run(&ctx, vec![Value::Raster(Arc::new(short))], &opts)
            .unwrap_err();
        assert_eq!(err.code, "E-APPLE-RASTER");

        let huge = Raster::still(u32::MAX, u32::MAX, PixelFormat::Rgba8, vec![0u8; 16]);
        let err = DeskewTool
            .run(&ctx, vec![Value::Raster(Arc::new(huge))], &opts)
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Limit);

        let err = DeskewTool
            .run(
                &ctx,
                vec![Value::Bytes(Blob::new(b"not pixels".to_vec(), HEIC))],
                &opts,
            )
            .unwrap_err();
        assert_eq!(err.code, "E-APPLE-INPUT");

        assert!(DeskewTool.run(&ctx, Vec::new(), &opts).is_err());
    }

    /// 40x20: left half red, right half blue.
    #[cfg(target_os = "macos")]
    fn red_blue_halves() -> (Vec<u8>, u32, u32) {
        let (w, h) = (40u32, 20u32);
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..h {
            for x in 0..w {
                if x < w / 2 {
                    rgba.extend_from_slice(&[230, 20, 20, 255]);
                } else {
                    rgba.extend_from_slice(&[20, 20, 230, 255]);
                }
            }
        }
        (rgba, w, h)
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    fn px(r: &Raster, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * r.width + x) * 4) as usize;
        let d = &r.frames[0].data;
        [d[i], d[i + 1], d[i + 2], d[i + 3]]
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    fn is_red(p: [u8; 4]) -> bool {
        p[0] > 150 && p[2] < 100
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    fn is_blue(p: [u8; 4]) -> bool {
        p[2] > 150 && p[0] < 100
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn macos_heic_decode_applies_exif_orientation() {
        let (ctx, _) = test_ctx();
        let (rgba, w, h) = red_blue_halves();
        let decode = |orientation: u32| -> Arc<Raster> {
            let heic = ffi::testsupport::heic_oriented(&rgba, w, h, orientation).unwrap();
            let out = DecodeHeicTool
                .run(
                    &ctx,
                    vec![Value::Bytes(Blob::new(heic, HEIC))],
                    &Options::default(),
                )
                .unwrap();
            let Value::Raster(r) = &out[0] else {
                panic!("expected Raster");
            };
            r.clone()
        };

        // 1: stored upright.
        let r = decode(1);
        assert_eq!((r.width, r.height), (w, h));
        assert!(is_red(px(&r, 5, 10)) && is_blue(px(&r, 35, 10)));

        // 6: rotate 90 degrees clockwise to display, the iPhone portrait case.
        let r = decode(6);
        assert_eq!((r.width, r.height), (h, w), "portrait must decode upright");
        assert!(is_red(px(&r, 10, 5)), "{:?}", px(&r, 10, 5));
        assert!(is_blue(px(&r, 10, 35)), "{:?}", px(&r, 10, 35));

        // 8: rotate 90 degrees counter-clockwise.
        let r = decode(8);
        assert_eq!((r.width, r.height), (h, w));
        assert!(is_blue(px(&r, 10, 5)) && is_red(px(&r, 10, 35)));

        // 3: rotate 180 degrees.
        let r = decode(3);
        assert_eq!((r.width, r.height), (w, h));
        assert!(is_blue(px(&r, 5, 10)) && is_red(px(&r, 35, 10)));

        // 2: mirror horizontally.
        let r = decode(2);
        assert!(is_blue(px(&r, 5, 10)) && is_red(px(&r, 35, 10)));
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn macos_heic_header_pixel_limit_is_enforced_before_decode() {
        let (mut ctx, _) = test_ctx();
        let (rgba, w, h) = red_blue_halves();
        let heic = ffi::testsupport::heic_oriented(&rgba, w, h, 6).unwrap();
        ctx.limits.max_pixels = u64::from(w * h) - 1;
        let err = DecodeHeicTool
            .run(
                &ctx,
                vec![Value::Bytes(Blob::new(heic, HEIC))],
                &Options::default(),
            )
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Limit, "{err:?}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_heic_dpi_round_trips_and_strip_metadata_drops_it() {
        let (mut ctx, _) = test_ctx();
        let (rgba, w, h) = red_blue_halves();
        let mut raster = Raster::still(w, h, PixelFormat::Rgba8, rgba);
        raster.dpi = Some((300.0, 300.0));
        let raster = Arc::new(raster);
        let opts = default_opts(&EncodeHeicTool);

        let encoded = EncodeHeicTool
            .run(&ctx, vec![Value::Raster(raster.clone())], &opts)
            .unwrap();
        let decoded = DecodeHeicTool
            .run(&ctx, encoded, &Options::default())
            .unwrap();
        let Value::Raster(out) = &decoded[0] else {
            panic!("expected Raster");
        };
        assert_eq!(out.dpi, Some((300.0, 300.0)));

        ctx.strip_metadata = true;
        let encoded = EncodeHeicTool
            .run(&ctx, vec![Value::Raster(raster)], &opts)
            .unwrap();
        ctx.strip_metadata = false;
        let decoded = DecodeHeicTool
            .run(&ctx, encoded, &Options::default())
            .unwrap();
        let Value::Raster(out) = &decoded[0] else {
            panic!("expected Raster");
        };
        assert_ne!(out.dpi, Some((300.0, 300.0)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_pdf_render_scales_above_72_dpi_edge_to_edge() {
        // Minimal valid 1-page 100x100pt PDF filled solid blue (0 0 1 rg 0 0 100 100 re f).
        let stream = b"0 0 1 rg 0 0 100 100 re f\n";
        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n");
        let mut offsets = vec![0usize];
        let mut push_obj = |body: &[u8]| {
            offsets.push(pdf.len());
            pdf.extend_from_slice(body);
        };
        push_obj(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        push_obj(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
        push_obj(b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>\nendobj\n");
        let mut obj4 = format!("4 0 obj\n<< /Length {} >>\nstream\n", stream.len()).into_bytes();
        obj4.extend_from_slice(stream);
        obj4.extend_from_slice(b"endstream\nendobj\n");
        push_obj(&obj4);
        let xref = pdf.len();
        pdf.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes(),
        );
        for off in offsets.iter().skip(1) {
            pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                offsets.len()
            )
            .as_bytes(),
        );

        let page = ffi::render_pdf_page(&pdf, 1, 144.0, 1_000_000).unwrap();
        assert_eq!((page.width, page.height), (200, 200));
        // If CTM failed to scale above 72 dpi, corner (2, 2) would be white margin (255, 255, 255).
        let corner = (2 * 200 + 2) * 4;
        assert!(
            page.rgba[corner] < 30 && page.rgba[corner + 1] < 30 && page.rgba[corner + 2] > 220,
            "corner pixel was not blue (page did not scale to 144 dpi): {:?}",
            &page.rgba[corner..corner + 4]
        );
    }
}
