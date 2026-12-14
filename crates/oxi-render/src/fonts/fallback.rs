//! Fallback fonts for characters no bundled or `--font-dir` font can draw.
//!
//! The shells append [`SYSTEM_FONTS_MARKER`] and the platform's font
//! directories to `Ctx::font_dirs`. Directories after the marker are never
//! used for a requested family: their fonts only draw characters that the
//! other fonts lack, so a Latin document looks the same with or without them.
//!
//! Everything is lazy. Nothing is listed or read until a run meets a character
//! that no other font covers. Then each font file's table directory, `name`,
//! `OS/2` and `cmap` offsets are read (not the whole file), and only the
//! `cmap` of a candidate is read to check coverage. A chosen face is read in
//! full once. Results are cached for the life of the process.
//!
//! Fonts are chosen per script by `cmap` coverage. Well-known families for the
//! script (Hiragino and Noto CJK for Japanese, Geeza Pro and Noto Arabic for
//! Arabic, Microsoft YaHei for Chinese, ...) are tried first, but only win if
//! they cover the text.

use super::{Face, FontBytes, FontDb, MAX_COLLECTION_FACES, MAX_FONT_FILE, collect_font_files};
use oxi_core::Ctx;
use rustybuzz::ttf_parser;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use unicode_script::{Script, UnicodeScript};

/// The entry in `Ctx::font_dirs` after which every directory is fallback only.
/// `oxi-io` spells the same value (`oxi_io::system_fonts::SYSTEM_FONTS_MARKER`).
pub const SYSTEM_FONTS_MARKER: &str = "\u{0}oxi:system-fonts";

/// Warning for characters that no font can draw, once per script.
pub const W_MISSING_GLYPHS: &str = "W-FONT-MISSING-GLYPHS";

/// Warning for font files that could not be read.
pub const W_UNREADABLE: &str = "W-FONT-UNREADABLE";

/// Most tables read from one face's table directory.
const MAX_TABLES: usize = 512;
/// Largest `cmap` table read.
const MAX_CMAP: u32 = 16 << 20;
/// Largest `name` table read.
const MAX_NAME: u32 = 1 << 20;
/// Most fallback faces chosen for one script.
const MAX_FACES_PER_GROUP: usize = 4;
/// Most faces one `select` reads in full and tries to parse. Faces whose
/// headers look fine but that do not parse are dropped for good, so a
/// directory full of them costs at most this many parses per question.
const MAX_PARSE_ATTEMPTS: usize = 64;
/// Most bytes of `cmap` tables kept in memory per directory list. Tables
/// past the budget are read again when needed instead of kept.
const CMAP_CACHE_BUDGET: usize = 64 << 20;

/// Split `Ctx::font_dirs` into the user's directories and the fallback-only
/// system directories after [`SYSTEM_FONTS_MARKER`].
pub fn split_dirs(dirs: &[PathBuf]) -> (&[PathBuf], &[PathBuf]) {
    match dirs
        .iter()
        .position(|d| d.as_os_str() == SYSTEM_FONTS_MARKER)
    {
        Some(i) => (
            dirs.get(..i).unwrap_or_default(),
            dirs.get(i + 1..).unwrap_or_default(),
        ),
        None => (dirs, &[]),
    }
}

// ------------------------------------------------------------------ scripts

/// A script, or a group of scripts that share fonts, for choosing fallbacks
/// and naming what is missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Group {
    /// Hiragana, Katakana, and Han in text that also has kana.
    Japanese,
    /// Han and Bopomofo without kana.
    Chinese,
    /// Hangul.
    Korean,
    /// Emoji pictographs.
    Emoji,
    /// Other symbols and punctuation of no particular script.
    Symbols,
    /// Any other script, such as Arabic or Devanagari.
    Script(Script),
}

impl Group {
    /// Name for messages, such as `Arabic`.
    pub fn name(self) -> &'static str {
        match self {
            Group::Japanese => "Japanese",
            Group::Chinese => "Chinese",
            Group::Korean => "Korean",
            Group::Emoji => "Emoji",
            Group::Symbols => "Symbol",
            Group::Script(s) => s.full_name(),
        }
    }

    /// Families known to cover this group well, best first (lowercase,
    /// matched exactly). They are preferred among fonts that cover the text.
    fn hints(self) -> &'static [&'static str] {
        match self {
            Group::Japanese => &[
                "hiragino sans",
                "hiragino kaku gothic pron",
                "hiragino kaku gothic stdn",
                "hiragino kaku gothic pro",
                "yu gothic",
                "yu gothic ui",
                "noto sans cjk jp",
                "noto sans jp",
                "source han sans jp",
                "source han sans",
                "meiryo",
                "ms gothic",
                "ipaexgothic",
                "ipagothic",
                "takaogothic",
                "noto sans cjk sc",
            ],
            Group::Chinese => &[
                "pingfang sc",
                "hiragino sans gb",
                "heiti sc",
                "stheiti",
                "noto sans cjk sc",
                "noto sans sc",
                "source han sans sc",
                "source han sans cn",
                "microsoft yahei",
                "microsoft yahei ui",
                "dengxian",
                "simhei",
                "simsun",
                "wenquanyi zen hei",
                "wenquanyi micro hei",
                "droid sans fallback",
                "noto sans cjk tc",
                "pingfang tc",
                "microsoft jhenghei",
            ],
            Group::Korean => &[
                "apple sd gothic neo",
                "noto sans cjk kr",
                "noto sans kr",
                "source han sans kr",
                "malgun gothic",
                "nanumgothic",
                "nanum gothic",
                "gulim",
                "unbatang",
            ],
            Group::Emoji => &[
                "apple color emoji",
                "noto color emoji",
                "segoe ui emoji",
                "twemoji mozilla",
                "noto emoji",
                "segoe ui symbol",
                "apple symbols",
            ],
            Group::Symbols => &[
                "apple symbols",
                "segoe ui symbol",
                "noto sans symbols",
                "noto sans symbols 2",
                "noto sans math",
                "stix two math",
                "dejavu sans",
                "arial unicode ms",
            ],
            Group::Script(s) => script_hints(s),
        }
    }
}

fn script_hints(s: Script) -> &'static [&'static str] {
    match s {
        Script::Arabic => &[
            "geeza pro",
            "sf arabic",
            "noto naskh arabic",
            "noto sans arabic",
            "segoe ui",
            "arial",
            "tahoma",
            "dejavu sans",
        ],
        Script::Hebrew => &[
            "sf hebrew",
            "arial hebrew",
            "noto sans hebrew",
            "segoe ui",
            "arial",
            "david",
            "dejavu sans",
            "liberation sans",
        ],
        Script::Devanagari => &[
            "kohinoor devanagari",
            "devanagari sangam mn",
            "noto sans devanagari",
            "nirmala ui",
            "mangal",
            "lohit devanagari",
        ],
        Script::Bengali => &[
            "kohinoor bangla",
            "bangla sangam mn",
            "noto sans bengali",
            "nirmala ui",
            "vrinda",
            "lohit bengali",
        ],
        Script::Gujarati => &[
            "kohinoor gujarati",
            "gujarati sangam mn",
            "noto sans gujarati",
            "nirmala ui",
            "shruti",
        ],
        Script::Telugu => &[
            "kohinoor telugu",
            "telugu sangam mn",
            "noto sans telugu",
            "nirmala ui",
            "gautami",
        ],
        Script::Tamil => &["tamil sangam mn", "noto sans tamil", "nirmala ui", "latha"],
        Script::Thai => &[
            "thonburi",
            "noto sans thai",
            "leelawadee ui",
            "leelawadee",
            "tahoma",
        ],
        Script::Greek | Script::Cyrillic | Script::Latin => {
            &["dejavu sans", "noto sans", "segoe ui", "arial unicode ms"]
        }
        _ => &[],
    }
}

