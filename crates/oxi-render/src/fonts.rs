//! Bundled fonts, the font database and name-based substitution.
//!
//! Oxibench bundles metric-compatible open fonts (Liberation, Carlito, Caladea)
//! and substitutes them for common proprietary families, so line breaks and
//! page counts match documents made with Microsoft Office. Fonts come only from
//! the bundled files and from `Ctx::font_dirs`. Directories after
//! [`fallback::SYSTEM_FONTS_MARKER`] in that list are system font directories,
//! used only for characters no other font can draw (see [`fallback`]).
//!
//! The bundled files are compiled in as one Brotli pack. With the
//! `external-fonts` feature (the WebAssembly modules) they are not: the host
//! passes the same pack to [`install_font_pack`] at run time, [`bundled`] is
//! empty until then, and asking for it sets [`fonts_missing`] so the caller
//! can install the pack and repeat the job.
//!
//! Other crates may rely on this API.

use oxi_core::ir::FontSpec;
use oxi_core::{Ctx, Result};
use rustybuzz::ttf_parser;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

pub mod fallback;
pub use fallback::{Fallback, FallbackFaces, SYSTEM_FONTS_MARKER, fallback_for_chars};

/// One bundled font face.
#[derive(Debug, Clone, Copy)]
pub struct FontFile {
    /// Family name, such as `Liberation Sans`.
    pub family: &'static str,
    /// Whether the face is bold.
    pub bold: bool,
    /// Whether the face is italic.
    pub italic: bool,
    /// The TTF or OTF bytes.
    pub data: &'static [u8],
}

/// Metadata for one bundled face (same order as `build.rs::FILES`).
struct FaceMeta {
    family: &'static str,
    bold: bool,
    italic: bool,
}

static PACKED: &[FaceMeta] = &[
    FaceMeta {
        family: "Liberation Sans",
        bold: false,
        italic: false,
    },
    FaceMeta {
        family: "Liberation Sans",
        bold: true,
        italic: false,
    },
    FaceMeta {
        family: "Liberation Sans",
        bold: false,
        italic: true,
    },
    FaceMeta {
        family: "Liberation Sans",
        bold: true,
        italic: true,
    },
    FaceMeta {
        family: "Liberation Serif",
        bold: false,
        italic: false,
    },
    FaceMeta {
        family: "Liberation Serif",
        bold: true,
        italic: false,
    },
    FaceMeta {
        family: "Liberation Serif",
        bold: false,
        italic: true,
    },
    FaceMeta {
        family: "Liberation Serif",
        bold: true,
        italic: true,
    },
    FaceMeta {
        family: "Liberation Mono",
        bold: false,
        italic: false,
    },
    FaceMeta {
        family: "Liberation Mono",
        bold: true,
        italic: false,
    },
    FaceMeta {
        family: "Liberation Mono",
        bold: false,
        italic: true,
    },
    FaceMeta {
        family: "Liberation Mono",
        bold: true,
        italic: true,
    },
    FaceMeta {
        family: "Carlito",
        bold: false,
        italic: false,
    },
    FaceMeta {
        family: "Carlito",
        bold: true,
        italic: false,
    },
    FaceMeta {
        family: "Carlito",
        bold: false,
        italic: true,
    },
    FaceMeta {
        family: "Carlito",
        bold: true,
        italic: true,
    },
    FaceMeta {
        family: "Caladea",
        bold: false,
        italic: false,
    },
    FaceMeta {
        family: "Caladea",
        bold: true,
        italic: false,
    },
    FaceMeta {
        family: "Caladea",
        bold: false,
        italic: true,
    },
    FaceMeta {
        family: "Caladea",
        bold: true,
        italic: true,
    },
];

/// Solid Brotli-11 archive of all 20 bundled TTF faces built by `build.rs`.
/// With the `external-fonts` feature it is not compiled in: the host hands the
/// same bytes to [`install_font_pack`] at run time (the WebAssembly build
/// downloads them only for jobs that render text).
#[cfg(not(feature = "external-fonts"))]
static PACKED_BLOB: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/fonts.pack.br"));

/// Maximum inflated size for the entire bundled font pack (real total is ~7.4 MiB).
const MAX_BUNDLED_PACK: usize = 32 << 20;

/// Error code for a font pack that does not inflate or does not hold the
/// expected faces.
pub const E_FONTS_CORRUPT: &str = "E-RENDER-FONTS-CORRUPT";

/// Error code for a job that needed the bundled fonts before they were
/// installed (`external-fonts` builds only).
pub const E_FONTS_MISSING: &str = "E-RENDER-FONTS-MISSING";

