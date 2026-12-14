//! Excel number formats: how a cell value is shown.
//!
//! Implements the parts of the format language business sheets use: up to four
//! sections (positive; negative; zero; text) with `[Red]`-style colours and
//! `[>100]` conditions, digit placeholders `0 # ?`, thousands separators and
//! `,` scaling, `%`, scientific `E+`, fractions `# ?/?`, literals (`"..."`,
//! `\x`, `[$€-407]`), `_x` padding, `*x` fill, dates and times including
//! elapsed `[h]:mm`, both date systems, and `General`.
//!
//! Numbers are rounded the way Excel rounds: to 15 significant digits first,
//! then half away from zero at the shown precision, so `2.675` with `0.00`
//! shows `2.68`.

use crate::table::civil_from_days;
use oxi_core::ir::Color;

/// What a formatted value looks like.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Shown {
    pub text: String,
    /// A `[Red]`-style colour from the format.
    pub color: Option<Color>,
}

impl Shown {
    fn plain(text: String) -> Self {
        Self { text, color: None }
    }
}

/// Width of one digit, used for `?` and `_x` padding.
const FIGURE_SPACE: char = '\u{2007}';
/// Longest output kept; Excel cells hold at most 32,767 characters.
const MAX_OUT: usize = 32_767;
/// Excel refuses number format codes longer than 255 characters.
pub(crate) const MAX_CODE_CHARS: usize = 255;

/// Whether `code` is within Excel's length limit. Longer codes print as
/// General; the reader warns and replaces them, this is the backstop.
fn code_ok(code: &str) -> bool {
    // Four bytes per character at most: a cheap bound before counting.
    code.len() <= MAX_CODE_CHARS
        || (code.len() <= MAX_CODE_CHARS * 4 && code.chars().count() <= MAX_CODE_CHARS)
}

/// Format code of a built-in number format id (en-US).
pub(crate) fn builtin(id: u32) -> Option<&'static str> {
    Some(match id {
        0 => "General",
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        5 => "\"$\"#,##0_);\\(\"$\"#,##0\\)",
        6 => "\"$\"#,##0_);[Red]\\(\"$\"#,##0\\)",
        7 => "\"$\"#,##0.00_);\\(\"$\"#,##0.00\\)",
        8 => "\"$\"#,##0.00_);[Red]\\(\"$\"#,##0.00\\)",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        12 => "# ?/?",
        13 => "# ??/??",
        14 => "m/d/yyyy",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        22 => "m/d/yyyy h:mm",
        // East Asian date formats: shown as the short date.
        27..=31 | 34..=36 | 50..=58 => "m/d/yyyy",
        32 | 33 => "h:mm:ss",
        37 => "#,##0_);(#,##0)",
        38 => "#,##0_);[Red](#,##0)",
        39 => "#,##0.00_);(#,##0.00)",
        40 => "#,##0.00_);[Red](#,##0.00)",
        41 => "_(* #,##0_);_(* \\(#,##0\\);_(* \"-\"_);_(@_)",
        42 => "_(\"$\"* #,##0_);_(\"$\"* \\(#,##0\\);_(\"$\"* \"-\"_);_(@_)",
        43 => "_(* #,##0.00_);_(* \\(#,##0.00\\);_(* \"-\"??_);_(@_)",
        44 => "_(\"$\"* #,##0.00_);_(\"$\"* \\(#,##0.00\\);_(\"$\"* \"-\"??_);_(@_)",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mm:ss.0",
        48 => "##0.0E+0",
        49 => "@",
        _ => return None,
    })
}

/// Excel's 56-colour legacy palette, `indexed` 8 to 63.
pub(crate) const PALETTE: [u32; 56] = [
    0x000000, 0xFFFFFF, 0xFF0000, 0x00FF00, 0x0000FF, 0xFFFF00, 0xFF00FF, 0x00FFFF, 0x800000,
    0x008000, 0x000080, 0x808000, 0x800080, 0x008080, 0xC0C0C0, 0x808080, 0x9999FF, 0x993366,
    0xFFFFCC, 0xCCFFFF, 0x660066, 0xFF8080, 0x0066CC, 0xCCCCFF, 0x000080, 0xFF00FF, 0xFFFF00,
    0x00FFFF, 0x800080, 0x800000, 0x008080, 0x0000FF, 0x00CCFF, 0xCCFFFF, 0xCCFFCC, 0xFFFF99,
    0x99CCFF, 0xFF99CC, 0xCC99FF, 0xFFCC99, 0x3366FF, 0x33CCCC, 0x99CC00, 0xFFCC00, 0xFF9900,
    0xFF6600, 0x666699, 0x969696, 0x003366, 0x339966, 0x003300, 0x333300, 0x993300, 0x993366,
    0x333399, 0x333333,
];

pub(crate) fn rgb(v: u32) -> Color {
    Color::rgba8((v >> 16) as u8, (v >> 8) as u8, v as u8, 255)
}

// ---------------------------------------------------------------- tokens

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Lit(String),
    /// `0`, `#` or `?`.
    Digit(char),
    Point,
    Comma,
    Percent,
    /// `E+` (true) or `E-` (false).
    Exp(bool),
    Slash,
    /// `@`.
    Text,
    General,
    Year(usize),
    /// `m` run: month, or minute when next to hours or seconds.
    Month(usize),
    Minute(usize),
    Day(usize),
    Hour(usize),
    Second(usize),
    /// Fractional seconds after `ss`: number of digits.
    SubSec(usize),
    /// `AM/PM` (`upper`) or `A/P` (`short`).
    AmPm {
        upper: bool,
        short: bool,
    },
    /// `[h]`, `[m]`, `[s]`: elapsed units and width.
    Elapsed(char, usize),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Cmp {
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
    Ne,
}

impl Cmp {
    fn test(self, v: f64, n: f64) -> bool {
        match self {
            Cmp::Lt => v < n,
            Cmp::Le => v <= n,
            Cmp::Gt => v > n,
            Cmp::Ge => v >= n,
            Cmp::Eq => v == n,
            Cmp::Ne => v != n,
        }
    }
}

#[derive(Debug, Clone, Default)]
struct Section {
    toks: Vec<Tok>,
    color: Option<Color>,
    cond: Option<(Cmp, f64)>,
}

impl Section {
    fn is_date(&self) -> bool {
        self.toks.iter().any(|t| {
            matches!(
                t,
                Tok::Year(_)
                    | Tok::Month(_)
                    | Tok::Minute(_)
                    | Tok::Day(_)
                    | Tok::Hour(_)
                    | Tok::Second(_)
                    | Tok::AmPm { .. }
                    | Tok::Elapsed(..)
            )
        })
    }
    fn has_text(&self) -> bool {
        self.toks.contains(&Tok::Text)
    }
    fn is_empty(&self) -> bool {
        self.toks.is_empty()
    }
}