/// Whether a character needs a glyph from some font. Whitespace, controls and
/// default-ignorable characters (joiners, variation selectors, bidi marks)
/// do not: they stay with the text around them.
pub fn needs_font(c: char) -> bool {
    !(c.is_control() || c.is_whitespace() || is_default_ignorable(c))
}

fn is_default_ignorable(c: char) -> bool {
    matches!(
        c as u32,
        0x00AD
            | 0x034F
            | 0x061C
            | 0x115F..=0x1160
            | 0x17B4..=0x17B5
            | 0x180B..=0x180F
            | 0x200B..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x206F
            | 0x3164
            | 0xFE00..=0xFE0F
            | 0xFEFF
            | 0xFFA0
            | 0x1BCA0..=0x1BCA3
            | 0x1D173..=0x1D17A
            | 0xE0000..=0xE0FFF
    )
}

fn is_emoji(c: char) -> bool {
    matches!(
        c as u32,
        0x1F000..=0x1FAFF
            | 0x2600..=0x27BF
            | 0x231A..=0x231B
            | 0x23E9..=0x23FA
            | 0x2B50
            | 0x2B55
            | 0x3030
            | 0x303D
            | 0x3297
            | 0x3299
    )
}

fn is_kana(c: char) -> bool {
    matches!(c.script(), Script::Hiragana | Script::Katakana)
}

fn strong_group(c: char, japanese: bool) -> Option<Group> {
    match c.script() {
        Script::Han | Script::Bopomofo => Some(if japanese {
            Group::Japanese
        } else {
            Group::Chinese
        }),
        Script::Hiragana | Script::Katakana => Some(Group::Japanese),
        Script::Hangul => Some(Group::Korean),
        Script::Common | Script::Inherited | Script::Unknown => None,
        s => Some(Group::Script(s)),
    }
}

/// The group of each character of `chars`, in order (`None` for characters
/// that need no font). Punctuation and marks of no script take the group of
/// the text before them (else after them), so `。` after kana counts as
/// Japanese; emoji are their own group. Han counts as Japanese when `chars`
/// has kana anywhere.
pub fn classify(chars: &[char]) -> Vec<Option<Group>> {
    let japanese = chars.iter().any(|&c| is_kana(c));
    let mut out: Vec<Option<Group>> = Vec::with_capacity(chars.len());
    let mut last: Option<Group> = None;
    let mut pending: Vec<usize> = Vec::new();
    for (i, &c) in chars.iter().enumerate() {
        if !needs_font(c) {
            out.push(None);
            continue;
        }
        if is_emoji(c) {
            out.push(Some(Group::Emoji));
            continue;
        }
        match strong_group(c, japanese) {
            Some(g) => {
                for p in pending.drain(..) {
                    if let Some(slot) = out.get_mut(p) {
                        *slot = Some(g);
                    }
                }
                last = Some(g);
                out.push(Some(g));
            }
            None => match last {
                Some(g) => out.push(Some(g)),
                None => {
                    pending.push(i);
                    out.push(Some(Group::Symbols));
                }
            },
        }
    }
    out
}

// ------------------------------------------------------------------ index

/// One face in a fallback directory, known by its tables only.
#[derive(Debug, Clone)]
struct Entry {
    path: PathBuf,
    index: u32,
    family: String,
    family_lower: String,
    weight: u16,
    italic: bool,
    cmap_offset: u64,
    cmap_len: u32,
}

#[derive(Debug, Default)]
struct Index {
    entries: Vec<Entry>,
    /// Font files whose tables could not be read.
    skipped: Vec<PathBuf>,
}

fn be_u16(b: &[u8], at: usize) -> Option<u16> {
    let s = b.get(at..at.checked_add(2)?)?;
    Some(u16::from_be_bytes([*s.first()?, *s.get(1)?]))
}

fn be_u32(b: &[u8], at: usize) -> Option<u32> {
    let s = b.get(at..at.checked_add(4)?)?;
    Some(u32::from_be_bytes([
        *s.first()?,
        *s.get(1)?,
        *s.get(2)?,
        *s.get(3)?,
    ]))
}

/// Read `len` bytes at `offset`, failing if they are not all inside the file.
fn read_at<R: Read + Seek>(r: &mut R, file_len: u64, offset: u64, len: usize) -> Option<Vec<u8>> {
    let end = offset.checked_add(len as u64)?;
    if end > file_len {
        return None;
    }
    r.seek(SeekFrom::Start(offset)).ok()?;
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf).ok()?;
    Some(buf)
}

fn is_sfnt(tag: &[u8]) -> bool {
    matches!(tag, [0, 1, 0, 0] | b"OTTO" | b"true")
}

/// Faces of one font file, from its headers. `None` when the file is not a
/// font or its tables cannot be read; empty when it is a font no fallback
/// may use (a last-resort font, a private system face).
fn scan_file(path: &Path) -> Option<Vec<Entry>> {
    let (mut f, len) = open_font(path)?;
    scan_reader(&mut f, len, path)
}

/// Open a font file for reading and return it with its length. The file may
/// have changed since the directory was listed, so the opened handle itself
/// must be a regular file no larger than [`MAX_FONT_FILE`]. On Unix the open
/// neither follows a symbolic link nor waits on a named pipe or device.
fn open_font(path: &Path) -> Option<(std::fs::File, u64)> {
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let f = opts.open(path).ok()?;
    let meta = f.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_FONT_FILE {
        return None;
    }
    Some((f, meta.len()))
}

fn scan_reader<R: Read + Seek>(r: &mut R, len: u64, path: &Path) -> Option<Vec<Entry>> {
    let head = read_at(r, len, 0, 12)?;
    let tag = head.get(0..4)?;
    let offsets: Vec<u32> = if tag == b"ttcf" {
        let n = be_u32(&head, 8)?;
        // The whole offset table must fit, or ttf-parser trips on it later.
        if u64::from(n) * 4 + 12 > len {
            return None;
        }
        let n = n.min(MAX_COLLECTION_FACES);
        let raw = read_at(r, len, 12, (n as usize).checked_mul(4)?)?;
        (0..n as usize)
            .filter_map(|i| be_u32(&raw, i * 4))
            .collect()
    } else if is_sfnt(tag) {
        vec![0]
    } else {
        return None;
    };
    let mut out = Vec::new();
    let mut readable = false;
    for (i, off) in offsets.iter().enumerate() {
        if let Some(e) = scan_face(r, len, path, i as u32, u64::from(*off)) {
            readable = true;
            out.extend(e);
        }
    }
    readable.then_some(out)
}