/// Inflated pack buffer plus `(offset, len)` slices in `PACKED` order. Built on
/// first use so commands that never touch fonts pay zero decompression cost.
struct InflatedPack {
    buf: Vec<u8>,
    ranges: Vec<(usize, usize)>,
}

fn corrupt(why: &str) -> oxi_core::OxiError {
    oxi_core::OxiError::corrupt(E_FONTS_CORRUPT, format!("the font pack is damaged: {why}"))
        .with_hint("reload the page or rebuild the font pack; it must come from the same build")
}

fn read_u32(buf: &[u8], at: usize) -> Option<usize> {
    let b = buf.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
}

/// Inflate and check a font pack in the format `build.rs` writes: a solid
/// Brotli stream of `u32 count, count * u32 len, faces...` (little endian),
/// with exactly the faces of `PACKED`, each one a font `ttf-parser` reads.
fn inflate_pack(blob: &[u8]) -> Result<InflatedPack> {
    use std::io::Read;
    let mut reader = brotli_decompressor::Decompressor::new(blob, 64 * 1024);
    let mut buf = Vec::with_capacity(8 << 20);
    let mut chunk = vec![0u8; 32 * 1024];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len().saturating_add(n) > MAX_BUNDLED_PACK {
                    return Err(corrupt("it inflates to more than 32 MiB"));
                }
                buf.extend_from_slice(chunk.get(..n).unwrap_or_default());
            }
            Err(e) => return Err(corrupt(&format!("Brotli stream: {e}"))),
        }
    }
    let count = read_u32(&buf, 0).ok_or_else(|| corrupt("no header"))?;
    if count != PACKED.len() {
        return Err(corrupt(&format!(
            "{count} faces, expected {}",
            PACKED.len()
        )));
    }
    let header_end = 4usize.saturating_add(count.saturating_mul(4));
    if header_end > buf.len() {
        return Err(corrupt("truncated header"));
    }
    let mut ranges = Vec::with_capacity(count);
    let mut cursor = header_end;
    for i in 0..count {
        let len = read_u32(&buf, 4 + i * 4).ok_or_else(|| corrupt("truncated header"))?;
        let end = cursor
            .checked_add(len)
            .filter(|&e| e <= buf.len())
            .ok_or_else(|| corrupt("truncated face data"))?;
        let face = buf.get(cursor..end).unwrap_or_default();
        if ttf_parser::Face::parse(face, 0).is_err() {
            return Err(corrupt(&format!("face {i} is not a font")));
        }
        ranges.push((cursor, end));
        cursor = end;
    }
    if cursor != buf.len() {
        return Err(corrupt("trailing bytes after the last face"));
    }
    Ok(InflatedPack { buf, ranges })
}

/// Run-time installation of the font pack (`external-fonts`).
#[cfg(feature = "external-fonts")]
mod pack_state {
    use super::{InflatedPack, Result, inflate_pack};
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicBool, Ordering};

    static INSTALLED: OnceLock<InflatedPack> = OnceLock::new();
    /// Set when a caller asked for the bundled fonts before they were installed.
    static MISSING: AtomicBool = AtomicBool::new(false);

    pub(super) fn inflated() -> Option<&'static InflatedPack> {
        let pack = INSTALLED.get();
        if pack.is_none() {
            MISSING.store(true, Ordering::Relaxed);
        }
        pack
    }

    pub(super) fn install(blob: &[u8]) -> Result<()> {
        if INSTALLED.get().is_none() {
            let pack = inflate_pack(blob)?;
            let _ = INSTALLED.set(pack);
        }
        Ok(())
    }

    pub(super) fn installed() -> bool {
        INSTALLED.get().is_some()
    }

    pub(super) fn take_missing() -> bool {
        MISSING.swap(false, Ordering::Relaxed)
    }

    pub(super) fn missing() -> bool {
        MISSING.load(Ordering::Relaxed)
    }
}

/// The font pack compiled in (default).
#[cfg(not(feature = "external-fonts"))]
mod pack_state {
    use super::{InflatedPack, PACKED_BLOB, Result, inflate_pack};
    use std::sync::OnceLock;

    pub(super) fn inflated() -> Option<&'static InflatedPack> {
        static DATA: OnceLock<InflatedPack> = OnceLock::new();
        Some(DATA.get_or_init(|| {
            inflate_pack(PACKED_BLOB).unwrap_or(InflatedPack {
                buf: Vec::new(),
                ranges: Vec::new(),
            })
        }))
    }

    pub(super) fn install(blob: &[u8]) -> Result<()> {
        inflate_pack(blob).map(|_| ())
    }

    pub(super) fn installed() -> bool {
        true
    }

    pub(super) fn take_missing() -> bool {
        false
    }

    pub(super) fn missing() -> bool {
        false
    }
}

