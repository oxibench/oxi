//! `crypto.hash`: digests of any file.

use oxi_core::ir::Data;
use oxi_core::{Ctx, Kind, OptionSchema, Options, OxiError, Result, Role, Signature, Tool, Value};
use oxi_core::{IrKind, ToolOptions};
use serde_json::json;
use sha1::Digest as _;

/// Bytes hashed between cancellation checks (64 KiB).
pub(crate) const CHUNK: usize = 1 << 16;

/// Bytes hashed between progress events (1 MiB) to avoid flooding callbacks.
const PROGRESS_STEP: u64 = 1 << 20;

/// A supported digest algorithm.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Algorithm {
    Blake3,
    Sha256,
    Sha384,
    Sha512,
    Sha1,
    Md5,
}

impl Algorithm {
    pub(crate) const ALL: [Algorithm; 6] = [
        Algorithm::Blake3,
        Algorithm::Sha256,
        Algorithm::Sha384,
        Algorithm::Sha512,
        Algorithm::Sha1,
        Algorithm::Md5,
    ];

    /// Option value and output key.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Algorithm::Blake3 => "blake3",
            Algorithm::Sha256 => "sha256",
            Algorithm::Sha384 => "sha384",
            Algorithm::Sha512 => "sha512",
            Algorithm::Sha1 => "sha1",
            Algorithm::Md5 => "md5",
        }
    }

    /// Parse a name as written in options or BSD checksum lines (`SHA256`, `sha-256`).
    pub(crate) fn parse(s: &str) -> Option<Algorithm> {
        let norm: String = s
            .chars()
            .filter(|c| *c != '-' && *c != '_')
            .collect::<String>()
            .to_ascii_lowercase();
        let norm = norm.strip_prefix("sha2").filter(|r| r.len() == 3).map_or(
            norm.clone(),
            |rest| format!("sha{rest}"), // SHA2-256 style
        );
        Algorithm::ALL.into_iter().find(|a| a.name() == norm)
    }

    /// Digest length in bytes.
    pub(crate) fn len(self) -> usize {
        match self {
            Algorithm::Blake3 | Algorithm::Sha256 => 32,
            Algorithm::Sha384 => 48,
            Algorithm::Sha512 => 64,
            Algorithm::Sha1 => 20,
            Algorithm::Md5 => 16,
        }
    }

    /// Whether the algorithm is broken for security purposes.
    pub(crate) fn insecure(self) -> bool {
        matches!(self, Algorithm::Sha1 | Algorithm::Md5)
    }
}

enum Hasher {
    Blake3(Box<blake3::Hasher>),
    Sha256(sha2::Sha256),
    Sha384(sha2::Sha384),
    Sha512(sha2::Sha512),
    Sha1(sha1::Sha1),
    Md5(md5::Md5),
}

impl Hasher {
    fn new(a: Algorithm) -> Self {
        match a {
            Algorithm::Blake3 => Hasher::Blake3(Box::new(blake3::Hasher::new())),
            Algorithm::Sha256 => Hasher::Sha256(sha2::Sha256::new()),
            Algorithm::Sha384 => Hasher::Sha384(sha2::Sha384::new()),
            Algorithm::Sha512 => Hasher::Sha512(sha2::Sha512::new()),
            Algorithm::Sha1 => Hasher::Sha1(sha1::Sha1::new()),
            Algorithm::Md5 => Hasher::Md5(md5::Md5::new()),
        }
    }
    fn update(&mut self, data: &[u8]) {
        match self {
            Hasher::Blake3(h) => {
                h.update(data);
            }
            Hasher::Sha256(h) => h.update(data),
            Hasher::Sha384(h) => h.update(data),
            Hasher::Sha512(h) => h.update(data),
            Hasher::Sha1(h) => h.update(data),
            Hasher::Md5(h) => h.update(data),
        }
    }
    fn finish(self) -> String {
        match self {
            Hasher::Blake3(h) => h.finalize().to_hex().to_string(),
            Hasher::Sha256(h) => hex(&h.finalize()),
            Hasher::Sha384(h) => hex(&h.finalize()),
            Hasher::Sha512(h) => hex(&h.finalize()),
            Hasher::Sha1(h) => hex(&h.finalize()),
            Hasher::Md5(h) => hex(&h.finalize()),
        }
    }
}

