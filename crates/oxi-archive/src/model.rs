//! Formats, the rich entry model shared by every reader, and its mapping to the IR.

use crate::util;
use oxi_core::format::{self, FormatId};
use oxi_core::ir::{Archive, Entry, EntryKind};
use oxi_core::{Bytes, Ctx};

/// Every archive format this crate reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Fmt {
    Zip,
    Tar,
    Tgz,
    Tbz2,
    Txz,
    Tzst,
    SevenZ,
    Rar,
    Gz,
    Bz2,
    Xz,
    Zstd,
}

/// A stream compressor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Codec {
    Gzip,
    Bzip2,
    Xz,
    Zstd,
}

impl Fmt {
    pub const ALL: [Fmt; 12] = [
        Fmt::Zip,
        Fmt::Tar,
        Fmt::Tgz,
        Fmt::Tbz2,
        Fmt::Txz,
        Fmt::Tzst,
        Fmt::SevenZ,
        Fmt::Rar,
        Fmt::Gz,
        Fmt::Bz2,
        Fmt::Xz,
        Fmt::Zstd,
    ];

    pub fn id(self) -> FormatId {
        match self {
            Fmt::Zip => format::ZIP,
            Fmt::Tar => format::TAR,
            Fmt::Tgz => format::TGZ,
            Fmt::Tbz2 => format::TBZ2,
            Fmt::Txz => format::TXZ,
            Fmt::Tzst => format::TZST,
            Fmt::SevenZ => format::SEVENZ,
            Fmt::Rar => format::RAR,
            Fmt::Gz => format::GZ,
            Fmt::Bz2 => format::BZ2,
            Fmt::Xz => format::XZ,
            Fmt::Zstd => format::ZSTD,
        }
    }

    /// The file extension outputs get: the long forms people know for
    /// compressed TARs (`.tar.gz`, not `.tgz`). Readers accept every alias.
    pub fn file_ext(self) -> &'static str {
        match self {
            Fmt::Tgz => "tar.gz",
            Fmt::Tbz2 => "tar.bz2",
            Fmt::Txz => "tar.xz",
            Fmt::Tzst => "tar.zst",
            other => other.id().extension(),
        }
    }

    pub fn from_id(id: FormatId) -> Option<Fmt> {
        Fmt::ALL.into_iter().find(|f| f.id() == id)
    }

    /// The compressor around the payload, for compressed TARs and single files.
    pub fn codec(self) -> Option<Codec> {
        match self {
            Fmt::Tgz | Fmt::Gz => Some(Codec::Gzip),
            Fmt::Tbz2 | Fmt::Bz2 => Some(Codec::Bzip2),
            Fmt::Txz | Fmt::Xz => Some(Codec::Xz),
            Fmt::Tzst | Fmt::Zstd => Some(Codec::Zstd),
            _ => None,
        }
    }

    /// Single-file compressors: the archive holds exactly one file.
    pub fn is_single(self) -> bool {
        matches!(self, Fmt::Gz | Fmt::Bz2 | Fmt::Xz | Fmt::Zstd)
    }

    /// The compressed-TAR format for a stream compressor.
    pub fn tar_with(codec: Codec) -> Fmt {
        match codec {
            Codec::Gzip => Fmt::Tgz,
            Codec::Bzip2 => Fmt::Tbz2,
            Codec::Xz => Fmt::Txz,
            Codec::Zstd => Fmt::Tzst,
        }
    }

    /// Recognise an archive by its leading bytes.
    pub fn sniff(data: &[u8]) -> Option<Fmt> {
        let starts = |m: &[u8]| data.starts_with(m);
        if starts(b"PK\x03\x04") || starts(b"PK\x05\x06") || starts(b"PK\x07\x08") {
            Some(Fmt::Zip)
        } else if starts(b"7z\xBC\xAF\x27\x1C") {
            Some(Fmt::SevenZ)
        } else if starts(b"Rar!\x1A\x07") {
            Some(Fmt::Rar)
        } else if starts(&[0x1f, 0x8b]) {
            Some(Fmt::Gz)
        } else if starts(b"BZh") {
            Some(Fmt::Bz2)
        } else if starts(&[0xFD, b'7', b'z', b'X', b'Z', 0]) {
            Some(Fmt::Xz)
        } else if starts(&[0x28, 0xB5, 0x2F, 0xFD]) {
            Some(Fmt::Zstd)
        } else if data.get(257..262) == Some(b"ustar") {
            Some(Fmt::Tar)
        } else {
            None
        }
    }
}