/// One face's entry: `None` when its tables cannot be read, `Some(None)`
/// when it is readable but excluded.
fn scan_face<R: Read + Seek>(
    r: &mut R,
    len: u64,
    path: &Path,
    index: u32,
    offset: u64,
) -> Option<Option<Entry>> {
    let hdr = read_at(r, len, offset, 12)?;
    if !is_sfnt(hdr.get(0..4)?) {
        return None;
    }
    let n = usize::from(be_u16(&hdr, 4)?).min(MAX_TABLES);
    let recs = read_at(r, len, offset.checked_add(12)?, n.checked_mul(16)?)?;
    let (mut cmap, mut name, mut os2) = (None, None, None);
    // Tables `Face::parse` needs, with their least lengths: a face without
    // them could claim characters but never be used.
    let mut required = [
        (*b"head", 54u32, false),
        (*b"hhea", 36, false),
        (*b"maxp", 6, false),
    ];
    for rec in recs.as_chunks::<16>().0 {
        let at = (be_u32(rec, 8)?, be_u32(rec, 12)?);
        let tag = rec.get(0..4)?;
        match tag {
            b"cmap" => cmap = Some(at),
            b"name" => name = Some(at),
            b"OS/2" => os2 = Some(at),
            _ => {}
        }
        for (t, min, found) in required.iter_mut() {
            if tag == t.as_slice()
                && at.1 >= *min
                && u64::from(at.0).checked_add(u64::from(at.1))? <= len
            {
                *found = true;
            }
        }
    }
    if required.iter().any(|(_, _, found)| !found) {
        return None;
    }
    let (cmap_offset, cmap_len) = cmap?;
    if cmap_len == 0 || cmap_len > MAX_CMAP {
        return None;
    }
    if u64::from(cmap_offset).checked_add(u64::from(cmap_len))? > len {
        return None;
    }
    let (name_off, name_len) = name?;
    if name_len > MAX_NAME {
        return None;
    }
    let name_data = read_at(r, len, u64::from(name_off), name_len as usize)?;
    let names = ttf_parser::name::Table::parse(&name_data)?.names;
    let family = super::family_from_names(names)
        .or_else(|| path.file_stem().map(|s| s.to_string_lossy().into_owned()))?;
    let family_lower = super::normalize(&family);
    // Last-resort fonts draw a box for everything; Apple's dot-named faces are private.
    if family_lower.starts_with('.') || family_lower.replace(' ', "") == "lastresort" {
        return Some(None);
    }
    let (weight, italic) = os2
        .and_then(|(o, l)| read_at(r, len, u64::from(o), (l as usize).min(64)))
        .map(|t| {
            let w = be_u16(&t, 4).unwrap_or(400).clamp(100, 900);
            let sel = be_u16(&t, 62).unwrap_or(0);
            (w, sel & 0x0001 != 0 || sel & 0x0200 != 0)
        })
        .unwrap_or((400, false));
    Some(Some(Entry {
        path: path.to_path_buf(),
        index,
        family,
        family_lower,
        weight,
        italic,
        cmap_offset: u64::from(cmap_offset),
        cmap_len,
    }))
}

fn build_index(dirs: &[PathBuf]) -> Index {
    let mut files = Vec::new();
    for dir in dirs {
        collect_font_files(dir, 0, &mut files);
    }
    // Sorted so the choice does not depend on directory order.
    files.sort();
    files.dedup();
    let mut index = Index::default();
    for path in files {
        match scan_file(&path) {
            Some(mut faces) => index.entries.append(&mut faces),
            // Fonts the operating system ships (bitmap-only faces and the
            // like) are skipped quietly: nobody can fix them.
            None if os_owned(&path) => {}
            None => index.skipped.push(path),
        }
    }
    index
}

fn style_cost(weight: u16, italic: bool, want_weight: u16, want_italic: bool) -> u32 {
    let italic_penalty = if italic == want_italic { 0 } else { 10_000 };
    italic_penalty + u32::from(weight.abs_diff(want_weight))
}

fn covers_table(table: &ttf_parser::cmap::Table<'_>, c: char) -> bool {
    table
        .subtables
        .into_iter()
        .filter(|s| s.is_unicode())
        .any(|s| s.glyph_index(c as u32).is_some_and(|g| g.0 != 0))
}

/// Where a `cmap` table lives: faces of a collection often share one.
type CmapKey = (PathBuf, u64, u32);

/// `cmap` tables read so far, each once however many faces share it, up to
/// a byte budget.
#[derive(Debug, Default)]
struct CmapCache {
    tables: HashMap<CmapKey, Option<Arc<Vec<u8>>>>,
    bytes: usize,
}

/// Fallback fonts from a list of directories. Shared by every run with the
/// same directories; nothing is read before the first question.
pub struct SystemFonts {
    dirs: Vec<PathBuf>,
    index: OnceLock<Index>,
    cmaps: Mutex<CmapCache>,
    cmap_budget: usize,
    files: Mutex<HashMap<PathBuf, Option<Arc<Vec<u8>>>>>,
    faces: Mutex<HashMap<usize, Option<Arc<Face>>>>,
    order: Mutex<HashMap<Group, Arc<Vec<usize>>>>,
    reported_unreadable: AtomicBool,
}

impl std::fmt::Debug for SystemFonts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SystemFonts")
            .field("dirs", &self.dirs)
            .field("indexed", &self.index.get().is_some())
            .finish_non_exhaustive()
    }
}

impl SystemFonts {
    /// Fallback fonts from `dirs`, cached per directory list. `None` for an
    /// empty list.
    pub fn get(dirs: &[PathBuf]) -> Option<Arc<SystemFonts>> {
        if dirs.is_empty() {
            return None;
        }
        static CACHE: OnceLock<Mutex<Vec<Arc<SystemFonts>>>> = OnceLock::new();
        let cache = CACHE.get_or_init(|| Mutex::new(Vec::new()));
        let mut guard = cache.lock().ok()?;
        if let Some(s) = guard.iter().find(|s| s.dirs == dirs) {
            return Some(s.clone());
        }
        let s = Arc::new(SystemFonts::new(dirs.to_vec()));
        if guard.len() >= 8 {
            guard.remove(0);
        }
        guard.push(s.clone());
        Some(s)
    }

    fn new(dirs: Vec<PathBuf>) -> Self {
        Self {
            dirs,
            index: OnceLock::new(),
            cmaps: Mutex::new(CmapCache::default()),
            cmap_budget: CMAP_CACHE_BUDGET,
            files: Mutex::new(HashMap::new()),
            faces: Mutex::new(HashMap::new()),
            order: Mutex::new(HashMap::new()),
            reported_unreadable: AtomicBool::new(false),
        }
    }

    /// The directories searched.
    pub fn dirs(&self) -> &[PathBuf] {
        &self.dirs
    }

    /// Whether the directories were listed yet (they are only on first need).
    pub fn is_indexed(&self) -> bool {
        self.index.get().is_some()
    }

    fn index(&self) -> &Index {
        self.index.get_or_init(|| build_index(&self.dirs))
    }

    /// Number of faces found (lists the directories if not done yet).
    pub fn face_count(&self) -> usize {
        self.index().entries.len()
    }

    /// Warn once (per process and directory list) about font files that
    /// could not be read.
    pub fn report_unreadable(&self, ctx: &Ctx) {
        let skipped = &self.index().skipped;
        if skipped.is_empty() || self.reported_unreadable.swap(true, Ordering::Relaxed) {
            return;
        }
        warn_unreadable(ctx, skipped);
    }

