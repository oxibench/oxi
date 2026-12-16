//! Round trips, conversions, determinism and the user tools on well-formed input.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::{Archive, Data, EntryKind};
use oxi_core::probe::{Detection, flags};
use oxi_core::{Blob, ErrorKind, FormatId, Kind, ProbeReport, Value};
use serde_json::json;

const MULTI: [&str; 7] = ["zip", "tar", "tgz", "tbz2", "txz", "tzst", "7z"];
const SINGLE: [&str; 4] = ["gz", "bz2", "xz", "zstd"];

fn assert_same(a: &Archive, b: &Archive, what: &str) {
    assert_eq!(a.entries.len(), b.entries.len(), "{what}: entry count");
    for (x, y) in a.entries.iter().zip(&b.entries) {
        assert_eq!(x.path, y.path, "{what}: path");
        assert_eq!(x.kind, y.kind, "{what}: kind of {}", x.path);
        assert_eq!(x.mode, y.mode, "{what}: mode of {}", x.path);
        assert_eq!(x.mtime, y.mtime, "{what}: mtime of {}", x.path);
        assert_eq!(x.data, y.data, "{what}: data of {}", x.path);
    }
}

#[test]
fn every_multi_entry_format_round_trips() {
    let ctx = ctx();
    for fmt in MULTI {
        let blob = encode(&ctx, fmt, sample());
        assert_eq!(blob.format, Some(fid(fmt)));
        let back = decode(&ctx, fmt, blob).unwrap();
        assert_same(&sample(), &back, fmt);
    }
}

#[test]
fn every_single_file_format_round_trips_and_names_the_entry() {
    let ctx = ctx();
    for fmt in SINGLE {
        let one = Archive {
            entries: vec![file(
                "report.txt",
                &pseudo_random(70_000),
                0o644,
                1_600_000_000,
            )],
        };
        let blob = encode(&ctx, fmt, one.clone());
        let name = blob.name.clone().unwrap();
        assert!(name.starts_with("report.txt."), "{fmt}: {name}");
        let back = decode(&ctx, fmt, blob).unwrap();
        assert_eq!(back.entries.len(), 1);
        assert_eq!(back.entries[0].path, "report.txt", "{fmt}");
        assert_eq!(back.entries[0].data, one.entries[0].data, "{fmt}");
    }
}

#[test]
fn single_file_formats_refuse_several_entries() {
    let ctx = ctx();
    for fmt in SINGLE {
        let e = err(encode_with(&ctx, fmt, sample(), json!({})));
        assert_eq!(e.code, "E-ARCHIVE-SINGLE-FILE", "{fmt}");
        assert_eq!(e.kind, ErrorKind::Usage);
        let only_dir = Archive {
            entries: vec![dir("d", 0o755, 0)],
        };
        assert_eq!(
            code(encode_with(&ctx, fmt, only_dir, json!({}))),
            "E-ARCHIVE-SINGLE-FILE"
        );
    }
}

#[test]
fn single_file_without_name_uses_the_input_stem() {
    let ctx = ctx();
    let one = Archive {
        entries: vec![file("x", b"data", 0o644, 0)],
    };
    let mut blob = encode(&ctx, "xz", one);
    blob.name = Some("notes.md.xz".into());
    let back = decode(&ctx, "xz", blob).unwrap();
    assert_eq!(back.entries[0].path, "notes.md");
}

#[test]
fn conversions_between_every_pair_keep_modes_times_dirs_and_symlinks() {
    let ctx = ctx();
    for from in MULTI {
        let src = encode(&ctx, from, sample());
        for to in MULTI {
            if from == to {
                continue;
            }
            let converted = ctx.to_format(Value::Bytes(src.clone()), fid(to)).unwrap();
            assert_eq!(converted.format, Some(fid(to)));
            let back = decode(&ctx, to, converted).unwrap();
            assert_same(&sample(), &back, &format!("{from} -> {to}"));
        }
    }
}

