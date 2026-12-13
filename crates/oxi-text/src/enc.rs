//! Encoding detection, decoding and encoding.
//!
//! Detection order: byte-order mark; a UTF-16 pattern of NUL bytes (ASCII text
//! in UTF-16 without a BOM); valid UTF-8; otherwise `chardetng`'s guess.
//! UTF-16 is decoded by `encoding_rs` and encoded here (`encoding_rs` only
//! decodes it). UTF-32 is recognised by its BOM but not supported.

use encoding_rs::{DecoderResult, EncoderResult, Encoding, UTF_8, UTF_16BE, UTF_16LE};
use oxi_core::{OxiError, Result};

/// A text encoding we can decode and encode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Enc(pub &'static Encoding);

impl Enc {
    pub(crate) fn name(self) -> &'static str {
        self.0.name()
    }
    pub(crate) fn is_utf16(self) -> bool {
        self.0 == UTF_16LE || self.0 == UTF_16BE
    }
    /// Byte-order mark of this encoding, for the encodings that have one.
    pub(crate) fn bom(self) -> &'static [u8] {
        if self.0 == UTF_8 {
            b"\xEF\xBB\xBF"
        } else if self.0 == UTF_16LE {
            b"\xFF\xFE"
        } else if self.0 == UTF_16BE {
            b"\xFE\xFF"
        } else {
            b""
        }
    }
}

/// Look an encoding up by WHATWG label (`utf-8`, `latin1`, `shift_jis`, `utf-16be`).
/// Note that WHATWG maps `latin1` and `iso-8859-1` to windows-1252.
pub(crate) fn by_label(label: &str) -> Result<Enc> {
    let l = label.trim().to_ascii_lowercase();
    if l.starts_with("utf-32") || l.starts_with("utf32") {
        return Err(utf32_unsupported());
    }
    Encoding::for_label(l.as_bytes())
        .filter(|e| *e != encoding_rs::REPLACEMENT)
        .map(Enc)
        .ok_or_else(|| {
            OxiError::usage("E-TEXT-ENCODING-UNKNOWN", format!("unknown encoding `{label}`"))
                .with_hint("use a WHATWG label such as utf-8, utf-16le, windows-1252, shift_jis, gbk or iso-8859-2")
        })
}

fn utf32_unsupported() -> OxiError {
    OxiError::unsupported(
        "E-TEXT-ENCODING-UNSUPPORTED",
        "UTF-32 text is not supported",
    )
}

/// What detection found.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Detected {
    pub enc: Enc,
    /// Length of the BOM at the start of the input, 0 when none.
    pub bom_len: usize,
    /// 0.0 to 1.0.
    pub confidence: f32,
    /// `bom`, `empty`, `ascii`, `utf8`, `utf16-pattern` or `statistical`.
    pub method: &'static str,
}

/// Detect the encoding of `bytes`.
pub(crate) fn detect(bytes: &[u8]) -> Result<Detected> {
    if bytes.starts_with(b"\xFF\xFE\x00\x00") || bytes.starts_with(b"\x00\x00\xFE\xFF") {
        return Err(utf32_unsupported());
    }
    if let Some((enc, bom_len)) = Encoding::for_bom(bytes) {
        return Ok(Detected {
            enc: Enc(enc),
            bom_len,
            confidence: 1.0,
            method: "bom",
        });
    }
    if bytes.is_empty() {
        return Ok(Detected {
            enc: Enc(UTF_8),
            bom_len: 0,
            confidence: 1.0,
            method: "empty",
        });
    }
    if let Some(enc) = utf16_pattern(bytes) {
        return Ok(Detected {
            enc: Enc(enc),
            bom_len: 0,
            confidence: 0.9,
            method: "utf16-pattern",
        });
    }
    if std::str::from_utf8(bytes).is_ok() {
        let ascii = bytes.is_ascii();
        return Ok(Detected {
            enc: Enc(UTF_8),
            bom_len: 0,
            // Pure ASCII is equally valid in every ASCII-compatible encoding.
            confidence: if ascii { 1.0 } else { 0.99 },
            method: if ascii { "ascii" } else { "utf8" },
        });
    }
    let mut det = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    det.feed(bytes, true);
    let enc = det.guess(None, chardetng::Utf8Detection::Allow);
    // Confidence: whether the guess decodes cleanly, and how much evidence there is.
    let (_, had_errors) = enc.decode_without_bom_handling(bytes);
    let non_ascii = bytes.iter().filter(|b| !b.is_ascii()).count();
    let confidence = if had_errors {
        0.2
    } else if non_ascii >= 32 {
        0.8
    } else {
        0.5
    };
    Ok(Detected {
        enc: Enc(enc),
        bom_len: 0,
        confidence,
        method: "statistical",
    })
}

