//! One running app per data folder. A second launch hands its files to the first and ends.
//!
//! The first holds a file lock and listens on 127.0.0.1; the port and a random token are in a file only
//! the user can read. The listener understands one thing: "open these files".

use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::grants::random_id;

/// Longest message from a second launch.
const MAX_MESSAGE: u64 = 1 << 20;

/// Proof that this is the first launch. Keep it until the app ends.
pub struct First {
    _lock: File,
    listener: TcpListener,
    token: String,
}

/// Becomes the first launch, or passes `files` on and returns `None`.
pub fn claim(data: &Path, files: &[PathBuf]) -> std::io::Result<Option<First>> {
    std::fs::create_dir_all(data)?;
    let address = data.join("instance");
    let lock = private(&data.join("instance.lock"))?;
    if lock.try_lock().is_err() {
        // The first launch may still be writing its address.
        for _ in 0..20 {
            if send(&address, files).is_ok() {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        return Err(std::io::Error::other(
            "Oxibench is running but does not answer",
        ));
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let token = random_id().map_err(|e| std::io::Error::other(e.message))?;
    let _ = std::fs::remove_file(&address);
    let line = format!("{} {token}", listener.local_addr()?.port());
    private(&address)?.write_all(line.as_bytes())?;
    Ok(Some(First {
        _lock: lock,
        listener,
        token,
    }))
}

impl First {
    /// Waits for second launches; `open` gets their files (none when it only wants the window).
    pub fn listen(self, open: impl Fn(Vec<PathBuf>) + Send + 'static) {
        std::thread::spawn(move || {
            // The whole of it: taking only the fields used below would drop the lock.
            let first = self;
            for stream in first.listener.incoming().flatten() {
                if let Some(files) = receive(&stream, &first.token) {
                    open(files);
                }
            }
        });
    }
}

fn private(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

fn send(address: &Path, files: &[PathBuf]) -> std::io::Result<()> {
    let line = std::fs::read_to_string(address)?;
    let bad = || std::io::Error::other("bad address file");
    let (port, token) = line.split_once(' ').ok_or_else(bad)?;
    let port: u16 = port.parse().map_err(|_| bad())?;
    let files: Vec<_> = files
        .iter()
        .filter_map(|f| std::path::absolute(f).ok())
        .collect();
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.write_all(format!("{token}\n{}\n", serde_json::json!(files)).as_bytes())?;
    let mut ok = [0u8; 2];
    stream.read_exact(&mut ok)
}

fn receive(mut stream: &TcpStream, token: &str) -> Option<Vec<PathBuf>> {
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    let mut lines = BufReader::new(stream.take(MAX_MESSAGE)).lines();
    if lines.next()?.ok()? != token {
        return None;
    }
    let files: Vec<PathBuf> = serde_json::from_str(&lines.next()?.ok()?).ok()?;
    stream.write_all(b"ok").ok()?;
    Some(files.into_iter().filter(|f| f.is_absolute()).collect())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn a_second_launch_passes_its_files_on() {
        let dir = oxi::io::TempDir::new(None).unwrap();
        let first = claim(dir.path(), &[]).unwrap().unwrap();
        let (tx, rx) = mpsc::channel();
        first.listen(move |f| tx.send(f).unwrap());

        // A stranger without the token is ignored.
        let line = std::fs::read_to_string(dir.path().join("instance")).unwrap();
        let port: u16 = line.split_once(' ').unwrap().0.parse().unwrap();
        let mut stranger = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stranger.write_all(b"nope\n[\"/etc/passwd\"]\n").unwrap();
        drop(stranger);

        let file = dir.path().join("a \"b\"\n.txt");
        assert!(
            claim(dir.path(), std::slice::from_ref(&file))
                .unwrap()
                .is_none()
        );
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), [file]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = std::fs::metadata(dir.path().join("instance")).unwrap();
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        }
    }
}