#[test]
fn deterministic_output_is_byte_identical() {
    let mut ctx = ctx();
    ctx.deterministic = true;
    ctx.now_epoch = 0;
    let inputs = |order: &[usize]| -> Vec<Value> {
        let files = [("b.txt", "bee"), ("a.txt", "ay"), ("dir/c.txt", "sea")];
        order
            .iter()
            .map(|&i| {
                Blob::unknown(files[i].1.as_bytes().to_vec())
                    .named(files[i].0)
                    .into()
            })
            .collect()
    };
    for fmt in MULTI {
        let one = run(
            &ctx,
            "archive.create",
            inputs(&[0, 1, 2]),
            json!({"format": fmt}),
        )
        .unwrap();
        let two = run(
            &ctx,
            "archive.create",
            inputs(&[2, 0, 1]),
            json!({"format": fmt}),
        )
        .unwrap();
        let (one, two) = (one[0].as_blob().unwrap(), two[0].as_blob().unwrap());
        assert_eq!(one.data, two.data, "{fmt} is not deterministic");
        let back = decode(&ctx, fmt, one.clone()).unwrap();
        let names: Vec<_> = back.entries.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(names, ["a.txt", "b.txt", "dir/c.txt"], "{fmt}: sorted");
        assert!(
            back.entries
                .iter()
                .all(|e| e.mtime == Some(0) && e.mode == Some(0o644))
        );
    }
    for fmt in SINGLE {
        let a = run(&ctx, "archive.create", inputs(&[0]), json!({"format": fmt})).unwrap();
        let b = run(&ctx, "archive.create", inputs(&[0]), json!({"format": fmt})).unwrap();
        assert_eq!(
            a[0].as_blob().unwrap().data,
            b[0].as_blob().unwrap().data,
            "{fmt}"
        );
    }
    // Encoders too.
    for fmt in MULTI {
        assert_eq!(
            encode(&ctx, fmt, sample()).data,
            encode(&ctx, fmt, sample()).data,
            "{fmt}"
        );
    }
}

#[test]
fn create_uses_blob_names_and_format_option_and_level() {
    let ctx = ctx();
    let inputs: Vec<Value> = vec![
        Blob::unknown(b"one".to_vec()).named("one.txt").into(),
        Blob::unknown(vec![b'z'; 50_000])
            .named("sub/two.txt")
            .into(),
    ];
    let stored = run(&ctx, "archive.create", inputs.clone(), json!({"level": 0})).unwrap();
    let best = run(&ctx, "archive.create", inputs.clone(), json!({"level": 9})).unwrap();
    let (stored, best) = (stored[0].as_blob().unwrap(), best[0].as_blob().unwrap());
    assert_eq!(stored.format, Some(fid("zip")));
    assert!(best.data.len() < stored.data.len());
    let back = decode(&ctx, "zip", best.clone()).unwrap();
    assert_eq!(back.entries[1].path, "sub/two.txt");
    assert_eq!(back.entries[0].mtime, Some(NOW));

    let tgz = run(
        &ctx,
        "archive.create",
        inputs.clone(),
        json!({"format": "tgz"}),
    )
    .unwrap();
    assert_eq!(tgz[0].as_blob().unwrap().format, Some(fid("tgz")));
    // Outputs carry the long extensions; several files are `archive.*`.
    for (format, name) in [
        ("tgz", "archive.tar.gz"),
        ("tbz2", "archive.tar.bz2"),
        ("txz", "archive.tar.xz"),
        ("tzst", "archive.tar.zst"),
        ("tar", "archive.tar"),
        ("zip", "archive.zip"),
        ("7z", "archive.7z"),
    ] {
        let out = run(
            &ctx,
            "archive.create",
            inputs.clone(),
            json!({"format": format}),
        )
        .unwrap();
        let blob = out[0].as_blob().unwrap();
        assert_eq!(blob.name.as_deref(), Some(name), "{format}");
        // The name maps back to the same format, so pipelines keep it.
        assert_eq!(FormatId::from_file_name(name), blob.format, "{format}");
    }
    // Every alias still reads, whatever the file is called.
    for (format, names) in [
        ("tgz", ["x.tgz", "x.tar.gz", "x.TAR.GZ"]),
        ("tbz2", ["x.tbz2", "x.tbz", "x.tar.bz2"]),
        ("txz", ["x.txz", "x.tar.xz", "X.Tar.Xz"]),
        ("tzst", ["x.tzst", "x.tar.zst", "x.TZST"]),
    ] {
        let out = run(
            &ctx,
            "archive.create",
            inputs.clone(),
            json!({"format": format}),
        )
        .unwrap();
        let data = out[0].as_blob().unwrap().data.clone();
        for name in names {
            let blob = Blob::unknown(data.clone()).named(name);
            let files = run(&ctx, "archive.extract", vec![blob.into()], json!({})).unwrap();
            assert_eq!(files.len(), 2, "{name}");
        }
    }
    // One file is named after it.
    let one = run(
        &ctx,
        "archive.create",
        inputs[..1].to_vec(),
        json!({"format": "tzst"}),
    )
    .unwrap();
    assert_eq!(
        one[0].as_blob().unwrap().name.as_deref(),
        Some("one.tar.zst")
    );

    let bad: Vec<Value> = vec![Blob::unknown(b"x".to_vec()).named("../evil").into()];
    assert_eq!(
        code(run(&ctx, "archive.create", bad, json!({}))),
        "E-ARCHIVE-PATH-TRAVERSAL"
    );
    let bad_opt = run(&ctx, "archive.create", vec![], json!({"format": "rar"}));
    assert_eq!(code(bad_opt), "E-OPT-CHOICE");
}