    fn cmap(&self, i: usize) -> Option<Arc<Vec<u8>>> {
        let e = self.index().entries.get(i)?;
        let key: CmapKey = (e.path.clone(), e.cmap_offset, e.cmap_len);
        if let Ok(guard) = self.cmaps.lock()
            && let Some(c) = guard.tables.get(&key)
        {
            return c.clone();
        }
        let data = open_font(&e.path)
            .and_then(|(mut f, len)| read_at(&mut f, len, e.cmap_offset, e.cmap_len as usize));
        let data = data
            .filter(|d| ttf_parser::cmap::Table::parse(d).is_some())
            .map(Arc::new);
        if let Ok(mut guard) = self.cmaps.lock() {
            let size = data.as_ref().map_or(0, |d| d.len());
            let total = guard.bytes.saturating_add(size);
            // Past the budget the table is used but not kept; failures cost
            // nothing to keep.
            if total <= self.cmap_budget && !guard.tables.contains_key(&key) {
                guard.bytes = total;
                guard.tables.insert(key, data.clone());
            }
        }
        data
    }

    /// Bytes of `cmap` tables held in the cache.
    #[cfg(test)]
    fn cmap_cache_bytes(&self) -> (usize, usize) {
        self.cmaps
            .lock()
            .map(|g| (g.tables.len(), g.bytes))
            .unwrap_or_default()
    }

    /// How many of `chars` face `i` has glyphs for.
    fn count(&self, i: usize, chars: &[char]) -> usize {
        let Some(data) = self.cmap(i) else {
            return 0;
        };
        let Some(table) = ttf_parser::cmap::Table::parse(&data) else {
            return 0;
        };
        chars.iter().filter(|&&c| covers_table(&table, c)).count()
    }

    fn covers(&self, i: usize, c: char) -> bool {
        self.count(i, &[c]) == 1
    }

    /// Candidate faces for `group`, best first: known families for the group
    /// (in hint order), then the rest, each by closeness to a regular face
    /// and then by path.
    fn order(&self, group: Group) -> Arc<Vec<usize>> {
        if let Ok(guard) = self.order.lock()
            && let Some(o) = guard.get(&group)
        {
            return o.clone();
        }
        let entries = &self.index().entries;
        let hints = group.hints();
        let noto = match group {
            Group::Script(s) => {
                let n = s.full_name().to_lowercase();
                vec![format!("noto sans {n}"), format!("noto serif {n}")]
            }
            _ => Vec::new(),
        };
        let rank = |e: &Entry| {
            hints
                .iter()
                .position(|h| *h == e.family_lower)
                .or_else(|| {
                    noto.iter()
                        .position(|h| *h == e.family_lower)
                        .map(|p| hints.len() + p)
                })
                .unwrap_or(usize::MAX)
        };
        let mut idx: Vec<usize> = (0..entries.len()).collect();
        idx.sort_by_key(|&i| {
            entries.get(i).map(|e| {
                (
                    rank(e),
                    style_cost(e.weight, e.italic, 400, false),
                    e.path.clone(),
                    e.index,
                )
            })
        });
        let o = Arc::new(idx);
        if let Ok(mut guard) = self.order.lock() {
            guard.insert(group, o.clone());
        }
        o
    }

    fn file(&self, path: &Path) -> Option<Arc<Vec<u8>>> {
        if let Ok(guard) = self.files.lock()
            && let Some(d) = guard.get(path)
        {
            return d.clone();
        }
        let data = open_font(path)
            .and_then(|(f, len)| {
                let mut buf = Vec::with_capacity(usize::try_from(len).ok()?);
                f.take(MAX_FONT_FILE.saturating_add(1))
                    .read_to_end(&mut buf)
                    .ok()?;
                Some(buf)
            })
            .filter(|d| d.len() as u64 <= MAX_FONT_FILE && super::collection_is_sane(d))
            .map(Arc::new);
        if let Ok(mut guard) = self.files.lock() {
            guard.insert(path.to_path_buf(), data.clone());
        }
        data
    }

    /// Whether face `i` was already read (and parsed, or found unparsable).
    fn face_is_cached(&self, i: usize) -> bool {
        self.faces.lock().is_ok_and(|g| g.contains_key(&i))
    }

    /// The parsed face `i`, read in full on first use.
    fn face(&self, i: usize) -> Option<Arc<Face>> {
        if let Ok(guard) = self.faces.lock()
            && let Some(f) = guard.get(&i)
        {
            return f.clone();
        }
        let face = self.index().entries.get(i).and_then(|e| {
            let data = self.file(&e.path)?;
            Face::parse(FontBytes::Shared(data), e.index, false, None).map(Arc::new)
        });
        if let Ok(mut guard) = self.faces.lock() {
            guard.insert(i, face.clone());
        }
        face
    }

    /// The face of `i`'s family closest to `weight` and `italic` that has
    /// `c`, else `i` itself.
    fn variant(&self, i: usize, weight: u16, italic: bool, c: Option<char>) -> usize {
        let entries = &self.index().entries;
        let Some(base) = entries.get(i) else {
            return i;
        };
        let mut best = (style_cost(base.weight, base.italic, weight, italic), i);
        for (j, e) in entries.iter().enumerate() {
            if j == i || e.family_lower != base.family_lower {
                continue;
            }
            let cost = style_cost(e.weight, e.italic, weight, italic);
            if cost < best.0 && c.is_none_or(|c| self.covers(j, c)) {
                best = (cost, j);
            }
        }
        best.1
    }

    /// Choose faces for `group` that together cover as many of `chars` as
    /// possible: the best-ranked face covering all of them, else greedily
    /// the face covering most. Returns face ids, best first.
    fn select(&self, group: Group, chars: &[char], exclude: &[usize]) -> Vec<usize> {
        let mut remaining: Vec<char> = chars.to_vec();
        remaining.sort_unstable();
        remaining.dedup();
        let order = self.order(group);
        let mut picked: Vec<usize> = Vec::new();
        // Faces already chosen elsewhere, and faces known not to parse (from
        // this or an earlier question), are never candidates.
        let mut skip: HashSet<usize> = exclude.iter().copied().collect();
        if let Ok(guard) = self.faces.lock() {
            skip.extend(guard.iter().filter(|(_, f)| f.is_none()).map(|(&i, _)| i));
        }
        let mut attempts = 0usize;
        while !remaining.is_empty() && picked.len() < MAX_FACES_PER_GROUP {
            let mut best: Option<(usize, usize)> = None;
            for &i in order.iter() {
                if skip.contains(&i) {
                    continue;
                }
                let n = self.count(i, &remaining);
                if n > best.map_or(0, |b| b.0) {
                    best = Some((n, i));
                }
                if n == remaining.len() {
                    break;
                }
            }
            let Some((_, i)) = best else {
                break;
            };
            // `face` caches a failure, so a dead face is dropped for good.
            if !self.face_is_cached(i) {
                if attempts >= MAX_PARSE_ATTEMPTS {
                    break;
                }
                attempts += 1;
            }
            skip.insert(i);
            if self.face(i).is_none() {
                continue;
            }
            remaining.retain(|&c| !self.covers(i, c));
            picked.push(i);
        }
        picked
    }

