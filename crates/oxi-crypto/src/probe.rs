//! Prober for age files: encoding and recipient stanza types, without decrypting.

use crate::age_tools::{ARMOR_BEGIN, BINARY_MAGIC};
use oxi_core::format::AGE;
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, FormatId, OxiError, ProbeReport, Prober, Result};
use serde_json::json;

/// Most header bytes examined. Real headers are a few hundred bytes per recipient.
const MAX_HEADER: usize = 1 << 20;

fn b64_value(c: u8) -> Option<u8> {
    match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Decode standard base64, ignoring line breaks. Stops at `=` padding.
fn b64_decode(text: &[u8], limit: usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut acc: u32 = 0;
    let mut bits = 0u32;
    for &c in text {
        if c == b'\n' || c == b'\r' {
            continue;
        }
        if c == b'=' {
            break;
        }
        acc = (acc << 6) | u32::from(b64_value(c)?);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xff) as u8);
            if out.len() >= limit {
                break;
            }
        }
    }
    Some(out)
}

fn corrupt(msg: &str) -> OxiError {
    OxiError::corrupt("E-CRYPTO-AGE-HEADER", msg.to_string())
}

/// Facts read from an age header.
#[derive(Debug, PartialEq)]
pub(crate) struct HeaderInfo {
    pub armored: bool,
    pub version: String,
    pub stanzas: Vec<String>,
}

pub(crate) fn read_header(data: &[u8]) -> Result<HeaderInfo> {
    let start = data
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(data.len());
    let rest = data.get(start..).unwrap_or_default();
    let (armored, binary) = if rest.starts_with(ARMOR_BEGIN) {
        let body = rest.get(ARMOR_BEGIN.len()..).unwrap_or_default();
        let end = body
            .windows(5)
            .position(|w| w == b"-----")
            .unwrap_or(body.len());
        let text = body.get(..end).unwrap_or_default();
        let decoded = b64_decode(text, MAX_HEADER)
            .ok_or_else(|| corrupt("the armored age file holds invalid base64"))?;
        (true, decoded)
    } else if rest.starts_with(BINARY_MAGIC) {
        (
            false,
            rest.get(..rest.len().min(MAX_HEADER))
                .unwrap_or_default()
                .to_vec(),
        )
    } else {
        return Err(OxiError::corrupt("E-CRYPTO-NOT-AGE", "not an age file"));
    };

    let mut lines = binary.split(|b| *b == b'\n');
    let first = lines
        .next()
        .and_then(|l| std::str::from_utf8(l).ok())
        .ok_or_else(|| corrupt("the age header has no version line"))?;
    let version = first
        .strip_prefix("age-encryption.org/")
        .ok_or_else(|| corrupt("the age header has no version line"))?
        .to_string();
    let mut stanzas = Vec::new();
    let mut closed = false;
    for line in lines {
        if let Some(args) = line.strip_prefix(b"-> ") {
            let tag = args.split(|b| *b == b' ').next().unwrap_or_default();
            let tag = std::str::from_utf8(tag)
                .ok()
                .filter(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_graphic()))
                .ok_or_else(|| corrupt("an age recipient stanza has an invalid type"))?;
            // age adds random `*-grease` stanzas to keep parsers tolerant; they carry no key.
            if !tag.ends_with("-grease") {
                stanzas.push(tag.to_string());
            }
        } else if line.starts_with(b"---") {
            closed = true;
            break;
        }
    }
    if !closed {
        return Err(corrupt("the age header is truncated"));
    }
    if stanzas.is_empty() {
        return Err(corrupt("the age header has no recipient stanza"));
    }
    Ok(HeaderInfo {
        armored,
        version,
        stanzas,
    })
}

/// Prober for `age` files.
pub struct AgeProber;

