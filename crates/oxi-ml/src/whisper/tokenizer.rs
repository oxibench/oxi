//! Whisper's byte-level BPE vocabulary, read from a Hugging Face
//! `tokenizer.json`. Only decoding is needed: ids to text.

use oxi_core::{OxiError, Result};
use serde_json::Value as Json;

/// Largest token id accepted from a vocabulary file.
const MAX_VOCAB: usize = 1 << 20;

fn bad(message: impl Into<String>) -> OxiError {
    OxiError::corrupt("E-ML-TOKENIZER", message)
        .with_hint("use the tokenizer.json that belongs to the Whisper model")
}

/// Token ids the decoder loop needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Specials {
    pub eot: u32,
    pub sot: u32,
    pub translate: u32,
    pub transcribe: u32,
    pub sot_prev: u32,
    pub no_timestamps: u32,
    /// `<|0.00|>`; timestamps run from here to `ts_last` in 20 ms steps.
    pub ts_first: u32,
    pub ts_last: u32,
}

pub(crate) struct Tokenizer {
    /// Token text by id, in GPT-2 byte-level form; `None` for unused ids.
    pieces: Vec<Option<String>>,
    /// Ids that never appear in transcript text.
    special: Vec<bool>,
    pub specials: Specials,
    /// `(id, code)` of every language token, such as `(50259, "en")`.
    pub languages: Vec<(u32, String)>,
}

