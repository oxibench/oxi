//! Feed hostile bytes into each parser family with tight resource limits.
//!
//! Errors are ignored. A panic is a bug. Callers that want a test assertion
//! wrap the call in `catch_unwind`.

use oxi_core::format::{
    AAC, AGE, BMP, BZ2, CSV, DOCX, EPUB, FLAC, GIF, GZ, HTML, ICO, JPEG, JSON, MARKDOWN, MKV, MP3,
    MP4, NDJSON, ODP, ODS, ODT, OGG, PNG, PPTX, QOI, RTF, SEVENZ, SVG, TAR, TGZ, TIFF, TOML, TTF,
    TXT, WAV, WEBM, WEBP, WOFF, WOFF2, XLSX, XML, XZ, YAML, ZIP, ZSTD,
};
use oxi_core::probe::{Detection, ProbeReport};
use oxi_core::{Blob, Bytes, Ctx, FormatId, Limits, Registry};
use serde_json::Map;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

/// Largest input a target will look at. Matches the fuzz limit below.
const MAX_INPUT: usize = 1_048_576;

/// Recipe text is capped so a multi-megabyte YAML document cannot dominate one sample.
const MAX_RECIPE: usize = 8 * 1024;
const MAX_FILTER: usize = 32 * 1024;

/// Limits used for every fuzz and smoke-fuzz call. Tighter than the library
/// defaults so a sample cannot exhaust memory. `max_ratio` is 32 (the library
/// default is 100) so alias bombs and zip bombs stop even sooner.
pub fn tight_limits() -> Limits {
    Limits {
        max_input_bytes: MAX_INPUT as u64,
        max_pixels: 4_000_000,
        max_pages: 100,
        max_entries: 1000,
        max_depth: 32,
        max_decompressed_bytes: 4_000_000,
        max_ratio: 32,
        timeout_ms: 2_000,
    }
}

fn cap(data: &[u8]) -> &[u8] {
    let n = data.len().min(MAX_INPUT);
    &data[..n]
}

fn fresh(reg: &Arc<Registry>) -> Ctx {
    let mut ctx = Ctx::new(Arc::clone(reg));
    ctx.limits = tight_limits();
    ctx.deterministic = true;
    ctx.now_epoch = 1_700_000_000;
    let started = Instant::now();
    ctx.deadline = Some(Arc::new(move || {
        started.elapsed() >= Duration::from_millis(ctx_budget_ms())
    }));
    ctx
}

fn ctx_budget_ms() -> u64 {
    2_000
}

macro_rules! family {
    ($name:ident => $($register:path),+ $(,)?) => {
        fn $name() -> &'static Arc<Registry> {
            static REG: OnceLock<Arc<Registry>> = OnceLock::new();
            REG.get_or_init(|| {
                let mut reg = Registry::new();
                oxi_detect::register(&mut reg);
                $($register(&mut reg);)+
                Arc::new(reg)
            })
        }
    };
}

family!(pdf_reg => oxi_pdf::register);
family!(image_reg => oxi_image::register);
family!(office_reg => oxi_office::register);
family!(slides_reg => oxi_slides::register);
family!(sheet_reg => oxi_sheet::register);
family!(archive_reg => oxi_archive::register);
family!(data_reg => oxi_data::register);
family!(font_reg => oxi_font::register);
family!(crypto_reg => oxi_crypto::register);
family!(text_reg => oxi_text::register);
family!(audio_reg => oxi_audio::register);
family!(video_reg => oxi_video::register);

fn probe_as(ctx: &Ctx, data: &[u8], format: FormatId, name: &str) {
    let Some(prober) = ctx.registry.prober_for(format) else {
        return;
    };
    let blob = Blob::new(Bytes::copy_from_slice(data), format).named(name);
    let detection = Detection {
        format,
        confidence: 1.0,
        ext_mismatch: false,
    };
    let mut report = ProbeReport::new(detection, data.len() as u64);
    let _ = std::hint::black_box(prober.probe(ctx, &blob, &mut report));
    std::hint::black_box(report.flags);
}

fn run_tool(ctx: &Ctx, data: &[u8], format: FormatId, name: &str, id: &str) {
    run_tool_with(ctx, data, format, name, id, &Map::new());
}

fn run_tool_with(
    ctx: &Ctx,
    data: &[u8],
    format: FormatId,
    name: &str,
    id: &str,
    raw: &Map<String, serde_json::Value>,
) {
    let Some(tool) = ctx.registry.get(id) else {
        return;
    };
    let Ok(opts) = tool.options().resolve_lenient(raw) else {
        return;
    };
    let blob = Blob::new(Bytes::copy_from_slice(data), format).named(name);
    let _ = std::hint::black_box(tool.run(ctx, vec![oxi_core::Value::Bytes(blob)], &opts));
}

