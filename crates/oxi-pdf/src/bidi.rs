//! Visual-to-logical reordering of extracted lines.
//!
//! PDF glyphs sit at positions, and extraction reads them left to right, so
//! Arabic and Hebrew come out in visual order ("ةحفص" for "صفحة"). Running
//! the Unicode bidi algorithm over a visual line and reordering it once more
//! restores logical order for the common cases: RTL text with embedded
//! numbers, and LTR words inside RTL lines or the reverse. Lines without RTL
//! characters are returned unchanged.

use unicode_bidi::{BidiClass, BidiInfo, Level, bidi_class};

fn is_rtl(c: char) -> bool {
    matches!(bidi_class(c), BidiClass::R | BidiClass::AL)
}

/// One line (no newlines) in logical order.
pub(crate) fn logical_line(line: &str) -> String {
    let rtl = line.chars().filter(|&c| is_rtl(c)).count();
    if rtl == 0 {
        return line.to_string();
    }
    let ltr = line
        .chars()
        .filter(|&c| bidi_class(c) == BidiClass::L)
        .count();
    // The paragraph direction is the one most of its strong letters have;
    // on a tie, the leftmost strong letter's (an LTR line starts there).
    let leftmost_rtl = line
        .chars()
        .find(|&c| is_rtl(c) || bidi_class(c) == BidiClass::L)
        .is_some_and(is_rtl);
    let base = if rtl > ltr || (rtl == ltr && leftmost_rtl) {
        Level::rtl()
    } else {
        Level::ltr()
    };
    let info = BidiInfo::new(line, Some(base));
    let Some(para) = info.paragraphs.first() else {
        return line.to_string();
    };
    info.reorder_line(para, para.range.clone()).into_owned()
}

/// Every line of `text` in logical order.
pub(crate) fn logical_text(text: &str) -> String {
    if !text.chars().any(is_rtl) {
        return text.to_string();
    }
    text.split('\n')
        .map(logical_line)
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::panic)]
mod tests {
    use super::*;

    fn visual(s: &str) -> String {
        s.chars().rev().collect()
    }

    #[test]
    fn arabic_and_hebrew_come_back_in_logical_order() {
        assert_eq!(logical_line(&visual("صفحة")), "صفحة");
        assert_eq!(logical_line(&visual("שלום עולם")), "שלום עולם");
        // "صفحة 12" in an RTL line is drawn as "12 ةحفص".
        assert_eq!(logical_line(&format!("12 {}", visual("صفحة"))), "صفحة 12");
        // An English word inside an Arabic line keeps its own order.
        let line = format!("PDF {}", visual("ملف من"));
        assert_eq!(logical_line(&line), "ملف من PDF");
    }

    #[test]
    fn ltr_lines_are_untouched() {
        for s in [
            "Hello, world (1)",
            "",
            "  tabs\tand  spaces ",
            "Ünïcödé – 3.14",
        ] {
            assert_eq!(logical_line(s), s);
            assert_eq!(logical_text(s), s);
        }
        // An Arabic word inside an English line.
        let line = format!("Page {} one", visual("صفحة"));
        assert_eq!(logical_line(&line), "Page صفحة one");
    }

    #[test]
    fn hostile_mixtures_do_not_panic() {
        let s: String = "\u{202E}\u{2067}א\u{2069}b\u{200F}\u{0}ة1\u{202C}"
            .chars()
            .cycle()
            .take(5000)
            .collect();
        let out = logical_text(&s);
        assert!(!out.is_empty());
    }
}