#[test]
fn zip64_records_round_trip() {
    let ctx = ctx();
    let blob = encode_with(&ctx, "zip", sample(), json!({"zip64": true})).unwrap();
    assert!(
        blob.data
            .windows(4)
            .any(|w| w == [0x01, 0x00, 0x10, 0x00] || w == [0x01, 0x00, 0x08, 0x00])
    );
    assert_same(&sample(), &decode(&ctx, "zip", blob).unwrap(), "zip64");
}

#[test]
fn aes_zip_needs_the_right_password() {
    let mut ctx = ctx();
    ctx.password = Some("correct horse".into());
    let blob = encode_with(&ctx, "zip", sample(), json!({"encrypt": true})).unwrap();
    assert_same(
        &sample(),
        &decode(&ctx, "zip", blob.clone()).unwrap(),
        "aes",
    );

    let mut none = ctx.clone();
    none.password = None;
    let e = err(decode(&none, "zip", blob.clone()));
    assert_eq!(
        (e.code.as_str(), e.kind),
        ("E-ARCHIVE-ENCRYPTED", ErrorKind::Password)
    );

    let mut wrong = ctx.clone();
    wrong.password = Some("battery staple".into());
    let e = err(decode(&wrong, "zip", blob.clone()));
    assert_eq!(
        (e.code.as_str(), e.kind),
        ("E-ARCHIVE-PASSWORD-WRONG", ErrorKind::Password)
    );

    // list reads the directory only and reports the flag without a password.
    let listed = run(&none, "archive.list", vec![blob.into()], json!({})).unwrap();
    let text = format!("{:?}", listed[0].as_data().unwrap());
    assert!(text.contains("(\"encrypted\", Bool(true))"), "{text}");
}

#[test]
fn protect_and_unlock() {
    let mut ctx = ctx();
    let plain = encode(&ctx, "zip", sample());
    assert_eq!(
        code(run(
            &ctx,
            "archive.protect",
            vec![plain.clone().into()],
            json!({})
        )),
        "E-ARCHIVE-PASSWORD-REQUIRED"
    );
    ctx.password = Some("pw".into());
    let locked = run(&ctx, "archive.protect", vec![plain.into()], json!({})).unwrap();
    let locked = locked[0].as_blob().unwrap().clone();
    let mut none = ctx.clone();
    none.password = None;
    assert_eq!(
        code(decode(&none, "zip", locked.clone())),
        "E-ARCHIVE-ENCRYPTED"
    );
    assert_eq!(
        code(run(
            &none,
            "archive.unlock",
            vec![locked.clone().into()],
            json!({})
        )),
        "E-ARCHIVE-ENCRYPTED"
    );
    let unlocked = run(&ctx, "archive.unlock", vec![locked.into()], json!({})).unwrap();
    let unlocked = unlocked[0].as_blob().unwrap().clone();
    assert_same(
        &sample(),
        &decode(&none, "zip", unlocked).unwrap(),
        "unlock",
    );
}