/// Check a font pack (the bytes of `fonts.pack.br` from `build.rs`) without
/// installing it. Fails with `E-RENDER-FONTS-CORRUPT` when it does not inflate
/// to exactly the bundled faces.
pub fn verify_font_pack(blob: &[u8]) -> Result<()> {
    inflate_pack(blob).map(|_| ())
}

/// Install the bundled fonts from a font pack (the bytes of `fonts.pack.br`
/// that `build.rs` writes). Only `external-fonts` builds need this; elsewhere
/// the pack is compiled in, so the call only checks `blob`. Installing twice
/// keeps the first pack. Fails with `E-RENDER-FONTS-CORRUPT` on a bad pack.
pub fn install_font_pack(blob: &[u8]) -> Result<()> {
    pack_state::install(blob)
}

/// Whether the bundled fonts are available: always with the pack compiled in,
/// after [`install_font_pack`] with `external-fonts`.
pub fn fonts_installed() -> bool {
    pack_state::installed()
}

/// Whether anything asked for the bundled fonts while they were not installed
/// since the last call, which clears the flag. A run that did so produced
/// output without text and must be repeated after [`install_font_pack`].
/// Always `false` with the pack compiled in.
pub fn take_fonts_missing() -> bool {
    pack_state::take_missing()
}

/// Whether the bundled fonts were asked for while missing, without clearing
/// the flag (see [`take_fonts_missing`]).
pub fn fonts_missing() -> bool {
    pack_state::missing()
}

/// The error for a job that needs the bundled fonts before they are installed:
/// `E-RENDER-FONTS-MISSING` (the WebAssembly worker installs them and retries).
pub fn fonts_missing_error() -> oxi_core::OxiError {
    oxi_core::OxiError::unsupported(E_FONTS_MISSING, "the bundled fonts are not loaded yet")
        .with_hint("install the font pack (fonts::install_font_pack) and run the job again")
}

fn faces_of(pack: &'static InflatedPack) -> Vec<FontFile> {
    PACKED
        .iter()
        .zip(pack.ranges.iter().copied())
        .filter_map(|(p, (start, end))| {
            let data = pack.buf.get(start..end)?;
            (!data.is_empty()).then_some(FontFile {
                family: p.family,
                bold: p.bold,
                italic: p.italic,
                data,
            })
        })
        .collect()
}

/// Every bundled face. The first call inflates the solid Brotli font pack
/// (~7.4 MiB); later calls are free. With `external-fonts` it is empty until
/// [`install_font_pack`] (and asking then sets [`fonts_missing`]).
pub fn bundled() -> &'static [FontFile] {
    static FILES: OnceLock<Vec<FontFile>> = OnceLock::new();
    if let Some(files) = FILES.get() {
        return files;
    }
    match pack_state::inflated() {
        Some(pack) => FILES.get_or_init(|| faces_of(pack)),
        None => &[],
    }
}

/// Family used when nothing better is known.
pub const DEFAULT_FAMILY: &str = "Liberation Sans";

/// Requested name (lowercase) to bundled family. The spec's table plus common aliases.
const SUBSTITUTES: &[(&str, &str)] = &[
    ("calibri", "Carlito"),
    ("calibri light", "Carlito"),
    ("cambria", "Caladea"),
    ("cambria math", "Caladea"),
    ("arial", "Liberation Sans"),
    ("arial mt", "Liberation Sans"),
    ("arialmt", "Liberation Sans"),
    ("helvetica", "Liberation Sans"),
    ("helvetica neue", "Liberation Sans"),
    ("arimo", "Liberation Sans"),
    ("sans-serif", "Liberation Sans"),
    ("sans serif", "Liberation Sans"),
    ("sans", "Liberation Sans"),
    ("system-ui", "Liberation Sans"),
    ("times new roman", "Liberation Serif"),
    ("timesnewroman", "Liberation Serif"),
    ("timesnewromanpsmt", "Liberation Serif"),
    ("times", "Liberation Serif"),
    ("times roman", "Liberation Serif"),
    ("tinos", "Liberation Serif"),
    ("serif", "Liberation Serif"),
    ("courier new", "Liberation Mono"),
    ("couriernew", "Liberation Mono"),
    ("couriernewpsmt", "Liberation Mono"),
    ("courier", "Liberation Mono"),
    ("cousine", "Liberation Mono"),
    ("monospace", "Liberation Mono"),
    ("mono", "Liberation Mono"),
];

/// Lowercase, trimmed, unquoted and with collapsed whitespace.
fn normalize(name: &str) -> String {
    let trimmed = name.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    let mut out = String::with_capacity(trimmed.len());
    for word in trimmed.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.extend(word.chars().flat_map(char::to_lowercase));
    }
    out
}

