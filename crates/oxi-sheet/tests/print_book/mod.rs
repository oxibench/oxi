//! A generated business workbook that exercises what Excel prints: number
//! formats, styles, merges, hidden rows and columns, print settings, several
//! sheets (one hidden), formulas with cached values, a long sheet and wide sheets.
#![allow(
    dead_code,
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::type_complexity
)]

use std::fmt::Write as _;
use std::io::{Cursor, Write};

/// Shared-string table.
#[derive(Default)]
pub struct Strings(pub Vec<String>);
impl Strings {
    pub fn id(&mut self, s: &str) -> usize {
        if let Some(i) = self.0.iter().position(|x| x == s) {
            return i;
        }
        self.0.push(s.to_string());
        self.0.len() - 1
    }
}

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Column letters for a 0-based index.
pub fn col(mut i: usize) -> String {
    let mut out = Vec::new();
    loop {
        out.push(b'A' + (i % 26) as u8);
        if i < 26 {
            break;
        }
        i = i / 26 - 1;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

/// One cell's XML.
pub enum V<'a> {
    S(&'a str),
    N(f64),
    F(&'a str, f64),
    B(bool),
    E(&'a str),
    Inline(&'a str),
    /// A shared string with rich runs: raw `<si>` inner XML.
    Rich(&'a str),
    /// A styled empty cell.
    Blank,
}

pub struct SheetW<'s> {
    pub strings: &'s mut Strings,
    pub rich: &'s mut Vec<String>,
    rows: Vec<(u32, String, String)>,
}

impl<'s> SheetW<'s> {
    pub fn new(strings: &'s mut Strings, rich: &'s mut Vec<String>) -> Self {
        Self {
            strings,
            rich,
            rows: Vec::new(),
        }
    }
    /// Start row `r` (1-based) with extra row attributes.
    pub fn row(&mut self, r: u32, attrs: &str) {
        self.rows.push((r, attrs.to_string(), String::new()));
    }
    /// Add a cell to the current row; `c` is a 0-based column.
    pub fn cell(&mut self, c: usize, style: u32, v: V<'_>) {
        let (r, _, body) = self.rows.last_mut().unwrap();
        let rf = format!("{}{}", col(c), r);
        let s = if style > 0 {
            format!(" s=\"{style}\"")
        } else {
            String::new()
        };
        match v {
            V::S(t) => {
                let id = self.strings.id(t);
                let _ = write!(body, r#"<c r="{rf}"{s} t="s"><v>{id}</v></c>"#);
            }
            V::Rich(xml) => {
                self.rich.push(xml.to_string());
                // Rich strings are appended after plain ones; patched in `shared_xml`.
                let id = 1_000_000 + self.rich.len() - 1;
                let _ = write!(body, r#"<c r="{rf}"{s} t="s"><v>{id}</v></c>"#);
            }
            V::N(n) => {
                let _ = write!(body, r#"<c r="{rf}"{s}><v>{n}</v></c>"#);
            }
            V::F(f, n) => {
                let _ = write!(body, r#"<c r="{rf}"{s}><f>{}</f><v>{n}</v></c>"#, esc(f));
            }
            V::B(b) => {
                let _ = write!(body, r#"<c r="{rf}"{s} t="b"><v>{}</v></c>"#, u8::from(b));
            }
            V::E(e) => {
                let _ = write!(body, r#"<c r="{rf}"{s} t="e"><v>{}</v></c>"#, esc(e));
            }
            V::Inline(t) => {
                let _ = write!(
                    body,
                    r#"<c r="{rf}"{s} t="inlineStr"><is><t>{}</t></is></c>"#,
                    esc(t)
                );
            }
            V::Blank => {
                let _ = write!(body, r#"<c r="{rf}"{s}/>"#);
            }
        }
    }
    pub fn sheet_data(&self) -> String {
        let mut out = String::from("<sheetData>");
        for (r, attrs, body) in &self.rows {
            let _ = write!(out, r#"<row r="{r}"{attrs}>{body}</row>"#);
        }
        out.push_str("</sheetData>");
        out
    }
}

const NS: &str = r#"xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;

pub fn worksheet(pre: &str, data: &str, post: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet {NS}>{pre}{data}{post}</worksheet>"#
    )
}

/// Style indexes into `cellXfs`.
pub mod st {
    pub const TITLE: u32 = 1;
    pub const HEAD: u32 = 2;
    pub const USD: u32 = 3;
    pub const PCT: u32 = 4;
    pub const THOUSANDS: u32 = 5;
    pub const ISO_DATE: u32 = 6;
    pub const DATE14: u32 = 7;
    pub const TIME_AMPM: u32 = 8;
    pub const RED_NEG: u32 = 9;
    pub const TEXT: u32 = 10;
    pub const SCI: u32 = 11;
    pub const FRACTION: u32 = 12;
    pub const ELAPSED: u32 = 13;
    pub const WRAP_TOP: u32 = 14;
    pub const INDENT2: u32 = 15;
    pub const ROT45: u32 = 16;
    pub const NOTE: u32 = 17;
    pub const TOTAL: u32 = 18;
    pub const EURO: u32 = 19;
    pub const STACKED: u32 = 20;
    pub const DATETIME: u32 = 21;
    pub const ACCOUNTING: u32 = 22;
    pub const RIGHT_MID: u32 = 23;
    pub const THEME_HEAD: u32 = 24;
    pub const BORDERED: u32 = 25;
    pub const TWO_DP: u32 = 26;
    pub const LEDGER_USD: u32 = 27;
    pub const ROT90: u32 = 28;
}

pub const STYLES: &str = r##"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="6">
<numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/>
<numFmt numFmtId="165" formatCode="0.0%"/>
<numFmt numFmtId="166" formatCode="yyyy\-mm\-dd"/>
<numFmt numFmtId="167" formatCode="#,##0.00;[Red]\(#,##0.00\);&quot;-&quot;"/>
<numFmt numFmtId="168" formatCode="[h]:mm"/>
<numFmt numFmtId="169" formatCode="[$€-407]\ #,##0.00"/>
</numFmts>
<fonts count="5">
<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>
<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
<font><i/><sz val="9"/><color rgb="FFFF0000"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color theme="0"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="6">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor theme="4"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="3">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color indexed="64"/></left><right style="thin"><color indexed="64"/></right><top style="thin"><color indexed="64"/></top><bottom style="thin"><color indexed="64"/></bottom><diagonal/></border>
<border><left/><right/><top style="thin"><color auto="1"/></top><bottom style="double"><color auto="1"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="29">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="18" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="11" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="12" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="168" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" indent="2"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment textRotation="45"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="1" fillId="5" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="169" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" textRotation="255"/></xf>
<xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="44" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment textRotation="90"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"##;

fn summary(strings: &mut Strings, rich: &mut Vec<String>) -> String {
    use st::*;
    let mut w = SheetW::new(strings, rich);
    w.row(1, r#" ht="28" customHeight="1""#);
    w.cell(0, TITLE, V::S("Quarterly Sales Report"));
    for c in 1..6 {
        w.cell(c, TITLE, V::Blank);
    }
    w.row(2, "");
    w.cell(0, NOTE, V::S("Prepared for print testing"));
    w.row(3, r#" ht="30" customHeight="1""#);
    for (c, h) in [
        "Item", "Revenue", "Growth", "Units", "Date", "Ordered", "Secret", "Code", "Euro",
    ]
    .iter()
    .enumerate()
    {
        w.cell(c, HEAD, V::S(h));
    }
    let items: [(&str, f64, f64, f64, f64, f64, &str, f64); 6] = [
        (
            "Widgets", 12345.678, 0.1234, 1234567.0, 45292.0, 0.75, "00123", 1234.5,
        ),
        (
            "Gadgets", -987.5, -0.05, 42.0, 45293.0, 0.5, "00124", -50.25,
        ),
        ("Sprockets", 0.0, 0.0, 0.0, 45294.0, 0.25, "A-77", 0.0),
        (
            "Gizmos (a very long product name that wraps in its cell)",
            1500.0,
            1.5,
            999.0,
            45295.0,
            0.0416666666666667,
            "00125",
            99.99,
        ),
        (
            "Doohickeys",
            2.675,
            0.0005,
            1000.0,
            45296.0,
            0.999988,
            "00126",
            1.005,
        ),
        (
            "Thingamajigs",
            1e6,
            0.33333,
            12.0,
            45297.0,
            0.5,
            "00127",
            1e6,
        ),
    ];
    for (i, (name, rev, g, u, d, t, code, eur)) in items.iter().enumerate() {
        let r = 4 + i as u32;
        // Row 6 is hidden.
        w.row(r, if r == 6 { r#" hidden="1""# } else { "" });
        let style = if name.len() > 20 { WRAP_TOP } else { BORDERED };
        w.cell(0, style, V::S(name));
        w.cell(1, USD, V::N(*rev));
        w.cell(2, PCT, V::N(*g));
        w.cell(3, THOUSANDS, V::N(*u));
        w.cell(4, ISO_DATE, V::N(*d));
        w.cell(5, TIME_AMPM, V::N(*t));
        w.cell(6, 0, V::S("HIDDEN-COL"));
        w.cell(7, TEXT, V::S(code));
        w.cell(8, EURO, V::N(*eur));
        if r == 6 {
            w.cell(9, 0, V::S("HIDDEN-ROW"));
        }
    }
    w.row(10, "");
    w.cell(0, TOTAL, V::S("Total"));
    w.cell(1, TOTAL, V::F("SUM(B4:B9)", 1013863.853));
    w.cell(2, TOTAL, V::Blank);
    w.cell(3, TOTAL, V::F("SUM(D4:D9)", 1236620.0));
    w.row(12, "");
    w.cell(0, THEME_HEAD, V::S("Format"));
    w.cell(1, THEME_HEAD, V::S("Value"));
    w.cell(2, THEME_HEAD, V::S("Excel shows"));
    let rows: Vec<(&str, u32, V<'_>, &str)> = vec![
        ("Red negative", RED_NEG, V::N(-1234.5), "(1,234.50)"),
        ("Zero dash", RED_NEG, V::N(0.0), "-"),
        ("Scientific", SCI, V::N(123456789.0), "1.23E+08"),
        ("Fraction", FRACTION, V::N(1.25), "1 1/4"),
        ("Elapsed", ELAPSED, V::N(1.5), "36:00"),
        ("Date (14)", DATE14, V::N(45292.5), "1/1/2024"),
        ("Date time", DATETIME, V::N(45292.75), "1/1/2024 18:00"),
        ("Accounting", ACCOUNTING, V::N(1234.5), "$ 1,234.50"),
        ("Boolean", 0, V::B(true), "TRUE"),
        ("Error", 0, V::E("#DIV/0!"), "#DIV/0!"),
        ("Rounding", TWO_DP, V::N(2.675), "2.68"),
        ("General", 0, V::N(1234567.891), "1234567.891"),
        ("General float", 0, V::N(0.30000000000000004), "0.3"),
        ("General big", 0, V::N(123456789012.0), "1.23457E+11"),
        ("Formula", TWO_DP, V::F("B23*2", 5.35), "5.35"),
        ("Inline string", 0, V::Inline("inline text"), "inline text"),
        (
            "Rich text",
            0,
            V::Rich(
                r#"<r><rPr><b/><sz val="11"/></rPr><t>Bold</t></r><r><t xml:space="preserve"> and plain</t></r>"#,
            ),
            "Bold and plain",
        ),
    ];
    for (i, (label, style, v, shows)) in rows.into_iter().enumerate() {
        w.row(13 + i as u32, "");
        w.cell(0, 0, V::S(label));
        w.cell(1, style, v);
        w.cell(2, 0, V::S(shows));
    }
    let r = 13 + 17;
    w.row(r, "");
    w.cell(0, INDENT2, V::S("Indented label"));
    w.cell(1, RIGHT_MID, V::S("right"));
    w.row(r + 1, r#" ht="60" customHeight="1""#);
    w.cell(0, ROT45, V::S("Rotated 45"));
    w.cell(1, STACKED, V::S("ABC"));
    w.cell(2, ROT90, V::S("Up 90"));
    let pre = r#"<sheetPr><pageSetUpPr fitToPage="0"/></sheetPr><dimension ref="A1:J31"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="26" customWidth="1"/><col min="2" max="4" width="14" customWidth="1"/><col min="5" max="6" width="12" customWidth="1"/><col min="7" max="7" width="10" hidden="1" customWidth="1"/><col min="8" max="8" width="9" customWidth="1"/><col min="9" max="9" width="13" customWidth="1"/></cols>"#;
    let post = r#"<mergeCells count="1"><mergeCell ref="A1:F1"/></mergeCells><printOptions gridLines="1" horizontalCentered="1"/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="1" orientation="landscape"/><headerFooter><oddHeader>&amp;L&amp;F&amp;C&amp;"-,Bold"Quarterly Report&amp;R&amp;D</oddHeader><oddFooter>&amp;LSheet &amp;A&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter>"#;
    worksheet(pre, &w.sheet_data(), post)
}

fn ledger(strings: &mut Strings, rich: &mut Vec<String>) -> String {
    use st::*;
    let mut w = SheetW::new(strings, rich);
    w.row(1, "");
    for (c, h) in ["Date", "Invoice", "Customer", "Amount", "Tax", "Total"]
        .iter()
        .enumerate()
    {
        w.cell(c, HEAD, V::S(h));
    }
    let customers = ["Acme Ltd", "Globex", "Initech", "Umbrella", "Hooli"];
    for i in 0..150u32 {
        let r = i + 2;
        w.row(r, "");
        w.cell(0, ISO_DATE, V::N(45292.0 + f64::from(i)));
        w.cell(1, BORDERED, V::S(&format!("INV-{:04}", i + 1)));
        let who = if r > 121 {
            "BEYOND-PRINT-AREA"
        } else {
            customers[i as usize % 5]
        };
        w.cell(2, BORDERED, V::S(who));
        let amount = 100.0 + f64::from(i) * 13.37;
        w.cell(3, LEDGER_USD, V::N(amount));
        let tax = (amount * 0.2 * 100.0).round() / 100.0;
        w.cell(4, LEDGER_USD, V::F(&format!("D{r}*0.2"), tax));
        w.cell(5, LEDGER_USD, V::F(&format!("D{r}+E{r}"), amount + tax));
    }
    let pre = r#"<dimension ref="A1:F151"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="12" customWidth="1"/><col min="2" max="2" width="11" customWidth="1"/><col min="3" max="3" width="20" customWidth="1"/><col min="4" max="6" width="13" customWidth="1"/></cols>"#;
    let post = r#"<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="portrait"/><headerFooter><oddFooter>&amp;CPage &amp;P of &amp;N</oddFooter></headerFooter><rowBreaks count="1" manualBreakCount="1"><brk id="60" max="16383" man="1"/></rowBreaks>"#;
    worksheet(pre, &w.sheet_data(), post)
}

fn wide(strings: &mut Strings, rich: &mut Vec<String>, fit: bool) -> String {
    use st::*;
    let mut w = SheetW::new(strings, rich);
    let rows = if fit { 20 } else { 60 };
    w.row(1, "");
    w.cell(0, HEAD, V::S("Region"));
    for c in 1..26 {
        w.cell(c, HEAD, V::S(&format!("Month {c}")));
    }
    for r in 2..=rows {
        w.row(r, "");
        w.cell(0, BORDERED, V::S(&format!("Region {}", r - 1)));
        for c in 1..26 {
            w.cell(c, LEDGER_USD, V::N(f64::from(r) * 1000.0 + c as f64 * 10.5));
        }
    }
    let pre_pr = if fit {
        r#"<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>"#
    } else {
        ""
    };
    let pre = format!(
        r#"{pre_pr}<sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="12" customWidth="1"/><col min="2" max="26" width="12" customWidth="1"/></cols>"#
    );
    let setup = if fit {
        r#"<pageSetup paperSize="1" orientation="landscape" fitToWidth="1" fitToHeight="0"/>"#
    } else {
        r#"<pageSetup paperSize="1" orientation="portrait"/>"#
    };
    let post = format!(
        r#"<printOptions gridLines="{}"/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>{setup}"#,
        u8::from(!fit)
    );
    worksheet(&pre, &w.sheet_data(), &post)
}

fn hidden(strings: &mut Strings, rich: &mut Vec<String>) -> String {
    let mut w = SheetW::new(strings, rich);
    w.row(1, "");
    w.cell(0, 0, V::S("HIDDEN-SHEET"));
    worksheet("", &w.sheet_data(), "")
}

fn shared_xml(strings: &Strings, rich: &[String]) -> String {
    let mut out = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{0}" uniqueCount="{0}">"#,
        strings.0.len() + rich.len()
    );
    for s in &strings.0 {
        let _ = write!(out, r#"<si><t xml:space="preserve">{}</t></si>"#, esc(s));
    }
    for r in rich {
        let _ = write!(out, "<si>{r}</si>");
    }
    out.push_str("</sst>");
    out
}

/// Rich-string placeholders (`1_000_000 + i`) become real indexes.
fn patch_rich(sheet: String, plain: usize) -> String {
    let mut out = sheet;
    for i in (0..16).rev() {
        out = out.replace(
            &format!("<v>{}</v>", 1_000_000 + i),
            &format!("<v>{}</v>", plain + i),
        );
    }
    out
}

pub fn zip(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in parts {
        w.start_file(
            *name,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet5.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>"#;

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;

const WB_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet5.xml"/><Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#;

fn workbook_xml(date1904: bool) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook {NS}><workbookPr{}/><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Ledger" sheetId="2" r:id="rId2"/><sheet name="Wide" sheetId="3" r:id="rId3"/><sheet name="Wide Fit" sheetId="4" r:id="rId4"/><sheet name="Secret" sheetId="5" state="hidden" r:id="rId5"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="1">Ledger!$A$1:$F$121</definedName><definedName name="_xlnm.Print_Titles" localSheetId="1">Ledger!$1:$1</definedName><definedName name="_xlnm.Print_Titles" localSheetId="2">Wide!$A:$A,Wide!$1:$1</definedName></definedNames></workbook>"#,
        if date1904 { r#" date1904="1""# } else { "" }
    )
}

/// The whole test workbook as XLSX bytes.
pub fn book() -> Vec<u8> {
    let mut strings = Strings::default();
    let mut rich = Vec::new();
    let s1 = summary(&mut strings, &mut rich);
    let s2 = ledger(&mut strings, &mut rich);
    let s3 = wide(&mut strings, &mut rich, false);
    let s4 = wide(&mut strings, &mut rich, true);
    let s5 = hidden(&mut strings, &mut rich);
    let plain = strings.0.len();
    let s1 = patch_rich(s1, plain);
    let shared = shared_xml(&strings, &rich);
    let wb = workbook_xml(false);
    zip(&[
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", wb.as_bytes()),
        ("xl/_rels/workbook.xml.rels", WB_RELS.as_bytes()),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/sharedStrings.xml", shared.as_bytes()),
        ("xl/worksheets/sheet1.xml", s1.as_bytes()),
        ("xl/worksheets/sheet2.xml", s2.as_bytes()),
        ("xl/worksheets/sheet3.xml", s3.as_bytes()),
        ("xl/worksheets/sheet4.xml", s4.as_bytes()),
        ("xl/worksheets/sheet5.xml", s5.as_bytes()),
    ])
}

/// A one-sheet workbook from raw worksheet XML, with the book's styles, and
/// optional `definedNames` XML and shared strings.
pub fn one_sheet(sheet_xml: &str, defined_names: &str, shared: &[&str], date1904: bool) -> Vec<u8> {
    let mut strings = Strings::default();
    for s in shared {
        strings.id(s);
    }
    let shared = shared_xml(&strings, &[]);
    let wb = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook {NS}><workbookPr{}/><sheets><sheet name="Only" sheetId="1" r:id="rId1"/></sheets>{defined_names}</workbook>"#,
        if date1904 { r#" date1904="1""# } else { "" }
    );
    zip(&[
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", wb.as_bytes()),
        ("xl/_rels/workbook.xml.rels", WB_RELS.as_bytes()),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/sharedStrings.xml", shared.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet_xml.as_bytes()),
    ])
}
