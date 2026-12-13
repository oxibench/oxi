//! `crypto.verify`: check a file against an expected digest or a checksum file.

use crate::hash::{Algorithm, digest};
use oxi_core::ir::Data;
use oxi_core::{Blob, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, Result, Role};
use oxi_core::{Signature, Tool, ToolOptions, Value};
use serde_json::json;

/// One line of a checksum file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    /// Algorithm named by a BSD-style line; GNU lines leave it to the digest length.
    pub algorithm: Option<Algorithm>,
    /// Lowercase hex digest.
    pub digest: String,
    /// File name as listed.
    pub name: String,
}

fn is_hex(s: &str) -> bool {
    !s.is_empty() && s.len().is_multiple_of(2) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Undo GNU coreutils escaping (`\\` and `\n`) for lines that start with `\`.
fn unescape(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut chars = name.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some(other) => out.push(other),
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Parse one line in GNU (`<hex>  <name>`, `<hex> *<name>`) or BSD
/// (`SHA256 (<name>) = <hex>`) format.
fn parse_line(line: &str) -> Option<Entry> {
    // BSD / `--tag` style.
    if let Some((head, hex)) = line.rsplit_once(") = ")
        && let Some((alg, name)) = head.split_once(" (")
    {
        let algorithm = Algorithm::parse(alg.trim())?;
        let hex = hex.trim();
        if !is_hex(hex) || hex.len() != algorithm.len() * 2 {
            return None;
        }
        return Some(Entry {
            algorithm: Some(algorithm),
            digest: hex.to_ascii_lowercase(),
            name: name.to_string(),
        });
    }
    // GNU style, with an optional leading backslash marking an escaped name.
    let (escaped, rest) = match line.strip_prefix('\\') {
        Some(r) => (true, r),
        None => (false, line),
    };
    let (hex, name) = rest.split_once(' ')?;
    let name = name
        .strip_prefix(' ')
        .or_else(|| name.strip_prefix('*'))
        .unwrap_or(name);
    if !is_hex(hex) || name.is_empty() {
        return None;
    }
    if !matches!(hex.len(), 32 | 40 | 64 | 96 | 128) {
        return None;
    }
    Some(Entry {
        algorithm: None,
        digest: hex.to_ascii_lowercase(),
        name: if escaped {
            unescape(name)
        } else {
            name.to_string()
        },
    })
}

/// Parse a whole checksum file. Blank lines and `#` comments are skipped;
/// malformed lines are reported as warnings; a file with no valid line is an error.
pub(crate) fn parse_checksum_file(ctx: &Ctx, data: &[u8]) -> Result<Vec<Entry>> {
    let text = std::str::from_utf8(data).map_err(|_| {
        OxiError::corrupt(
            "E-CRYPTO-CHECKSUM-FILE",
            "the checksum file is not UTF-8 text",
        )
    })?;
    let mut entries = Vec::new();
    let mut bad = 0usize;
    for (i, raw) in text.lines().enumerate() {
        let line = raw.trim_end_matches('\r');
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        match parse_line(line) {
            Some(e) => entries.push(e),
            None => {
                bad += 1;
                ctx.warn(
                    "W-CRYPTO-CHECKSUM-LINE",
                    format!("line {} of the checksum file is not a checksum line", i + 1),
                );
            }
        }
    }
    if entries.is_empty() {
        return Err(OxiError::corrupt(
            "E-CRYPTO-CHECKSUM-FILE",
            if bad > 0 {
                format!("the checksum file has {bad} malformed line(s) and no valid checksum")
            } else {
                "the checksum file lists no checksums".to_string()
            },
        )
        .with_hint(
            "expected `sha256sum` lines (`<hex>  <name>`) or BSD lines (`SHA256 (<name>) = <hex>`)",
        ));
    }
    Ok(entries)
}

/// The algorithm a digest must have been made with.
fn algorithm_for(
    hex_len: usize,
    named: Option<Algorithm>,
    forced: Option<Algorithm>,
) -> Result<Algorithm> {
    let alg = match (named, forced) {
        (Some(a), _) => a,
        (None, Some(a)) => a,
        (None, None) => match hex_len {
            32 => Algorithm::Md5,
            40 => Algorithm::Sha1,
            64 => Algorithm::Sha256,
            96 => Algorithm::Sha384,
            128 => Algorithm::Sha512,
            n => {
                return Err(OxiError::usage(
                    "E-CRYPTO-DIGEST",
                    format!("a digest of {n} hex digits matches no supported algorithm"),
                ));
            }
        },
    };
    if alg.len() * 2 != hex_len {
        return Err(OxiError::usage(
            "E-CRYPTO-DIGEST",
            format!(
                "a {} digest has {} hex digits, not {hex_len}",
                alg.name(),
                alg.len() * 2
            ),
        ));
    }
    Ok(alg)
}

fn base_name(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name)
}

