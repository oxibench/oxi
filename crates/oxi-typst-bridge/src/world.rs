//! The Typst `World`: one in-memory source, the document's images, the
//! loaded fonts. No file system, no network, no packages. Every other file or
//! package request is refused and recorded.

use crate::fonts::FontSet;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use typst::diag::{FileError, FileResult, PackageError};
use typst::foundations::{Bytes, Datetime};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};

/// Virtual path of the generated markup.
pub const MAIN_PATH: &str = "/main.typ";

fn library() -> &'static LazyHash<Library> {
    static LIB: OnceLock<LazyHash<Library>> = OnceLock::new();
    LIB.get_or_init(|| LazyHash::new(Library::builder().build()))
}

/// Intern a project path. Paths are fixed (`/main.typ`, `/res/<n>.<ext>`), so
/// the global interner stays small across runs.
pub fn file_id(path: &str) -> Option<FileId> {
    let vpath = VirtualPath::new(path).ok()?;
    Some(RootedPath::new(VirtualRoot::Project, vpath).intern())
}

/// A sealed world for one compilation.
pub struct OxiWorld {
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
    main: FileId,
    source: Source,
    files: HashMap<FileId, Bytes>,
    today: Option<Datetime>,
    refused: Mutex<Vec<String>>,
}

impl OxiWorld {
    /// A world serving `markup` as the main file and `files` (path, bytes) as images.
    pub fn new(
        markup: String,
        files: Vec<(String, Bytes)>,
        fonts: FontSet,
        today: Option<Datetime>,
    ) -> Option<Self> {
        let main = file_id(MAIN_PATH)?;
        let source = Source::new(main, markup);
        let mut map = HashMap::new();
        for (path, data) in files {
            if let Some(id) = file_id(&path) {
                map.insert(id, data);
            }
        }
        Some(Self {
            book: LazyHash::new(fonts.book),
            fonts: fonts.fonts,
            main,
            source,
            files: map,
            today,
            refused: Mutex::new(Vec::new()),
        })
    }

    /// Paths the compilation asked for and was refused.
    pub fn refused(&self) -> Vec<String> {
        self.refused.lock().map(|v| v.clone()).unwrap_or_default()
    }

    fn refuse(&self, id: FileId) -> FileError {
        let rooted = id.get();
        let path = rooted.vpath().get_with_slash().to_string();
        if let Ok(mut v) = self.refused.lock() {
            v.push(path.clone());
        }
        match rooted.root() {
            VirtualRoot::Package(spec) => FileError::Package(PackageError::NotFound(spec.clone())),
            VirtualRoot::Project => FileError::AccessDenied,
        }
    }
}

impl World for OxiWorld {
    fn library(&self) -> &LazyHash<Library> {
        library()
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main {
            Ok(self.source.clone())
        } else {
            Err(self.refuse(id))
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main {
            return Ok(Bytes::from_string(self.source.text().to_string()));
        }
        match self.files.get(&id) {
            Some(b) => Ok(b.clone()),
            None => Err(self.refuse(id)),
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<typst::foundations::Duration>) -> Option<Datetime> {
        self.today
    }
}