/// The bundled family that stands in for `requested` (`Calibri` gives `Carlito`).
/// `None` when `requested` is itself bundled or has no metric-compatible substitute.
/// Matching ignores case, surrounding quotes and repeated spaces.
pub fn substitute(requested: &str) -> Option<&'static str> {
    let key = normalize(requested);
    if PACKED.iter().any(|f| normalize(f.family) == key) {
        return None;
    }
    SUBSTITUTES
        .iter()
        .find(|(name, _)| *name == key)
        .map(|(_, family)| *family)
}

/// Words in a family name that mark a monospaced face.
const MONO_HINTS: &[&str] = &[
    "mono",
    "courier",
    "code",
    "consol",
    "typewriter",
    "menlo",
    "monaco",
    "lucida console",
    "lucida sans typewriter",
    "fixedsys",
    "terminal",
    "ocr a",
    "letter gothic",
];

/// Words in a family name that mark a serif face (common document fonts with
/// no metric-compatible substitute).
const SERIF_HINTS: &[&str] = &[
    "roman",
    "georgia",
    "garamond",
    "palatino",
    "book antiqua",
    "bookman",
    "century",
    "constantia",
    "baskerville",
    "didot",
    "bodoni",
    "minion",
    "cochin",
    "hoefler",
    "charter",
    "sitka",
    "perpetua",
    "goudy",
    "caslon",
    "plantagenet",
    "sabon",
    "utopia",
    "cambria",
    "mincho",
    "songti",
    "simsun",
    "batang",
    "big caslon",
    "iowan",
    "new york",
    "lora",
    "merriweather",
    "playfair",
    "noto serif",
    "source serif",
    "pt serif",
    "libre baskerville",
    "crimson",
    "spectral",
    "antiqua",
    "clarendon",
    "rockwell",
    "elephant",
    "bell mt",
    "californian",
    "calisto",
    "footlight",
    "high tower",
    "modern no",
];

/// Best bundled family for a name with no metric-compatible substitute, guessed
/// from words in the name (`Fira Mono` gives `Liberation Mono`, `Georgia`
/// gives `Liberation Serif`).
fn fallback_family(requested: &str) -> &'static str {
    let key = normalize(requested);
    let has = |w: &str| key.contains(w);
    if MONO_HINTS.iter().any(|w| has(w)) {
        "Liberation Mono"
    } else if !has("sans") && !has("gothic") && (has("serif") || SERIF_HINTS.iter().any(|w| has(w)))
    {
        "Liberation Serif"
    } else {
        DEFAULT_FAMILY
    }
}

/// The bundled family closest to `requested`: the family itself when it is
/// bundled, else its metric-compatible substitute, else a family of the same
/// kind (serif, sans or monospace) guessed from its name. Layout engines that
/// can only use bundled faces call this to keep a serif document serif.
pub fn closest_family(requested: &str) -> &'static str {
    let key = normalize(requested);
    if let Some(f) = PACKED.iter().find(|f| normalize(f.family) == key) {
        return f.family;
    }
    substitute(requested).unwrap_or_else(|| fallback_family(requested))
}

// ---------------------------------------------------------------- database

/// Font bytes: bundled and static, or loaded from a font directory.
#[derive(Clone)]
pub enum FontBytes {
    /// Compiled into the binary.
    Static(&'static [u8]),
    /// Read from `Ctx::font_dirs`.
    Shared(Arc<Vec<u8>>),
}

impl FontBytes {
    /// The bytes.
    pub fn as_slice(&self) -> &[u8] {
        match self {
            FontBytes::Static(s) => s,
            FontBytes::Shared(v) => v.as_slice(),
        }
    }
}

impl AsRef<[u8]> for FontBytes {
    fn as_ref(&self) -> &[u8] {
        self.as_slice()
    }
}

impl std::fmt::Debug for FontBytes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "FontBytes({} bytes)", self.as_slice().len())
    }
}

/// One face in the database.
#[derive(Debug, Clone)]
pub struct Face {
    /// Family name as stored in the font, such as `Liberation Sans`.
    pub family: String,
    /// CSS weight, 100 to 900.
    pub weight: u16,
    /// Italic or oblique.
    pub italic: bool,
    /// The font file.
    pub data: FontBytes,
    /// Face index inside a collection (`.ttc`); 0 for plain fonts.
    pub index: u32,
    /// Whether the face is one of the bundled fonts.
    pub bundled: bool,
    /// Units per em, read once at load.
    pub units_per_em: u16,
    /// Ascender in font units (positive, above the baseline).
    pub ascender: i16,
    /// Descender in font units (negative, below the baseline).
    pub descender: i16,
    /// Line gap in font units.
    pub line_gap: i16,
    /// Parsed shaping tables, kept for bundled (static) fonts.
    pub(crate) cached: Option<CachedShaper>,
}

