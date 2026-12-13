//! Schema inference for text cells (CSV, TSV, `sheet.clean`).
//!
//! A column takes a type only if every non-empty cell parses as that type and
//! formats back to the same value: `007` keeps its leading zeros as a string, a
//! 17-digit number that a float would round stays a string, and anything that
//! fits no type falls back to string.

use crate::table::parse_datetime;
use oxi_core::ir::Column;

/// `true`/`false` in the common spellings.
pub(crate) fn parse_bool(s: &str) -> Option<bool> {
    match s {
        "true" | "TRUE" | "True" => Some(true),
        "false" | "FALSE" | "False" => Some(false),
        _ => None,
    }
}

/// A canonical integer: optional `-`, no leading zeros, no `+`, fits in `i64`.
pub(crate) fn parse_int(s: &str) -> Option<i64> {
    let digits = s.strip_prefix('-').unwrap_or(s);
    if digits.is_empty()
        || !digits.bytes().all(|b| b.is_ascii_digit())
        || (digits.len() > 1 && digits.starts_with('0'))
        || s == "-0"
    {
        return None;
    }
    s.parse().ok()
}

/// A decimal number with at most 15 significant digits (so `f64` holds it
/// exactly), no leading zeros in the integer part, and an optional exponent.
pub(crate) fn parse_float(s: &str) -> Option<f64> {
    let body = s.strip_prefix('-').unwrap_or(s);
    let b = body.as_bytes();
    let int_len = b.iter().take_while(|c| c.is_ascii_digit()).count();
    if int_len == 0 || (int_len > 1 && b.first() == Some(&b'0')) {
        return None;
    }
    let mut i = int_len;
    let mut frac = &b[0..0];
    if b.get(i) == Some(&b'.') {
        let n = b
            .get(i + 1..)?
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .count();
        if n == 0 {
            return None;
        }
        frac = b.get(i + 1..i + 1 + n)?;
        i += 1 + n;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let n = b
            .get(i..)?
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .count();
        if n == 0 || n > 3 {
            return None;
        }
        i += n;
    }
    if i != b.len() {
        return None;
    }
    let mantissa = b.get(..int_len)?.iter().chain(frac.iter());
    let significant = mantissa.skip_while(|c| **c == b'0').count();
    if significant > 15 {
        return None;
    }
    s.parse::<f64>().ok().filter(|f| f.is_finite())
}

/// Infer the narrowest lossless type for a column of text cells. `None` is empty.
pub(crate) fn infer_column(values: Vec<Option<String>>) -> Column {
    let (mut b, mut i, mut f, mut d) = (true, true, true, true);
    let mut any = false;
    for s in values.iter().flatten() {
        any = true;
        b = b && parse_bool(s).is_some();
        i = i && parse_int(s).is_some();
        f = f && parse_float(s).is_some();
        d = d && parse_datetime(s).is_some();
        if !(b || i || f || d) {
            break;
        }
    }
    if !any {
        return Column::Str(values);
    }
    let map = |p: &dyn Fn(&str) -> Option<i64>| -> Vec<Option<i64>> {
        values.iter().map(|v| v.as_deref().and_then(p)).collect()
    };
    if b {
        Column::Bool(
            values
                .iter()
                .map(|v| v.as_deref().and_then(parse_bool))
                .collect(),
        )
    } else if i {
        Column::Int(map(&parse_int))
    } else if f {
        Column::Float(
            values
                .iter()
                .map(|v| v.as_deref().and_then(parse_float))
                .collect(),
        )
    } else if d {
        Column::DateTime(map(&parse_datetime))
    } else {
        Column::Str(values)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn col(v: &[&str]) -> Column {
        infer_column(
            v.iter()
                .map(|s| (!s.is_empty()).then(|| s.to_string()))
                .collect(),
        )
    }

    #[test]
    fn inference_rules() {
        assert_eq!(col(&["1", "", "-3"]).type_name(), "int");
        assert_eq!(col(&["1", "2.5", ""]).type_name(), "float");
        assert_eq!(col(&["007", "8"]).type_name(), "string");
        assert_eq!(col(&["true", "FALSE"]).type_name(), "bool");
        assert_eq!(
            col(&["2024-01-01", "2024-01-02T10:00:00Z"]).type_name(),
            "datetime"
        );
        assert_eq!(col(&["1", "x"]).type_name(), "string");
        assert_eq!(col(&["", ""]).type_name(), "string");
        assert_eq!(col(&["1e5", "2.0"]).type_name(), "float");
        assert_eq!(col(&["12345678901234567.5"]).type_name(), "string");
        assert_eq!(col(&["+5"]).type_name(), "string");
        assert_eq!(col(&["1.", ".5"]).type_name(), "string");
        assert_eq!(col(&["NaN"]).type_name(), "string");
    }
}
