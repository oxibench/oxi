//! `crypto.encrypt`, `crypto.decrypt` and `crypto.keygen` with the age format.
//!
//! All cryptography is done by the `age` crate (scrypt passphrase recipients and
//! X25519 recipients). Secrets are held in `SecretString`s, which zeroize on drop,
//! and are never written to events or error messages.

use age::secrecy::{ExposeSecret, SecretString};
use oxi_core::format::{AGE, TXT};
use oxi_core::{Blob, Ctx, Kind, OptionSchema, Options, OxiError, Result, Role, Signature};
use oxi_core::{Tool, ToolOptions, Value};
use std::io::{Read, Write};
use zeroize::Zeroize;

/// Bytes moved between cancellation checks.
const CHUNK: usize = 1 << 16;

/// Magic line of a binary age file.
pub(crate) const BINARY_MAGIC: &[u8] = b"age-encryption.org/";
/// First line of an armored age file.
pub(crate) const ARMOR_BEGIN: &[u8] = b"-----BEGIN AGE ENCRYPTED FILE-----";

/// Whether `data` looks like an age file (binary or armored), ignoring leading whitespace.
pub(crate) fn looks_like_age(data: &[u8]) -> bool {
    let start = data
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(data.len());
    let rest = data.get(start..).unwrap_or_default();
    rest.starts_with(BINARY_MAGIC) || rest.starts_with(ARMOR_BEGIN)
}

#[derive(ToolOptions, Debug)]
struct EncryptOpts {
    /// age X25519 public keys (`age1...`); without them the file is encrypted to --password
    #[opt(alias = "r")]
    recipients: Vec<String>,
    /// Write ASCII-armored (PEM-style) output instead of binary
    #[opt(alias = "a")]
    armor: bool,
    /// scrypt work factor as log2(N) for passphrase mode; 18 takes about a second
    #[opt(default = 18, range = 10..=22)]
    work_factor: u8,
}

fn encrypt_error(e: age::EncryptError) -> OxiError {
    OxiError::internal(format!("age encryption failed: {e}"))
}

fn io_internal(e: std::io::Error) -> OxiError {
    OxiError::internal(format!("age stream error: {}", e.kind()))
}

/// Encrypt `data` to the given recipients, binary or armored.
fn seal(ctx: &Ctx, encryptor: age::Encryptor, data: &[u8], armor: bool) -> Result<Vec<u8>> {
    let format = if armor {
        age::armor::Format::AsciiArmor
    } else {
        age::armor::Format::Binary
    };
    let capacity = data
        .len()
        .saturating_add(data.len() / 2)
        .saturating_add(512);
    let sink = age::armor::ArmoredWriter::wrap_output(Vec::with_capacity(capacity), format)
        .map_err(io_internal)?;
    ctx.check_cancelled()?;
    let mut writer = encryptor.wrap_output(sink).map_err(io_internal)?;
    ctx.check_cancelled()?;
    let total = data.len() as u64;
    let mut done = 0u64;
    for chunk in data.chunks(CHUNK) {
        ctx.check_cancelled()?;
        writer.write_all(chunk).map_err(io_internal)?;
        done += chunk.len() as u64;
        ctx.progress(done, total, "byte");
    }
    let sink = writer.finish().map_err(io_internal)?;
    sink.finish().map_err(io_internal)
}

/// `crypto.encrypt`.
pub struct Encrypt;