fn field<'a>(d: &'a Data, key: &str) -> &'a Data {
    match d {
        Data::Object(fields) => &fields.iter().find(|(k, _)| k == key).unwrap().1,
        _ => panic!("not an object"),
    }
}

#[test]
fn list_reports_every_field() {
    let ctx = ctx();
    for fmt in MULTI {
        let out = run(
            &ctx,
            "archive.list",
            vec![encode(&ctx, fmt, sample()).into()],
            json!({}),
        )
        .unwrap();
        let d = out[0].as_data().unwrap();
        assert_eq!(field(d, "count"), &Data::Int(6), "{fmt}");
        let Data::Array(entries) = field(d, "entries") else {
            panic!()
        };
        let big = entries
            .iter()
            .find(|e| field(e, "path") == &Data::String("big.bin".into()))
            .unwrap();
        assert_eq!(field(big, "size"), &Data::Int(300_000), "{fmt}");
        assert_eq!(field(big, "mode"), &Data::Int(0o640), "{fmt}");
        assert_eq!(field(big, "mtime"), &Data::Int(1_600_000_009), "{fmt}");
        assert_eq!(field(big, "kind"), &Data::String("file".into()));
        assert_eq!(field(big, "encrypted"), &Data::Bool(false));
        let link = entries
            .iter()
            .find(|e| field(e, "kind") == &Data::String("symlink".into()));
        assert!(link.is_some(), "{fmt}: symlink listed");
    }
    // A single-file stream is listed with its real size.
    let gz = encode(
        &ctx,
        "gz",
        Archive {
            entries: vec![file("a", &[7; 1000], 0o644, 0)],
        },
    );
    let out = run(&ctx, "archive.list", vec![gz.into()], json!({})).unwrap();
    assert_eq!(
        field(out[0].as_data().unwrap(), "total_size"),
        &Data::Int(1000)
    );
}

#[test]
fn test_tool_passes_good_archives_and_names_the_bad_entry() {
    let ctx = ctx();
    for fmt in MULTI.iter().chain(SINGLE.iter()) {
        let archive = if SINGLE.contains(fmt) {
            Archive {
                entries: vec![file("f", &pseudo_random(5000), 0o644, 0)],
            }
        } else {
            sample()
        };
        let out = run(
            &ctx,
            "archive.test",
            vec![encode(&ctx, fmt, archive).into()],
            json!({}),
        )
        .unwrap();
        assert_eq!(
            field(out[0].as_data().unwrap(), "ok"),
            &Data::Bool(true),
            "{fmt}"
        );
    }
    // Flip a byte of stored (uncompressed) data in a ZIP: the CRC must catch it.
    let stored = encode_with(&ctx, "zip", sample(), json!({"level": 0})).unwrap();
    let mut data = stored.data.to_vec();
    let at = data.windows(5).position(|w| w == b"hello").unwrap();
    data[at] ^= 0x20;
    let e = err(run(
        &ctx,
        "archive.test",
        vec![blob(data, "zip").into()],
        json!({}),
    ));
    assert_eq!(e.code, "E-ARCHIVE-CHECKSUM");
    assert!(e.message.contains("docs/readme.txt"), "{}", e.message);
}