    /// Family name of face `i`.
    fn family(&self, i: usize) -> Option<&str> {
        self.index().entries.get(i).map(|e| e.family.as_str())
    }
}

/// Whether `path` lies in a font folder the operating system owns.
fn os_owned(path: &Path) -> bool {
    let s = path.to_string_lossy();
    s.starts_with("/System/Library/")
        || s.starts_with("/usr/share/fonts/")
        || s.to_ascii_lowercase()
            .replace('\\', "/")
            .contains(":/windows/fonts/")
}

fn warn_unreadable(ctx: &Ctx, paths: &[PathBuf]) {
    let shown: Vec<String> = paths
        .iter()
        .take(5)
        .map(|p| p.display().to_string())
        .collect();
    let more = paths.len().saturating_sub(shown.len());
    let tail = if more > 0 {
        format!(" and {more} more")
    } else {
        String::new()
    };
    ctx.warn(
        W_UNREADABLE,
        format!(
            "{} font file(s) could not be read and were skipped: {}{tail}",
            paths.len(),
            shown.join(", ")
        ),
    );
}

pub(super) fn report_unreadable(ctx: &Ctx, paths: &[PathBuf]) {
    if !paths.is_empty() {
        warn_unreadable(ctx, paths);
    }
}

fn missing_message(group: Group, system: bool) -> String {
    let what = match group {
        Group::Emoji => "Emoji have no font".to_string(),
        Group::Symbols => "Some symbols have no font".to_string(),
        g => format!("{} text has no font", g.name()),
    };
    if system {
        format!("{what}; install one or pass --font-dir")
    } else {
        format!("{what}; install one, pass --font-dir, or allow system fonts")
    }
}

// ------------------------------------------------------------------ public API

/// Fallback faces chosen for a set of characters (see [`fallback_for_chars`]).
#[derive(Debug, Default, Clone)]
pub struct FallbackFaces {
    /// Faces to add to the layout engine, best first, without duplicates.
    pub faces: Vec<Arc<Face>>,
    /// `(script, family)` for each script that needed a fallback.
    pub picked: Vec<(&'static str, String)>,
    /// Scripts with characters that no font covers, in order of appearance.
    pub missing: Vec<&'static str>,
}

/// Fallback faces for `chars`: characters that the caller's fonts cannot
/// draw, in document order. Picks faces per script from the system font
/// directories in `ctx.font_dirs`, adds the faces of the same families
/// closest to each of `weights`, and emits `W-FONT-MISSING-GLYPHS` once per
/// script that still has no font. Reads nothing when `chars` is empty.
pub fn fallback_for_chars(ctx: &Ctx, chars: &[char], weights: &[u16]) -> FallbackFaces {
    let mut out = FallbackFaces::default();
    let wanted: Vec<char> = chars.iter().copied().filter(|&c| needs_font(c)).collect();
    if wanted.is_empty() {
        return out;
    }
    let (_, sys_dirs) = split_dirs(&ctx.font_dirs);
    let system = SystemFonts::get(sys_dirs);
    let groups = classify(&wanted);
    // Characters per group, groups in order of first appearance.
    let mut by_group: Vec<(Group, Vec<char>)> = Vec::new();
    for (c, g) in wanted.iter().zip(groups) {
        let Some(g) = g else { continue };
        match by_group.iter_mut().find(|(k, _)| *k == g) {
            Some((_, v)) => {
                if !v.contains(c) {
                    v.push(*c);
                }
            }
            None => by_group.push((g, vec![*c])),
        }
    }
    let mut ids: Vec<usize> = Vec::new();
    for (group, chars) in &by_group {
        let picked = match &system {
            Some(sys) => {
                sys.report_unreadable(ctx);
                // Faces already chosen for another script may cover these.
                let left: Vec<char> = chars
                    .iter()
                    .copied()
                    .filter(|&c| !ids.iter().any(|&i| sys.covers(i, c)))
                    .collect();
                let new = if left.is_empty() {
                    Vec::new()
                } else {
                    sys.select(*group, &left, &ids)
                };
                let still = left.iter().any(|&c| !new.iter().any(|&i| sys.covers(i, c)));
                for &i in &new {
                    if let Some(f) = sys.family(i) {
                        out.picked.push((group.name(), f.to_string()));
                    }
                    for &w in weights {
                        let v = sys.variant(i, w, false, None);
                        if !ids.contains(&v) && sys.face(v).is_some() {
                            ids.push(v);
                        }
                    }
                    if !ids.contains(&i) {
                        ids.push(i);
                    }
                }
                still
            }
            None => true,
        };
        if picked {
            out.missing.push(group.name());
            ctx.warn(W_MISSING_GLYPHS, missing_message(*group, system.is_some()));
        }
    }
    if let Some(sys) = &system {
        out.faces = ids.iter().filter_map(|&i| sys.face(i)).collect();
    }
    out
}

/// Chooses fallback faces for the text of one run (a PDF, SVG or image), so
/// every text item uses the same face per script and each missing script is
/// reported once.
pub struct Fallback {
    db: Arc<FontDb>,
    chosen: Vec<(Group, Vec<usize>)>,
    warned: Vec<Group>,
    /// Emit no warnings (measurement ahead of drawing, which warns itself).
    quiet: bool,
    cache: HashMap<(char, u16, bool), Option<Arc<Face>>>,
}

impl Fallback {
    /// A chooser over `db` (from [`FontDb::for_ctx`]).
    pub fn new(db: Arc<FontDb>) -> Self {
        Self {
            db,
            chosen: Vec::new(),
            warned: Vec::new(),
            quiet: false,
            cache: HashMap::new(),
        }
    }

    /// A chooser that picks the same faces as [`Fallback::new`] but emits no
    /// warnings: for measuring text that a renderer draws (and reports) later.
    pub fn quiet(db: Arc<FontDb>) -> Self {
        Self {
            quiet: true,
            ..Self::new(db)
        }
    }

    /// Split `text` into byte ranges and the face that draws each, in logical
    /// order. `None` when `primary` has every glyph: draw the text as one run,
    /// exactly as without fallback. Emits `W-FONT-MISSING-GLYPHS` once per
    /// script that no font covers.
    pub fn segments(
        &mut self,
        ctx: &Ctx,
        primary: &Arc<Face>,
        text: &str,
        weight: u16,
        italic: bool,
    ) -> Option<Vec<(std::ops::Range<usize>, Arc<Face>)>> {
        let shaper = primary.shaper()?;
        let has = |c: char| shaper.glyph_index(c).is_some_and(|g| g.0 != 0);
        if text.chars().all(|c| !needs_font(c) || has(c)) {
            return None;
        }
        let chars: Vec<char> = text.chars().collect();
        let groups = classify(&chars);
        // Faces for characters the primary face lacks.
        let mut lacking: Vec<(char, Group)> = Vec::new();
        for (&c, g) in chars.iter().zip(&groups) {
            if let Some(g) = g
                && needs_font(c)
                && !has(c)
                && !self.cache.contains_key(&(c, weight, italic))
                && !lacking.iter().any(|(k, _)| *k == c)
            {
                lacking.push((c, *g));
            }
        }
        self.resolve(ctx, &lacking, weight, italic);
        drop(shaper);

        let shaper = primary.shaper()?;
        let has = |c: char| shaper.glyph_index(c).is_some_and(|g| g.0 != 0);
        let mut segs: Vec<(std::ops::Range<usize>, Arc<Face>)> = Vec::new();
        let mut current = primary.clone();
        for (pos, c) in text.char_indices() {
            let face = if !needs_font(c) {
                current.clone()
            } else if has(c) {
                // Letters and digits go back to the primary face; punctuation
                // stays with the run it is in when that face has it.
                if (c.is_alphanumeric() || Arc::ptr_eq(&current, primary)) || !face_has(&current, c)
                {
                    primary.clone()
                } else {
                    current.clone()
                }
            } else {
                match self.cache.get(&(c, weight, italic)).cloned().flatten() {
                    Some(f) => f,
                    None => current.clone(),
                }
            };
            let end = pos + c.len_utf8();
            match segs.last_mut() {
                Some((r, f)) if Arc::ptr_eq(f, &face) && r.end == pos => r.end = end,
                _ => segs.push((pos..end, face.clone())),
            }
            current = face;
        }
        Some(segs)
    }