impl Tokenizer {
    pub(crate) fn from_json(bytes: &[u8]) -> Result<Self> {
        let root: Json = serde_json::from_slice(bytes)
            .map_err(|e| bad(format!("tokenizer.json is not valid JSON: {e}")))?;
        let vocab = root
            .get("model")
            .and_then(|m| m.get("vocab"))
            .and_then(Json::as_object)
            .ok_or_else(|| bad("tokenizer.json has no model.vocab object"))?;
        let mut pieces: Vec<Option<String>> = Vec::new();
        let mut special: Vec<bool> = Vec::new();
        let mut put = |id: u64, text: &str, is_special: bool| -> Result<()> {
            let id = usize::try_from(id)
                .ok()
                .filter(|i| *i < MAX_VOCAB)
                .ok_or_else(|| bad(format!("token id {id} is out of range")))?;
            if pieces.len() <= id {
                pieces.resize(id + 1, None);
                special.resize(id + 1, false);
            }
            if let (Some(p), Some(s)) = (pieces.get_mut(id), special.get_mut(id)) {
                *p = Some(text.to_string());
                *s = is_special;
            }
            Ok(())
        };
        for (text, id) in vocab {
            let id = id
                .as_u64()
                .ok_or_else(|| bad(format!("vocab entry `{text}` has no integer id")))?;
            put(id, text, false)?;
        }
        if let Some(added) = root.get("added_tokens").and_then(Json::as_array) {
            for tok in added {
                let (Some(id), Some(text)) = (
                    tok.get("id").and_then(Json::as_u64),
                    tok.get("content").and_then(Json::as_str),
                ) else {
                    return Err(bad("an added token has no id or content"));
                };
                // Every `<|...|>` token is control, including timestamps.
                let control = text.starts_with("<|") && text.ends_with("|>");
                put(id, text, control)?;
            }
        }
        let find = |name: &str| -> Result<u32> {
            pieces
                .iter()
                .position(|p| p.as_deref() == Some(name))
                .and_then(|i| u32::try_from(i).ok())
                .ok_or_else(|| bad(format!("tokenizer.json has no `{name}` token")))
        };
        let specials = Specials {
            eot: find("<|endoftext|>")?,
            sot: find("<|startoftranscript|>")?,
            translate: find("<|translate|>")?,
            transcribe: find("<|transcribe|>")?,
            sot_prev: find("<|startofprev|>")?,
            no_timestamps: find("<|notimestamps|>")?,
            ts_first: find("<|0.00|>")?,
            ts_last: find("<|30.00|>")?,
        };
        if specials.ts_last.checked_sub(specials.ts_first) != Some(1_500) {
            return Err(bad("the timestamp tokens are not 1501 consecutive ids"));
        }
        if specials.translate <= specials.sot {
            return Err(bad(
                "the language tokens are not between <|startoftranscript|> and <|translate|>",
            ));
        }
        let mut languages = Vec::new();
        for id in specials.sot + 1..specials.translate {
            let text = pieces
                .get(id as usize)
                .and_then(|p| p.as_deref())
                .ok_or_else(|| bad(format!("language token {id} is missing")))?;
            let code = text
                .strip_prefix("<|")
                .and_then(|t| t.strip_suffix("|>"))
                .filter(|c| (2..=8).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_lowercase()))
                .ok_or_else(|| bad(format!("token {id} (`{text}`) is not a language code")))?;
            languages.push((id, code.to_string()));
        }
        Ok(Self {
            pieces,
            special,
            specials,
            languages,
        })
    }

    pub(crate) fn language_id(&self, code: &str) -> Option<u32> {
        self.languages
            .iter()
            .find(|(_, c)| c == code)
            .map(|(id, _)| *id)
    }

    pub(crate) fn language_code(&self, id: u32) -> Option<&str> {
        self.languages
            .iter()
            .find(|(i, _)| *i == id)
            .map(|(_, c)| c.as_str())
    }

    pub(crate) fn is_timestamp(&self, id: u32) -> bool {
        (self.specials.ts_first..=self.specials.ts_last).contains(&id)
    }

    /// Text of `ids`, skipping control tokens. Bytes that are not UTF-8 are
    /// replaced with U+FFFD.
    pub(crate) fn decode(&self, ids: &[u32]) -> String {
        let mut bytes = Vec::new();
        for &id in ids {
            let i = id as usize;
            if self.special.get(i).copied().unwrap_or(true) {
                continue;
            }
            if let Some(Some(piece)) = self.pieces.get(i) {
                for ch in piece.chars() {
                    match unicode_to_byte(ch) {
                        Some(b) => bytes.push(b),
                        // Not byte-level form (should not happen): keep it.
                        None => bytes.extend_from_slice(ch.encode_utf8(&mut [0; 4]).as_bytes()),
                    }
                }
            }
        }
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

/// Inverse of GPT-2's `bytes_to_unicode`: printable Latin-1 bytes map to
/// themselves, and the other 68 bytes map to U+0100.. in byte order.
pub(crate) fn unicode_to_byte(ch: char) -> Option<u8> {
    let c = ch as u32;
    let direct = |b: u32| {
        (0x21..=0x7E).contains(&b) || (0xA1..=0xAC).contains(&b) || (0xAE..=0xFF).contains(&b)
    };
    if c <= 0xFF {
        return if direct(c) {
            u8::try_from(c).ok()
        } else {
            None
        };
    }
    let n = c.checked_sub(0x100)?;
    // The n-th byte (in order) that is not direct.
    let mut seen = 0u32;
    for b in 0u32..=0xFF {
        if !direct(b) {
            if seen == n {
                return u8::try_from(b).ok();
            }
            seen += 1;
        }
    }
    None
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    /// GPT-2's forward table, written out independently.
    fn bytes_to_unicode() -> Vec<(u8, char)> {
        let mut bs: Vec<u32> = (0x21..=0x7E)
            .chain(0xA1..=0xAC)
            .chain(0xAE..=0xFF)
            .collect();
        let mut cs = bs.clone();
        let mut n = 0;
        for b in 0..=255u32 {
            if !bs.contains(&b) {
                bs.push(b);
                cs.push(256 + n);
                n += 1;
            }
        }
        bs.iter()
            .zip(&cs)
            .map(|(b, c)| (*b as u8, char::from_u32(*c).unwrap()))
            .collect()
    }

    #[test]
    fn byte_table_inverts_gpt2() {
        let table = bytes_to_unicode();
        assert_eq!(table.len(), 256);
        for (b, c) in table {
            assert_eq!(unicode_to_byte(c), Some(b), "{c:?}");
        }
        assert_eq!(unicode_to_byte('Ġ'), Some(b' '));
        assert_eq!(unicode_to_byte('Ċ'), Some(b'\n'));
        assert_eq!(unicode_to_byte('\u{0200}'), None);
    }

    pub(crate) fn tiny_json() -> serde_json::Value {
        let mut added = vec![
            json!({"id": 10, "content": "<|endoftext|>"}),
            json!({"id": 11, "content": "<|startoftranscript|>"}),
            json!({"id": 12, "content": "<|en|>"}),
            json!({"id": 13, "content": "<|de|>"}),
            json!({"id": 14, "content": "<|translate|>"}),
            json!({"id": 15, "content": "<|transcribe|>"}),
            json!({"id": 16, "content": "<|startofprev|>"}),
            json!({"id": 17, "content": "<|notimestamps|>"}),
        ];
        for i in 0..=1500u32 {
            added.push(json!({"id": 18 + i, "content": format!("<|{:.2}|>", f64::from(i) * 0.02)}));
        }
        json!({
            "model": {"type": "BPE", "vocab": {
                "Hello": 0, "Ġworld": 1, "!": 2, "Ġcaf": 3, "Ã©": 4, "ĠâĢ": 5, "ľ": 6
            }},
            "added_tokens": added,
        })
    }

    #[test]
    fn decodes_byte_level_pieces_and_skips_control_tokens() {
        let bytes = serde_json::to_vec(&tiny_json()).unwrap();
        let t = Tokenizer::from_json(&bytes).unwrap();
        assert_eq!(t.specials.sot, 11);
        assert_eq!(t.specials.ts_first, 18);
        assert_eq!(t.specials.ts_last, 1518);
        assert_eq!(t.languages, vec![(12, "en".into()), (13, "de".into())]);
        assert_eq!(t.language_id("de"), Some(13));
        assert_eq!(t.language_code(12), Some("en"));
        assert_eq!(t.decode(&[11, 12, 15, 18, 0, 1, 2, 30, 10]), "Hello world!");
        // "é" is two byte-level characters; "“" is three bytes over two pieces.
        assert_eq!(t.decode(&[3, 4]), " café");
        assert_eq!(t.decode(&[5, 6]), " \u{201C}");
        // A piece cut mid-character becomes U+FFFD, not a panic.
        assert_eq!(t.decode(&[5]), " \u{FFFD}");
        // Unknown ids are skipped.
        assert_eq!(t.decode(&[999_999, 0]), "Hello");
    }

    #[test]
    fn broken_vocabularies_are_errors() {
        assert!(Tokenizer::from_json(b"not json").is_err());
        assert!(Tokenizer::from_json(b"{}").is_err());
        let mut j = tiny_json();
        j["model"]["vocab"]["huge"] = json!(u64::MAX);
        assert!(Tokenizer::from_json(&serde_json::to_vec(&j).unwrap()).is_err());
        let mut j = tiny_json();
        j["model"]["vocab"]["neg"] = json!(-1);
        assert!(Tokenizer::from_json(&serde_json::to_vec(&j).unwrap()).is_err());
        // Missing timestamps.
        let mut j = tiny_json();
        j["added_tokens"].as_array_mut().unwrap().truncate(20);
        let err = Tokenizer::from_json(&serde_json::to_vec(&j).unwrap())
            .err()
            .unwrap();
        assert_eq!(err.code, "E-ML-TOKENIZER");
        // A non-language token between SOT and translate.
        let mut j = tiny_json();
        j["added_tokens"][2] = json!({"id": 12, "content": "<|EN!|>"});
        assert!(Tokenizer::from_json(&serde_json::to_vec(&j).unwrap()).is_err());
    }
}
