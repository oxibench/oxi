//! Oxibench: plain text family.
//!
//! Tools that work on the bytes of any text file (`Kind::Any`), so they apply
//! to `.txt` as well as to CSV, JSON or source code:
//!
//! - `text.encoding-detect`: encoding, BOM, confidence and detection method.
//! - `text.encoding-convert`: re-encode. `from` is detected by default, `to` is
//!   UTF-8 by default. **Unmappable-character policy:** with `on_error=fail`
//!   (default) a character the target encoding cannot hold, or a byte sequence
//!   that is malformed in the source encoding, fails the run with
//!   `E-TEXT-UNMAPPABLE` or `E-TEXT-MALFORMED`, naming the line or offset. With
//!   `on_error=replace` unmappable characters become `?` and malformed input
//!   becomes U+FFFD, with warning `W-TEXT-REPLACED`.
//! - `text.line-endings`: convert to LF, CRLF or CR, warning
//!   `W-TEXT-MIXED-ENDINGS` when the input mixed styles. Works on bytes (or
//!   UTF-16 code units), so the rest of the file is untouched.
//! - `text.count`: bytes, characters, grapheme clusters, words and lines.
//! - `text.diff`: a unified diff of two files, as text.
//! - `text.diff-report`: the same comparison as structured data.
//! - `text.normalize`: Unicode normalization (NFC by default), trailing
//!   whitespace trim, final newline fix and tab/space conversion.
//!
//! Tools that rewrite text keep the input's encoding and BOM. Encoding names
//! are WHATWG labels; note that WHATWG treats `latin1` and `iso-8859-1` as
//! windows-1252. UTF-32 is not supported. The `TXT` to document codecs live in
//! the office family.

use oxi_core::Registry;

mod enc;
mod probe;
mod tools;

/// Register this crate's tools and prober.
pub fn register(reg: &mut Registry) {
    tools::register(reg);
    register_prober(reg);
}

/// The text prober alone (encoding and line facts in probe reports), for
/// builds that leave the text tools and their diff engine out.
pub fn register_prober(reg: &mut Registry) {
    reg.add_prober(probe::TextProber);
}