    fn resolve(&mut self, ctx: &Ctx, lacking: &[(char, Group)], weight: u16, italic: bool) {
        if lacking.is_empty() {
            return;
        }
        // 1. Other fonts of the database (bundled and --font-dir), closest style first.
        let mut left: Vec<(char, Group)> = Vec::new();
        for &(c, g) in lacking {
            let mut best: Option<(u32, &Arc<Face>)> = None;
            for f in self.db.faces() {
                let cost = style_cost(f.weight, f.italic, weight, italic);
                if best.is_none_or(|(b, _)| cost < b) && face_has(f, c) {
                    best = Some((cost, f));
                }
            }
            match best {
                Some((_, f)) => {
                    self.cache.insert((c, weight, italic), Some(f.clone()));
                }
                None => left.push((c, g)),
            }
        }
        if left.is_empty() {
            return;
        }
        // 2. System fonts, chosen per script.
        let system = self.db.system().cloned();
        if let Some(sys) = &system {
            if !self.quiet {
                sys.report_unreadable(ctx);
            }
            let mut groups: Vec<Group> = Vec::new();
            for (_, g) in &left {
                if !groups.contains(g) {
                    groups.push(*g);
                }
            }
            for g in groups {
                let already: Vec<usize> = self
                    .chosen
                    .iter()
                    .find(|(k, _)| *k == g)
                    .map(|(_, v)| v.clone())
                    .unwrap_or_default();
                let need: Vec<char> = left
                    .iter()
                    .filter(|(c, k)| *k == g && !already.iter().any(|&i| sys.covers(i, *c)))
                    .map(|(c, _)| *c)
                    .collect();
                if need.is_empty() {
                    continue;
                }
                let new = sys.select(g, &need, &already);
                match self.chosen.iter_mut().find(|(k, _)| *k == g) {
                    Some((_, v)) => v.extend(new),
                    None => self.chosen.push((g, new)),
                }
            }
        }
        for (c, g) in left {
            let face = system.as_ref().and_then(|sys| {
                let ids = self.chosen.iter().find(|(k, _)| *k == g)?.1.clone();
                let i = ids.into_iter().find(|&i| sys.covers(i, c))?;
                let v = sys.variant(i, weight, italic, Some(c));
                sys.face(v).or_else(|| sys.face(i))
            });
            if face.is_none() && !self.warned.contains(&g) {
                self.warned.push(g);
                if !self.quiet {
                    ctx.warn(W_MISSING_GLYPHS, missing_message(g, system.is_some()));
                }
            }
            self.cache.insert((c, weight, italic), face);
        }
    }
}

fn face_has(face: &Face, c: char) -> bool {
    face.shaper()
        .is_some_and(|s| s.glyph_index(c).is_some_and(|g| g.0 != 0))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn split_at_marker() {
        let dirs = vec![
            PathBuf::from("/a"),
            PathBuf::from(SYSTEM_FONTS_MARKER),
            PathBuf::from("/s1"),
            PathBuf::from("/s2"),
        ];
        let (u, s) = split_dirs(&dirs);
        assert_eq!(u, &[PathBuf::from("/a")]);
        assert_eq!(s, &[PathBuf::from("/s1"), PathBuf::from("/s2")]);
        let plain = vec![PathBuf::from("/a")];
        assert_eq!(split_dirs(&plain), (plain.as_slice(), &[][..]));
    }

    #[test]
    fn groups_follow_context() {
        let text: Vec<char> = "こんにちは。世界".chars().collect();
        let g = classify(&text);
        assert!(g.iter().all(|g| *g == Some(Group::Japanese)), "{g:?}");
        let text: Vec<char> = "你好。".chars().collect();
        assert!(classify(&text).iter().all(|g| *g == Some(Group::Chinese)));
        let text: Vec<char> = "مرحبا بالعالم".chars().collect();
        let g = classify(&text);
        assert_eq!(g.first(), Some(&Some(Group::Script(Script::Arabic))));
        assert_eq!(g.get(5), Some(&None), "space needs no font");
        let g = classify(&['😀', '—', 'ש']);
        assert_eq!(
            g,
            vec![
                Some(Group::Emoji),
                Some(Group::Script(Script::Hebrew)),
                Some(Group::Script(Script::Hebrew))
            ]
        );
        assert_eq!(Group::Script(Script::Devanagari).name(), "Devanagari");
        assert_eq!(Group::Korean.name(), "Korean");
    }

    #[test]
    fn ignorables_need_no_font() {
        for c in ['\u{200d}', '\u{fe0f}', ' ', '\t', '\u{202b}'] {
            assert!(!needs_font(c), "{c:?}");
        }
        assert!(needs_font('a'));
        assert!(needs_font('م'));
    }

    #[test]
    fn garbage_headers_are_rejected() {
        let p = Path::new("x.ttf");
        for data in [
            Vec::new(),
            b"garbage!garbage!".to_vec(),
            vec![0, 1, 0, 0, 0xff, 0xff],
            b"ttcf\0\x01\0\0\xff\xff\xff\xff".to_vec(),
            // A table directory pointing past the end.
            {
                let mut v = vec![0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
                v.extend_from_slice(b"cmap\0\0\0\0\x7f\xff\xff\xff\0\0\0\x10");
                v
            },
        ] {
            let len = data.len() as u64;
            let mut cur = std::io::Cursor::new(data);
            assert!(scan_reader(&mut cur, len, p).is_none());
        }
    }

    #[test]
    #[cfg(not(feature = "external-fonts"))]
    fn bundled_face_headers_scan() {
        let f = crate::fonts::bundled().first().unwrap();
        let len = f.data.len() as u64;
        let mut cur = std::io::Cursor::new(f.data);
        let e = scan_reader(&mut cur, len, Path::new("a.ttf")).unwrap();
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].family, f.family);
        assert!(e[0].cmap_len > 0);
    }

    /// A fresh directory under the system temp dir.
    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("oxi-fallback-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[cfg(not(feature = "external-fonts"))]
    fn bundled_face(family: &str, bold: bool) -> &'static [u8] {
        crate::fonts::bundled()
            .iter()
            .find(|f| f.family == family && f.bold == bold && !f.italic)
            .unwrap()
            .data
    }

