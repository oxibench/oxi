//! The table of every file format Oxibench knows by name.
//!
//! A format being listed here does not mean a codec is compiled in; ask the
//! [`Registry`](crate::Registry) for that. Detection (`oxi-detect`) maps bytes
//! to a [`FormatId`] from this table.

use std::fmt;

/// Stable lowercase identifier of a format, such as `pdf` or `png`.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, serde::Serialize)]
#[serde(transparent)]
pub struct FormatId(pub &'static str);

impl FormatId {
    /// The identifier as a string.
    pub fn as_str(self) -> &'static str {
        self.0
    }
    /// Table entry for this format.
    pub fn info(self) -> Option<&'static FormatInfo> {
        FORMATS.iter().find(|f| f.id == self)
    }
    /// Look a format up by id (`"jpeg"`).
    pub fn from_id(id: &str) -> Option<FormatId> {
        FORMATS
            .iter()
            .find(|f| f.id.0.eq_ignore_ascii_case(id))
            .map(|f| f.id)
    }
    /// Look a format up by file extension, without the dot (`"jpg"`).
    pub fn from_extension(ext: &str) -> Option<FormatId> {
        FORMATS
            .iter()
            .find(|f| f.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext)))
            .map(|f| f.id)
    }
    /// Look a format up by id or extension.
    pub fn parse(s: &str) -> Option<FormatId> {
        Self::from_id(s).or_else(|| Self::from_extension(s))
    }
    /// Look a format up from a file name's extension. Handles `.tar.gz` style names.
    pub fn from_file_name(name: &str) -> Option<FormatId> {
        let lower = name.to_ascii_lowercase();
        for (suffix, id) in [
            (".tar.gz", "tgz"),
            (".tar.bz2", "tbz2"),
            (".tar.xz", "txz"),
            (".tar.zst", "tzst"),
        ] {
            if lower.ends_with(suffix) {
                return Self::from_id(id);
            }
        }
        let ext = lower.rsplit_once('.')?.1;
        Self::from_extension(ext)
    }
    /// Preferred extension, without the dot.
    pub fn extension(self) -> &'static str {
        self.info()
            .and_then(|i| i.extensions.first().copied())
            .unwrap_or(self.0)
    }
    /// MIME type.
    pub fn mime(self) -> &'static str {
        self.info().map_or("application/octet-stream", |i| i.mime)
    }
}

impl fmt::Debug for FormatId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}
impl fmt::Display for FormatId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

/// File family. Tool ids are `<family>.<verb>`.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
#[allow(missing_docs)]
pub enum Family {
    Pdf,
    Image,
    Office,
    Slides,
    Sheet,
    Audio,
    Video,
    Archive,
    Data,
    Font,
    Crypto,
    Text,
    Ml,
}

impl Family {
    /// Lowercase name, the first half of tool ids.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Image => "image",
            Self::Office => "office",
            Self::Slides => "slides",
            Self::Sheet => "sheet",
            Self::Audio => "audio",
            Self::Video => "video",
            Self::Archive => "archive",
            Self::Data => "data",
            Self::Font => "font",
            Self::Crypto => "crypto",
            Self::Text => "text",
            Self::Ml => "ml",
        }
    }
}

/// One row of the format table.
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct FormatInfo {
    /// Identifier.
    pub id: FormatId,
    /// Human name.
    pub name: &'static str,
    /// MIME type.
    pub mime: &'static str,
    /// Extensions without the dot; the first is preferred.
    pub extensions: &'static [&'static str],
    /// Family that owns the format.
    pub family: Family,
}

