//! Human labels, sizes, badges and status pills.
//!
//! The workbench shows these instead of registry ids. Nothing here touches a file.

use oxi::Family;

/// How a notice is coloured. Success is never the danger colour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum NoticeLevel {
    /// The run finished. Renders as `.ob-status--clean`.
    #[default]
    Success,
    /// A non-fatal problem. Renders as `.ob-status--warn`.
    Warning,
    /// The run failed. Renders as `.ob-status--danger`.
    Error,
}

impl NoticeLevel {
    /// Status classes from the brand kit.
    pub fn class(self) -> &'static str {
        match self {
            Self::Success => "ob-status ob-status--clean",
            Self::Warning => "ob-status ob-status--warn",
            Self::Error => "ob-status ob-status--danger",
        }
    }
}

/// `2.5 MB` style size. Units are powers of 1024. Bytes under 1024 stay whole.
pub fn format_bytes(bytes: u64) -> String {
    const STEP: f64 = 1024.0;
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64;
    let mut unit = 0u8;
    while value >= STEP && unit < 4 {
        value /= STEP;
        unit += 1;
    }
    let name = match unit {
        1 => "KB",
        2 => "MB",
        3 => "GB",
        4 => "TB",
        _ => "B",
    };
    format!("{value:.1} {name}")
}

/// `2.5 MB → 612.0 KB (-77%)`. A smaller file is a negative percent.
pub fn size_change(before: u64, after: u64) -> String {
    if before == 0 {
        return format!("{} → {}", format_bytes(before), format_bytes(after));
    }
    let pct = ((after as f64 - before as f64) / before as f64 * 100.0).round();
    let pct = pct.clamp(-9_999.0, 9_999.0) as i64;
    format!(
        "{} → {} ({pct:+}%)",
        format_bytes(before),
        format_bytes(after)
    )
}

/// `done / total` as a 0–100 bar value. Unknown totals stay at 0 until the first unit lands.
pub fn progress_percent(done: u64, total: u64) -> u64 {
    if total == 0 {
        return 0;
    }
    done.saturating_mul(100) / total
}

/// Tools whose name built from the id would read badly ("Extract Images PDF", "Encoding Convert Text").
const PLAIN_NAMES: &[(&str, &str)] = &[
    ("archive.extract", "Extract files"),
    ("archive.list", "List contents"),
    ("archive.protect", "Protect archive"),
    ("archive.test", "Test archive"),
    ("archive.unlock", "Unlock archive"),
    ("crypto.decrypt", "Decrypt file"),
    ("crypto.encrypt", "Encrypt file"),
    ("crypto.hash", "Checksum"),
    ("crypto.keygen", "Make a key"),
    ("crypto.strip", "Strip Metadata"),
    ("crypto.verify", "Verify checksum"),
    ("data.diff", "Compare data"),
    ("data.format", "Format data"),
    ("data.merge", "Merge data"),
    ("data.minify", "Minify data"),
    ("data.query", "Query data"),
    ("data.sort-keys", "Sort keys"),
    ("data.validate", "Validate data"),
    ("font.coverage", "Font coverage"),
    ("font.inspect", "Inspect font"),
    ("font.rename", "Rename font"),
    ("font.split", "Split font"),
    ("font.subset", "Subset font"),
    ("font.validate", "Validate font"),
    ("image.auto-orient", "Fix orientation"),
    ("image.color-convert", "Convert colours"),
    ("image.edit-exif", "Edit EXIF"),
    ("image.frames-join", "Join frames"),
    ("image.frames-split", "Split into frames"),
    ("image.icon-set", "Make icon set"),
    ("image.strip", "Strip Metadata"),
    ("office.compare", "Compare documents"),
    ("office.compare-markup", "Compare with markup"),
    ("office.extract-images", "Extract images"),
    ("office.extract-text", "Extract text"),
    ("office.find-replace", "Find and replace"),
    ("office.stats", "Document statistics"),
    ("office.template-fill", "Fill template"),
    ("pdf.annotate", "Annotate PDF"),
    ("pdf.extract-attachments", "Extract attachments"),
    ("pdf.extract-images", "Extract images"),
    ("pdf.extract-pages", "Extract pages"),
    ("pdf.extract-tables", "Extract tables"),
    ("pdf.fill-form", "Fill form"),
    ("pdf.from-images", "Images to PDF"),
    ("pdf.metadata", "Read metadata"),
    ("pdf.ocr", "OCR PDF"),
    ("pdf.page-numbers", "Add page numbers"),
    ("pdf.set-metadata", "Set metadata"),
    ("pdf.sign-visual", "Add signature"),
    ("pdf.strip", "Strip Metadata"),
    ("pdf.to-pdfa", "Convert to PDF/A"),
    ("sheet.clean", "Clean sheet"),
    ("sheet.dedupe", "Remove duplicates"),
    ("sheet.filter", "Filter rows"),
    ("sheet.head", "First rows"),
    ("sheet.merge", "Merge sheets"),
    ("sheet.schema", "Column types"),
    ("sheet.select", "Pick columns"),
    ("sheet.sort", "Sort rows"),
    ("sheet.split", "Split sheet"),
    ("sheet.stats", "Sheet statistics"),
    ("slides.extract-images", "Extract images"),
    ("slides.extract-notes", "Extract speaker notes"),
    ("slides.extract-text", "Extract text"),
    ("slides.merge", "Merge presentations"),
    ("slides.outline", "Outline"),
    ("slides.stats", "Presentation statistics"),
    ("text.count", "Count words"),
    ("text.diff", "Compare text"),
    ("text.diff-report", "Comparison report"),
    ("text.encoding-convert", "Convert text encoding"),
    ("text.encoding-detect", "Detect text encoding"),
    ("text.line-endings", "Line endings"),
    ("text.normalize", "Normalize text"),
    ("render.rasterize", "Render to image"),
    ("render.to-svg", "Render to SVG"),
];

