//! Helpers shared by the integration tests. Every fixture is built in code.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::event::CollectReporter;
use oxi_core::format::FormatId;
use oxi_core::ir::{Archive, Entry, EntryKind};
use oxi_core::{Blob, Bytes, Ctx, Event, OxiError, Registry, Result, Value};
use std::sync::Arc;

pub const NOW: i64 = 1_700_000_000;

pub fn registry() -> Arc<Registry> {
    let mut reg = Registry::new();
    oxi_archive::register(&mut reg);
    Arc::new(reg)
}

pub fn ctx() -> Ctx {
    let mut ctx = Ctx::new(registry());
    ctx.now_epoch = NOW;
    ctx
}

/// A context whose warnings can be inspected.
pub fn ctx_collecting() -> (Ctx, Arc<CollectReporter>) {
    let reporter = Arc::new(CollectReporter::default());
    let mut ctx = ctx();
    ctx.reporter = reporter.clone();
    (ctx, reporter)
}

pub fn warnings(rep: &CollectReporter) -> Vec<String> {
    rep.take()
        .into_iter()
        .filter_map(|e| match e {
            Event::Warning { code, .. } => Some(code),
            _ => None,
        })
        .collect()
}

pub fn fid(id: &str) -> FormatId {
    FormatId::from_id(id).unwrap()
}

pub fn run(
    ctx: &Ctx,
    tool: &str,
    inputs: Vec<Value>,
    opts: serde_json::Value,
) -> Result<Vec<Value>> {
    let t = ctx
        .registry
        .get(tool)
        .unwrap_or_else(|| panic!("tool {tool} is not registered"));
    let resolved = t.options().resolve(opts.as_object().unwrap())?;
    t.run(ctx, inputs, &resolved)
}

pub fn encode_with(
    ctx: &Ctx,
    fmt: &str,
    archive: Archive,
    opts: serde_json::Value,
) -> Result<Blob> {
    let out = run(
        ctx,
        &format!("archive.encode.{fmt}"),
        vec![archive.into()],
        opts,
    )?;
    out.into_iter().next().unwrap().into_blob()
}

pub fn encode(ctx: &Ctx, fmt: &str, archive: Archive) -> Blob {
    encode_with(ctx, fmt, archive, serde_json::json!({})).unwrap()
}

pub fn decode(ctx: &Ctx, fmt: &str, blob: Blob) -> Result<Archive> {
    let out = run(
        ctx,
        &format!("archive.decode.{fmt}"),
        vec![blob.into()],
        serde_json::json!({}),
    )?;
    out.into_iter().next().unwrap().into_archive()
}

pub fn blob(data: impl Into<Bytes>, fmt: &str) -> Blob {
    Blob::new(data, fid(fmt))
}

pub fn file(path: &str, data: &[u8], mode: u32, mtime: i64) -> Entry {
    Entry {
        path: path.into(),
        kind: EntryKind::File,
        mode: Some(mode),
        mtime: Some(mtime),
        data: Bytes::copy_from_slice(data),
    }
}

pub fn dir(path: &str, mode: u32, mtime: i64) -> Entry {
    Entry {
        path: path.into(),
        kind: EntryKind::Dir,
        mode: Some(mode),
        mtime: Some(mtime),
        data: Bytes::new(),
    }
}

pub fn symlink(path: &str, target: &str, mtime: i64) -> Entry {
    Entry {
        path: path.into(),
        kind: EntryKind::Symlink(target.into()),
        mode: Some(0o777),
        mtime: Some(mtime),
        data: Bytes::new(),
    }
}

/// Files, a directory, a symlink, distinct modes and odd-second mtimes.
pub fn sample() -> Archive {
    Archive {
        entries: vec![
            dir("docs", 0o755, 1_600_000_001),
            file("docs/readme.txt", b"hello archive\n", 0o644, 1_600_000_003),
            file("bin/run.sh", b"#!/bin/sh\necho hi\n", 0o755, 1_600_000_005),
            file("empty.dat", b"", 0o600, 1_600_000_007),
            file("big.bin", &pseudo_random(300_000), 0o640, 1_600_000_009),
            symlink("docs/latest", "readme.txt", 1_600_000_011),
        ],
    }
}

/// Deterministic incompressible bytes.
pub fn pseudo_random(n: usize) -> Vec<u8> {
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    (0..n)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 24) as u8
        })
        .collect()
}

pub fn code(r: Result<impl std::fmt::Debug>) -> String {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e.code.clone(),
    }
}

pub fn err(r: Result<impl std::fmt::Debug>) -> OxiError {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e,
    }
}

/// Output names and contents of `archive.extract`.
pub fn extract(ctx: &Ctx, input: Blob, opts: serde_json::Value) -> Result<Vec<(String, Vec<u8>)>> {
    Ok(run(ctx, "archive.extract", vec![input.into()], opts)?
        .into_iter()
        .map(|v| {
            let b = v.into_blob().unwrap();
            (b.name.unwrap(), b.data.to_vec())
        })
        .collect())
}

/// A raw ustar header block with a valid checksum.
pub fn tar_header(name: &str, typeflag: u8, size_field: &[u8; 12], link: &str) -> [u8; 512] {
    let mut h = [0u8; 512];
    h[..name.len()].copy_from_slice(name.as_bytes());
    h[100..108].copy_from_slice(b"0000644\0");
    h[108..116].copy_from_slice(b"0000000\0");
    h[116..124].copy_from_slice(b"0000000\0");
    h[124..136].copy_from_slice(size_field);
    h[136..148].copy_from_slice(b"14000000000\0");
    h[156] = typeflag;
    h[157..157 + link.len()].copy_from_slice(link.as_bytes());
    h[257..263].copy_from_slice(b"ustar\0");
    h[263..265].copy_from_slice(b"00");
    h[148..156].copy_from_slice(b"        ");
    let sum: u32 = h.iter().map(|&b| u32::from(b)).sum();
    h[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    h
}

pub fn octal_size(n: u64) -> [u8; 12] {
    let mut f = [0u8; 12];
    f[..11].copy_from_slice(format!("{n:011o}").as_bytes());
    f
}

/// Stream `total` zero bytes into a deflated ZIP entry without holding them in memory.
pub fn zip_bomb(total: usize) -> Vec<u8> {
    use std::io::Write;
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let o = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(9))
        .large_file(total as u64 >= u64::from(u32::MAX));
    w.start_file("zeros.bin", o).unwrap();
    let chunk = vec![0u8; 1 << 20];
    let mut left = total;
    while left > 0 {
        let n = left.min(chunk.len());
        w.write_all(&chunk[..n]).unwrap();
        left -= n;
    }
    w.finish().unwrap().into_inner()
}
