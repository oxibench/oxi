//! Desktop watch folder.
//!
//! [`WatchFolder::prime`] records files already in the directory.
//! [`WatchFolder::poll`] runs the saved pipeline on files that appeared since
//! the last prime or poll. The scan is one directory level, skips symlinks,
//! and skips anything inside the output directory. There is no background
//! thread: the desktop UI calls `poll` on a timer or a button, and tests call
//! it against a temporary directory.

use crate::model::{self, BatchFile};
use oxi::{Engine, OxiError, Pipeline};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// A directory, an output directory, and the pipeline dropped files run through.
#[derive(Debug, Clone)]
pub struct WatchFolder {
    dir: PathBuf,
    output_dir: PathBuf,
    pipeline: Pipeline,
    seen: BTreeSet<PathBuf>,
}

impl WatchFolder {
    /// Watch `dir`, writing results under `output_dir`.
    pub fn new(
        dir: impl Into<PathBuf>,
        output_dir: impl Into<PathBuf>,
        pipeline: Pipeline,
    ) -> Self {
        Self {
            dir: dir.into(),
            output_dir: output_dir.into(),
            pipeline,
            seen: BTreeSet::new(),
        }
    }

    /// Replace the pipeline used on the next poll. The seen set is kept.
    pub fn set_pipeline(&mut self, pipeline: Pipeline) {
        self.pipeline = pipeline;
    }

    /// The directory being watched.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Where results are written.
    pub fn output_dir(&self) -> &Path {
        &self.output_dir
    }

    /// Remember every file already present. They are not treated as new.
    ///
    /// Returns how many files were recorded. A missing directory is `E-IO-NOT-FOUND`.
    pub fn prime(&mut self) -> oxi::Result<usize> {
        let files = list_files(&self.dir, &self.output_dir)?;
        self.seen.clear();
        for path in &files {
            self.seen.insert(path.clone());
        }
        Ok(files.len())
    }

    /// Run the pipeline on files that are not in the seen set.
    ///
    /// Files are marked seen after the batch returns, including files that
    /// failed, so a hostile file is not retried on every poll. An empty result
    /// means nothing new arrived.
    pub fn poll(&mut self, engine: &Engine) -> oxi::Result<Vec<BatchFile>> {
        let files = list_files(&self.dir, &self.output_dir)?;
        let fresh: Vec<PathBuf> = files
            .into_iter()
            .filter(|path| !self.seen.contains(path))
            .collect();
        if fresh.is_empty() {
            return Ok(Vec::new());
        }
        let rows = model::run_batch(engine, &fresh, &self.pipeline, &self.output_dir)?;
        for path in fresh {
            self.seen.insert(path);
        }
        Ok(rows)
    }
}

fn list_files(dir: &Path, output_dir: &Path) -> oxi::Result<Vec<PathBuf>> {
    let entries = std::fs::read_dir(dir).map_err(|err| OxiError::io(dir.display(), err))?;
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|err| OxiError::io(dir.display(), err))?;
        let path = entry.path();
        if path.starts_with(output_dir) {
            continue;
        }
        let kind = entry
            .file_type()
            .map_err(|err| OxiError::io(path.display(), err))?;
        if kind.is_symlink() || !kind.is_file() {
            continue;
        }
        files.push(path);
    }
    files.sort();
    Ok(files)
}