/// A parsed shaping face over static bytes, parsed once.
#[derive(Clone)]
pub(crate) struct CachedShaper(Arc<rustybuzz::Face<'static>>);

impl std::fmt::Debug for CachedShaper {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CachedShaper")
    }
}

/// A shaping face, either cached or parsed for this call.
pub enum Shaper<'a> {
    /// Parsed once and shared.
    Cached(&'a rustybuzz::Face<'static>),
    /// Parsed for this call.
    Parsed(Box<rustybuzz::Face<'a>>),
}

impl<'a> std::ops::Deref for Shaper<'a> {
    type Target = rustybuzz::Face<'a>;
    fn deref(&self) -> &Self::Target {
        match self {
            Shaper::Cached(f) => f,
            Shaper::Parsed(f) => f,
        }
    }
}

impl Face {
    /// Whether the face is bold (weight 600 or more).
    pub fn bold(&self) -> bool {
        self.weight >= 600
    }

    /// The font file bytes.
    pub fn bytes(&self) -> &[u8] {
        self.data.as_slice()
    }

    /// A shaping face. `None` only if the font stopped parsing, which the
    /// database rules out at load time.
    pub fn shaper(&self) -> Option<Shaper<'_>> {
        if let Some(c) = &self.cached {
            return Some(Shaper::Cached(&c.0));
        }
        rustybuzz::Face::from_slice(self.bytes(), self.index).map(|f| Shaper::Parsed(Box::new(f)))
    }

    /// Distance between baselines for single-spaced text at `size` points.
    pub fn line_height(&self, size: f32) -> f32 {
        let upem = f32::from(self.units_per_em.max(1));
        let units =
            f32::from(self.ascender) - f32::from(self.descender) + f32::from(self.line_gap.max(0));
        units / upem * size
    }

    /// Ascent above the baseline at `size` points.
    pub fn ascent(&self, size: f32) -> f32 {
        f32::from(self.ascender) / f32::from(self.units_per_em.max(1)) * size
    }

    /// Descent below the baseline at `size` points, as a positive number.
    pub fn descent(&self, size: f32) -> f32 {
        -f32::from(self.descender) / f32::from(self.units_per_em.max(1)) * size
    }

    fn parse(data: FontBytes, index: u32, bundled: bool, family: Option<&str>) -> Option<Face> {
        let face = ttf_parser::Face::parse(data.as_slice(), index).ok()?;
        let family = match family {
            Some(f) => f.to_string(),
            None => family_name(&face)?,
        };
        let weight = face.weight().to_number().clamp(100, 900);
        let italic = face.is_italic() || face.is_oblique();
        let (units_per_em, ascender, descender, line_gap) = (
            face.units_per_em(),
            face.ascender(),
            face.descender(),
            face.line_gap(),
        );
        // rustybuzz must accept it too, so later shaping never fails.
        let cached = match &data {
            FontBytes::Static(bytes) => Some(CachedShaper(Arc::new(rustybuzz::Face::from_slice(
                bytes, index,
            )?))),
            FontBytes::Shared(_) => {
                rustybuzz::Face::from_slice(data.as_slice(), index)?;
                None
            }
        };
        Some(Face {
            family,
            weight,
            italic,
            data,
            index,
            bundled,
            units_per_em,
            ascender,
            descender,
            line_gap,
            cached,
        })
    }
}

fn family_name(face: &ttf_parser::Face<'_>) -> Option<String> {
    family_from_names(face.names())
}

/// The family name: English (US) Unicode names first, then English
/// Macintosh Roman ones (Geeza Pro has only localized Unicode names), then
/// any. The typographic family wins over the legacy family at each step.
fn family_from_names(names: ttf_parser::name::Names<'_>) -> Option<String> {
    use ttf_parser::name_id::{FAMILY, TYPOGRAPHIC_FAMILY};
    let english = |id: u16| {
        names
            .into_iter()
            .filter(|n| n.name_id == id && n.is_unicode())
            // The low byte 0x09 is English.
            .filter(|n| {
                n.language_id & 0xff == 0x09 || n.platform_id == ttf_parser::PlatformId::Unicode
            })
            .find_map(|n| n.to_string().filter(|s| !s.trim().is_empty()))
    };
    let mac = |id: u16| {
        names
            .into_iter()
            .find(|n| {
                n.name_id == id
                    && n.platform_id == ttf_parser::PlatformId::Macintosh
                    && n.language_id == 0
            })
            .map(|n| {
                n.name
                    .iter()
                    .filter(|b| b.is_ascii() && !b.is_ascii_control())
                    .map(|&b| char::from(b))
                    .collect::<String>()
            })
            .filter(|s| !s.trim().is_empty())
    };
    let any = |id: u16| {
        names
            .into_iter()
            .filter(|n| n.name_id == id)
            .find_map(|n| n.to_string().filter(|s| !s.trim().is_empty()))
    };
    english(TYPOGRAPHIC_FAMILY)
        .or_else(|| english(FAMILY))
        .or_else(|| mac(TYPOGRAPHIC_FAMILY))
        .or_else(|| mac(FAMILY))
        .or_else(|| any(TYPOGRAPHIC_FAMILY))
        .or_else(|| any(FAMILY))
}