/// Entry kind as stored, including kinds the IR cannot hold.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RawKind {
    File,
    Dir,
    Symlink(String),
    HardLink(String),
    /// Device node, FIFO or socket; the name says which.
    Special(&'static str),
}

impl RawKind {
    pub fn name(&self) -> &'static str {
        match self {
            RawKind::File => "file",
            RawKind::Dir => "dir",
            RawKind::Symlink(_) => "symlink",
            RawKind::HardLink(_) => "hardlink",
            RawKind::Special(s) => s,
        }
    }
}

/// One entry as read from an archive, with everything `list` and `probe` report.
#[derive(Debug, Clone)]
pub(crate) struct RawEntry {
    /// Stored path. Directories have no trailing `/`.
    pub path: String,
    pub kind: RawKind,
    /// Permission bits (`& 0o7777`).
    pub mode: Option<u32>,
    pub mtime: Option<i64>,
    /// Uncompressed size: the bytes read, or the declared size when not read.
    pub size: u64,
    pub compressed: Option<u64>,
    pub encrypted: bool,
    pub data: Bytes,
}

impl RawEntry {
    pub fn new(path: String, kind: RawKind) -> Self {
        Self {
            path,
            kind,
            mode: None,
            mtime: None,
            size: 0,
            compressed: None,
            encrypted: false,
            data: Bytes::new(),
        }
    }
}

/// Strip the trailing `/` of directory names so every format agrees.
pub(crate) fn dir_path(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        path.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Map raw entries to the IR. Hard links and special files have no IR form:
/// they are dropped with a warning (and refused by `archive.extract`, which
/// reads the archive itself).
pub(crate) fn to_ir(ctx: &Ctx, entries: Vec<RawEntry>) -> Archive {
    let mut out = Vec::with_capacity(entries.len());
    for e in entries {
        let kind = match e.kind {
            RawKind::File => EntryKind::File,
            RawKind::Dir => EntryKind::Dir,
            RawKind::Symlink(t) => EntryKind::Symlink(t),
            RawKind::HardLink(t) => {
                ctx.warn(
                    "W-ARCHIVE-HARDLINK",
                    format!("hard link `{}` -> `{t}` was dropped", e.path),
                );
                continue;
            }
            RawKind::Special(what) => {
                ctx.warn(
                    "W-ARCHIVE-SPECIAL-FILE",
                    format!("{what} `{}` was dropped", e.path),
                );
                continue;
            }
        };
        if !util::is_safe_path(&e.path) {
            ctx.warn(
                "W-ARCHIVE-UNSAFE-PATH",
                format!(
                    "entry `{}` has an unsafe path; it is kept as stored",
                    e.path
                ),
            );
        }
        out.push(Entry {
            path: e.path,
            kind,
            mode: e.mode,
            mtime: e.mtime,
            data: e.data,
        });
    }
    Archive { entries: out }
}

/// Default permission bits when an entry has none.
pub(crate) fn default_mode(kind: &EntryKind) -> u32 {
    match kind {
        EntryKind::File => 0o644,
        EntryKind::Dir => 0o755,
        EntryKind::Symlink(_) => 0o777,
    }
}

/// Keep the last entry of each exact path, in the position of its first
/// occurrence, warning once per duplicate. Used by formats that cannot hold
/// duplicate names (ZIP) and by `archive.create`.
pub(crate) fn dedup_last_wins<'a>(ctx: &Ctx, entries: &'a [Entry]) -> Vec<&'a Entry> {
    let mut index: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut out: Vec<&Entry> = Vec::with_capacity(entries.len());
    for e in entries {
        let key = e.path.trim_end_matches('/');
        match index.get(key) {
            Some(&i) => {
                ctx.warn(
                    "W-ARCHIVE-DUPLICATE",
                    format!(
                        "entry `{}` appears more than once; the last one is kept",
                        e.path
                    ),
                );
                if let Some(slot) = out.get_mut(i) {
                    *slot = e;
                }
            }
            None => {
                index.insert(key, out.len());
                out.push(e);
            }
        }
    }
    out
}