#[test]
fn extract_filters_strip_and_skips_symlinks() {
    let (ctx, rep) = ctx_collecting();
    let zip = encode(&ctx, "zip", sample());
    let all = extract(&ctx, zip.clone(), json!({})).unwrap();
    let names: Vec<_> = all.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(
        names,
        ["docs/readme.txt", "bin/run.sh", "empty.dat", "big.bin"]
    );
    assert!(warnings(&rep).contains(&"W-ARCHIVE-SYMLINK-SKIPPED".to_string()));

    let only = extract(&ctx, zip.clone(), json!({"include": ["*.txt", "bin/**"]})).unwrap();
    assert_eq!(
        only.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(),
        ["docs/readme.txt", "bin/run.sh"]
    );
    let without = extract(&ctx, zip.clone(), json!({"exclude": "*.bin;*.dat"})).unwrap();
    assert_eq!(without.len(), 2);
    let stripped = extract(&ctx, zip.clone(), json!({"strip_components": 1})).unwrap();
    assert_eq!(
        stripped.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(),
        ["readme.txt", "run.sh"]
    );
    assert_eq!(stripped[0].1, b"hello archive\n");

    let e = err(extract(&ctx, zip, json!({"symlinks": "error"})));
    assert_eq!(e.code, "E-ARCHIVE-SYMLINK");

    // Every format extracts the same files.
    for fmt in MULTI {
        let out = extract(&ctx, encode(&ctx, fmt, sample()), json!({})).unwrap();
        assert_eq!(out.len(), 4, "{fmt}");
    }
    // A blob of unknown format is sniffed; a .gz holding a TAR is read as a TAR.
    let mut tgz = encode(&ctx, "tgz", sample());
    tgz.format = Some(fid("gz"));
    assert_eq!(extract(&ctx, tgz, json!({})).unwrap().len(), 4);
    let mut unknown = encode(&ctx, "7z", sample());
    unknown.format = None;
    assert_eq!(extract(&ctx, unknown, json!({})).unwrap().len(), 4);
    assert_eq!(
        code(extract(
            &ctx,
            blob(b"plain text".to_vec(), "txt"),
            json!({})
        )),
        "E-ARCHIVE-FORMAT"
    );
}

