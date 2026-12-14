//! Hostile input: bombs, lying headers, traversal, links, truncation, corrupt trailers.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::Archive;
use oxi_core::probe::{Detection, flags};
use oxi_core::{Blob, ErrorKind, ProbeReport, Value};
use serde_json::json;
use std::io::Write;

const MIB: usize = 1 << 20;

fn limited(f: impl FnOnce(&mut oxi_core::Limits)) -> oxi_core::Ctx {
    let mut c = ctx();
    f(&mut c.limits);
    c
}

/// A TAR from raw headers and payloads, with the two end blocks.
fn raw_tar(members: Vec<([u8; 512], Vec<u8>)>) -> Vec<u8> {
    let mut out = Vec::new();
    for (h, data) in members {
        out.extend_from_slice(&h);
        out.extend_from_slice(&data);
        out.resize(out.len().div_ceil(512) * 512, 0);
    }
    out.resize(out.len() + 1024, 0);
    out
}

fn tar_file(name: &str, data: &[u8]) -> ([u8; 512], Vec<u8>) {
    (
        tar_header(name, b'0', &octal_size(data.len() as u64), ""),
        data.to_vec(),
    )
}

/// A ZIP written by the `zip` crate with any names, safe or not.
fn zip_named(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in files {
        w.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn probe(ctx: &oxi_core::Ctx, b: &Blob) -> ProbeReport {
    let format = b.format.unwrap();
    let mut r = ProbeReport::new(
        Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        b.data.len() as u64,
    );
    ctx.registry
        .prober_for(format)
        .unwrap()
        .probe(ctx, b, &mut r)
        .unwrap();
    r
}

#[test]
fn zip_bomb_stops_at_the_limits() {
    let bomb = blob(zip_bomb(64 * MIB), "zip");
    assert!(bomb.data.len() < 200_000);
    let small = limited(|l| {
        l.max_decompressed_bytes = 8 * MIB as u64;
        l.max_ratio = u64::MAX;
    });
    let e = err(decode(&small, "zip", bomb.clone()));
    assert_eq!(
        (e.code.as_str(), e.kind),
        ("E-LIMIT-DECOMPRESSED", ErrorKind::Limit)
    );
    assert_eq!(
        code(extract(&small, bomb.clone(), json!({}))),
        "E-LIMIT-DECOMPRESSED"
    );
    assert_eq!(
        code(run(
            &small,
            "archive.test",
            vec![bomb.clone().into()],
            json!({})
        )),
        "E-LIMIT-DECOMPRESSED"
    );
    // Default limits: the ratio trips long before 64 MiB are produced.
    assert_eq!(code(decode(&ctx(), "zip", bomb.clone())), "E-LIMIT-RATIO");

    // The directory alone is enough to list and probe it, even with tiny limits.
    let tiny = limited(|l| l.max_decompressed_bytes = MIB as u64);
    let listed = run(&tiny, "archive.list", vec![bomb.clone().into()], json!({})).unwrap();
    assert!(format!("{:?}", listed[0]).contains(&format!("Int({})", 64 * MIB)));
    let r = probe(&tiny, &bomb);
    assert!(
        r.flags.contains(&flags::ZIP_BOMB_RATIO.to_string()),
        "{:?}",
        r.flags
    );
    assert_eq!(r.details["archive"]["total_uncompressed_size"], 64 * MIB);
}

#[test]
fn bombs_in_every_codec_stop_at_the_limit() {
    let ctx = ctx();
    let zeros = Archive {
        entries: vec![file("zeros", &vec![0; 16 * MIB], 0o644, 0)],
    };
    let small = limited(|l| l.max_decompressed_bytes = 4 * MIB as u64);
    for fmt in [
        "gz", "bz2", "xz", "zstd", "tgz", "tbz2", "txz", "tzst", "7z", "zip",
    ] {
        let b = encode(&ctx, fmt, zeros.clone());
        let e = err(decode(&small, fmt, b.clone()));
        assert_eq!(e.kind, ErrorKind::Limit, "{fmt}: {e:?}");
        assert!(
            e.code == "E-LIMIT-DECOMPRESSED" || e.code == "E-LIMIT-RATIO",
            "{fmt}: {}",
            e.code
        );
        assert_eq!(code(decode(&ctx, fmt, b)), "E-LIMIT-RATIO", "{fmt}");
    }
}

#[test]
fn drain_memory_is_bounded_by_the_limit() {
    // An endless stream behind a gz header that lies about nothing: the reader
    // must stop once the limit is passed, holding at most one chunk more.
    let small = limited(|l| {
        l.max_decompressed_bytes = 2 * MIB as u64;
        l.max_ratio = u64::MAX;
    });
    let big = encode(
        &ctx(),
        "gz",
        Archive {
            entries: vec![file("z", &vec![0; 32 * MIB], 0o644, 0)],
        },
    );
    assert_eq!(code(decode(&small, "gz", big)), "E-LIMIT-DECOMPRESSED");
}

#[test]
fn zip_header_lying_about_the_size_is_not_trusted() {
    let real = zip_bomb(4 * MIB);
    let local = 0;
    let central = real.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
    let mut lie = real.clone();
    lie[local + 22..local + 26].copy_from_slice(&100u32.to_le_bytes());
    lie[central + 24..central + 28].copy_from_slice(&100u32.to_le_bytes());
    let lie = blob(lie, "zip");
    // The directory says 100 bytes; decoding must still stop at the real limits.
    let small = limited(|l| l.max_decompressed_bytes = 2 * MIB as u64);
    let e = err(decode(&small, "zip", lie.clone()));
    assert!(
        e.kind == ErrorKind::Limit
            || ["E-ARCHIVE-CHECKSUM", "E-ARCHIVE-CORRUPT"].contains(&e.code.as_str()),
        "lying size was trusted: {e:?}"
    );
    let e = err(decode(&ctx(), "zip", lie.clone()));
    assert!(
        e.kind == ErrorKind::Limit || e.code == "E-ARCHIVE-CORRUPT",
        "{e:?}"
    );

    // A header claiming 4 GiB for a 5-byte file allocates nothing up front.
    let small_file = zip_named(&[("a.txt", b"hello")]);
    let central = small_file
        .windows(4)
        .position(|w| w == b"PK\x01\x02")
        .unwrap();
    let mut huge = small_file.clone();
    huge[22..26].copy_from_slice(&u32::MAX.to_le_bytes());
    huge[central + 24..central + 28].copy_from_slice(&u32::MAX.to_le_bytes());
    let r = decode(&ctx(), "zip", blob(huge, "zip"));
    if let Ok(a) = r {
        assert_eq!(&a.entries[0].data[..], b"hello");
    }
}

/// `levels` ZIPs deep, `fan` copies per level, a 4 MiB bomb at the bottom.
fn nested_zip(levels: usize, fan: usize) -> Vec<u8> {
    let mut cur = zip_bomb(4 * MIB);
    for _ in 0..levels {
        let names: Vec<String> = (0..fan).map(|i| format!("p{i}.zip")).collect();
        let files: Vec<(&str, &[u8])> =
            names.iter().map(|n| (n.as_str(), cur.as_slice())).collect();
        cur = zip_named(&files);
    }
    cur
}

#[test]
fn nested_archives_share_one_budget() {
    let ctx = ctx();
    let outer = blob(nested_zip(2, 16), "zip");
    // Not expanded unless asked.
    assert_eq!(extract(&ctx, outer.clone(), json!({})).unwrap().len(), 16);
    // 256 bombs of 4 MiB: the shared ratio budget stops it.
    let e = err(extract(&ctx, outer.clone(), json!({"nested": true})));
    assert_eq!(e.kind, ErrorKind::Limit, "{e:?}");
    // And the depth limit stops it before any bomb is opened.
    let shallow = limited(|l| l.max_depth = 1);
    assert_eq!(
        code(extract(&shallow, outer, json!({"nested": true}))),
        "E-LIMIT-DEPTH"
    );
}

#[test]
fn more_entries_than_the_limit() {
    let ctx = ctx();
    let many = Archive {
        entries: (0..50)
            .map(|i| file(&format!("f{i}"), b"x", 0o644, 0))
            .collect(),
    };
    let few = limited(|l| l.max_entries = 10);
    for fmt in ["zip", "tar", "tgz", "7z"] {
        let b = encode(&ctx, fmt, many.clone());
        assert_eq!(
            code(decode(&few, fmt, b.clone())),
            "E-LIMIT-ENTRIES",
            "{fmt}"
        );
        assert_eq!(
            code(run(&few, "archive.list", vec![b.into()], json!({}))),
            "E-LIMIT-ENTRIES",
            "{fmt}"
        );
    }
    // An end record claiming 65,535 entries is refused before anything is allocated.
    let mut z = zip_named(&[("a", b"1"), ("b", b"2")]);
    let eocd = z.windows(4).rposition(|w| w == b"PK\x05\x06").unwrap();
    z[eocd + 8..eocd + 12].copy_from_slice(&[0xff, 0xff, 0xff, 0xff]);
    let e = err(decode(
        &limited(|l| l.max_entries = 1000),
        "zip",
        blob(z.clone(), "zip"),
    ));
    assert_eq!(e.code, "E-LIMIT-ENTRIES");
    // With a high limit the count is still checked against the directory size.
    let e = err(decode(&ctx, "zip", blob(z, "zip")));
    assert!(e.code.starts_with("E-ARCHIVE-"), "{e:?}");
}

const EVIL: [&str; 4] = ["../../etc/passwd", "/etc/passwd", "C:\\x", "a/../../b"];

#[test]
fn unsafe_paths_are_refused_unless_skipped() {
    let ctx = ctx();
    for name in EVIL {
        let zip = blob(zip_named(&[("ok.txt", b"fine"), (name, b"pwned")]), "zip");
        let tar = blob(
            raw_tar(vec![tar_file("ok.txt", b"fine"), tar_file(name, b"pwned")]),
            "tar",
        );
        for b in [zip, tar] {
            let fmt = b.format.unwrap();
            let e = err(extract(&ctx, b.clone(), json!({})));
            assert_eq!(e.code, "E-ARCHIVE-PATH-TRAVERSAL", "{name} in {fmt:?}");
            let (c, rep) = ctx_collecting();
            let out = extract(&c, b.clone(), json!({"skip_unsafe": true})).unwrap();
            assert_eq!(out, vec![("ok.txt".to_string(), b"fine".to_vec())]);
            assert!(warnings(&rep).iter().any(|w| w.starts_with("W-ARCHIVE-")));
            let r = probe(&ctx, &b);
            assert!(
                r.flags.contains(&flags::PATH_TRAVERSAL.to_string()),
                "{name}: {:?}",
                r.flags
            );
            assert_eq!(r.details["archive"]["path_traversal_entries"], 1);
        }
    }
    // The planner refuses to carry unsafe paths into a new archive.
    let tar = blob(raw_tar(vec![tar_file("../../etc/passwd", b"x")]), "tar");
    let e = err(ctx.to_format(Value::Bytes(tar), fid("zip")));
    assert_eq!(e.code, "E-ARCHIVE-PATH-TRAVERSAL");
}

#[test]
fn symlink_then_file_through_it_is_refused() {
    let ctx = ctx();
    for target in ["../../outside", "/etc"] {
        let tar = blob(
            raw_tar(vec![
                (tar_header("link", b'2', &octal_size(0), target), vec![]),
                tar_file("link/passwd", b"pwned"),
            ]),
            "tar",
        );
        assert_eq!(
            code(extract(&ctx, tar.clone(), json!({}))),
            "E-ARCHIVE-PATH-TRAVERSAL",
            "{target}"
        );
        assert_eq!(
            code(extract(&ctx, tar.clone(), json!({"symlinks": "error"}))),
            "E-ARCHIVE-SYMLINK"
        );
        assert_eq!(
            extract(&ctx, tar.clone(), json!({"skip_unsafe": true}))
                .unwrap()
                .len(),
            0
        );
        assert!(
            probe(&ctx, &tar)
                .flags
                .contains(&flags::PATH_TRAVERSAL.to_string())
        );
    }
    // A symlink inside the tree is fine to list, but still not materialised.
    let inside = blob(
        raw_tar(vec![
            tar_file("a.txt", b"a"),
            (tar_header("l", b'2', &octal_size(0), "a.txt"), vec![]),
        ]),
        "tar",
    );
    assert_eq!(extract(&ctx, inside, json!({})).unwrap().len(), 1);
}

#[test]
fn hard_links_devices_and_fifos_are_refused() {
    let (ctx, rep) = ctx_collecting();
    for (flag, link, code_) in [
        (b'1', "a.txt", "E-ARCHIVE-HARDLINK"),
        (b'3', "", "E-ARCHIVE-SPECIAL-FILE"),
        (b'4', "", "E-ARCHIVE-SPECIAL-FILE"),
        (b'6', "", "E-ARCHIVE-SPECIAL-FILE"),
    ] {
        let tar = blob(
            raw_tar(vec![
                tar_file("a.txt", b"a"),
                (tar_header("x", flag, &octal_size(0), link), vec![]),
            ]),
            "tar",
        );
        assert_eq!(code(extract(&ctx, tar.clone(), json!({}))), code_);
        assert_eq!(
            extract(&ctx, tar.clone(), json!({"skip_unsafe": true}))
                .unwrap()
                .len(),
            1
        );
        // Decoding to the IR drops them with a warning.
        assert_eq!(decode(&ctx, "tar", tar).unwrap().entries.len(), 1);
    }
    let w = warnings(&rep);
    assert!(w.contains(&"W-ARCHIVE-HARDLINK".to_string()), "{w:?}");
    assert!(w.contains(&"W-ARCHIVE-SPECIAL-FILE".to_string()), "{w:?}");
}

#[test]
fn overlong_names_are_refused() {
    let ctx = ctx();
    let long = format!("d/{}", "n".repeat(300));
    let deep = (0..1100).map(|_| "abc").collect::<Vec<_>>().join("/");
    for name in [long, deep] {
        let tar = encode(
            &ctx,
            "tar",
            Archive {
                entries: vec![file(&name, b"x", 0o644, 0), file("ok", b"y", 0o644, 0)],
            },
        );
        assert_eq!(
            code(extract(&ctx, tar.clone(), json!({}))),
            "E-ARCHIVE-NAME-TOO-LONG"
        );
        assert_eq!(
            extract(&ctx, tar, json!({"skip_unsafe": true}))
                .unwrap()
                .len(),
            1
        );
    }
}

#[test]
fn truncated_archives_of_every_format_fail_cleanly() {
    let ctx = ctx();
    let one = Archive {
        entries: vec![file("f.bin", &pseudo_random(40_000), 0o644, 0)],
    };
    let mut cases: Vec<(String, Vec<u8>)> = Vec::new();
    for fmt in ["zip", "tar", "tgz", "tbz2", "txz", "tzst", "7z"] {
        cases.push((fmt.into(), encode(&ctx, fmt, sample()).data.to_vec()));
    }
    for fmt in ["gz", "bz2", "xz", "zstd"] {
        cases.push((fmt.into(), encode(&ctx, fmt, one.clone()).data.to_vec()));
    }
    #[cfg(feature = "rar")]
    {
        let mut b = rars::Builder::new(rars::ArchiveVersion::Rar50);
        b.add_bytes(b"f.bin".to_vec(), pseudo_random(40_000), None, None)
            .unwrap();
        let mut rar = Vec::new();
        b.write_to(&mut rar, &rars::WriterResources::default(), None)
            .unwrap();
        cases.push(("rar".into(), rar));
    }

    for (fmt, data) in cases {
        for cut in [data.len() / 2, data.len() * 9 / 10, 30, 1] {
            let b = blob(data[..cut].to_vec(), &fmt);
            let e = match decode(&ctx, &fmt, b.clone()) {
                Ok(a) => panic!("{fmt} cut at {cut} of {} decoded: {a:?}", data.len()),
                Err(e) => e,
            };
            assert!(
                [
                    "E-ARCHIVE-TRUNCATED",
                    "E-ARCHIVE-CORRUPT",
                    "E-ARCHIVE-CHECKSUM"
                ]
                .contains(&e.code.as_str()),
                "{fmt} cut at {cut}: {e:?}"
            );
            assert!(
                run(&ctx, "archive.test", vec![b.into()], json!({})).is_err(),
                "{fmt} at {cut}"
            );
        }
    }
}

#[test]
fn tar_with_negative_or_enormous_size() {
    let ctx = ctx();
    let mut negative = [0xffu8; 12];
    negative[11] = 0xfe;
    let tar = blob(
        raw_tar(vec![(tar_header("neg", b'0', &negative, ""), vec![])]),
        "tar",
    );
    assert_eq!(code(decode(&ctx, "tar", tar.clone())), "E-ARCHIVE-CORRUPT");
    assert_eq!(
        code(run(&ctx, "archive.list", vec![tar.into()], json!({}))),
        "E-ARCHIVE-CORRUPT"
    );

    let mut enormous = [0u8; 12];
    enormous[0] = 0x80;
    enormous[4..].copy_from_slice(&(1u64 << 62).to_be_bytes());
    for field in [enormous, octal_size(0o77_777_777_777)] {
        let tar = blob(
            raw_tar(vec![(
                tar_header("big", b'0', &field, ""),
                b"tiny".to_vec(),
            )]),
            "tar",
        );
        let e = err(decode(&ctx, "tar", tar));
        assert!(
            e.code == "E-ARCHIVE-TRUNCATED" || e.kind == ErrorKind::Limit,
            "{e:?}"
        );
    }
    // A bad header checksum is corruption, not an end of archive.
    let mut h = tar_header("x", b'0', &octal_size(1), "");
    h[0] = b'y';
    assert_eq!(
        code(decode(
            &ctx,
            "tar",
            blob(raw_tar(vec![(h, vec![1])]), "tar")
        )),
        "E-ARCHIVE-CORRUPT"
    );
}

#[test]
fn gz_with_a_corrupt_trailer() {
    let ctx = ctx();
    let one = Archive {
        entries: vec![file("f", &pseudo_random(10_000), 0o644, 0)],
    };
    for fmt in ["gz", "tgz"] {
        let a = if fmt == "gz" { one.clone() } else { sample() };
        let mut data = encode(&ctx, fmt, a).data.to_vec();
        let n = data.len();
        data[n - 8] ^= 0x55; // CRC-32
        assert_eq!(
            code(decode(&ctx, fmt, blob(data.clone(), fmt))),
            "E-ARCHIVE-CHECKSUM",
            "{fmt}"
        );
        data[n - 8] ^= 0x55;
        data[n - 2] ^= 0x01; // ISIZE
        assert!(decode(&ctx, fmt, blob(data, fmt)).is_err(), "{fmt}: ISIZE");
    }
}

#[test]
fn cancellation_stops_every_reader_and_writer() {
    let ctx = ctx();
    let encoded: Vec<_> = ["zip", "tar", "tgz", "7z"]
        .iter()
        .map(|f| (*f, encode(&ctx, f, sample())))
        .collect();
    let stopped = ctx.clone();
    stopped.cancel.cancel();
    for (fmt, b) in encoded {
        assert_eq!(
            code(decode(&stopped, fmt, b.clone())),
            "E-CANCELLED",
            "{fmt}"
        );
        assert_eq!(
            code(extract(&stopped, b, json!({}))),
            "E-CANCELLED",
            "{fmt}"
        );
        assert_eq!(
            code(encode_with(&stopped, fmt, sample(), json!({}))),
            "E-CANCELLED",
            "{fmt}"
        );
    }
}

#[test]
fn encrypted_and_wrong_password_errors_have_password_kind() {
    let mut pw = ctx();
    pw.password = Some("right".into());
    let enc = encode_with(&pw, "zip", sample(), json!({"encrypt": true})).unwrap();
    let mut wrong = pw.clone();
    wrong.password = Some("wrong".into());
    for (c, want) in [
        (ctx(), "E-ARCHIVE-ENCRYPTED"),
        (wrong, "E-ARCHIVE-PASSWORD-WRONG"),
    ] {
        let e = err(extract(&c, enc.clone(), json!({})));
        assert_eq!((e.code.as_str(), e.kind), (want, ErrorKind::Password));
        assert_eq!(
            code(run(&c, "archive.test", vec![enc.clone().into()], json!({}))),
            want
        );
    }
}

#[test]
fn garbage_with_archive_magic_is_corrupt_not_a_panic() {
    let ctx = ctx();
    let magics: &[(&str, &[u8])] = &[
        ("zip", b"PK\x03\x04"),
        ("7z", b"7z\xbc\xaf\x27\x1c"),
        #[cfg(feature = "rar")]
        ("rar", b"Rar!\x1a\x07\x01\x00"),
        ("gz", b"\x1f\x8b\x08\x00"),
        ("bz2", b"BZh9"),
        ("xz", b"\xfd7zXZ\x00"),
        ("zstd", b"\x28\xb5\x2f\xfd"),
    ];
    for &(fmt, magic) in magics {
        let mut data = magic.to_vec();
        data.extend_from_slice(&pseudo_random(2000));
        let e = err(decode(&ctx, fmt, blob(data, fmt)));
        assert!(
            e.code.starts_with("E-ARCHIVE-") || e.kind == ErrorKind::Limit,
            "{fmt}: {e:?}"
        );
    }
}

#[test]
fn extracting_an_archive_without_files_is_a_clear_error() {
    let ctx = ctx();
    for fmt in ["zip", "tar"] {
        // Nothing at all, and only a folder.
        for entries in [vec![], vec![dir("empty", 0o755, 1_600_000_000)]] {
            let blob = encode(
                &ctx,
                fmt,
                Archive {
                    entries,
                    ..Archive::default()
                },
            );
            let e = err(extract(&ctx, blob, json!({})));
            assert_eq!(e.code, "E-ARCHIVE-EMPTY", "{fmt}");
            assert!(e.hint.is_some());
        }
    }
    // Filters that match nothing say so.
    let blob = encode(&ctx, "zip", sample());
    let e = err(extract(&ctx, blob, json!({"include": ["*.nothing"]})));
    assert_eq!(e.code, "E-ARCHIVE-EMPTY");
    assert!(e.message.contains("filters"));
}