/// Why a different family was used.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubstitutionKind {
    /// A metric-compatible substitute from the spec's table (`Calibri` to `Carlito`).
    MetricCompatible,
    /// No such family and no metric-compatible substitute: a generic fallback.
    Fallback,
}

/// A substitution that happened while resolving a font. Callers report it as
/// warning `W-FONT-SUBSTITUTED`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Substitution {
    /// The family that was asked for.
    pub requested: String,
    /// The family that was used.
    pub used: String,
    /// Why.
    pub kind: SubstitutionKind,
}

impl Substitution {
    /// The warning code for substitutions.
    pub const WARNING: &'static str = "W-FONT-SUBSTITUTED";

    /// Human-readable warning text.
    pub fn message(&self) -> String {
        match self.kind {
            SubstitutionKind::MetricCompatible => format!(
                "font `{}` is not available; using metric-compatible `{}`",
                self.requested, self.used
            ),
            SubstitutionKind::Fallback => format!(
                "font `{}` is not available and has no metric-compatible substitute; using `{}`",
                self.requested, self.used
            ),
        }
    }

    /// Emit `W-FONT-SUBSTITUTED` on `ctx`.
    pub fn warn(&self, ctx: &Ctx) {
        ctx.warn(Self::WARNING, self.message());
    }
}

/// The outcome of resolving a [`FontSpec`].
#[derive(Debug, Clone)]
pub struct Resolved {
    /// The face to use.
    pub face: Arc<Face>,
    /// Set when the requested family was not available as such.
    pub substitution: Option<Substitution>,
}

/// Faces available for one run: font directories first, then bundled fonts,
/// plus fallback-only system fonts (see [`fallback`]).
#[derive(Debug, Default)]
pub struct FontDb {
    faces: Vec<Arc<Face>>,
    /// System font directories, read only for characters no face covers.
    system: Option<Arc<fallback::SystemFonts>>,
    /// Font files in the font directories that could not be read.
    skipped: Vec<PathBuf>,
}

/// Largest font file read from a font directory.
const MAX_FONT_FILE: u64 = 64 << 20;
/// Most font files read from all font directories.
const MAX_FONT_FILES: usize = 4096;
/// Deepest directory nesting searched.
const MAX_DIR_DEPTH: u32 = 8;
/// Most faces read from one collection file.
const MAX_COLLECTION_FACES: u32 = 64;