    /// A font collection of `fonts`, built by hand: each font is copied after
    /// the header with its table offsets moved to file offsets.
    fn make_ttc(fonts: &[&[u8]]) -> Vec<u8> {
        let header = 12 + 4 * fonts.len();
        let mut out = Vec::new();
        out.extend_from_slice(b"ttcf\x00\x01\x00\x00");
        out.extend_from_slice(&(fonts.len() as u32).to_be_bytes());
        out.resize(header, 0);
        for (i, f) in fonts.iter().enumerate() {
            while out.len() % 4 != 0 {
                out.push(0);
            }
            let base = out.len() as u32;
            out[12 + 4 * i..16 + 4 * i].copy_from_slice(&base.to_be_bytes());
            let mut copy = f.to_vec();
            let n = be_u16(&copy, 4).unwrap() as usize;
            for t in 0..n {
                let at = 12 + 16 * t + 8;
                let off = be_u32(&copy, at).unwrap() + base;
                copy[at..at + 4].copy_from_slice(&off.to_be_bytes());
            }
            out.extend_from_slice(&copy);
        }
        out
    }

    #[test]
    #[cfg(not(feature = "external-fonts"))]
    fn coverage_beats_path_order() {
        let d = temp_dir("coverage");
        // Carlito sorts first but has no Hebrew; Liberation Serif has it.
        std::fs::write(d.join("a-carlito.ttf"), bundled_face("Carlito", false)).unwrap();
        std::fs::write(
            d.join("b-serif.ttf"),
            bundled_face("Liberation Serif", false),
        )
        .unwrap();
        let sys = SystemFonts::new(vec![d.clone()]);
        assert!(
            !sys.is_indexed(),
            "nothing is read before the first question"
        );
        let picked = sys.select(Group::Script(Script::Hebrew), &['ש', 'ל'], &[]);
        assert_eq!(picked.len(), 1);
        assert_eq!(sys.family(picked[0]), Some("Liberation Serif"));
        assert!(sys.is_indexed());
        // Characters no font has: nothing is picked.
        assert!(
            sys.select(Group::Script(Script::Thai), &['ก'], &[])
                .is_empty()
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    #[cfg(not(feature = "external-fonts"))]
    fn known_family_wins_among_covering_fonts() {
        let d = temp_dir("hints");
        // Both cover Hebrew; `liberation sans` is a Hebrew hint, so it wins
        // although the serif file sorts first.
        std::fs::write(
            d.join("a-serif.ttf"),
            bundled_face("Liberation Serif", false),
        )
        .unwrap();
        std::fs::write(d.join("b-sans.ttf"), bundled_face("Liberation Sans", false)).unwrap();
        let sys = SystemFonts::new(vec![d.clone()]);
        let picked = sys.select(Group::Script(Script::Hebrew), &['ש'], &[]);
        assert_eq!(sys.family(picked[0]), Some("Liberation Sans"));
        // Without a hint for the group, the first covering font by path wins.
        let picked = sys.select(Group::Script(Script::Armenian), &['ж'], &[]);
        assert_eq!(sys.family(picked[0]), Some("Liberation Serif"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    #[cfg(not(feature = "external-fonts"))]
    fn collections_and_weight_variants() {
        let d = temp_dir("ttc");
        let ttc = make_ttc(&[
            bundled_face("Liberation Sans", false),
            bundled_face("Liberation Sans", true),
        ]);
        std::fs::write(d.join("sans.ttc"), &ttc).unwrap();
        let entries = scan_file(&d.join("sans.ttc")).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!((entries[0].index, entries[1].index), (0, 1));
        assert!(entries[1].weight >= 600);
        let sys = SystemFonts::new(vec![d.clone()]);
        let picked = sys.select(Group::Script(Script::Hebrew), &['ש'], &[]);
        let regular = picked[0];
        assert!(sys.index().entries[regular].weight < 600);
        let bold = sys.variant(regular, 700, false, Some('ש'));
        assert_ne!(bold, regular);
        let face = sys.face(bold).unwrap();
        assert_eq!(face.index, 1);
        assert!(face.bold());
        assert!(face_has(&face, 'ש'));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    #[cfg(not(feature = "external-fonts"))]
    fn broken_files_are_skipped_and_reported() {
        let d = temp_dir("broken");
        std::fs::write(d.join("garbage.ttf"), b"<!DOCTYPE html><html></html>").unwrap();
        let font = bundled_face("Liberation Sans", false);
        std::fs::write(d.join("truncated.ttf"), &font[..1000]).unwrap();
        std::fs::write(
            d.join("huge-count.ttc"),
            b"ttcf\0\x01\0\0\xff\xff\xff\xff\0\0\0\x10",
        )
        .unwrap();
        std::fs::write(d.join("empty.otf"), b"").unwrap();
        std::fs::write(d.join("good.ttf"), bundled_face("Liberation Serif", false)).unwrap();
        let sys = SystemFonts::new(vec![d.clone()]);
        let picked = sys.select(Group::Script(Script::Hebrew), &['ש'], &[]);
        assert_eq!(sys.family(picked[0]), Some("Liberation Serif"));
        assert_eq!(sys.index().skipped.len(), 4, "{:?}", sys.index().skipped);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A `cmap` with one format 4 subtable mapping U+1200..=U+137F
    /// (Ethiopic) to glyphs 1.., padded with `pad` zero bytes.
    fn ethiopic_cmap(pad: usize) -> Vec<u8> {
        let mut v = Vec::new();
        for x in [0u16, 1, 3, 1] {
            v.extend_from_slice(&x.to_be_bytes());
        }
        v.extend_from_slice(&12u32.to_be_bytes());
        let delta = 1u16.wrapping_sub(0x1200);
        for x in [
            4u16, 32, 0, 4, 0, 0, 0, // header, segCountX2 = 4
            0x137F, 0xFFFF, // endCode
            0,      // pad
            0x1200, 0xFFFF, // startCode
            delta, 1, // idDelta
            0, 0, // idRangeOffset
        ] {
            v.extend_from_slice(&x.to_be_bytes());
        }
        v.resize(v.len() + pad, 0);
        v
    }

    /// A `name` table with family `family` (Windows, English).
    fn name_table(family: &str) -> Vec<u8> {
        let s: Vec<u8> = family
            .encode_utf16()
            .flat_map(|u| u.to_be_bytes())
            .collect();
        let mut v = Vec::new();
        for x in [0u16, 1, 18, 3, 1, 0x409, 1, s.len() as u16, 0] {
            v.extend_from_slice(&x.to_be_bytes());
        }
        v.extend_from_slice(&s);
        v
    }

    /// A collection of `faces` faces whose table directories all point at
    /// the same `tables` (stored once).
    fn shared_ttc(faces: usize, tables: &[([u8; 4], Vec<u8>)]) -> Vec<u8> {
        let header = 12 + 4 * faces;
        let dir = 12 + 16 * tables.len();
        let mut at = header + faces * dir;
        let mut offs = Vec::new();
        for (_, data) in tables {
            at = at.next_multiple_of(4);
            offs.push(at);
            at += data.len();
        }
        let mut out = Vec::new();
        out.extend_from_slice(b"ttcf\x00\x01\x00\x00");
        out.extend_from_slice(&(faces as u32).to_be_bytes());
        for f in 0..faces {
            out.extend_from_slice(&((header + f * dir) as u32).to_be_bytes());
        }
        for _ in 0..faces {
            out.extend_from_slice(&[0, 1, 0, 0]);
            out.extend_from_slice(&(tables.len() as u16).to_be_bytes());
            out.extend_from_slice(&[0; 6]);
            for ((tag, data), off) in tables.iter().zip(&offs) {
                out.extend_from_slice(tag);
                out.extend_from_slice(&[0; 4]);
                out.extend_from_slice(&(*off as u32).to_be_bytes());
                out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            }
        }
        for ((_, data), off) in tables.iter().zip(&offs) {
            out.resize(*off, 0);
            out.extend_from_slice(data);
        }
        out
    }

    /// Tables that pass the header scan but that `Face::parse` rejects
    /// (`head` with zero units per em).
    fn unparsable_tables(cmap_pad: usize) -> Vec<([u8; 4], Vec<u8>)> {
        vec![
            (*b"cmap", ethiopic_cmap(cmap_pad)),
            (*b"head", vec![0; 54]),
            (*b"hhea", vec![0; 36]),
            (*b"maxp", vec![0; 6]),
            (*b"name", name_table("Fake Ethiopic")),
        ]
    }

    #[test]
    fn os_font_folders_are_not_reported() {
        assert!(os_owned(Path::new(
            "/System/Library/Fonts/Supplemental/x.ttf"
        )));
        assert!(os_owned(Path::new("/usr/share/fonts/truetype/x.ttf")));
        assert!(os_owned(Path::new(r"C:\Windows\Fonts\x.ttf")));
        assert!(!os_owned(Path::new("/Users/me/Library/Fonts/x.ttf")));
        assert!(!os_owned(Path::new("/Library/Fonts/x.ttf")));
        assert!(!os_owned(Path::new("/home/me/.local/share/fonts/x.ttf")));
    }

    #[test]
    fn faces_without_required_tables_are_not_candidates() {
        let d = temp_dir("no-head");
        let tables = vec![
            (*b"cmap", ethiopic_cmap(0)),
            (*b"name", name_table("Fake Ethiopic")),
        ];
        let ttc = shared_ttc(64, &tables);
        for f in 0..20 {
            std::fs::write(d.join(format!("f{f:02}.ttc")), &ttc).unwrap();
        }
        let sys = SystemFonts::new(vec![d.clone()]);
        let start = std::time::Instant::now();
        let picked = sys.select(Group::Script(Script::Ethiopic), &['ሀ', 'ለ'], &[]);
        assert!(picked.is_empty());
        assert_eq!(sys.face_count(), 0, "no face without head/hhea/maxp");
        assert_eq!(sys.index().skipped.len(), 20);
        assert!(start.elapsed() < std::time::Duration::from_secs(1));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn unparsable_faces_cost_a_bounded_number_of_parses() {
        let d = temp_dir("unparsable");
        let ttc = shared_ttc(64, &unparsable_tables(0));
        for f in 0..20 {
            std::fs::write(d.join(format!("f{f:02}.ttc")), &ttc).unwrap();
        }
        let sys = SystemFonts::new(vec![d.clone()]);
        assert_eq!(sys.face_count(), 20 * 64, "headers look fine");
        let start = std::time::Instant::now();
        let chars = ['ሀ', 'ለ'];
        assert!(
            sys.select(Group::Script(Script::Ethiopic), &chars, &[])
                .is_empty()
        );
        let tried = sys.faces.lock().unwrap().len();
        assert!(tried <= MAX_PARSE_ATTEMPTS, "{tried} parses");
        // Faces that failed stay dropped: the next question tries new ones.
        assert!(
            sys.select(Group::Script(Script::Ethiopic), &chars, &[])
                .is_empty()
        );
        let tried2 = sys.faces.lock().unwrap().len();
        assert!(tried2 > tried && tried2 <= 2 * MAX_PARSE_ATTEMPTS);
        assert!(
            start.elapsed() < std::time::Duration::from_secs(1),
            "{:?}",
            start.elapsed()
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    #[cfg(not(feature = "external-fonts"))]
    fn good_face_found_behind_unparsable_ones() {
        let d = temp_dir("behind");
        std::fs::write(d.join("a-bad.ttc"), shared_ttc(8, &unparsable_tables(0))).unwrap();
        std::fs::write(
            d.join("b-good.ttf"),
            bundled_face("Liberation Serif", false),
        )
        .unwrap();
        let sys = SystemFonts::new(vec![d.clone()]);
        // Ethiopic and Hebrew: the broken faces claim Ethiopic only.
        let picked = sys.select(Group::Script(Script::Hebrew), &['ש', 'ሀ'], &[]);
        assert_eq!(picked.len(), 1);
        assert_eq!(sys.family(picked[0]), Some("Liberation Serif"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn shared_cmap_is_read_once() {
        let d = temp_dir("shared-cmap");
        let tables = unparsable_tables(1 << 20);
        let cmap_len = tables[0].1.len();
        std::fs::write(d.join("shared.ttc"), shared_ttc(64, &tables)).unwrap();
        let sys = SystemFonts::new(vec![d.clone()]);
        assert_eq!(sys.face_count(), 64);
        for i in 0..64 {
            assert!(sys.covers(i, 'ሀ'));
            assert!(!sys.covers(i, 'a'));
        }
        assert_eq!(sys.cmap_cache_bytes(), (1, cmap_len));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn cmap_cache_keeps_to_its_budget() {
        let d = temp_dir("cmap-budget");
        for f in 0..4 {
            let tables = unparsable_tables(1000 + f);
            std::fs::write(d.join(format!("f{f}.ttc")), shared_ttc(2, &tables)).unwrap();
        }
        let mut sys = SystemFonts::new(vec![d.clone()]);
        sys.cmap_budget = 2500;
        assert_eq!(sys.face_count(), 8);
        for _ in 0..2 {
            for i in 0..8 {
                // Tables past the budget still answer, read again each time.
                assert!(sys.covers(i, 'ሀ'));
            }
        }
        let (tables, bytes) = sys.cmap_cache_bytes();
        assert!(bytes <= 2500, "{bytes}");
        assert_eq!(tables, 2);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    #[cfg(unix)]
    fn named_pipes_and_links_are_not_opened() {
        let d = temp_dir("fifo");
        let fifo = d.join("pipe.ttf");
        let ok = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        let real = d.join("real.ttc");
        std::fs::write(&real, shared_ttc(1, &unparsable_tables(0))).unwrap();
        let link = d.join("link.ttc");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let (fifo2, link2, real2) = (fifo.clone(), link.clone(), real.clone());
        std::thread::spawn(move || {
            let sys = SystemFonts::new(Vec::new());
            let res = (
                ok.then(|| (scan_file(&fifo2).is_none(), sys.file(&fifo2).is_none())),
                open_font(&link2).is_none(),
                open_font(&real2).is_some(),
            );
            let _ = tx.send(res);
        });
        let (fifo_res, link_none, real_some) = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("opening a named pipe must not block");
        if let Some((scan_none, file_none)) = fifo_res {
            assert!(scan_none && file_none);
        }
        assert!(link_none, "symbolic links are not followed");
        assert!(real_some);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn style_cost_prefers_regular() {
        assert!(style_cost(400, false, 400, false) < style_cost(300, false, 400, false));
        assert!(style_cost(700, false, 400, false) < style_cost(400, true, 400, false));
    }
}