impl Prober for AgeProber {
    fn formats(&self) -> &'static [FormatId] {
        &[AGE]
    }
    fn probe(&self, _ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let info = read_header(&blob.data)?;
        let mut counts = serde_json::Map::new();
        for s in &info.stanzas {
            let n = counts
                .get(s)
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(0);
            counts.insert(s.clone(), json!(n + 1));
        }
        let kinds: Vec<&str> = info
            .stanzas
            .iter()
            .map(|s| match s.as_str() {
                "scrypt" => "passphrase",
                "X25519" => "x25519",
                "ssh-ed25519" | "ssh-rsa" => "ssh",
                _ => "other",
            })
            .collect();
        report.set_details(
            "crypto",
            json!({
                "encoding": if info.armored { "armored" } else { "binary" },
                "version": info.version,
                "passphrase": info.stanzas.iter().any(|s| s == "scrypt"),
                "recipients": info.stanzas.len(),
                "stanza_types": counts,
                "recipient_kinds": kinds,
            }),
        );
        report.flag(flags::ENCRYPTED);
        Ok(())
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use crate::age_tools::{Encrypt, Keygen};
    use oxi_core::probe::Detection;
    use oxi_core::{Options, Registry, Tool, Value};
    use std::sync::Arc;

    fn probe(data: &[u8]) -> Result<serde_json::Value> {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let mut report = ProbeReport::new(
            Detection {
                format: AGE,
                confidence: 1.0,
                ext_mismatch: false,
            },
            data.len() as u64,
        );
        AgeProber.probe(&ctx, &Blob::new(data.to_vec(), AGE), &mut report)?;
        assert_eq!(report.flags, vec!["encrypted"]);
        Ok(report.details["crypto"].clone())
    }

    fn encrypt(ctx: &Ctx, opts: serde_json::Value) -> Vec<u8> {
        let o = Encrypt
            .options()
            .resolve(opts.as_object().unwrap())
            .unwrap();
        let out = Encrypt
            .run(ctx, vec![Blob::unknown(&b"secret"[..]).into()], &o)
            .unwrap();
        out[0].as_blob().unwrap().data.to_vec()
    }

    #[test]
    fn passphrase_files_binary_and_armored() {
        let mut ctx = Ctx::new(Arc::new(Registry::new()));
        ctx.password = Some("pw".into());
        let r = probe(&encrypt(&ctx, json!({ "work_factor": 10 }))).unwrap();
        assert_eq!(r["encoding"], "binary");
        assert_eq!(r["passphrase"], true);
        assert_eq!(r["stanza_types"]["scrypt"], 1);
        let r = probe(&encrypt(&ctx, json!({ "work_factor": 10, "armor": true }))).unwrap();
        assert_eq!(r["encoding"], "armored");
        assert_eq!(r["version"], "v1");
    }

    #[test]
    fn x25519_files() {
        let ctx = Ctx::new(Arc::new(Registry::new()));
        let mut keys = Vec::new();
        for _ in 0..2 {
            let out = Keygen
                .run(&ctx, Vec::<Value>::new(), &Options::empty())
                .unwrap();
            let text = String::from_utf8(out[0].as_blob().unwrap().data.to_vec()).unwrap();
            keys.push(
                text.lines()
                    .find_map(|l| l.strip_prefix("# public key: "))
                    .unwrap()
                    .to_string(),
            );
        }
        let r = probe(&encrypt(
            &ctx,
            json!({ "recipients": keys.join(";"), "armor": true }),
        ))
        .unwrap();
        assert_eq!(r["passphrase"], false);
        assert_eq!(r["recipients"], 2);
        assert_eq!(r["stanza_types"]["X25519"], 2);
        assert_eq!(r["recipient_kinds"], json!(["x25519", "x25519"]));
    }

    #[test]
    fn hostile_headers() {
        for bad in [
            &b""[..],
            b"age-encryption.org/v1\n",
            b"age-encryption.org/v1\n--- abc\n",
            b"age-encryption.org/v1\n-> \n--- x\n",
            b"-----BEGIN AGE ENCRYPTED FILE-----\n***\n-----END AGE ENCRYPTED FILE-----\n",
            b"PK\x03\x04",
        ] {
            assert!(probe(bad).is_err(), "{bad:?}");
        }
        assert_eq!(b64_decode(b"YWJj", 10).unwrap(), b"abc");
    }
}