impl Tool for Encrypt {
    fn id(&self) -> &'static str {
        "crypto.encrypt"
    }
    fn summary(&self) -> &'static str {
        "Encrypt any file with age, to a passphrase (scrypt) or to X25519 public keys"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(AGE), Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        EncryptOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let o = EncryptOpts::from_options(opts)?;
        if ctx.deterministic {
            ctx.warn(
                "W-CRYPTO-NONDETERMINISTIC",
                "age output uses a fresh random file key and nonce, so it differs on every run",
            );
        }
        let recipients: Vec<age::x25519::Recipient> = o
            .recipients
            .iter()
            .map(|r| r.trim())
            .filter(|r| !r.is_empty())
            .map(|r| {
                r.parse::<age::x25519::Recipient>().map_err(|_| {
                    OxiError::usage(
                        "E-CRYPTO-RECIPIENT",
                        format!("`{r}` is not an age X25519 public key"),
                    )
                    .with_hint("public keys look like age1… ; make one with crypto.keygen")
                })
            })
            .collect::<Result<_>>()?;

        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            // Before the scrypt work factor is spent on the next file.
            ctx.check_cancelled()?;
            let blob = input.into_blob()?;
            let encryptor = if recipients.is_empty() {
                let pass = ctx
                    .password
                    .as_deref()
                    .filter(|p| !p.is_empty())
                    .ok_or_else(|| {
                        OxiError::password(
                            "E-CRYPTO-PASSWORD-REQUIRED",
                            "encryption needs a passphrase or at least one recipient",
                        )
                        .with_hint("pass --password (or OXI_PASSWORD), or --recipients age1…")
                    })?;
                let mut recipient =
                    age::scrypt::Recipient::new(SecretString::from(pass.to_owned()));
                recipient.set_work_factor(o.work_factor);
                age::Encryptor::with_recipients(std::iter::once(&recipient as &dyn age::Recipient))
                    .map_err(encrypt_error)?
            } else {
                if ctx.password.is_some() {
                    ctx.warn(
                        "W-CRYPTO-PASSWORD-IGNORED",
                        "recipients were given, so the password is not used for encryption",
                    );
                }
                age::Encryptor::with_recipients(recipients.iter().map(|r| r as &dyn age::Recipient))
                    .map_err(encrypt_error)?
            };
            let sealed = seal(ctx, encryptor, &blob.data, o.armor)?;
            let name = blob
                .name
                .as_deref()
                .map_or_else(|| "output.age".to_string(), |n| format!("{n}.age"));
            out.push(Blob::new(sealed, AGE).named(name).into());
        }
        Ok(out)
    }
}

/// Map an age decryption error to a stable Oxibench error.
fn decrypt_error(e: age::DecryptError, passphrase: bool, declared_v1: bool) -> OxiError {
    use age::DecryptError as D;
    match e {
        D::DecryptionFailed | D::KeyDecryptionFailed if passphrase => OxiError::password(
            "E-CRYPTO-PASSWORD-WRONG",
            "the passphrase does not decrypt this file",
        ),
        D::DecryptionFailed | D::KeyDecryptionFailed => OxiError::password(
            "E-CRYPTO-KEY-WRONG",
            "the identity could not unwrap this file's key",
        )
        .with_hint("pass the identity file the file was encrypted to"),
        D::NoMatchingKeys if passphrase => OxiError::usage(
            "E-CRYPTO-NOT-PASSPHRASE",
            "this file is encrypted to public keys, not to a passphrase",
        )
        .with_hint("pass the matching identity file as the second input"),
        D::NoMatchingKeys => OxiError::password(
            "E-CRYPTO-KEY-WRONG",
            "none of the given identities matches a recipient of this file",
        )
        .with_hint("pass the identity file the file was encrypted to"),
        D::ExcessiveWork { required, .. } => OxiError::new(
            oxi_core::ErrorKind::Limit,
            "E-CRYPTO-WORK-FACTOR",
            format!(
                "the file asks for an scrypt work factor of 2^{required}, above the limit of 2^22"
            ),
        ),
        D::InvalidMac => OxiError::corrupt(
            "E-CRYPTO-AGE-MAC",
            "the age header failed its integrity check; the file was modified or damaged",
        ),
        D::InvalidHeader => OxiError::corrupt("E-CRYPTO-AGE-HEADER", "the age header is malformed"),
        // age reports any header it cannot parse as an unknown format; only a
        // header that declares another version really is one.
        D::UnknownFormat if !declared_v1 => {
            OxiError::unsupported("E-CRYPTO-AGE-VERSION", "this is not an age v1 file")
        }
        D::UnknownFormat => OxiError::corrupt("E-CRYPTO-AGE-HEADER", "the age header is malformed"),
        D::Io(io) if io.kind() == std::io::ErrorKind::UnexpectedEof => {
            OxiError::corrupt("E-CRYPTO-AGE-TRUNCATED", "the age file ends early")
        }
        D::Io(_) => OxiError::corrupt("E-CRYPTO-AGE-HEADER", "the age header could not be read"),
        // Only reachable when another crate enables age's `plugin` feature.
        #[allow(unreachable_patterns)]
        other => OxiError::unsupported(
            "E-CRYPTO-AGE-UNSUPPORTED",
            format!("unsupported age feature: {other}"),
        ),
    }
}

fn payload_error(e: &std::io::Error) -> OxiError {
    if e.kind() == std::io::ErrorKind::UnexpectedEof {
        OxiError::corrupt("E-CRYPTO-AGE-TRUNCATED", "the age payload ends early")
    } else {
        OxiError::corrupt(
            "E-CRYPTO-AGE-PAYLOAD",
            "the age payload failed authentication; the file was truncated, modified or damaged",
        )
    }
}