impl FontDb {
    /// Only the bundled faces. Shared and built once.
    pub fn bundled() -> &'static FontDb {
        static DB: OnceLock<FontDb> = OnceLock::new();
        static EMPTY: FontDb = FontDb {
            faces: Vec::new(),
            system: None,
            skipped: Vec::new(),
        };
        if let Some(db) = DB.get() {
            return db;
        }
        // Not cached while the fonts are not installed (`external-fonts`).
        if bundled().is_empty() {
            return &EMPTY;
        }
        DB.get_or_init(|| {
            let faces = bundled()
                .iter()
                .filter_map(|f| {
                    let mut face = Face::parse(FontBytes::Static(f.data), 0, true, Some(f.family))?;
                    // Trust the table over OS/2 flags, which vary between releases.
                    face.weight = if f.bold { 700 } else { 400 };
                    face.italic = f.italic;
                    Some(Arc::new(face))
                })
                .collect();
            FontDb {
                faces,
                system: None,
                skipped: Vec::new(),
            }
        })
    }

    /// Bundled faces plus every font found in `dirs`. Faces from `dirs` win over
    /// bundled ones of the same family. Unreadable files are skipped (see
    /// [`FontDb::skipped`]). Directories after [`SYSTEM_FONTS_MARKER`] are not
    /// read here: they become the lazy fallback of [`FontDb::system`].
    pub fn with_dirs(dirs: &[PathBuf]) -> FontDb {
        let (user, system) = fallback::split_dirs(dirs);
        let mut faces = Vec::new();
        let mut skipped = Vec::new();
        let mut files = Vec::new();
        for dir in user {
            collect_font_files(dir, 0, &mut files);
        }
        // Sorted for a deterministic order whatever the file system returns.
        files.sort();
        files.dedup();
        for path in files.into_iter().take(MAX_FONT_FILES) {
            if !load_file(&path, &mut faces) {
                skipped.push(path);
            }
        }
        faces.extend(Self::bundled().faces.iter().cloned());
        FontDb {
            faces,
            system: fallback::SystemFonts::get(system),
            skipped,
        }
    }

    /// The fallback-only system fonts, when `Ctx::font_dirs` has any.
    pub fn system(&self) -> Option<&Arc<fallback::SystemFonts>> {
        self.system.as_ref()
    }

    /// Font files in the font directories that could not be read.
    pub fn skipped(&self) -> &[PathBuf] {
        &self.skipped
    }

    /// The database for `ctx`: bundled faces, plus `ctx.font_dirs` when set.
    /// Databases for font directories are cached per directory list.
    pub fn for_ctx(ctx: &Ctx) -> Arc<FontDb> {
        type Cache = Mutex<Vec<(Vec<PathBuf>, Arc<FontDb>)>>;
        static BUNDLED_ARC: OnceLock<Arc<FontDb>> = OnceLock::new();
        static CACHE: OnceLock<Cache> = OnceLock::new();
        if ctx.font_dirs.is_empty() {
            if let Some(db) = BUNDLED_ARC.get() {
                return db.clone();
            }
            if Self::bundled().faces.is_empty() {
                // Not cached while the fonts are not installed (`external-fonts`).
                return Arc::new(FontDb::default());
            }
            return BUNDLED_ARC
                .get_or_init(|| {
                    Arc::new(FontDb {
                        faces: Self::bundled().faces.clone(),
                        system: None,
                        skipped: Vec::new(),
                    })
                })
                .clone();
        }
        let cache = CACHE.get_or_init(|| Mutex::new(Vec::new()));
        if let Ok(guard) = cache.lock()
            && let Some((_, db)) = guard.iter().find(|(k, _)| *k == ctx.font_dirs)
        {
            return db.clone();
        }
        let db = Arc::new(Self::with_dirs(&ctx.font_dirs));
        fallback::report_unreadable(ctx, &db.skipped);
        if Self::bundled().faces.is_empty() {
            return db;
        }
        if let Ok(mut guard) = cache.lock() {
            if guard.len() >= 16 {
                guard.remove(0);
            }
            guard.push((ctx.font_dirs.clone(), db.clone()));
        }
        db
    }

    /// Every face, font-directory faces first.
    pub fn faces(&self) -> &[Arc<Face>] {
        &self.faces
    }

    /// Distinct family names, in database order.
    pub fn families(&self) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for f in &self.faces {
            if !out.contains(&f.family.as_str()) {
                out.push(&f.family);
            }
        }
        out
    }

    /// The best face of `family` (case-insensitive) for `weight` and `italic`.
    pub fn query(&self, family: &str, weight: u16, italic: bool) -> Option<Arc<Face>> {
        let key = normalize(family);
        let mut best: Option<(u32, &Arc<Face>)> = None;
        for face in self.faces.iter().filter(|f| normalize(&f.family) == key) {
            let score = style_distance(face, weight, italic);
            // Strictly better only, so earlier (font-directory) faces win ties.
            if best.is_none_or(|(s, _)| score < s) {
                best = Some((score, face));
            }
        }
        best.map(|(_, f)| f.clone())
    }

    /// Resolve a font request: the family itself, else its metric-compatible
    /// substitute, else a generic fallback. Never fails while any face exists.
    pub fn resolve(&self, spec: &FontSpec) -> Option<Resolved> {
        let weight = sanitize_weight(spec.weight);
        let requested = spec.family.trim();
        if !requested.is_empty()
            && let Some(face) = self.query(requested, weight, spec.italic)
        {
            return Some(Resolved {
                face,
                substitution: None,
            });
        }
        let (family, kind) = match substitute(requested) {
            Some(f) => (f, SubstitutionKind::MetricCompatible),
            None => (fallback_family(requested), SubstitutionKind::Fallback),
        };
        let face = self
            .query(family, weight, spec.italic)
            .or_else(|| self.query(DEFAULT_FAMILY, weight, spec.italic))
            .or_else(|| self.faces.first().cloned())?;
        let substitution = Some(Substitution {
            requested: if requested.is_empty() {
                "(unnamed)".to_string()
            } else {
                requested.to_string()
            },
            used: face.family.clone(),
            kind,
        });
        Some(Resolved { face, substitution })
    }
}

fn sanitize_weight(weight: u16) -> u16 {
    if weight == 0 {
        400
    } else {
        weight.clamp(100, 900)
    }
}

