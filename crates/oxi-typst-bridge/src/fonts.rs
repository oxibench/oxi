//! Fonts for layout: the bundled faces from `oxi-render`, plus faces found in
//! `ctx.font_dirs`. Typst's own font bundle is not linked; those files repeat
//! the metric-compatible faces `oxi-render` already ships.
//!
//! Directories after `oxi_render::fonts::SYSTEM_FONTS_MARKER` are system font
//! directories: they are not read here. When the document has characters no
//! loaded font covers, [`FontSet::add_fallbacks`] asks `oxi-render` for system
//! faces that cover them, so Latin documents never touch system fonts.
//!
//! Reading `ctx.font_dirs` is the one file-system access in this crate; the
//! brief requires it. Only regular files with font extensions are read, the
//! walk is depth- and count-limited, and nothing outside the given directories
//! is touched.

use oxi_core::Ctx;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use typst::foundations::Bytes;
use typst::text::{Font, FontBook};

/// Most font files read from `ctx.font_dirs`.
const MAX_FONT_FILES: usize = 2000;
/// Largest font file read from `ctx.font_dirs`.
const MAX_FONT_BYTES: u64 = 64 << 20;
/// Deepest directory level searched below each font directory.
const MAX_DIR_DEPTH: u32 = 4;

/// Colour emoji fonts, as paths relative to a system font directory, in
/// order of preference. `oxi-render`'s system index skips files over its
/// size cap, and Apple Color Emoji (about 190 MB) is one of them, so these
/// known files are opened by name instead of by a directory walk.
const EMOJI_FILES: &[&str] = &[
    "Apple Color Emoji.ttc",
    "NotoColorEmoji.ttf",
    "noto/NotoColorEmoji.ttf",
    "truetype/noto/NotoColorEmoji.ttf",
    "google-noto-emoji/NotoColorEmoji.ttf",
    "google-noto-color-emoji-fonts/NotoColorEmoji.ttf",
    "seguiemj.ttf",
];
/// Largest emoji font file read.
const MAX_EMOJI_BYTES: u64 = 256 << 20;

/// Preferred body families, in order.
const BODY: &[&str] = &["Carlito", "Liberation Sans", "Libertinus Serif"];
/// Preferred monospace families, in order.
const MONO: &[&str] = &["Liberation Mono", "DejaVu Sans Mono"];

/// The bundled faces from `oxi-render`, parsed once.
/// The same bytes as `oxi-render`'s: there is no second copy of the fonts.
/// Empty, and not cached, while `oxi-render` has no fonts installed (its
/// `external-fonts` build before `install_font_pack`).
fn bundled_fonts() -> &'static [Font] {
    static FONTS: OnceLock<Vec<Font>> = OnceLock::new();
    if let Some(fonts) = FONTS.get() {
        return fonts;
    }
    let faces = oxi_render::fonts::bundled();
    if faces.is_empty() {
        return &[];
    }
    FONTS.get_or_init(|| {
        faces
            .iter()
            .flat_map(|f| Font::iter(Bytes::new(f.data)))
            .collect()
    })
}

/// Fonts available to one compilation.
pub struct FontSet {
    /// Every face, indexed like the book.
    pub fonts: Vec<Font>,
    /// The book built from `fonts`.
    pub book: FontBook,
    /// Lowercase family name to the family's display name.
    families: BTreeMap<String, String>,
    /// Body family.
    pub body: String,
    /// Monospace family.
    pub mono: String,
}

impl FontSet {
    /// Bundled faces plus those in `ctx.font_dirs` (before the system font marker).
    pub fn load(ctx: &Ctx) -> Self {
        let mut fonts: Vec<Font> = bundled_fonts().to_vec();
        let mut read = 0usize;
        let (user, _) = oxi_render::fonts::fallback::split_dirs(&ctx.font_dirs);
        let mut skipped = Vec::new();
        for dir in user {
            scan_dir(dir, 0, &mut read, &mut fonts, &mut skipped);
        }
        if !skipped.is_empty() {
            let shown: Vec<String> = skipped
                .iter()
                .take(5)
                .map(|p| p.display().to_string())
                .collect();
            ctx.warn(
                oxi_render::fonts::fallback::W_UNREADABLE,
                format!(
                    "{} font file(s) could not be read and were skipped: {}",
                    skipped.len(),
                    shown.join(", ")
                ),
            );
        }
        Self::from_fonts(fonts)
    }

