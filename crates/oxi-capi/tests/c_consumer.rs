//! Compiles `tests/smoke.c` with the system C compiler against the `liboxi`
//! cdylib that cargo built for this test run, then runs it on the smoke corpus.
//!
//! `cargo test -p oxi-capi` compiles the library once with every crate type
//! (`cdylib`, `staticlib`, `rlib`), so the cdylib sits next to this test binary
//! in `target/<profile>/deps`. The C program links that file through its
//! SONAME / install name (`liboxi.so.1`, `@rpath/liboxi.1.dylib`) from a
//! scratch directory, so nothing in `target/` is modified.
//!
//! Set `CC` to choose the compiler (default `cc`).

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::process::Command;

const MANIFEST_DIR: &str = env!("CARGO_MANIFEST_DIR");

struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!("oxi-capi-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// File name cargo gives the cdylib, and the name the dynamic loader looks up.
fn lib_names() -> (&'static str, &'static str) {
    if cfg!(target_os = "macos") {
        ("liboxi_capi.dylib", "liboxi.1.dylib")
    } else {
        ("liboxi_capi.so", "liboxi.so.1")
    }
}

/// The cdylib built alongside this test binary. `deps/` is where `cargo test`
/// writes it; the profile directory is where `cargo build` uplifts it.
fn find_cdylib() -> PathBuf {
    let exe = std::env::current_exe().unwrap();
    let deps = exe.parent().unwrap();
    let (file, _) = lib_names();
    let candidates = [deps.join(file), deps.parent().unwrap().join(file)];
    for candidate in &candidates {
        if candidate.is_file() {
            return candidate.clone();
        }
    }
    panic!("cdylib not found; looked at {candidates:?}");
}

fn compiler() -> String {
    std::env::var("CC").unwrap_or_else(|_| "cc".to_string())
}

fn run(cmd: &mut Command, what: &str) -> String {
    let out = cmd
        .output()
        .unwrap_or_else(|err| panic!("{what}: could not start {cmd:?}: {err}"));
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    assert!(
        out.status.success(),
        "{what} failed ({}):\n--- stdout\n{stdout}\n--- stderr\n{stderr}",
        out.status
    );
    stdout
}

/// Links `smoke.c` against the cdylib in `scratch`. Returns the executable.
fn build_smoke(scratch: &Path) -> PathBuf {
    let cdylib = find_cdylib();
    let (_, soname) = lib_names();
    let linked = scratch.join(soname);
    std::os::unix::fs::symlink(&cdylib, &linked).unwrap();

    let exe = scratch.join("oxi_smoke");
    let manifest = Path::new(MANIFEST_DIR);
    let mut rpath = std::ffi::OsString::from("-Wl,-rpath,");
    rpath.push(scratch.as_os_str());
    run(
        Command::new(compiler())
            .args(["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic"])
            .arg("-I")
            .arg(manifest.join("include"))
            .arg(manifest.join("tests/smoke.c"))
            .arg(&linked)
            .arg(rpath)
            .arg("-o")
            .arg(&exe),
        "compiling tests/smoke.c",
    );
    exe
}

// Static musl targets have no cdylib to link.
#[cfg_attr(target_env = "musl", ignore = "musl builds no shared library")]
#[test]
fn c_program_drives_the_abi_end_to_end() {
    let scratch = Scratch::new("c-smoke");
    let exe = build_smoke(&scratch.0);
    let corpus = Path::new(MANIFEST_DIR).join("../../corpus/smoke/valid");
    assert!(corpus.join("hello.pdf").is_file(), "missing {corpus:?}");
    let out_dir = scratch.0.join("out");
    std::fs::create_dir_all(&out_dir).unwrap();

    let stdout = run(
        Command::new(&exe).arg(&corpus).arg(&out_dir),
        "running oxi_smoke",
    );
    println!("{stdout}");
    assert!(stdout.contains("ok   hello.pdf -> svg exits 0"), "{stdout}");
    assert!(
        stdout.contains("ok   tiny.png -> docx is structured E-NO-ROUTE"),
        "{stdout}"
    );
    if cfg!(target_os = "macos") {
        assert!(
            stdout.contains("ok   tiny.heic -> jpeg exits 0"),
            "{stdout}"
        );
    }
    assert!(!stdout.contains("FAIL"), "{stdout}");
}

#[test]
fn header_compiles_standalone_as_c99_and_cxx() {
    let scratch = Scratch::new("c-header");
    let include = Path::new(MANIFEST_DIR).join("include");
    let source = scratch.0.join("only_header.c");
    std::fs::write(
        &source,
        "#include \"oxi.h\"\n#include \"oxi.h\"\nint main(void) { return (int)OXI_OK; }\n",
    )
    .unwrap();

    run(
        Command::new(compiler())
            .args(["-std=c99", "-Wall", "-Wextra", "-Werror", "-pedantic"])
            .args(["-fsyntax-only", "-I"])
            .arg(&include)
            .arg(&source),
        "compiling oxi.h as C99",
    );
    run(
        Command::new(compiler())
            .args(["-x", "c++", "-std=c++11", "-Wall", "-Wextra", "-Werror"])
            .args(["-pedantic", "-fsyntax-only", "-I"])
            .arg(&include)
            .arg(&source),
        "compiling oxi.h as C++11",
    );
}