#[test]
fn extract_duplicate_and_case_policy() {
    let (ctx, rep) = ctx_collecting();
    let tar = encode(
        &ctx,
        "tar",
        Archive {
            entries: vec![
                file("a.txt", b"first", 0o644, 0),
                file("a.txt", b"second", 0o644, 0),
                file("A.TXT", b"upper", 0o644, 0),
                file("A.TXT", b"upper2", 0o644, 0),
            ],
        },
    );
    let out = extract(&ctx, tar.clone(), json!({})).unwrap();
    assert_eq!(
        out,
        vec![
            ("a.txt".to_string(), b"second".to_vec()),
            ("A~2.TXT".to_string(), b"upper2".to_vec())
        ]
    );
    let w = warnings(&rep);
    assert!(w.contains(&"W-ARCHIVE-DUPLICATE".to_string()));
    assert!(w.contains(&"W-ARCHIVE-CASE-COLLISION".to_string()));
    assert_eq!(
        code(extract(&ctx, tar, json!({"on_collision": "error"}))),
        "E-ARCHIVE-CASE-COLLISION"
    );

    // ZIP cannot hold duplicate names: the writer keeps the last one.
    let zip = encode(
        &ctx,
        "zip",
        Archive {
            entries: vec![file("d.txt", b"1", 0o644, 0), file("d.txt", b"2", 0o644, 0)],
        },
    );
    let back = decode(&ctx, "zip", zip).unwrap();
    assert_eq!(back.entries.len(), 1);
    assert_eq!(&back.entries[0].data[..], b"2");

    // A file that is also a directory of another entry.
    let clash = encode(
        &ctx,
        "tar",
        Archive {
            entries: vec![file("x", b"1", 0o644, 0), file("x/y", b"2", 0o644, 0)],
        },
    );
    assert_eq!(
        code(extract(&ctx, clash.clone(), json!({}))),
        "E-ARCHIVE-PATH-CONFLICT"
    );
    assert_eq!(
        extract(&ctx, clash, json!({"skip_unsafe": true}))
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn extract_nested_archives_on_request() {
    let ctx = ctx();
    let inner = encode(
        &ctx,
        "tgz",
        Archive {
            entries: vec![file("in.txt", b"inside", 0o644, 0)],
        },
    );
    let gz = encode(
        &ctx,
        "gz",
        Archive {
            entries: vec![file("log.txt", b"log line", 0o644, 0)],
        },
    );
    let outer = encode(
        &ctx,
        "zip",
        Archive {
            entries: vec![
                file("pkg/inner.tar.gz", &inner.data, 0o644, 0),
                file("log.txt.gz", &gz.data, 0o644, 0),
                file("fake.gz", &[0x1f, 0x8b, 0, 1, 2, 3], 0o644, 0),
            ],
        },
    );
    let flat = extract(&ctx, outer.clone(), json!({})).unwrap();
    assert_eq!(flat.len(), 3);
    let deep = extract(&ctx, outer, json!({"nested": true})).unwrap();
    let names: Vec<_> = deep.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names, ["pkg/inner/in.txt", "log.txt", "fake.gz"]);
    assert_eq!(deep[0].1, b"inside");
}

#[cfg(feature = "rar")]
fn rar_bytes(b: &rars::Builder) -> Vec<u8> {
    let mut out = Vec::new();
    b.write_to(&mut out, &rars::WriterResources::default(), None)
        .unwrap();
    out
}

#[cfg(feature = "rar")]
#[test]
fn rar_archives_are_extracted() {
    let ctx = ctx();
    let mut b = rars::Builder::new(rars::ArchiveVersion::Rar50);
    b.add_bytes(
        b"hello.txt".to_vec(),
        b"hello rar".to_vec(),
        rars::Timestamp::new(1_600_000_000, 0),
        Some(0o640),
    )
    .unwrap();
    b.add_bytes(b"sub/data.bin".to_vec(), pseudo_random(20_000), None, None)
        .unwrap();
    let rar = rar_bytes(&b);
    let back = decode(&ctx, "rar", blob(rar.clone(), "rar")).unwrap();
    assert_eq!(back.entries.len(), 2);
    assert_eq!(back.entries[0].path, "hello.txt");
    assert_eq!(&back.entries[0].data[..], b"hello rar");
    assert_eq!(back.entries[0].mode, Some(0o640));
    assert_eq!(back.entries[0].mtime, Some(1_600_000_000));
    assert_eq!(back.entries[1].data.to_vec(), pseudo_random(20_000));
    // RAR converts to other formats through the planner.
    let zip = ctx
        .to_format(Value::Bytes(blob(rar.clone(), "rar")), fid("zip"))
        .unwrap();
    assert_eq!(decode(&ctx, "zip", zip).unwrap().entries.len(), 2);
    let out = run(
        &ctx,
        "archive.test",
        vec![blob(rar, "rar").into()],
        json!({}),
    )
    .unwrap();
    assert_eq!(field(out[0].as_data().unwrap(), "ok"), &Data::Bool(true));
}

#[cfg(feature = "rar")]
#[test]
fn encrypted_rar_needs_the_right_password() {
    let mut ctx = ctx();
    let mut b = rars::Builder::new(rars::ArchiveVersion::Rar50).password(Some(b"secret".to_vec()));
    b.add_bytes(b"s.txt".to_vec(), b"classified".to_vec(), None, None)
        .unwrap();
    let rar = blob(rar_bytes(&b), "rar");
    assert_eq!(
        code(decode(&ctx, "rar", rar.clone())),
        "E-ARCHIVE-ENCRYPTED"
    );
    ctx.password = Some("nope".into());
    assert_eq!(
        code(decode(&ctx, "rar", rar.clone())),
        "E-ARCHIVE-PASSWORD-WRONG"
    );
    ctx.password = Some("secret".into());
    assert_eq!(
        &decode(&ctx, "rar", rar).unwrap().entries[0].data[..],
        b"classified"
    );
}

fn probe(ctx: &oxi_core::Ctx, b: &Blob) -> ProbeReport {
    let format = b.format.unwrap();
    let mut report = ProbeReport::new(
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
        .probe(ctx, b, &mut report)
        .unwrap();
    report
}

#[test]
fn probe_reports_counts_and_flags() {
    let ctx = ctx();
    for fmt in MULTI {
        let r = probe(&ctx, &encode(&ctx, fmt, sample()));
        let a = &r.details["archive"];
        assert_eq!(a["entries"], 6, "{fmt}");
        assert_eq!(a["files"], 4, "{fmt}");
        assert_eq!(a["symlinks"], 1, "{fmt}");
        assert_eq!(a["total_uncompressed_size"], 300_000 + 14 + 18, "{fmt}");
        assert_eq!(a["path_traversal_entries"], 0, "{fmt}");
        assert!(r.flags.is_empty(), "{fmt}: {:?}", r.flags);
    }
    let mut pw = ctx.clone();
    pw.password = Some("p".into());
    let enc = encode_with(&pw, "zip", sample(), json!({"encrypt": true})).unwrap();
    let r = probe(&ctx, &enc);
    assert!(r.flags.contains(&flags::ENCRYPTED.to_string()));
    // Four files and the symlink, whose target is stored as encrypted data.
    assert_eq!(r.details["archive"]["encrypted_entries"], 5);

    let gz = encode(
        &ctx,
        "gz",
        Archive {
            entries: vec![file("a", &[1; 5000], 0o644, 0)],
        },
    );
    assert_eq!(
        probe(&ctx, &gz).details["archive"]["total_uncompressed_size"],
        5000
    );
}

#[test]
fn planner_routes_archives_through_the_ir() {
    let ctx = ctx();
    let route = oxi_core::planner::plan(
        &ctx.registry,
        Kind::Format(fid("zip")),
        Kind::Format(fid("tgz")),
    )
    .unwrap();
    assert_eq!(route.steps, ["archive.decode.zip", "archive.encode.tgz"]);
    assert!(!route.lossy);
    if cfg!(feature = "rar") {
        assert!(ctx.registry.get("archive.decode.rar").is_some());
    } else {
        assert!(ctx.registry.get("archive.decode.rar").is_none());
    }
    assert!(ctx.registry.get("archive.encode.rar").is_none());
    let _ = EntryKind::File;
}

#[test]
fn create_keeps_modes_supplied_with_the_inputs() {
    let mut ctx = ctx();
    ctx.input_modes = vec![Some(0o755), Some(0o640)];
    let inputs = vec![
        Blob::unknown(b"#!/bin/sh\n".to_vec())
            .named("run.sh")
            .into(),
        Blob::unknown(b"note\n".to_vec()).named("note.txt").into(),
    ];
    let made = run(&ctx, "archive.create", inputs, json!({"format": "tar"})).unwrap();
    let back = decode(
        &ctx,
        "tar",
        made.into_iter().next().unwrap().into_blob().unwrap(),
    )
    .unwrap();
    let mode = |path: &str| {
        back.entries
            .iter()
            .find(|e| e.path == path)
            .and_then(|e| e.mode)
    };
    assert_eq!(mode("run.sh"), Some(0o755));
    assert_eq!(mode("note.txt"), Some(0o640));
}

#[test]
fn strip_zeroes_mtimes() {
    let ctx = ctx();
    assert!(ctx.registry.get("archive.strip").is_some());
    let made = encode(&ctx, "zip", sample());
    assert!(made_has_mtime(&ctx, &made));
    let stripped = run(&ctx, "archive.strip", vec![made.into()], json!({})).unwrap();
    let back = decode(
        &ctx,
        "zip",
        stripped.into_iter().next().unwrap().into_blob().unwrap(),
    )
    .unwrap();
    assert!(
        back.entries.iter().all(|e| e.mtime == Some(0)),
        "{:?}",
        back.entries.iter().map(|e| e.mtime).collect::<Vec<_>>()
    );
}

fn made_has_mtime(ctx: &oxi_core::Ctx, blob: &Blob) -> bool {
    decode(ctx, "zip", blob.clone())
        .unwrap()
        .entries
        .iter()
        .any(|e| e.mtime.is_some_and(|t| t != 0))
}
