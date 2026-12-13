//! `fonts::closest_family`: which bundled family stands in for a document font.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_render::fonts::closest_family;

#[test]
fn metric_compatible_substitutes_win() {
    assert_eq!(closest_family("Calibri"), "Carlito");
    assert_eq!(closest_family("Calibri Light"), "Carlito");
    assert_eq!(closest_family("Cambria"), "Caladea");
    assert_eq!(closest_family("Times New Roman"), "Liberation Serif");
    assert_eq!(closest_family("Arial"), "Liberation Sans");
    assert_eq!(closest_family("Courier New"), "Liberation Mono");
}

#[test]
fn bundled_families_map_to_themselves() {
    assert_eq!(closest_family("carlito"), "Carlito");
    assert_eq!(closest_family("  Liberation   Serif "), "Liberation Serif");
}

#[test]
fn unknown_fonts_keep_their_kind() {
    for serif in [
        "Georgia",
        "Garamond",
        "Book Antiqua",
        "Palatino Linotype",
        "Constantia",
        "Baskerville Old Face",
        "SimSun",
    ] {
        assert_eq!(closest_family(serif), "Liberation Serif", "{serif}");
    }
    for mono in ["Consolas", "Menlo", "Lucida Console", "Fira Code"] {
        assert_eq!(closest_family(mono), "Liberation Mono", "{mono}");
    }
    for sans in [
        "Aptos",
        "Segoe UI",
        "Century Gothic",
        "Verdana",
        "Noto Sans",
        "Microsoft Sans Serif",
    ] {
        assert_eq!(closest_family(sans), "Liberation Sans", "{sans}");
    }
}

#[test]
fn hostile_names_do_not_panic() {
    for name in [
        "",
        " ",
        "\u{0}\u{feff}",
        &"x".repeat(100_000),
        "\"'\"",
        "ＭＳ 明朝",
    ] {
        let f = closest_family(name);
        assert!(!f.is_empty());
    }
}