/// Pick the checksum line for `blob`: by file name, or the only line.
fn select<'e>(entries: &'e [Entry], blob: &Blob) -> Result<&'e Entry> {
    if let Some(name) = blob.name.as_deref() {
        let base = base_name(name);
        if let Some(e) = entries
            .iter()
            .find(|e| e.name == name || base_name(&e.name) == base)
        {
            return Ok(e);
        }
    }
    match entries {
        [only] => Ok(only),
        _ => Err(OxiError::usage(
            "E-CRYPTO-CHECKSUM-NOT-LISTED",
            format!(
                "the checksum file has {} entries and none is named `{}`",
                entries.len(),
                blob.name.as_deref().unwrap_or("(unnamed input)")
            ),
        )
        .with_hint("name the input as it appears in the checksum file, or pass --expected")),
    }
}

#[derive(ToolOptions, Debug)]
struct VerifyOpts {
    /// Expected digest as hex, optionally prefixed by the algorithm (`sha256:<hex>`)
    #[opt(positional)]
    expected: Option<String>,
    /// Algorithm, when the digest length alone is ambiguous (BLAKE3 and SHA-256 are both 64 digits)
    #[opt(choices = ["blake3", "sha256", "sha384", "sha512", "sha1", "md5"])]
    algorithm: Option<String>,
}

/// `crypto.verify`.
pub struct Verify;

