//! Oxibench format detection.
//!
//! Detection never trusts the file extension. The order is:
//!
//! 1. **Magic bytes** from the in-house signature table in [`magic`].
//! 2. **Container inspection** in [`container`]: ZIP central directories
//!    (`[Content_Types].xml` gives DOCX/XLSX/PPTX, a `mimetype` entry gives ODF or
//!    EPUB), ISO-BMFF `ftyp` brands (MP4/MOV/M4A/HEIC/AVIF), RIFF forms (WAV/WEBP),
//!    Matroska EBML doctypes (MKV/WEBM), TAR headers and the first block of gzip streams.
//! 3. **Text sniffing** in [`text`]: BOM and encoding, then JSON, NDJSON, YAML,
//!    TOML, XML, SVG, HTML, CSV, TSV, Markdown, RTF and plain text.
//! 4. **The extension**, only as a tie-breaker. When content and extension disagree,
//!    the content wins and [`Detection::ext_mismatch`] is set.
//!
//! Every reader is bounds-checked: truncated or hostile input yields a lower
//! confidence or `None`, never a panic. Nothing is decompressed beyond the first
//! 512 bytes of a gzip stream.

pub mod container;
pub mod extra;
pub mod magic;
pub mod text;

mod read;

use oxi_core::Registry;
use oxi_core::format::{self, FormatId};
use oxi_core::probe::{Detection, Detector};

/// Bytes of the head of a file that text sniffing looks at.
pub const TEXT_SAMPLE: usize = 64 * 1024;

/// What content inspection found, before the extension is consulted.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hit {
    /// Detected format.
    pub format: FormatId,
    /// Confidence 0.0 to 1.0.
    pub confidence: f32,
    /// False when the evidence was cut short (a truncated ZIP without a central
    /// directory, an EBML header without a doctype), so the extension may refine it.
    pub conclusive: bool,
}

impl Hit {
    pub(crate) fn new(format: FormatId, confidence: f32) -> Self {
        Self {
            format,
            confidence,
            conclusive: true,
        }
    }
    pub(crate) fn weak(format: FormatId, confidence: f32) -> Self {
        Self {
            format,
            confidence,
            conclusive: false,
        }
    }
}

/// The Oxibench detector. Stateless.
#[derive(Debug, Default, Clone, Copy)]
pub struct OxiDetector;

impl Detector for OxiDetector {
    fn detect(&self, data: &[u8], name: Option<&str>) -> Option<Detection> {
        detect(data, name)
    }
}

/// Install [`OxiDetector`] in the registry.
pub fn register(reg: &mut Registry) {
    reg.set_detector(OxiDetector);
}

/// Detect from content alone, ignoring any file name.
pub fn sniff(data: &[u8]) -> Option<Hit> {
    let truncated = data.len() > TEXT_SAMPLE;
    let sample = data.get(..TEXT_SAMPLE).unwrap_or(data);
    // A Unicode byte-order mark settles "text" before any binary signature: the
    // UTF-16 BOM `FF FE` would otherwise pass for an MPEG audio frame sync.
    if text::has_bom(data)
        && let Some(hit) = text::sniff_text(sample, truncated)
    {
        return Some(hit);
    }
    if let Some(hit) = magic::sniff_binary(data) {
        return Some(hit);
    }
    text::sniff_text(sample, truncated)
}

/// Detect the format of `data`. `name` is a file name used only to break ties.
pub fn detect(data: &[u8], name: Option<&str>) -> Option<Detection> {
    let content = sniff(data);
    let ext = name.and_then(file_name_format);
    resolve(content, ext)
}

fn file_name_format(name: &str) -> Option<FormatId> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    FormatId::from_file_name(base).or_else(|| extra::from_file_name(base))
}

const ZIP_BASED: &[FormatId] = &[
    format::DOCX,
    format::XLSX,
    format::PPTX,
    format::ODT,
    format::ODS,
    format::ODP,
    format::EPUB,
];

const TEXT_FORMATS: &[FormatId] = &[
    format::TXT,
    format::CSV,
    format::TSV,
    format::JSON,
    format::NDJSON,
    format::YAML,
    format::TOML,
    format::XML,
    format::HTML,
    format::SVG,
    format::MARKDOWN,
    format::TYPST,
];

/// Whether a file named `ext` may legitimately hold content detected as `content`
/// (`ext` is a superset or close relative of `content`).
fn text_compatible(content: FormatId, ext: FormatId) -> bool {
    use format::*;
    matches!(
        (content, ext),
        (JSON, YAML)
            | (JSON, NDJSON)
            | (NDJSON, JSON)
            | (SVG | HTML, XML)
            | (XML, SVG | HTML)
            | (CSV, TSV)
            | (TSV, CSV)
            | (TXT, _)
    )
}

/// Combine the content verdict with the extension.
fn resolve(content: Option<Hit>, ext: Option<FormatId>) -> Option<Detection> {
    use format::*;
    let det = |format, confidence: f32, ext_mismatch| Detection {
        format,
        confidence: confidence.clamp(0.0, 1.0),
        ext_mismatch,
    };
    let (c, e) = match (content, ext) {
        (None, None) => return None,
        // Content says nothing (unknown binary or empty): the name is all there is.
        (None, Some(e)) => return Some(det(e, 0.2, false)),
        (Some(c), None) => return Some(det(c.format, c.confidence, false)),
        (Some(c), Some(e)) => (c, e),
    };
    if c.format == e {
        return Some(det(c.format, (c.confidence + 0.2).max(0.6), false));
    }
    let keep = |f: FormatId| Some(det(f, c.confidence, false));
    match (c.format, e) {
        // Compressed TARs: gzip content proves only the outer layer.
        (GZ, TGZ) | (BZ2, TBZ2) | (XZ, TXZ) | (ZSTD, TZST) => keep(e),
        (TGZ, GZ) | (TBZ2, BZ2) | (TXZ, XZ) | (TZST, ZSTD) => keep(c.format),
        // A ZIP whose directory could not be read may still be an Office file.
        (ZIP, e) if ZIP_BASED.contains(&e) && !c.conclusive => keep(e),
        // Generic ISO-BMFF brands (`isom`, `mp42`) are used by M4A and MOV too.
        (MP4, M4A | MOV) => keep(e),
        (MOV | M4A, MP4) | (MOV, M4A) | (M4A, MOV) => keep(c.format),
        (HEIC, AVIF) | (AVIF, HEIC) => {
            if c.conclusive {
                keep(c.format)
            } else {
                keep(e)
            }
        }
        (OGG, OPUS) => keep(e),
        (OPUS, OGG) => keep(c.format),
        (MKV, WEBM) | (WEBM, MKV) => {
            if c.conclusive {
                keep(c.format)
            } else {
                keep(e)
            }
        }
        (MP3, AAC) | (AAC, MP3) if c.confidence < 0.8 => keep(e),
        // `.otf` files with TrueType outlines start with 0x00010000.
        (TTF, OTF) | (OTF, TTF) => keep(e),
        (cf, ef) if TEXT_FORMATS.contains(&cf) && TEXT_FORMATS.contains(&ef) => {
            if ef == TXT {
                keep(cf)
            } else if cf == TXT || c.confidence < 0.9 || text_compatible(cf, ef) {
                Some(det(ef, c.confidence.max(0.6), false))
            } else {
                Some(det(cf, c.confidence, true))
            }
        }
        _ => Some(det(c.format, c.confidence, true)),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests;