/// UTF-16 without BOM: mostly-ASCII text leaves a NUL in every other byte.
fn utf16_pattern(bytes: &[u8]) -> Option<&'static Encoding> {
    if bytes.len() < 4 || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let sample = bytes.get(..bytes.len().min(4096))?;
    let pairs = sample.len() / 2;
    let (mut even, mut odd) = (0usize, 0usize);
    for [a, b] in sample.as_chunks::<2>().0 {
        even += usize::from(*a == 0);
        odd += usize::from(*b == 0);
    }
    let enc = if odd * 10 >= pairs * 4 && even * 20 <= pairs {
        UTF_16LE
    } else if even * 10 >= pairs * 4 && odd * 20 <= pairs {
        UTF_16BE
    } else {
        return None;
    };
    let (_, had_errors) = enc.decode_without_bom_handling(bytes);
    (!had_errors).then_some(enc)
}

/// Byte offset of the first malformed sequence, if any.
pub(crate) fn first_malformed(enc: Enc, bytes: &[u8]) -> Option<usize> {
    let mut decoder = enc.0.new_decoder_without_bom_handling();
    let mut out = String::with_capacity(
        decoder
            .max_utf8_buffer_length_without_replacement(bytes.len())
            .unwrap_or(bytes.len().saturating_mul(3)),
    );
    let mut read_total = 0usize;
    loop {
        let rest = bytes.get(read_total..).unwrap_or_default();
        let (result, read) = decoder.decode_to_string_without_replacement(rest, &mut out, true);
        read_total += read;
        match result {
            DecoderResult::InputEmpty => return None,
            DecoderResult::Malformed(bad, after) => {
                return Some(read_total.saturating_sub(usize::from(bad) + usize::from(after)));
            }
            DecoderResult::OutputFull => {
                out.reserve(rest.len().saturating_mul(3).max(16));
            }
        }
    }
}

/// Decode `bytes` (BOM excluded by the caller). With `strict`, malformed input
/// fails with `E-TEXT-MALFORMED`; otherwise it becomes U+FFFD and the second
/// value is true.
pub(crate) fn decode(enc: Enc, bytes: &[u8], strict: bool) -> Result<(String, bool)> {
    let (text, had_errors) = enc.0.decode_without_bom_handling(bytes);
    if had_errors && strict {
        let at = first_malformed(enc, bytes).unwrap_or(0);
        return Err(OxiError::corrupt(
            "E-TEXT-MALFORMED",
            format!(
                "the input is not valid {} (first bad byte at offset {at})",
                enc.name()
            ),
        )
        .with_hint("name the right encoding with --from, or pass --on-error replace")
        .at_offset(at as u64));
    }
    Ok((text.into_owned(), had_errors))
}

/// Encode text. With `replace`, characters the encoding cannot hold become `?`
/// (the count is returned); otherwise they fail with `E-TEXT-UNMAPPABLE`.
pub(crate) fn encode(enc: Enc, text: &str, replace: bool, bom: bool) -> Result<(Vec<u8>, u64)> {
    let mut out = Vec::with_capacity(text.len() + 3);
    if bom {
        out.extend_from_slice(enc.bom());
    }
    if enc.0 == UTF_8 {
        out.extend_from_slice(text.as_bytes());
        return Ok((out, 0));
    }
    if enc.is_utf16() {
        let le = enc.0 == UTF_16LE;
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if le {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        return Ok((out, 0));
    }
    let mut encoder = enc.0.new_encoder();
    let mut replaced = 0u64;
    let mut src = text;
    let mut consumed = 0usize;
    loop {
        let need = encoder
            .max_buffer_length_from_utf8_without_replacement(src.len())
            .unwrap_or(src.len().saturating_mul(4))
            .max(16);
        out.reserve(need);
        let (result, read) =
            encoder.encode_from_utf8_to_vec_without_replacement(src, &mut out, true);
        consumed += read;
        src = src.get(read..).unwrap_or_default();
        match result {
            EncoderResult::InputEmpty => return Ok((out, replaced)),
            EncoderResult::OutputFull => {}
            EncoderResult::Unmappable(c) => {
                if !replace {
                    let at = consumed.saturating_sub(c.len_utf8());
                    let line = text.get(..at).map_or(1, |s| s.matches('\n').count() + 1);
                    return Err(OxiError::corrupt(
                        "E-TEXT-UNMAPPABLE",
                        format!(
                            "character {c:?} (U+{:04X}) on line {line} cannot be written in {}",
                            c as u32,
                            enc.name()
                        ),
                    )
                    .with_hint("pass --on-error replace to write `?` instead, or choose an encoding such as utf-8"));
                }
                replaced += 1;
                out.push(b'?');
            }
        }
    }
}

/// Decode a whole file: detect, skip the BOM, decode leniently.
pub(crate) struct Decoded {
    pub det: Detected,
    pub text: String,
    pub had_errors: bool,
}

pub(crate) fn decode_auto(bytes: &[u8]) -> Result<Decoded> {
    let det = detect(bytes)?;
    let body = bytes.get(det.bom_len..).unwrap_or_default();
    let (text, had_errors) = decode(det.enc, body, false)?;
    Ok(Decoded {
        det,
        text,
        had_errors,
    })
}