/// Title Case label for a registry id (`pdf.compress` → `Compress PDF`).
pub fn tool_label(id: &str) -> String {
    match id {
        "pdf.compress" => return "Compress PDF".to_string(),
        "pdf.merge" => return "Merge PDFs".to_string(),
        "pdf.split" => return "Split PDF".to_string(),
        "pdf.protect" => return "Protect PDF".to_string(),
        "pdf.unlock" => return "Unlock PDF".to_string(),
        "pdf.extract-text" => return "Extract Text".to_string(),
        "image.resize" => return "Resize Image".to_string(),
        "image.trace" => return "Trace to SVG".to_string(),
        "image.montage" => return "Montage".to_string(),
        "image.contact-sheet" => return "Contact Sheet".to_string(),
        "archive.create" => return "Create Archive".to_string(),
        "office.merge" => return "Merge Documents".to_string(),
        "ml.ocr" => return "Local ML OCR".to_string(),
        "ml.remove-background" => return "Remove Background (ML)".to_string(),
        "ml.upscale" => return "Upscale Image (ML)".to_string(),
        "ml.transcribe" => return "Transcribe Audio (ML)".to_string(),
        "apple.ocr" => return "Apple Vision OCR".to_string(),
        "apple.ocr-pdf" => return "OCR to Searchable PDF".to_string(),
        "apple.ocr-doc" => return "OCR to Word / Markdown".to_string(),
        "apple.remove-bg" => return "Remove Background".to_string(),
        "apple.barcode" => return "Scan QR / Barcodes".to_string(),
        "apple.deskew" => return "Deskew Document".to_string(),
        "pdf.to-svg" => return "PDF to SVG Pages".to_string(),
        "office.strip" | "slides.strip" | "sheet.strip" | "archive.strip" => {
            return "Strip Metadata".to_string();
        }
        other => {
            if let Some((_, name)) = PLAIN_NAMES.iter().find(|(id, _)| *id == other) {
                return (*name).to_string();
            }
        }
    }
    let verb = title_words(&oxi::tool::verb_of(id).replace('.', " "));
    let family = match oxi::tool::family_of(id) {
        "pdf" => "PDF",
        "image" => "Image",
        "office" => "Document",
        "slides" => "Slides",
        "sheet" => "Sheet",
        "archive" => "Archive",
        "crypto" => "Security",
        "data" => "Data",
        "text" => "Text",
        _ => return verb,
    };
    if verb
        .to_ascii_lowercase()
        .contains(&family.to_ascii_lowercase())
    {
        verb
    } else {
        format!("{verb} {family}")
    }
}

/// Title Case label for an option name (`quality` → `Quality`).
pub fn option_label(name: &str) -> String {
    match name {
        "quality" => "Quality".to_string(),
        "max_dpi" | "dpi" => "Resolution".to_string(),
        "no_upscale" => "Don't enlarge".to_string(),
        "width" => "Width".to_string(),
        "height" => "Height".to_string(),
        "scale" => "Scale".to_string(),
        "fit" => "Fit".to_string(),
        "filter" => "Filter".to_string(),
        "orient" => "Respect orientation".to_string(),
        "pages" => "Pages".to_string(),
        "password" => "Password".to_string(),
        "level" => "Compression".to_string(),
        "correction" => "Language correction".to_string(),
        "languages" => "Languages".to_string(),
        "threshold" => "Edge threshold".to_string(),
        "background" => "Background color".to_string(),
        "preset" => "Preset".to_string(),
        "hierarchical" => "Layer mode".to_string(),
        "curve" => "Curve style".to_string(),
        "filter_speckle" => "Speckle filter".to_string(),
        "color_precision" => "Color precision".to_string(),
        "corner_threshold" => "Corner angle".to_string(),
        "path_precision" => "Path decimals".to_string(),
        "max_colors" => "Max colors".to_string(),
        "simplify" => "Curve simplify".to_string(),
        "engine" => "OCR engine".to_string(),
        "model_dir" => "Model folder".to_string(),
        other => title_words(other),
    }
}