fn codecs(reg: &Arc<Registry>, data: &[u8], rows: &[(&str, FormatId, &str)], extra: &[&str]) {
    let data = cap(data);
    for (decode, format, name) in rows {
        let ctx = fresh(reg);
        probe_as(&ctx, data, *format, name);
        if !decode.is_empty() {
            run_tool(&ctx, data, *format, name, decode);
        }
        for id in extra {
            let ctx = fresh(reg);
            run_tool(&ctx, data, *format, name, id);
        }
    }
}

/// Magic bytes, container inspection and text sniffing.
pub fn detect(data: &[u8]) {
    let data = cap(data);
    let _ = std::hint::black_box(oxi_detect::sniff(data));
    let names = [
        None,
        Some("x.bin"),
        Some("x.pdf"),
        Some("x.png"),
        Some("x.jpg"),
        Some("x.gif"),
        Some("x.zip"),
        Some("x.tar.gz"),
        Some("x.json"),
        Some("x.yaml"),
        Some("x.xml"),
        Some("x.html"),
        Some("x.csv"),
        Some("x.md"),
        Some("x.docx"),
        Some("x.xlsx"),
        Some("x.pptx"),
        Some("x.wav"),
        Some("x.mp4"),
        Some("x.ttf"),
        Some("x.age"),
        Some("x.txt"),
    ];
    for name in names {
        let _ = std::hint::black_box(oxi_detect::detect(data, name));
    }
}

/// Filter-string grammar and the YAML/JSON recipe parser.
pub fn pipeline(data: &[u8]) {
    let data = cap(data);
    let filter_n = data.len().min(MAX_FILTER);
    let recipe_n = data.len().min(MAX_RECIPE);
    let filter = String::from_utf8_lossy(&data[..filter_n]);
    let recipe = String::from_utf8_lossy(&data[..recipe_n]);
    let _ = std::hint::black_box(oxi_core::Pipeline::from_filter(&filter));
    let _ = std::hint::black_box(oxi_core::Pipeline::from_recipe(&recipe));
}

/// PDF probe, decode, metadata and text extraction.
pub fn pdf(data: &[u8]) {
    codecs(
        pdf_reg(),
        data,
        &[("pdf.decode.doc", oxi_core::format::PDF, "a.pdf")],
        &["pdf.metadata", "pdf.extract-text"],
    );
}

/// Image probe, decode, and raster-to-SVG trace for every codec in the family.
pub fn image(data: &[u8]) {
    let reg = image_reg();
    codecs(
        reg,
        data,
        &[
            ("image.decode.png", PNG, "a.png"),
            ("image.decode.jpeg", JPEG, "a.jpg"),
            ("image.decode.gif", GIF, "a.gif"),
            ("image.decode.webp", WEBP, "a.webp"),
            ("image.decode.bmp", BMP, "a.bmp"),
            ("image.decode.tiff", TIFF, "a.tiff"),
            ("image.decode.ico", ICO, "a.ico"),
            ("image.decode.qoi", QOI, "a.qoi"),
            ("image.decode.svg", SVG, "a.svg"),
        ],
        &[],
    );
    // Also exercise `image.trace` (VTracer) on decoded small rasters so
    // degenerate pixel buffers (1x1, all-transparent, sparse) are fuzzed.
    let capped = cap(data);
    if let (Some(dec), Some(trace)) = (reg.get("image.decode.png"), reg.get("image.trace")) {
        let ctx = fresh(reg);
        let blob = Blob::new(Bytes::copy_from_slice(capped), PNG).named("a.png");
        if let Ok(dec_opts) = dec.options().resolve_lenient(&Map::new())
            && let Ok(vals) = dec.run(&ctx, vec![oxi_core::Value::Bytes(blob)], &dec_opts)
            && let Some(oxi_core::Value::Raster(r)) = vals.first()
            && u64::from(r.width).saturating_mul(u64::from(r.height)) <= 16_384
            && let Ok(trace_opts) = trace.options().resolve_lenient(&Map::new())
        {
            let _ = std::hint::black_box(trace.run(&ctx, vals, &trace_opts));
        }
    }
}

/// Office document probe and decode.
pub fn office(data: &[u8]) {
    codecs(
        office_reg(),
        data,
        &[
            ("office.decode.docx", DOCX, "a.docx"),
            ("office.decode.odt", ODT, "a.odt"),
            ("office.decode.rtf", RTF, "a.rtf"),
            ("office.decode.html", HTML, "a.html"),
            ("office.decode.markdown", MARKDOWN, "a.md"),
            ("office.decode.epub", EPUB, "a.epub"),
        ],
        &[],
    );
}

