//! Desktop watch folder.
//!
//! [`WatchFolder::prime`] records files already in the directory.
//! [`WatchFolder::poll`] runs the saved pipeline on files that appeared since
//! the last prime or poll. The scan is one directory level, skips symlinks,
//! and skips anything inside the output directory. The desktop window polls
//! every [`POLL_EVERY`] while a session is active. Tests call [`WatchSession::tick`].

use crate::model::{self, BatchFile, BatchStatus};
use oxi::{Engine, OxiError, Pipeline};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How often an active watch folder is scanned.
pub const POLL_EVERY: Duration = Duration::from_secs(2);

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

/// A watch folder plus the on/off switch and the recent log.
#[derive(Debug, Clone, Default)]
pub struct WatchSession {
    /// When true, [`Self::tick`] processes new files.
    pub active: bool,
    /// Directory being watched. Empty until the user picks one.
    pub dir: String,
    /// Where results are written.
    pub output_dir: String,
    folder: Option<WatchFolder>,
    /// Newest results first.
    pub log: Vec<BatchFile>,
    /// A background poll loop is already running.
    pub thread_live: bool,
}

impl WatchSession {
    /// Remember the two directories. Does not start scanning.
    pub fn configure(&mut self, dir: impl Into<String>, output_dir: impl Into<String>) {
        self.dir = dir.into();
        self.output_dir = output_dir.into();
        self.folder = None;
        self.active = false;
    }

    /// Record files already present and start scanning on the next tick.
    pub fn start(&mut self, pipeline: Pipeline) -> oxi::Result<()> {
        if self.dir.trim().is_empty() || self.output_dir.trim().is_empty() {
            return Err(OxiError::usage(
                "E-UI-WATCH",
                "choose a folder to watch and a folder for the results",
            ));
        }
        let mut folder = WatchFolder::new(self.dir.as_str(), self.output_dir.as_str(), pipeline);
        folder.prime()?;
        self.folder = Some(folder);
        self.active = true;
        Ok(())
    }

    /// Stop scanning. Files that arrive while stopped are picked up on the next start-without-prime via [`Self::resume`].
    pub fn stop(&mut self) {
        self.active = false;
    }

    /// Turn scanning back on without forgetting files already seen.
    pub fn resume(&mut self) -> oxi::Result<()> {
        if self.folder.is_none() {
            return Err(OxiError::usage(
                "E-UI-WATCH",
                "start watching before resuming",
            ));
        }
        self.active = true;
        Ok(())
    }

    /// Replace the pipeline used on the next tick.
    pub fn set_pipeline(&mut self, pipeline: Pipeline) {
        if let Some(folder) = self.folder.as_mut() {
            folder.set_pipeline(pipeline);
        }
    }

    /// Process new files when [`Self::active`] is set. Otherwise return an empty list.
    pub fn tick(&mut self, engine: &Engine) -> oxi::Result<Vec<BatchFile>> {
        if !self.active {
            return Ok(Vec::new());
        }
        let Some(folder) = self.folder.as_mut() else {
            return Ok(Vec::new());
        };
        let rows = folder.poll(engine)?;
        for row in rows.iter().rev() {
            self.log.insert(0, row.clone());
        }
        if self.log.len() > 40 {
            self.log.truncate(40);
        }
        Ok(rows)
    }

    /// Whether the session is scanning.
    pub fn is_active(&self) -> bool {
        self.active && self.folder.is_some()
    }

    /// Drop the primed folder so a new start reads the directories again.
    pub fn folder_clear(&mut self) {
        self.folder = None;
        self.active = false;
    }

    /// Take the folder out so a background poll can run without holding the session lock.
    pub fn take_folder(&mut self) -> Option<WatchFolder> {
        self.folder.take()
    }

    /// Put a folder back after a poll.
    pub fn put_folder(&mut self, folder: Option<WatchFolder>) {
        self.folder = folder;
    }
}

/// Short status word for a batch row.
pub fn status_label(status: BatchStatus) -> &'static str {
    match status {
        BatchStatus::Pending => "Waiting",
        BatchStatus::Running => "Running",
        BatchStatus::Ok => "Done",
        BatchStatus::Failed => "Failed",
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
