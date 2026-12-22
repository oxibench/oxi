//! Files the page may use. The page holds ids; only this file knows the paths.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::UNIX_EPOCH;

use oxi::io::{WriteOptions, write_atomic};
use serde_json::{Value, json};

use crate::bridge::{Error, Result};

/// Files a person chose that are remembered between runs.
const REMEMBER: usize = 200;

struct Grant {
    id: String,
    path: PathBuf,
    /// A person chose it, so it is saved.
    chosen: bool,
}

/// All grants, oldest first.
pub struct Grants {
    list: Mutex<Vec<Grant>>,
    store: PathBuf,
}

impl Grants {
    /// Loads the remembered grants from `store`; a broken file counts as empty.
    pub fn load(store: PathBuf) -> Self {
        let saved: Vec<(String, String)> = std::fs::read(&store)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let list = saved
            .into_iter()
            .filter(|(id, path)| !id.is_empty() && Path::new(path).is_absolute())
            .map(|(id, path)| Grant {
                id,
                path: path.into(),
                chosen: true,
            })
            .collect();
        Self {
            list: Mutex::new(list),
            store,
        }
    }

    fn list(&self) -> MutexGuard<'_, Vec<Grant>> {
        self.list.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The path behind an id.
    pub fn path(&self, id: &str) -> Result<PathBuf> {
        self.list()
            .iter()
            .find(|g| g.id == id)
            .map(|g| g.path.clone())
            .ok_or_else(|| {
                Error::new(
                    "E-DESKTOP-NO-GRANT",
                    "Oxibench no longer has access to this file.",
                )
                .with_hint("Open the file again.")
            })
    }

    /// A grant for a file the app wrote or listed. It lasts for this run.
    pub fn add(&self, path: PathBuf) -> Result<Value> {
        self.put(vec![path], false)?
            .pop()
            .ok_or_else(|| gone(Path::new("")))
    }

    /// Grants for files a person chose. They are remembered.
    pub fn choose(&self, paths: Vec<PathBuf>) -> Result<Vec<Value>> {
        let out = self.put(paths, true)?;
        // Not being able to remember a file must not stop it from opening.
        if let Err(e) = self.save() {
            eprintln!("cannot save the list of recent files: {}", e.message);
        }
        Ok(out)
    }

    /// Grants for many files; ones that vanished meanwhile are left out unless it is the only one.
    fn put(&self, paths: Vec<PathBuf>, chosen: bool) -> Result<Vec<Value>> {
        let single = paths.len() == 1;
        let mut out = Vec::with_capacity(paths.len());
        for path in paths {
            let path = std::path::absolute(&path).map_err(|_| gone(&path))?;
            let facts = match stat(&path) {
                Ok(facts) => facts,
                Err(e) if single => return Err(e),
                Err(_) => continue,
            };
            let mut list = self.list();
            let known = list.iter().position(|g| g.path == path);
            let grant = match known {
                Some(i) => {
                    let mut g = list.remove(i);
                    g.chosen |= chosen;
                    g
                }
                None => Grant {
                    id: random_id()?,
                    path,
                    chosen,
                },
            };
            out.push(describe(&grant.id, &grant.path, facts));
            list.push(grant);
        }
        Ok(out)
    }

    fn save(&self) -> Result<()> {
        let saved: Vec<(String, String)> = {
            let list = self.list();
            let chosen: Vec<_> = list
                .iter()
                .filter(|g| g.chosen)
                .filter_map(|g| Some((g.id.clone(), g.path.to_str()?.to_string())))
                .collect();
            let skip = chosen.len().saturating_sub(REMEMBER);
            chosen.into_iter().skip(skip).collect()
        };
        write_atomic(
            &self.store,
            json!(saved).to_string().as_bytes(),
            &WriteOptions {
                overwrite: true,
                create_dirs: true,
                ..WriteOptions::default()
            },
        )?;
        Ok(())
    }
}