/// Lowercase hex.
pub(crate) fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(char::from(DIGITS[usize::from(b >> 4)]));
        s.push(char::from(DIGITS[usize::from(b & 0x0f)]));
    }
    s
}

/// Hash `data` with every algorithm in `algs` in one pass, checking for
/// cancellation every 64 KiB and reporting progress once per MiB (and at EOF).
pub(crate) fn digest_all(ctx: &Ctx, data: &[u8], algs: &[Algorithm]) -> Result<Vec<String>> {
    ctx.check_cancelled()?;
    let mut hashers: Vec<Hasher> = algs.iter().map(|a| Hasher::new(*a)).collect();
    let total = data.len() as u64;
    let mut done = 0u64;
    let mut last_reported = 0u64;
    for chunk in data.chunks(CHUNK) {
        ctx.check_cancelled()?;
        for h in &mut hashers {
            h.update(chunk);
        }
        done += chunk.len() as u64;
        if done == total || done.saturating_sub(last_reported) >= PROGRESS_STEP {
            ctx.progress(done, total, "byte");
            last_reported = done;
        }
    }
    Ok(hashers.into_iter().map(Hasher::finish).collect())
}

/// Hash with one algorithm.
pub(crate) fn digest(ctx: &Ctx, data: &[u8], alg: Algorithm) -> Result<String> {
    digest_all(ctx, data, &[alg])?
        .pop()
        .ok_or_else(|| OxiError::internal("no digest produced"))
}

#[derive(ToolOptions, Debug)]
struct HashOpts {
    /// Algorithms to compute; sha1 and md5 are for checksum compatibility only and are not secure
    #[opt(
        default = "blake3",
        alias = "a",
        positional,
        choices = ["blake3", "sha256", "sha384", "sha512", "sha1", "md5", "all"]
    )]
    algorithm: Vec<String>,
}

/// `crypto.hash`.
pub struct Hash;