    fn from_fonts(fonts: Vec<Font>) -> Self {
        let book = FontBook::from_fonts(fonts.iter());
        let mut families = BTreeMap::new();
        for f in &fonts {
            let name = f.info().family.clone();
            families.entry(name.to_lowercase()).or_insert(name);
        }
        let pick = |prefs: &[&str]| {
            prefs
                .iter()
                .find(|p| families.contains_key(&p.to_lowercase()))
                .map(|p| (*p).to_string())
                .or_else(|| families.values().next().cloned())
                .unwrap_or_default()
        };
        let body = pick(BODY);
        let mono = pick(MONO);
        Self {
            fonts,
            book,
            families,
            body,
            mono,
        }
    }

    /// Characters of `text` that no font of the set covers, in order of first
    /// appearance. Whitespace, controls and joiners are left out.
    pub fn uncovered(&self, text: &str) -> Vec<char> {
        let mut seen: HashSet<char> = HashSet::new();
        let mut out = Vec::new();
        for c in text.chars() {
            if !seen.insert(c) || !oxi_render::fonts::fallback::needs_font(c) {
                continue;
            }
            if !self
                .fonts
                .iter()
                .any(|f| f.info().coverage.contains(c as u32))
            {
                out.push(c);
            }
        }
        out
    }

    /// Add system fallback faces for the characters of `text` that no font
    /// covers. Nothing is read when every character is covered. Emits
    /// `W-FONT-MISSING-GLYPHS` once per script that still has no font.
    pub fn add_fallbacks(&mut self, ctx: &Ctx, text: &str) {
        let mut chars = self.uncovered(text);
        if chars.is_empty() {
            return;
        }
        let groups = oxi_render::fonts::fallback::classify(&chars);
        let has_emoji = groups
            .iter()
            .any(|g| matches!(g, Some(oxi_render::fonts::fallback::Group::Emoji)));
        if has_emoji {
            let (_, sys) = oxi_render::fonts::fallback::split_dirs(&ctx.font_dirs);
            if let Some(font) = emoji_font(sys) {
                chars.retain(|&c| !font.info().coverage.contains(c as u32));
                self.fonts.push(font);
                self.book = FontBook::from_fonts(self.fonts.iter());
                if chars.is_empty() {
                    return;
                }
            }
        }
        let found = oxi_render::fonts::fallback_for_chars(ctx, &chars, &[400, 700]);
        if found.faces.is_empty() {
            return;
        }
        for face in found.faces {
            if let Some(font) = Font::new(Bytes::new(face.data.clone()), face.index) {
                self.fonts.push(font);
            }
        }
        self.book = FontBook::from_fonts(self.fonts.iter());
    }

    /// Whether a family is available, ignoring case.
    pub fn has(&self, family: &str) -> bool {
        self.families.contains_key(&family.trim().to_lowercase())
    }
}

/// Resolves requested families and reports each substitution once.
pub struct Resolver<'a> {
    set: &'a FontSet,
    reported: BTreeSet<String>,
    /// Substitutions made, `(requested, used)`, in order.
    pub substituted: Vec<(String, String)>,
}

impl<'a> Resolver<'a> {
    /// A resolver over `set`.
    pub fn new(set: &'a FontSet) -> Self {
        Self {
            set,
            reported: BTreeSet::new(),
            substituted: Vec::new(),
        }
    }

    /// The monospace family.
    pub fn mono(&self) -> String {
        self.set.mono.clone()
    }

    /// The family to use for `requested`. Emits `W-FONT-SUBSTITUTED` the first
    /// time a family is replaced.
    pub fn resolve(&mut self, ctx: &Ctx, requested: &str) -> String {
        let requested = requested.trim();
        if requested.is_empty() {
            return self.set.body.clone();
        }
        if self.set.has(requested) {
            return requested.to_string();
        }
        // Keep a serif document serif: `Georgia` gives `Liberation Serif`.
        let used = oxi_render::fonts::substitute(requested)
            .or_else(|| Some(oxi_render::fonts::closest_family(requested)))
            .filter(|s| self.set.has(s))
            .map(str::to_string)
            .unwrap_or_else(|| {
                let l = requested.to_lowercase();
                if l.contains("mono")
                    || l.contains("courier")
                    || l.contains("consol")
                    || l.contains("code")
                {
                    self.set.mono.clone()
                } else {
                    self.set.body.clone()
                }
            });
        if self.reported.insert(requested.to_lowercase()) {
            ctx.warn(
                "W-FONT-SUBSTITUTED",
                format!("font `{requested}` is not available; `{used}` was used instead"),
            );
            self.substituted.push((requested.to_string(), used.clone()));
        }
        used
    }
}