impl Tool for Verify {
    fn id(&self) -> &'static str {
        "crypto.verify"
    }
    fn summary(&self) -> &'static str {
        "Check a file against an expected digest or a sha256sum/BSD checksum file (second input)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        VerifyOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = VerifyOpts::from_options(opts)?;
        let forced = o.algorithm.as_deref().and_then(Algorithm::parse);
        let mut inputs = inputs.into_iter();
        let file = inputs
            .next()
            .ok_or_else(|| OxiError::usage("E-CRYPTO-VERIFY-INPUT", "no file to verify"))?
            .into_blob()?;
        let sums = inputs.next().map(Value::into_blob).transpose()?;
        if inputs.next().is_some() {
            return Err(OxiError::usage(
                "E-CRYPTO-VERIFY-INPUT",
                "crypto.verify takes one file and at most one checksum file",
            ));
        }

        let (alg, expected, source) = match (&o.expected, &sums) {
            (Some(exp), sums) => {
                if sums.is_some() {
                    ctx.warn(
                        "W-CRYPTO-CHECKSUM-IGNORED",
                        "both --expected and a checksum file were given; using --expected",
                    );
                }
                let exp = exp.trim();
                let (named, hex) = match exp.split_once(':') {
                    Some((a, h)) => (
                        Some(Algorithm::parse(a).ok_or_else(|| {
                            OxiError::usage(
                                "E-CRYPTO-ALGORITHM",
                                format!("unknown hash algorithm `{a}`"),
                            )
                        })?),
                        h.trim(),
                    ),
                    None => (None, exp),
                };
                if !is_hex(hex) {
                    return Err(OxiError::usage(
                        "E-CRYPTO-DIGEST",
                        "the expected digest is not a hex string",
                    ));
                }
                let alg = algorithm_for(hex.len(), named, forced)?;
                (alg, hex.to_ascii_lowercase(), "option")
            }
            (None, Some(sums)) => {
                let entries = parse_checksum_file(ctx, &sums.data)?;
                let entry = select(&entries, &file)?;
                let alg = algorithm_for(entry.digest.len(), entry.algorithm, forced)?;
                (alg, entry.digest.clone(), "checksum-file")
            }
            (None, None) => {
                return Err(
                    OxiError::usage("E-CRYPTO-VERIFY-INPUT", "nothing to verify against")
                        .with_hint("pass --expected <hex>, or a checksum file as the second input"),
                );
            }
        };

        let actual = digest(ctx, &file.data, alg)?;
        if alg.insecure() {
            ctx.warn(
                "W-CRYPTO-INSECURE-HASH",
                format!(
                    "{} only detects accidental corruption, not tampering",
                    alg.name()
                ),
            );
        }
        if actual != expected {
            return Err(OxiError::corrupt(
                "E-CRYPTO-CHECKSUM-MISMATCH",
                format!(
                    "{} mismatch for {}: expected {expected}, got {actual}",
                    alg.name(),
                    file.name.as_deref().unwrap_or("input")
                ),
            )
            .with_hint("the file is corrupt or not the one the checksum was made for"));
        }
        let mut report = json!({
            "ok": true,
            "algorithm": alg.name(),
            "digest": actual,
            "source": source,
        });
        if let Some(name) = &file.name {
            report["file"] = json!(name);
        }
        Ok(vec![Value::from(Data::from(report))])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::{ErrorKind, Registry};
    use std::sync::Arc;

    const ABC_SHA256: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const ABC_MD5: &str = "900150983cd24fb0d6963f7d28e17f72";

    fn ctx() -> Ctx {
        Ctx::new(Arc::new(Registry::new()))
    }

    fn verify(inputs: Vec<Value>, opts: serde_json::Value) -> Result<serde_json::Value> {
        let o = Verify.options().resolve(opts.as_object().unwrap())?;
        let out = Verify.run(&ctx(), inputs, &o)?;
        Ok(serde_json::Value::from(out[0].as_data()?.clone()))
    }

    fn abc() -> Value {
        Blob::unknown(&b"abc"[..]).named("abc.txt").into()
    }

    #[test]
    fn expected_option_pass_and_fail() {
        let r = verify(vec![abc()], json!({ "expected": ABC_SHA256 })).unwrap();
        assert_eq!(r["ok"], true);
        assert_eq!(r["algorithm"], "sha256");
        let r = verify(vec![abc()], json!({ "expected": format!("md5:{ABC_MD5}") })).unwrap();
        assert_eq!(r["algorithm"], "md5");
        let bad = ABC_SHA256.replace("ba78", "ba79");
        let err = verify(vec![abc()], json!({ "expected": bad })).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-CHECKSUM-MISMATCH");
        assert_eq!(err.kind, ErrorKind::Corrupt);
        assert_ne!(err.exit_code(), 0);
        // BLAKE3 needs the algorithm named: its digest is as long as SHA-256's.
        let b3 = blake3::hash(b"abc").to_hex().to_string();
        assert!(verify(vec![abc()], json!({ "expected": b3.clone() })).is_err());
        let r = verify(
            vec![abc()],
            json!({ "expected": b3, "algorithm": "blake3" }),
        )
        .unwrap();
        assert_eq!(r["ok"], true);
    }

    #[test]
    fn gnu_checksum_file() {
        let sums = format!(
            "# made by sha256sum\n{ABC_SHA256}  abc.txt\n{}  other.bin\n",
            "0".repeat(64)
        );
        let r = verify(
            vec![
                abc(),
                Blob::unknown(sums.into_bytes()).named("SHA256SUMS").into(),
            ],
            json!({}),
        )
        .unwrap();
        assert_eq!(r["ok"], true);
        assert_eq!(r["source"], "checksum-file");

        let sums = format!("{}  abc.txt\n", "1".repeat(64));
        let err = verify(
            vec![abc(), Blob::unknown(sums.into_bytes()).into()],
            json!({}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-CHECKSUM-MISMATCH");
    }

    #[test]
    fn bsd_checksum_file_and_binary_marker() {
        let sums = format!("MD5 (abc.txt) = {ABC_MD5}\n");
        let r = verify(
            vec![abc(), Blob::unknown(sums.into_bytes()).into()],
            json!({}),
        )
        .unwrap();
        assert_eq!(r["algorithm"], "md5");
        let b3 = blake3::hash(b"abc").to_hex().to_string();
        let sums = format!("BLAKE3 (dir/abc.txt) = {b3}\n");
        let r = verify(
            vec![abc(), Blob::unknown(sums.into_bytes()).into()],
            json!({}),
        )
        .unwrap();
        assert_eq!(r["algorithm"], "blake3");
        let sums = format!("{ABC_SHA256} *abc.txt\r\n");
        let r = verify(
            vec![abc(), Blob::unknown(sums.into_bytes()).into()],
            json!({}),
        )
        .unwrap();
        assert_eq!(r["ok"], true);
    }

    #[test]
    fn malformed_checksum_files() {
        for bad in [
            &b"not a checksum\nnor this\n"[..],
            b"",
            b"# only a comment\n",
            b"\xff\xfe\x00garbage",
            b"SHA256 (abc.txt) = 1234\n",
            b"zz  abc.txt\n",
        ] {
            let err =
                verify(vec![abc(), Blob::unknown(bad.to_vec()).into()], json!({})).unwrap_err();
            assert_eq!(err.code, "E-CRYPTO-CHECKSUM-FILE", "{bad:?}");
            assert_eq!(err.kind, ErrorKind::Corrupt);
        }
        // Several entries and none matches the input's name.
        let sums = format!("{ABC_SHA256}  a\n{ABC_SHA256}  b\n");
        let err = verify(
            vec![abc(), Blob::unknown(sums.into_bytes()).into()],
            json!({}),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-CHECKSUM-NOT-LISTED");
    }

    #[test]
    fn usage_errors() {
        assert_eq!(
            verify(vec![abc()], json!({})).unwrap_err().code,
            "E-CRYPTO-VERIFY-INPUT"
        );
        assert_eq!(
            verify(vec![abc()], json!({ "expected": "xyz" }))
                .unwrap_err()
                .code,
            "E-CRYPTO-DIGEST"
        );
        assert_eq!(
            verify(vec![abc()], json!({ "expected": "abcd" }))
                .unwrap_err()
                .code,
            "E-CRYPTO-DIGEST"
        );
    }

    #[test]
    fn line_parser() {
        let e = parse_line("\\0123456789abcdef0123456789abcdef  a\\nb").unwrap();
        assert_eq!(e.name, "a\nb");
        assert!(parse_line("0123  a").is_none());
        assert!(parse_line("SHA999 (a) = 00").is_none());
    }
}
