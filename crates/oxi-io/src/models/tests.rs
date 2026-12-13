//! Tests of the shared model manager. Downloads run a fake `curl` script.

use super::*;
use crate::TempDir;

const ABC_SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

fn spec(name: &str, licence: &str, files: Vec<FileSpec>) -> ModelSpec {
    ModelSpec {
        name: name.into(),
        version: "1".into(),
        summary: "test".into(),
        licence: licence.into(),
        files,
        runnable: true,
    }
}

fn abc_file(name: &str) -> FileSpec {
    FileSpec {
        name: name.into(),
        bytes: 3,
        sha256: ABC_SHA.into(),
        url: "https://example.invalid/abc.bin".into(),
    }
}

#[test]
fn licence_list_matches_claude_md() {
    for ok in ["MIT", "Apache-2.0", "BSD-3-Clause", "MIT OR Apache-2.0"] {
        assert!(licence_allowed(ok), "{ok}");
    }
    for bad in ["CC-BY-SA-4.0", "GPL-3.0", "OpenRAIL", "", "MITX"] {
        assert!(!licence_allowed(bad), "{bad}");
    }
}

#[test]
fn restricted_licence_needs_the_flag_or_a_yes() {
    let free = spec("free", "MIT", vec![abc_file("a.bin")]);
    let sa = spec("sa", "CC-BY-SA-4.0", vec![abc_file("b.bin")]);
    let mut never = |_: &str| -> Result<bool> { panic!("must not ask") };

    // Permissive models never ask.
    gate(
        &[&free],
        &Consent {
            flag: false,
            interactive: false,
        },
        &mut never,
    )
    .unwrap();
    // Restricted, no terminal, no flag: refused with the licence and source.
    let err = gate(
        &[&free, &sa],
        &Consent {
            flag: false,
            interactive: false,
        },
        &mut never,
    )
    .unwrap_err();
    assert_eq!(err.code, "E-MODELS-LICENCE");
    assert_eq!(err.exit_code(), 2);
    assert!(err.message.contains("CC-BY-SA-4.0"), "{}", err.message);
    assert!(err.hint.as_deref().unwrap().contains("--accept-licence"));
    assert!(err.hint.as_deref().unwrap().contains("example.invalid"));
    // The flag accepts without asking.
    gate(
        &[&sa],
        &Consent {
            flag: true,
            interactive: true,
        },
        &mut never,
    )
    .unwrap();
    // A terminal asks; yes accepts, no refuses.
    let mut asked = Vec::new();
    gate(
        &[&sa],
        &Consent {
            flag: false,
            interactive: true,
        },
        &mut |n: &str| {
            asked.push(n.to_string());
            Ok(true)
        },
    )
    .unwrap();
    assert!(asked[0].contains("CC-BY-SA-4.0") && asked[0].contains("source:"));
    let err = gate(
        &[&sa],
        &Consent {
            flag: false,
            interactive: true,
        },
        &mut |_: &str| Ok(false),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-MODELS-LICENCE");
}

#[test]
fn names_with_paths_are_unknown_models() {
    let all = vec![spec("u2netp", "Apache-2.0", vec![abc_file("a.bin")])];
    for bad in ["../u2netp", "u2netp/../../etc", "/etc/passwd", "U2NETP", ""] {
        let err = select(&all, &[bad.to_string()], false).unwrap_err();
        assert_eq!(err.code, "E-MODELS-UNKNOWN", "{bad}");
        assert!(err.hint.as_deref().unwrap().contains("u2netp"));
    }
    assert_eq!(select(&all, &[], true).unwrap().len(), 1);
    assert_eq!(select(&all, &[], false).unwrap_err().code, "E-USAGE");
    let twice = select(&all, &["u2netp".into(), "u2netp".into()], false).unwrap();
    assert_eq!(twice.len(), 1);
}

#[test]
fn all_skips_models_no_tool_runs_unless_named() {
    let mut later = spec("realesrgan-x2plus", "BSD-3-Clause", vec![abc_file("w.bin")]);
    later.runnable = false;
    let all = vec![spec("u2netp", "Apache-2.0", vec![abc_file("a.bin")]), later];
    let names = |v: Vec<&ModelSpec>| v.iter().map(|m| m.name.clone()).collect::<Vec<_>>();
    assert_eq!(names(select(&all, &[], true).unwrap()), ["u2netp"]);
    assert_eq!(
        names(select(&all, &["realesrgan-x2plus".into()], true).unwrap()),
        ["u2netp", "realesrgan-x2plus"]
    );
    assert_eq!(
        names(select(&all, &["realesrgan-x2plus".into()], false).unwrap()),
        ["realesrgan-x2plus"]
    );
}

#[test]
fn manifest_names_that_climb_out_are_refused_before_curl_runs() {
    let tmp = TempDir::new(None).unwrap();
    let cancel = CancelToken::new();
    // A program that does not exist: reaching curl would give E-MODELS-CURL.
    let f = Fetcher {
        program: OsStr::new("/nonexistent/curl"),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    for bad in [
        "../escape.bin",
        "a/../../b",
        "/abs.bin",
        "c:/x.bin",
        "a\\..\\b",
        "",
    ] {
        let err = install_file(&f, tmp.path(), &abc_file(bad)).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-PATH", "{bad}");
    }
    assert!(!tmp.path().parent().unwrap().join("escape.bin").exists());
}

#[test]
fn a_missing_curl_is_a_clear_error() {
    let tmp = TempDir::new(None).unwrap();
    let cancel = CancelToken::new();
    let f = Fetcher {
        program: OsStr::new("/nonexistent/oxi-test-curl"),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let err = install_file(&f, tmp.path(), &abc_file("m/abc.bin")).unwrap_err();
    assert_eq!(err.code, "E-MODELS-CURL");
    assert!(err.hint.as_deref().unwrap().contains("install curl"));
    assert_eq!(listing(tmp.path()), vec!["m/"]);
}

#[test]
fn present_file_is_not_downloaded_again() {
    let tmp = TempDir::new(None).unwrap();
    fs::create_dir_all(tmp.path().join("m")).unwrap();
    fs::write(tmp.path().join("m/abc.bin"), b"abc").unwrap();
    let cancel = CancelToken::new();
    let f = Fetcher {
        program: OsStr::new("/nonexistent/curl"),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    assert_eq!(
        install_file(&f, tmp.path(), &abc_file("m/abc.bin")).unwrap(),
        Installed::Present
    );
}

#[test]
fn model_status_words() {
    use FileState::*;
    assert_eq!(model_status(&[Ok, Ok]).word(), "installed");
    assert_eq!(model_status(&[Missing, Missing]).word(), "missing");
    assert_eq!(model_status(&[Ok, Missing]).word(), "partial");
    assert_eq!(model_status(&[Ok, Hash]).word(), "invalid");
    assert_eq!(model_status(&[Size(1), Missing]).word(), "invalid");
}

/// Relative paths of everything under `dir`, directories with a `/`.
fn listing(dir: &Path) -> Vec<String> {
    fn walk(base: &Path, dir: &Path, out: &mut Vec<String>) {
        for e in fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            let rel = p
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if p.is_dir() {
                out.push(format!("{rel}/"));
                walk(base, &p, out);
            } else {
                out.push(rel);
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, dir, &mut out);
    out.sort();
    out
}

/// The second Ctrl-C exits without unwinding; the handler's cleanup must
/// still find and delete the half-written file while curl is running.
#[cfg(unix)]
#[test]
fn second_ctrl_c_cleanup_deletes_the_file_in_flight() {
    use std::os::unix::fs::PermissionsExt;
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let curl = bin.path().join("curl");
    fs::write(
        &curl,
        "#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output ]; then out=$2; fi\n  shift\ndone\nprintf 'ab'\nexec sleep 30\n",
    )
    .unwrap();
    fs::set_permissions(&curl, fs::Permissions::from_mode(0o755)).unwrap();
    let cancel = CancelToken::new();
    let dir = fs::canonicalize(models.path()).unwrap();
    let worker = {
        let cancel = cancel.clone();
        let dir = dir.clone();
        std::thread::spawn(move || {
            let f = Fetcher {
                program: curl.as_os_str(),
                progress: false,
                cancel: &cancel,
                on_bytes: None,
            };
            install_file(&f, &dir, &abc_file("abc.bin"))
        })
    };
    let started = std::time::Instant::now();
    while listing(&dir).is_empty() {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "no .part file appeared"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    // What the Ctrl-C handler runs (limited to this test's directory).
    remove_partial_downloads_where(|p| p.starts_with(&dir));
    assert!(listing(&dir).is_empty(), "{:?}", listing(&dir));
    cancel.cancel();
    assert_eq!(worker.join().unwrap().unwrap_err().code, "E-CANCELLED");
}

#[cfg(unix)]
#[test]
fn stale_part_files_from_killed_downloads_are_removed() {
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let dir = fs::canonicalize(models.path()).unwrap();
    let old = dir.join(".abc.bin.4242.part");
    let fresh = dir.join(".abc.bin.4343.part");
    let other = dir.join(".other.bin.4242.part");
    for p in [&old, &fresh, &other] {
        fs::write(p, b"ab").unwrap();
    }
    let long_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
    for p in [&old, &other] {
        fs::File::options()
            .write(true)
            .open(p)
            .unwrap()
            .set_modified(long_ago)
            .unwrap();
    }
    let curl = fake_curl(bin.path(), "abc", 0);
    let cancel = CancelToken::new();
    let f = Fetcher {
        program: curl.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    assert_eq!(
        install_file(&f, &dir, &abc_file("abc.bin")).unwrap(),
        Installed::Downloaded
    );
    assert!(!old.exists(), "a stale part of the same file is removed");
    assert!(
        fresh.exists(),
        "a part another download may be writing stays"
    );
    assert!(other.exists(), "parts of other files are left alone");
}

/// A fake `curl`: a shell script that writes `body` to stdout (oxi passes `--output -`)
/// and exits with `code`. It records its arguments next to itself.
#[cfg(unix)]
fn fake_curl(bin: &Path, body: &str, code: i32) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = bin.join("curl");
    let log = bin.join("args.txt");
    let script = format!(
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\nout=\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output ]; then out=$2; fi\n  shift\ndone\nprintf '{body}'\nexit {code}\n",
        log.display()
    );
    fs::write(&path, script).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    path
}

#[cfg(unix)]
#[test]
fn fake_curl_download_is_verified_then_renamed() {
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let curl = fake_curl(bin.path(), "abc", 0);
    let cancel = CancelToken::new();
    let f = Fetcher {
        program: curl.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let got = install_file(&f, models.path(), &abc_file("ocr/abc.bin")).unwrap();
    assert_eq!(got, Installed::Downloaded);
    assert_eq!(listing(models.path()), vec!["ocr/", "ocr/abc.bin"]);
    assert_eq!(fs::read(models.path().join("ocr/abc.bin")).unwrap(), b"abc");
    let args = fs::read_to_string(bin.path().join("args.txt")).unwrap();
    let args: Vec<&str> = args.lines().collect();
    for want in ["--fail", "--location", "--proto", "=https", "--proto-redir"] {
        assert!(args.contains(&want), "{want} in {args:?}");
    }
    assert_eq!(args.last(), Some(&"https://example.invalid/abc.bin"));
    // The second run finds it and does not call curl.
    fs::remove_file(bin.path().join("args.txt")).unwrap();
    let again = install_file(&f, models.path(), &abc_file("ocr/abc.bin")).unwrap();
    assert_eq!(again, Installed::Present);
    assert!(!bin.path().join("args.txt").exists());
}

#[cfg(unix)]
#[test]
fn wrong_bytes_from_the_server_leave_nothing_behind() {
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let cancel = CancelToken::new();
    // Same length, different bytes: the hash check catches it.
    let curl = fake_curl(bin.path(), "abd", 0);
    let f = Fetcher {
        program: curl.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let err = install_file(&f, models.path(), &abc_file("m/abc.bin")).unwrap_err();
    assert_eq!(err.code, "E-ML-MODEL-HASH");
    assert_eq!(err.exit_code(), 4);
    assert_eq!(listing(models.path()), vec!["m/"]);
    // A longer body: the size check catches it.
    let curl = fake_curl(bin.path(), "abcdef", 0);
    let f = Fetcher {
        program: curl.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let err = install_file(&f, models.path(), &abc_file("m/abc.bin")).unwrap_err();
    assert_eq!(err.code, "E-ML-MODEL-SIZE");
    assert_eq!(listing(models.path()), vec!["m/"]);
    // A bad file already in place is replaced only by a verified download.
    fs::write(models.path().join("m/abc.bin"), b"old").unwrap();
    let err = install_file(&f, models.path(), &abc_file("m/abc.bin")).unwrap_err();
    assert_eq!(err.code, "E-ML-MODEL-SIZE");
    assert_eq!(fs::read(models.path().join("m/abc.bin")).unwrap(), b"old");
    assert_eq!(listing(models.path()), vec!["m/", "m/abc.bin"]);
}

#[cfg(unix)]
#[test]
fn curl_failure_reports_its_exit_code_and_leaves_nothing() {
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let cancel = CancelToken::new();
    let curl = fake_curl(bin.path(), "pa", 22);
    let f = Fetcher {
        program: curl.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let err = install_file(&f, models.path(), &abc_file("abc.bin")).unwrap_err();
    assert_eq!(err.code, "E-MODELS-DOWNLOAD");
    assert!(err.message.contains("exit code 22"), "{}", err.message);
    assert!(listing(models.path()).is_empty());
}

#[cfg(unix)]
#[test]
fn cancellation_kills_curl_and_removes_the_partial_file() {
    use std::os::unix::fs::PermissionsExt;
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let curl = bin.path().join("curl");
    fs::write(
        &curl,
        "#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --output ]; then out=$2; fi\n  shift\ndone\nprintf 'ab'\nexec sleep 30\n",
    )
    .unwrap();
    fs::set_permissions(&curl, fs::Permissions::from_mode(0o755)).unwrap();
    let cancel = CancelToken::new();
    let stopper = cancel.clone();
    let t = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        stopper.cancel();
    });
    let f = Fetcher {
        program: curl.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let started = std::time::Instant::now();
    let err = install_file(&f, models.path(), &abc_file("abc.bin")).unwrap_err();
    t.join().unwrap();
    assert_eq!(err.code, "E-CANCELLED");
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(listing(models.path()).is_empty());
}

#[cfg(unix)]
#[test]
fn a_symlinked_subdirectory_cannot_carry_the_write_outside() {
    let models = TempDir::new(None).unwrap();
    let outside = TempDir::new(None).unwrap();
    std::os::unix::fs::symlink(outside.path(), models.path().join("ocr")).unwrap();
    let cancel = CancelToken::new();
    let f = Fetcher {
        program: OsStr::new("/nonexistent/curl"),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let err = install_file(&f, models.path(), &abc_file("ocr/abc.bin")).unwrap_err();
    assert_eq!(err.code, "E-ML-MODEL-PATH");
    assert!(listing(outside.path()).is_empty());
}

#[test]
fn verify_states_of_files() {
    let tmp = TempDir::new(None).unwrap();
    let cancel = CancelToken::new();
    let f = abc_file("abc.bin");
    assert_eq!(
        file_state(tmp.path(), &f, &cancel).unwrap(),
        FileState::Missing
    );
    fs::write(tmp.path().join("abc.bin"), b"abd").unwrap();
    assert_eq!(
        file_state(tmp.path(), &f, &cancel).unwrap(),
        FileState::Hash
    );
    fs::write(tmp.path().join("abc.bin"), b"ab").unwrap();
    assert_eq!(
        file_state(tmp.path(), &f, &cancel).unwrap(),
        FileState::Size(2)
    );
    fs::write(tmp.path().join("abc.bin"), b"abc").unwrap();
    assert_eq!(file_state(tmp.path(), &f, &cancel).unwrap(), FileState::Ok);
    assert!(matches!(
        file_state(tmp.path(), &abc_file("../abc.bin"), &cancel).unwrap(),
        FileState::Unreadable(_)
    ));
}

#[test]
fn consent_follows_the_licence_list() {
    assert!(!spec("m", "Apache-2.0", vec![]).needs_consent());
    assert!(spec("m", "CC-BY-SA-4.0", vec![]).needs_consent());
    assert!(
        licence_notice(&spec("m", "CC-BY-SA-4.0", vec![abc_file("a.bin")])).contains("source:")
    );
}

/// A whole model: every file is fetched, progress climbs to the total, and
/// the model then reads as installed.
#[cfg(unix)]
#[test]
fn install_model_reports_progress_over_every_file() {
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let curl = fake_curl(bin.path(), "abc", 0);
    let cancel = CancelToken::new();
    let m = spec("two", "MIT", vec![abc_file("m/a.bin"), abc_file("m/b.bin")]);
    assert_eq!(
        status_of(&m, models.path(), &cancel).unwrap(),
        ModelStatus::Missing
    );
    let seen = Mutex::new(Vec::new());
    let f = Fetcher::new(curl.as_os_str(), &cancel);
    let got = install_model(&f, models.path(), &m, &|done, total| {
        seen.lock().unwrap().push((done, total));
    })
    .unwrap();
    assert_eq!(got, Installed::Downloaded);
    let seen = seen.into_inner().unwrap();
    assert_eq!(seen.first(), Some(&(0, 6)));
    assert_eq!(seen.last(), Some(&(6, 6)));
    assert!(seen.windows(2).all(|w| w[0].0 <= w[1].0), "{seen:?}");
    assert_eq!(
        status_of(&m, models.path(), &cancel).unwrap(),
        ModelStatus::Installed
    );
    // A second install finds both files and does not run curl.
    fs::remove_file(bin.path().join("args.txt")).unwrap();
    let again = install_model(&f, models.path(), &m, &|_, _| {}).unwrap();
    assert_eq!(again, Installed::Present);
    assert!(!bin.path().join("args.txt").exists());
}

#[test]
fn remove_model_deletes_its_files_and_empty_folders_only() {
    let models = TempDir::new(None).unwrap();
    let cancel = CancelToken::new();
    let dir = models.path();
    fs::create_dir_all(dir.join("m")).unwrap();
    fs::write(dir.join("m/a.bin"), b"abc").unwrap();
    fs::write(dir.join("keep.bin"), b"x").unwrap();
    let m = spec("m", "MIT", vec![abc_file("m/a.bin"), abc_file("m/b.bin")]);
    assert_eq!(status_of(&m, dir, &cancel).unwrap(), ModelStatus::Partial);
    assert_eq!(remove_model(dir, &m).unwrap(), 1);
    assert_eq!(listing(dir), vec!["keep.bin"]);
    assert_eq!(status_of(&m, dir, &cancel).unwrap(), ModelStatus::Missing);
    // Hostile names are skipped, never resolved outside the directory.
    let evil = spec(
        "evil",
        "MIT",
        vec![abc_file("../keep.bin"), abc_file("/etc/passwd")],
    );
    assert_eq!(remove_model(&dir.join("m-gone"), &evil).unwrap(), 0);
    assert_eq!(remove_model(dir, &evil).unwrap(), 0);
    assert_eq!(listing(dir), vec!["keep.bin"]);
}

#[cfg(unix)]
#[test]
fn remove_model_never_follows_a_symlinked_folder() {
    let models = TempDir::new(None).unwrap();
    let outside = TempDir::new(None).unwrap();
    fs::write(outside.path().join("a.bin"), b"abc").unwrap();
    std::os::unix::fs::symlink(outside.path(), models.path().join("m")).unwrap();
    let m = spec("m", "MIT", vec![abc_file("m/a.bin")]);
    assert_eq!(remove_model(models.path(), &m).unwrap(), 0);
    assert!(outside.path().join("a.bin").exists());
}

#[cfg(unix)]
#[test]
fn a_link_planted_at_the_temp_path_is_not_followed() {
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let victim_dir = TempDir::new(None).unwrap();
    let dir = fs::canonicalize(models.path()).unwrap();
    let victim = victim_dir.path().join("victim.txt");
    fs::write(&victim, b"keep me").unwrap();
    let tmp = dir.join(format!(".abc.bin.{}.part", std::process::id()));
    std::os::unix::fs::symlink(&victim, &tmp).unwrap();
    let curl = fake_curl(bin.path(), "abc", 0);
    let cancel = CancelToken::new();
    let f = Fetcher {
        program: curl.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    assert_eq!(
        install_file(&f, &dir, &abc_file("abc.bin")).unwrap(),
        Installed::Downloaded
    );
    assert_eq!(fs::read(&victim).unwrap(), b"keep me");
    assert!(
        !fs::symlink_metadata(dir.join("abc.bin"))
            .unwrap()
            .is_symlink()
    );
    assert_eq!(fs::read(dir.join("abc.bin")).unwrap(), b"abc");
}

#[cfg(unix)]
#[test]
fn a_server_sending_past_the_size_is_stopped() {
    let bin = TempDir::new(None).unwrap();
    let models = TempDir::new(None).unwrap();
    let dir = fs::canonicalize(models.path()).unwrap();
    // Ignores --max-filesize, like curl before 8.4 without a length.
    let path = bin.path().join("curl");
    fs::write(
        &path,
        "#!/bin/sh\nwhile :; do printf 'xxxxxxxxxxxxxxxx'; done\n",
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    let cancel = CancelToken::new();
    let f = Fetcher {
        program: path.as_os_str(),
        progress: false,
        cancel: &cancel,
        on_bytes: None,
    };
    let err = install_file(&f, &dir, &abc_file("abc.bin")).unwrap_err();
    assert_eq!(err.code, "E-ML-MODEL-SIZE");
    assert!(!dir.join("abc.bin").exists());
    let left: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
    assert!(left.is_empty(), "no partial file is left");
}