macro_rules! formats {
    ($( $konst:ident = $id:literal, $name:literal, $mime:literal, [$($ext:literal),*], $family:ident; )*) => {
        $( #[doc = $name] pub const $konst: FormatId = FormatId($id); )*
        /// Every known format.
        pub static FORMATS: &[FormatInfo] = &[
            $( FormatInfo { id: $konst, name: $name, mime: $mime, extensions: &[$($ext),*], family: Family::$family }, )*
        ];
    };
}

formats! {
    PDF = "pdf", "PDF", "application/pdf", ["pdf"], Pdf;

    PNG = "png", "PNG", "image/png", ["png"], Image;
    JPEG = "jpeg", "JPEG", "image/jpeg", ["jpg", "jpeg", "jpe"], Image;
    WEBP = "webp", "WebP", "image/webp", ["webp"], Image;
    AVIF = "avif", "AVIF", "image/avif", ["avif"], Image;
    HEIC = "heic", "HEIC", "image/heic", ["heic", "heif"], Image;
    GIF = "gif", "GIF", "image/gif", ["gif"], Image;
    TIFF = "tiff", "TIFF", "image/tiff", ["tiff", "tif"], Image;
    BMP = "bmp", "BMP", "image/bmp", ["bmp"], Image;
    ICO = "ico", "ICO", "image/vnd.microsoft.icon", ["ico"], Image;
    QOI = "qoi", "QOI", "image/qoi", ["qoi"], Image;
    SVG = "svg", "SVG", "image/svg+xml", ["svg"], Image;

    DOCX = "docx", "Word document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ["docx"], Office;
    ODT = "odt", "OpenDocument text", "application/vnd.oasis.opendocument.text", ["odt"], Office;
    RTF = "rtf", "Rich Text Format", "application/rtf", ["rtf"], Office;
    HTML = "html", "HTML", "text/html", ["html", "htm"], Office;
    MARKDOWN = "markdown", "Markdown", "text/markdown", ["md", "markdown"], Office;
    EPUB = "epub", "EPUB", "application/epub+zip", ["epub"], Office;
    TYPST = "typst", "Typst markup", "text/x-typst", ["typ"], Office;

    PPTX = "pptx", "PowerPoint presentation", "application/vnd.openxmlformats-officedocument.presentationml.presentation", ["pptx"], Slides;
    ODP = "odp", "OpenDocument presentation", "application/vnd.oasis.opendocument.presentation", ["odp"], Slides;

    XLSX = "xlsx", "Excel workbook", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ["xlsx"], Sheet;
    ODS = "ods", "OpenDocument spreadsheet", "application/vnd.oasis.opendocument.spreadsheet", ["ods"], Sheet;
    CSV = "csv", "CSV", "text/csv", ["csv"], Sheet;
    TSV = "tsv", "TSV", "text/tab-separated-values", ["tsv", "tab"], Sheet;
    PARQUET = "parquet", "Apache Parquet", "application/vnd.apache.parquet", ["parquet"], Sheet;

    WAV = "wav", "WAV", "audio/wav", ["wav"], Audio;
    FLAC = "flac", "FLAC", "audio/flac", ["flac"], Audio;
    OGG = "ogg", "Ogg Vorbis", "audio/ogg", ["ogg", "oga"], Audio;
    OPUS = "opus", "Opus", "audio/opus", ["opus"], Audio;
    MP3 = "mp3", "MP3", "audio/mpeg", ["mp3"], Audio;
    AAC = "aac", "AAC", "audio/aac", ["aac"], Audio;
    M4A = "m4a", "MPEG-4 audio", "audio/mp4", ["m4a"], Audio;

    MP4 = "mp4", "MP4", "video/mp4", ["mp4", "m4v"], Video;
    WEBM = "webm", "WebM", "video/webm", ["webm"], Video;
    MKV = "mkv", "Matroska", "video/x-matroska", ["mkv"], Video;
    MOV = "mov", "QuickTime", "video/quicktime", ["mov"], Video;

    ZIP = "zip", "ZIP", "application/zip", ["zip"], Archive;
    TAR = "tar", "TAR", "application/x-tar", ["tar"], Archive;
    GZ = "gz", "gzip", "application/gzip", ["gz"], Archive;
    BZ2 = "bz2", "bzip2", "application/x-bzip2", ["bz2"], Archive;
    XZ = "xz", "XZ", "application/x-xz", ["xz"], Archive;
    ZSTD = "zstd", "Zstandard", "application/zstd", ["zst"], Archive;
    SEVENZ = "7z", "7-Zip", "application/x-7z-compressed", ["7z"], Archive;
    RAR = "rar", "RAR", "application/vnd.rar", ["rar"], Archive;
    TGZ = "tgz", "gzip-compressed TAR", "application/gzip", ["tgz"], Archive;
    TBZ2 = "tbz2", "bzip2-compressed TAR", "application/x-bzip2", ["tbz2", "tbz"], Archive;
    TXZ = "txz", "XZ-compressed TAR", "application/x-xz", ["txz"], Archive;
    TZST = "tzst", "Zstandard-compressed TAR", "application/zstd", ["tzst"], Archive;

    JSON = "json", "JSON", "application/json", ["json"], Data;
    NDJSON = "ndjson", "NDJSON", "application/x-ndjson", ["ndjson", "jsonl"], Data;
    YAML = "yaml", "YAML", "application/yaml", ["yaml", "yml"], Data;
    TOML = "toml", "TOML", "application/toml", ["toml"], Data;
    XML = "xml", "XML", "application/xml", ["xml"], Data;

    TTF = "ttf", "TrueType font", "font/ttf", ["ttf"], Font;
    OTF = "otf", "OpenType font", "font/otf", ["otf"], Font;
    WOFF = "woff", "WOFF", "font/woff", ["woff"], Font;
    WOFF2 = "woff2", "WOFF2", "font/woff2", ["woff2"], Font;

    TXT = "txt", "Plain text", "text/plain", ["txt", "text", "log"], Text;

    AGE = "age", "age-encrypted file", "application/x-age", ["age"], Crypto;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lookups() {
        assert_eq!(FormatId::from_extension("JPG"), Some(JPEG));
        assert_eq!(FormatId::from_file_name("a.b.tar.gz"), Some(TGZ));
        assert_eq!(FormatId::parse("md"), Some(MARKDOWN));
        assert_eq!(JPEG.extension(), "jpg");
        assert_eq!(PDF.mime(), "application/pdf");
    }

    #[test]
    fn ids_and_extensions_are_unique() {
        let mut ids = std::collections::HashSet::new();
        let mut exts = std::collections::HashSet::new();
        for f in FORMATS {
            assert!(ids.insert(f.id), "duplicate id {}", f.id);
            for e in f.extensions {
                assert!(exts.insert(*e), "duplicate extension {e}");
            }
        }
    }
}