impl Tool for Hash {
    fn id(&self) -> &'static str {
        "crypto.hash"
    }
    fn summary(&self) -> &'static str {
        "Hash a file with BLAKE3, SHA-256, SHA-384, SHA-512 (or SHA-1 / MD5, not secure)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn options(&self) -> &'static OptionSchema {
        HashOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = HashOpts::from_options(opts)?;
        let mut algs: Vec<Algorithm> = Vec::new();
        for name in &o.algorithm {
            let list: Vec<Algorithm> = if name == "all" {
                Algorithm::ALL.to_vec()
            } else {
                vec![Algorithm::parse(name).ok_or_else(|| {
                    OxiError::usage(
                        "E-CRYPTO-ALGORITHM",
                        format!("unknown hash algorithm `{name}`"),
                    )
                })?]
            };
            for a in list {
                if !algs.contains(&a) {
                    algs.push(a);
                }
            }
        }
        if algs.is_empty() {
            algs.push(Algorithm::Blake3);
        }
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            let digests = digest_all(ctx, &blob.data, &algs)?;
            let mut map = serde_json::Map::new();
            for (a, d) in algs.iter().zip(digests) {
                map.insert(a.name().to_string(), json!(d));
            }
            let insecure: Vec<&str> = algs
                .iter()
                .filter(|a| a.insecure())
                .map(|a| a.name())
                .collect();
            let mut report = json!({
                "size": blob.data.len(),
                "digests": map,
            });
            if let Some(name) = &blob.name {
                report["file"] = json!(name);
            }
            if !insecure.is_empty() {
                report["not_secure"] = json!(insecure);
                report["note"] = json!(
                    "MD5 and SHA-1 are broken for security use; they are offered only to compare with existing checksums"
                );
            }
            out.push(Value::from(Data::from(report)));
        }
        Ok(out)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::{Blob, Registry};
    use std::sync::Arc;

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    fn run(data: &[u8], algs: &str) -> serde_json::Value {
        let ctx = ctx();
        let opts = Hash
            .options()
            .resolve(json!({ "algorithm": algs }).as_object().unwrap())
            .unwrap();
        let out = Hash
            .run(&ctx, vec![Blob::unknown(data.to_vec()).into()], &opts)
            .unwrap();
        serde_json::Value::from(out[0].as_data().unwrap().clone())
    }

    // Known-answer vectors: FIPS 180, RFC 1321 and the BLAKE3 reference.
    const EMPTY: [(&str, &str); 6] = [
        (
            "blake3",
            "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
        ),
        (
            "sha256",
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        ),
        (
            "sha384",
            "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b",
        ),
        (
            "sha512",
            "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e",
        ),
        ("sha1", "da39a3ee5e6b4b0d3255bfef95601890afd80709"),
        ("md5", "d41d8cd98f00b204e9800998ecf8427e"),
    ];
    const ABC: [(&str, &str); 6] = [
        (
            "blake3",
            "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85",
        ),
        (
            "sha256",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        ),
        (
            "sha384",
            "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
        ),
        (
            "sha512",
            "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
        ),
        ("sha1", "a9993e364706816aba3e25717850c26c9cd0d89d"),
        ("md5", "900150983cd24fb0d6963f7d28e17f72"),
    ];

    #[test]
    fn known_answers_empty_and_abc() {
        for (input, table) in [(&b""[..], EMPTY), (&b"abc"[..], ABC)] {
            let r = run(input, "all");
            for (alg, want) in table {
                assert_eq!(r["digests"][alg], want, "{alg} of {input:?}");
            }
            assert_eq!(r["not_secure"], json!(["sha1", "md5"]));
        }
    }

    #[test]
    fn list_option_and_default() {
        let r = run(b"abc", "sha256;md5");
        assert_eq!(r["digests"].as_object().unwrap().len(), 2);
        let ctx = ctx();
        let opts = Hash.options().resolve(&serde_json::Map::new()).unwrap();
        let out = Hash
            .run(&ctx, vec![Blob::unknown(&b"abc"[..]).into()], &opts)
            .unwrap();
        let r = serde_json::Value::from(out[0].as_data().unwrap().clone());
        assert_eq!(r["digests"]["blake3"], ABC[0].1);
        assert!(r.get("not_secure").is_none());
    }

    #[test]
    fn multi_chunk_matches_one_shot() {
        let data: Vec<u8> = (0..(CHUNK * 2 + 17)).map(|i| (i % 251) as u8).collect();
        let r = run(&data, "blake3");
        assert_eq!(
            r["digests"]["blake3"],
            blake3::hash(&data).to_hex().as_str()
        );
    }

    #[test]
    fn rejects_unknown_algorithm_and_cancellation() {
        let err = Hash
            .options()
            .resolve(json!({ "algorithm": "crc32" }).as_object().unwrap())
            .unwrap_err();
        assert_eq!(err.code, "E-OPT-CHOICE");
        let ctx = ctx();
        ctx.cancel.cancel();
        let opts = Hash.options().resolve(&serde_json::Map::new()).unwrap();
        let err = Hash
            .run(&ctx, vec![Blob::unknown(&b"abc"[..]).into()], &opts)
            .unwrap_err();
        assert_eq!(err.code, "E-CANCELLED");
    }

    #[test]
    fn parses_names() {
        assert_eq!(Algorithm::parse("SHA256"), Some(Algorithm::Sha256));
        assert_eq!(Algorithm::parse("sha-512"), Some(Algorithm::Sha512));
        assert_eq!(Algorithm::parse("SHA2-384"), Some(Algorithm::Sha384));
        assert_eq!(Algorithm::parse("BLAKE3"), Some(Algorithm::Blake3));
        assert_eq!(Algorithm::parse("crc"), None);
    }

    #[test]
    fn pre_cancelled_hash_returns_cancelled() {
        let c = ctx();
        c.cancel.cancel();
        let opts = Hash.options().resolve(&serde_json::Map::new()).unwrap();
        let start = std::time::Instant::now();
        let e = Hash
            .run(&c, vec![Blob::unknown(vec![0u8; 300_000]).into()], &opts)
            .unwrap_err();
        assert_eq!(e.kind, oxi_core::ErrorKind::Cancelled);
        assert_eq!(e.code, "E-CANCELLED");
        // Generous bound: only proves the work was skipped, never a tight timing.
        assert!(start.elapsed() < std::time::Duration::from_secs(5));
    }
}