/// Presentation probe and decode.
pub fn slides(data: &[u8]) {
    codecs(
        slides_reg(),
        data,
        &[
            ("slides.decode.pptx", PPTX, "a.pptx"),
            ("slides.decode.odp", ODP, "a.odp"),
        ],
        &[],
    );
}

/// Spreadsheet probe and decode.
pub fn sheet(data: &[u8]) {
    codecs(
        sheet_reg(),
        data,
        &[
            ("sheet.decode.csv", CSV, "a.csv"),
            ("sheet.decode.xlsx", XLSX, "a.xlsx"),
            ("sheet.decode.ods", ODS, "a.ods"),
        ],
        &[],
    );
}

/// Archive probe, decode, list and extract.
pub fn archive(data: &[u8]) {
    codecs(
        archive_reg(),
        data,
        &[
            ("archive.decode.zip", ZIP, "a.zip"),
            ("archive.decode.tar", TAR, "a.tar"),
            ("archive.decode.gz", GZ, "a.gz"),
            ("archive.decode.bz2", BZ2, "a.bz2"),
            ("archive.decode.xz", XZ, "a.xz"),
            ("archive.decode.zstd", ZSTD, "a.zst"),
            ("archive.decode.7z", SEVENZ, "a.7z"),
            ("archive.decode.tgz", TGZ, "a.tar.gz"),
        ],
        &["archive.list", "archive.extract"],
    );
}

/// Structured-data probe and decode.
pub fn data(data: &[u8]) {
    codecs(
        data_reg(),
        data,
        &[
            ("data.decode.json", JSON, "a.json"),
            ("data.decode.yaml", YAML, "a.yaml"),
            ("data.decode.toml", TOML, "a.toml"),
            ("data.decode.xml", XML, "a.xml"),
            ("data.decode.ndjson", NDJSON, "a.ndjson"),
        ],
        &[],
    );
}

/// Font probe and inspect.
pub fn font(data: &[u8]) {
    codecs(
        font_reg(),
        data,
        &[
            ("", TTF, "a.ttf"),
            ("", oxi_core::format::OTF, "a.otf"),
            ("", WOFF, "a.woff"),
            ("", WOFF2, "a.woff2"),
        ],
        &["font.inspect"],
    );
    // Subsetting walks glyph outlines (TrueType and CFF), so give it text.
    let data = cap(data);
    let mut raw = Map::new();
    raw.insert("text".into(), serde_json::Value::from("Hello, fi 0"));
    raw.insert("ignore_fstype".into(), serde_json::Value::from(true));
    for (format, name) in [(TTF, "a.ttf"), (oxi_core::format::OTF, "a.otf")] {
        let ctx = fresh(font_reg());
        run_tool_with(&ctx, data, format, name, "font.subset", &raw);
    }
}

/// Age header probe and decrypt (errors are expected without a key).
pub fn crypto(data: &[u8]) {
    codecs(
        crypto_reg(),
        data,
        &[("", AGE, "a.age")],
        &["crypto.decrypt"],
    );
}

/// Encoding detection and conversion.
pub fn text(data: &[u8]) {
    codecs(
        text_reg(),
        data,
        &[("", TXT, "a.txt")],
        &["text.encoding-detect", "text.encoding-convert"],
    );
}

/// Audio probe and decode.
pub fn audio(data: &[u8]) {
    codecs(
        audio_reg(),
        data,
        &[
            ("audio.decode.wav", WAV, "a.wav"),
            ("audio.decode.flac", FLAC, "a.flac"),
            ("audio.decode.ogg", OGG, "a.ogg"),
            ("audio.decode.mp3", MP3, "a.mp3"),
            ("audio.decode.aac", AAC, "a.aac"),
        ],
        &[],
    );
}

/// Video probe and decode (containers, plus GIF frame import).
pub fn video(data: &[u8]) {
    codecs(
        video_reg(),
        data,
        &[("", MP4, "a.mp4"), ("", WEBM, "a.webm"), ("", MKV, "a.mkv")],
        &["video.metadata", "video.extract-frames", "video.thumbnail"],
    );
    let data = cap(data);
    let ctx = fresh(video_reg());
    run_tool(&ctx, data, GIF, "a.gif", "video.from-gif");
}

/// Every parser the smoke test must drive, in fuzz-target order.
pub static PARSERS: &[(&str, fn(&[u8]))] = &[
    ("detect", detect),
    ("pipeline", pipeline),
    ("pdf", pdf),
    ("image", image),
    ("office", office),
    ("slides", slides),
    ("sheet", sheet),
    ("archive", archive),
    ("data", data),
    ("font", font),
    ("crypto", crypto),
    ("text", text),
    ("audio", audio),
    ("video", video),
];
