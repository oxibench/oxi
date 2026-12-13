//! Random and mutated bytes against every decoder, tool and the prober.
//! The property is only that nothing panics and nothing runs away.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::ir::Archive;
use oxi_core::probe::Detection;
use oxi_core::{Ctx, ProbeReport};
use proptest::prelude::*;
use serde_json::json;
use std::sync::OnceLock;

const FORMATS: &[&str] = &[
    "zip",
    "tar",
    "tgz",
    "tbz2",
    "txz",
    "tzst",
    "7z",
    #[cfg(feature = "rar")]
    "rar",
    "gz",
    "bz2",
    "xz",
    "zstd",
];

fn small_ctx() -> Ctx {
    let mut c = ctx();
    c.limits.max_decompressed_bytes = 8 << 20;
    c.limits.max_entries = 1000;
    c
}

/// Valid archives of every format to mutate.
fn seeds() -> &'static Vec<(&'static str, Vec<u8>)> {
    static SEEDS: OnceLock<Vec<(&'static str, Vec<u8>)>> = OnceLock::new();
    SEEDS.get_or_init(|| {
        let c = ctx();
        let small = Archive {
            entries: vec![
                dir("d", 0o755, 0),
                file("d/a.txt", b"some text some text some text", 0o644, 1),
                file("b.bin", &pseudo_random(3000), 0o600, 2),
                symlink("l", "d/a.txt", 3),
            ],
        };
        let one = Archive {
            entries: vec![file("a.txt", &pseudo_random(2000), 0o644, 0)],
        };
        #[allow(unused_mut)]
        let mut out: Vec<(&'static str, Vec<u8>)> = FORMATS
            .iter()
            .filter(|f| **f != "rar")
            .map(|f| {
                let a = if ["gz", "bz2", "xz", "zstd"].contains(f) {
                    one.clone()
                } else {
                    small.clone()
                };
                (*f, encode(&c, f, a).data.to_vec())
            })
            .collect();
        #[cfg(feature = "rar")]
        {
            let mut b = rars::Builder::new(rars::ArchiveVersion::Rar50);
            b.add_bytes(b"a.txt".to_vec(), pseudo_random(2000), None, None)
                .unwrap();
            let mut rar = Vec::new();
            b.write_to(&mut rar, &rars::WriterResources::default(), None)
                .unwrap();
            out.push(("rar", rar));
        }
        out
    })
}

/// Feed `data` as `fmt` to every entry point; each may fail, none may panic.
fn exercise(fmt: &str, data: Vec<u8>) {
    let c = small_ctx();
    let b = blob(data, fmt);
    let _ = decode(&c, fmt, b.clone());
    let _ = run(&c, "archive.list", vec![b.clone().into()], json!({}));
    let _ = run(&c, "archive.test", vec![b.clone().into()], json!({}));
    let _ = extract(&c, b.clone(), json!({"nested": true, "skip_unsafe": true}));
    let mut unknown = b.clone();
    unknown.format = None;
    let _ = extract(&c, unknown, json!({}));
    let format = b.format.unwrap();
    let mut report = ProbeReport::new(
        Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        b.data.len() as u64,
    );
    let _ = c
        .registry
        .prober_for(format)
        .unwrap()
        .probe(&c, &b, &mut report);
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 256, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn random_bytes(fmt in prop::sample::select(FORMATS.to_vec()), data in prop::collection::vec(any::<u8>(), 0..4096)) {
        exercise(fmt, data);
    }

    #[test]
    fn random_bytes_after_a_magic(
        fmt in prop::sample::select(FORMATS.to_vec()),
        data in prop::collection::vec(any::<u8>(), 0..4096),
    ) {
        let seed = &seeds().iter().find(|(f, _)| *f == fmt).unwrap().1;
        let mut d = seed[..seed.len().min(12)].to_vec();
        d.extend_from_slice(&data);
        exercise(fmt, d);
    }

    #[test]
    fn mutated_valid_archives(
        which in 0usize..FORMATS.len(),
        flips in prop::collection::vec((any::<prop::sample::Index>(), any::<u8>()), 1..8),
        cut in any::<prop::sample::Index>(),
        truncate in any::<bool>(),
    ) {
        let (fmt, seed) = &seeds()[which];
        let mut d = seed.clone();
        for (at, byte) in flips {
            let i = at.index(d.len());
            d[i] ^= byte | 1;
        }
        if truncate {
            d.truncate(cut.index(d.len()));
        }
        exercise(fmt, d);
    }
}