/// The first colour emoji font of [`EMOJI_FILES`] found in the system font
/// directories `sys`, read once per process. `None` when there is none.
fn emoji_font(sys: &[PathBuf]) -> Option<Font> {
    static CACHE: OnceLock<Mutex<BTreeMap<Vec<PathBuf>, Option<Font>>>> = OnceLock::new();
    if sys.is_empty() {
        return None;
    }
    let cache = CACHE.get_or_init(|| Mutex::new(BTreeMap::new()));
    // A poisoned lock only means another thread panicked mid-insert; the map
    // itself is still usable.
    let mut map = cache.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(found) = map.get(sys) {
        return found.clone();
    }
    let found = sys
        .iter()
        .flat_map(|dir| EMOJI_FILES.iter().map(move |f| dir.join(f)))
        .find_map(|path| read_emoji_font(&path));
    map.insert(sys.to_vec(), found.clone());
    found
}

/// The first face of the font file at `path` that has emoji glyphs.
fn read_emoji_font(path: &Path) -> Option<Font> {
    // Do not follow a symbolic link, and read regular files only.
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_EMOJI_BYTES {
        return None;
    }
    let data = std::fs::read(path).ok()?;
    if data.len() as u64 > MAX_EMOJI_BYTES || !oxi_render::fonts::collection_is_sane(&data) {
        return None;
    }
    Font::iter(Bytes::new(data)).find(|f| f.info().coverage.contains(0x1F600))
}

fn is_font_file(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        matches!(
            e.to_ascii_lowercase().as_str(),
            "ttf" | "otf" | "ttc" | "otc"
        )
    })
}

/// Read font files below `dir`. Errors (missing directory, unreadable file) skip the entry.
fn scan_dir(
    dir: &Path,
    depth: u32,
    read: &mut usize,
    fonts: &mut Vec<Font>,
    skipped: &mut Vec<std::path::PathBuf>,
) {
    if depth > MAX_DIR_DEPTH || *read >= MAX_FONT_FILES {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<_> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
    paths.sort();
    for path in paths {
        if *read >= MAX_FONT_FILES {
            return;
        }
        // Do not follow symbolic links out of the directory.
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            scan_dir(&path, depth + 1, read, fonts, skipped);
        } else if meta.is_file()
            && is_font_file(&path)
            && meta.len() <= MAX_FONT_BYTES
            && let Ok(data) = std::fs::read(&path)
        {
            if !oxi_render::fonts::collection_is_sane(&data) {
                skipped.push(path);
                continue;
            }
            *read += 1;
            let before = fonts.len();
            fonts.extend(Font::iter(Bytes::new(data)));
            if fonts.len() == before {
                skipped.push(path);
            }
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Registry;
    use std::sync::Arc;

    #[test]
    fn bundled_fonts_load_and_substitute() {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let set = FontSet::load(&ctx);
        assert!(!set.fonts.is_empty());
        assert!(!set.body.is_empty() && !set.mono.is_empty());
        let mut r = Resolver::new(&set);
        let body = set.body.clone();
        assert_eq!(r.resolve(&ctx, &body), body);
        let used = r.resolve(&ctx, "Calibri");
        assert!(set.has(&used));
        r.resolve(&ctx, "calibri");
        r.resolve(&ctx, "No Such Font 123");
        assert_eq!(r.substituted.len(), 2, "{:?}", r.substituted);
    }

    #[test]
    fn missing_font_dir_is_ignored() {
        let mut ctx = Ctx::new(Arc::new(Registry::new()));
        ctx.font_dirs = vec!["/nonexistent/oxibench/fonts".into()];
        let set = FontSet::load(&ctx);
        assert_eq!(set.fonts.len(), bundled_fonts().len());
    }
}
