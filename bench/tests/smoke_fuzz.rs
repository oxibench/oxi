//! Stable-Rust stand-in for the libFuzzer targets.
//!
//! Drives every parser in `fuzz/src/exercise.rs` with deterministic garbage and
//! with `corpus/smoke/hostile/`. A panic fails the test. A returned error does not.

#[path = "../../fuzz/src/exercise.rs"]
mod exercise;

use std::path::PathBuf;

#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
fn inputs() -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    out.push(("empty".to_string(), Vec::new()));
    out.push(("one-byte".to_string(), vec![0xff]));
    for seed in [1u64, 2, 3, 7, 11, 42] {
        out.push((format!("prng-{seed}"), xorshift(seed, 1024)));
    }
    for seed in [99u64, 12345] {
        out.push((format!("prng-long-{seed}"), xorshift(seed, 8192)));
    }
    const HEADS: &[&[u8]] = &[
        b"\x89PNG\r\n\x1a\n",
        b"\xff\xd8\xff",
        b"GIF89a",
        b"%PDF-1.7\n",
        b"PK\x03\x04",
        b"RIFF",
        b"\x1f\x8b\x08",
        b"<?xml",
        b"{",
        b"BM",
        b"qoif",
        b"<svg",
        b"OTTO",
        b"wOFF",
        b"wOF2",
        b"age-encryption.org/v1\n",
        b"ID3",
        b"OggS",
        b"\x1a\x45\xdf\xa3",
        b"fLaC",
        b"\x00\x00\x00\x18ftypmp42",
    ];
    for (i, head) in HEADS.iter().enumerate() {
        for n in [1usize, 4, head.len()] {
            let n = n.min(head.len());
            out.push((format!("truncated-{i}-{n}"), head[..n].to_vec()));
        }
    }
    for byte in [0u8, 0x41, 0xff, b'\n', b'<', b'{'] {
        out.push((format!("repeat-{byte}-64"), vec![byte; 64]));
        out.push((format!("repeat-{byte}-4096"), vec![byte; 4096]));
    }
    out.push((
        "nested-json".to_string(),
        format!("{}0{}", "[".repeat(400), "]".repeat(400)).into_bytes(),
    ));
    out.push((
        "nested-braces".to_string(),
        format!("{}1{}", "{".repeat(80), "}".repeat(80)).into_bytes(),
    ));
    out.push((
        "nested-xml".to_string(),
        format!("{}x{}", "<a>".repeat(80), "</a>".repeat(80)).into_bytes(),
    ));
    out.push((
        "nested-parens".to_string(),
        format!("{}x{}", "(".repeat(200), ")".repeat(200)).into_bytes(),
    ));

    let hostile = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../corpus/smoke/hostile");
    let mut names: Vec<_> = std::fs::read_dir(&hostile)
        .unwrap_or_else(|err| panic!("read {}: {err}", hostile.display()))
        .map(|ent| ent.expect("dirent").path())
        .filter(|p| p.is_file())
        .collect();
    names.sort();
    assert!(!names.is_empty(), "corpus/smoke/hostile is empty");
    for path in names {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "hostile".to_string());
        let bytes =
            std::fs::read(&path).unwrap_or_else(|err| panic!("read {}: {err}", path.display()));
        out.push((format!("hostile-{name}"), bytes));
    }
    out
}

fn xorshift(seed: u64, n: usize) -> Vec<u8> {
    let mut x = seed | 1;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        x ^= x.wrapping_shl(13);
        x ^= x.wrapping_shr(7);
        x ^= x.wrapping_shl(17);
        out.push(x as u8);
    }
    out
}

fn panic_text(payload: Box<dyn std::any::Any + Send>) -> String {
    if let Some(msg) = payload.downcast_ref::<&str>() {
        (*msg).to_string()
    } else if let Some(msg) = payload.downcast_ref::<String>() {
        msg.clone()
    } else {
        "non-string panic payload".to_string()
    }
}

#[test]
fn parsers_cover_every_fuzz_target() {
    let names: Vec<&str> = exercise::PARSERS.iter().map(|(name, _)| *name).collect();
    assert_eq!(
        names,
        [
            "detect", "pipeline", "pdf", "image", "office", "slides", "sheet", "archive", "data",
            "font", "crypto", "text", "audio", "video",
        ]
    );
}

#[test]
fn smoke_fuzz_never_panics() {
    let samples = inputs();
    assert!(samples.len() > 40, "expected a broad sample set");
    for (label, bytes) in &samples {
        for (parser, fun) in exercise::PARSERS {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| fun(bytes)));
            if let Err(payload) = result {
                panic!("{parser} panicked on {label}: {}", panic_text(payload));
            }
        }
    }
}