fn style_distance(face: &Face, weight: u16, italic: bool) -> u32 {
    let italic_penalty = if face.italic == italic { 0 } else { 10_000 };
    // CSS-like: for heavy requests prefer heavier faces, for light ones lighter faces.
    let w = u32::from(face.weight);
    let want = u32::from(weight);
    let diff = w.abs_diff(want);
    let wrong_side = if want >= 500 && w < want || want < 500 && w > want.max(500) {
        1000
    } else {
        0
    };
    italic_penalty + wrong_side + diff
}

fn is_font_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .is_some_and(|e| matches!(e.as_str(), "ttf" | "otf" | "ttc" | "otc"))
}

fn collect_font_files(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    if depth > MAX_DIR_DEPTH || out.len() >= MAX_FONT_FILES {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
    paths.sort();
    for path in paths {
        if out.len() >= MAX_FONT_FILES {
            return;
        }
        // symlink_metadata: never follow links out of the font directory.
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            collect_font_files(&path, depth + 1, out);
        } else if meta.is_file() && meta.len() <= MAX_FONT_FILE && is_font_file(&path) {
            out.push(path);
        }
    }
}

/// Whether a font file's collection header (if any) fits in the file. Check
/// this before giving file bytes to `ttf-parser`: a `ttcf` header with a huge
/// font count trips a debug assertion in `ttf-parser` instead of an error.
pub fn collection_is_sane(data: &[u8]) -> bool {
    if data.get(0..4) != Some(b"ttcf".as_slice()) {
        return true;
    }
    let Some(n) = data.get(8..12) else {
        return false;
    };
    let n = u64::from(u32::from_be_bytes([n[0], n[1], n[2], n[3]]));
    n.saturating_mul(4).saturating_add(12) <= data.len() as u64
}

/// Load every face of one font file. `false` when none could be read.
fn load_file(path: &Path, faces: &mut Vec<Arc<Face>>) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    if bytes.len() as u64 > MAX_FONT_FILE || !collection_is_sane(&bytes) {
        return false;
    }
    let data = Arc::new(bytes);
    let count = ttf_parser::fonts_in_collection(&data)
        .unwrap_or(1)
        .min(MAX_COLLECTION_FACES);
    let before = faces.len();
    for index in 0..count {
        if let Some(face) = Face::parse(FontBytes::Shared(data.clone()), index, false, None) {
            faces.push(Arc::new(face));
        }
    }
    faces.len() > before
}

/// Resolve `spec` against the bundled fonts only.
pub fn resolve(spec: &FontSpec) -> Resolved {
    match FontDb::bundled().resolve(spec) {
        Some(r) => r,
        None => Resolved {
            // Unreachable in practice: the bundled fonts always parse.
            face: Arc::new(Face {
                family: DEFAULT_FAMILY.into(),
                weight: 400,
                italic: false,
                data: FontBytes::Static(&[]),
                index: 0,
                bundled: true,
                units_per_em: 1000,
                ascender: 800,
                descender: -200,
                line_gap: 0,
                cached: None,
            }),
            substitution: None,
        },
    }
}

/// Resolve `spec` against the bundled fonts and `ctx.font_dirs`. Fails with
/// `E-FONT-NONE` only if no font at all is available.
pub fn resolve_in(ctx: &Ctx, spec: &FontSpec) -> Result<Resolved> {
    FontDb::for_ctx(ctx).resolve(spec).ok_or_else(|| {
        if !fonts_installed() {
            return fonts_missing_error();
        }
        oxi_core::OxiError::internal("no fonts are available")
            .with_hint("check the font directories")
    })
}

/// Which substitution resolving `spec` would make in `ctx`, if any. Use it to
/// emit `W-FONT-SUBSTITUTED` (see [`Substitution::warn`]).
pub fn substitution(ctx: &Ctx, spec: &FontSpec) -> Option<Substitution> {
    FontDb::for_ctx(ctx).resolve(spec)?.substitution
}

/// Font data and face index for `spec` in `ctx`: what a PDF or layout engine needs.
pub fn font_bytes(ctx: &Ctx, spec: &FontSpec) -> Result<(FontBytes, u32)> {
    let r = resolve_in(ctx, spec)?;
    Ok((r.face.data.clone(), r.face.index))
}

/// Emits each distinct substitution once per run.
#[derive(Debug, Default)]
pub struct SubstitutionLog {
    seen: Vec<(String, String)>,
}

impl SubstitutionLog {
    /// A new, empty log.
    pub fn new() -> Self {
        Self::default()
    }

    /// Warn about `sub` unless the same pair was already reported.
    pub fn report(&mut self, ctx: &Ctx, sub: Option<&Substitution>) {
        if let Some(sub) = sub {
            let key = (sub.requested.clone(), sub.used.clone());
            if !self.seen.contains(&key) {
                sub.warn(ctx);
                self.seen.push(key);
            }
        }
    }
}