/// Split a format code into sections at `;` outside quotes, brackets and escapes.
fn split_sections(code: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut quoted = false;
    let mut bracket = false;
    let mut escaped = false;
    for (i, c) in code.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match c {
            '"' if !bracket => quoted = !quoted,
            '\\' | '_' | '*' if !quoted && !bracket => escaped = true,
            '[' if !quoted => bracket = true,
            ']' if !quoted => bracket = false,
            ';' if !quoted && !bracket => {
                out.push(code.get(start..i).unwrap_or_default());
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(code.get(start..).unwrap_or_default());
    out
}

fn color_name(name: &str) -> Option<Color> {
    let lower = name.to_ascii_lowercase();
    let v = match lower.as_str() {
        "black" => 0x000000,
        "blue" => 0x0000FF,
        "cyan" => 0x00FFFF,
        "green" => 0x00FF00,
        "magenta" => 0xFF00FF,
        "red" => 0xFF0000,
        "white" => 0xFFFFFF,
        "yellow" => 0xFFFF00,
        _ => {
            let n: usize = lower.strip_prefix("color")?.trim().parse().ok()?;
            *PALETTE.get(n.checked_sub(1)?)?
        }
    };
    Some(rgb(v))
}

fn parse_cond(s: &str) -> Option<(Cmp, f64)> {
    let (cmp, rest) = if let Some(r) = s.strip_prefix("<=") {
        (Cmp::Le, r)
    } else if let Some(r) = s.strip_prefix(">=") {
        (Cmp::Ge, r)
    } else if let Some(r) = s.strip_prefix("<>") {
        (Cmp::Ne, r)
    } else if let Some(r) = s.strip_prefix('<') {
        (Cmp::Lt, r)
    } else if let Some(r) = s.strip_prefix('>') {
        (Cmp::Gt, r)
    } else {
        (Cmp::Eq, s.strip_prefix('=')?)
    };
    let n: f64 = rest.trim().parse().ok()?;
    n.is_finite().then_some((cmp, n))
}

fn push_lit(toks: &mut Vec<Tok>, s: &str) {
    if s.is_empty() {
        return;
    }
    if let Some(Tok::Lit(prev)) = toks.last_mut() {
        prev.push_str(s);
    } else {
        toks.push(Tok::Lit(s.to_string()));
    }
}

fn parse_section(src: &str) -> Section {
    let chars: Vec<char> = src.chars().collect();
    let mut sec = Section::default();
    let mut toks = Vec::new();
    let mut i = 0;
    let at = |i: usize| chars.get(i).copied();
    let run = |i: usize, c: char| {
        chars
            .get(i..)
            .unwrap_or_default()
            .iter()
            .take_while(|x| x.eq_ignore_ascii_case(&c))
            .count()
    };
    while let Some(c) = at(i) {
        match c {
            '"' => {
                let mut lit = String::new();
                i += 1;
                while let Some(d) = at(i) {
                    i += 1;
                    if d == '"' {
                        break;
                    }
                    lit.push(d);
                }
                push_lit(&mut toks, &lit);
            }
            '\\' => {
                if let Some(d) = at(i + 1) {
                    push_lit(&mut toks, &d.to_string());
                }
                i += 2;
            }
            '_' => {
                push_lit(&mut toks, &FIGURE_SPACE.to_string());
                i += 2;
            }
            '*' => {
                // Repeat-to-fill: the column width is not known here, so a
                // fill with spaces (accounting formats) leaves one space.
                if at(i + 1) == Some(' ') {
                    push_lit(&mut toks, " ");
                }
                i += 2;
            }
            '[' => {
                let mut inner = String::new();
                i += 1;
                while let Some(d) = at(i) {
                    i += 1;
                    if d == ']' {
                        break;
                    }
                    inner.push(d);
                }
                let lower = inner.to_ascii_lowercase();
                if let Some(cur) = inner.strip_prefix('$') {
                    // `[$€-407]`: currency text, then a locale id.
                    let text = cur.split('-').next().unwrap_or_default();
                    let sys = lower.trim_start_matches('$');
                    if sys.ends_with("f800") {
                        for t in parse_section("dddd, mmmm d, yyyy").toks {
                            toks.push(t);
                        }
                    } else if sys.ends_with("f400") {
                        for t in parse_section("h:mm:ss AM/PM").toks {
                            toks.push(t);
                        }
                    } else {
                        push_lit(&mut toks, text);
                    }
                } else if let Some(col) = color_name(&inner) {
                    sec.color = Some(col);
                } else if let Some(cond) = parse_cond(&inner) {
                    sec.cond = Some(cond);
                } else if !lower.is_empty()
                    && let Some(first) = lower.chars().next()
                    && matches!(first, 'h' | 'm' | 's')
                    && lower.chars().all(|x| x == first)
                {
                    toks.push(Tok::Elapsed(first, lower.len()));
                }
                // Other bracket codes (`[DBNum1]`, `[x-sysdate]`...) are ignored.
            }
            '0' | '#' | '?' => {
                toks.push(Tok::Digit(c));
                i += 1;
            }
            '.' => {
                toks.push(Tok::Point);
                i += 1;
            }
            ',' => {
                toks.push(Tok::Comma);
                i += 1;
            }
            '%' => {
                toks.push(Tok::Percent);
                i += 1;
            }
            '/' => {
                toks.push(Tok::Slash);
                i += 1;
            }
            '@' => {
                toks.push(Tok::Text);
                i += 1;
            }
            'E' | 'e' if matches!(at(i + 1), Some('+' | '-')) => {
                toks.push(Tok::Exp(at(i + 1) == Some('+')));
                i += 2;
            }
            'G' | 'g'
                if chars.get(i..i + 7).is_some_and(|w| {
                    w.iter().collect::<String>().eq_ignore_ascii_case("general")
                }) =>
            {
                toks.push(Tok::General);
                i += 7;
            }
            'A' | 'a' => {
                let rest: String = chars.get(i..).unwrap_or_default().iter().take(5).collect();
                if rest.eq_ignore_ascii_case("am/pm") {
                    toks.push(Tok::AmPm {
                        upper: c == 'A',
                        short: false,
                    });
                    i += 5;
                } else if rest.get(..3).is_some_and(|r| r.eq_ignore_ascii_case("a/p")) {
                    toks.push(Tok::AmPm {
                        upper: c == 'A',
                        short: true,
                    });
                    i += 3;
                } else {
                    push_lit(&mut toks, &c.to_string());
                    i += 1;
                }
            }
            'y' | 'Y' | 'e' => {
                let n = if c == 'e' { 1 } else { run(i, 'y') };
                toks.push(Tok::Year(if c == 'e' { 4 } else { n }));
                i += n.max(1);
            }
            'm' | 'M' => {
                let n = run(i, 'm');
                toks.push(Tok::Month(n));
                i += n;
            }
            'd' | 'D' => {
                let n = run(i, 'd');
                toks.push(Tok::Day(n));
                i += n;
            }
            'h' | 'H' => {
                let n = run(i, 'h');
                toks.push(Tok::Hour(n));
                i += n;
            }
            's' | 'S' => {
                let n = run(i, 's');
                toks.push(Tok::Second(n));
                i += n;
            }
            other => {
                push_lit(&mut toks, &other.to_string());
                i += 1;
            }
        }
    }
    sec.toks = toks;
    if sec.is_date() {
        fix_date_tokens(&mut sec.toks);
    }
    sec
}

/// In a date section: `m` next to hours or seconds means minutes; `.0`
/// after seconds is fractional seconds; number tokens are literal text.
fn fix_date_tokens(toks: &mut [Tok]) {
    let is_time_unit = |t: &Tok| !matches!(t, Tok::Lit(_) | Tok::Comma | Tok::Slash | Tok::Point);
    for i in 0..toks.len() {
        if let Some(Tok::Month(n)) = toks.get(i).cloned() {
            let prev = toks
                .get(..i)
                .unwrap_or_default()
                .iter()
                .rev()
                .find(|t| is_time_unit(t));
            let next = toks
                .get(i + 1..)
                .unwrap_or_default()
                .iter()
                .find(|t| is_time_unit(t));
            let after_hour = matches!(prev, Some(Tok::Hour(_) | Tok::Elapsed('h', _)));
            let before_sec = matches!(next, Some(Tok::Second(_) | Tok::Elapsed('s', _)));
            if (after_hour || before_sec)
                && n <= 2
                && let Some(t) = toks.get_mut(i)
            {
                *t = Tok::Minute(n);
            }
        }
    }
    let mut i = 0;
    while i < toks.len() {
        if toks.get(i) == Some(&Tok::Point) {
            let zeros = toks
                .get(i + 1..)
                .unwrap_or_default()
                .iter()
                .take_while(|t| **t == Tok::Digit('0'))
                .count();
            if zeros > 0 {
                if let Some(t) = toks.get_mut(i) {
                    *t = Tok::SubSec(zeros.min(3));
                }
                for k in 0..zeros {
                    if let Some(t) = toks.get_mut(i + 1 + k) {
                        *t = Tok::Lit(String::new());
                    }
                }
                i += zeros;
            }
        }
        i += 1;
    }
    for t in toks.iter_mut() {
        let lit = match t {
            Tok::Digit(c) => Some(c.to_string()),
            Tok::Point => Some(".".into()),
            Tok::Comma => Some(",".into()),
            Tok::Slash => Some("/".into()),
            Tok::Percent => Some("%".into()),
            _ => None,
        };
        if let Some(l) = lit {
            *t = Tok::Lit(l);
        }
    }
}

// ---------------------------------------------------------------- choosing a section

struct Format {
    sections: Vec<Section>,
}

impl Format {
    fn parse(code: &str) -> Self {
        let sections = split_sections(code)
            .into_iter()
            .take(4)
            .map(parse_section)
            .collect();
        Self { sections }
    }

    /// The section for number `v` and whether the sign is already implied.
    fn pick(&self, v: f64) -> Option<(&Section, bool)> {
        let s = &self.sections;
        let first = s.first()?;
        let has_cond = s.iter().any(|x| x.cond.is_some());
        if has_cond {
            // Conditions in the first two sections; the third catches the rest.
            for sec in s.iter().take(2) {
                if let Some((cmp, n)) = sec.cond
                    && cmp.test(v, n)
                {
                    // A section meant for negatives shows them without a sign.
                    let unsigned = matches!(cmp, Cmp::Lt | Cmp::Le) && n <= 0.0;
                    return Some((sec, unsigned));
                }
            }
            let rest = s
                .iter()
                .take(3)
                .rfind(|x| x.cond.is_none() && !x.has_text());
            return match rest {
                Some(sec) => Some((sec, false)),
                None => None,
            };
        }
        // Text-only sections do not format numbers.
        let numeric: Vec<&Section> = s.iter().take(3).collect();
        match numeric.len() {
            1 => Some((first, false)),
            2 => {
                if v < 0.0 {
                    numeric.get(1).map(|x| (*x, true))
                } else {
                    Some((first, false))
                }
            }
            _ => {
                if v > 0.0 {
                    Some((first, false))
                } else if v < 0.0 {
                    numeric.get(1).map(|x| (*x, true))
                } else {
                    numeric.get(2).map(|x| (*x, false))
                }
            }
        }
    }
}

/// Format number `v` with format `code`.
pub(crate) fn format_number(code: &str, v: f64, date1904: bool) -> Shown {
    if !v.is_finite() {
        return Shown::plain("#NUM!".into());
    }
    if !code_ok(code) {
        return Shown::plain(general(v));
    }
    let fmt = Format::parse(code);
    let Some((sec, unsigned)) = fmt.pick(v) else {
        return Shown::plain(general(v));
    };
    // A lone text section (`@`) shows numbers as General.
    if sec.has_text() && fmt.sections.len() == 1 {
        return Shown::plain(general(v));
    }
    let mut text = if sec.is_empty() {
        String::new()
    } else if sec.is_date() {
        format_date(sec, v, date1904)
    } else {
        let negative = v < 0.0 && !unsigned;
        let mut body = format_numeric(sec, v.abs());
        // Excel keeps a minus sign even when the rounded value is zero.
        if negative {
            body.insert(0, '-');
        }
        body
    };
    text.truncate(floor_char(&text, MAX_OUT));
    Shown {
        text,
        color: sec.color,
    }
}

/// Format text `s` with format `code`: the text section, or as is.
pub(crate) fn format_text(code: &str, s: &str) -> Shown {
    if !code_ok(code) {
        return Shown::plain(s.to_string());
    }
    let fmt = Format::parse(code);
    let sec = match fmt.sections.len() {
        4 => fmt.sections.get(3),
        _ => fmt.sections.iter().find(|x| x.has_text()),
    };
    let Some(sec) = sec else {
        return Shown::plain(s.to_string());
    };
    let mut out = String::new();
    for t in &sec.toks {
        match t {
            Tok::Text => out.push_str(s),
            Tok::Lit(l) => out.push_str(l),
            _ => {}
        }
        if out.len() > MAX_OUT {
            break;
        }
    }
    out.truncate(floor_char(&out, MAX_OUT));
    Shown {
        text: out,
        color: sec.color,
    }
}

fn floor_char(s: &str, max: usize) -> usize {
    if s.len() <= max {
        return s.len();
    }
    let mut i = max;
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

// ---------------------------------------------------------------- decimal rounding

/// `v >= 0` as decimal digits rounded half away from zero to `decimals`
/// places, after rounding to 15 significant digits as Excel does.
/// Returns `(integer digits without leading zeros, exactly `decimals` digits)`.
fn round_decimal(v: f64, decimals: usize) -> (String, String) {
    let decimals = decimals.min(30);
    if v == 0.0 || !v.is_finite() {
        return (String::new(), "0".repeat(decimals));
    }
    // 15 significant digits: d.dddddddddddddde±x
    let sci = format!("{:.14e}", v.abs());
    let (mant, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i64 = exp.parse().unwrap_or(0);
    let digits: Vec<u8> = mant
        .bytes()
        .filter(u8::is_ascii_digit)
        .map(|b| b - b'0')
        .collect();
    // Value = 0.d1d2d3... × 10^(exp+1): the point sits after `exp + 1` digits.
    let point = exp + 1;
    let keep = point + decimals as i64; // digits kept from the left
    let mut kept: Vec<u8> = if keep <= 0 {
        Vec::new()
    } else {
        let k = keep as usize;
        let mut v: Vec<u8> = digits.iter().copied().take(k).collect();
        v.resize(k, 0);
        v
    };
    let next = if keep < 0 {
        0
    } else {
        digits.get(keep as usize).copied().unwrap_or(0)
    };
    let mut point = point;
    if next >= 5 {
        // Carry.
        let mut i = kept.len();
        loop {
            if i == 0 {
                kept.insert(0, 1);
                point += 1;
                break;
            }
            i -= 1;
            if let Some(d) = kept.get_mut(i) {
                if *d == 9 {
                    *d = 0;
                } else {
                    *d += 1;
                    break;
                }
            }
        }
        if keep <= 0 {
            // Rounded up from below the last kept place: 0.000...1
            kept = vec![0; decimals.saturating_sub(1)];
            kept.push(1);
            let frac: String = kept.iter().map(|d| char::from(b'0' + d)).collect();
            return (String::new(), frac);
        }
    }
    // Lay the kept digits around the point.
    let total_frac = decimals;
    let int_len = point.max(0) as usize;
    let mut s: Vec<u8> = Vec::new();
    if point < 0 {
        s.extend(std::iter::repeat_n(0, (-point) as usize));
    }
    s.extend(kept.iter().copied());
    let (int_digits, frac_digits): (Vec<u8>, Vec<u8>) = if point >= 0 {
        let mut all = s.clone();
        all.resize(int_len + total_frac, 0);
        let (a, b) = all.split_at(int_len.min(all.len()));
        (a.to_vec(), b.to_vec())
    } else {
        let mut f = s.clone();
        f.resize(total_frac, 0);
        f.truncate(total_frac);
        (Vec::new(), f)
    };
    let mut int: String = int_digits.iter().map(|d| char::from(b'0' + d)).collect();
    let trimmed = int.trim_start_matches('0').len();
    int = int.split_off(int.len() - trimmed);
    let frac: String = frac_digits
        .iter()
        .take(total_frac)
        .map(|d| char::from(b'0' + d))
        .collect();
    (int, frac)
}

// ---------------------------------------------------------------- General

/// Excel's `General` format for a cell of standard width: up to 11
/// characters, scientific for very large or small magnitudes.
pub(crate) fn general(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    if !v.is_finite() {
        return "#NUM!".into();
    }
    let a = v.abs();
    let sign = if v < 0.0 { "-" } else { "" };
    let sci = || {
        // 0.#####E+00
        let (m, e) = sci_parts(a, 5);
        let m = trim_frac(&m);
        format!(
            "{sign}{m}E{}{:02}",
            if e < 0 { '-' } else { '+' },
            e.unsigned_abs()
        )
    };
    if a >= 1e11 {
        return sci();
    }
    let int_len = {
        let (i, _) = round_decimal(a, 0);
        i.len().max(1)
    };
    let decimals = 10usize.saturating_sub(int_len);
    let (i, f) = round_decimal(a, decimals);
    let f = f.trim_end_matches('0');
    let dec = if f.is_empty() {
        (if i.is_empty() { "0" } else { &i }).to_string()
    } else {
        format!("{}.{f}", if i.is_empty() { "0" } else { &i })
    };
    if a < 1e-9 || (a < 1e-4 && significant(&dec) < significant(&sci()).min(6)) {
        return sci();
    }
    if dec == "0" {
        return sci();
    }
    format!("{sign}{dec}")
}

fn significant(s: &str) -> usize {
    let digits: String = s
        .chars()
        .take_while(|c| *c != 'E')
        .filter(char::is_ascii_digit)
        .collect();
    digits.trim_start_matches('0').trim_end_matches('0').len()
}

fn trim_frac(m: &str) -> String {
    if m.contains('.') {
        m.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        m.to_string()
    }
}

/// Mantissa text with `decimals` places and exponent, for `a > 0`.
fn sci_parts(a: f64, decimals: usize) -> (String, i32) {
    if a == 0.0 {
        return (format!("0.{}", "0".repeat(decimals)), 0);
    }
    let mut e = a.log10().floor() as i32;
    for _ in 0..2 {
        let m = a / 10f64.powi(e);
        let (i, f) = round_decimal(m, decimals);
        if i.len() > 1 {
            e += 1;
            continue;
        }
        if i.is_empty() && f.bytes().all(|b| b == b'0') {
            e -= 1;
            continue;
        }
        let i = if i.is_empty() { "0".to_string() } else { i };
        return (if decimals > 0 { format!("{i}.{f}") } else { i }, e);
    }
    let m = a / 10f64.powi(e);
    let (i, f) = round_decimal(m, decimals);
    (format!("{i}.{f}"), e)
}

// ---------------------------------------------------------------- numbers

fn format_numeric(sec: &Section, a: f64) -> String {
    let toks = &sec.toks;
    if toks.contains(&Tok::General) {
        let mut out = String::new();
        for t in toks {
            match t {
                Tok::General => out.push_str(&general(a)),
                Tok::Lit(l) => out.push_str(l),
                _ => {}
            }
        }
        return out;
    }
    let percent = toks.iter().filter(|t| **t == Tok::Percent).count();
    let mut a = a;
    for _ in 0..percent.min(10) {
        a *= 100.0;
    }
    if let Some(slash) = toks.iter().position(|t| *t == Tok::Slash)
        && toks
            .get(..slash)
            .unwrap_or_default()
            .iter()
            .any(|t| matches!(t, Tok::Digit(_)))
    {
        return format_fraction(toks, slash, a);
    }
    // Number parts: integer placeholders before the point, fraction after,
    // exponent after `E`.
    let exp_at = toks.iter().position(|t| matches!(t, Tok::Exp(_)));
    let point_at = toks
        .iter()
        .take(exp_at.unwrap_or(toks.len()))
        .position(|t| *t == Tok::Point);
    let int_end = point_at.or(exp_at).unwrap_or(toks.len());
    let frac_end = exp_at.unwrap_or(toks.len());
    let int_ph: Vec<(usize, char)> = toks
        .iter()
        .enumerate()
        .take(int_end)
        .filter_map(|(i, t)| {
            if let Tok::Digit(c) = t {
                Some((i, *c))
            } else {
                None
            }
        })
        .collect();
    let frac_ph: Vec<char> = match point_at {
        Some(p) => toks
            .get(p + 1..frac_end)
            .unwrap_or_default()
            .iter()
            .filter_map(|t| {
                if let Tok::Digit(c) = t {
                    Some(*c)
                } else {
                    None
                }
            })
            .collect(),
        None => Vec::new(),
    };
    let last_digit = toks
        .iter()
        .take(frac_end)
        .rposition(|t| matches!(t, Tok::Digit(_)));
    // Commas: between integer placeholders they group; trailing ones scale.
    let mut grouping = false;
    let mut scale = 0usize;
    if let (Some(first), Some(last)) = (int_ph.first(), int_ph.last()) {
        grouping = toks
            .get(first.0..last.0)
            .unwrap_or_default()
            .contains(&Tok::Comma);
    }
    if let Some(ld) = last_digit {
        scale = toks
            .get(ld + 1..)
            .unwrap_or_default()
            .iter()
            .take_while(|t| matches!(t, Tok::Comma | Tok::Point))
            .filter(|t| **t == Tok::Comma)
            .count();
    }
    for _ in 0..scale.min(10) {
        a /= 1000.0;
    }
    let (int_digits, frac_digits, exp) = if let Some(e_at) = exp_at {
        let ni = int_ph.len().max(1);
        let engineering = ni > 1 && int_ph.iter().any(|(_, c)| *c == '#');
        let (mut m, mut e) = if a == 0.0 {
            (0.0, 0)
        } else {
            let e = a.log10().floor() as i32;
            let e = if engineering {
                e.div_euclid(ni as i32) * ni as i32
            } else {
                e - (ni as i32 - 1)
            };
            (a / 10f64.powi(e), e)
        };
        let (mut i, mut f) = round_decimal(m, frac_ph.len());
        let limit = if engineering { ni } else { ni.max(1) };
        if i.len() > limit && a != 0.0 {
            // Rounding carried into a new digit.
            let step = if engineering { ni as i32 } else { 1 };
            e += step;
            m = a / 10f64.powi(e);
            (i, f) = round_decimal(m, frac_ph.len());
        }
        let _ = e_at;
        (i, f, Some(e))
    } else {
        let (i, f) = round_decimal(a, frac_ph.len());
        (i, f, None)
    };
    // Integer text.
    let int_text = {
        let n = int_ph.len();
        let ds: Vec<char> = int_digits.chars().collect();
        let mut chars: Vec<char> = Vec::new();
        let len = ds.len().max(n);
        for k in 0..len {
            // k counts from the right.
            if k < ds.len() {
                chars.push(*ds.get(ds.len() - 1 - k).unwrap_or(&'0'));
            } else if let Some((_, c)) = n.checked_sub(1 + k).and_then(|j| int_ph.get(j)) {
                match c {
                    '0' => chars.push('0'),
                    '?' => chars.push(FIGURE_SPACE),
                    _ => {}
                }
            }
        }
        if grouping {
            let mut g = Vec::new();
            for (k, c) in chars.iter().enumerate() {
                if k > 0 && k % 3 == 0 {
                    g.push(if c.is_ascii_digit() {
                        ','
                    } else {
                        FIGURE_SPACE
                    });
                }
                g.push(*c);
            }
            chars = g;
        }
        chars.reverse();
        chars.into_iter().collect::<String>()
    };
    // Fraction text: trailing zeros of `#` vanish and of `?` become spaces.
    let frac_text = {
        let mut ds: Vec<char> = frac_digits.chars().collect();
        let mut k = ds.len();
        while k > 0 {
            let ph = frac_ph.get(k - 1).copied().unwrap_or('0');
            if ds.get(k - 1) != Some(&'0') || ph == '0' {
                break;
            }
            if ph == '#' {
                ds.truncate(k - 1);
            } else if let Some(d) = ds.get_mut(k - 1) {
                *d = FIGURE_SPACE;
            }
            k -= 1;
        }
        ds.into_iter().collect::<String>()
    };
    // Literals interleaved with integer placeholders (`000-00-0000`) take
    // digits one by one instead.
    let interleaved = match (int_ph.first(), int_ph.last()) {
        (Some(f), Some(l)) => toks
            .get(f.0..l.0)
            .unwrap_or_default()
            .iter()
            .any(|t| matches!(t, Tok::Lit(_))),
        _ => false,
    };
    let mut slots: Vec<String> = Vec::new();
    if interleaved {
        let ds: Vec<char> = int_digits.chars().collect();
        let n = int_ph.len();
        let mut out: Vec<String> = vec![String::new(); n];
        let mut di = ds.len();
        for j in (0..n).rev() {
            let c = int_ph.get(j).map_or('0', |x| x.1);
            let s = out.get_mut(j);
            if let Some(s) = s {
                if di > 0 {
                    if j == 0 {
                        *s = ds.get(..di).unwrap_or_default().iter().collect();
                        di = 0;
                    } else {
                        di -= 1;
                        s.push(*ds.get(di).unwrap_or(&'0'));
                    }
                } else {
                    match c {
                        '0' => s.push('0'),
                        '?' => s.push(FIGURE_SPACE),
                        _ => {}
                    }
                }
            }
        }
        slots = out;
    }
    let mut out = String::new();
    let mut int_done = false;
    let mut int_k = 0usize;
    let mut in_exp = false;
    let mut exp_done = false;
    for (i, t) in toks.iter().enumerate() {
        let in_int = i < int_end;
        match t {
            Tok::Digit(_) if in_int => {
                if interleaved {
                    if let Some(s) = slots.get(int_k) {
                        out.push_str(s);
                    }
                    int_k += 1;
                } else if !int_done {
                    out.push_str(&int_text);
                    int_done = true;
                }
            }
            Tok::Digit(_) if in_exp => {
                if !exp_done {
                    let e = exp.unwrap_or(0);
                    let n = toks
                        .get(i..)
                        .unwrap_or_default()
                        .iter()
                        .filter(|t| **t == Tok::Digit('0'))
                        .count();
                    out.push_str(&format!("{:0n$}", e.unsigned_abs()));
                    exp_done = true;
                }
            }
            Tok::Digit(_) => {}
            Tok::Point => {
                if !int_done && !interleaved {
                    out.push_str(&int_text);
                    int_done = true;
                }
                out.push('.');
                out.push_str(&frac_text);
            }
            Tok::Exp(plus) => {
                if !int_done && !interleaved {
                    out.push_str(&int_text);
                    int_done = true;
                }
                let e = exp.unwrap_or(0);
                out.push('E');
                if e < 0 {
                    out.push('-');
                } else if *plus {
                    out.push('+');
                }
                in_exp = true;
            }
            Tok::Percent => out.push('%'),
            Tok::Comma => {}
            Tok::Lit(l) => out.push_str(l),
            Tok::Slash => out.push('/'),
            Tok::Text => {}
            _ => {}
        }
    }
    out
}

/// Fractions such as `# ?/?`, `?/8`, `# ??/??`.
fn format_fraction(toks: &[Tok], slash: usize, a: f64) -> String {
    // Numerator: the digit run right before the slash.
    let mut num_start = slash;
    while num_start > 0 && matches!(toks.get(num_start - 1), Some(Tok::Digit(_))) {
        num_start -= 1;
    }
    let num_ph: Vec<char> = toks
        .get(num_start..slash)
        .unwrap_or_default()
        .iter()
        .filter_map(|t| {
            if let Tok::Digit(c) = t {
                Some(*c)
            } else {
                None
            }
        })
        .collect();
    let int_ph: Vec<char> = toks
        .get(..num_start)
        .unwrap_or_default()
        .iter()
        .filter_map(|t| {
            if let Tok::Digit(c) = t {
                Some(*c)
            } else {
                None
            }
        })
        .collect();
    // Denominator: placeholders, or a fixed number.
    let mut den_end = slash + 1;
    let mut den_ph: Vec<char> = Vec::new();
    let mut fixed = String::new();
    // Text after a fixed denominator in the same literal (`?/8 in`).
    let mut tail = String::new();
    while let Some(t) = toks.get(den_end) {
        match t {
            Tok::Digit(c) if fixed.is_empty() => den_ph.push(*c),
            Tok::Lit(l) if den_ph.is_empty() && fixed.is_empty() => {
                let digits: String = l.chars().take_while(char::is_ascii_digit).collect();
                if digits.is_empty() {
                    break;
                }
                tail = l.get(digits.len()..).unwrap_or_default().to_string();
                fixed = digits;
                den_end += 1;
                break;
            }
            _ => break,
        }
        den_end += 1;
    }
    let has_int = !int_ph.is_empty();
    let whole = if has_int { a.trunc() } else { 0.0 };
    let frac = a - whole;
    let (mut n, d) = match fixed
        .parse::<u64>()
        .ok()
        .filter(|d| *d > 0 && *d < 1_000_000)
    {
        Some(d) => (((frac * d as f64).round()) as u64, d),
        None => {
            let max = 10u64.pow(den_ph.len().clamp(1, 5) as u32) - 1;
            best_fraction(frac, max)
        }
    };
    let mut whole = whole;
    if has_int && n >= d && d > 0 {
        whole += (n / d) as f64;
        n %= d;
    }
    let int_text = if has_int {
        let (i, _) = round_decimal(whole, 0);
        if i.is_empty() {
            if n == 0 {
                "0".to_string()
            } else {
                int_ph.iter().filter(|c| **c == '0').map(|_| '0').collect()
            }
        } else {
            i
        }
    } else {
        String::new()
    };
    let pad = |s: String, ph: &[char], left: bool| -> String {
        let want = ph.iter().filter(|c| **c != '#').count();
        let len = s.chars().count();
        if len >= want {
            return s;
        }
        let fill: String = std::iter::repeat_n(FIGURE_SPACE, want - len).collect();
        if left {
            format!("{fill}{s}")
        } else {
            format!("{s}{fill}")
        }
    };
    let mut out = String::new();
    let mut int_written = false;
    let hide_frac = has_int && n == 0;
    for (i, t) in toks.iter().enumerate() {
        if i < num_start {
            match t {
                Tok::Digit(_) => {
                    if !int_written {
                        out.push_str(&int_text);
                        int_written = true;
                    }
                }
                Tok::Lit(l) => out.push_str(l),
                Tok::Percent => out.push('%'),
                _ => {}
            }
        } else if i == num_start {
            let num = pad(n.to_string(), &num_ph, true);
            let den = if fixed.is_empty() {
                pad(d.to_string(), &den_ph, false)
            } else {
                fixed.clone()
            };
            if hide_frac {
                let blank = num.chars().count() + 1 + den.chars().count();
                out.extend(std::iter::repeat_n(FIGURE_SPACE, blank));
            } else {
                out.push_str(&num);
                out.push('/');
                out.push_str(&den);
            }
            out.push_str(&tail);
        } else if i >= den_end {
            match t {
                Tok::Lit(l) => {
                    // A fixed denominator's digits were part of the first literal.
                    out.push_str(l);
                }
                Tok::Percent => out.push('%'),
                _ => {}
            }
        }
    }
    if hide_frac {
        return out.trim_end_matches([FIGURE_SPACE, ' ']).to_string();
    }
    out
}

/// Closest fraction to `x` in `[0, 1)` with a denominator up to `max`,
/// the smaller denominator on a tie. Continued fractions: the answer is the
/// last convergent within `max` or the best semiconvergent after it.
fn best_fraction(x: f64, max: u64) -> (u64, u64) {
    let max = max.max(1);
    if !x.is_finite() || x <= 0.0 {
        return (0, 1);
    }
    // (p0/q0, p1/q1): the two latest convergents.
    let (mut p0, mut q0, mut p1, mut q1) = (0u64, 1u64, 1u64, 0u64);
    let mut r = x;
    for _ in 0..64 {
        let a = r.floor();
        if !(0.0..1e15).contains(&a) {
            break;
        }
        let a = a as u64;
        let (Some(q2), Some(p2)) = (
            a.checked_mul(q1).and_then(|v| v.checked_add(q0)),
            a.checked_mul(p1).and_then(|v| v.checked_add(p0)),
        ) else {
            break;
        };
        if q2 > max {
            break;
        }
        (p0, q0, p1, q1) = (p1, q1, p2, q2);
        let f = r - a as f64;
        if f <= 1e-12 {
            break;
        }
        r = 1.0 / f;
    }
    if q1 == 0 {
        return ((x.round()) as u64, 1);
    }
    let err = |p: u64, q: u64| (x - p as f64 / q as f64).abs();
    let mut best = (p1, q1);
    // Semiconvergent: the largest k keeping the denominator within `max`.
    let k = (max - q0.min(max)) / q1;
    if k > 0
        && let (Some(ps), Some(qs)) = (
            k.checked_mul(p1).and_then(|v| v.checked_add(p0)),
            k.checked_mul(q1).and_then(|v| v.checked_add(q0)),
        )
    {
        let (es, eb) = (err(ps, qs), err(p1, q1));
        if es < eb - 1e-12 || ((es - eb).abs() <= 1e-12 && qs < q1) {
            best = (ps, qs);
        }
    }
    best
}

// ---------------------------------------------------------------- dates

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// Calendar date and weekday (0 = Sunday) of a whole serial day.
fn serial_date(day: i64, date1904: bool) -> (i64, u32, u32, usize) {
    if date1904 {
        let unix = day - 24_107; // 1904-01-01 is Unix day -24107
        let (y, m, d) = civil_from_days(unix);
        return (y, m, d, (unix + 4).rem_euclid(7) as usize);
    }
    // Excel's 1900 system counts the non-existent 1900-02-29 as day 60.
    let weekday = (day + 6).rem_euclid(7) as usize;
    match day {
        0 => (1900, 1, 0, weekday),
        60 => (1900, 2, 29, weekday),
        1..=59 => {
            let (y, m, d) = civil_from_days(day - 25_568);
            (y, m, d, weekday)
        }
        _ => {
            let (y, m, d) = civil_from_days(day - 25_569);
            (y, m, d, weekday)
        }
    }
}

fn format_date(sec: &Section, v: f64, date1904: bool) -> String {
    // Excel shows negative and too-large dates as hashes.
    if v < 0.0 || v >= 2_958_466.0 {
        return "########".into();
    }
    let sub = sec
        .toks
        .iter()
        .filter_map(|t| {
            if let Tok::SubSec(n) = t {
                Some(*n)
            } else {
                None
            }
        })
        .max()
        .unwrap_or(0);
    let unit = 10i64.pow(sub as u32); // per second
    let per_day = 86_400 * unit;
    let total = (v * per_day as f64).round() as i64;
    let day = total.div_euclid(per_day);
    let rem = total.rem_euclid(per_day);
    let secs = rem / unit;
    let fraction = rem % unit;
    let (h, mi, s) = (secs / 3600, secs / 60 % 60, secs % 60);
    let (y, mo, d, wd) = serial_date(day, date1904);
    let ampm = sec.toks.iter().any(|t| matches!(t, Tok::AmPm { .. }));
    let mut out = String::new();
    let two = |n: i64, w: usize| {
        if w >= 2 {
            format!("{n:02}")
        } else {
            n.to_string()
        }
    };
    for t in &sec.toks {
        match t {
            Tok::Lit(l) => out.push_str(l),
            Tok::Year(n) => {
                if *n <= 2 {
                    out.push_str(&format!("{:02}", y.rem_euclid(100)));
                } else {
                    out.push_str(&format!("{y:04}"));
                }
            }
            Tok::Month(n) => {
                let name = MONTHS
                    .get((mo as usize).saturating_sub(1))
                    .copied()
                    .unwrap_or("");
                match n {
                    1 | 2 => out.push_str(&two(i64::from(mo), *n)),
                    3 => out.push_str(name.get(..3).unwrap_or(name)),
                    5 => out.push_str(name.get(..1).unwrap_or(name)),
                    _ => out.push_str(name),
                }
            }
            Tok::Day(n) => {
                let name = DAYS.get(wd).copied().unwrap_or("");
                match n {
                    1 | 2 => out.push_str(&two(i64::from(d), *n)),
                    3 => out.push_str(name.get(..3).unwrap_or(name)),
                    _ => out.push_str(name),
                }
            }
            Tok::Hour(n) => {
                let hh = if ampm {
                    match h % 12 {
                        0 => 12,
                        x => x,
                    }
                } else {
                    h
                };
                out.push_str(&two(hh, *n));
            }
            Tok::Minute(n) => out.push_str(&two(mi, *n)),
            Tok::Second(n) => out.push_str(&two(s, *n)),
            Tok::SubSec(n) => {
                let digits = format!("{fraction:0sub$}");
                out.push('.');
                out.push_str(digits.get(..*n).unwrap_or(&digits));
            }
            Tok::AmPm { upper, short } => {
                let pm = h >= 12;
                let text = match (short, pm) {
                    (false, false) => "AM",
                    (false, true) => "PM",
                    (true, false) => "A",
                    (true, true) => "P",
                };
                if *upper {
                    out.push_str(text);
                } else {
                    out.push_str(&text.to_ascii_lowercase());
                }
            }
            Tok::Elapsed(u, n) => {
                let total_secs = day * 86_400 + secs;
                let val = match u {
                    'h' => total_secs / 3600,
                    'm' => total_secs / 60,
                    _ => total_secs,
                };
                out.push_str(&format!("{val:0n$}", n = *n));
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn f(code: &str, v: f64) -> String {
        format_number(code, v, false)
            .text
            .replace(FIGURE_SPACE, " ")
    }

    /// The old exhaustive search, as the reference for `best_fraction`.
    fn brute_fraction(x: f64, max: u64) -> (u64, u64) {
        let mut best = (0u64, 1u64);
        let mut err = f64::INFINITY;
        for d in 1..=max.max(1) {
            let n = (x * d as f64).round();
            let e = (x - n / d as f64).abs();
            if e < err - 1e-12 {
                err = e;
                best = (n as u64, d);
                if e == 0.0 {
                    break;
                }
            }
        }
        best
    }

    #[test]
    fn best_fraction_matches_exhaustive_search() {
        for max in [1u64, 9, 99, 999] {
            for i in 0..2000 {
                let x = f64::from(i) / 2000.0 + 0.000_123_7 * f64::from(i % 7);
                let x = x.fract();
                let (n, d) = best_fraction(x, max);
                let (bn, bd) = brute_fraction(x, max);
                let (e, be) = (
                    (x - n as f64 / d as f64).abs(),
                    (x - bn as f64 / bd as f64).abs(),
                );
                assert!(
                    d <= max && (e - be).abs() < 1e-9,
                    "x={x} max={max}: {n}/{d} vs {bn}/{bd}"
                );
            }
        }
        assert_eq!(
            best_fraction(std::f64::consts::PI.fract(), 99_999),
            brute_fraction(std::f64::consts::PI.fract(), 99_999)
        );
        assert_eq!(best_fraction(0.0, 9), (0, 1));
        assert_eq!(best_fraction(0.5, 9), (1, 2));
    }

    #[test]
    fn hostile_codes_are_fast() {
        let t = std::time::Instant::now();
        // Five-digit denominators on many values: bounded work per cell.
        for i in 0..20_000 {
            let _ = f("# ?????/?????", f64::from(i) * 0.000_731 + 0.123_456_789);
        }
        // Over-long codes print as General.
        let long = "0".repeat(1_000_000);
        assert_eq!(f(&long, 12.5), "12.5");
        let exp = format!("0E+{}", "0".repeat(1_000_000));
        assert_eq!(f(&exp, 12.5), "12.5");
        assert_eq!(format_text(&"@".repeat(300), "x").text, "x");
        assert!(t.elapsed().as_secs_f64() < 2.0, "took {:?}", t.elapsed());
        // 255 characters is still a valid code.
        assert_eq!(f(&"0".repeat(255), 1.0).len(), 255);
    }

    /// Known Excel output (en-US).
    #[test]
    fn numbers_match_excel() {
        let cases: &[(&str, f64, &str)] = &[
            ("General", 1234567.891, "1234567.891"),
            ("General", 0.30000000000000004, "0.3"),
            ("General", 123456789012.0, "1.23457E+11"),
            ("General", -42.0, "-42"),
            ("General", 1.0 / 3.0, "0.333333333"),
            ("General", 1e-10, "1E-10"),
            ("0", 2.5, "3"),
            ("0", -2.5, "-3"),
            ("0.00", 2.675, "2.68"),
            ("0.00", 1.005, "1.01"),
            ("0.00", 0.125, "0.13"),
            ("#,##0", 1234567.0, "1,234,567"),
            ("#,##0", 0.0, "0"),
            ("#,##0.00", -1234.567, "-1,234.57"),
            ("#,##0,", 1234567.0, "1,235"),
            ("#,##0.0,,\"M\"", 1234567.0, "1.2M"),
            ("0%", 0.125, "13%"),
            ("0.0%", -0.05, "-5.0%"),
            ("0.00E+00", 123456789.0, "1.23E+08"),
            ("0.00E+00", 0.000123, "1.23E-04"),
            ("0.00E+00", 0.0, "0.00E+00"),
            ("0.00E-00", 12345.0, "1.23E04"),
            ("##0.0E+0", 12345.0, "12.3E+3"),
            ("\"$\"#,##0.00", 12345.678, "$12,345.68"),
            ("\"$\"#,##0.00", -987.5, "-$987.50"),
            ("#,##0.00;[Red](#,##0.00);\"-\"", -1234.5, "(1,234.50)"),
            ("#,##0.00;[Red](#,##0.00);\"-\"", 0.0, "-"),
            ("#,##0.00;[Red](#,##0.00);\"-\"", 3.0, "3.00"),
            ("#.##", 0.5, ".5"),
            ("0.0#", 1.5, "1.5"),
            ("0.0#", 1.567, "1.57"),
            ("000-00-0000", 123456789.0, "123-45-6789"),
            ("00000", 123.0, "00123"),
            ("[$€-407] #,##0.00", 1234.5, "€ 1,234.50"),
            ("0.00;;;", -5.0, ""),
            (";;;", 5.0, ""),
            ("[>=1000]#,##0,\"K\";0", 12500.0, "13K"),
            ("[>=1000]#,##0,\"K\";0", 999.0, "999"),
            ("@", 42.0, "42"),
            ("0 \"units\"", 7.0, "7 units"),
        ];
        for (code, v, want) in cases {
            assert_eq!(f(code, *v), *want, "{code} with {v}");
        }
    }

    #[test]
    fn colours_come_from_sections() {
        let s = format_number("#,##0.00;[Red](#,##0.00)", -1.0, false);
        assert_eq!(s.text, "(1.00)");
        assert_eq!(s.color, Some(rgb(0xFF0000)));
        assert_eq!(
            format_number("[Blue]0", 1.0, false).color,
            Some(rgb(0x0000FF))
        );
        assert_eq!(
            format_number("[Color10]0", 1.0, false).color,
            Some(rgb(0x008000))
        );
    }

    #[test]
    fn fractions_match_excel() {
        let cases: &[(&str, f64, &str)] = &[
            ("# ?/?", 1.25, "1 1/4"),
            ("# ?/?", 0.5, " 1/2"),
            ("# ?/?", 2.0, "2"),
            ("# ??/??", std::f64::consts::PI, "3 14/99"),
            ("# ???/???", std::f64::consts::PI, "3  16/113"),
            ("?/?", 1.25, "5/4"),
            ("# ?/8", 0.3, " 2/8"),
            ("# ?/4", 1.5, "1 2/4"),
            ("0 ?/?", 0.0, "0"),
        ];
        for (code, v, want) in cases {
            assert_eq!(f(code, *v), *want, "{code} with {v}");
        }
    }

    #[test]
    fn dates_and_times_match_excel() {
        let cases: &[(&str, f64, &str)] = &[
            ("m/d/yyyy", 45292.0, "1/1/2024"),
            ("yyyy-mm-dd", 45292.0, "2024-01-01"),
            ("yyyy\\-mm\\-dd", 45292.0, "2024-01-01"),
            ("d-mmm-yy", 45292.0, "1-Jan-24"),
            ("dddd, mmmm d, yyyy", 45292.0, "Monday, January 1, 2024"),
            ("ddd mmm", 45293.0, "Tue Jan"),
            ("mmmmm", 45292.0, "J"),
            ("h:mm AM/PM", 0.75, "6:00 PM"),
            ("h:mm AM/PM", 0.0, "12:00 AM"),
            ("h:mm:ss am/pm", 0.5, "12:00:00 pm"),
            ("h:mm", 0.999988, "23:59"),
            ("h:mm:ss", 0.999994, "23:59:59"),
            ("hh:mm:ss", 0.0416666666666667, "01:00:00"),
            ("[h]:mm", 1.5, "36:00"),
            ("[h]:mm:ss", 2.0 + 1.0 / 86400.0, "48:00:01"),
            ("[mm]:ss", 0.5, "720:00"),
            ("mm:ss.0", 0.000011574, "00:01.0"),
            ("m/d/yyyy h:mm", 45292.75, "1/1/2024 18:00"),
            ("yyyy-mm-dd", 1.0, "1900-01-01"),
            ("yyyy-mm-dd", 59.0, "1900-02-28"),
            ("yyyy-mm-dd", 60.0, "1900-02-29"),
            ("yyyy-mm-dd", 61.0, "1900-03-01"),
            ("m/d/yyyy", -1.0, "########"),
            ("ddd", 1.0, "Sun"),
            ("[$-F800]", 45292.0, "Monday, January 1, 2024"),
        ];
        for (code, v, want) in cases {
            assert_eq!(f(code, *v), *want, "{code} with {v}");
        }
    }

    #[test]
    fn the_1904_system_counts_from_1904() {
        let s = format_number("yyyy-mm-dd", 0.0, true);
        assert_eq!(s.text, "1904-01-01");
        let s = format_number("yyyy-mm-dd", 43830.0, true);
        assert_eq!(s.text, "2024-01-01");
        // 1904-01-01 was a Friday.
        assert_eq!(format_number("dddd", 0.0, true).text, "Friday");
    }

    #[test]
    fn text_sections() {
        assert_eq!(format_text("@", "00123").text, "00123");
        assert_eq!(format_text("0;0;0;\"Name: \"@", "Bob").text, "Name: Bob");
        assert_eq!(format_text("0.00", "abc").text, "abc");
        assert_eq!(format_text("[Red]@", "x").color, Some(rgb(0xFF0000)));
    }

    #[test]
    fn accounting_formats() {
        let code = builtin(44).unwrap();
        assert_eq!(f(code, 1234.5).trim(), "$ 1,234.50");
        assert_eq!(f(code, -1234.5).trim(), "$ (1,234.50)");
        assert_eq!(f(code, 0.0).trim(), "$ -");
    }

    #[test]
    fn hostile_formats_never_panic() {
        let long = "0".repeat(10_000);
        let nasty = [
            "",
            ";",
            ";;;;;;",
            "[",
            "]",
            "\"",
            "\\",
            "_",
            "*",
            "E+",
            "0E+",
            "/",
            "?/",
            "/?",
            "#/#/#",
            "[h",
            "[>]0",
            "[=abc]0",
            "0.0.0",
            ",,,,",
            "%%%%%%%%%%%%%%%%%%%%",
            "[Color99]0",
            "[Color0]0",
            "0.000000000000000000000000000000000000000000000000000000000000",
            &long,
            "yyyy.000",
            "[ss].000",
            "\u{10FFFF}",
            "a/p",
            "AM/P",
            "0 ?/0",
            "# ?/999999999",
        ];
        for code in nasty {
            for v in [
                0.0,
                -1.5,
                1e308,
                -1e308,
                1e-308,
                12345.678,
                f64::NAN,
                f64::INFINITY,
            ] {
                let s = format_number(code, v, false);
                assert!(s.text.len() <= MAX_OUT + 4);
                let _ = format_number(code, v, true);
            }
            let _ = format_text(code, "text");
        }
    }

    #[test]
    fn rounding_helper() {
        assert_eq!(round_decimal(2.675, 2), ("2".into(), "68".into()));
        assert_eq!(round_decimal(0.995, 2), ("1".into(), "00".into()));
        assert_eq!(round_decimal(0.0004, 3), ("".into(), "000".into()));
        assert_eq!(round_decimal(0.0005, 3), ("".into(), "001".into()));
        assert_eq!(round_decimal(999.5, 0), ("1000".into(), "".into()));
        assert_eq!(
            round_decimal(1e20, 0),
            ("100000000000000000000".into(), "".into())
        );
    }
}