/// A grant as the page sees it, read from disk now.
pub fn describe(id: &str, path: &Path, facts: Facts) -> Value {
    json!({
        "id": id,
        "name": path.file_name().map_or_else(|| path.display().to_string(), |n| n.to_string_lossy().into_owned()),
        "size": facts.size,
        "mtime": facts.mtime,
        "dir": facts.dir,
        "folder": path.parent().and_then(Path::file_name).map(|n| n.to_string_lossy()),
    })
}

/// Size, time and kind of a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Facts {
    /// Bytes; 0 for a folder.
    pub size: u64,
    /// Whole milliseconds since 1970.
    pub mtime: u64,
    /// A folder.
    pub dir: bool,
    /// Marked read-only.
    pub readonly: bool,
}

/// Reads them, or `E-DESKTOP-GONE`.
pub fn stat(path: &Path) -> Result<Facts> {
    let meta = std::fs::metadata(path).map_err(|_| gone(path))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0);
    Ok(Facts {
        size: if meta.is_dir() { 0 } else { meta.len() },
        mtime,
        dir: meta.is_dir(),
        readonly: meta.permissions().readonly(),
    })
}

fn gone(path: &Path) -> Error {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    Error::new("E-DESKTOP-GONE", format!("{name} was moved or deleted."))
        .with_hint("Open it from its new place, or save a copy.")
}

/// 128 random bits as hex.
pub fn random_id() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|_| Error::new("E-DESKTOP-RANDOM", "The system gave no random numbers."))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi::io::TempDir;

    #[test]
    fn chosen_files_are_remembered_and_others_are_not() {
        let dir = TempDir::new(None).unwrap();
        let (a, b) = (dir.path().join("a.txt"), dir.path().join("b.txt"));
        std::fs::write(&a, "abc").unwrap();
        std::fs::write(&b, "").unwrap();
        let store = dir.path().join("data/grants.json");
        let grants = Grants::load(store.clone());
        let ga = grants.choose(vec![a.clone()]).unwrap().remove(0);
        let gb = grants.add(b).unwrap();
        assert_eq!(
            (ga["name"].as_str(), ga["size"].as_u64()),
            (Some("a.txt"), Some(3))
        );
        let id = ga["id"].as_str().unwrap();
        assert_eq!(id.len(), 32);
        assert_eq!(grants.add(a.clone()).unwrap()["id"], ga["id"]);

        let again = Grants::load(store);
        assert_eq!(again.path(id).unwrap(), a);
        let err = again.path(gb["id"].as_str().unwrap()).unwrap_err();
        assert_eq!(err.code, "E-DESKTOP-NO-GRANT");
    }

    #[test]
    fn only_the_newest_are_kept() {
        let dir = TempDir::new(None).unwrap();
        let store = dir.path().join("grants.json");
        let paths: Vec<_> = (0..REMEMBER + 5)
            .map(|i| {
                let p = dir.path().join(format!("{i}"));
                std::fs::write(&p, "").unwrap();
                p
            })
            .collect();
        Grants::load(store.clone()).choose(paths.clone()).unwrap();
        let again = Grants::load(store);
        let list = again.list();
        assert_eq!(list.len(), REMEMBER);
        assert_eq!(list.last().unwrap().path, *paths.last().unwrap());
    }

    #[test]
    fn a_broken_store_and_missing_files() {
        let dir = TempDir::new(None).unwrap();
        let store = dir.path().join("grants.json");
        for bad in ["", "{", "{\"a\":1}", "[[\"\",\"/x\"],[\"a\",\"relative\"]]"] {
            std::fs::write(&store, bad).unwrap();
            assert!(Grants::load(store.clone()).list().is_empty(), "{bad}");
        }
        let grants = Grants::load(store.clone());
        let err = grants.choose(vec![dir.path().join("no")]).unwrap_err();
        assert_eq!(err.code, "E-DESKTOP-GONE");
        let two = vec![dir.path().join("no"), store];
        assert_eq!(grants.choose(two).unwrap().len(), 1);
    }
}