/// [`option_label`] in the context of `tool`. OCR `level` is accuracy, not compression.
pub fn option_label_for(tool: Option<&str>, name: &str) -> String {
    let ocr = tool.is_some_and(|id| {
        let verb = oxi::tool::verb_of(id);
        verb == "ocr" || verb.starts_with("ocr-")
    });
    if ocr && name == "level" {
        return "Accuracy".to_string();
    }
    option_label(name)
}

/// Brand badge classes for a format id (`pdf` → `ob-badge fmt-pdf`).
pub fn badge_class(format: &str) -> &'static str {
    let family = oxi::FormatId::from_id(format)
        .and_then(|id| id.info())
        .map(|info| info.family);
    match family {
        Some(Family::Pdf) => "ob-badge fmt-pdf",
        Some(Family::Image) => "ob-badge fmt-image",
        Some(Family::Slides) => "ob-badge fmt-slides",
        Some(Family::Sheet) => "ob-badge fmt-sheets",
        Some(Family::Archive) => "ob-badge fmt-archive",
        Some(Family::Crypto) => "ob-badge fmt-security",
        Some(Family::Audio) | Some(Family::Video) => "ob-badge fmt-media",
        _ => "ob-badge fmt-docs",
    }
}

/// What a "convert to" button says: the format's name when it is short ("JSON", "WebP"), else its id ("DOCX").
/// The three-letter badge code would read "JSO", "YAM" or "JPE" there.
#[must_use]
pub fn format_label(format: &str) -> String {
    match oxi::FormatId::from_id(format).and_then(|id| id.info()) {
        Some(info) if info.name.len() <= 8 => info.name.to_string(),
        _ => format.to_ascii_uppercase(),
    }
}

/// The full name of a format, for tooltips.
#[must_use]
pub fn format_name(format: &str) -> String {
    oxi::FormatId::from_id(format)
        .and_then(|id| id.info())
        .map_or_else(|| format.to_ascii_uppercase(), |info| info.name.to_string())
}

/// Two- or three-letter code shown inside a format badge.
pub fn badge_code(format: &str) -> String {
    let mut code = String::new();
    for ch in format.chars().take(3) {
        code.push(ch.to_ascii_uppercase());
    }
    if code.is_empty() {
        "BIN".to_string()
    } else {
        code
    }
}

/// A flag name a person can read (`ext-mismatch` → `Extension mismatch`).
pub fn human_flag(name: &str) -> String {
    match name {
        "javascript" => "JavaScript".to_string(),
        "macros" => "Macros".to_string(),
        "external-refs" => "External references".to_string(),
        "zip-bomb-ratio" => "Suspicious compression".to_string(),
        "path-traversal" => "Path traversal".to_string(),
        "gps-location" => "GPS location".to_string(),
        "ext-mismatch" => "Extension mismatch".to_string(),
        "encrypted" => "Encrypted".to_string(),
        "embedded-files" => "Embedded files".to_string(),
        other => title_words(other),
    }
}

/// Security pill class and label. Clean when nothing is highlighted.
///
/// `flags` is `(name, highlighted)`.
pub fn security_pill(flags: &[(&str, bool)]) -> (&'static str, String) {
    let hot: Vec<&str> = flags
        .iter()
        .filter(|(_, security)| *security)
        .map(|(name, _)| *name)
        .collect();
    if hot.is_empty() {
        return ("ob-status ob-status--clean", "Clean".to_string());
    }
    let danger = hot.iter().any(|name| {
        matches!(
            *name,
            "javascript" | "macros" | "zip-bomb-ratio" | "path-traversal"
        )
    });
    let label = hot
        .iter()
        .map(|name| human_flag(name))
        .collect::<Vec<_>>()
        .join(", ");
    if danger {
        ("ob-status ob-status--danger", label)
    } else {
        ("ob-status ob-status--warn", label)
    }
}

/// Page count or pixel size pulled out of probe detail JSON, when the probe recorded either.
pub fn document_facts(details: &[(String, String)]) -> String {
    for (_, json) in details {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else {
            continue;
        };
        if let Some(pages) = value.get("pages").and_then(|v| v.as_u64()) {
            let noun = if pages == 1 { "page" } else { "pages" };
            return format!("{pages} {noun}");
        }
        let width = value.get("width").and_then(serde_json::Value::as_u64);
        let height = value.get("height").and_then(serde_json::Value::as_u64);
        if let (Some(w), Some(h)) = (width, height) {
            return format!("{w} × {h}");
        }
    }
    String::new()
}

/// `<parent>/oxibench-out`, or `oxibench-out` when the path has no parent.
pub fn default_batch_dir(first: &std::path::Path) -> std::path::PathBuf {
    match first.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join("oxibench-out"),
        _ => std::path::PathBuf::from("oxibench-out"),
    }
}

fn title_words(name: &str) -> String {
    let mut out = String::new();
    for part in name.split(['-', '_', ' ', '.']) {
        if part.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        let mut chars = part.chars();
        if let Some(first) = chars.next() {
            out.push(first.to_ascii_uppercase());
            for ch in chars {
                out.push(ch.to_ascii_lowercase());
            }
        }
    }
    out
}