/// Parse an age identity file (one `AGE-SECRET-KEY-1…` per line, `#` comments).
fn parse_identities(data: &[u8]) -> Result<Vec<age::x25519::Identity>> {
    let text = std::str::from_utf8(data)
        .map_err(|_| OxiError::usage("E-CRYPTO-IDENTITY", "the identity file is not UTF-8 text"))?;
    let mut ids = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let id = line.parse::<age::x25519::Identity>().map_err(|_| {
            OxiError::usage(
                "E-CRYPTO-IDENTITY",
                format!(
                    "line {} of the identity file is not an age X25519 secret key",
                    i + 1
                ),
            )
            .with_hint("identity files hold AGE-SECRET-KEY-1… lines, as written by crypto.keygen")
        })?;
        ids.push(id);
    }
    if ids.is_empty() {
        return Err(OxiError::usage(
            "E-CRYPTO-IDENTITY",
            "the identity file holds no secret key",
        ));
    }
    Ok(ids)
}

/// The output name: the input name without `.age`.
fn plain_name(name: Option<&str>) -> String {
    match name {
        Some(n) => {
            let lower = n.to_ascii_lowercase();
            if lower.ends_with(".age") && n.len() > 4 {
                n.get(..n.len() - 4).unwrap_or(n).to_string()
            } else {
                format!("{n}.decrypted")
            }
        }
        None => "decrypted".to_string(),
    }
}

/// `crypto.decrypt`.
pub struct Decrypt;

impl Tool for Decrypt {
    fn id(&self) -> &'static str {
        "crypto.decrypt"
    }
    fn summary(&self) -> &'static str {
        "Decrypt an age file with --password, or with identity files given as further inputs"
    }
    fn signature(&self) -> Signature {
        // `Any` rather than `Format(AGE)`: the identity files that follow the
        // ciphertext are plain text and must not be converted.
        Signature::new(Kind::Any, Kind::Any, Role::Transform).many_in()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        ctx.check_cancelled()?;
        let mut inputs = inputs.into_iter();
        let cipher = inputs
            .next()
            .ok_or_else(|| OxiError::usage("E-CRYPTO-DECRYPT-INPUT", "no file to decrypt"))?
            .into_blob()?;
        if !looks_like_age(&cipher.data) {
            return Err(OxiError::corrupt(
                "E-CRYPTO-NOT-AGE",
                "the input is not an age-encrypted file",
            ));
        }
        let mut identities = Vec::new();
        for extra in inputs {
            let blob = extra.into_blob()?;
            if looks_like_age(&blob.data) {
                return Err(OxiError::usage(
                    "E-CRYPTO-DECRYPT-INPUT",
                    "crypto.decrypt takes one age file; further inputs must be identity files",
                )
                .with_hint("decrypt each file in its own run"));
            }
            identities.extend(parse_identities(&blob.data)?);
        }

        let declared_v1 =
            crate::probe::read_header(&cipher.data).map_or(true, |h| h.version == "v1");
        let reader = age::armor::ArmoredReader::new(&cipher.data[..]);
        let decryptor = age::Decryptor::new_buffered(reader)
            .map_err(|e| decrypt_error(e, false, declared_v1))?;
        let passphrase_file = decryptor.is_scrypt();
        // Unwrapping the file key runs scrypt (up to 2^22); do not start it
        // for a run that is already cancelled or out of time.
        ctx.check_cancelled()?;

        let stream = if !identities.is_empty() {
            decryptor
                .decrypt(identities.iter().map(|i| i as &dyn age::Identity))
                .map_err(|e| decrypt_error(e, false, declared_v1))?
        } else if let Some(pass) = ctx.password.as_deref().filter(|p| !p.is_empty()) {
            let mut identity = age::scrypt::Identity::new(SecretString::from(pass.to_owned()));
            identity.set_max_work_factor(22);
            decryptor
                .decrypt(std::iter::once(&identity as &dyn age::Identity))
                .map_err(|e| decrypt_error(e, true, declared_v1))?
        } else if passphrase_file {
            return Err(OxiError::password(
                "E-CRYPTO-PASSWORD-REQUIRED",
                "this file is encrypted to a passphrase",
            ));
        } else {
            return Err(OxiError::usage(
                "E-CRYPTO-IDENTITY-REQUIRED",
                "this file is encrypted to public keys",
            )
            .with_hint("pass the identity file as the second input"));
        };

        ctx.check_cancelled()?;
        let mut stream = stream;
        let total = cipher.data.len() as u64;
        let mut plain: Vec<u8> = Vec::with_capacity(cipher.data.len());
        let mut buf = vec![0u8; CHUNK];
        loop {
            ctx.check_cancelled()?;
            let n = match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    plain.zeroize();
                    buf.zeroize();
                    return Err(payload_error(&e));
                }
            };
            plain.extend_from_slice(buf.get(..n).unwrap_or_default());
            ctx.progress((plain.len() as u64).min(total), total, "byte");
        }
        buf.zeroize();

        let mut out = Blob::unknown(plain).named(plain_name(cipher.name.as_deref()));
        // Leave the format to detection; record it when it can be recognised.
        out.format = ctx.format_of(&out).ok();
        Ok(vec![out.into()])
    }
}

/// Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn rfc3339(epoch: i64) -> String {
    let days = epoch.div_euclid(86_400);
    let secs = epoch.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        secs / 3600,
        (secs / 60) % 60,
        secs % 60
    )
}

/// `crypto.keygen`.
pub struct Keygen;

impl Tool for Keygen {
    fn id(&self) -> &'static str {
        "crypto.keygen"
    }
    fn summary(&self) -> &'static str {
        "Generate an age X25519 identity file (the input is ignored)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(TXT), Role::Transform)
    }
    fn allows_empty_input(&self) -> bool {
        true
    }
    fn options(&self) -> &'static OptionSchema {
        <() as ToolOptions>::schema()
    }
    fn run(&self, ctx: &Ctx, _inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        if ctx.deterministic {
            return Err(OxiError::usage(
                "E-CRYPTO-KEYGEN-DETERMINISTIC",
                "refusing to generate a key in deterministic mode: the key would be predictable",
            )
            .with_hint("run crypto.keygen without --deterministic"));
        }
        // Make sure the platform has a random source before the age crate asks for one,
        // so a missing source is an error rather than a panic inside the RNG.
        let mut probe = [0u8; 32];
        getrandom::getrandom(&mut probe).map_err(|e| {
            OxiError::unsupported(
                "E-CRYPTO-RANDOM-UNAVAILABLE",
                format!("no secure random source is available: {e}"),
            )
        })?;
        probe.zeroize();

        let identity = age::x25519::Identity::generate();
        let public = identity.to_public().to_string();
        let secret = identity.to_string();
        let text = SecretString::from(format!(
            "# created: {}\n# public key: {public}\n{}\n",
            rfc3339(ctx.now_epoch),
            secret.expose_secret()
        ));
        let bytes = text.expose_secret().as_bytes().to_vec();
        Ok(vec![Blob::new(bytes, TXT).named("identity.txt").into()])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::{ErrorKind, Registry};
    use serde_json::json;
    use std::sync::Arc;

    const MESSAGE: &[u8] = b"The quick brown fox jumps over the lazy dog.\n";

    fn ctx(password: Option<&str>) -> Ctx {
        let mut c = Ctx::new(Arc::new(Registry::new()));
        c.password = password.map(str::to_string);
        c
    }

    fn encrypt(ctx: &Ctx, data: &[u8], opts: serde_json::Value) -> Result<Blob> {
        let o = Encrypt.options().resolve(opts.as_object().unwrap())?;
        let out = Encrypt.run(
            ctx,
            vec![Blob::unknown(data.to_vec()).named("note.txt").into()],
            &o,
        )?;
        out.into_iter().next().unwrap().into_blob()
    }

    fn decrypt(ctx: &Ctx, cipher: Vec<u8>, identity: Option<&[u8]>) -> Result<Blob> {
        let mut inputs: Vec<Value> = vec![Blob::new(cipher, AGE).named("note.txt.age").into()];
        if let Some(id) = identity {
            inputs.push(Blob::unknown(id.to_vec()).named("key.txt").into());
        }
        let out = Decrypt.run(ctx, inputs, &Options::empty())?;
        out.into_iter().next().unwrap().into_blob()
    }

    fn keygen() -> (String, Vec<u8>) {
        let out = Keygen.run(&ctx(None), vec![], &Options::empty()).unwrap();
        let blob = out[0].as_blob().unwrap();
        let text = std::str::from_utf8(&blob.data).unwrap();
        let public = text
            .lines()
            .find_map(|l| l.strip_prefix("# public key: "))
            .unwrap()
            .to_string();
        assert!(text.contains("AGE-SECRET-KEY-1"));
        (public, blob.data.to_vec())
    }

    #[test]
    fn passphrase_round_trip_binary_and_armored() {
        let c = ctx(Some("correct horse battery staple"));
        for armor in [false, true] {
            let sealed =
                encrypt(&c, MESSAGE, json!({ "armor": armor, "work_factor": 10 })).unwrap();
            assert_eq!(sealed.format, Some(AGE));
            assert_eq!(sealed.name.as_deref(), Some("note.txt.age"));
            assert_eq!(sealed.data.starts_with(ARMOR_BEGIN), armor);
            assert_eq!(sealed.data.starts_with(BINARY_MAGIC), !armor);
            let plain = decrypt(&c, sealed.data.to_vec(), None).unwrap();
            assert_eq!(&plain.data[..], MESSAGE);
            assert_eq!(plain.name.as_deref(), Some("note.txt"));
        }
    }

    #[test]
    fn recipient_round_trip_binary_and_armored() {
        let (public, identity) = keygen();
        let (other_public, _) = keygen();
        let c = ctx(None);
        for armor in [false, true] {
            let sealed = encrypt(
                &c,
                MESSAGE,
                json!({ "recipients": format!("{public};{other_public}"), "armor": armor }),
            )
            .unwrap();
            let plain = decrypt(&c, sealed.data.to_vec(), Some(&identity)).unwrap();
            assert_eq!(&plain.data[..], MESSAGE);
        }
        // A large multi-chunk payload.
        let big: Vec<u8> = (0..200_000u32).map(|i| (i % 253) as u8).collect();
        let sealed = encrypt(&c, &big, json!({ "recipients": public })).unwrap();
        let plain = decrypt(&c, sealed.data.to_vec(), Some(&identity)).unwrap();
        assert_eq!(plain.data.len(), big.len());
        assert!(plain.data[..] == big[..]);
    }

    #[test]
    fn wrong_and_missing_secrets() {
        let sealed = encrypt(&ctx(Some("right")), MESSAGE, json!({ "work_factor": 10 })).unwrap();
        let err = decrypt(&ctx(Some("wrong")), sealed.data.to_vec(), None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-PASSWORD-WRONG");
        assert_eq!(err.kind, ErrorKind::Password);
        assert!(!err.message.contains("right") && !err.message.contains("wrong"));
        let err = decrypt(&ctx(None), sealed.data.to_vec(), None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-PASSWORD-REQUIRED");
        assert_eq!(err.kind, ErrorKind::Password);
        let err = encrypt(&ctx(None), MESSAGE, json!({})).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-PASSWORD-REQUIRED");

        let (public, _) = keygen();
        let (_, other_identity) = keygen();
        let sealed = encrypt(&ctx(None), MESSAGE, json!({ "recipients": public })).unwrap();
        let err = decrypt(&ctx(None), sealed.data.to_vec(), Some(&other_identity)).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-KEY-WRONG");
        let err = decrypt(&ctx(None), sealed.data.to_vec(), None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-IDENTITY-REQUIRED");
        let err = decrypt(&ctx(Some("pw")), sealed.data.to_vec(), None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-NOT-PASSPHRASE");
        let err = decrypt(
            &ctx(None),
            sealed.data.to_vec(),
            Some(b"AGE-SECRET-KEY-1NOPE\n"),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-IDENTITY");
        let err = encrypt(&ctx(None), MESSAGE, json!({ "recipients": "age1nope" })).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-RECIPIENT");
    }

    #[test]
    fn tampering_and_truncation_are_errors() {
        let c = ctx(Some("pw"));
        let big: Vec<u8> = (0..150_000u32).map(|i| (i % 7) as u8).collect();
        let sealed = encrypt(&c, &big, json!({ "work_factor": 10 }))
            .unwrap()
            .data
            .to_vec();
        let header_end = sealed.windows(4).position(|w| w == b"--- ").unwrap();

        // Truncated: in the header, and in the payload.
        for cut in [10, header_end + 2, sealed.len() - 100, sealed.len() - 1] {
            let err = decrypt(&c, sealed[..cut].to_vec(), None).unwrap_err();
            assert_eq!(err.kind, ErrorKind::Corrupt, "cut at {cut}: {err}");
        }
        // A flipped byte in the header MAC, the header version line, and the payload.
        for offset in 4..47 {
            let mut mac = sealed.clone();
            mac[header_end + offset] ^= 0x01;
            let err = decrypt(&c, mac, None).unwrap_err();
            assert_eq!(err.kind, ErrorKind::Corrupt, "MAC byte {offset}: {err}");
        }
        let mut version = sealed.clone();
        version[20] = b'9'; // age-encryption.org/v9
        let err = decrypt(&c, version, None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-AGE-VERSION");
        let mut magic = sealed.clone();
        magic[3] ^= 0x20;
        let err = decrypt(&c, magic, None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-NOT-AGE");
        let mut body = sealed.clone();
        let at = sealed.len() / 2;
        body[at] ^= 0x80;
        let err = decrypt(&c, body, None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-AGE-PAYLOAD");
        let mut last = sealed.clone();
        let end = last.len() - 1;
        last[end] ^= 0x01;
        assert_eq!(
            decrypt(&c, last, None).unwrap_err().code,
            "E-CRYPTO-AGE-PAYLOAD"
        );

        // Not age at all, and garbage after a valid magic line.
        let err = decrypt(&c, b"hello".to_vec(), None).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-NOT-AGE");
        let err = decrypt(&c, b"age-encryption.org/v1\n-> \xff\n".to_vec(), None).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Corrupt);
        let err = decrypt(
            &c,
            b"-----BEGIN AGE ENCRYPTED FILE-----\n!!!!\n".to_vec(),
            None,
        )
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Corrupt);
    }

    #[test]
    fn keygen_refuses_deterministic_mode() {
        let mut c = ctx(None);
        c.deterministic = true;
        let err = Keygen.run(&c, vec![], &Options::empty()).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-KEYGEN-DETERMINISTIC");
        let (a, _) = keygen();
        let (b, _) = keygen();
        assert!(a.starts_with("age1"));
        assert_ne!(a, b);
    }

    #[test]
    fn helpers() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(plain_name(Some("a.pdf.age")), "a.pdf");
        assert_eq!(plain_name(Some("a.bin")), "a.bin.decrypted");
        assert_eq!(plain_name(None), "decrypted");
        assert!(looks_like_age(b"\n  age-encryption.org/v1\n"));
        assert!(!looks_like_age(b""));
    }

    struct Count(std::sync::atomic::AtomicUsize);
    impl oxi_core::Reporter for Count {
        fn emit(&self, event: oxi_core::Event) {
            if matches!(event, oxi_core::Event::Progress { .. }) {
                self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }

    #[test]
    fn pre_cancelled_encrypt_and_decrypt_return_immediately() {
        let live = ctx(Some("pw"));
        let sealed = encrypt(&live, MESSAGE, json!({ "work_factor": 10 })).unwrap();
        // Work factor 22 would take minutes if the KDF were reached.
        let c = ctx(Some("pw"));
        c.cancel.cancel();
        let start = std::time::Instant::now();
        let e = encrypt(&c, MESSAGE, json!({ "work_factor": 22 })).unwrap_err();
        assert_eq!(e.kind, ErrorKind::Cancelled);
        assert_eq!(e.code, "E-CANCELLED");
        let e = decrypt(&c, sealed.data.to_vec(), None).unwrap_err();
        assert_eq!(e.code, "E-CANCELLED");
        // Generous bound: only proves the work was skipped, never a tight timing.
        assert!(start.elapsed() < std::time::Duration::from_secs(5));
    }

    #[test]
    fn expired_deadline_stops_decrypt_before_kdf() {
        let live = ctx(Some("pw"));
        let sealed = encrypt(&live, MESSAGE, json!({ "work_factor": 10 })).unwrap();
        let mut c = ctx(Some("pw"));
        c.deadline = Some(Arc::new(|| true));
        let e = decrypt(&c, sealed.data.to_vec(), None).unwrap_err();
        assert_eq!(e.code, "E-LIMIT-TIME");
    }

    #[test]
    fn multi_chunk_round_trip_emits_progress() {
        let data: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let count = Arc::new(Count(Default::default()));
        let mut c = ctx(Some("pw"));
        c.reporter = count.clone();
        let sealed = encrypt(&c, &data, json!({ "work_factor": 10 })).unwrap();
        let after_encrypt = count.0.load(std::sync::atomic::Ordering::SeqCst);
        assert!(after_encrypt >= 4, "expected >= 4 progress events");
        let plain = decrypt(&c, sealed.data.to_vec(), None).unwrap();
        assert_eq!(&plain.data[..], &data[..]);
        assert!(count.0.load(std::sync::atomic::Ordering::SeqCst) > after_encrypt);
    }
}
